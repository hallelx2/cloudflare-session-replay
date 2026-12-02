import {
  type D1Source,
  type FlowDef,
  type FlowStepDef,
  JOURNEY_EVENT_ROWS,
  JOURNEY_FLOWS,
  JOURNEY_PEOPLE_MAX,
  JOURNEYS_CACHE_MIN,
  type JourneyFlowUsage,
  type JourneyPeople,
  type JourneyPerson,
  type JourneysReport,
  type JourneyStepUsage,
  journeyFlow,
  type StepMatch,
} from "../shared";
import type { Env } from "./support";
import { ApiError } from "./support";
import type { Store } from "./support";
import { isStaff } from "./support";

/**
 * The admin Journeys page's numbers: per user flow, who started it, who reached each screen, where they
 * stopped, how long a step took, what broke. What counts as reaching a screen is data (packages/shared/src/journeys.ts).
 *
 * Two sources, never mixed on one screen: the event log (Analytics Engine `app_events`, read with the same SQL client
 * as Insights and a user's journey) for what only the apps see, and D1 for what leaves a record (an account, a payment,
 * a mock handed in). A screen nothing can measure comes back null, never 0. One report per window is kept in
 * admin_snapshots for JOURNEYS_CACHE_MIN minutes; a failed read is an error state and is never cached.
 *
 * Who is counted: a user by account id; a visitor before sign-in by their anonymous id, joined to the account when the
 * same batch carried both. The team and test accounts are left out (the log's `excluded` flag; `isStaff` for records).
 */

const DAY = 86_400_000;
const CACHE_MS = JOURNEYS_CACHE_MIN * 60_000;
const SQL_API = (account: string) => `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`;
/** The most the event log may take to answer; a hung read must not hold the admin's request. */
const SQL_TIMEOUT_MS = 12_000;
const D1_ROWS = 5000;
const ERROR_ROWS = 500;
const PEOPLE_KEPT = 5000;

type Actors = Map<string, number>;
type Reach = Map<string, Map<string, Actors>>;
type Gathered = { reach: Reach; errors: Map<string, Map<string, number>>; truncated: boolean };

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** A page match as a LIKE pattern over the event's props JSON, whose first prop is always `path`. `*` is any text. */
export function pagePattern(path: string): string {
  const wild = path.includes("*");
  const body = path.replace(/\*/g, "%");
  return wild ? `{"path":"${body}` : `{"path":"${body}"%`;
}
/** Does a web path (as a page was viewed) fall on a page match? `/x` that page, `/x/*` anything below it. */
export function pathMatches(match: string, path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? "";
  if (!match.includes("*")) return clean === match;
  const re = new RegExp(`^${match.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".+")}$`);
  return re.test(clean);
}
/** Page matches ordered most specific first, so a page belongs to the one screen that names it (/learn/*\/* before /learn/*). */
const bySpecific = (a: string, b: string) => {
  const w = (s: string) => (s.includes("*") ? 1 : 0);
  return w(a) - w(b) || (b.match(/\*/g)?.length ?? 0) - (a.match(/\*/g)?.length ?? 0) || b.length - a.length;
};

const isEvent = (m: StepMatch): m is Extract<StepMatch, { event: string }> => "event" in m;
const isPage = (m: StepMatch): m is Extract<StepMatch, { page: string }> => "page" in m;
const isD1 = (m: StepMatch): m is Extract<StepMatch, { d1: D1Source }> => "d1" in m;

/** The steps of a flow that are measured from the event log: a screen with a record source uses the record alone. */
const eventMatches = (s: FlowStepDef) => (s.match.some(isD1) ? [] : s.match.filter((m) => isEvent(m) || isPage(m)));

