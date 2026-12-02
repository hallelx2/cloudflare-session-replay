/**
 * Every lifecycle the app keeps in a status column, declared once.
 *
 * A machine lists its states and the moves between them. Code never writes a status column on its own judgement: it
 * asks the machine for the states a move may start from (`from`) and puts them in the UPDATE's WHERE clause
 * (`guardSql`), so a row that moved underneath it is left alone and the caller sees that nothing changed. The same
 * declarations generate the D1 triggers that refuse an illegal move outright (`triggerSql`, checked against the
 * migrations by machines.test.ts), so a forgotten guard fails loudly instead of corrupting a row.
 *
 * A writer may be narrower than the machine: the machine says revoked → active is legal (an explicit grant, a new
 * checkout), while the renewal webhook passes a `from` list without revoked. `from()` refuses a list that names a
 * move the machine does not allow, so the narrowing is always a subset.
 */

export type Machine<S extends string = string> = {
  name: string;
  table: string;
  column: string;
  states: readonly S[];
  /** Moves out of each state. A state with no moves is terminal. */
  moves: Readonly<Record<S, readonly S[]>>;
  /** States a new row may start in. */
  initial: readonly S[];
  /** Whether the column may be NULL (a row that has not entered the machine yet). */
  nullable?: boolean;
  /**
   * A SQL condition under which the move trigger stands aside, for a writer that restores a past row rather than
   * moving it forward (the content engine's undo replays before-images inside one batch that holds rows in undo_guard). Keep it
   * that narrow: anything else that needs a move belongs in `moves`.
   */
  escape?: string;
};

export function defineMachine<const S extends string>(m: Machine<S>): Machine<S> & {
  can(from: string | null | undefined, to: string): boolean;
  from(to: S, only?: readonly S[]): S[];
  is(s: unknown): s is S;
} {
  for (const [s, outs] of Object.entries(m.moves) as [S, readonly S[]][]) {
    if (!m.states.includes(s)) throw new Error(`${m.name}: moves name unknown state ${s}`);
    for (const t of outs) if (!m.states.includes(t)) throw new Error(`${m.name}: ${s} moves to unknown state ${t}`);
  }
  for (const s of m.initial) if (!m.states.includes(s)) throw new Error(`${m.name}: unknown initial state ${s}`);
  const can = (from: string | null | undefined, to: string) =>
    from === to || (from != null && m.states.includes(from as S) && (m.moves[from as S] ?? []).includes(to as S));
  return {
    ...m,
    can,
    is: (s: unknown): s is S => typeof s === "string" && m.states.includes(s as S),
    /** The states that may move to `to`, optionally narrowed to `only` (every one of which must be a legal move). */
    from(to: S, only?: readonly S[]): S[] {
      const legal = m.states.filter((s) => s !== to && (m.moves[s] ?? []).includes(to));
      if (!only) return legal;
      for (const s of only) if (s !== to && !legal.includes(s)) throw new Error(`${m.name}: ${s} → ${to} is not a move this machine allows`);
      return only.filter((s) => s !== to);
    },
  };
}

/** `status IN (?, ?)` and its params, for a guarded UPDATE. An empty list matches nothing. */
export function guardSql(column: string, from: readonly string[]): { sql: string; params: string[] } {
  if (!from.length) return { sql: "0", params: [] };
  return { sql: `${column} IN (${from.map(() => "?").join(", ")})`, params: [...from] };
}

/** The pairs (from, to) a machine allows, including staying put. */
export function movesOf(m: Machine): [string, string][] {
  const out: [string, string][] = [];
  for (const s of m.states) {
    out.push([s, s]);
    for (const t of m.moves[s as keyof typeof m.moves] ?? []) out.push([s, t]);
  }
  return out;
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The two triggers that hold a table to its machine: one on INSERT (only an initial state), one on UPDATE (only a
 * declared move). Additive and safe on live data: they read no rows and change none.
 */
export function triggerSql(m: Machine): string {
  const c = m.column;
  // Inserts may hold any known state: a restore, an import or a test fixture writes rows mid-life. What the database
  // refuses is a value the machine doesn't know (a typo, a retired name). Where a new row may start is `initial`,
  // checked in code.
  const known = m.states.map(q).join(", ");
  const pairs = movesOf(m)
    .filter(([a, b]) => a !== b)
    .map(([a, b]) => `(OLD.${c} = ${q(a)} AND NEW.${c} = ${q(b)})`)
    .join("\n    OR ");
  const nullOk = m.nullable ? `NEW.${c} IS NOT NULL AND ` : "";
  return [
    `DROP TRIGGER IF EXISTS ${m.table}_${c}_insert;`,
    `CREATE TRIGGER ${m.table}_${c}_insert BEFORE INSERT ON ${m.table}`,
    `WHEN ${nullOk}NEW.${c} NOT IN (${known})`,
    `BEGIN SELECT RAISE(ABORT, '${m.name}: unknown state ' || NEW.${c}); END;`,
    `DROP TRIGGER IF EXISTS ${m.table}_${c}_move;`,
    `CREATE TRIGGER ${m.table}_${c}_move BEFORE UPDATE OF ${c} ON ${m.table}`,
    `WHEN NEW.${c} IS NOT OLD.${c}${m.escape ? ` AND NOT ${m.escape}` : ""} AND NOT (${m.nullable ? `OLD.${c} IS NULL OR ` : ""}${pairs || "0"})`,
    `BEGIN SELECT RAISE(ABORT, '${m.name}: illegal move ' || COALESCE(OLD.${c}, 'null') || ' -> ' || COALESCE(NEW.${c}, 'null')); END;`,
  ].join("\n");
}

// ── The machines ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A group of errors with one fingerprint (R1): open while it is happening, resolved when a fix
 * shipped, ignored when it is not ours to fix (a browser quirk, an extension). A new hit on a resolved group opens it
 * again (a regression); an ignored group stays ignored until someone opens it.
 */
export const ERROR_GROUP = defineMachine({
  name: "error group",
  table: "error_groups",
  column: "status",
  states: ["open", "resolved", "ignored"],
  initial: ["open"],
  moves: { open: ["resolved", "ignored"], resolved: ["open", "ignored"], ignored: ["open", "resolved"] },
});
export type ErrorGroupStatus = (typeof ERROR_GROUP.states)[number];
