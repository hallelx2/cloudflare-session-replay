/**
 * One id from tap to query (PLAN-replay.md R0). A **session** is one visit: made on the device (the event
 * tracker) or by a site's Worker, kept in the `app_visit` cookie with a sliding 30-minute life on the web, and in memory
 * on the phone. Every API call carries it as `x-app-session`. The API makes a **request id** for every request and
 * answers with it as `x-app-request`, so a user's event, the API's log line and (from R2) every query that
 * request ran can be joined.
 *
 * Once a session, the client reports its **device context** (`session.context`): what is needed to see the screen the
 * user saw and to reproduce a fault on the same kind of device. What each field is, why we keep it, who sees it and
 * for how long is `DATA_INVENTORY` below: a field is collected only when it is listed there (a test holds that).
 */

export const SESSION_HEADER = "x-app-session";
export const REQUEST_HEADER = "x-app-request";
export const VISIT_COOKIE = "app_visit";
/** A session ends after this long without activity: the event log's idle limit (EVENT_LIMITS.idleMs). */
export const SESSION_IDLE_S = 30 * 60;

const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** A session id as a client may send it: 8–64 letters, digits, `-` or `_` (a UUID fits). Anything else is ignored. */
export const isSessionId = (v: unknown): v is string => typeof v === "string" && SESSION_ID.test(v);

/** The `Set-Cookie` value that starts or extends a web session (host-only, every path, sent on top-level visits). */
export function visitCookie(id: string, o: { secure?: boolean } = {}): string {
  return `${VISIT_COOKIE}=${id}; Path=/; Max-Age=${SESSION_IDLE_S}; SameSite=Lax${o.secure === false ? "" : "; Secure"}`;
}

/** One cookie's value from a `Cookie` header, or null. */
export function cookieValue(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return part.slice(i + 1).trim();
      }
    }
  }
  return null;
}

/** The session id a `Cookie` header carries, when it is a valid one. */
export const visitFromCookie = (header: string | null | undefined): string | null => {
  const v = cookieValue(header, VISIT_COOKIE);
  return isSessionId(v) ? v : null;
};

/** The session header to send, or nothing when there is no valid session. */
export const sessionHeaders = (id: string | null | undefined): Record<string, string> => (isSessionId(id) ? { [SESSION_HEADER]: id } : {});

// ─── Device context ───────────────────────────────────────────────────────────────────────────────────────────────

export type ParsedAgent = {
  kind: "phone" | "tablet" | "desktop" | null;
  os: string | null;
  os_version: string | null;
  browser: string | null;
  browser_version: string | null;
  model: string | null;
};

const v = (s: string | undefined | null) => (s ? s.replace(/_/g, ".") : null);

/**
 * What a user agent says about the device: its class, OS and version, browser and version, and the model where the
 * agent names one (Android). The agent string itself is never kept. Unknowns are null, never guessed.
 */
