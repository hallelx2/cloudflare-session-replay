import {
  checkEvent,
  type ClientEvent,
  type DropReason,
  EVENT_CHANNELS,
  EVENT_LIMITS,
  type EventChannel,
  type EventName,
  type EventProps,
  withAgent,
} from "../shared";
import type { Env } from "./support";
import { ApiError } from "./support";
import type { Store } from "./support";
import type { Errors } from "./errors";
import { isStaff } from "./support";

/**
 * The event log's server side (the app Insights). Every client batch comes through `ingest` (POST
 * /events) and every server-side event through `track`; both check events against the shared list, attach who and
 * where they came from, and write each row to every sink: the Pipelines stream (the permanent raw archive in R2,
 * Parquet) and Analytics Engine (live dashboards, about three months). D1 never gets a row per event: the rows-written
 * budget is for the product, and daily rollups are how D1 sees this data.
 */

/** One event as it is stored: the same columns in the archive's schema (infra/events/stream-schema.json). */
export type EventRow = {
  id: string;
  event: EventName;
  v: number;
  /** When it happened on the device, and when the API took it; epoch milliseconds. */
  ts: number;
  received_at: number;
  anon: string | null;
  user_id: string | null;
  session: string | null;
  channel: EventChannel;
  app_version: string | null;
  school: string | null;
  course: string | null;
  exam: string | null;
  country: string | null;
  device: string | null;
  /** The the app team and its test accounts: kept for debugging, filtered out of every report. */
  excluded: boolean;
  props: Record<string, string | number | boolean>;
};

export type EventSink = { name: string; write(rows: EventRow[]): Promise<void> };

/** A Pipelines stream binding (wrangler.jsonc `pipelines`): send() resolves once the records are ingested. */
export type StreamBinding = { send(records: Record<string, unknown>[]): Promise<void> };
/** An Analytics Engine dataset binding (wrangler.jsonc `analytics_engine_datasets`). */
export type AnalyticsDataset = { writeDataPoint(p: { indexes?: string[]; blobs?: (string | null)[]; doubles?: number[] }): void };

/** The archive: every row, every column, as the stream's schema has them (props as JSON). */
export const streamSink = (stream: StreamBinding): EventSink => ({
  name: "stream",
  write: (rows) => stream.send(rows.map((r) => ({ ...r, props: r.props }))),
});

/**
 * Where each column sits in an Analytics Engine data point. AE is positional (blob1…blob20, double1…double20), so
 * this order is the read path's contract (admin Insights): append, never reorder.
 */
export const AE_BLOBS = ["event", "channel", "user_id", "anon", "session", "school", "course", "exam", "country", "device", "app_version", "excluded", "props", "id"] as const;
export const AE_DOUBLES = ["ts", "v", "ms", "correct", "items", "value", "at"] as const;
/** AE caps a data point's blobs at 16 KB in all; props are cut well under that. */
const AE_PROPS_MAX = 4000;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Live dashboards: one data point per row, indexed by the person (signed in or not), sampled by AE as it needs. */
export const analyticsSink = (ds: AnalyticsDataset): EventSink => ({
  name: "analytics",
  write: async (rows) => {
    for (const r of rows) {
      const blob: Record<(typeof AE_BLOBS)[number], string | null> = {
        event: r.event,
        channel: r.channel,
        user_id: r.user_id,
        anon: r.anon,
        session: r.session,
        school: r.school,
        course: r.course,
        exam: r.exam,
        country: r.country,
        device: r.device,
        app_version: r.app_version,
        excluded: r.excluded ? "1" : "0",
        props: JSON.stringify(r.props).slice(0, AE_PROPS_MAX),
        id: r.id,
      };
      const double: Record<(typeof AE_DOUBLES)[number], number> = {
        ts: r.ts,
        v: r.v,
        ms: num(r.props.ms),
        correct: num(r.props.correct),
        items: num(r.props.items),
        value: num(r.props.value),
        at: num(r.props.at),
      };
      ds.writeDataPoint({ indexes: [(r.user_id ?? r.anon ?? "none").slice(0, 96)], blobs: AE_BLOBS.map((k) => blob[k]), doubles: AE_DOUBLES.map((k) => double[k]) });
    }
  },
});

/** Rows kept in memory, for tests and local runs. */
export function memorySink(): EventSink & { rows: EventRow[] } {
  const rows: EventRow[] = [];
  return { name: "memory", rows, write: async (r) => void rows.push(...r) };
}

