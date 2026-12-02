import { checkChunk, recordedBody, type ReplayChunk, type ReplayMode, REPLAY_LIMITS } from "../shared/replay";
import { ApiError } from "./support";
import type { Store } from "./support";
import { type Tape, tapeKey } from "./tape";

/*
 * Session replay, the store side of the recorder (R3).
 *
 * The browser sends chunks of steps (packages/shared/src/replay.ts); the API checks and strips each again (never
 * trusting the device), writes it to R2 under replay/<day>/<session>/<seq>.json.gz, and keeps one index row per visit
 * in D1 (`replay_sessions`) so admin can list a user's recorded visits. For a fully recorded visit the API also keeps
 * its own answers (stripped of answers, explanations and contact details) under replay/<day>/<session>/api/, which
 * covers calls a server-rendered site makes from its server, which the browser never sees.
 *
 * Who is recorded (R8, owner decision 2, taken at the proposed default): everyone in "ring" mode (the last minutes,
 * sent only when something breaks); "full" for a user an admin follows (`replay_watch`, a support case, with a
 * reason and an end date, audited) and for a sampled share of visits (`sample`, 0 unless set). Only admins read
 * recordings, and every read is audited.
 */

export type Blobs = {
  put(key: string, value: Uint8Array | string, opts?: { httpMetadata?: { contentType?: string; contentEncoding?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  list(o: { prefix: string; limit?: number; cursor?: string }): Promise<{ objects: { key: string; size: number }[]; truncated?: boolean; cursor?: string }>;
};

export type SessionRow = {
  session: string;
  user_id: string | null;
  site: string;
  build: string | null;
  viewport: string | null;
  reason: string;
  day: string;
  started_at: number;
  last_at: number;
  chunks: number;
  bytes: number;
  errors: number;
  responses: number;
};

export type RecordedResponse = { request: string; at: number; method: string; path: string; status: number; ms: number; body: unknown };

const DAY_MS = 86_400_000;
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** A watch lasts at most this long; renew it if the case is still open. */
export const WATCH_MAX_DAYS = 14;
/** API answers kept for one visit at most. */
export const REPLAY_RESPONSES_MAX = 2000;
/** How long a play token lasts (R4). */
export const PLAY_MS = 2 * 3_600_000;
export { PLAY_AT_HEADER, PLAY_HEADER } from "../shared/replay";

const enc = new TextEncoder();
async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzip(buf: ArrayBuffer): Promise<string> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

export function createReplay(
  store: Store,
  now: () => number,
  deps: {
    blobs?: Blobs | null;
    audit: (who: string, action: string, target: string | null, detail: string | null) => Promise<void>;
    sample?: () => number;
    random?: () => number;
    /** Signs play tokens (R4): the API's AUTH_SECRET. Without it nothing can be played. */
    secret?: string | null;
  },
) {
  const blobs = deps.blobs ?? null;
  const random = deps.random ?? Math.random;
  const secret = deps.secret ?? null;
  // A visit's recorded answers, read once per isolate while it is being played (a play asks for them on every request).
  const answersCache = new Map<string, { at: number; rows: RecordedResponse[] }>();

  /** Every recorded API answer of a visit, oldest first. */
  async function answersOf(session: string): Promise<RecordedResponse[]> {
    const hit = answersCache.get(session);
    if (hit && now() - hit.at < 60_000) return hit.rows;
    if (!blobs) return [];
    const row = await store.get<{ day: string }>("SELECT day FROM replay_sessions WHERE session = ?", [session]);
    if (!row) return [];
    const rows: RecordedResponse[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const l = await blobs.list({ prefix: `replay/${row.day}/${session}/api/`, limit: 1000, cursor });
      for (const o of l.objects) {
        const b = await blobs.get(o.key);
        if (b) rows.push(JSON.parse(await gunzip(await b.arrayBuffer())) as RecordedResponse);
      }
      if (!l.truncated || !l.cursor) break;
      cursor = l.cursor;
    }
    rows.sort((a, b) => a.at - b.at);
    if (answersCache.size > 20) answersCache.clear();
    answersCache.set(session, { at: now(), rows });
    return rows;
  }

  return {
    /** How this visit is recorded: full for a followed user or a sampled visit, else the ring. Off with no store. */
    async mode(userId: string | null, session: string | null, site = "web"): Promise<{ mode: ReplayMode; ringMs: number; flushMs: number }> {
      const limits = { ringMs: REPLAY_LIMITS.ringMs, flushMs: REPLAY_LIMITS.flushMs };
      if (!blobs) return { mode: "off", ...limits };
      const already = session ? await store.get<{ reason: string }>("SELECT reason FROM replay_sessions WHERE session = ?", [session]) : null;
      if (already?.reason === "full") return { mode: "full", ...limits };
      let full = false;
      if (userId) full = !!(await store.get<{ until_at: number }>("SELECT until_at FROM replay_watch WHERE user_id = ? AND until_at > ?", [userId, now()]));
      if (!full) {
        const share = Math.min(1, Math.max(0, deps.sample?.() ?? 0));
        full = share > 0 && random() < share;
      }
      // A full visit is opened here, by the API: only then does it keep its own answers to that visit (keepResponse).
      if (full && session) {
        const at = now();
        await store.run(
          `INSERT INTO replay_sessions (session, user_id, site, reason, day, started_at, last_at) VALUES (?, ?, ?, 'full', ?, ?, ?)
           ON CONFLICT(session) DO UPDATE SET reason = 'full', user_id = COALESCE(replay_sessions.user_id, excluded.user_id)`,
          [session, userId, site.slice(0, 24), dayOf(at), at, at],
        );
      }
      return { mode: full ? "full" : "ring", ...limits };
    },

    /** One chunk from a browser: checked, stripped, stored, indexed. The account comes from the session, never the body. */
    async ingest(body: unknown, user: { id: string } | null): Promise<{ ok: true; session: string; seq: number }> {
      if (!blobs) throw new ApiError(503, "replay_off", "Recording is not set up here.");
      const r = checkChunk(body);
      if (!r.ok) throw new ApiError(400, "bad_chunk", `That recording was refused (${r.reason}).`);
      const c = r.chunk;
      const at = now();
      const existing = await store.get<SessionRow>("SELECT * FROM replay_sessions WHERE session = ?", [c.session]);
      // A session belongs to the first account that sent it; another account cannot add to it.
      if (existing?.user_id && user && existing.user_id !== user.id) throw new ApiError(409, "session_taken", "That visit belongs to another account.");
      if (existing && existing.chunks >= REPLAY_LIMITS.chunksPerSession) throw new ApiError(429, "session_full", "That visit has sent all it may.");
      const day = existing?.day ?? dayOf(at);
      const text = JSON.stringify({ ...c, userId: user?.id ?? existing?.user_id ?? null, received: at });
      const packed = await gzip(text);
      await blobs.put(`replay/${day}/${c.session}/${String(c.seq).padStart(4, "0")}.json.gz`, packed, {
        httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
        customMetadata: { site: c.site, reason: c.reason, steps: String(c.steps.length) },
      });
      const errors = c.steps.filter((s) => s.k === "error").length;
      await store.run(
        `INSERT INTO replay_sessions (session, user_id, site, build, viewport, reason, day, started_at, last_at, chunks, bytes, errors)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(session) DO UPDATE SET
           user_id = COALESCE(replay_sessions.user_id, excluded.user_id),
           build = COALESCE(excluded.build, replay_sessions.build),
           viewport = excluded.viewport,
           reason = CASE WHEN replay_sessions.reason = 'full' OR excluded.reason = 'full' THEN 'full' ELSE excluded.reason END,
           last_at = excluded.last_at,
           chunks = replay_sessions.chunks + 1,
           bytes = replay_sessions.bytes + excluded.bytes,
           errors = replay_sessions.errors + excluded.errors`,
        [c.session, user?.id ?? null, c.site, c.build ?? null, JSON.stringify(c.viewport), c.reason, day, c.started, at, packed.byteLength, errors],
      );
      return { ok: true, session: c.session, seq: c.seq };
    },

    /**
     * The API's own answer to a request of a fully recorded visit (RECORD_HEADER), stripped. Runs after the answer;
     * a visit with no index row yet gets one, so a server-rendered page's calls are kept from the first.
     */
    async keepResponse(o: { session: string; request: string; userId: string | null; method: string; path: string; status: number; ms: number; body: unknown; site?: string | null }) {
      if (!blobs) return null;
      const at = now();
      // The header comes from the device: only a visit the API itself opened in full (mode) keeps its answers.
      const visit = await store.get<{ day: string; reason: string; user_id: string | null; responses: number }>("SELECT day, reason, user_id, responses FROM replay_sessions WHERE session = ?", [o.session]);
      if (!visit || visit.reason !== "full") return null;
      if (visit.user_id && o.userId && visit.user_id !== o.userId) return null;
      if (visit.responses >= REPLAY_RESPONSES_MAX) return null;
      const day = visit.day;
      const row: RecordedResponse = { request: o.request, at, method: o.method, path: o.path, status: o.status, ms: o.ms, body: recordedBody(o.body) };
      await blobs.put(`replay/${day}/${o.session}/api/${o.request}.json.gz`, await gzip(JSON.stringify(row)), { httpMetadata: { contentType: "application/json", contentEncoding: "gzip" } });
      await store.run(
        `INSERT INTO replay_sessions (session, user_id, site, reason, day, started_at, last_at, responses) VALUES (?, ?, ?, 'full', ?, ?, ?, 1)
         ON CONFLICT(session) DO UPDATE SET responses = replay_sessions.responses + 1, last_at = MAX(replay_sessions.last_at, excluded.last_at),
           user_id = COALESCE(replay_sessions.user_id, excluded.user_id)`,
        [o.session, o.userId, o.site ?? "api", day, at, at],
      );
      return { day };
    },

    /**
     * A request's tape (R6), kept beside the visit's answers: only for a request whose answer was just kept
     * (keepResponse said which day), so only a visit the API opened in full has tapes. Dropped with the visit.
     */
    async keepTape(day: string, tape: Tape) {
      if (!blobs || !tape.session) return;
      await blobs.put(tapeKey(day, tape.session, tape.request), await gzip(JSON.stringify(tape)), { httpMetadata: { contentType: "application/json", contentEncoding: "gzip" }, customMetadata: { status: String(tape.status ?? ""), entries: String(tape.entries.length) } });
    },

    /** The requests of a visit that have tapes (admin): what a re-run can start from. */
    async tapes(session: string) {
      if (!blobs) return [];
      const row = await store.get<{ day: string }>("SELECT day FROM replay_sessions WHERE session = ?", [session]);
      if (!row) return [];
      const l = await blobs.list({ prefix: `replay/${row.day}/${session}/tape/`, limit: 1000 });
      return l.objects.map((o) => ({ request: o.key.split("/").pop()?.replace(/\.json\.gz$/, "") ?? "", size: o.size }));
    },

    /** One request's tape for a re-run on a laptop (admin). It holds what the request read, so opening it is audited. */
    async tape(session: string, request: string, admin: string): Promise<Tape> {
      if (!blobs) throw new ApiError(503, "replay_off", "Recording is not set up here.");
      const row = await store.get<{ day: string }>("SELECT day FROM replay_sessions WHERE session = ?", [session]);
      const b = row ? await blobs.get(tapeKey(row.day, session, request)) : null;
      if (!b) throw new ApiError(404, "not_found", "No tape is kept for that request. Only a followed user's visits keep tapes.");
      const tape = JSON.parse(await gunzip(await b.arrayBuffer())) as Tape;
      await deps.audit(admin, "replay.tape", session, `${request} ${tape.method} ${tape.path.split("?")[0]} ${tape.entries.length} entries`);
      return tape;
    },

    /** A user's recorded visits, newest first (admin). */
    async list(o: { userId?: string; limit?: number }) {
      const limit = Math.min(Math.max(o.limit ?? 50, 1), 200);
      const rows = o.userId
        ? await store.all<SessionRow>("SELECT * FROM replay_sessions WHERE user_id = ? ORDER BY last_at DESC LIMIT ?", [o.userId, limit])
        : await store.all<SessionRow>("SELECT * FROM replay_sessions WHERE last_at > ? ORDER BY last_at DESC LIMIT ?", [now() - REPLAY_LIMITS.keepDays * DAY_MS, limit]);
      return rows.map((r) => ({ ...r, viewport: r.viewport ? (JSON.parse(r.viewport) as ReplayChunk["viewport"]) : null }));
    },

    /** One visit for the player (admin): its chunks in order and the API's recorded answers. Audited. */
    async get(session: string, admin: string) {
      if (!blobs) throw new ApiError(503, "replay_off", "Recording is not set up here.");
      const row = await store.get<SessionRow>("SELECT * FROM replay_sessions WHERE session = ?", [session]);
      if (!row) throw new ApiError(404, "not_found", "No recording is kept for that visit.");
      const prefix = `replay/${row.day}/${session}/`;
      const chunks: (ReplayChunk & { userId?: string | null })[] = [];
      const responses: RecordedResponse[] = [];
      let cursor: string | undefined;
      // A visit is at most chunksPerSession chunks plus its responses: a few pages of 1,000 at most.
      for (let page = 0; page < 5; page++) {
        const l = await blobs.list({ prefix, limit: 1000, cursor });
        for (const o of l.objects) {
          // a request's tape (R6) lives here too, and is no step of the visit
          if (o.key.includes("/tape/")) continue;
          const b = await blobs.get(o.key);
          if (!b) continue;
          const parsed = JSON.parse(await gunzip(await b.arrayBuffer()));
          if (o.key.includes("/api/")) responses.push(parsed as RecordedResponse);
          else chunks.push(parsed as ReplayChunk);
        }
        if (!l.truncated || !l.cursor) break;
        cursor = l.cursor;
      }
      chunks.sort((a, b) => a.seq - b.seq);
      responses.sort((a, b) => a.at - b.at);
      await deps.audit(admin, "replay.view", session, `${row.site} ${row.chunks} chunks, ${row.responses} responses`);
      return { session: { ...row, viewport: row.viewport ? JSON.parse(row.viewport) : null }, chunks, responses };
    },

    /** Follow a user for a support case: every visit of theirs is recorded in full until `days` from now. Audited. */
    async watch(userId: string, o: { days: number; reason: string; by: string }) {
      const days = Math.min(Math.max(Math.round(o.days), 1), WATCH_MAX_DAYS);
      if (o.reason.trim().length < 4) throw new ApiError(400, "reason_required", "Say why this user is followed.");
      const until = now() + days * DAY_MS;
      await store.run(
        `INSERT INTO replay_watch (user_id, until_at, reason, by_email, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET until_at = excluded.until_at, reason = excluded.reason, by_email = excluded.by_email`,
        [userId, until, o.reason.trim().slice(0, 300), o.by, now()],
      );
      await deps.audit(o.by, "replay.watch", userId, `${days} days: ${o.reason.trim().slice(0, 200)}`);
      return { userId, until };
    },

    async unwatch(userId: string, by: string, reason: string) {
      await store.run("DELETE FROM replay_watch WHERE user_id = ?", [userId]);
      await deps.audit(by, "replay.unwatch", userId, reason.slice(0, 200));
      return { userId, until: null };
    },

    /**
     * A play of one visit (R4): a token the replay host (replay.example.com) holds for the length of a play, signed
     * with the API's secret, naming the visit and when it stops. Every API call made with it is answered from the
     * recording, never from live data. Audited: playing a visit is reading it.
     */
    async play(session: string, admin: string): Promise<{ token: string; until: number; session: SessionRow & { viewport: unknown } }> {
      if (!secret) throw new ApiError(503, "replay_off", "Playing visits is not set up here.");
      const row = await store.get<SessionRow>("SELECT * FROM replay_sessions WHERE session = ?", [session]);
      if (!row) throw new ApiError(404, "not_found", "No recording is kept for that visit.");
      const until = now() + PLAY_MS;
      const token = `${session}.${until}.${await hmacHex(secret, `replay.${session}.${until}`)}`;
      await deps.audit(admin, "replay.play", session, `${row.site} until ${new Date(until).toISOString()}`);
      return { token, until, session: { ...row, viewport: row.viewport ? JSON.parse(row.viewport) : null } };
    },

    /** The visit a play token names, while its signature holds and it hasn't run out; otherwise null. */
    async checkPlay(token: string | null | undefined): Promise<{ session: string; until: number; site: string; viewport: unknown; build: string | null } | null> {
      if (!secret || !token || token.length > 200) return null;
      const m = /^([A-Za-z0-9_-]{8,64})\.(\d{13})\.([0-9a-f]{64})$/.exec(token);
      if (!m) return null;
      const [, session, untilText, sig] = m as unknown as [string, string, string, string];
      const until = Number(untilText);
      if (!(until > now())) return null;
      if (!sameText(await hmacHex(secret, `replay.${session}.${until}`), sig)) return null;
      const row = await store.get<SessionRow>("SELECT * FROM replay_sessions WHERE session = ?", [session]);
      if (!row) return null;
      return { session, until, site: row.site, viewport: row.viewport ? JSON.parse(row.viewport) : null, build: row.build };
    },

    /**
     * What the API answered this visit for a request like this one (R4): same method and path, the answer nearest the
     * replay's clock (`at`, the step being played) at or after it, else the last before it. Null when the visit never
     * made such a request: the caller answers 404 not_recorded, and nothing live is read or written.
     */
    async serve(session: string, method: string, path: string, at: number | null): Promise<RecordedResponse | null> {
      const rows = (await answersOf(session)).filter((r) => r.method === method && r.path === path);
      if (!rows.length) return null;
      if (at == null || !Number.isFinite(at)) return rows[0] ?? null;
      // device and API clocks differ by a little: an answer up to 2 s before the step still counts as its answer
      return rows.find((r) => r.at >= at - 2000) ?? rows[rows.length - 1] ?? null;
    },

    async watching() {
      return await store.all<{ user_id: string; until_at: number; reason: string; by_email: string; created_at: number }>("SELECT * FROM replay_watch WHERE until_at > ? ORDER BY until_at DESC LIMIT 200", [now()]);
    },
  };
}

export type Replay = ReturnType<typeof createReplay>;

/** A bucket in memory, for tests and Bun: the same calls the Worker's R2 binding answers. */
export function memoryBlobs() {
  const objects = new Map<string, Uint8Array>();
  const blobs: Blobs = {
    async put(key, value) {
      objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value);
    },
    async get(key) {
      const v = objects.get(key);
      return v ? { arrayBuffer: async () => v.slice().buffer as ArrayBuffer } : null;
    },
    async list({ prefix, limit = 1000 }) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      return { objects: keys.slice(0, limit).map((key) => ({ key, size: objects.get(key)?.byteLength ?? 0 })), truncated: keys.length > limit };
    },
  };
  return { blobs, objects };
}
