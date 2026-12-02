/*
 * Session replay, the recorder (R3).
 *
 * We wrote every app, so we never film the screen: we record what went into it (the steps a user took, in order,
 * with their timing, and what the API answered) and play it back through our own app later (R4). This file is the one
 * definition every site and the API share: the step and chunk shapes, what is masked, the limits, and the browser
 * recorder itself.
 *
 * What is never recorded (DATA_INVENTORY in trace.ts, the privacy notice's "visit diagnostics"): anything typed (only
 * how many characters, and which field), passwords, payment details, and paid content: answers, explanations and
 * solutions travel by reference (their ids), never their text (`stripForReplay`).
 *
 * Two modes, set by the API for each visit (`GET /me/replay`): "ring" keeps the last few minutes in memory and sends
 * them only when something breaks; "full" sends everything as it happens (an admin is watching this user for a
 * support case, or the visit was sampled). "off" records nothing.
 */

/** Sent on API calls of a fully recorded visit, so the API keeps its answers to them (the site's server forwards it). */
export const RECORD_HEADER = "x-app-record";
/** The cookie a server-rendered site sets so its server-side calls carry RECORD_HEADER too. */
/**
 * A play of a recorded visit (R4): the token a replayed page's server sends with every API call, and the step
 * being played (epoch ms on the user's clock). The API answers such a call from the recording, never live.
 */
/** Where a play is served (apps/site-router): the admin frames it, and the API, the MCP and the player name it. */
export const REPLAY_ORIGIN = "https://replay.example.com";
export const PLAY_HEADER = "x-app-replay";
export const PLAY_AT_HEADER = "x-app-replay-at";
export const RECORD_COOKIE = "app_rec";

export const REPLAY_MODES = ["off", "ring", "full"] as const;
export type ReplayMode = (typeof REPLAY_MODES)[number];

export const REPLAY_LIMITS = {
  /** The most one upload may weigh. */
  bodyMax: 256 * 1024,
  /** The most steps one chunk carries. */
  stepsPerChunk: 400,
  /** Chunks one session may send (a long full recording: ~400 × 400 steps). */
  chunksPerSession: 400,
  /** What the ring keeps before an error flushes it. */
  ringMs: 3 * 60_000,
  /** Steps the ring holds at most, whatever their age. */
  ringSteps: 1500,
  /** A full recording sends at least this often. */
  flushMs: 10_000,
  /** Any string in a recorded answer is cut to this. */
  stringMax: 2000,
  /** An API answer bigger than this (as JSON) is kept as its shape only. */
  responseMax: 64 * 1024,
  /** How long recordings are kept (R8, owner decision 1). */
  keepDays: 30,
} as const;

/** What the user did, or what the page did for them. `t` is ms from the chunk's session start. */
export type ReplayStep =
  | { t: number; k: "route"; path: string }
  | { t: number; k: "tap"; sel: string; x?: number; y?: number }
  /** Typed text is never kept: which field, and how long its value is. Choices (radios, checkboxes, selects) are kept. */
  | { t: number; k: "input"; sel: string; len?: number; value?: string; checked?: boolean }
  | { t: number; k: "scroll"; sel: string; x: number; y: number }
  | { t: number; k: "focus"; sel: string }
  | { t: number; k: "key"; sel: string; key: string }
  | { t: number; k: "resize"; w: number; h: number }
  | { t: number; k: "visible"; on: boolean }
  | { t: number; k: "net"; method: string; path: string; status: number; ms: number; request?: string; body?: unknown }
  | { t: number; k: "error"; message: string };

/** A step before its time is stamped. */
export type StepInput = ReplayStep extends infer S ? (S extends ReplayStep ? Omit<S, "t"> : never) : never;

export type ReplayChunk = {
  session: string;
  /** 0, 1, 2… per session. */
  seq: number;
  /** Why it was sent: the ring on an error, a full recording's regular send, or the page going away. */
  reason: "error" | "full" | "end";
  site: string;
  build?: string | null;
  /** When the session's recording started (epoch ms): `t` counts from here, and replay sets the clock to it. */
  started: number;
  /** The seed Math.random ran on, so replay draws the same numbers. */
  seed: number;
  viewport: { w: number; h: number; dpr: number };
  steps: ReplayStep[];
};

