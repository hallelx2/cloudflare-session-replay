# The templates

Working code from a production build, with its names made generic. Each file says at the top which phase it serves. It typechecks with `tsc --strict` against Bun and the DOM libs.

| File | Layer | What it is |
|---|---|---|
| `shared/trace.ts` | R0 | Session and request ids, the visit cookie, parsing the user agent, device context for web. |
| `shared/events.ts` | Events | The event list with typed props, limits, `checkEvent`, and `createTracker` for any client. |
| `shared/machines.ts` | R1 | Declared state machines: `guardSql` for guarded status writes, `triggerSql` for D1 triggers that refuse illegal moves, and the error group machine. |
| `shared/errors-report.ts` | R1 | Error fingerprints and normalising (numbers and ids blurred), shared by the browser and the API. |
| `shared/journey.ts` | Journey | Stages and the moment shape for one user's journey. |
| `shared/journeys.ts` | Flows | Flows as data: screens and what counts as reaching each. |
| `shared/replay.ts` | R3, R4 | Step and chunk shapes, the masking rules, limits, header and cookie names, the seeded `Math.random`, the matching rule. |
| `shared/replay-driver.ts` | R4 | The script the replay host injects into every page: seeds random, plays steps posted by the player, reports each result. |
| `shared/replay-timeline.ts` | R4, R7 | A recording as a timeline the player walks. Pure, so every player reuses it. |
| `client/track.ts` | Events | The web client: batching, beacon on close, a localStorage queue, the anonymous id. |
| `api/events.ts`, `api/track.ts` | Events | Ingest and server-side tracking to Analytics Engine and Pipelines. |
| `api/errors.ts` | R1 | Error groups and hits, regressions, guarded status moves. |
| `api/tracing.ts` | R2, R6 | The tracer in `AsyncLocalStorage`, spans, the traced `fetch`, and `currentTape()`. |
| `api/journey.ts` | Journey | One user's moments from the event log and D1. |
| `api/journeys.ts` | Flows | The flow report and who stopped where, cached per window. |
| `api/replay-service.ts` | R3, R4, R6, R8 | Ingest (checks and strips again), keeping the API's own answers, watches, play tokens, reading recordings and tapes, all audited. |
| `api/tape.ts`, `api/taped-store.ts`, `api/rerun.ts` | R6 | The tape, the store wrapper that writes it, and the laptop re-run. |
| `api/support.ts`, `api/app-type.ts` | all | The small helpers and types the others import. Use your app's own where it has them. |
| `migrations/` | R1, R3 | D1 tables for error groups and hits, recorded visits and watches. Renumber after your last migration. |
| `replay-host/replay-host.ts` | R4 | The replay host Worker's handler. |
| `admin-next/` | UI | The admin pages in Next.js, with their kit (reference/admin-ui.md). |
| `admin/` | UI | The player and the journey views for a plain HTML admin. |

`templates/tsconfig.json` typechecks all of it (`bunx tsc -p templates` after `bun install`, see the root `package.json`).

## Names to change

- Domains: `example.com`, `admin.example.com`, `replay.example.com`, `api.example.com`.
- Headers: `x-app-session`, `x-app-request`, `x-app-replay`, `x-app-replay-at`, `x-app-record`.
- Cookies: `app_replay*`, and the session cookie your sites read.
- Bucket: `app-traces`.
- `PlaySite` and the `Env` bindings in `replay-host.ts`: one entry per site Worker behind the host.
- The private-key lists in `shared/replay.ts` and `api/tape.ts`: add your paid content and any field a stranger should not read.
- D1 table names in `replay-service.ts` (`replay_sessions`, `replay_watches` and the audit table): write the migration for your schema.

## Wiring the API (Elysia shown; any router with request hooks works)

```ts
app
  .onRequest(({ request }) => {
    // R4: a play is answered from the recording before any route runs.
    // R2/R6: start the tracer; start a tape when the record header is set and a session exists.
  })
  .onAfterResponse(async ({ request }) => {
    try {
      // Take the tape off the tracer (so it is written once), then keep the answer and the tape
      // only if replay.keepResponse() confirms the visit is in full mode.
    } finally {
      afterResponseOf(request).settle(); // tells the Worker entry this request's work is handed off
    }
  });
```

**On Workers, hold the request open for that hook.** Elysia runs `onAfterResponse` with `setImmediate` after the
handler returns, and workerd drops that work unless something keeps the request alive. Without this, nothing is
kept: no answers, tapes or trace summaries. Measured on production, where tests under Bun passed. Settle a per-request
promise at the end of the hook (in `finally`), and in the Worker's `fetch` wait on it with a cap:

```ts
const afters = new WeakMap<Request, { done: Promise<void>; settle: () => void }>();
export function afterResponseOf(req: Request) {
  let a = afters.get(req);
  if (!a) {
    let settle = () => {};
    const done = new Promise<void>((r) => (settle = r));
    a = { done, settle };
    afters.set(req, a);
  }
  return a;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const res = await app.fetch(req);
    const cap = new Promise<void>((r) => setTimeout(r, 10_000)); // a hung write never holds the isolate for long
    ctx.waitUntil(Promise.race([afterResponseOf(req).done, cap]));
    return res;
  },
};
```

Prove it in workerd, not only in Bun. Run `wrangler dev --local`, make a recorded request, and check that the visit's kept-answer count went up. Bun's test runner keeps the process alive, so it hides this.