/** A per-key limiter (the Workers rate limiting binding in production): false means over the limit. */
export type Limiter = (key: string) => Promise<boolean>;
/** Wraps the rate limiting binding (wrangler.jsonc `ratelimits`). A binding error never blocks events. */
export const bindingLimiter =
  (rl: { limit(o: { key: string }): Promise<{ success: boolean }> }): Limiter =>
  async (key) => {
    try {
      return (await rl.limit({ key })).success;
    } catch {
      return true;
    }
  };

/** Who sent a batch, as the route knows it: the signed-in account (from the session, never the body) and the request. */
export type EventSender = { user: { id: string; email: string } | null; country: string | null; ua: string | null };

const ANON_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CLIENT_CHANNELS: readonly EventChannel[] = ["web", "admin", "android", "ios"];

/** A rough device class from the user agent, enough to split phones from laptops; never the full string. */
export function deviceOf(ua: string | null): string | null {
  if (!ua) return null;
  if (/ipad|tablet|kindle|silk|(android(?!.*mobile))/i.test(ua)) return "tablet";
  if (/mobi|iphone|ipod|android|opera mini|blackberry|windows phone/i.test(ua)) return "phone";
  return "desktop";
}

const clip = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export type IngestResult = { accepted: number; dropped: Partial<Record<DropReason | "duplicate", number>> };