/** Keys whose values never leave the device or the API in a recording: paid content and anything private. */
const PRIVATE_KEY =
  /^(answer|answers|correct|correct_?option|key|keys|explanation|explanations|solution|solutions|reasoning|rationale|worked|worked_?answer|model_?answer|marking|mark_?scheme|why|teaching|note_?text|notes_?html|email|phone|token|access_?token|refresh_?token|secret|password|code|otp|card|pan|cvv|account_?number|bvn|nin|address)$/i;

/**
 * An API answer as a recording keeps it: private and paid fields become "[ref]" (the ids beside them stay, so the
 * replay can name what was shown), long strings are cut, and a huge answer keeps only its shape.
 */
export function stripForReplay(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[deep]";
  if (typeof value === "string") return value.length > REPLAY_LIMITS.stringMax ? `${value.slice(0, REPLAY_LIMITS.stringMax)}…` : value;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 500).map((v) => stripForReplay(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = PRIVATE_KEY.test(k) && v !== null && v !== undefined ? "[ref]" : stripForReplay(v, depth + 1);
  return out;
}

/** The API answer to keep for a recorded request: stripped, or only its shape when it is too big. */
export function recordedBody(value: unknown): unknown {
  const stripped = stripForReplay(value);
  let size = 0;
  try {
    size = JSON.stringify(stripped)?.length ?? 0;
  } catch {
    return "[unserialisable]";
  }
  return size > REPLAY_LIMITS.responseMax ? { "[too big]": size, shape: shapeOf(stripped) } : stripped;
}

function shapeOf(v: unknown, depth = 0): unknown {
  if (depth > 3) return "…";
  if (Array.isArray(v)) return [`${v.length} items`, v.length ? shapeOf(v[0], depth + 1) : null];
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).slice(0, 40).map((k) => [k, shapeOf((v as Record<string, unknown>)[k], depth + 1)]));
  return typeof v;
}

const SESSION = /^[A-Za-z0-9_-]{8,64}$/;
/** The recorder's and the event log's own uploads: never recorded as steps (they would record themselves). */
const OWN_TRAFFIC = /\/(replay|events)(\/|\?|$)|\/me\/replay/;
const STEP_KINDS = new Set(["route", "tap", "input", "scroll", "focus", "key", "resize", "visible", "net", "error"]);

/** Checks an upload from the outside world; answers the chunk to keep, or why it was refused. */
export function checkChunk(x: unknown): { ok: true; chunk: ReplayChunk } | { ok: false; reason: string } {
  if (!x || typeof x !== "object") return { ok: false, reason: "not_an_object" };
  const c = x as Record<string, unknown>;
  if (typeof c.session !== "string" || !SESSION.test(c.session)) return { ok: false, reason: "bad_session" };
  if (!Number.isInteger(c.seq) || (c.seq as number) < 0 || (c.seq as number) >= REPLAY_LIMITS.chunksPerSession) return { ok: false, reason: "bad_seq" };
  if (c.reason !== "error" && c.reason !== "full" && c.reason !== "end") return { ok: false, reason: "bad_reason" };
  if (typeof c.site !== "string" || !/^[a-z0-9-]{1,24}$/.test(c.site)) return { ok: false, reason: "bad_site" };
  if (typeof c.started !== "number" || !Number.isFinite(c.started)) return { ok: false, reason: "bad_started" };
  if (!Array.isArray(c.steps) || c.steps.length > REPLAY_LIMITS.stepsPerChunk) return { ok: false, reason: "bad_steps" };
  for (const s of c.steps) {
    if (!s || typeof s !== "object" || typeof (s as ReplayStep).t !== "number" || !STEP_KINDS.has((s as ReplayStep).k)) return { ok: false, reason: "bad_step" };
    // typed text never travels: an input step may carry a value only for a choice (no length given)
    const st = s as Record<string, unknown>;
    if (st.k === "input" && typeof st.value === "string" && st.len !== undefined) return { ok: false, reason: "typed_text" };
  }
  const v = (c.viewport ?? {}) as Record<string, unknown>;
  const chunk: ReplayChunk = {
    session: c.session,
    seq: c.seq as number,
    reason: c.reason,
    site: c.site,
    build: typeof c.build === "string" ? c.build.slice(0, 64) : null,
    started: c.started,
    seed: typeof c.seed === "number" ? c.seed >>> 0 : 0,
    viewport: { w: Number(v.w) || 0, h: Number(v.h) || 0, dpr: Number(v.dpr) || 1 },
    steps: (c.steps as ReplayStep[]).map((s) => (s.k === "net" ? { ...s, body: s.body === undefined ? undefined : recordedBody(s.body) } : s)),
  };
  return { ok: true, chunk };
}

