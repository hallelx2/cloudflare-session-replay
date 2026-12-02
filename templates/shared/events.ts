/**
 * The event log (the app Insights): one list of everything a user can do that we record, used by the web
 * app, the admin, the phone apps, the Chatbot bot, the API and the cron. One name per action, everywhere, or the data
 * is useless within a month. `EVENTS.md` in this folder is generated from this file (`bun scripts/events-doc.ts`).
 *
 * Rules every event keeps (the API drops anything that breaks them, and counts why):
 * - names are `noun.verb`, props are only the ones listed, each of its kind;
 * - never content: no question stems, options, answers, notes or Assistant messages, only ids and labels;
 * - never a secret or contact detail: no tokens, codes, passwords, card numbers, emails or phone numbers
 *   (`propRejected` below; a sign-in code is a secret, a referral code is not and is named `ref`).
 */

/** Where an event came from. The API sets it for its own events; clients name theirs. */
export const EVENT_CHANNELS = ["web", "admin", "android", "ios", "bot", "api", "cron"] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];

/**
 * A prop's kind: `s` a short label (≤ 200 characters), `t` a longer text (≤ 2,000: an error's stack), `n` a finite
 * number, `b` true or false. A trailing `?` makes it optional.
 */
type Kind = "s" | "t" | "n" | "b";
type PropSpec = Kind | `${Kind}?`;
type Spec = { v: number; about: string; props: Record<string, PropSpec>; server?: true };

function def<P extends Record<string, PropSpec>>(about: string, props: P): { v: number; about: string; props: P };
function def<P extends Record<string, PropSpec>>(about: string, props: P, o: { v?: number; server: true }): { v: number; about: string; props: P; server: true };
function def<P extends Record<string, PropSpec>>(about: string, props: P, o: { v?: number }): { v: number; about: string; props: P };
function def(about: string, props: Record<string, PropSpec>, o: { v?: number; server?: true } = {}): Spec {
  return { v: o.v ?? 1, about, props, ...(o.server ? { server: true as const } : {}) };
}

