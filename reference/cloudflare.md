# Mapping the phases onto Cloudflare

| Need | Cloudflare piece | Notes |
|---|---|---|
| Event log, live reads | Analytics Engine dataset, indexed by user id (or anonymous id) | Read through the SQL API with a timeout and a row cap. About three months kept. |
| Event log, archive | Pipelines stream → R2 (Parquet) | The permanent copy. Never D1 rows per event; D1 gets daily rollups from a cron. |
| Journey and flow reads | API admin routes that query Analytics Engine plus D1 | Cache a flow report per window in a D1 snapshot row (~15 min); never cache a failed read. |
| Request-scoped tracer and tape | `AsyncLocalStorage` (`nodejs_compat`) | One store per request. Spans and tape entries attach to `currentTracer()`. |
| Index of visits, errors, watches, audit | D1 | Small rows only: the bodies live in R2. Index by session and by day. |
| Recording chunks, kept answers, traces, tapes | One R2 bucket, e.g. `app-traces` | Keys `replay/<UTC day>/<session>/…` and `traces/<day>/…`. gzip with `CompressionStream`. |
| Retention | R2 lifecycle rule on `replay/` and `traces/` (30 days) plus a cron sweep of the D1 index | One number in three places (rule, sweep, privacy notice), checked by a test. |
| Ring-mode upload on error | The client posts to `/replay/chunk`; the API checks and strips again | Never trust the device's stripping. |
| Full-mode decision | A D1 row per visit (`mode = full`), set by an admin watch or a sample | The record header is honoured only when this row says full for the same account. |
| Error groups and regressions | D1 table plus a state machine with guarded writes | `UPDATE … WHERE status = 'resolved'` for a reopen, never a blind write. |
| Waterfall | R2 trace JSON read by an admin route | Spans carry D1 `meta.rows_read`, `rows_written`, `duration`. |
| Replay host | Its own Worker on `replay.<domain>`, with service bindings to each site Worker and the API | Host-only cookies; `HTMLRewriter` prepends the driver in `<head>`; strip `set-cookie` and `x-frame-options`; CSP `frame-ancestors`. |
| Play token check | API route `GET /replay/check`, cached per isolate for a minute | HMAC with a Worker secret; constant-time compare. |
| Answering a play | The API's first hook, before routing | Every request with the play header is answered from R2, or 404 `not_recorded`. |
| The user's own build | Workers versions: pin a play to the version id recorded in R0 | Without it a play runs on today's build; mark misses "not found on this build". |
| Re-run | `wrangler r2 object get <bucket>/<key> --remote --file`, then `bun` on the laptop | No production credentials are needed beyond reading that one object. |
| Admin access | Admin routes behind your admin check, plus an audit row per view, play and tape read | An admin MCP can expose `list_replays`, `get_replay`, `play_replay`, `list_replay_tapes`, `get_replay_tape`, `watch_user`. |

## Bindings to add

```jsonc
// API wrangler.jsonc
"r2_buckets": [{ "binding": "TRACES", "bucket_name": "app-traces" }],
"analytics_engine_datasets": [{ "binding": "EVENTS", "dataset": "app_events" }],
"pipelines": [{ "binding": "EVENT_STREAM", "pipeline": "app-events" }],
"compatibility_flags": ["nodejs_compat"]
// secrets: REPLAY_SECRET (play tokens); CF_ANALYTICS_TOKEN, CF_ACCOUNT_ID (reading Analytics Engine)

// replay host wrangler.jsonc
"routes": [{ "pattern": "replay.example.com", "custom_domain": true }],
"services": [{ "binding": "API", "service": "api" }, { "binding": "NEXT", "service": "web" }]
```

Lifecycle rule:

```bash
wrangler r2 bucket lifecycle add app-traces replay-30d replay/ --expire-days 30
wrangler r2 bucket lifecycle add app-traces traces-30d traces/ --expire-days 30
```

## Cost

Measure on your own traffic before turning full mode on widely. The reference build's figures were small because ring mode sends only on errors, and full mode is limited to followed users. Set a cap on chunks per session and sessions per day, and alert when either is hit.
