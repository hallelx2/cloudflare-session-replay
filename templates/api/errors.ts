import { ERROR_GROUP, type ErrorGroupStatus, errorFingerprint, guardSql, normaliseError, normaliseWhere, trimStack } from "../shared";
import { ApiError } from "./support";
import type { Store } from "./support";

/*
 * Errors from every surface, grouped (R1).
 *
 * A browser's uncaught error arrives as an `error.raised` event; the API's own 5xx answers and slow requests are
 * recorded by the API as it answers them, so every client (the phone included) is covered once. Each occurrence
 * joins the group of its fingerprint (`error_groups`): a count, first and last seen, the last stack and build. A few
 * occurrences per group and session are kept as hits (`error_hits`) for 30 days (retention.ts sweeps them), so a group names the users and
 * sessions it reached and the journey of each can be replayed (R3).
 *
 * A group's status is the declared machine ERROR_GROUP: a new hit on a resolved group opens it again and counts a
 * regression; an ignored group stays ignored. Every status change is guarded on its from-state and audited.
 */

/** Hits kept per group and session: enough to see it repeat, never a flood from one broken loop. */
export const HITS_PER_SESSION = 5;

export type ErrorHit = {
  kind: "client" | "api";
  fingerprint?: string;
  message: string;
  where: string;
  stack?: string | null;
  at: number;
  userId?: string | null;
  anon?: string | null;
  session?: string | null;
  request?: string | null;
  channel?: string | null;
  build?: string | null;
  device?: string | null;
  path?: string | null;
  status?: number | null;
  ms?: number | null;
};

type GroupRow = {
  fingerprint: string;
  kind: "client" | "api";
  message: string;
  where_at: string;
  first_at: number;
  last_at: number;
  hits: number;
  status: ErrorGroupStatus;
  status_at: number | null;
  status_by: string | null;
  note: string | null;
  last_stack: string | null;
  last_build: string | null;
  reopened: number;
};
type HitRow = {
  id: string;
  at: number;
  user_id: string | null;
  email: string | null;
  anon: string | null;
  session: string | null;
  request: string | null;
  channel: string | null;
  build: string | null;
  device: string | null;
  path: string | null;
  status: number | null;
  ms: number | null;
};

export type ErrorGroup = {
  fingerprint: string;
  kind: "client" | "api";
  message: string;
  where: string;
  firstAt: string;
  lastAt: string;
  hits: number;
  status: ErrorGroupStatus;
  statusAt: string | null;
  statusBy: string | null;
  note: string | null;
  lastBuild: string | null;
  reopened: number;
  /** Distinct users and sessions among the kept hits (the last 30 days). */
  users: number;
  sessions: number;
};
export type ErrorGroupDetail = ErrorGroup & {
  lastStack: string | null;
  recent: {
    id: string;
    at: string;
    userId: string | null;
    email: string | null;
    session: string | null;
    request: string | null;
    channel: string | null;
    build: string | null;
    device: string | null;
    path: string | null;
    status: number | null;
    ms: number | null;
  }[];
};