export function parseUserAgent(ua: string | null | undefined): ParsedAgent {
  const out: ParsedAgent = { kind: null, os: null, os_version: null, browser: null, browser_version: null, model: null };
  if (!ua) return out;
  out.kind = /ipad|tablet|kindle|silk|(android(?!.*mobile))/i.test(ua) ? "tablet" : /mobi|iphone|ipod|android|opera mini|blackberry|windows phone/i.test(ua) ? "phone" : "desktop";

  let m: RegExpExecArray | null;
  if ((m = /\b(iPhone|iPad|iPod)\b.*?\bOS (\d+(?:_\d+){0,2})/.exec(ua))) {
    out.os = m[1] === "iPad" ? "iPadOS" : "iOS";
    out.os_version = v(m[2]);
    out.model = m[1] ?? null;
  } else if ((m = /\bAndroid (\d+(?:\.\d+){0,2})(?:;\s*([^;)]+?))?(?:\s+Build\/[^;)]*)?[;)]/.exec(ua))) {
    out.os = "Android";
    out.os_version = m[1] ?? null;
    const model = m[2]?.trim();
    // Chrome's reduced agent says "K" for every model; a locale ("en-us") is not a model either.
    out.model = model && model !== "K" && !/^[a-z]{2}(-[a-z]{2})?$/i.test(model) && !/^wv$/i.test(model) ? model : null;
  } else if ((m = /\bWindows NT (\d+\.\d+)/.exec(ua))) {
    out.os = "Windows";
    out.os_version = m[1] ?? null;
  } else if ((m = /\bMac OS X (\d+(?:[._]\d+){0,2})/.exec(ua))) {
    out.os = "macOS";
    out.os_version = v(m[1]);
  } else if (/\bCrOS\b/.test(ua)) {
    out.os = "ChromeOS";
  } else if (/\bLinux\b/.test(ua)) {
    out.os = "Linux";
  }

  // Order matters: Edge, Opera, Samsung and in-app browsers all say Chrome and Safari too.
  const browsers: [string, RegExp][] = [
    ["Opera Mini", /\bOpera Mini\/(\d+(?:\.\d+)?)/],
    ["Edge", /\bEdg(?:e|A|iOS)?\/(\d+(?:\.\d+)?)/],
    ["Opera", /\b(?:OPR|OPT)\/(\d+(?:\.\d+)?)/],
    ["Samsung Internet", /\bSamsungBrowser\/(\d+(?:\.\d+)?)/],
    ["Facebook", /\bFBAV\/(\d+(?:\.\d+)?)/],
    ["Instagram", /\bInstagram (\d+(?:\.\d+)?)/],
    ["WhatsApp", /\bWhatsApp\/(\d+(?:\.\d+)?)/],
    ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+(?:\.\d+)?)/],
    ["Chrome", /\b(?:Chrome|CriOS)\/(\d+(?:\.\d+)?)/],
    ["Safari", /\bVersion\/(\d+(?:\.\d+)?).*\bSafari\//],
  ];
  for (const [name, re] of browsers) {
    const b = re.exec(ua);
    if (b) {
      out.browser = name;
      out.browser_version = b[1] ?? null;
      break;
    }
  }
  if (out.browser === "Chrome" && /;\s*wv\)/.test(ua)) out.browser = "Android WebView";
  return out;
}

/** The props of a `session.context` event (all optional: a client sends what it can know). */
export type SessionContext = {
  kind?: string;
  os?: string;
  os_version?: string;
  browser?: string;
  browser_version?: string;
  model?: string;
  screen?: string;
  viewport?: string;
  dpr?: number;
  connection?: string;
  lang?: string;
  tz?: string;
  theme?: string;
  site?: string;
  build?: string;
  standalone?: boolean;
};

type Nav = {
  userAgent?: string;
  language?: string;
  connection?: { effectiveType?: string; saveData?: boolean };
  userAgentData?: { getHighEntropyValues?(hints: string[]): Promise<{ model?: string; platform?: string; platformVersion?: string; mobile?: boolean }> };
};

/**
 * The device context a web page can see: screen and window size, pixel ratio, connection, language, time zone,
 * colour scheme, whether it runs installed, and (Chromium, asked once) the phone model and exact OS version the
 * reduced user agent hides. The OS and browser from the agent are added by the API when it takes the event, so the
 * agent string never needs to leave the page. Empty outside a browser.
 */
export async function webSessionContext(site: string, build?: string | null): Promise<SessionContext> {
  const w = globalThis as unknown as {
    navigator?: Nav;
    screen?: { width?: number; height?: number };
    innerWidth?: number;
    innerHeight?: number;
    devicePixelRatio?: number;
    matchMedia?: (q: string) => { matches: boolean };
  };
  if (!w.navigator) return {};
  const nav = w.navigator;
  const ctx: SessionContext = { site };
  if (build) ctx.build = build.slice(0, 80);
  if (w.screen?.width && w.screen.height) ctx.screen = `${w.screen.width}x${w.screen.height}`;
  if (w.innerWidth && w.innerHeight) ctx.viewport = `${w.innerWidth}x${w.innerHeight}`;
  if (w.devicePixelRatio) ctx.dpr = Math.round(w.devicePixelRatio * 100) / 100;
  const conn = nav.connection;
  if (conn?.effectiveType) ctx.connection = conn.saveData ? `${conn.effectiveType} (data saver)` : conn.effectiveType;
  if (nav.language) ctx.lang = nav.language.slice(0, 20);
  try {
    ctx.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // no Intl time zone: left out
  }
  try {
    ctx.theme = w.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    if (w.matchMedia?.("(display-mode: standalone)").matches) ctx.standalone = true;
  } catch {
    // no matchMedia: left out
  }
  try {
    const hi = await nav.userAgentData?.getHighEntropyValues?.(["model", "platform", "platformVersion"]);
    if (hi?.model) ctx.model = hi.model.slice(0, 80);
    if (hi?.platform) ctx.os = hi.platform.slice(0, 40);
    if (hi?.platformVersion) ctx.os_version = hi.platformVersion.slice(0, 20);
  } catch {
    // refused or unsupported: the agent's own reading is used
  }
  return ctx;
}

