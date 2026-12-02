/*
 * The few helpers the templates import. Replace each with your app's own if it has one.
 */

/** A bound SQL parameter. */
export type Param = string | number | null;

/** The API's only view of the database: D1 in production, bun:sqlite on a laptop. */
export interface Store {
  get<T>(sql: string, params?: Param[]): Promise<T | null>;
  all<T>(sql: string, params?: Param[]): Promise<T[]>;
  run(sql: string, params?: Param[]): Promise<void>;
  /** Several writes as one transaction. */
  batch?(statements: [string, Param[]][]): Promise<void>;
  /** Several statements as one transaction, each statement's rows in order. */
  batchAll?(statements: [string, Param[]][]): Promise<unknown[][]>;
}

/** An error the API answers with its own status and code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** A request slower than this keeps its full trace. */
export const SLOW_REQUEST_MS = 1000;

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One cookie's value from a Cookie header. */
export function cookieOf(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** The env fields these templates read. Merge into your own Env. */
export type Env = {
  /** Staff and test addresses, left out of journeys and funnels (a `name+tag@domain` counts as `name@domain`). */
  adminEmails: string[];
  /** Analytics Engine's SQL API: an API token with Account Analytics read, and the account. */
  d1Analytics?: { token: string; accountId: string; databaseId: string } | null;
};

/** Is this address the team's own (or a plus-address of one)? */
export function isStaff(email: string, staff: string[]) {
  const e = email.toLowerCase();
  return staff.some((s) => {
    const [local, domain] = s.toLowerCase().split("@");
    return e === s.toLowerCase() || (!!local && !!domain && e.startsWith(`${local}+`) && e.endsWith(`@${domain}`));
  });
}
