/**
 * Errors from every surface (R1). A browser's uncaught errors and unhandled rejections become
 * `error.raised` events; the API records its own failed and slow requests (apps/api reqtrace.ts), so every client,
 * the phone included, is covered once. Errors with the same fingerprint form one group on the admin's Errors page.
 */

import { ERROR_GROUP } from "./machines";

/** Statuses an error group can be in (the machine ERROR_GROUP). A new hit on a resolved group opens it again. */
export const ERROR_STATUSES = ERROR_GROUP.states;
export type ErrorStatus = (typeof ERROR_STATUSES)[number];

/** A request this slow is recorded as `request.slow` (the event list's own threshold). */
export const SLOW_EVENT_MS = 3000;

/**
 * An error message with what differs between occurrences taken out (numbers, ids, quoted values, URLs), so the same
 * fault on two users' screens groups together.
 */
export function normaliseError(message: string): string {
  return message
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/(["'`])(?:(?!\1).){1,80}\1/g, "$1…$1")
    .replace(/\b\d+(\.\d+)?\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** FNV-1a, 32 bits, as hex: a short stable fingerprint, the same on every runtime. */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** A path with its ids taken out (`/sets/3f2a…` → `/sets/:id`, `/q/42` → `/q/:n`), so one page is one place. */
export function normaliseWhere(where: string): string {
  return where.replace(/\/(?:[a-z]{1,4}_)?[0-9a-f-]{8,}/gi, "/:id").replace(/\/\d+(?=\/|$|\s)/g, "/:n");
}

/** A group's fingerprint: where it broke and what it said, normalised. `c:` for a client's, `a:` for the API's. */
export function errorFingerprint(kind: "client" | "api", message: string, where: string): string {
  return `${kind === "api" ? "a" : "c"}:${fnv(`${normaliseWhere(where)}|${normaliseError(message)}`)}`;
}

/** The first frames of a stack, without query strings: enough to find the line, small enough to keep. */
export function trimStack(stack: string | null | undefined, lines = 8): string | undefined {
  if (!stack) return undefined;
  return stack
    .split("\n")
    .slice(0, lines)
    .map((l) => l.replace(/\?[^\s:)]*/g, "").trim())
    .join("\n")
    .slice(0, 2000);
}

type ErrorProps = { message: string; where: string; fingerprint: string; stack?: string };

/**
 * Listens for a page's uncaught errors and unhandled promise rejections and reports each as `error.raised`, at most
 * `max` a page and each fingerprint once, so a loop can't flood the log. Errors from browser extensions and other
 * sites' scripts are left out: they are not ours to fix. Returns the function that stops listening.
 */
export function installErrorReporter(report: (props: ErrorProps) => void, o: { site: string; path?: () => string; max?: number } = { site: "web" }): () => void {
  const w = globalThis as unknown as {
    addEventListener?: (t: string, f: (e: unknown) => void) => void;
    removeEventListener?: (t: string, f: (e: unknown) => void) => void;
    location?: { origin?: string; pathname?: string };
  };
  if (!w.addEventListener) return () => {};
  const max = o.max ?? 10;
  const seen = new Set<string>();
  const origin = w.location?.origin ?? "";
  const foreign = (src: string | undefined) => !!src && (/^(chrome|moz|safari)-extension:/.test(src) || (!!origin && /^https?:/.test(src) && !src.startsWith(origin)));

  const send = (message: string, stack: string | undefined, src?: string) => {
    if (seen.size >= max || foreign(src)) return;
    const path = (o.path?.() ?? w.location?.pathname ?? "").slice(0, 120);
    const where = `${o.site} ${path}`.slice(0, 200);
    const fingerprint = errorFingerprint("client", message, where);
    if (seen.has(fingerprint)) return;
    seen.add(fingerprint);
    const s = trimStack(stack);
    try {
      report({ message: message.slice(0, 200) || "Unknown error", where, fingerprint, ...(s ? { stack: s } : {}) });
    } catch {
      // reporting must never break the page
    }
  };
  const onError = (e: unknown) => {
    const ev = e as { message?: string; error?: { message?: string; stack?: string }; filename?: string };
    // "Script error." with no detail comes from another origin's script: nothing to act on
    if (!ev.error && (!ev.message || ev.message === "Script error.")) return;
    send(ev.error?.message ?? ev.message ?? "Error", ev.error?.stack, ev.filename);
  };
  const onRejection = (e: unknown) => {
    const r = (e as { reason?: unknown }).reason;
    const message = r instanceof Error ? r.message : typeof r === "string" ? r : "Unhandled rejection";
    // a fetch the user cancelled by leaving the page is not a fault
    if (r instanceof Error && r.name === "AbortError") return;
    send(`Unhandled: ${message}`, r instanceof Error ? r.stack : undefined);
  };
  w.addEventListener("error", onError);
  w.addEventListener("unhandledrejection", onRejection);
  return () => {
    w.removeEventListener?.("error", onError);
    w.removeEventListener?.("unhandledrejection", onRejection);
  };
}
