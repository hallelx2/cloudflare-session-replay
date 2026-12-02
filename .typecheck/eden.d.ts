// Typecheck-only stand-in for Eden with a real API type: every route is reachable and answers loosely.
// biome-ignore lint/suspicious/noExplicitAny: a stand-in
export function treaty<_T>(url: string, opts?: unknown): any;