/** A small, fast seeded generator: the page's Math.random while recorded, and again in replay. */
export function replayRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type ElementLike = {
  tagName?: string;
  id?: string;
  getAttribute?(n: string): string | null;
  parentElement?: ElementLike | null;
  children?: ArrayLike<unknown>;
};

/**
 * A stable way to find the same element again in replay: its test id, then an id, then a labelled control, then a
 * short path of tags with positions. Never the element's text (it may be a question or an answer).
 */
export function selectorOf(el: ElementLike | null | undefined): string {
  if (!el || !el.tagName) return "";
  const parts: string[] = [];
  let cur: ElementLike | null | undefined = el;
  for (let depth = 0; cur?.tagName && depth < 6; depth++) {
    const tag = cur.tagName.toLowerCase();
    const testId = cur.getAttribute?.("data-testid");
    if (testId) return [`[data-testid="${testId}"]`, ...parts].join(" > ");
    if (cur.id && /^[A-Za-z][\w-]{0,40}$/.test(cur.id) && !/\d{4,}/.test(cur.id)) return [`#${cur.id}`, ...parts].join(" > ");
    const name = cur.getAttribute?.("name");
    if (name && (tag === "input" || tag === "select" || tag === "textarea" || tag === "button")) return [`${tag}[name="${name}"]`, ...parts].join(" > ");
    const parent: ElementLike | null | undefined = cur.parentElement;
    let nth = 1;
    if (parent?.children) {
      const kids = Array.from(parent.children as ArrayLike<ElementLike>);
      nth = kids.filter((k) => k.tagName === cur?.tagName).indexOf(cur) + 1;
    }
    parts.unshift(nth > 1 ? `${tag}:nth-of-type(${nth})` : tag);
    if (tag === "body") break;
    cur = parent;
  }
  return parts.join(" > ");
}

export type RecorderDeps = {
  site: string;
  build?: string | null;
  session: () => string | null;
  /** The visit's mode, from the API's `GET /me/replay`. */
  mode: () => Promise<ReplayMode>;
  send: (chunk: ReplayChunk, o: { beacon: boolean }) => Promise<void> | void;
  /** Requests whose answers are kept: the API's own (path prefix or full origin). */
  api: string;
  now?: () => number;
  win?: Window & typeof globalThis;
};

/**
 * Starts recording this page (a browser only). Returns a handle: `error(message)` flushes the ring (wire it to the
 * error reporter), `route(path)` records a client-side navigation, `stop()` takes every listener off.
 */