/**
 * The tracker hooks a web page uses (R0): the device context once a session, the `app_visit` cookie kept
 * alive on every event so the site's server sends the same session with its API calls, and a session a site's Worker
 * already started taken up. Inert outside a browser.
 */
export function browserSession(site: string, build?: string | null) {
  const g = globalThis as unknown as { document?: { cookie: string }; location?: { protocol?: string } };
  const secure = g.location?.protocol === "https:";
  return {
    context: () => webSessionContext(site, build),
    onActive: (session: string) => {
      if (g.document && isSessionId(session)) g.document.cookie = visitCookie(session, { secure });
    },
    adopt: () => (g.document ? visitFromCookie(g.document.cookie) : null),
  };
}

/**
 * A `session.context` event's props filled from the agent the API saw, where the client did not say: the client's
 * own reading wins (it can ask for the exact model and OS version), the agent fills the rest.
 */
export function withAgent(props: Record<string, unknown>, ua: string | null | undefined): Record<string, unknown> {
  const a = parseUserAgent(ua);
  const out = { ...props };
  for (const k of ["kind", "os", "os_version", "browser", "browser_version", "model"] as const) {
    if ((out[k] === undefined || out[k] === null || out[k] === "") && a[k]) out[k] = a[k];
  }
  return out;
}

// ─── What we collect, and why ─────────────────────────────────────────────────────────────────────────────────────

export type DataField = {
  /** The field's name where it is stored. */
  field: string;
  /** What it holds, in plain words. */
  what: string;
  /** Why the app keeps it: the help it gives the user or the product. */
  why: string;
  /** Who can see it. */
  who: "admins" | "the user and admins" | "nobody (joins records only)";
  /** How long it is kept. */
  kept: string;
};

const EVENT_LOG = "90 days (the event log)";
const SUPPORT = "Support and fixes: to see the screen the user saw and reproduce a fault on the same kind of device";

/**
 * Every field the session and device context collects (R0). The privacy notice (R8) is written from this list, and a
 * `session.context` prop that is not listed here fails the shared tests. Never listed, so never collected: the raw
 * user agent string, IP addresses, precise location, contacts, other apps, or anything typed.
 */