const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString());
const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null);
const hid = () => `eh_${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
const FP_RE = /^[ac]:[0-9a-f]{8}$/;

/** A list cursor: the last row's last_at and fingerprint, so pages never skip or repeat a group. */
const encodeCursor = (r: { last_at: number; fingerprint: string }) => btoa(`${r.last_at}|${r.fingerprint}`);
function decodeCursor(c: string | undefined): { at: number; fp: string } | null {
  if (!c) return null;
  try {
    const [a, fp] = atob(c).split("|");
    const at = Number(a);
    return Number.isFinite(at) && fp && FP_RE.test(fp) ? { at, fp } : null;
  } catch {
    return null;
  }
}

export function createErrors(store: Store, now: () => number, deps: { audit: (who: string, action: string, target: string | null, detail: string | null) => Promise<void> }) {
  const counts = async (fps: string[]) => {
    if (!fps.length) return new Map<string, { users: number; sessions: number }>();
    const rows = await store.all<{ fingerprint: string; users: number; sessions: number }>(
      `SELECT fingerprint, COUNT(DISTINCT user_id) AS users, COUNT(DISTINCT session) AS sessions FROM error_hits WHERE fingerprint IN (${fps.map(() => "?").join(", ")}) GROUP BY fingerprint`,
      fps,
    );
    return new Map(rows.map((r) => [r.fingerprint, { users: r.users, sessions: r.sessions }]));
  };
  const shape = (r: GroupRow, c?: { users: number; sessions: number }): ErrorGroup => ({
    fingerprint: r.fingerprint,
    kind: r.kind,
    message: r.message,
    where: r.where_at,
    firstAt: iso(r.first_at) as string,
    lastAt: iso(r.last_at) as string,
    hits: r.hits,
    status: r.status,
    statusAt: iso(r.status_at),
    statusBy: r.status_by,
    note: r.note,
    lastBuild: r.last_build,
    reopened: r.reopened,
    users: c?.users ?? 0,
    sessions: c?.sessions ?? 0,
  });

  return {
    /**
     * One occurrence. The group is made or counted in one statement (a resolved one opens again, a regression); the
     * hit is kept only while its session has fewer than HITS_PER_SESSION in the group. Never throws: recording an
     * error must never become a second one.
     */
    async hit(h: ErrorHit): Promise<{ fingerprint: string; reopened: boolean } | null> {
      try {
        const message = clip(h.message.trim() || "Unknown error", 200) as string;
        const where = clip(normaliseWhere(h.where.trim()) || "?", 200) as string;
        const fp = h.fingerprint && FP_RE.test(h.fingerprint) && h.fingerprint.startsWith(h.kind === "api" ? "a:" : "c:") ? h.fingerprint : errorFingerprint(h.kind, message, where);
        const stack = trimStack(h.stack ?? null) ?? null;
        const before = await store.get<{ status: ErrorGroupStatus }>("SELECT status FROM error_groups WHERE fingerprint = ?", [fp]);
        const g = await store.get<{ status: ErrorGroupStatus; reopened: number }>(
          `INSERT INTO error_groups (fingerprint, kind, message, where_at, first_at, last_at, hits, status, last_stack, last_build)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'open', ?, ?)
           ON CONFLICT (fingerprint) DO UPDATE SET
             last_at = MAX(last_at, excluded.last_at),
             hits = hits + 1,
             message = excluded.message,
             last_stack = COALESCE(excluded.last_stack, last_stack),
             last_build = COALESCE(excluded.last_build, last_build),
             reopened = reopened + (status = 'resolved'),
             status_at = CASE WHEN status = 'resolved' THEN excluded.last_at ELSE status_at END,
             status_by = CASE WHEN status = 'resolved' THEN 'regression' ELSE status_by END,
             status = CASE WHEN status = 'resolved' THEN 'open' ELSE status END
           RETURNING status, reopened`,
          [fp, h.kind, message, where, h.at, h.at, stack, clip(h.build, 40)],
        );
        const session = clip(h.session, 64);
        await store.run(
          `INSERT INTO error_hits (id, fingerprint, at, user_id, anon, session, request, channel, build, device, path, status, ms)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COUNT(*) FROM error_hits WHERE fingerprint = ? AND session IS ?) < ?`,
          [
            hid(),
            fp,
            h.at,
            h.userId ?? null,
            clip(h.anon, 64),
            session,
            clip(h.request, 64),
            clip(h.channel, 16),
            clip(h.build, 40),
            clip(h.device, 40),
            clip(h.path, 200),
            h.status ?? null,
            h.ms == null ? null : Math.round(h.ms),
            fp,
            session,
            HITS_PER_SESSION,
          ],
        );
        return { fingerprint: fp, reopened: before?.status === "resolved" && g?.status === "open" };
      } catch (e) {
        console.error(JSON.stringify({ msg: "error_record_failed", error: e instanceof Error ? e.message : String(e) }));
        return null;
      }
    },

    /** Groups, most recently hit first, a page at a time (cursor from the last page's `next`). */
    async list(o: { status?: ErrorGroupStatus | "all"; kind?: "client" | "api"; q?: string; limit?: number; cursor?: string } = {}) {
      const limit = Math.min(Math.max(o.limit ?? 50, 1), 200);
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (o.status && o.status !== "all") {
        where.push("status = ?");
        params.push(o.status);
      }
      if (o.kind) {
        where.push("kind = ?");
        params.push(o.kind);
      }
      if (o.q?.trim()) {
        where.push("(message LIKE ? OR where_at LIKE ?)");
        const like = `%${o.q.trim().slice(0, 80).replace(/[%_]/g, "")}%`;
        params.push(like, like);
      }
      const c = decodeCursor(o.cursor);
      if (c) {
        where.push("(last_at < ? OR (last_at = ? AND fingerprint < ?))");
        params.push(c.at, c.at, c.fp);
      }
      const rows = await store.all<GroupRow>(
        `SELECT * FROM error_groups ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY last_at DESC, fingerprint DESC LIMIT ?`,
        [...params, limit + 1],
      );
      const page = rows.slice(0, limit);
      const n = await counts(page.map((r) => r.fingerprint));
      const tally = await store.all<{ status: ErrorGroupStatus; groups: number }>("SELECT status, COUNT(*) AS groups FROM error_groups GROUP BY status");
      const last = page[page.length - 1];
      return {
        groups: page.map((r) => shape(r, n.get(r.fingerprint))),
        next: rows.length > limit && last ? encodeCursor(last) : null,
        totals: Object.fromEntries(ERROR_GROUP.states.map((s) => [s, tally.find((t) => t.status === s)?.groups ?? 0])) as Record<ErrorGroupStatus, number>,
      };
    },

    /** One group with its last stack and its most recent hits (who, which session, which request). */
    async get(fp: string): Promise<ErrorGroupDetail> {
      const r = await store.get<GroupRow>("SELECT * FROM error_groups WHERE fingerprint = ?", [fp]);
      if (!r) throw new ApiError(404, "no_error", "No error group with that fingerprint.");
      const n = await counts([fp]);
      const hits = await store.all<HitRow>(
        "SELECT h.id, h.at, h.user_id, u.email, h.anon, h.session, h.request, h.channel, h.build, h.device, h.path, h.status, h.ms FROM error_hits h LEFT JOIN users u ON u.id = h.user_id WHERE h.fingerprint = ? ORDER BY h.at DESC LIMIT 50",
        [fp],
      );
      return {
        ...shape(r, n.get(fp)),
        lastStack: r.last_stack,
        recent: hits.map((h) => ({
          id: h.id,
          at: iso(h.at) as string,
          userId: h.user_id,
          email: h.email,
          session: h.session,
          request: h.request,
          channel: h.channel,
          build: h.build,
          device: h.device,
          path: h.path,
          status: h.status,
          ms: h.ms,
        })),
      };
    },

    /** The groups one user hit, most recent first (the journey and the user page show them). */
    async forUser(userId: string, limit = 20) {
      const rows = await store.all<GroupRow & { seen: number }>(
        `SELECT g.*, MAX(h.at) AS seen FROM error_hits h JOIN error_groups g ON g.fingerprint = h.fingerprint
         WHERE h.user_id = ? GROUP BY g.fingerprint ORDER BY seen DESC LIMIT ?`,
        [userId, Math.min(Math.max(limit, 1), 100)],
      );
      return rows.map((r) => ({ ...shape(r), seenAt: iso(r.seen) as string }));
    },

    /** Resolve, ignore or open a group: guarded on its from-state and audited with the reason. */
    async setStatus(who: string, fp: string, to: ErrorGroupStatus, reason: string, note?: string | null) {
      if (!ERROR_GROUP.is(to)) throw new ApiError(400, "bad_status", `status is one of ${ERROR_GROUP.states.join(", ")}.`);
      const cur = await store.get<{ status: ErrorGroupStatus }>("SELECT status FROM error_groups WHERE fingerprint = ?", [fp]);
      if (!cur) throw new ApiError(404, "no_error", "No error group with that fingerprint.");
      if (cur.status === to) return { fingerprint: fp, status: to, changed: false };
      const g = guardSql("status", ERROR_GROUP.from(to));
      const t = now();
      const moved = await store.get<{ fingerprint: string }>(
        `UPDATE error_groups SET status = ?, status_at = ?, status_by = ?, note = COALESCE(?, note) WHERE fingerprint = ? AND ${g.sql} RETURNING fingerprint`,
        [to, t, who, note?.trim() ? note.trim().slice(0, 500) : null, fp, ...g.params],
      );
      if (!moved) throw new ApiError(409, "moved", "That group changed while you were looking. Reload it.");
      await deps.audit(who, "error.status", fp, JSON.stringify({ from: cur.status, to, reason }));
      return { fingerprint: fp, status: to, changed: true };
    },

  };
}
export type Errors = ReturnType<typeof createErrors>;

/** The group an API failure belongs to: the route (ids taken out) and the error's normalised message. */
export function apiFailure(o: { method: string; path: string; status: number; error?: string | null }) {
  const where = normaliseWhere(`${o.method} ${o.path}`);
  const message = o.error ? normaliseError(o.error) || `HTTP ${o.status}` : `HTTP ${o.status}`;
  return { where, message, fingerprint: errorFingerprint("api", message, where) };
}