/** Every event, its version, what it means and its props. Add here first; bump `v` when a prop changes meaning. */
export const EVENTS = {
  // Sessions and navigation (milestone C)
  "page.viewed": def("A web or admin page was shown (route change included).", { path: "s", referrer: "s?" }),
  "screen.viewed": def("A phone app screen was shown.", { screen: "s" }),
  "app.foreground": def("The phone app came to the front.", {}),
  "app.background": def("The phone app went to the back, or the browser tab was hidden.", {}),
  "session.started": def("A new session began: first event after 30 minutes idle.", {}),
  "session.context": def("The device a session runs on, once per session (trace.ts DATA_INVENTORY says what and why).", {
    kind: "s?",
    os: "s?",
    os_version: "s?",
    browser: "s?",
    browser_version: "s?",
    model: "s?",
    screen: "s?",
    viewport: "s?",
    dpr: "n?",
    connection: "s?",
    lang: "s?",
    tz: "s?",
    theme: "s?",
    site: "s?",
    build: "s?",
    standalone: "b?",
  }),
  "session.ended": def("A session closed: its active time and screens.", { active_ms: "n", screens: "n" }),
  "feature.opened": def("A feature was opened from the navigation (intel, mocks, groups, review, assistant…).", { feature: "s" }),
  "identity.linked": def("An anonymous visitor signed in; ties their earlier events to the account.", {}, { server: true }),

  // Every question (milestone B)
  "question.shown": def("A question appeared on screen or was sent by the bot.", { qid: "s", session: "s?", position: "n?", modality: "s", activity: "s" }),
  "answer.changed": def("The user changed a choice before submitting (a T/F limb, an SBA option, an EMQ item).", {
    qid: "s",
    item: "s?",
    from: "s?",
    to: "s",
    // time on the question so far; absent when unknown (past the 2-hour limit)
    ms: "n?",
  }),
  "numeracy.submitted": def("A numeracy drill was handed in (time up or by the user): how many were right of how many, and how long it took.", {
    stage: "s",
    items: "n",
    correct: "n",
    ms: "n",
    // the kinds missed, comma-joined (tablets,drip), for what to practise next
    missed: "s?",
    timed_out: "n",
  }),
  "answer.submitted": def("An answer was submitted: time on the question (visible time only), confidence and result.", {
    qid: "s",
    ms: "n?",
    confidence: "s?",
    correct: "n",
    items: "n",
    attempt: "n?",
    modality: "s",
    activity: "s",
  }),
  "solution.revealed": def("The worked answer was opened.", { qid: "s", before_answer: "b" }),
  "solution.read": def("How long the worked answer was on screen, and how far it was scrolled.", { qid: "s", ms: "n", scrolled_pct: "n?" }),
  "question.flagged": def("The user flagged a question for later.", { qid: "s" }),
  "question.skipped": def("The user moved on without answering.", { qid: "s", position: "n?" }),
  "image.zoomed": def("A picture test's image was opened large.", { qid: "s" }),
  "specimen.toggled": def("A worked answer's 3D specimen was switched on or off (text only).", { qid: "s", on: "b" }),
  "session.abandoned": def("A practice set, mock or bot exam was left unfinished.", { session: "s?", kind: "s", at: "n", of: "n" }),

  // Study content (milestone C)
  "topic.opened": def("A study topic's page was opened.", { topic: "s" }),
  "notes.section_viewed": def("A notes section was on screen; visible time.", { topic: "s", section: "s", ms: "n" }),
  "notes.scrolled": def("Notes reached a depth mark (25, 50, 75, 100).", { topic: "s", pct: "n" }),
  "notes.left": def("The user left a topic's notes; where they stopped.", { topic: "s", section: "s?" }),
  "slide.viewed": def("A lesson slide was shown; time on it.", { deck: "s", n: "n", ms: "n" }),
  "video.played": def("A lesson video played.", { video: "s", at: "n" }),
  "video.paused": def("A lesson video paused.", { video: "s", at: "n" }),
  "video.seeked": def("The user jumped in a video (rewinds show the confusing parts).", { video: "s", from: "n", to: "n" }),
  "video.rate_changed": def("Playback speed changed.", { video: "s", rate: "n" }),
  "video.ended": def("A lesson video played to the end.", { video: "s" }),
  "video.left": def("The user left a video before the end.", { video: "s", at: "n", of: "n" }),
  "search.performed": def("A search ran. The query is normalised; one that looks like an email or phone number is dropped.", {
    query: "s",
    scope: "s",
    results: "n",
  }),
  "search.result_opened": def("A search result was opened.", { query: "s", rank: "n" }),
  "assistant.asked": def("A question to Assistant (ids only; the message stays where Assistant keeps it).", { kind: "s", qid: "s?", topic: "s?" }),
  "assistant.reply_acted": def("A tap on a Assistant reply's bar: copy, again, simpler, deeper, quiz, save.", { act: "s" }),
  "assistant.rated": def("A Assistant reply marked helpful or not, and what was wrong (labels only, never the user's note).", { up: "b", reasons: "s?" }),

  // Messages and lifecycle (milestone D, –3185)
  "nudge.sent": def("A reminder, notification or Chatbot nudge went out.", { nudge: "s", kind: "s", local_hour: "n" }, { server: true }),
  "nudge.opened": def("A nudge was tapped or its link opened.", { nudge: "s", kind: "s" }),
  "email.opened": def("An email's open pixel loaded (Apple Mail inflates this; clicks are the main number).", { email: "s", template: "s" }, { server: true }),
  "email.clicked": def("A link in an email was followed.", { email: "s", template: "s", link: "n" }, { server: true }),
  "site.landed": def("A visitor arrived on the site.", { path: "s", via: "s?", referrer_host: "s?" }),
  "signup.started": def("Sign-in began.", { method: "s" }),
  "signup.completed": def("A new account was made.", { method: "s" }, { server: true }),
  "onboarding.step": def("An onboarding step was finished.", { step: "s" }),
  "onboarding.viewed": def("An onboarding step was shown: with onboarding.step, the time spent on each step.", { step: "s" }),
  "track.started": def("A user chose to lay out their postings by weeks (PLAN-postings, ).", { where: "s" }),
  "track.saved": def("A user's posting track was saved: how many postings, and where (PLAN-postings, ).", { blocks: "n", where: "s" }),
  "supporter.check": def("The MB3PrepBot supporter check at the plan: opened, linked, found or none.", { stage: "s" }),
  "practice.first_question": def("A user answered their first question ever.", {}, { server: true }),
  "practice.tenth_question": def("A user answered their tenth question.", {}, { server: true }),
  "pricing.viewed": def("The plans page was shown.", {}),
  "checkout.started": def("Checkout began.", { months: "n", ref: "s?" }),
  "checkout.step": def("A checkout step was reached.", { step: "s" }),
  "checkout.abandoned": def("Checkout was left at a step.", { step: "s" }),
  "payment.failed": def("A payment failed.", { reason: "s" }),
  "payment.confirmed": def("A payment was confirmed by the payment provider.", { months: "n", amount: "n" }, { server: true }),
  "membership.renewed": def("A membership was paid again.", {}, { server: true }),
  "membership.lapsed": def("A membership ran out.", {}, { server: true }),
  "membership.paused": def("A membership was paused.", {}, { server: true }),
  "membership.resumed": def("A paused membership was resumed.", {}, { server: true }),
  "user.returned": def("A user came back after days away.", { days: "n" }, { server: true }),
  "referral.clicked": def("A referral or ambassador link was opened.", { ref: "s", kind: "s" }),

  // Quality (milestone E)
  // Roleplay by voice in the browser: one per turn, so time to first sound is measured, never guessed.
  "roleplay.turn_timed": def("A spoken Roleplay turn: how long from the user's last word to the turn being sent, the reply arriving and the first sound.", {
    session: "s",
    stage: "s",
    // finished phrases the recogniser gave that were joined into this one turn
    phrases: "n",
    // the user's last word → the turn sent (the coalescing wait)
    wait_ms: "n",
    // the turn sent → the reply back from the API
    reply_ms: "n?",
    // the user's last word → the first sound, filler or reply; absent when nothing was spoken
    first_sound_ms: "n?",
    filler: "b",
    // turns already waiting in the queue when this one was sent
    queued: "n",
  }),
  "error.raised": def("Something broke on screen or in a handler.", { message: "s", where: "s", fingerprint: "s", stack: "t?" }),
  "perf.vitals": def("A Web Vital for a page (LCP, INP, CLS, TTFB).", { name: "s", value: "n", path: "s" }),
  "request.slow": def("An API call took more than 3 seconds.", { route: "s", ms: "n", status: "n", request: "s?" }),
  "request.failed": def("An API call failed.", { route: "s", status: "n", ms: "n?", request: "s?" }),
  "sync.late": def("Events or answers queued offline were sent late.", { queued_ms: "n", count: "n" }),

  // The user's own voice (milestone F, –3188; 's exit question)
  "survey.shown": def("A short survey was offered.", { survey: "s" }),
  "survey.answered": def("A survey question was answered.", { survey: "s", q: "s", value: "s" }),
  "survey.dismissed": def("A survey was closed without answering.", { survey: "s" }),
  "exam_result.reported": def("A user reported a paper's result.", { sitting: "s", paper: "s", outcome: "s" }, { server: true }),
  "exit.answered": def("Why a membership ended, in the user's words (a reason id).", { reason: "s" }),
  "consent.changed": def("The user changed their research consent.", { research: "b" }, { server: true }),

  // Experiments (milestone H)
  "experiment.exposed": def("The user saw one arm of an experiment.", { experiment: "s", arm: "s", unit: "s" }),
} as const satisfies Record<string, Spec>;

