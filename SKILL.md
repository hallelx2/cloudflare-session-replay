---
name: session-replay
description: Build the whole "see what each user did" stack into a Cloudflare app (Workers, D1, R2, Analytics Engine) and its admin UI. Covers ids on every request, an event log from every surface, each user's journey, flows and funnels, grouped errors, per-request traces and waterfalls, a privacy-safe recorder, an admin player that replays a visit through the app's own build, proving a fix against the user's own visit, and re-running one request on a laptop against the data as it was. Use when adding analytics events, user journeys, funnels, error tracking, request tracing, session replay, or a "reproduce this user's bug" tool, or when building any of their admin pages.
---

# Users, journeys and replay on Cloudflare

This skill builds one loop:

**an error group → the users it hit → one user's journey → the visit, replayed → the fix → proved on that same visit.**

The layers that make the loop possible:

| Layer | Answers |
|---|---|
| Ids (R0) | Which visit, request, build and device was this? |
| Event log | What did people do, on every surface? |
| Journeys and flows | What did this one person do? Where does everyone stop? |
| Errors (R1) | What broke, for whom, and has it come back? |
| Traces (R2) | Why was this request slow, and what did it touch? |
| Replay (R3, R4, R5, R7) | What exactly did the user see, and does the fix hold on their visit? |
| Tape (R6) | What did this request read and get told, run again on a laptop? |
| Admin UI | One page per question above, linked to each other. |

**Replay** means an admin opens a user's visit and watches it run again *through the app's own build*. Every API call is answered from what the API sent that user at the time, with each call's waterfall underneath. The recorder keeps **inputs and API answers, never pixels**. A pixel recorder (rrweb and the like) copies whatever was on screen, private content included; this one replays the real app.

`templates/` holds working TypeScript from a production build, with the names made generic, covering every layer and the admin pages. Copy a file and rename what [reference/templates.md](reference/templates.md) lists. How each layer maps to Workers, D1, R2, Analytics Engine, Pipelines and HTMLRewriter is in [reference/cloudflare.md](reference/cloudflare.md). How to build the pages is in [reference/admin-ui.md](reference/admin-ui.md).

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

### Events: one log from every surface (with R0)
Build one list of event names with typed props, and one tracker shared by every client. Batches go through the site's own server to `POST /events`, and the API writes them to Analytics Engine (live reads) and Pipelines → R2 (the permanent archive). D1 gets daily rollups only, never a row per event. Events carry ids and labels, never what a user typed. Details are in [reference/events.md](reference/events.md).
*Done when* a page view, a tap on a feature and a server-side event from the same visit come back from one Analytics Engine query by user id.

### R1: errors, grouped
Put a client error handler on every surface, and record the API's own 5xx. Fingerprint errors into **groups** by kind, normalised message, and where they happened.

Each group keeps its recent hits with their session and request ids. It also has a state machine (open → resolved, and back to open as a *regression*) whose moves are audited.
*Done when* a thrown error shows as one group listing the sessions it reached.

### Journeys and flows
- **One user's journey**: their moments in order over 7, 30 or 90 days. Merge the event log (indexed by user id and by every anonymous id they had before signing up) with D1 records (account, payments, work done, messages sent). Fold noise into one moment per visit.
- **Flows**: each flow is data, an ordered list of screens with what counts as reaching each. The report gives reach, drop, median time and errors per screen, plus who stopped where. A screen nothing measures says "not measured", never 0.

Details are in [reference/journeys.md](reference/journeys.md).
*Done when* the sign-up flow's numbers match a hand count from the log for one day, and a user who stopped at a screen opens to their journey.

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

## The admin UI
Build the pages as each layer lands, not at the end. Every page is server-rendered with the admin's token, has loading, empty, partial and error states, renders user text as text, and works at phone width. The pages:

- **Recorded visits**, with the watch list.
- **One visit's player**: a frame, transport, steps, calls, and a waterfall per call.
- **Error groups**, each with a drawer of hits.
- **Flows**.
- **One user's journey**.

Each links to the next in the loop above. Specs, the player's controls and both implementations (Next.js, and plain HTML) are in [reference/admin-ui.md](reference/admin-ui.md).

## Rules that bit us

Read [reference/pitfalls.md](reference/pitfalls.md) before R3 and R4. Each entry cost a failed build, a leak or a wrong answer once.