export function startRecorder(d: RecorderDeps) {
  const win = d.win ?? (globalThis as Window & typeof globalThis);
  const now = d.now ?? (() => Date.now());
  const doc = win.document;
  let mode: ReplayMode = "ring";
  let started = now();
  const seed = Math.floor(Math.random() * 2 ** 32) >>> 0;
  let seq = 0;
  let steps: ReplayStep[] = [];
  let sentErrors = 0;
  const off: (() => void)[] = [];
  const realRandom = win.Math.random;
  win.Math.random = replayRandom(seed);
  off.push(() => {
    win.Math.random = realRandom;
  });

  const push = (s: StepInput) => {
    if (mode === "off") return;
    steps.push({ ...s, t: now() - started } as ReplayStep);
    if (mode === "ring") {
      const cutoff = now() - started - REPLAY_LIMITS.ringMs;
      while (steps.length > REPLAY_LIMITS.ringSteps || (steps[0] && steps[0].t < cutoff)) steps.shift();
    } else if (steps.length >= REPLAY_LIMITS.stepsPerChunk) void flush("full");
  };

  const flush = async (reason: ReplayChunk["reason"], beacon = false) => {
    const session = d.session();
    if (!session || !steps.length || seq >= REPLAY_LIMITS.chunksPerSession) return;
    const out = steps.splice(0, REPLAY_LIMITS.stepsPerChunk);
    const chunk: ReplayChunk = { session, seq: seq++, reason, site: d.site, build: d.build ?? null, started, seed, viewport: { w: win.innerWidth, h: win.innerHeight, dpr: win.devicePixelRatio || 1 }, steps: out };
    try {
      await d.send(chunk, { beacon });
    } catch {
      // a lost chunk is lost; recording must never break the page
    }
  };

  const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, opts: AddEventListenerOptions = { capture: true, passive: true }) => {
    doc.addEventListener(type, fn as EventListener, opts);
    off.push(() => doc.removeEventListener(type, fn as EventListener, opts));
  };
  const target = (e: Event) => e.target as unknown as ElementLike & { type?: string; value?: string; checked?: boolean };

  on("click", (e) => push({ k: "tap", sel: selectorOf(target(e)), x: Math.round(e.clientX), y: Math.round(e.clientY) }));
  on("change", (e) => {
    const el = target(e);
    const tag = el.tagName?.toLowerCase();
    const type = (el.type ?? "").toLowerCase();
    const choice = tag === "select" || type === "radio" || type === "checkbox";
    // a choice (an option picked) is kept; typed text never is, only its length
    if (choice) push({ k: "input", sel: selectorOf(el), value: String(el.value ?? "").slice(0, 80), checked: el.checked });
    else push({ k: "input", sel: selectorOf(el), len: String(el.value ?? "").length });
  });
  on("focusin", (e) => push({ k: "focus", sel: selectorOf(target(e)) }));
  on("keydown", (e) => {
    if (["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) push({ k: "key", sel: selectorOf(target(e)), key: e.key });
  });
  let scrollAt = 0;
  on("scroll", (e) => {
    const t = now();
    if (t - scrollAt < 250) return;
    scrollAt = t;
    const el = e.target as unknown as (ElementLike & { scrollLeft?: number; scrollTop?: number }) | Document;
    if (el === doc) push({ k: "scroll", sel: "window", x: Math.round(win.scrollX), y: Math.round(win.scrollY) });
    else push({ k: "scroll", sel: selectorOf(el as ElementLike), x: Math.round((el as { scrollLeft?: number }).scrollLeft ?? 0), y: Math.round((el as { scrollTop?: number }).scrollTop ?? 0) });
  });
  const onResize = () => push({ k: "resize", w: win.innerWidth, h: win.innerHeight });
  win.addEventListener("resize", onResize);
  off.push(() => win.removeEventListener("resize", onResize));
  const onVisible = () => {
    push({ k: "visible", on: doc.visibilityState === "visible" });
    if (doc.visibilityState === "hidden" && mode === "full") void flush("end", true);
  };
  doc.addEventListener("visibilitychange", onVisible);
  off.push(() => doc.removeEventListener("visibilitychange", onVisible));

  // What the API answered this page: kept stripped, with the request id that joins it to the server's trace (R2).
  const realFetch = win.fetch;
  if (realFetch) {
    const recording = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const ours = url.startsWith(d.api) && !OWN_TRAFFIC.test(url);
      if (!ours || mode === "off") return realFetch(input, init);
      const at = now();
      const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
      const res = await realFetch(input, init);
      const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
      let body: unknown;
      try {
        if ((res.headers.get("content-type") ?? "").includes("json")) body = await res.clone().json();
      } catch {
        body = undefined;
      }
      push({ k: "net", method, path, status: res.status, ms: now() - at, request: res.headers.get("x-app-request") ?? undefined, body: body === undefined ? undefined : recordedBody(body) });
      return res;
    };
    win.fetch = Object.assign(recording, { preconnect: (realFetch as { preconnect?: unknown }).preconnect }) as typeof fetch;
    off.push(() => {
      win.fetch = realFetch;
    });
  }

  const timer = win.setInterval(() => {
    if (mode === "full") void flush("full");
  }, REPLAY_LIMITS.flushMs);
  off.push(() => win.clearInterval(timer));
  const onHide = () => {
    if (mode === "full") void flush("end", true);
  };
  win.addEventListener("pagehide", onHide);
  off.push(() => win.removeEventListener("pagehide", onHide));

  push({ k: "route", path: win.location.pathname });
  push({ k: "resize", w: win.innerWidth, h: win.innerHeight });
  void d
    .mode()
    .then((m) => {
      mode = m;
      if (m === "off") steps = [];
      if (m === "full") started = Math.min(started, now());
    })
    .catch(() => {
      mode = "ring";
    });

  return {
    get mode() {
      return mode;
    },
    route: (path: string) => push({ k: "route", path }),
    /** Something broke: the ring (or the rest of a full recording) goes now, at most 3 times a page. */
    error: (message: string) => {
      push({ k: "error", message: message.slice(0, 300) });
      if (sentErrors++ < 3) void flush(mode === "full" ? "full" : "error");
    },
    flush: (beacon = false) => flush(mode === "full" ? "full" : "end", beacon),
    steps: () => steps.slice(),
    stop: () => {
      for (const f of off.splice(0)) f();
    },
  };
}

export type Recorder = ReturnType<typeof startRecorder>;
