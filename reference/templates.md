# The templates

Working code from a production build, with its names made generic. Each file says at the top which phase it serves. It typechecks with `tsc --strict` against Bun and the DOM libs.

| File | Phase | What it is |
|---|---|---|
| `shared/replay.ts` | R3, R4 | Step and chunk shapes, the masking rules, limits, header and cookie names, the seeded `Math.random`, the matching rule. Shared by every client and the API. |
| `shared/replay-driver.ts` | R4 | The script the replay host injects into every page: seeds random, plays steps posted by the admin player, reports each result. |
| `shared/replay-timeline.ts` | R4, R7 | A recording as a timeline the player walks. Pure, so any admin and the phone breadcrumbs reuse it. |
| `api/tracing.ts` | R2, R6 | The tracer in `AsyncLocalStorage`, spans, the traced `fetch`, and `currentTape()`. |
| `api/replay-service.ts` | R3, R4, R6, R8 | Ingest (checks and strips again), keeping the API's own answers, watches, play tokens, reading recordings and tapes, all audited. |
| `api/tape.ts` | R6 | The tape: entries, caps, masking, keys. |
| `api/taped-store.ts` | R6 | Wraps any store so its statements land on the running request's tape. |
| `api/rerun.ts` | R6 | Seed a local SQLite from a tape, sign in as the user, swap the store and `fetch`, run the request, give a verdict. |
| `api/support.ts` | all | The small helpers the others import (`Store`, `ApiError`, `sha256`, `cookieOf`). Use your app's own where it has them. |
| `replay-host/replay-host.ts` | R4 | The replay host Worker's handler. |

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
  .onAfterResponse(async (ctx) => {
    // Take the tape off the tracer (so it is written once), then keep the answer and the tape
    // only if replay.keepResponse() confirms the visit is in full mode.
  });
```
