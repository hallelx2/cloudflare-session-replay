import { JOURNEY_MAX_MOMENTS, JOURNEY_STAGE_LABELS, JOURNEY_STAGES, type JourneyMoment, type JourneyStage, type UserJourney } from "../shared";
import type { Env } from "./support";
import { ApiError } from "./support";
import type { Store } from "./support";

/**
 * A user's own journey: everything they did, in order, for the admin's Journey page. Two sources:
 * the event log (Analytics Engine `app_events`, indexed by user id, or by the anonymous id they had before signing
 * up) for what only the apps see — visits, onboarding steps, notes, videos, search, Assistant taps, errors — and D1 for the
 * records — the account, checkouts and payments, grants, pauses, answers, mocks, Assistant threads, Roleplay cases, groups,
 * reviews, reports, submissions, Chatbot and the mail we sent. Noisy events fold into one moment per visit. Read only.
 */

const DAY = 86_400_000;
const SQL_API = (account: string) => `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`;
const ID = /^[0-9a-f-]{8,64}$/i;
const EVENT_LIMIT = 6000;
/** Event props the moment already carries, or that mean nothing to a reader: left out of its facts. */
const HIDDEN_PROPS = new Set(["session", "anon", "id", "user"]);
/** An unfinished mock or Roleplay case this recent is still going, not abandoned (a mock with a time limit uses that). */
const LIVE_MS = 3 * 3_600_000;

type Ev = { event: string; channel: string | null; anon: string | null; session: string | null; device: string | null; props: Record<string, unknown>; ts: number };
type M = Omit<JourneyMoment, "at" | "until"> & { t: number; u: number | null };