export type EventName = keyof typeof EVENTS;
export const EVENT_NAMES = Object.keys(EVENTS) as EventName[];

type KindType<K> = K extends "n" | "n?" ? number : K extends "b" | "b?" ? boolean : string;
type Optional<P> = { [K in keyof P]: P[K] extends `${string}?` ? K : never }[keyof P];
type Required_<P> = Exclude<keyof P, Optional<P>>;
/** The props an event takes, typed from the list: `track("answer.submitted", { qid, ms, … })`. */
export type EventProps<N extends EventName> = { [K in Required_<(typeof EVENTS)[N]["props"]>]: KindType<(typeof EVENTS)[N]["props"][K]> } & {
  [K in Optional<(typeof EVENTS)[N]["props"]>]?: KindType<(typeof EVENTS)[N]["props"][K]> | null;
};
/** Events a client may send. The API's own (`server`) are refused from clients: only the server knows they happened. */
export type ClientEventName = { [N in EventName]: (typeof EVENTS)[N] extends { server: true } ? never : N }[EventName];

export const EVENT_LIMITS = {
  /** Events in one POST /events. */
  batchMax: 50,
  /** Bytes in one POST /events body. */
  bodyMax: 64 * 1024,
  /** A label prop's length; a text prop's. */
  labelMax: 200,
  textMax: 2000,
  /** How far an event's time may sit in the past (an offline queue replayed late) or the future (a wrong clock). */
  pastMs: 7 * 86_400_000,
  futureMs: 10 * 60_000,
  /** A new session after this long without an event. */
  idleMs: 30 * 60_000,
} as const;

