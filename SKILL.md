---
name: session-replay
description: Build session replay into a Cloudflare app (Workers, D1, R2) so an admin can watch a user's visit run again through the app's own build, every API call answered from what the API sent then. Covers ids on every request, grouped errors, per-request traces, a privacy-safe recorder, the replay host and player, proving a fix against the user's own visit, and re-running one request on a laptop against the data as it was. Use when adding replay, session recording, "see what the user saw", request tracing or waterfalls, error grouping, or a "reproduce this user's bug" tool.
---

# Session replay on Cloudflare

**Replay** means an admin opens a user's visit and watches it run again *through the app's own build*. Every API call is answered from what the API sent that user at the time, and each call's waterfall shows underneath.

The recorder keeps **inputs and API answers, never pixels**. A pixel recorder (rrweb and the like) copies whatever was on screen, private content included. This one replays the real app, so a fix can be proved against the user's own visit.

`templates/` holds working TypeScript from a production build. Copy a file, rename the names marked in [reference/templates.md](reference/templates.md), and keep its tests' ideas. How each phase maps to Workers, D1, R2, Durable Objects and HTMLRewriter is in [reference/cloudflare.md](reference/cloudflare.md).

## Before you start

Measure these for the target app and write the answers into its plan. Each one changes a phase:

- **Clients.** Which ones exist (sites, phone app, bot), and which send events today.
- **Old builds.** Whether deploys keep old versions reachable: Workers version ids, preview URLs, gradual deployments. This decides whether a replay can run on the user's own build (R4).
- **The database's point in time.** D1 Time Travel restores **in place only**; it cannot restore into a separate database. This decides R6.
- **Shared caches.** List every cache between the client and the API: the Cache API, KV, isolate memory, the CDN. A replay must bypass each one (R4).
- **Privacy.** The privacy notice, retention, and who may watch. These are the owner's decisions, and R8 ships before anything records.

## Phases, in order

Each phase is its own PR, merged and live before the next one starts. Ship the **API before the client**, every time: the client must work against an API that lacks the new route, answering "off" and recording nothing.

### R0: ids on everything
Every request carries two ids:
- a **session id**, one per visit, from a first-party cookie or from app memory;
- a **request id**, minted by the API and returned as a header.

Also send the client, its build, and the device: kind, screen and network.
*Done when* one id joins a page view, its API calls and its errors in Workers Logs.

### R1: errors, grouped
Put a client error handler on every surface, and record the API's own 5xx. Fingerprint errors into **groups** by kind, normalised message, and where they happened.

Each group keeps its recent hits with their session and request ids. It also has a state machine (open → resolved, and back to open as a *regression*) whose moves are audited.
*Done when* a thrown error shows as one group listing the sessions it reached.

### R2: a trace per request
Wrap the API's database, outbound `fetch`, R2 and service bindings in **spans**. Each span records kind, name, start offset, ms, rows read and written, and status. The tracer lives in `AsyncLocalStorage` (`templates/api/tracing.ts`).

Always log a summary. Keep the full trace in R2 at `traces/<UTC day>/<session>/<request>` only when the request was slow, answered 5xx, or belongs to a visit recorded in full. Cap the spans per trace and count the ones dropped.
*Done when* a slow request's trace lists every SQL statement with its rows and time.

### R8: privacy line, access, retention (ships before R3)
- The privacy notice says in plain words what is kept, why, and for how long.
- Only admins read recordings, and **every view is audited**.
- Retention is an R2 lifecycle rule on the prefix, plus a sweep of the index table.
- Measure the cost per 1,000 visits and set a cap.

*Done when* the notice is live and viewing a recording writes an audit row.

### R3: the recorder
Record **steps**, not pixels: route, tap (by a stable selector, never its text), input, scroll, focus, key, resize, visibility, every API call (status, ms, request id) and errors. The rules that keep it safe are in [reference/privacy.md](reference/privacy.md). The shapes, masking and limits live in `templates/shared/replay.ts`.

- **Two modes.**
  - *Ring*: every signed-in visit keeps its last few minutes on the device and sends them only when an error happens.
  - *Full*: a followed user (an admin "watch", time-boxed and audited) or a sampled share. The device streams every few seconds, and the API keeps **its own answer to each call** for that visit.
- **Seed `Math.random`** and send the seed, so shuffles replay identically.
- **The API decides full mode, never the device.** A client header asking to be recorded is honoured only for a visit the API itself opened in full mode, for the same account.

*Done when* an error visit's chunks land in R2 with private fields stripped. Check this by scanning a real recording for private text.

### R4: the player
The admin plays a visit through the real site in a frame. The parts, the protocol and the trust model are in [reference/player.md](reference/player.md):

1. An admin route mints a short-lived **play token**: an HMAC over the session and an expiry, and minting it is audited.
2. A **replay host** Worker on its own subdomain (`templates/replay-host/replay-host.ts`) checks the token and keeps it in host-only cookies. It forwards to the visit's site with a stand-in session and the play as headers. It strips frame-blocking headers and cookies, and injects the **driver** (`templates/shared/replay-driver.ts`) at the top of every page with HTMLRewriter.
3. Every client forwards the play headers to the API. The API answers **any** request carrying them from the recording, before routing. A play never reads or writes live data.
4. The player (`templates/shared/replay-timeline.ts` is its pure core) posts steps to the driver. It shows each result (such as "not found on this build"), the API calls, and a call's waterfall from R2.

*Done when* a recorded visit plays end to end, and a forged or expired token gets nothing.

### R5: prove the fix on the user's own visit
Play the recording against a fix branch's build and report whether the error recurs and where the screens diverge. Then export the recording as a Playwright test, with the recorded answers as fixtures and the steps as actions, so the bug stays fixed. The parts:

- **A fixture**: the steps plus the API's answers, exported through an admin tool, with any key that could name the user replaced.
- **One matching rule**, shared by the API's live play and the local stub, so a replay and its test never disagree. It matches on method and path, taking the first answer at or after the step's moment with about 2 s of clock slack.
- **A stub API** on localhost that answers only from fixtures. A call the visit never made gets 404 `not_recorded` and is listed as "this build makes a new call".
- **A checker** that serves the stub and plays the steps on the build with Playwright, using the recorded viewport, seed, stand-in session and play headers per step. It exits 1 while a recorded error recurs. Errors are compared with numbers and hashes blurred.

*Done when* a seeded bug's recording exits 1 on the buggy build and 0 on the fix, with every answer coming from the stub.

### R7: the phone app
The phone app gets the R0 headers, the R1 handlers, and a breadcrumb recorder using the same step format. Replay it on its web export if that renders faithfully. Otherwise use the breadcrumb timeline plus a run on an emulator.

### R6: the data as it was
D1 cannot clone a point in time into a separate database, so record a **tape** instead (`templates/api/tape.ts`, `taped-store.ts`, `rerun.ts`). While a fully recorded visit's request runs, the store and the outbound `fetch` write down:
- each statement, with its parameters and the rows D1 returned;
- each outbound call, with its answer.

A laptop script seeds a local SQLite database from the tape and runs the request through this checkout's API. Paid model calls and payment providers are **never called again**: they are answered from the tape. How it works and where it stops is in [reference/rerun.md](reference/rerun.md).
*Done when* a recorded failure still fails on the tape, a fix makes it pass, and no network call leaves the laptop.

## Rules that bit us

Read [reference/pitfalls.md](reference/pitfalls.md) before R3 and R4. Each entry cost a failed build, a leak or a wrong answer once.
