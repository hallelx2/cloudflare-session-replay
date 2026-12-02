import { AsyncLocalStorage } from "node:async_hooks";
import { SLOW_REQUEST_MS } from "./support";
import { type TapeRecorder, tapeFetch } from "./tape";

/**
 * API tracing (R2). Every request carries a tracer for as long as it runs; the seams the API already
 * has record a span on it for each call that leaves the Worker:
 *
 * - `d1`: each statement through the store (d1Store): its SQL with whitespace folded, the rows D1 read and wrote, D1's
 *   own time and the wall time, the retries it took;
 * - `fetch`: each outbound call (the fetch handed to the services): method, host and path (never the query string or
 *   a header), status, time, the error if it failed;
 * - `r2`, `do`, `service`: calls on the R2 buckets, Durable Object namespaces and service bindings (the content engine) the Worker
 *   binds (traceBinding).
 *
 * When the request ends the app hands the trace to its sink (traceSink): a summary of every request to Analytics
 * Engine (`app_traces`), the whole trace to R2 when the request failed, was slow, or its session is recorded (R3).
 * Spans hold shapes and timings only: no parameter values, no row contents, no bodies.
 */

export type SpanKind = "d1" | "fetch" | "r2" | "do" | "service";

export type Span = {
  kind: SpanKind;
  /** d1: the SQL; fetch: "GET api.example.com/v1/x"; r2/do: "<binding>.<method>". */
  name: string;
  /** ms from the request's start. */
  at: number;
  ms: number;
  rowsRead?: number;
  rowsWritten?: number;
  /** D1's own time for the statement, without the trip to it. */
  dbMs?: number;
  retries?: number;
  status?: number;
  error?: string;
};

/** The most spans one trace keeps: a request in a loop is cut off here and the trace says how many it dropped. */
export const MAX_SPANS = 300;
/** A request this slow keeps its full trace (and a 5xx always does): the same line as the slow-request log, which starts the write. */
export const KEEP_SLOW_MS = SLOW_REQUEST_MS;

export type Tracer = {
  start: number;
  spans: Span[];
  dropped: number;
  now: () => number;
  /** A fully recorded visit's request also writes its tape (R6): what it read and was told, values included. */
  tape?: TapeRecorder | null;
};

/** The running request's tape, if it is writing one. */
export const currentTape = (): TapeRecorder | null => als.getStore()?.tape ?? null;

const als = new AsyncLocalStorage<Tracer>();

export function newTracer(now: () => number = Date.now): Tracer {
  return { start: now(), spans: [], dropped: 0, now };
}

/** Runs one request with its own tracer (the Worker wraps each fetch in this; tests may too). */
export function inTrace<T>(run: () => T, tracer: Tracer = newTracer()): T {
  return als.run(tracer, run);
}

/** The running request's tracer, or null outside one (the cron, a Durable Object, a test without inTrace). */
export const currentTracer = (): Tracer | null => als.getStore() ?? null;

/** Folds a statement's whitespace and cuts it to a length a trace can hold. Statements are parameterised: no values. */
/** A statement's shape: literal strings and numbers become ?, so no value a user typed or owns reaches a trace. */
export const sqlShape = (sql: string) =>
  sql
    .replace(/'(?:[^']|'')*'/g, "?")
    .replace(/(?<![?\w.])\d+(?:\.\d+)?\b/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);

