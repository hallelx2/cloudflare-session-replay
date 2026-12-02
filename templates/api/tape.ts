import type { Param } from "./support";

/*
 * A request's tape (R6): what one API request read and was told, so it can be run again on a laptop
 * against the data as it was, never against production.
 *
 * D1 Time Travel cannot restore into a separate database (measured 2 Dec 2026: the docs say a restore overwrites the
 * database in place, and fork or clone is "in the future"), so the plan's fallback is built: while a fully recorded
 * visit's request runs, the store and the outbound fetch write down each statement with its parameters and the rows
 * D1 returned, and each outbound call with its answer. `rerun.ts` seeds a local SQLite from the tape and answers the
 * same calls from it: model calls and the payment provider are never called again.
 *
 * Only a visit the API opened in full keeps its tapes (a followed user, a support case: audited, 30 days). Secrets
 * never reach a tape: no request header but its content type, no parameter of a statement on a credential (session
 * tokens, sign-in codes, keys), no column named like one, and payment and contact fields in outbound answers are
 * masked. Sizes are capped; a request past the cap keeps what fitted and says how much it dropped.
 */

export const TAPE_VERSION = 1;

export const TAPE_LIMITS = {
  /** The whole tape, as JSON. */
  bytes: 2_000_000,
  /** Rows kept per statement: a read past this keeps its first rows and says how many it cut. */
  rows: 500,
  /** Statements and calls on one tape. */
  entries: 1500,
  /** An outbound answer's body, as text. */
  fetchBody: 256_000,
  /** The request's own body. */
  requestBody: 64_000,
} as const;

export type TapeStatement = {
  /** Order on the tape, across statements and calls. */
  i: number;
  kind: "d1";
  op: "get" | "all" | "run" | "batch";
  sql: string;
  params: Param[];
  /** What D1 returned (get and all: the rows; batch: each statement's rows). */
  rows?: unknown[];
  batch?: { sql: string; params: Param[]; rows: unknown[] }[];
  /** Rows past TAPE_LIMITS.rows that were not kept. */
  cut?: number;
  error?: string;
  /** The parameters were masked (a statement on a credential): it is never answered from the tape. */
  masked?: true;
};

export type TapeFetch = {
  i: number;
  kind: "fetch";
  method: string;
  /** Origin and path: never the query string (it can hold keys). */
  url: string;
  /** SHA-256 of the request body, to tell two calls to one address apart. */
  bodyHash?: string;
  status?: number;
  contentType?: string;
  body?: string;
  cut?: true;
  error?: string;
};

export type TapeEntry = TapeStatement | TapeFetch;

export type Tape = {
  v: typeof TAPE_VERSION;
  request: string;
  session: string | null;
  userId: string | null;
  /** When the request started: the re-run's clock starts here. */
  at: number;
  method: string;
  /** Path and query, as the client sent it. */
  path: string;
  contentType?: string;
  body?: string;
  bodyCut?: true;
  entries: TapeEntry[];
  /** Entries dropped past the caps. */
  dropped: number;
  bytes: number;
  /** How the request ended, filled in when it is kept. */
  status?: number;
  error?: string;
};

/** A tape being written while its request runs; the outbound answers are read in the background. */
export type TapeRecorder = { tape: Tape; pending: Promise<unknown>[] };

export function newTape(o: { request: string; session: string | null; at: number; method: string; path: string; contentType?: string | null }): TapeRecorder {
  return {
    tape: { v: TAPE_VERSION, request: o.request, session: o.session, userId: null, at: o.at, method: o.method, path: o.path.slice(0, 2000), ...(o.contentType ? { contentType: o.contentType.slice(0, 120) } : {}), entries: [], dropped: 0, bytes: 0 },
    pending: [],
  };
}

/** Tables whose rows are credentials: their statements keep no parameter values and are never answered from a tape. */
const SECRET_TABLES = /\b(sessions|login_codes|mcp_keys|bank_keys|api_keys|push_subscriptions|admin_tokens)\b/i;
/** Columns named like a credential, in a statement or a row. */
const SECRET_NAME = /(token|hash|secret|password|passcode|otp|api_?key|private_?key|signature)/i;
/** Keys in an outbound answer that hold payment or contact details. */
const PRIVATE_KEY = /(card|pan$|cvv|account_?(number|no)|bvn|nin|phone|msisdn|authorization|token|secret|password)/i;

export const MASK = "[masked]";

/** Whether a statement touches a credential: its parameters are masked and it is never answered from the tape. */
export const secretStatement = (sql: string) => SECRET_TABLES.test(sql) || SECRET_NAME.test(sql);

function maskRow(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) out[k] = SECRET_NAME.test(k) && v != null ? MASK : v;
  return out;
}

/** An outbound answer's JSON with payment and contact fields masked; text that is not JSON is kept as it was. */
export function maskBody(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 30 || v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = PRIVATE_KEY.test(k) && x != null && typeof x !== "object" ? MASK : walk(x, depth + 1);
    return out;
  };
  return JSON.stringify(walk(parsed, 0));
}

function push(r: TapeRecorder, e: Omit<TapeStatement, "i"> | Omit<TapeFetch, "i">): void {
  const t = r.tape;
  const entry = { ...e, i: t.entries.length + t.dropped } as TapeEntry;
  const size = JSON.stringify(entry).length;
  if (t.entries.length >= TAPE_LIMITS.entries || t.bytes + size > TAPE_LIMITS.bytes) {
    t.dropped++;
    return;
  }
  t.bytes += size;
  t.entries.push(entry);
}

