/*
 * The admin pages call the API through Eden (`treaty<App>(API_URL)`), typed by the API's own Elysia app. Point the
 * `@app/api` path at your API package's `export type App = ReturnType<typeof createApp>`. Without Elysia, swap
 * admin-next/src/server/api.ts for a fetch helper with the same route names.
 */
// biome-ignore lint/suspicious/noExplicitAny: stands in for your API's own type
export type App = any;