export function createEvents({ store, env, now, sinks, limit, uuid = () => crypto.randomUUID(), errors }: {
  store: Store;
  env: Env;
  now: () => number;
  sinks: EventSink[];
  limit?: Limiter;
  uuid?: () => string;
  /** Where a browser's `error.raised` is grouped (R1): the Errors page. */
  errors?: Pick<Errors, "hit">;
}) {
  /** The programme a signed-in sender studies, read once per batch (one primary-key read on profiles). */
  const programmeOf = async (userId: string) =>
    (await store.get<{ school: string | null; course: string | null; exam: string | null }>("SELECT school, course, exam FROM profiles WHERE user_id = ?", [userId])) ?? {
      school: null,
      course: null,
      exam: null,
    };

  /**
   * Writes rows to every sink. The archive (the stream) is the record: if it fails the batch fails, so the client keeps
   * the events and sends them again (ids make the repeat harmless). The dashboards' sink is best effort.
   */
  async function write(rows: EventRow[]) {
    if (!rows.length) return;
    const results = await Promise.allSettled(sinks.map((s) => s.write(rows)));
    let archiveFailed = false;
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        const sink = sinks[i]?.name ?? "?";
        console.error(JSON.stringify({ msg: "events_sink_failed", sink, rows: rows.length, error: r.reason instanceof Error ? r.reason.message : String(r.reason) }));
        if (sink === "stream" || sink === "memory") archiveFailed = true;
      }
    });
    if (archiveFailed) throw new ApiError(503, "events_unavailable", "Events could not be stored. Try again shortly.", 30);
  }

  return {
    /**
     * A client's batch (POST /events). Bad events are dropped and counted, never the whole batch; a malformed batch is
     * a 400, an oversized one a 413, a sender over the rate limit a 429.
     */
    async ingest(body: unknown, sender: EventSender): Promise<IngestResult> {
      const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      const events = b.events;
      if (!Array.isArray(events)) throw new ApiError(400, "bad_batch", "Send { events: [...] }.");
      if (events.length > EVENT_LIMITS.batchMax) throw new ApiError(413, "batch_too_large", `At most ${EVENT_LIMITS.batchMax} events at a time.`);
      const anon = typeof b.anon === "string" && ANON_RE.test(b.anon) ? b.anon : null;
      if (!anon) throw new ApiError(400, "bad_anon", "A device id (anon) is required.");
      const channel = b.channel as EventChannel;
      if (!CLIENT_CHANNELS.includes(channel)) throw new ApiError(400, "bad_channel", `channel is one of ${CLIENT_CHANNELS.join(", ")}.`);
      if (limit && !(await limit(sender.user?.id ?? anon))) throw new ApiError(429, "slow_down", "Too many events. Try again in a minute.", 60);
      if (!events.length) return { accepted: 0, dropped: {} };

      const t = now();
      const dropped: IngestResult["dropped"] = {};
      const seen = new Set<string>();
      const programme = sender.user ? await programmeOf(sender.user.id) : { school: null, course: null, exam: null };
      const excluded = !!sender.user && isStaff(sender.user.email, env.adminEmails);
      const base = {
        anon,
        user_id: sender.user?.id ?? null,
        session: clip(b.session, 64),
        channel,
        app_version: clip(b.appVersion, 40),
        ...programme,
        country: clip(sender.country, 2),
        device: deviceOf(sender.ua),
        excluded,
        received_at: t,
      };
      const rows: EventRow[] = [];
      for (const raw of events as ClientEvent[]) {
        const c = checkEvent(raw, { now: t, fromClient: true });
        if (!c.ok) {
          dropped[c.reason] = (dropped[c.reason] ?? 0) + 1;
          continue;
        }
        const id = typeof raw.id === "string" && ID_RE.test(raw.id) ? raw.id : uuid();
        if (seen.has(id)) {
          dropped.duplicate = (dropped.duplicate ?? 0) + 1;
          continue;
        }
        seen.add(id);
        // The device context (R0): the agent the API saw fills what the page could not read itself.
        const props = c.name === "session.context" ? (withAgent(c.props, sender.ua) as typeof c.props) : c.props;
        rows.push({ id, event: c.name, v: c.v, ts: c.ts, props, ...base });
      }
      if (Object.keys(dropped).length) console.warn(JSON.stringify({ msg: "events_dropped", channel, app_version: base.app_version, dropped }));
      await write(rows);
      // A page's error joins its group (R1): the event log keeps the row, the Errors page keeps the count and who.
      if (errors)
        for (const r of rows)
          if (r.event === "error.raised") {
            const p = r.props as { message?: string; where?: string; fingerprint?: string; stack?: string };
            const where = String(p.where ?? "");
            await errors.hit({
              kind: "client",
              fingerprint: p.fingerprint,
              message: String(p.message ?? ""),
              where,
              stack: p.stack ?? null,
              at: r.ts,
              userId: base.user_id,
              anon,
              session: base.session,
              channel,
              build: base.app_version,
              device: base.device,
              path: where.includes(" ") ? where.slice(where.indexOf(" ") + 1) : where,
            });
          }
      // A link opened (board Referrals' "opened"): its owner sees how many devices opened it. One row per code and
      // device, the first time; the team's own opens are left out.
      if (!excluded)
        for (const r of rows)
          if (r.event === "referral.clicked") {
            const code = String((r.props as { ref?: unknown }).ref ?? "")
              .trim()
              .toUpperCase()
              .slice(0, 40);
            if (code) await store.run("INSERT INTO referral_opens (code, anon, first_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [code, anon, t]);
          }
      return { accepted: rows.length, dropped };
    },

    /**
     * An event only the server sees (a payment confirmed, a nudge sent, a bot answer). Never throws: losing an event
     * must never fail the work that caused it.
     */
    async track<N extends EventName>(
      name: N,
      props: EventProps<N>,
      ctx: { userId?: string | null; email?: string | null; channel?: "api" | "cron" | "bot"; session?: string | null; anon?: string | null } = {},
    ): Promise<void> {
      try {
        const t = now();
        const c = checkEvent({ name, ts: t, props: props as Record<string, unknown> }, { now: t, fromClient: false });
        if (!c.ok) {
          console.warn(JSON.stringify({ msg: "events_dropped", channel: ctx.channel ?? "api", event: name, reason: c.reason }));
          return;
        }
        const userId = ctx.userId ?? null;
        const programme = userId ? await programmeOf(userId) : { school: null, course: null, exam: null };
        let email = ctx.email ?? null;
        if (userId && email === null) email = (await store.get<{ email: string }>("SELECT email FROM users WHERE id = ?", [userId]))?.email ?? null;
        await write([
          {
            id: uuid(),
            event: c.name,
            v: c.v,
            ts: t,
            received_at: t,
            anon: ctx.anon ?? null,
            user_id: userId,
            session: ctx.session ?? null,
            channel: ctx.channel ?? "api",
            app_version: null,
            ...programme,
            country: null,
            device: null,
            excluded: !!email && isStaff(email, env.adminEmails),
            props: c.props,
          },
        ]);
      } catch (e) {
        console.error(JSON.stringify({ msg: "events_track_failed", event: name, error: e instanceof Error ? e.message : String(e) }));
      }
    },
  };
}
export type Events = ReturnType<typeof createEvents>;

/** Every channel a row can carry, for the read path's filters. */
export const ROW_CHANNELS = EVENT_CHANNELS;