/**
 * One event as a client sends it: its name, when it happened, its props, and its own id (made on the device), so a
 * batch sent twice (a beacon on close, then a retry from the saved queue) is counted once.
 */
export type ClientEvent = { name: string; ts: number; props?: Record<string, unknown>; id?: string };

/** What every client batch carries once, beside its events. */
export type EventBatch = {
  events: ClientEvent[];
  /** A random id kept on the device: ties a visitor's events together before and after sign-in. */
  anon: string;
  session?: string | null;
  channel: EventChannel;
  appVersion?: string | null;
};

/** Why an event was dropped; the API counts these so a broken client shows up. */
export type DropReason = "unknown_event" | "server_event" | "bad_time" | "bad_prop" | "missing_prop" | "secret_prop" | "contact_value";

const SECRET_KEY = /token|password|passcode|otp|secret|cookie|authorization|card|cvv|pin$|^code$/i;
const EMAIL_LIKE = /[^\s@/?&=]+@[^\s@/?&=]+\.[^\s@/?&=]{2,}/g;
/** Nigerian mobiles (0803…, +234803…) and international numbers written with a +. */
const PHONE_LIKE = /(?:\+?234|\b0)[789][01]\d{8}\b|\+\d{10,14}\b/g;
/** A prop name that would carry a secret. */
export const propRejected = (key: string) => SECRET_KEY.test(key);
/** A value that holds an email address or a phone number: contact details never enter the log. */
export const contactLike = (value: string) => new RegExp(EMAIL_LIKE.source).test(value) || new RegExp(PHONE_LIKE.source).test(value);
/** The value with every email address and phone number replaced by a marker. */
export const redactContacts = (value: string) => value.replace(EMAIL_LIKE, "[email]").replace(PHONE_LIKE, "[phone]");
/**
 * The free-text props, the only ones a person can type into or that can echo something typed: a search query with a
 * contact detail in it is dropped with its event; anywhere else the detail is redacted. Ids and labels (qid, topic…)
 * are made by the app and never checked, so a long qid is never mistaken for a phone number.
 */
const FREE_TEXT: Record<string, "drop" | "redact"> = { query: "drop", message: "redact", stack: "redact", referrer: "redact", path: "redact" };

/** An event checked against the list: its clean props, or why it was dropped. */
export function checkEvent(
  e: ClientEvent,
  o: { now: number; fromClient: boolean },
): { ok: true; name: EventName; v: number; ts: number; props: Record<string, string | number | boolean> } | { ok: false; reason: DropReason } {
  const spec = (EVENTS as Record<string, Spec>)[e?.name];
  if (!spec) return { ok: false, reason: "unknown_event" };
  if (o.fromClient && spec.server) return { ok: false, reason: "server_event" };
  if (typeof e.ts !== "number" || !Number.isFinite(e.ts) || e.ts < o.now - EVENT_LIMITS.pastMs || e.ts > o.now + EVENT_LIMITS.futureMs)
    return { ok: false, reason: "bad_time" };
  const raw = e.props && typeof e.props === "object" ? e.props : {};
  const props: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(raw)) if (propRejected(key) && !(key in spec.props)) return { ok: false, reason: "secret_prop" };
  for (const [key, ps] of Object.entries(spec.props)) {
    const kind = ps[0] as Kind;
    const optional = ps.endsWith("?");
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined || value === null) {
      if (optional) continue;
      return { ok: false, reason: "missing_prop" };
    }
    if (kind === "n") {
      if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false, reason: "bad_prop" };
      props[key] = value;
    } else if (kind === "b") {
      if (typeof value !== "boolean") return { ok: false, reason: "bad_prop" };
      props[key] = value;
    } else {
      if (typeof value !== "string") return { ok: false, reason: "bad_prop" };
      let text = value;
      const free = FREE_TEXT[key];
      if (free && contactLike(text)) {
        if (free === "drop") return { ok: false, reason: "contact_value" };
        text = redactContacts(text);
      }
      props[key] = text.slice(0, kind === "t" ? EVENT_LIMITS.textMax : EVENT_LIMITS.labelMax);
    }
  }
  return { ok: true, name: e.name as EventName, v: spec.v, ts: Math.round(e.ts), props };
}