function keepRows(rows: unknown[]): { rows: unknown[]; cut?: number } {
  const kept = rows.slice(0, TAPE_LIMITS.rows).map(maskRow);
  return rows.length > TAPE_LIMITS.rows ? { rows: kept, cut: rows.length - TAPE_LIMITS.rows } : { rows: kept };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** One statement through the store, as it ran: its rows, or the error it threw. Never throws. */
export function tapeStatement(r: TapeRecorder | null | undefined, op: "get" | "all" | "run", sql: string, params: Param[], rows: unknown[] | undefined, error?: unknown): void {
  if (!r) return;
  try {
    const masked = secretStatement(sql);
    push(r, {
      kind: "d1",
      op,
      sql,
      params: masked ? params.map(() => MASK) : params.slice(),
      ...(rows ? keepRows(rows) : {}),
      ...(error !== undefined ? { error: errText(error) } : {}),
      ...(masked ? { masked: true as const } : {}),
    });
  } catch {
    // a tape never breaks the request it records
  }
}

/** One batch (one transaction), each statement's rows in order, or the error it threw. Never throws. */
export function tapeBatch(r: TapeRecorder | null | undefined, statements: [string, Param[]][], results: unknown[][] | undefined, error?: unknown): void {
  if (!r) return;
  try {
    const masked = statements.some(([sql]) => secretStatement(sql));
    push(r, {
      kind: "d1",
      op: "batch",
      sql: `BATCH ${statements.length}`,
      params: [],
      batch: statements.map(([sql, p], i) => ({ sql, params: masked ? p.map(() => MASK) : p.slice(), rows: keepRows(results?.[i] ?? []).rows })),
      ...(error !== undefined ? { error: errText(error) } : {}),
      ...(masked ? { masked: true as const } : {}),
    });
  } catch {
    // never breaks the request
  }
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "https://host/path" for a call: never the query string or the fragment. */
export function tapeUrl(input: unknown): string {
  let url = "";
  if (typeof input === "string") url = input;
  else if (input instanceof URL) url = input.href;
  else if (input && typeof input === "object" && "url" in input) url = String((input as { url: string }).url);
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`.slice(0, 500);
  } catch {
    return (url.split(/[?#]/)[0] ?? "").slice(0, 500);
  }
}

/**
 * One outbound call. Its place on the tape is taken when the call is made, so the order is the order the code made
 * them; the answer's body is read from a copy in the background (a streamed model answer still streams to the code).
 */
export function tapeFetch(r: TapeRecorder | null | undefined, input: unknown, init: { method?: string; body?: unknown } | undefined, res: Response | undefined, error?: unknown): void {
  if (!r) return;
  try {
    const method = (init?.method ?? (input && typeof input === "object" && "method" in input ? String((input as { method: string }).method) : "GET")).toUpperCase();
    const entry: Omit<TapeFetch, "i"> = { kind: "fetch", method, url: tapeUrl(input), ...(res ? { status: res.status, contentType: res.headers.get("content-type")?.slice(0, 120) ?? undefined } : {}), ...(error !== undefined ? { error: errText(error) } : {}) };
    push(r, entry);
    const placed = r.tape.entries[r.tape.entries.length - 1] as TapeFetch | undefined;
    if (!placed || placed.url !== entry.url || placed.method !== method) return;
    const body = typeof init?.body === "string" ? init.body : null;
    if (body) r.pending.push(sha256Hex(body).then((h) => void (placed.bodyHash = h)));
    if (res?.body) {
      const copy = res.clone();
      r.pending.push(
        copy.text().then(
          (text) => {
            const cut = text.length > TAPE_LIMITS.fetchBody;
            const kept = maskBody(cut ? text.slice(0, TAPE_LIMITS.fetchBody) : text);
            if (r.tape.bytes + kept.length > TAPE_LIMITS.bytes) {
              placed.cut = true;
              return;
            }
            r.tape.bytes += kept.length;
            placed.body = kept;
            if (cut) placed.cut = true;
          },
          () => void (placed.cut = true),
        ),
      );
    }
  } catch {
    // never breaks the request
  }
}

/** The request's own body (a POST's answer, a PATCH's fields), capped. Read from a copy before the route reads it. */
export async function tapeRequestBody(r: TapeRecorder, req: Request): Promise<void> {
  if (req.method === "GET" || req.method === "HEAD" || !req.body) return;
  try {
    const text = await req.clone().text();
    const cut = text.length > TAPE_LIMITS.requestBody;
    r.tape.body = cut ? text.slice(0, TAPE_LIMITS.requestBody) : text;
    if (cut) r.tape.bodyCut = true;
    r.tape.bytes += r.tape.body.length;
  } catch {
    // a body that cannot be read is left off the tape
  }
}

/** The finished tape: the background reads done (at most `waitMs`), how the request ended written on it. */
export async function finishTape(r: TapeRecorder, o: { userId: string | null; status: number; error?: string; waitMs?: number }): Promise<Tape> {
  await Promise.race([Promise.allSettled(r.pending), new Promise((done) => setTimeout(done, o.waitMs ?? 5000))]);
  r.tape.userId = o.userId;
  r.tape.status = o.status;
  if (o.error) r.tape.error = o.error.slice(0, 500);
  return r.tape;
}

/** Where a request's tape lives: beside the visit's recording, so it is kept and dropped with it. */
export const tapeKey = (day: string, session: string, request: string) => `replay/${day}/${session}/tape/${request}.json.gz`;
