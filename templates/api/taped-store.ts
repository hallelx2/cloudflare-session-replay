import type { Param, Store } from "./support";
import { tapeBatch, tapeStatement } from "./tape";
import { currentTape } from "./tracing";

/*
 * Wrap your store once: `export const d1Store = (db) => tapedStore(rawD1Store(db))`, and the same for the laptop store.
 */
/**
 * A store whose statements are written on the running request's tape when it keeps one (R6): each
 * statement with its parameters and the rows it returned, or the error it threw. Outside a taped request it adds
 * nothing but one lookup. Both the D1 store and the local SQLite one are wrapped, so tests record what production does.
 */
export function tapedStore(inner: Store): Store {
  const taped = <T>(op: "get" | "all" | "run", sql: string, p: Param[], call: () => Promise<T>, rowsOf: (r: T) => unknown[] | undefined) => {
    const tape = currentTape();
    if (!tape) return call();
    return call().then(
      (r) => {
        tapeStatement(tape, op, sql, p, rowsOf(r));
        return r;
      },
      (e: unknown) => {
        tapeStatement(tape, op, sql, p, undefined, e);
        throw e;
      },
    );
  };
  const batched = <T extends unknown[][] | void>(statements: [string, Param[]][], call: () => Promise<T>) => {
    const tape = currentTape();
    if (!tape) return call();
    return call().then(
      (r) => {
        tapeBatch(tape, statements, (r ?? undefined) as unknown[][] | undefined);
        return r;
      },
      (e: unknown) => {
        tapeBatch(tape, statements, undefined, e);
        throw e;
      },
    );
  };
  return {
    get: (sql, p = []) => taped("get", sql, p, () => inner.get(sql, p), (r) => (r == null ? [] : [r])),
    all: (sql, p = []) => taped("all", sql, p, () => inner.all(sql, p), (r) => r as unknown[]),
    run: (sql, p = []) => taped("run", sql, p, () => inner.run(sql, p), () => undefined),
    ...(inner.batch ? { batch: (statements: [string, Param[]][]) => batched(statements, () => (inner.batch as NonNullable<Store["batch"]>)(statements)) } : {}),
    // asked each time, like the store it wraps
    get batchAll() {
      const b = inner.batchAll;
      return b ? (statements: [string, Param[]][]) => batched(statements, () => b(statements)) : undefined;
    },
  };
}