/** Records one span on the running request, if there is one. Never throws. */
export function addSpan(s: Omit<Span, "at"> & { started: number }, t: Tracer | null = currentTracer()): void {
  if (!t) return;
  if (t.spans.length >= MAX_SPANS) {
    t.dropped++;
    return;
  }
  const { started, ...rest } = s;
  t.spans.push({ ...rest, at: Math.max(0, started - t.start), ms: Math.max(0, Math.round(s.ms)) });
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** Times `call` as a span of `kind` named `name` on the running request, the error included if it throws. */
export async function span<T>(kind: SpanKind, name: string, call: () => Promise<T>, more?: (out: T) => Partial<Span>): Promise<T> {
  const t = currentTracer();
  if (!t) return call();
  const started = t.now();
  try {
    const out = await call();
    addSpan({ kind, name, started, ms: t.now() - started, ...(more ? more(out) : {}) }, t);
    return out;
  } catch (e) {
    addSpan({ kind, name, started, ms: t.now() - started, error: errText(e) }, t);
    throw e;
  }
}

/** "GET host/path" for an outbound call: the query string and fragment never go in a trace (they can hold keys). */
export function fetchName(input: unknown, init?: { method?: string }): string {
  let method = init?.method ?? "GET";
  let url = "";
  if (typeof input === "string") url = input;
  else if (input instanceof URL) url = input.href;
  else if (input && typeof input === "object" && "url" in input) {
    url = String((input as { url: string }).url);
    method = init?.method ?? (input as { method?: string }).method ?? method;
  }
  try {
    const u = new URL(url);
    return `${method.toUpperCase()} ${u.host}${u.pathname}`.slice(0, 200);
  } catch {
    return `${method.toUpperCase()} ${url.split(/[?#]/)[0]}`.slice(0, 200);
  }
}

/** The outbound fetch, traced: every call the services make to another host is a span with its status and time. */
export function tracedFetch(inner: typeof fetch): typeof fetch {
  const f = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    span(
      "fetch",
      fetchName(input, init as { method?: string }),
      async () => {
        // A taped request (R6) writes each call and its answer down, so a re-run answers it without calling out again.
        const tape = currentTape();
        try {
          const res = await inner(input, init);
          tapeFetch(tape, input, init as { method?: string; body?: unknown }, res);
          return res;
        } catch (e) {
          tapeFetch(tape, input, init as { method?: string; body?: unknown }, undefined, e);
          throw e;
        }
      },
      (res) => ({ status: res.status }),
    );
  return Object.assign(f, inner) as typeof fetch;
}

/**
 * A binding (an R2 bucket, a Durable Object namespace) whose calls become spans: each method that returns a promise
 * is timed as `<label>.<method>`. A Durable Object namespace's stubs (`get`, `getByName`) are traced the same way, so a
 * call to the object is a span. Property reads and synchronous calls pass straight through.
 */
export function traceBinding<T extends object>(kind: "r2" | "do" | "service", label: string, target: T): T {
  return new Proxy(target, {
    get(obj, prop, recv) {
      const v = Reflect.get(obj, prop, recv);
      if (typeof v !== "function" || typeof prop !== "string") return v;
      return (...args: unknown[]) => {
        const t = currentTracer();
        const started = t?.now() ?? 0;
        let out: unknown;
        try {
          out = Reflect.apply(v, obj, args);
        } catch (e) {
          if (t) addSpan({ kind, name: `${label}.${prop}`, started, ms: t.now() - started, error: errText(e) }, t);
          throw e;
        }
        if (kind === "do" && (prop === "get" || prop === "getByName") && out && typeof out === "object") return traceBinding("do", `${label}`, out as object);
        if (t && out && typeof (out as Promise<unknown>).then === "function") {
          return (out as Promise<unknown>).then(
            (r) => {
              addSpan({ kind, name: `${label}.${prop}`, started, ms: t.now() - started, ...(r instanceof Response ? { status: r.status } : {}) }, t);
              return r;
            },
            (e) => {
              addSpan({ kind, name: `${label}.${prop}`, started, ms: t.now() - started, error: errText(e) }, t);
              throw e;
            },
          );
        }
        return out;
      };
    },
  });
}

/** A finished request's trace, as the sink receives it. */
export type FinishedTrace = {
  request: string;
  session: string | null;
  userId: string | null;
  method: string;
  route: string;
  path: string;
  status: number;
  ms: number;
  at: number;
  client: string | null;
  error?: { message: string; stack?: string };
  spans: Span[];
  dropped: number;
};

/** Totals per kind, for the summary row and the admin's waterfall header. */
export function totals(spans: Span[]) {
  const by = (k: SpanKind) => spans.filter((s) => s.kind === k);
  const d1 = by("d1");
  return {
    d1: d1.length,
    d1Ms: d1.reduce((a, s) => a + s.ms, 0),
    rowsRead: d1.reduce((a, s) => a + (s.rowsRead ?? 0), 0),
    rowsWritten: d1.reduce((a, s) => a + (s.rowsWritten ?? 0), 0),
    fetch: by("fetch").length,
    fetchMs: by("fetch").reduce((a, s) => a + s.ms, 0),
    r2: by("r2").length,
    do: by("do").length + by("service").length,
    errors: spans.filter((s) => s.error).length,
  };
}

/** Whether a request's whole trace is kept: it failed, it was slow, or its session is recorded (R3). */
export const keepsFull = (t: Pick<FinishedTrace, "status" | "ms">, recorded = false) => recorded || t.status >= 500 || t.ms >= KEEP_SLOW_MS;

/** Where a full trace lives in R2: by day, then session, so a session's requests list together. */
export function traceKey(t: Pick<FinishedTrace, "at" | "session" | "request">): string {
  const day = new Date(t.at).toISOString().slice(0, 10);
  return `traces/${day}/${t.session ?? "no-session"}/${t.request}.json.gz`;
}

/**
 * Where traces go (the Worker's: Analytics Engine `app_traces` for summaries, the `app-traces` R2 bucket for full
 * traces). `summary` is called for every request and must not wait on anything; `full` only for the requests
 * keepsFull picks. The read side serves the admin (a session's requests, one request's waterfall).
 */
export type TraceSink = {
  summary(t: FinishedTrace): void;
  full(t: FinishedTrace): Promise<void>;
  /** A session's kept traces on one day, newest first. */
  list?(day: string, session: string): Promise<{ request: string; key: string; size: number; uploaded: number }[]>;
  get?(key: string): Promise<FinishedTrace | null>;
};

/** The finished request, its spans copied as they stood when the answer went (later work adds none). */
export function finishTrace(o: { request: string; session: string | null; started: number; tracer: Tracer | null | undefined; method: string; path: string; route: string; status: number; at: number; client: string | null; error?: { message: string; stack?: string } }): FinishedTrace {
  return {
    request: o.request,
    session: o.session,
    userId: null,
    method: o.method,
    route: o.route,
    path: o.path.slice(0, 300),
    status: o.status,
    ms: Math.max(0, Math.round(o.at - o.started)),
    at: o.started,
    client: o.client?.slice(0, 80) ?? null,
    ...(o.error ? { error: { message: o.error.message.slice(0, 500), ...(o.error.stack ? { stack: o.error.stack.slice(0, 4000) } : {}) } } : {}),
    spans: o.tracer ? o.tracer.spans.slice() : [],
    dropped: o.tracer?.dropped ?? 0,
  };
}

/** The Analytics Engine row for a request (column order is the dataset's schema: keep it, append only). */
export const TRACE_BLOBS = ["route", "method", "session", "request", "client", "error", "user_id"] as const;
export const TRACE_DOUBLES = ["ms", "status", "d1", "d1_ms", "rows_read", "rows_written", "fetch", "fetch_ms", "r2", "do", "span_errors", "dropped"] as const;
export function summaryRow(t: FinishedTrace): { indexes: string[]; blobs: string[]; doubles: number[] } {
  const s = totals(t.spans);
  return {
    indexes: [t.route.slice(0, 96)],
    blobs: [t.route, t.method, t.session ?? "", t.request, t.client ?? "", t.error?.message.slice(0, 200) ?? "", t.userId ?? ""],
    doubles: [t.ms, t.status, s.d1, s.d1Ms, s.rowsRead, s.rowsWritten, s.fetch, s.fetchMs, s.r2, s.do, s.errors, t.dropped],
  };
}

type AE = { writeDataPoint(p: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void };
type Bucket = {
  put(key: string, value: ArrayBuffer | ReadableStream | string, o?: { httpMetadata?: { contentType?: string; contentEncoding?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  list(o: { prefix: string; limit?: number }): Promise<{ objects: { key: string; size: number; uploaded: Date }[] }>;
};

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}
async function gunzip(buf: ArrayBuffer): Promise<string> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

/** The Worker's sink: summaries to Analytics Engine, full traces gzipped to R2 (the bucket's lifecycle drops them at 30 days). */
export function workerTraceSink(ae: AE | null | undefined, bucket: Bucket | null | undefined): TraceSink {
  return {
    summary(t) {
      try {
        ae?.writeDataPoint(summaryRow(t));
      } catch (e) {
        console.warn(JSON.stringify({ msg: "trace_summary_failed", error: errText(e) }));
      }
    },
    async full(t) {
      if (!bucket) return;
      await bucket.put(traceKey(t), await gzip(JSON.stringify(t)), { httpMetadata: { contentType: "application/json", contentEncoding: "gzip" }, customMetadata: { route: t.route, status: String(t.status), ms: String(t.ms) } });
    },
    async list(day, session) {
      if (!bucket) return [];
      const r = await bucket.list({ prefix: `traces/${day}/${session}/`, limit: 1000 });
      return r.objects
        .map((o) => ({ request: o.key.split("/").pop()?.replace(/\.json\.gz$/, "") ?? "", key: o.key, size: o.size, uploaded: o.uploaded.getTime() }))
        .sort((a, b) => b.uploaded - a.uploaded);
    },
    async get(key) {
      if (!bucket) return null;
      const o = await bucket.get(key);
      if (!o) return null;
      return JSON.parse(await gunzip(await o.arrayBuffer())) as FinishedTrace;
    },
  };
}

/** A sink in memory, for tests and Bun: the same reads as the Worker's. */
export function memoryTraceSink() {
  const summaries: FinishedTrace[] = [];
  const kept = new Map<string, FinishedTrace>();
  const sink: TraceSink = {
    summary: (t) => void summaries.push(t),
    full: async (t) => void kept.set(traceKey(t), structuredClone(t)),
    list: async (day, session) =>
      [...kept.entries()].filter(([k]) => k.startsWith(`traces/${day}/${session}/`)).map(([key, t]) => ({ request: t.request, key, size: JSON.stringify(t).length, uploaded: t.at })).sort((a, b) => b.uploaded - a.uploaded),
    get: async (key) => kept.get(key) ?? null,
  };
  return { sink, summaries, kept };
}
