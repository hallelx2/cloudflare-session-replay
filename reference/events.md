# The event log: one stream from every surface

Everything below this layer (journeys, flows, ring-mode triggers, error groups from the browser) reads events, so build this first, right after R0.

## Shape (`templates/shared/events.ts`)

- **One list of event names**, each with typed props: `s` a short label (≤ 200 characters), `t` a longer text (≤ 2,000, e.g. a stack), `n` a finite number, `b` a boolean. An event not on the list, or a prop not declared for it, is **dropped and counted**, never stored loosely.
- **Channels**: `web`, `admin`, `android`, `ios`, `bot`, `api`, `cron`. The channel is where an event was made, not who made it.
- **Ids on every event**: a uuid (for dedup), the user id once signed in, an anonymous id from before sign-in (so a visitor's first visit joins their account later), the R0 session id, and the device context from `trace.ts`.
- **Limits** (`EVENT_LIMITS`): 50 events and 64 KB a batch; an event's time may sit up to 7 days in the past (an offline queue sent late) and 10 minutes in the future (a wrong clock).
- **Never content.** Events carry ids and labels: never what a user typed, never paid content, never an address.

## Clients (`templates/client/track.ts`, on the shared `createTracker`)

- One tracker per page. Batches go to the site's own `/api/events`, which adds the signed-in user's token server-side and forwards to the API. The browser never holds the API token.
- Use `navigator.sendBeacon` as the page closes. Unsent batches wait in `localStorage` and go out with the next page.
- A phone app uses the same tracker with its own channel and an on-device queue.

## Server (`templates/api/events.ts`, `track.ts`)

`POST /events` (`ingest`) and the API's own `track()` both:
1. check each event against the shared list;
2. attach who and where: the user, country (`request.cf.country`), the parsed user agent, the team's own accounts flagged `excluded`;
3. dedup on the event id;
4. write each row to **every sink** with `Promise.allSettled`, logging a failed sink by name.

Two sinks, never D1 rows:

| Sink | Binding | What it is for |
|---|---|---|
| Analytics Engine | `analytics_engine_datasets` (`writeDataPoint`, index = user id or anonymous id) | Live reads for about three months through the SQL API: a user's journey, flow reports, dashboards. |
| Pipelines → R2 | `pipelines` stream (`send`) | The permanent raw archive as Parquet, for analysis later. |

D1 sees this data only as **daily rollups** written by a cron. A row per event in D1 burns its rows-written budget on telemetry instead of the product.

## Reading Analytics Engine

`POST https://api.cloudflare.com/client/v4/accounts/<account>/analytics_engine/sql` with an API token that can read Account Analytics. Index by user, so one user's journey reads one index. Give every read a timeout (the templates use 12 s) and a row cap, and say "cut short" when it hits the cap.