export const DATA_INVENTORY: readonly DataField[] = [
  { field: "session", what: "A random id for one visit, renewed after 30 minutes idle", why: "Joins one visit's screens, API calls and errors in order", who: "nobody (joins records only)", kept: EVENT_LOG },
  { field: "request", what: "A random id the API gives each request", why: "Joins an error the user saw to the server's record of that exact request", who: "nobody (joins records only)", kept: "30 days (logs and traces)" },
  { field: "kind", what: "Phone, tablet or desktop", why: "Layout faults differ by device class; drop-off by device", who: "admins", kept: EVENT_LOG },
  { field: "os", what: "Operating system (Android, iOS, Windows…)", why: SUPPORT, who: "admins", kept: EVENT_LOG },
  { field: "os_version", what: "Operating system version", why: SUPPORT, who: "admins", kept: EVENT_LOG },
  { field: "browser", what: "Browser or in-app browser (Chrome, Safari, WhatsApp…)", why: SUPPORT, who: "admins", kept: EVENT_LOG },
  { field: "browser_version", what: "Browser version", why: SUPPORT, who: "admins", kept: EVENT_LOG },
  { field: "model", what: "Phone model where the device reports it (e.g. SM-A155F)", why: "Faults specific to a phone; which phones users use, so we test on them", who: "admins", kept: EVENT_LOG },
  { field: "screen", what: "Screen size in pixels", why: "Replay at the user's size; layout faults", who: "admins", kept: EVENT_LOG },
  { field: "viewport", what: "Window size in pixels when the visit began", why: "Replay at the user's size; layout faults", who: "admins", kept: EVENT_LOG },
  { field: "dpr", what: "Pixel ratio", why: "Pictures and text drawn as the user saw them", who: "admins", kept: EVENT_LOG },
  { field: "connection", what: "Connection speed class (4g, 3g…) and data saver", why: "Slow pages and failed loads on weak networks; how heavy pages may be", who: "admins", kept: EVENT_LOG },
  { field: "lang", what: "Device language setting", why: "Wording and formats that suit the user", who: "admins", kept: EVENT_LOG },
  { field: "tz", what: "Device time zone", why: "Streaks, deadlines and reminders at the user's own time", who: "admins", kept: EVENT_LOG },
  { field: "theme", what: "Light or dark preference", why: "Replay in the colours the user saw", who: "admins", kept: EVENT_LOG },
  { field: "site", what: "Which the app site or app (classic, the site, v3, phone)", why: "Know which code drew the screen", who: "admins", kept: EVENT_LOG },
  { field: "build", what: "The app version or deploy the user had", why: "Replay with the exact code they ran; know if a fix reached them", who: "admins", kept: EVENT_LOG },
  { field: "standalone", what: "Whether the site runs installed to the home screen", why: "Installed and in-browser visits behave differently", who: "admins", kept: EVENT_LOG },
  // What broke (R1): the error itself, never what was on the page or typed.
  { field: "error_message", what: "The error a page or the API raised, with numbers, ids and quoted values taken out", why: "Group the same fault across users and fix it once", who: "admins", kept: "180 days after it was last seen" },
  { field: "error_where", what: "The site and page (or API route) where it broke, ids taken out", why: "Find the screen or route to fix", who: "admins", kept: "180 days after it was last seen" },
  { field: "error_stack", what: "The first lines of the error's stack trace, without query strings", why: "Find the line of code that failed", who: "admins", kept: "180 days after it was last seen" },
  { field: "error_hit", what: "That this user, in this visit and request, met the error (at most 5 a visit)", why: "Replay the visit that hit it and tell the user once it is fixed", who: "admins", kept: "30 days" },
  { field: "request_timing", what: "How long a slow or failed API call took, and its status", why: "Find what was slow for the user and on which route", who: "admins", kept: EVENT_LOG },
  // How the server answered (R2): timings and counts, never a statement's values or a response body.
  { field: "trace_summary", what: "One line per API call: route, status, time taken, and how many database reads and writes, outside calls and storage calls it made", why: "See which routes are slow or failing for users, and what a fix changed", who: "admins", kept: "90 days (Analytics Engine)" },
  { field: "trace_spans", what: "For a slow, failed or replayed call: each database statement's shape (values replaced by ?), outside call's address without its query, and storage or service call, with its time and rows", why: "Show the step that made a user's request slow or fail, under the screen they were on", who: "admins", kept: "30 days (trace store)" },
  // The steps of a visit (R3): what was tapped and shown, never what was typed or paid content.
  { field: "replay_steps", what: "The steps of a visit in order: screens opened, what was tapped (found by its place on the page, never its text), choices picked, scrolling and focus, keys like Enter, with their timing; for typed fields only how many characters", why: "Play back the visit that broke, through our own app, to find the cause and check the fix on the user's own case", who: "admins", kept: "30 days (recordings), the last 3 minutes only unless something broke or the user is followed for a support case" },
  { field: "replay_responses", what: "What the API answered during a recorded visit, with answers, explanations, solutions, contact details and codes taken out (kept by reference)", why: "Draw the same screens again in replay without calling anyone or showing paid content", who: "admins", kept: "30 days (recordings)" },
];
