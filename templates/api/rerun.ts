import type { Database } from "bun:sqlite";
import { sha256 } from "./support";
import type { Param, Store } from "./support";
import { MASK, type Tape, type TapeFetch, type TapeStatement, tapeUrl } from "./tape";

/*
 * Re-running a recorded request on a laptop (R6), against the data as it was.
 *
 * A tape (tape.ts) holds every statement the request ran with the rows D1 gave it, and every outbound answer. Here:
 *
 * 1. `seedFromTape` fills a fresh local SQLite (the repo's own migrations, so the fixed code's schema) with the rows
 *    the request read, where a statement names one table; the user's own row and a session to sign in with are
 *    added so the request can run as them.
 * 2. `tapeStore` answers a read the tape holds word for word (same SQL, same parameters) from the tape, so the code
 *    that ran then reads exactly what it read; a read the tape does not hold (a fixed query) goes to the seeded copy.
 *    Writes run on the copy, so the request's own changes are there for its later reads. A statement D1 failed on
 *    then fails the same way now.
 * 3. `tapeFetch` answers each outbound call (a model, the payment provider, the content engine over HTTP) with the answer it got then, in order.
 *    A call the tape does not hold fails: nothing leaves the laptop.
 * 4. `rerun` runs the request through the app as the code stands, and says what it did then and what it does now.
 *
 * Production is never touched: the database is in memory, and the global fetch is the tape's for the run.
 */

type Column = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };

export type SeedReport = { rows: number; tables: Record<string, number>; skipped: { sql: string; why: string }[] };

const columnsOf = (db: Database, table: string): Column[] => db.query(`PRAGMA table_info("${table.replace(/"/g, "")}")`).all() as Column[];