/** The SQL that reads the event log for these flows. Exported for the tests, and so the query can be run by hand. */
export function eventSql(flows: FlowDef[], days: number): string {
  const matches = flows.flatMap((f) => f.steps.flatMap(eventMatches));
  const pages = [...new Set(matches.filter(isPage).map((m) => m.page))].sort(bySpecific);
  const events = [...new Set(matches.filter(isEvent).map((m) => m.event))];
  // one 0/1 column per distinct prop test: an event with a prop is told apart by its flags, so two screens may share it
  const flags: { col: string; cond: string }[] = [];
  const flagOf = new Map<string, string>();
  for (const m of matches.filter(isEvent))
    for (const [k, v] of Object.entries(m.props ?? {})) {
      const key = `${k}=${v}`;
      if (flagOf.has(key)) continue;
      const col = `f${flags.length}`;
      flagOf.set(key, col);
      flags.push({ col, cond: `blob13 LIKE ${q(`%"${k}":"${v}"%`)}` });
    }
  // the page's path comes back as the start of its props and is given to one screen in code (pageOf): a nested if()
  // per page went past Analytics Engine's parser recursion limit on the real dataset (13 Nov 2026)
  const pageCols = pages.map((p) => ({ cond: `blob13 LIKE ${q(pagePattern(p))}` }));
  const anyPage = pageCols.map((c) => c.cond).join(" OR ");
  const where = [
    `timestamp > NOW() - INTERVAL '${Math.round(days)}' DAY`,
    "blob12 = '0'",
    `(${[events.length ? `blob1 IN (${events.map(q).join(", ")})` : "", pageCols.length ? `(blob1 = 'page.viewed' AND (${anyPage}))` : ""].filter(Boolean).join(" OR ")})`,
  ].join(" AND ");
  const cols = ["blob3 AS uid", "blob4 AS anon", "blob1 AS evn", `if(blob1 = 'page.viewed', substring(blob13, 1, ${PATH_PREFIX}), '') AS pk`, ...flags.map((f) => `if(${f.cond}, 1, 0) AS ${f.col}`)];
  const group = ["uid", "anon", "evn", "pk", ...flags.map((f) => f.col)];
  return `SELECT ${cols.join(", ")}, MIN(double1) AS t0, SUM(_sample_interval) AS n FROM app_events WHERE ${where} GROUP BY ${group.join(", ")} LIMIT ${JOURNEY_EVENT_ROWS}`;
}

/** How much of a page view's props comes back: `{"path":"…"` and the path, long enough for every mapped page. */
const PATH_PREFIX = 200;
/** The one screen page a viewed path belongs to: the most specific match, as the order of `pages` gives it. */
export function pageOf(pages: string[], props: string): string | undefined {
  const path = /^\{"path":"((?:[^"\\]|\\.)*)/.exec(props)?.[1]?.replace(/\\\//g, "/");
  if (!path) return undefined;
  return pages.find((p) => pathMatches(p, path));
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2);
};