/** A search query as it is logged: lowercase, spaces collapsed, at most 120 characters. */
export const normaliseQuery = (q: string) => q.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120);

// ─── The client tracker: one queue, the same on web, admin and the phone apps ───────────────────────────────────

/** Where the tracker keeps its queue between page loads or app launches (localStorage, AsyncStorage). Optional. */
export type TrackerStorage = { load(): Promise<string | null> | string | null; save(value: string): Promise<void> | void };

export type TrackerOptions = {
  channel: EventChannel;
  appVersion?: string | null;
  /** Sends one batch; resolves true when the server took it. A false or a throw keeps the events for the next try. */
  send(batch: EventBatch): Promise<boolean>;
  /** Sends one batch while the page is closing (navigator.sendBeacon); true when the browser queued it. */
  beacon?(batch: EventBatch): boolean;
  storage?: TrackerStorage;
  /** The device's anonymous id, made once and kept (a cookie or AsyncStorage). */
  anon: string;
  now?: () => number;
  uuid?: () => string;
  /** Flush after this many events, or this long after the first unsent one. */
  maxBatch?: number;
  flushMs?: number;
  /** The most events kept while offline; the oldest are dropped beyond it. */
  maxQueue?: number;
  /**
   * The device context, sent once per session as `session.context` (R0). May be async (a browser asks
   * for the phone model). A throw or an empty answer sends nothing.
   */
  context?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Called with the session id on every event, so a web page can keep the `app_visit` cookie alive (trace.ts). */
  onActive?: (session: string) => void;
  /** A session already running on this device (the `app_visit` cookie a site's Worker set), taken up when a new one would start. */
  adopt?: () => string | null;
  /** Timers, injectable for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

const QUEUE_KEY_VERSION = 1;

/**
 * The client side of the event log: `track()` puts an event on a queue, which is sent in batches of
 * `maxBatch` or every `flushMs`, and by beacon when the page hides. Unsent events survive a reload through `storage`
 * and are replayed with their own times. A new session starts after 30 minutes without an event.
 */
export function createTracker(o: TrackerOptions) {
  const now = o.now ?? Date.now;
  const uuid = o.uuid ?? (() => globalThis.crypto.randomUUID());
  const maxBatch = o.maxBatch ?? 20;
  const flushMs = o.flushMs ?? 10_000;
  const maxQueue = o.maxQueue ?? 500;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let queue: (ClientEvent & { id: string; session: string })[] = [];
  let session = "";
  let last = 0;
  let timer: unknown = null;
  let sending = false;
  let loaded: Promise<void> | null = null;

  const persist = () => {
    if (!o.storage) return;
    try {
      // the session and its last event go with the queue, so a page load inside 30 minutes keeps the same session
      void o.storage.save(JSON.stringify({ v: QUEUE_KEY_VERSION, queue, session, last }));
    } catch {
      // Storage full or blocked (private mode): the queue lives in memory only.
    }
  };
  /** Restores a saved queue, and the earlier page's session when it was active within the idle limit. */
  const restore = (raw: string | null) => {
    try {
      const saved = raw ? (JSON.parse(raw) as { v?: number; queue?: typeof queue; session?: string; last?: number }) : null;
      if (saved?.v !== QUEUE_KEY_VERSION) return;
      // the session carries on only if this page hasn't begun its own
      if (!session && typeof saved.session === "string" && saved.session && typeof saved.last === "number" && now() - saved.last <= EVENT_LIMITS.idleMs) {
        session = saved.session;
        last = saved.last;
      }
      if (Array.isArray(saved.queue)) {
        // The saved queue may already hold events this page queued before the load finished: keep each id once.
        const have = new Set(queue.map((e) => e.id));
        queue = [...saved.queue.filter((e) => e && typeof e.id === "string" && !have.has(e.id)), ...queue].slice(-maxQueue);
      }
    } catch {
      // A corrupt saved queue is dropped, never thrown.
    }
  };
  const load = () =>
    (loaded ??= (async () => {
      if (!o.storage) return;
      try {
        restore(await o.storage.load());
      } catch {
        // Storage unreadable: start afresh.
      }
    })());
  // Storage that answers at once (a browser's localStorage) is read now, before the first event, so the first event of
  // a page joins the earlier page's session instead of starting a new one.
  if (o.storage) {
    try {
      const first = o.storage.load();
      if (!(first && typeof (first as Promise<unknown>).then === "function")) {
        restore(first as string | null);
        loaded = Promise.resolve();
      }
    } catch {
      // unreadable now: load() tries again
    }
  }

  const schedule = () => {
    if (timer !== null || !queue.length) return;
    timer = setTimer(() => {
      timer = null;
      void flush();
    }, flushMs);
  };

  /** Splits the queue into batches by session: a batch carries one session id. */
  const nextBatch = (): { batch: EventBatch; count: number } | null => {
    const first = queue[0];
    if (!first) return null;
    const s = first.session;
    let count = 0;
    while (count < queue.length && count < maxBatch && queue[count]?.session === s) count++;
    const events = queue.slice(0, count).map(({ id, name, ts, props }) => ({ id, name, ts, ...(props ? { props } : {}) }));
    return { batch: { events, anon: o.anon, session: s || null, channel: o.channel, appVersion: o.appVersion ?? null }, count };
  };

  async function flush(opts: { beacon?: boolean } = {}): Promise<void> {
    await load();
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (opts.beacon && o.beacon) {
      // The page is closing: hand everything to the browser now, batch by batch, without waiting for answers.
      let next = nextBatch();
      while (next) {
        if (!o.beacon(next.batch)) break;
        queue = queue.slice(next.count);
        next = nextBatch();
      }
      persist();
      return;
    }
    if (sending) return;
    sending = true;
    try {
      let next = nextBatch();
      while (next) {
        let ok = false;
        try {
          ok = await o.send(next.batch);
        } catch {
          ok = false;
        }
        if (!ok) break;
        queue = queue.slice(next.count);
        persist();
        next = nextBatch();
      }
    } finally {
      sending = false;
      schedule();
    }
  }

  /** A running session the page may join instead of starting its own: never the one that just went idle. */
  function adopted(had: string): string | null {
    try {
      const a = o.adopt?.();
      return a && a !== had && /^[A-Za-z0-9_-]{8,64}$/.test(a) ? a : null;
    } catch {
      return null;
    }
  }

  /** Queues the session's device context once it is known, timed at the session's start. */
  function describe(s: string, t: number) {
    if (!o.context) return;
    void (async () => {
      try {
        const props = await o.context?.();
        if (!props) return;
        const clean = Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined && v !== null && v !== ""));
        if (!Object.keys(clean).length) return;
        queue.push({ id: uuid(), name: "session.context", ts: t, session: s, props: clean });
        if (queue.length > maxQueue) queue = queue.slice(-maxQueue);
        persist();
        schedule();
      } catch {
        // a context that can't be read is left out
      }
    })();
  }

  function push(name: string, props: Record<string, unknown> | undefined) {
    const t = now();
    if (!session || t - last > EVENT_LIMITS.idleMs) {
      const had = session;
      const taken = adopted(had);
      session = taken ?? uuid();
      queue.push({ id: uuid(), name: "session.started", ts: t, session });
      describe(session, t);
    }
    last = t;
    try {
      o.onActive?.(session);
    } catch {
      // a cookie that can't be written loses nothing but the join to server pages
    }
    const clean = props ? Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined && v !== null)) : undefined;
    queue.push({ id: uuid(), name, ts: t, session, ...(clean && Object.keys(clean).length ? { props: clean } : {}) });
    if (queue.length > maxQueue) queue = queue.slice(-maxQueue);
    persist();
    if (queue.length >= maxBatch) void flush();
    else schedule();
  }

  return {
    /** Record an event. Typed from the list: an unknown name or a missing prop fails to compile. */
    track<N extends ClientEventName>(name: N, ...props: keyof EventProps<N> extends never ? [] : [EventProps<N>]) {
      push(name, props[0] as Record<string, unknown> | undefined);
    },
    flush,
    /** The current session's id, or "" before the first event. */
    session: () => session,
    /** Events waiting to be sent (tests and the debug panel). */
    pending: () => queue.length,
    /** Loads anything saved by an earlier page or launch and sends it. Call once at start. */
    async start() {
      await load();
      if (queue.length) void flush();
    },
  };
}
export type Tracker = ReturnType<typeof createTracker>;