/** The one table a read names, when it names only one (no join, no second FROM, no list of tables). */
export function singleTable(sql: string): string | null {
  const s = sql.replace(/\s+/g, " ");
  if (!/^\s*SELECT\b/i.test(s) || /\bJOIN\b/i.test(s) || (s.match(/\bFROM\b/gi) ?? []).length !== 1) return null;
  const m = s.match(/\bFROM\s+"?([A-Za-z_]\w*)"?(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?\s*(,)?/i);
  if (!m || m[3]) return null;
  return m[1] ?? null;
}

/** A value for a NOT NULL column the read did not select: the zero of its declared type. */
const zeroOf = (type: string): Param => (/INT|REAL|NUM|FLOA|DOUB|BOOL/i.test(type) ? 0 : "");

/**
 * One row into its table: the columns the read gave, merged into a row already there (two reads of one row with
 * different columns both land), NOT NULL columns it lacks filled with their type's zero. Masked values are left out.
 */
export function upsertRow(db: Database, table: string, row: Record<string, unknown>, cols = columnsOf(db, table)): "ok" | string {
  if (!cols.length) return "no such table";
  const known = new Set(cols.map((c) => c.name));
  const notNull = new Set(cols.filter((c) => c.notnull).map((c) => c.name));
  // a NOT NULL column D1 gave as null (a schema the fix tightened) takes its type's zero, like a column the read left out
  const given = Object.entries(row)
    .filter(([k, v]) => known.has(k) && v !== MASK && (v === null || typeof v !== "object"))
    .filter(([k, v]) => !(v === null && notNull.has(k)));
  const keys = cols.filter((c) => c.pk > 0).map((c) => c.name);
  if (keys.length && !keys.every((k) => given.some(([g]) => g === k))) return "the read did not select the table's key";
  if (!keys.length && !given.some(([g]) => g === "rowid" || g === "id")) return "no key to place the row by";
  const fill = cols.filter((c) => c.notnull && c.dflt_value == null && !given.some(([g]) => g === c.name) && c.pk === 0).map((c) => [c.name, zeroOf(c.type)] as const);
  const all = [...given, ...fill];
  const names = all.map(([k]) => `"${k}"`).join(", ");
  const updates = given.map(([k]) => `"${k}" = excluded."${k}"`).join(", ");
  try {
    db.query(`INSERT INTO "${table}" (${names}) VALUES (${all.map(() => "?").join(", ")}) ON CONFLICT DO ${updates ? `UPDATE SET ${updates}` : "NOTHING"}`).run(...(all.map(([, v]) => v) as never[]));
    return "ok";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function readsOf(tape: Tape): { sql: string; rows: unknown[] }[] {
  const out: { sql: string; rows: unknown[] }[] = [];
  for (const e of tape.entries) {
    if (e.kind !== "d1" || e.error) continue;
    if (e.op === "batch") for (const b of e.batch ?? []) out.push({ sql: b.sql, rows: b.rows });
    else if ((e.op === "get" || e.op === "all") && e.rows?.length) out.push({ sql: e.sql, rows: e.rows });
  }
  return out;
}

/** Fills a fresh database with what the request read (see the file's note). Foreign keys are off: the copy is partial. */
export function seedFromTape(db: Database, tape: Tape): SeedReport {
  db.exec("PRAGMA foreign_keys = OFF");
  const report: SeedReport = { rows: 0, tables: {}, skipped: [] };
  const cache = new Map<string, Column[]>();
  for (const r of readsOf(tape)) {
    const table = singleTable(r.sql);
    if (!table) {
      report.skipped.push({ sql: r.sql.slice(0, 200), why: "reads more than one table: answered from the tape only" });
      continue;
    }
    const cols = cache.get(table) ?? columnsOf(db, table);
    cache.set(table, cols);
    for (const row of r.rows) {
      if (!row || typeof row !== "object") continue;
      const out = upsertRow(db, table, row as Record<string, unknown>, cols);
      if (out === "ok") {
        report.rows++;
        report.tables[table] = (report.tables[table] ?? 0) + 1;
      } else {
        report.skipped.push({ sql: r.sql.slice(0, 200), why: out });
        break;
      }
    }
  }
  return report;
}

/** The user the request ran as, and a session to run it as them: a new token, valid for the run only. */
export async function signInAs(db: Database, userId: string, authSecret: string, now: number, tape?: Tape): Promise<string> {
  // The sign-in lookup joins sessions to users, so it is masked and never seeded; the user's row it returned (their
  // id and email, with whatever else it selected) is theirs, and seeds their users row.
  for (const e of tape?.entries ?? []) {
    if (e.kind !== "d1" || e.error) continue;
    for (const r of e.rows ?? []) {
      const row = r as Record<string, unknown>;
      if (row && row.id === userId && typeof row.email === "string") upsertRow(db, "users", row);
    }
  }
  const exists = db.query('SELECT 1 FROM "users" WHERE id = ?').get(userId);
  if (!exists) upsertRow(db, "users", { id: userId, email: `${userId}@rerun.invalid`, created_at: now });
  const token = `rerun-${crypto.randomUUID()}`;
  upsertRow(db, "sessions", { token_hash: await sha256(`session:${token}:${authSecret}`), user_id: userId, created_at: now, expires_at: now + 86_400_000 });
  return token;
}

export type TapeStoreReport = {
  fromTape: number;
  fromCopy: number;
  writes: number;
  /** Writes that ran then and failed on the copy now (the copy lacks a row they need): carried on past. */
  diverged: { sql: string; error: string }[];
  /** Statements D1 failed on then, failed the same way now. */
  replayedErrors: string[];
};

const keyOf = (sql: string, p: Param[]) => `${sql}\u0000${JSON.stringify(p)}`;

/**
 * The store for a re-run (see the file's note). `useTape: false` reads the seeded copy only: for a fix that changes
 * what is read, to see it run on the period's rows with nothing answered word for word.
 */
export function tapeStore(copy: Store, tape: Tape, o: { useTape?: boolean } = {}): { store: Store; report: TapeStoreReport } {
  const useTape = o.useTape ?? true;
  const reads = new Map<string, TapeStatement[]>();
  const writes = new Map<string, TapeStatement[]>();
  for (const e of tape.entries) {
    if (e.kind !== "d1" || e.masked) continue;
    const k = e.op === "batch" ? keyOf(e.sql, (e.batch ?? []).map((b) => keyOf(b.sql, b.params))) : keyOf(e.sql, e.params);
    const into = e.op === "get" || e.op === "all" ? reads : writes;
    into.set(k, [...(into.get(k) ?? []), e]);
  }
  const report: TapeStoreReport = { fromTape: 0, fromCopy: 0, writes: 0, diverged: [], replayedErrors: [] };
  const take = (m: Map<string, TapeStatement[]>, k: string) => {
    const q = m.get(k);
    return q?.length ? q.shift() : undefined;
  };
  const replayError = (e: TapeStatement): never => {
    report.replayedErrors.push(e.error as string);
    throw new Error(e.error);
  };
  const read = async <T>(sql: string, p: Param[], local: () => Promise<T>, fromRows: (rows: unknown[]) => T): Promise<T> => {
    const hit = useTape ? take(reads, keyOf(sql, p)) : undefined;
    if (hit) {
      report.fromTape++;
      if (hit.error) replayError(hit);
      return fromRows(hit.rows ?? []);
    }
    report.fromCopy++;
    return local();
  };
  const write = async <T>(k: string, sql: string, local: () => Promise<T>, empty: T): Promise<T> => {
    report.writes++;
    const then = take(writes, k);
    if (then?.error) replayError(then);
    try {
      return await local();
    } catch (e) {
      if (!then) throw e;
      report.diverged.push({ sql: sql.slice(0, 200), error: e instanceof Error ? e.message : String(e) });
      return (then.op === "batch" ? (then.batch ?? []).map((b) => b.rows) : empty) as T;
    }
  };
  const batchKey = (statements: [string, Param[]][]) => keyOf(`BATCH ${statements.length}`, statements.map(([s, p]) => keyOf(s, p)));
  const store: Store = {
    get: (sql, p = []) => read(sql, p, () => copy.get(sql, p), (rows) => (rows[0] ?? null) as never),
    all: (sql, p = []) => read(sql, p, () => copy.all(sql, p), (rows) => rows as never),
    run: (sql, p = []) => write(keyOf(sql, p), sql, () => copy.run(sql, p), undefined),
    batch: (statements) => write(batchKey(statements), `BATCH ${statements.length}`, async () => void (await (copy.batch as NonNullable<Store["batch"]>)(statements)), undefined),
    batchAll: (statements) => write(batchKey(statements), `BATCH ${statements.length}`, () => (copy.batchAll as NonNullable<Store["batchAll"]>)(statements), [] as unknown[][]),
  };
  return { store, report };
}

export type TapeFetchReport = { answered: number; refused: string[] };

/** The outbound fetch for a re-run: each call answered from the tape in order; one it does not hold is refused. */
export function tapeFetch(tape: Tape): { fetch: typeof fetch; report: TapeFetchReport } {
  const calls = tape.entries.filter((e): e is TapeFetch => e.kind === "fetch");
  const used = new Set<number>();
  const report: TapeFetchReport = { answered: 0, refused: [] };
  const f = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = tapeUrl(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const body = typeof init?.body === "string" ? init.body : null;
    const hash = body ? await sha256(body) : null;
    const same = calls.filter((c) => !used.has(c.i) && c.url === url && c.method === method);
    const hit = same.find((c) => hash && c.bodyHash === hash) ?? same[0];
    if (!hit) {
      report.refused.push(`${method} ${url}`);
      throw new Error(`Not on the tape: ${method} ${url}. A re-run never calls out.`);
    }
    used.add(hit.i);
    report.answered++;
    if (hit.error) throw new Error(hit.error);
    return new Response(hit.body ?? null, { status: hit.status ?? 200, headers: hit.contentType ? { "content-type": hit.contentType } : {} });
  };
  return { fetch: Object.assign(f, { preconnect: () => {} }) as unknown as typeof fetch, report };
}

/** What the app needs to run one request: the Worker's own app, made in rerun's script, or a small one in a test. */
export type RerunApp = (deps: { store: Store; fetch: typeof fetch; now: () => number }) => { handle(req: Request): Promise<Response> };

export type RerunResult = {
  request: string;
  route: string;
  then: { status: number | null; error: string | null };
  now: { status: number; body: string };
  /** The request failed then (5xx) and does not now, or the other way round. */
  verdict: "still fails" | "fixed" | "now fails" | "still works";
  seed: SeedReport;
  store: TapeStoreReport;
  fetch: TapeFetchReport;
  tapeDropped: number;
};

/**
 * Runs a tape's request on `db` (fresh, migrated, in memory) through `makeApp`. The global fetch is the tape's for the
 * run, so a service that skips the injected fetch still cannot call out.
 */
export async function rerun(tape: Tape, o: { db: Database; copy: Store; makeApp: RerunApp; authSecret: string; useTape?: boolean }): Promise<RerunResult> {
  const seed = seedFromTape(o.db, tape);
  const token = tape.userId ? await signInAs(o.db, tape.userId, o.authSecret, tape.at, tape) : null;
  const { store, report } = tapeStore(o.copy, tape, { useTape: o.useTape });
  const tf = tapeFetch(tape);
  const wall = Date.now();
  const now = () => tape.at + (Date.now() - wall);
  const app = o.makeApp({ store, fetch: tf.fetch, now });
  const headers: Record<string, string> = {};
  if (tape.contentType) headers["content-type"] = tape.contentType;
  if (token) headers.authorization = `Bearer ${token}`;
  if (tape.session) headers["x-app-session"] = tape.session;
  const real = globalThis.fetch;
  globalThis.fetch = tf.fetch;
  let res: Response;
  try {
    res = await app.handle(new Request(`http://rerun.invalid${tape.path}`, { method: tape.method, headers, body: tape.body && tape.method !== "GET" && tape.method !== "HEAD" ? tape.body : undefined }));
  } finally {
    globalThis.fetch = real;
  }
  const body = (await res.text()).slice(0, 20_000);
  const failedThen = (tape.status ?? 0) >= 500;
  const failsNow = res.status >= 500;
  return {
    request: tape.request,
    route: `${tape.method} ${tape.path.split("?")[0]}`,
    then: { status: tape.status ?? null, error: tape.error ?? null },
    now: { status: res.status, body },
    verdict: failedThen ? (failsNow ? "still fails" : "fixed") : failsNow ? "now fails" : "still works",
    seed,
    store: report,
    fetch: tf.report,
    tapeDropped: tape.dropped,
  };
}