const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
const money = (v: unknown) => `$${Number(v ?? 0).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`;
const mins = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
const str = (v: unknown) => (v == null ? "" : String(v));
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const parse = <T,>(s: unknown): T | null => {
  if (typeof s !== "string" || !s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

/**
 * A session's device context as a visit's facts (R0): the device line, then the screen and network, then
 * the site and build that drew it. Only what was reported; nothing is guessed.
 */
export function deviceFacts(d: Record<string, unknown>): [string, string][] {
  const s = (k: string) => (d[k] == null || d[k] === "" ? "" : String(d[k]));
  const join = (...xs: string[]) => xs.filter(Boolean).join(" ");
  const device = [s("model"), join(s("os"), s("os_version")), join(s("browser"), s("browser_version"))].filter(Boolean).join(" · ");
  const screen = [s("viewport") && `window ${s("viewport")}`, s("screen") && `screen ${s("screen")}`, s("dpr") && `×${s("dpr")}`].filter(Boolean).join(", ");
  const setting = [s("connection"), s("theme"), s("lang"), s("tz"), d.standalone === true ? "installed" : ""].filter(Boolean).join(" · ");
  const build = [s("site"), s("build")].filter(Boolean).join(" ");
  return [
    ...(device ? ([["Device", device]] as [string, string][]) : []),
    ...(screen ? ([["Screen", screen]] as [string, string][]) : []),
    ...(setting ? ([["Settings", setting]] as [string, string][]) : []),
    ...(build ? ([["Build", build]] as [string, string][]) : []),
  ];
}

/** Which stage a page belongs to, by its path. */
function stageOfPath(path: string, signedUp: boolean): JourneyStage {
  if (/^\/(onboarding|welcome|start)/.test(path)) return "onboarding";
  if (/^\/(pricing|plans?|checkout|pay|upgrade|billing)/.test(path)) return "plan";
  if (/^\/(assistant|roleplay|ward|viva)/.test(path)) return "ai";
  if (/^\/(groups?|together|rounds?)/.test(path)) return "together";
  if (/^\/(settings|account|profile|me\b)/.test(path)) return "account";
  if (/^\/(signin|sign-in|login|signup|auth)/.test(path)) return "signup";
  return signedUp ? "study" : "arrived";
}

export function createJourney(db: Store, env: Env, now: () => number, deps: { fetch: typeof fetch }) {
  async function sql<R>(q: string): Promise<R[]> {
    const a = env.d1Analytics;
    if (!a) throw new Error("CF_ANALYTICS_TOKEN is not set");
    // Called unbound: Workers' fetch throws "Illegal invocation" with another object as `this`.
    const send = deps.fetch;
    const res = await send(SQL_API(a.accountId), { method: "POST", headers: { authorization: `Bearer ${a.token}` }, body: q });
    if (!res.ok) throw new Error(`Analytics Engine ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return ((await res.json()) as { data?: R[] }).data ?? [];
  }

  /** The user's events, and the ones from before they signed up (by the anonymous ids their own events carry). */
  async function events(userId: string, days: number): Promise<{ ok: true; rows: Ev[]; anon: number } | { ok: false; reason: string }> {
    const cols = "blob1 AS event, blob2 AS channel, blob4 AS anon, blob5 AS session, blob10 AS device, blob13 AS props, double1 AS ts";
    const window = `timestamp > NOW() - INTERVAL '${days}' DAY`;
    type R = { event: string; channel: string; anon: string; session: string; device: string; props: string; ts: number | string };
    const toEv = (r: R): Ev => ({ event: r.event, channel: r.channel || null, anon: r.anon || null, session: r.session || null, device: r.device || null, props: parse<Record<string, unknown>>(r.props) ?? {}, ts: Number(r.ts) });
    try {
      const own = await sql<R>(`SELECT ${cols} FROM app_events WHERE index1 = '${userId}' AND ${window} ORDER BY ts LIMIT ${EVENT_LIMIT}`);
      const anons = uniq(own.map((r) => r.anon).filter((a) => a && ID.test(a))).slice(0, 10);
      const before = anons.length ? await sql<R>(`SELECT ${cols} FROM app_events WHERE index1 IN (${anons.map((a) => `'${a}'`).join(",")}) AND ${window} ORDER BY ts LIMIT 2000`) : [];
      return { ok: true, rows: [...before, ...own].map(toEv).sort((a, b) => a.ts - b.ts), anon: before.length };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Events into moments: one moment per visit for browsing, per session and topic for reading, and so on. */
  function fold(rows: Ev[], signedUpAt: number | null): M[] {
    const out: M[] = [];
    /** Each session's device context (R0), by session id. */
    const devices = new Map<string, Record<string, unknown>>();
    const base = (e: Ev, n: number) => ({ channel: e.channel, device: e.device, session: e.session, source: "events" as const, ref: null, count: n, milestone: false, bad: false });
    const groups = new Map<string, Ev[]>();
    const add = (key: string, e: Ev) => groups.set(key, [...(groups.get(key) ?? []), e]);
    for (const e of rows) {
      const s = e.session ?? `t${Math.floor(e.ts / (30 * 60_000))}`;
      const p = e.props;
      switch (e.event) {
        case "page.viewed":
        case "screen.viewed":
        case "session.started":
        case "session.ended":
        case "app.foreground":
        case "app.background":
        case "feature.opened":
        case "perf.vitals":
          add(`visit|${s}`, e);
          break;
        case "session.context":
          if (e.session) devices.set(e.session, p);
          break; // shown on the visit it describes
        case "question.shown":
        case "answer.changed":
        case "answer.submitted":
        case "solution.revealed":
        case "solution.read":
        case "question.skipped":
        case "image.zoomed":
        case "experiment.exposed":
          break; // practice is read from the answers table; these only add noise here
        case "question.flagged":
          add(`flag|${s}`, e);
          break;
        case "topic.opened":
        case "notes.section_viewed":
        case "notes.scrolled":
        case "notes.left":
          add(`notes|${s}|${str(p.topic)}`, e);
          break;
        case "slide.viewed":
          add(`slides|${s}|${str(p.deck)}`, e);
          break;
        case "video.played":
        case "video.paused":
        case "video.seeked":
        case "video.rate_changed":
        case "video.ended":
        case "video.left":
          add(`video|${s}|${str(p.video)}`, e);
          break;
        case "search.performed":
        case "search.result_opened":
          add(`search|${s}`, e);
          break;
        case "assistant.asked":
        case "assistant.reply_acted":
        case "assistant.rated":
          add(`assistant|${s}`, e);
          break;
        case "error.raised":
        case "request.slow":
        case "request.failed":
        case "sync.late":
          add(`errors|${s}`, e);
          break;
        case "onboarding.viewed":
          add(`onbview|${str(p.step)}`, e);
          break;
        case "pricing.viewed":
          add(`pricing|${s}`, e);
          break;
        default:
          out.push(single(e, base(e, 1)));
      }
    }
    const finished = new Set(rows.filter((e) => e.event === "onboarding.step").map((e) => str(e.props.step)));
    for (const [key, es] of groups) {
      const [kind] = key.split("|");
      const first = es[0] as Ev;
      const last = es[es.length - 1] as Ev;
      const b = { ...base(first, es.length), t: first.ts, u: last.ts > first.ts ? last.ts : null };
      if (kind === "visit") {
        const paths = uniq(es.filter((e) => e.event === "page.viewed").map((e) => str(e.props.path)).filter(Boolean));
        const screens = uniq(es.filter((e) => e.event === "screen.viewed").map((e) => str(e.props.screen)).filter(Boolean));
        const where = [...paths, ...screens];
        if (!where.length && !es.some((e) => e.event === "feature.opened")) continue; // a bare session start or background
        const signedUp = signedUpAt != null && first.ts >= signedUpAt;
        const stage = where.length ? stageOfPath(where[0] as string, signedUp) : signedUp ? "study" : "arrived";
        const feats = uniq(es.filter((e) => e.event === "feature.opened").map((e) => str(e.props.feature)));
        out.push({
          ...b,
          id: `ev-visit-${first.ts}`,
          stage,
          kind: "visit",
          title: where.length === 1 ? `Opened ${where[0]}` : `Visited ${where.length} ${screens.length ? "screens" : "pages"}`,
          detail: where.slice(0, 5).join(" → ") + (where.length > 5 ? ` and ${where.length - 5} more` : ""),
          facts: [
            ["Length", b.u ? mins(b.u - b.t) : "a moment"],
            ...(() => {
              const d = first.session ? devices.get(first.session) : undefined;
              return d ? deviceFacts(d) : [];
            })(),
            ...(feats.length ? ([["Opened", feats.join(", ")]] as [string, string][]) : []),
            ["Pages", where.join(", ").slice(0, 400)],
          ],
        });
      } else if (kind === "notes") {
        const ms = es.reduce((n, e) => n + (Number(e.props.ms) || 0), 0);
        const sections = uniq(es.map((e) => str(e.props.section)).filter(Boolean));
        out.push({ ...b, id: `ev-notes-${first.ts}`, stage: "study", kind: "notes", title: `Read notes: ${str(first.props.topic) || "a topic"}`, detail: sections.length ? `${sections.length} sections` : null, facts: [["Time reading", mins(ms || (b.u ?? b.t) - b.t)], ["Sections", sections.join(", ").slice(0, 300) || "—"]] });
      } else if (kind === "slides") {
        out.push({ ...b, id: `ev-slides-${first.ts}`, stage: "study", kind: "slides", title: `Viewed slides: ${str(first.props.deck)}`, detail: `${es.length} slides`, facts: [["Slides", uniq(es.map((e) => str(e.props.n))).join(", ")]] });
      } else if (kind === "video") {
        const ended = es.some((e) => e.event === "video.ended");
        out.push({ ...b, id: `ev-video-${first.ts}`, stage: "study", kind: "video", title: `Watched a video${ended ? " to the end" : ""}`, detail: str(first.props.video), facts: [["Plays, pauses, seeks", String(es.length)]] });
      } else if (kind === "search") {
        const qs = uniq(es.filter((e) => e.event === "search.performed").map((e) => str(e.props.query)).filter(Boolean));
        const opened = es.filter((e) => e.event === "search.result_opened").length;
        out.push({ ...b, id: `ev-search-${first.ts}`, stage: "study", kind: "search", title: `Searched ${qs.length || 1} ${qs.length === 1 ? "time" : "times"}`, detail: qs.slice(0, 4).map((q) => `“${q}”`).join(", "), facts: [["Results opened", String(opened)]] });
      } else if (kind === "assistant") {
        const asked = es.filter((e) => e.event === "assistant.asked");
        const rated = es.filter((e) => e.event === "assistant.rated");
        out.push({
          ...b,
          id: `ev-assistant-${first.ts}`,
          stage: "ai",
          kind: "assistant",
          title: `Asked Assistant ${asked.length || es.length} ${asked.length === 1 ? "time" : "times"}`,
          detail: uniq(asked.map((e) => str(e.props.kind))).join(", ") || null,
          facts: [
            ["Taps on replies", uniq(es.filter((e) => e.event === "assistant.reply_acted").map((e) => str(e.props.act))).join(", ") || "—"],
            ["Rated", rated.length ? rated.map((e) => (e.props.up ? "helpful" : `not helpful${e.props.reasons ? ` (${str(e.props.reasons)})` : ""}`)).join(", ") : "—"],
          ],
        });
      } else if (kind === "errors") {
        const msgs = uniq(es.map((e) => str(e.props.message || e.props.route)).filter(Boolean));
        out.push({ ...b, id: `ev-err-${first.ts}`, stage: "signals", kind: "errors", bad: true, title: `${es.length} ${es.length === 1 ? "error or slow request" : "errors or slow requests"}`, detail: msgs[0] ?? null, facts: msgs.slice(0, 6).map((m, i) => [`#${i + 1}`, m.slice(0, 160)] as [string, string]) });
      } else if (kind === "flag") {
        out.push({ ...b, id: `ev-flag-${first.ts}`, stage: "voice", kind: "flags", title: `Flagged ${es.length} ${es.length === 1 ? "question" : "questions"}`, detail: null, facts: [["Questions", uniq(es.map((e) => str(e.props.qid))).join(", ").slice(0, 300)]] });
      } else if (kind === "pricing") {
        out.push({ ...b, id: `ev-pricing-${first.ts}`, stage: "plan", kind: "pricing.viewed", title: "Looked at the prices", detail: es.length > 1 ? `${es.length} times` : null, facts: [] });
      } else if (kind === "onbview") {
        const step = str(first.props.step);
        if (finished.has(step)) continue; // the step moment says it
        out.push({ ...b, id: `ev-onbview-${step}`, stage: "onboarding", kind: "onboarding.viewed", title: `Saw the “${step}” step, didn't finish it`, detail: es.length > 1 ? `seen ${es.length} times` : null, facts: [["Last seen", iso(last.ts) ?? ""]], bad: true });
      }
    }
    // Time on each onboarding step: from when it was first shown to when it was finished.
    const shown = new Map<string, number>();
    for (const e of rows) if (e.event === "onboarding.viewed" && !shown.has(str(e.props.step))) shown.set(str(e.props.step), e.ts);
    for (const m of out) if (m.kind === "onboarding.step") {
      const step = m.title.replace(/^Finished “|” step$/g, "");
      const from = shown.get(step);
      if (from && from < m.t) m.facts.push(["Time on the step", mins(m.t - from)]);
    }
    return out;
  }

  /** One event that stands on its own. */
  function single(e: Ev, b: Omit<M, "id" | "t" | "u" | "stage" | "kind" | "title" | "detail" | "facts">): M {
    const p = e.props;
    const m = (stage: JourneyStage, title: string, detail: string | null = null, extra: Partial<M> = {}): M => ({ ...b, id: `ev-${e.event}-${e.ts}`, t: e.ts, u: null, stage, kind: e.event, title, detail, facts: Object.entries(p).filter(([k, v]) => v !== "" && v != null && !HIDDEN_PROPS.has(k)).map(([k, v]) => [k, str(v).slice(0, 200)] as [string, string]), ...extra });
    switch (e.event) {
      case "site.landed":
        return m("arrived", `Landed on ${str(p.path) || "the site"}`, [p.via && `via ${str(p.via)}`, p.referrer_host && `from ${str(p.referrer_host)}`].filter(Boolean).join(" · ") || null, { milestone: true });
      case "referral.clicked":
        return m("arrived", `Followed a ${str(p.kind) || "referral"} link`, str(p.ref) || null);
      case "signup.started":
        return m("signup", "Started signing up", str(p.method) || null);
      case "signup.completed":
        return m("signup", "Signed up", str(p.method) || null, { milestone: true });
      case "identity.linked":
        return m("signup", "Their earlier visits joined to their account");
      case "onboarding.step":
        return m("onboarding", `Finished “${str(p.step)}” step`);
      case "supporter.check":
        return m("onboarding", `Supporter check: ${str(p.stage)}`);
      case "checkout.started":
        return m("plan", `Started checkout: ${str(p.months) || 1} ${Number(p.months) > 1 ? "months" : "month"}`, p.ref ? `code ${str(p.ref)}` : null);
      case "checkout.step":
        return m("plan", `Checkout: ${str(p.step)}`);
      case "checkout.abandoned":
        return m("plan", `Left the checkout at ${str(p.step)}`, null, { bad: true });
      case "payment.failed":
        return m("plan", "A payment failed", str(p.reason) || null, { bad: true });
      case "payment.confirmed":
        return m("plan", `Payment confirmed: ${money(p.amount)}`, `${str(p.months) || 1} month(s)`);
      case "practice.first_question":
        return m("study", "Answered their first question", null, { milestone: true });
      case "practice.tenth_question":
        return m("study", "Answered their tenth question", null, { milestone: true });
      case "membership.renewed":
        return m("account", "Renewed their plan");
      case "membership.lapsed":
        return m("account", "Their plan lapsed", null, { bad: true });
      case "membership.paused":
        return m("account", "Paused their plan");
      case "membership.resumed":
        return m("account", "Resumed their plan");
      case "user.returned":
        return m("account", `Came back after ${str(p.days)} days`);
      case "consent.changed":
        return m("account", p.research ? "Agreed to research use" : "Said no to research use");
      case "nudge.sent":
        return m("messages", `We sent a nudge: ${str(p.nudge)}`, str(p.kind) || null);
      case "nudge.opened":
        return m("messages", `Opened a nudge: ${str(p.nudge)}`);
      case "email.opened":
        return m("messages", `Opened an email: ${str(p.template)}`);
      case "email.clicked":
        return m("messages", `Clicked an email: ${str(p.template)}`);
      case "survey.shown":
        return m("voice", `Shown the survey: ${str(p.survey)}`);
      case "survey.answered":
        return m("voice", `Answered the survey: ${str(p.survey)}`, `${str(p.q)}: ${str(p.value)}`);
      case "survey.dismissed":
        return m("voice", `Dismissed the survey: ${str(p.survey)}`);
      case "exit.answered":
        return m("voice", "Told us why they're leaving", str(p.reason) || null, { bad: true });
      case "exam_result.reported":
        return m("voice", `Reported their exam result: ${str(p.outcome)}`, `${str(p.sitting)} · ${str(p.paper)}`);
      case "session.abandoned": {
        // Leaving after the last question isn't abandoning it; leaving part-way is.
        const at = Number(p.at) || 0;
        const of = Number(p.of) || 0;
        const kind = str(p.kind) || "session";
        const facts: [string, string][] = [["Kind", kind], ["Reached", of ? `${at} of ${of}` : String(at)]];
        return of && at >= of ? m("study", `Left a ${kind} after the last question`, `${of} ${of === 1 ? "question" : "questions"}`, { facts }) : m("study", `Left a ${kind} at ${at} of ${of}`, null, { bad: true, facts });
      }
      default:
        return m("signals", e.event);
    }
  }

  /** The database's side: every record of the user, as moments. */
  async function records(userId: string, since: number): Promise<{ moments: M[]; user: UserJourney["user"]; createdAt: number | null }> {
    const u = await db.get<{ id: string; email: string; name: string | null; google_sub: string | null; created_at: number | null }>("SELECT id, email, name, google_sub, created_at FROM users WHERE id = ?", [userId]);
    if (!u) throw new ApiError(404, "no_user", "No user with that id.");
    const [profile, membership] = await Promise.all([
      // Profile first, else the onboarding answers: a user who paid before finishing onboarding has only those (as admin.ts).
      db.get<{ first: string | null; last: string | null; school: string | null; exam: string | null; completed_at: number | null }>(
        `SELECT COALESCE(p.first, json_extract(o.state, '$.first')) AS first, COALESCE(p.last, json_extract(o.state, '$.last')) AS last,
           COALESCE(p.school, json_extract(o.state, '$.school')) AS school, COALESCE(p.exam, json_extract(o.state, '$.exam')) AS exam, p.completed_at
         FROM users u LEFT JOIN profiles p ON p.user_id = u.id LEFT JOIN onboarding o ON o.user_id = u.id WHERE u.id = ?`,
        [userId],
      ),
      db.get<{ plan: string | null; active_until: number | null; status: string | null }>("SELECT plan, active_until, status FROM memberships WHERE user_id = ?", [userId]),
    ]);
    const r = (sqlText: string, p: unknown[] = [userId, since]) => db.all<Record<string, unknown>>(sqlText, p as never[]);
    const [payments, grants, pauses, days, sessions, threads, roleplay, groups, reviews, reports, subs, tg, layouts, mails, referral] = await Promise.all([
      r("SELECT checkout_id, plan, kind, amount, status, created_at, paid_at FROM payments WHERE user_id = ? AND created_at >= ? ORDER BY created_at"),
      r("SELECT id, kind, days, reason, by_email, at FROM access_grants WHERE user_id = ? AND at >= ?"),
      r("SELECT id, scope, paused_at, resume_at, resumed_at, reason FROM membership_pauses WHERE user_id = ? AND paused_at >= ?"),
      r(
        "SELECT day, activity, COUNT(*) AS n, SUM(CASE WHEN correct >= items THEN 1 ELSE 0 END) AS right_n, MIN(at) AS first_at, MAX(at) AS last_at, GROUP_CONCAT(DISTINCT subject) AS subjects, GROUP_CONCAT(DISTINCT modality) AS formats FROM answers WHERE user_id = ? AND at >= ? GROUP BY day, activity ORDER BY first_at",
      ),
      r("SELECT id, kind, limit_s, created_at, submitted_at, result FROM study_sessions WHERE user_id = ? AND created_at >= ? AND kind = 'mock'"),
      r("SELECT id, title, mode, turns, created_at, updated_at FROM assistant_threads WHERE user_id = ? AND created_at >= ?"),
      r("SELECT id, case_id, mode, stage, total, started_at, updated_at, finished_at FROM roleplay_sessions WHERE user_id = ? AND started_at >= ?"),
      r("SELECT g.id, g.name, m.role, m.status, m.joined_at, m.left_at FROM study_group_members m JOIN study_groups g ON g.id = m.group_id WHERE m.user_id = ? AND m.joined_at >= ?"),
      r("SELECT id, rating, body, status, created_at FROM reviews WHERE user_id = ? AND created_at >= ?"),
      r("SELECT id, qid, CASE WHEN kind = 'school_differs' THEN 'school_differs' ELSE reason END AS reason, status, created_at FROM question_reports WHERE user_id = ? AND created_at >= ?"),
      r("SELECT id, subject, year, status, created_at FROM question_submissions WHERE user_id = ? AND created_at >= ?"),
      r("SELECT username, linked_at FROM chatbot_links WHERE user_id = ? AND linked_at >= ?"),
      r("SELECT id, from_layout, to_layout, via, at FROM layout_switches WHERE user_id = ? AND at >= ?"),
      r("SELECT id, kind, subject, status, error, created_at FROM email_log WHERE user_id = ? AND created_at >= ? ORDER BY created_at LIMIT 200"),
      r("SELECT referrer_user_id, checkout_id, days, status, created_at FROM referral_rewards WHERE referee_user_id = ? AND created_at >= ?"),
    ]);
    const out: M[] = [];
    const rec = (o: Omit<M, "source" | "channel" | "device" | "session" | "count" | "milestone" | "bad" | "ref" | "u"> & Partial<M>): void => {
      out.push({ source: "records", channel: null, device: null, session: null, count: 1, milestone: false, bad: false, ref: null, u: null, ...o });
    };
    const n = (v: unknown) => Number(v ?? 0);
    if (u.created_at && u.created_at >= since) rec({ id: "rec-user", t: u.created_at, stage: "signup", kind: "users", title: "Created their account", detail: u.google_sub ? "with Google" : "with an email code", facts: [["Email", u.email]], milestone: true });
    if (profile?.completed_at && profile.completed_at >= since)
      rec({ id: "rec-profile", t: profile.completed_at, stage: "onboarding", kind: "profiles", title: "Finished onboarding", detail: [profile.school, profile.exam].filter(Boolean).join(" · ") || null, facts: [["Name", [profile.first, profile.last].filter(Boolean).join(" ") || "—"]], milestone: true });
    let firstPaid = true;
    for (const p of payments) {
      const open = p.status === "open";
      rec({
        id: `rec-checkout-${str(p.checkout_id)}`,
        t: n(p.created_at),
        stage: "plan",
        kind: "payments",
        title: `Opened a checkout: ${money(p.amount)}`,
        detail: `${str(p.plan)} · ${str(p.kind)} · ${open ? "still open" : str(p.status)}`,
        facts: [["Checkout", str(p.checkout_id)], ["Status", str(p.status)]],
        bad: p.status === "failed" || p.status === "expired",
        ref: { type: "checkout", id: str(p.checkout_id) },
      });
      if (p.paid_at) {
        rec({ id: `rec-paid-${str(p.checkout_id)}`, t: n(p.paid_at), stage: "plan", kind: "payments", title: `Paid ${money(p.amount)}`, detail: `${mins(n(p.paid_at) - n(p.created_at))} after opening the checkout`, facts: [["Checkout", str(p.checkout_id)]], milestone: firstPaid, ref: { type: "checkout", id: str(p.checkout_id) } });
        firstPaid = false;
      }
    }
    for (const g of grants) rec({ id: `rec-grant-${str(g.id)}`, t: n(g.at), stage: "account", kind: "access_grants", title: `Given ${str(g.days)} days`, detail: str(g.reason) || null, facts: [["Kind", str(g.kind)], ["By", str(g.by_email)]] });
    for (const p of pauses) {
      rec({ id: `rec-pause-${str(p.id)}`, t: n(p.paused_at), stage: "account", kind: "membership_pauses", title: "Paused their plan", detail: str(p.reason) || null, facts: [["Scope", str(p.scope)], ["Back on", iso(n(p.resume_at)) ?? "—"]] });
      if (p.resumed_at) rec({ id: `rec-resume-${str(p.id)}`, t: n(p.resumed_at), stage: "account", kind: "membership_pauses", title: "Resumed their plan", detail: null, facts: [] });
    }
    let firstDay = true;
    for (const d of days) {
      const total = n(d.n);
      const right = n(d.right_n);
      rec({
        id: `rec-day-${str(d.day)}-${str(d.activity)}`,
        t: n(d.first_at),
        u: n(d.last_at) > n(d.first_at) ? n(d.last_at) : null,
        stage: "study",
        kind: "answers",
        title: `${str(d.activity) === "mock" ? "Mock" : str(d.activity) === "review" ? "Revised" : "Practised"}: ${total} ${total === 1 ? "answer" : "answers"}`,
        detail: `${Math.round((right / Math.max(1, total)) * 100)}% right · ${str(d.subjects).split(",").slice(0, 3).join(", ")}`,
        facts: [["Day", str(d.day)], ["Formats", str(d.formats).replace(/_/g, " ")], ["Subjects", str(d.subjects)]],
        count: total,
        milestone: firstDay,
      });
      firstDay = false;
    }
    for (const s of sessions) {
      const res = parse<{ score?: number; pct?: number; percent?: number; total?: number }>(s.result);
      const pct = res?.pct ?? res?.percent ?? null;
      const live = !s.submitted_at && now() - n(s.created_at) < (n(s.limit_s) ? n(s.limit_s) * 1000 + 15 * 60_000 : LIVE_MS);
      rec({
        id: `rec-mock-${str(s.id)}`,
        t: n(s.created_at),
        u: s.submitted_at ? n(s.submitted_at) : null,
        stage: "study",
        kind: "study_sessions",
        title: s.submitted_at ? `Sat a mock${pct != null ? `: ${Math.round(Number(pct))}%` : ""}` : live ? "Sitting a mock now" : "Started a mock, didn't submit it",
        detail: s.submitted_at ? mins(n(s.submitted_at) - n(s.created_at)) : live ? "not submitted yet" : null,
        facts: n(s.limit_s) ? [["Time limit", mins(n(s.limit_s) * 1000)]] : [],
        bad: !s.submitted_at && !live,
      });
    }
    let firstAssistant = true;
    for (const t of threads) {
      rec({ id: `rec-assistant-${str(t.id)}`, t: n(t.created_at), u: n(t.updated_at) > n(t.created_at) ? n(t.updated_at) : null, stage: "ai", kind: "assistant_threads", title: `Assistant: ${str(t.title) || "a chat"}`, detail: `${n(t.turns)} turns · ${str(t.mode)}`, facts: [], milestone: firstAssistant, ref: { type: "thread", id: str(t.id) } });
      firstAssistant = false;
    }
    for (const c of roleplay) {
      const live = !c.finished_at && now() - n(c.updated_at ?? c.started_at) < LIVE_MS;
      rec({
        id: `rec-roleplay-${str(c.id)}`,
        t: n(c.started_at),
        u: c.finished_at ? n(c.finished_at) : null,
        stage: "ai",
        kind: "roleplay_sessions",
        title: live ? `Roleplaying now: ${str(c.case_id)}` : `Roleplayed: ${str(c.case_id)}`,
        detail: c.total != null ? `${str(c.total)}% · ${str(c.mode)}` : `${live ? "at" : "stopped at"} ${str(c.stage)} · ${str(c.mode)}`,
        facts: [],
        bad: !c.finished_at && !live,
        ref: { type: "roleplay", id: str(c.id) },
      });
    }
    for (const g of groups) {
      rec({ id: `rec-group-${str(g.id)}`, t: n(g.joined_at), stage: "together", kind: "study_group_members", title: `Joined the group “${str(g.name)}”`, detail: str(g.role), facts: [["Status", str(g.status)]], ref: { type: "group", id: str(g.id) } });
      if (g.left_at) rec({ id: `rec-groupleft-${str(g.id)}`, t: n(g.left_at), stage: "together", kind: "study_group_members", title: `Left “${str(g.name)}”`, detail: null, facts: [] });
    }
    for (const v of reviews) rec({ id: `rec-review-${str(v.id)}`, t: n(v.created_at), stage: "voice", kind: "reviews", title: `Left a ${str(v.rating)}★ review`, detail: str(v.body).slice(0, 140) || null, facts: [["Status", str(v.status)]], ref: { type: "review", id: str(v.id) } });
    for (const q of reports) rec({ id: `rec-report-${str(q.id)}`, t: n(q.created_at), stage: "voice", kind: "question_reports", title: `Reported a question: ${str(q.reason)}`, detail: str(q.qid), facts: [["Status", str(q.status)]], ref: { type: "report", id: str(q.id) } });
    for (const s of subs) rec({ id: `rec-sub-${str(s.id)}`, t: n(s.created_at), stage: "voice", kind: "question_submissions", title: `Sent in a paper: ${str(s.subject)} ${str(s.year)}`.trim(), detail: str(s.status), facts: [], ref: { type: "submission", id: str(s.id) } });
    for (const x of tg) rec({ id: "rec-chatbot", t: n(x.linked_at), stage: "account", kind: "chatbot_links", title: "Linked Chatbot", detail: x.username ? `@${str(x.username)}` : null, facts: [] });
    for (const l of layouts) rec({ id: `rec-layout-${str(l.id)}`, t: n(l.at), stage: "account", kind: "layout_switches", title: `Switched to the ${str(l.to_layout)} layout`, detail: str(l.via) || null, facts: [["From", str(l.from_layout)]] });
    for (const m of mails) rec({ id: `rec-mail-${str(m.id)}`, t: n(m.created_at), stage: "messages", kind: "email_log", title: `We emailed: ${str(m.kind).replace(/_/g, " ")}`, detail: str(m.subject) || null, facts: [["Status", str(m.status)], ...(m.error ? ([["Error", str(m.error).slice(0, 200)]] as [string, string][]) : [])], bad: m.status === "failed" });
    for (const f of referral) rec({ id: `rec-ref-${str(f.checkout_id)}`, t: n(f.created_at), stage: "arrived", kind: "referral_rewards", title: "Came through a friend's referral", detail: `${str(f.days)} days for the friend · ${str(f.status)}`, facts: [["Friend", str(f.referrer_user_id)]] });
    const mu = membership;
    return {
      moments: out,
      createdAt: u.created_at,
      user: {
        id: u.id,
        email: u.email,
        name: [profile?.first, profile?.last].filter(Boolean).join(" ") || u.name,
        school: profile?.school ?? null,
        exam: profile?.exam ?? null,
        createdAt: iso(u.created_at),
        member: { active: !!mu && mu.status !== "paused" && (mu.active_until ?? 0) > now(), plan: mu?.plan ?? null, until: iso(mu?.active_until), status: mu?.status ?? null },
      },
    };
  }

  /** The whole journey for the last `days` (7 to 365), newest moments kept when there are too many. */
  async function of(userId: string, days = 90): Promise<UserJourney> {
    if (!ID.test(userId)) throw new ApiError(400, "bad_id", "That isn't a user id.");
    const d = Math.max(1, Math.min(365, Math.round(days)));
    const since = now() - d * DAY;
    const [rec, ev] = await Promise.all([records(userId, since), events(userId, d)]);
    const folded = ev.ok ? fold(ev.rows, rec.createdAt) : [];
    const all = [...folded, ...rec.moments].filter((m) => m.t >= since).sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
    const truncated = all.length > JOURNEY_MAX_MOMENTS;
    const kept = truncated ? all.slice(-JOURNEY_MAX_MOMENTS) : all;
    const moments: JourneyMoment[] = kept.map(({ t, u, ...m }) => ({ ...m, at: new Date(t).toISOString(), until: iso(u) }));
    const last = moments[moments.length - 1];
    return {
      user: rec.user,
      days: d,
      since: new Date(since).toISOString(),
      events: ev.ok ? { ok: true, count: ev.rows.length, anon: ev.anon } : ev,
      stages: JOURNEY_STAGES.map((stage) => ({ stage, label: JOURNEY_STAGE_LABELS[stage], moments: moments.filter((m) => m.stage === stage).length })),
      moments,
      truncated,
      last: last ? { at: last.at, stage: last.stage, title: last.title } : null,
    };
  }

  return { of };
}

export type Journey = ReturnType<typeof createJourney>;