export function createJourneys(db: Store, env: Env, now: () => number, deps: { fetch: typeof fetch }) {
  async function sql<R>(text: string): Promise<R[]> {
    const a = env.d1Analytics;
    if (!a) throw new Error("CF_ANALYTICS_TOKEN is not set");
    // Called unbound: Workers' fetch throws "Illegal invocation" with another object as `this`.
    const send = deps.fetch;
    const res = await send(SQL_API(a.accountId), { method: "POST", headers: { authorization: `Bearer ${a.token}` }, body: text, signal: AbortSignal.timeout(SQL_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Analytics Engine ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return ((await res.json()) as { data?: R[] }).data ?? [];
  }

  async function staffIds(): Promise<Set<string>> {
    const users = await db.all<{ id: string; email: string }>("SELECT id, email FROM users");
    return new Set(users.filter((u) => isStaff(u.email, env.adminEmails)).map((u) => u.id));
  }

  /** The first time each account did the thing a record source stands for, in the window. */
  async function d1Rows(source: D1Source, since: number): Promise<{ user: string; t: number }[]> {
    const one = (table: string, userCol: string, tCol: string, extra = "") =>
      db.all<{ user: string; t: number }>(`SELECT ${userCol} AS user, MIN(${tCol}) AS t FROM ${table} WHERE ${tCol} >= ?${extra} GROUP BY ${userCol} LIMIT ${D1_ROWS}`, [since]);
    switch (source) {
      case "users.created":
        return db.all("SELECT id AS user, created_at AS t FROM users WHERE created_at >= ? LIMIT ?", [since, D1_ROWS]);
      case "profiles.completed":
        return one("profiles", "user_id", "completed_at");
      case "payments.opened":
        return one("payments", "user_id", "created_at");
      case "payments.paid":
        return one("payments", "user_id", "paid_at", " AND status = 'paid'");
      // no GROUP BY here: with one, SQLite walks the per-user index instead of study_sessions_created (the scan guard)
      case "mocks.started":
        return db.all("SELECT user_id AS user, created_at AS t FROM study_sessions WHERE created_at >= ? AND kind = 'mock' ORDER BY created_at DESC LIMIT ?", [since, D1_ROWS]);
      case "mocks.submitted":
        // the mocks started in the window that were handed in: the index is on created_at
        return db.all("SELECT user_id AS user, submitted_at AS t FROM study_sessions WHERE created_at >= ? AND kind = 'mock' AND submitted_at IS NOT NULL ORDER BY created_at DESC LIMIT ?", [since, D1_ROWS]);
      case "assistant.thread":
        return one("assistant_threads", "user_id", "created_at");
      case "roleplay.started":
        return one("roleplay_sessions", "user_id", "started_at");
      case "roleplay.finished":
        return one("roleplay_sessions", "user_id", "finished_at");
      case "groups.joined":
        return one("study_group_members", "user_id", "joined_at");
      case "reports.sent":
        return one("question_reports", "user_id", "created_at");
      case "submissions.sent":
        return one("question_submissions", "user_id", "created_at");
      case "chatbot.linked":
        return one("chatbot_links", "user_id", "linked_at");
      case "pauses.started":
        return one("membership_pauses", "user_id", "paused_at");
    }
  }

  /** Who reached which screen of these flows in the last `days` days, and the first time they did. */
  async function gather(flows: FlowDef[], days: number): Promise<Gathered> {
    if (!env.d1Analytics) throw new Error("CF_ANALYTICS_TOKEN is not set");
    const since = now() - days * DAY;
    const staff = await staffIds();
    const reach: Reach = new Map(flows.map((f) => [f.id, new Map(f.steps.map((s) => [s.id, new Map() as Actors]))]));
    const mark = (flow: string, step: string, actor: string, t: number) => {
      const m = reach.get(flow)?.get(step);
      if (!m) return;
      const had = m.get(actor);
      if (had === undefined || t < had) m.set(actor, t);
    };
    let truncated = false;

    // the event log
    type Row = Record<string, string | number | null>;
    const rows = await sql<Row>(eventSql(flows, days));
    if (rows.length >= JOURNEY_EVENT_ROWS) truncated = true;
    // an anonymous id is joined to the account its batches also named (the first, when a device is shared)
    const anonToUser = new Map<string, string>();
    for (const r of rows) {
      const u = String(r.uid ?? ""), a = String(r.anon ?? "");
      if (u && a && !anonToUser.has(a)) anonToUser.set(a, u);
    }
    // the same flag columns the SQL named, in the same order
    const matches = flows.flatMap((f) => f.steps.flatMap(eventMatches));
    const pages = [...new Set(matches.filter(isPage).map((m) => m.page))].sort(bySpecific);
    const flagCols = new Map<string, string>();
    for (const m of matches.filter(isEvent)) for (const [k, v] of Object.entries(m.props ?? {})) if (!flagCols.has(`${k}=${v}`)) flagCols.set(`${k}=${v}`, `f${flagCols.size}`);
    for (const r of rows) {
      const u = String(r.uid ?? ""), a = String(r.anon ?? "");
      const user = u || anonToUser.get(a) || "";
      if (user && staff.has(user)) continue;
      const actor = user ? `u:${user}` : a ? `a:${a}` : "";
      if (!actor) continue;
      const t = Number(r.t0);
      if (!Number.isFinite(t)) continue;
      const evn = String(r.evn ?? "");
      const page = evn === "page.viewed" ? pageOf(pages, String(r.pk ?? "")) : undefined;
      for (const f of flows)
        for (const s of f.steps)
          for (const m of eventMatches(s)) {
            if (isPage(m) ? page === m.page : isEvent(m) && m.event === evn && Object.entries(m.props ?? {}).every(([k, v]) => Number(r[flagCols.get(`${k}=${v}`) as string]) === 1)) mark(f.id, s.id, actor, t);
          }
    }

    // the records
    const sources = [...new Set(flows.flatMap((f) => f.steps.flatMap((s) => s.match.filter(isD1).map((m) => m.d1))))];
    const got = await Promise.all(sources.map(async (src) => [src, await d1Rows(src, since)] as const));
    for (const [src, list] of got) {
      if (list.length >= D1_ROWS) truncated = true;
      for (const r of list) {
        if (!r.user || staff.has(r.user)) continue;
        for (const f of flows) for (const s of f.steps) if (s.match.some((m) => isD1(m) && m.d1 === src)) mark(f.id, s.id, `u:${r.user}`, Number(r.t));
      }
    }

    // errors raised on a page (error.raised names the page in `where`: "page /path")
    const errors = new Map<string, Map<string, number>>(flows.map((f) => [f.id, new Map()]));
    const errRows = await sql<{ props: string; n: number | string }>(
      `SELECT blob13 AS props, SUM(_sample_interval) AS n FROM app_events WHERE timestamp > NOW() - INTERVAL '${days}' DAY AND blob12 = '0' AND blob1 = 'error.raised' GROUP BY props ORDER BY n DESC LIMIT ${ERROR_ROWS}`,
    );
    for (const r of errRows) {
      let where = "";
      try {
        where = String((JSON.parse(r.props) as { where?: unknown }).where ?? "");
      } catch {
        continue;
      }
      const path = /^page (\/\S*)/.exec(where)?.[1];
      if (!path) continue;
      const n = Number(r.n) || 0;
      for (const f of flows) {
        const hit = f.steps
          .filter((s) => !s.match.some(isD1))
          .flatMap((s) => s.match.filter(isPage).map((m) => ({ s, m })))
          .filter((x) => pathMatches(x.m.page, path))
          .sort((a, b) => bySpecific(a.m.page, b.m.page))[0];
        if (hit) errors.get(f.id)?.set(hit.s.id, (errors.get(f.id)?.get(hit.s.id) ?? 0) + n);
      }
    }
    return { reach, errors, truncated };
  }

  const sourceOf = (s: FlowStepDef): JourneyStepUsage["source"] => {
    const d = s.match.some(isD1), e = s.match.some((m) => isEvent(m) || isPage(m));
    return d && e ? "both" : d ? "d1" : e ? "events" : null;
  };

  function summarise(f: FlowDef, g: Gathered): JourneyFlowUsage {
    const reach = g.reach.get(f.id) as Map<string, Actors>;
    const errs = g.errors.get(f.id) as Map<string, number>;
    const measuredAny = f.steps.some((s) => s.match.length);
    const union = new Set<string>();
    for (const id of f.path) for (const a of reach.get(id)?.keys() ?? []) union.add(a);
    const starters = f.path.length ? union.size : null;
    const steps: JourneyStepUsage[] = f.steps.map((s) => {
      const measured = s.match.length > 0;
      const r = reach.get(s.id) as Actors;
      const i = f.path.indexOf(s.id);
      const nextId = i >= 0 ? (f.path[i + 1] ?? null) : null;
      const prevId = i > 0 ? (f.path[i - 1] as string) : null;
      const nextSet = nextId ? reach.get(nextId) : null;
      const wentOn = measured && nextSet ? [...r.keys()].filter((a) => nextSet.has(a)).length : null;
      const prevSet = prevId ? reach.get(prevId) : null;
      const gaps: number[] = [];
      if (measured && prevSet) for (const [a, t] of r) { const p = prevSet.get(a); if (p !== undefined && t >= p) gaps.push(t - p); }
      const page = s.match.some((m) => isPage(m)) && !s.match.some(isD1);
      return {
        id: s.id,
        measured,
        source: sourceOf(s),
        why: measured ? null : (s.why ?? null),
        reached: measured ? r.size : null,
        share: measured && starters ? r.size / starters : null,
        next: nextId,
        wentOn,
        stopped: wentOn === null ? null : r.size - wentOn,
        from: prevId,
        medMs: measured ? median(gaps) : null,
        errors: page ? (errs.get(s.id) ?? 0) : null,
      };
    });
    const by = new Map(steps.map((s) => [s.id, s]));
    const endId = f.path.length > 1 ? (f.path[f.path.length - 1] as string) : null;
    const firstId = f.path[0] ?? null;
    const endSet = endId ? reach.get(endId) : null;
    const finished = endSet ? endSet.size : null;
    const totals: number[] = [];
    if (firstId && endSet) { const a = reach.get(firstId) as Actors; for (const [k, t] of endSet) { const p = a.get(k); if (p !== undefined && t >= p) totals.push(t - p); } }
    const cands = f.path.slice(0, -1).map((id) => by.get(id) as JourneyStepUsage).filter((s) => s.stopped !== null && (s.reached ?? 0) >= Math.max(3, (starters ?? 0) * 0.04));
    const big = cands.reduce<JourneyStepUsage | null>((m, s) => (!m || (s.stopped as number) > (m.stopped as number) ? s : m), null);
    const pageSteps = steps.filter((s) => s.errors !== null);
    return {
      id: f.id,
      path: f.path,
      measured: measuredAny,
      why: measuredAny ? null : (f.why ?? null),
      starters,
      end: endId,
      finished,
      conv: finished !== null && starters ? finished / starters : null,
      medTotalMs: median(totals),
      errors: pageSteps.length ? pageSteps.reduce((n, s) => n + (s.errors ?? 0), 0) : null,
      biggest: big && big.reached ? { id: big.id, stopped: big.stopped as number, rate: (big.stopped as number) / big.reached } : null,
      steps,
    };
  }

  async function cached<T>(key: string, fresh: boolean, make: () => Promise<T & { ok: boolean }>): Promise<T & { ok: boolean }> {
    const t = now();
    if (!fresh) {
      const row = await db.get<{ at: number; json: string }>("SELECT at, json FROM admin_snapshots WHERE key = ?", [key]).catch(() => null);
      if (row && t - row.at < CACHE_MS) return JSON.parse(row.json);
    }
    const r = await make();
    // an error is shown, never kept: the next load tries again
    if (r.ok)
      await db
        .run("INSERT INTO admin_snapshots (key, at, json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at, json = excluded.json", [key, t, JSON.stringify(r)])
        .catch((e) => console.error("journeys snapshot", e instanceof Error ? e.message : e));
    return r;
  }

  const outcomeOf = (f: FlowDef, step: string, reach: Map<string, Actors>, actor: string): JourneyPerson["outcome"] => {
    const i = f.path.indexOf(step);
    if (i < 0) return null;
    const next = f.path[i + 1];
    if (!next) return i === f.path.length - 1 && f.path.length > 1 ? "end" : null;
    return reach.get(next)?.has(actor) ? "on" : "stopped";
  };

  return {
    /** Every user flow's figures for the last `days` days. */
    async report(opts: { days: number; fresh?: boolean }): Promise<JourneysReport> {
      const days = Math.min(90, Math.max(1, Math.round(opts.days)));
      if (!env.d1Analytics) return { ok: false, days, reason: "CF_ANALYTICS_TOKEN is not set" };
      return cached<JourneysReport>(`journeys:${days}`, !!opts.fresh, async () => {
        try {
          const g = await gather(JOURNEY_FLOWS, days);
          return { ok: true, days, generatedAt: now(), truncated: g.truncated, flows: JOURNEY_FLOWS.map((f) => summarise(f, g)) } as JourneysReport & { ok: true };
        } catch (e) {
          return { ok: false, days, reason: e instanceof Error ? e.message : String(e) } as JourneysReport & { ok: false };
        }
      });
    },

    /** The users who reached one screen of a flow, newest first, `limit` (at most 200) from `cursor`. */
    async people(opts: { flow: string; step?: string | null; days: number; cursor?: string | null; limit?: number; fresh?: boolean }): Promise<JourneyPeople & { cursor?: string | null }> {
      const days = Math.min(90, Math.max(1, Math.round(opts.days)));
      const f = journeyFlow(opts.flow);
      if (!f) throw new ApiError(404, "no_such_flow", "There is no flow with that id.");
      const step = opts.step ?? f.path[0] ?? f.steps.find((s) => s.match.length)?.id ?? "";
      const def = f.steps.find((s) => s.id === step);
      if (!def) throw new ApiError(404, "no_such_step", "That flow has no such screen.");
      if (!def.match.length) return { ok: false, flow: f.id, step, days, reason: def.why ?? "This screen is not measured." };
      if (!env.d1Analytics) return { ok: false, flow: f.id, step, days, reason: "CF_ANALYTICS_TOKEN is not set" };
      type Kept = { list: [string, number, JourneyPerson["outcome"]][]; anonymous: number; total: number; generatedAt: number };
      const kept = await cached<Kept & { ok: boolean }>(`journeys:people:${f.id}:${days}:${step}`, !!opts.fresh, async () => {
        try {
          const g = await gather([f], days);
          const reach = g.reach.get(f.id) as Map<string, Actors>;
          const here = reach.get(step) as Actors;
          const named = [...here].filter(([a]) => a.startsWith("u:")).sort((a, b) => b[1] - a[1]).slice(0, PEOPLE_KEPT);
          return { ok: true, list: named.map(([a, t]) => [a.slice(2), t, outcomeOf(f, step, reach, a)] as Kept["list"][number]), anonymous: here.size - [...here.keys()].filter((a) => a.startsWith("u:")).length, total: here.size, generatedAt: now() };
        } catch (e) {
          return { ok: false, reason: e instanceof Error ? e.message : String(e) } as never;
        }
      });
      if (!kept.ok) return { ok: false, flow: f.id, step, days, reason: (kept as unknown as { reason: string }).reason };
      const limit = Math.min(JOURNEY_PEOPLE_MAX, Math.max(1, Math.round(opts.limit ?? JOURNEY_PEOPLE_MAX)));
      const from = Math.max(0, Number.parseInt(opts.cursor ?? "0", 10) || 0);
      const page = kept.list.slice(from, from + limit);
      const ids = page.map((p) => p[0]);
      const info = new Map<string, Omit<JourneyPerson, "id" | "at" | "outcome">>();
      if (ids.length) {
        const rows = await db.all<{ id: string; name: string | null; email: string; first: string | null; last: string | null; school: string | null; exam: string | null; plan: string | null; active_until: number | null; mstatus: string | null }>(
          `SELECT u.id, u.name, u.email, p.first, p.last, p.school, p.exam, m.plan, m.active_until, m.status AS mstatus
           FROM users u LEFT JOIN profiles p ON p.user_id = u.id LEFT JOIN memberships m ON m.user_id = u.id
           WHERE u.id IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(ids)],
        );
        const t = now();
        for (const r of rows) {
          const nm = [r.first, r.last].filter(Boolean).join(" ").trim() || r.name;
          info.set(r.id, { name: nm || null, email: r.email, school: r.school, exam: r.exam, plan: r.plan, status: r.mstatus === "paused" ? "paused" : r.plan ? ((r.active_until ?? 0) > t ? "member" : "lapsed") : "none" });
        }
      }
      const people: JourneyPerson[] = page.map(([id, at, outcome]) => ({ id, at, outcome, ...(info.get(id) ?? { name: null, email: null, school: null, exam: null, plan: null, status: "none" }) }));
      const more = from + limit < kept.list.length ? String(from + limit) : null;
      return { ok: true, flow: f.id, step, days, people, total: kept.total, anonymous: kept.anonymous, next: f.path[f.path.indexOf(step) + 1] ?? null, generatedAt: kept.generatedAt, cursor: more };
    },
  };
}
export type Journeys = ReturnType<typeof createJourneys>;
