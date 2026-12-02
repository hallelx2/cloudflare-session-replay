# The admin UI

Two complete implementations are in the templates:

- `templates/admin-next/`: Next.js App Router, server components fetching through a typed API client, `"use client"` only for the interactive parts (the player, the drawers). Copy this one if your admin is React.
- `templates/admin/replay-player.ts`: the same player with no framework, bundled to one script for a plain HTML admin page.

The look (`admin-next/admin.css`, `components/ui.tsx`) is one product's kit. Keep the structure and swap the tokens for your brand. The icons are Phosphor (MIT).

## The pages

| Route | Page | Reads | What it must do |
|---|---|---|---|
| `/replay` | Recorded visits (`ReplayListView`) | `GET /admin/replay?user=&limit=` | KPIs (visits kept, users followed, errors caught), a list of visits newest first (user, site and build, length, steps, errors), the watch list with **Follow** / **Stop** (each needs a reason, audited). |
| `/replay/[session]` | One visit (`ReplayPlayer` for web, `AppVisit` for phone) | `GET /admin/replay/:session`, `POST …/play`, `GET /admin/traces/:request` | The player (below). An empty state when nothing is kept, a partial banner when one read failed. |
| `/errors` | Error groups (`ErrorsView`) | `GET /admin/errors`, `GET /admin/errors/:fp` | Groups by last seen, with count, users, sessions, first and last build, status pill. A drawer per group: stack, hits with links to each session's replay and each user's journey, **Resolve** / **Ignore** / **Reopen** (guarded on the from-state, audited). Regressions marked. |
| `/journeys` | Flows (`JourneysView`, `FlowMap`) | `GET /admin/journeys?days=` | One card per flow: screens left to right with reach, drop, median time and errors. "Not measured" where it is. 7 / 30 / 90 day switch. Click a screen to list who stopped there. |
| `/users/[id]/journey` | One user's journey (`UserJourneyMap`) | `GET /admin/users/:id/journey?days=`, `GET /admin/replay?user=` | A map by stage, moments in time order, each opening a drawer of facts. Visit moments link to their replay, error moments to their group. A header line: member or not, last seen, recorded visits. |

## The player

- **Frame.** The replay host URL at the user's own viewport, scaled down to fit and never up. `sandbox="allow-scripts allow-same-origin allow-forms"`.
- **Transport.** Play, pause, speed (1, 2, 4, 8×), a scrubber over the visit's real clock with marks for errors and API calls, and step forward / back. Seeking back reloads the frame and fast-plays to the target.
- **Steps list** beside the frame: each step described in words ("Tapped Start quiz", "Typed 12 characters", "Went to /pricing"), the one playing highlighted, and each result from the driver ("not found on this build", "page error").
- **Calls list**: method, path, status and ms for each call. Selecting one draws its **waterfall** from the R2 trace: bars placed by start offset and width over the request's own clock, coloured by kind (D1, fetch, R2, Durable Object, service), with rows read and written. If the trace was not kept, say why (only slow, failed or full-mode requests keep one).
- **Errors** in the visit sit on the scrubber and in a list, each linking to its group.
- **Phone visits** (R7) have no page to frame: draw the breadcrumb timeline screen by screen, with each tap as a ring at its point.
- **Only listen** to messages from the replay origin **and** the frame's own window.

## Rules for every page

- **Server-first.** The page fetches on the server with the admin's token. The browser never holds the API token. Mutations are server actions that re-check admin and send a reason.
- **States, not blanks.** Every page has loading (a skeleton the same shape as the page), empty (what would appear here and how it gets there), partial (which read failed, the rest still shown), and error.
- **Untrusted text.** Anything a user sent (an error message, a page path, a prop) is rendered as text, never as HTML.
- **Times** are shown in the admin's zone with "ago". Durations are in the visit's own clock.
- **Phone width.** The pages are used from phones during incidents. Below 768 px the player stacks (frame, transport, then lists), and tables become cards.
- **Every view of a recording, a play and a tape read writes an audit row.** The page needs no extra code for this because the API does it, but test it.
