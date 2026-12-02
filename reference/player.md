# The player: parts, protocol, trust

```
admin page ──frame──▶ replay.<domain>/__replay?t=<token>&seed=&path=
                         │ router: check token with the API, set host-only cookies, 303 to path
                         ▼
                      replay.<domain>/<page>  ──▶ the visit's own site (stand-in session, play headers)
                         │ driver injected first in <head>            │ site forwards play headers on every API call
                         ▼                                             ▼
                      postMessage steps ◀──▶ admin player        API: any call with a play header is answered
                                                                  from the recording, before routing
```

## The play token

`<session>.<until ms>.<hex HMAC(secret, "replay.<session>.<until>")>`, two hours. Minted by an admin route that writes an audit row (`replay.play`). The API checks the signature (constant-time compare) and the expiry on **every** call, so the headers are worthless without a fresh token. `GET /replay/check?t=` returns the session's site, viewport and build to the router.

## The replay host (`templates/replay-host/replay-host.ts`)

- Its own subdomain, so its cookies never reach the real site: **host-only** cookies (no `Domain=`), `Secure`, `HttpOnly`, carrying the token, the site and the seed.
- Before forwarding: delete the browser's `cookie` and `authorization`, set a **stand-in session cookie** (so the site renders signed-in pages), and set the play header plus the step-time header (from a cookie the driver writes).
- On the way back: drop `x-frame-options`, set CSP `frame-ancestors <admin origins>`, `cache-control: no-store`, `x-robots-tag: noindex`, and delete every `set-cookie`. For HTML, prepend the driver script into `<head>` with HTMLRewriter, before the page's own scripts.
- Cache token checks per isolate for about a minute, so files don't each cost an API call.
- No live token means a 401 with nothing of the site.
- It deploys by hand when its Worker has no build trigger. Check that before the PR.

## The driver (one self-contained script, `templates/shared/replay-driver.ts`, bundled to an IIFE at build)

- Seeds `Math.random` (mulberry32, the recorder's own) before the page runs.
- Writes the step-time cookie before each step, so the page's server asks for the answers of that moment.
- Accepts `postMessage` only from the admin origins: `{type:"replay:step", i, step, at}`. It plays route (`location.assign`), tap (`click()` on the selector, else the point), input (the native value setter plus input and change events, or dots of the recorded length), scroll, focus and key.
- Answers `replay:done {i, ok, note?, url, navigating?}`, plus `replay:ready` on load and `replay:error` for the page's own errors.
- Ship it as a prebuilt bundle with a "bundle is current" test. `Function.toString()` breaks under minifiers that add helpers (`__name`).

## The API side

- One early hook (before routing): a request with the play header returns the recorded answer. Match on method and path, taking the nearest recording at or after `at` minus 2 s. Otherwise it returns 404 `not_recorded`, or 401 `replay_ended` for a bad token. It never falls through to a real route.
- Type that hook's return as nothing. Elysia folds an `onRequest` hook's return type into every route's Eden type (each client answer became `Response | data`).

## The clients

Every server-side API helper copies the play headers from the incoming request onto its API calls, and drops the record header during a play. Any shared read cache is **bypassed** during a play: all plays share one stand-in session, and an edge cache would otherwise hand one play's answers to another visit, or to real users.

## The admin player

- The frame sits at the user's viewport, scaled down to fit (never up), with sandbox `allow-scripts allow-same-origin allow-forms`.
- Steps play one at a time, waiting the visit's own gap capped at 2.5 s (divided by the speed: 1/2/4/8×). Only route, tap, input, scroll, focus and key are posted. Calls, errors and resizes are shown beside the frame.
- A step the page does not answer within 5 s is marked and passed. Seeking forward plays at once; seeking back reloads the frame and fast-plays up to the target.
- Selecting a call loads its waterfall from R2: bars at `at/ms` across the request's own clock.
- Messages count only from the replay origin **and** the frame's own window.

## Building the driver bundle

`replay-host.ts` imports `DRIVER_JS` from a generated `driver.gen.ts`. Make it with a script run at build time, and test that the checked-in file matches:

```ts
const out = await Bun.build({ entrypoints: ["shared/replay-driver.ts"], format: "iife", minify: true });
await Bun.write("replay-host/driver.gen.ts", `export const DRIVER_JS = ${JSON.stringify(await out.outputs[0].text())};\n`);
```
