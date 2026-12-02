# Journeys: one user, and every user through a flow

Two pages answer two questions:

- **A user's journey** (`/users/:id/journey`): what did this person do, in order, and where did it go wrong for them?
- **Flows** (`/journeys`): of everyone who started signing up (paying, onboarding…), how many reached each screen, where did they stop, how long did each step take, and what broke?

## A user's journey (`templates/shared/journey.ts`, `templates/api/journey.ts`)

`GET /admin/users/:id/journey?days=90` returns **moments** in order. Each moment has a stage, a kind, a title, start and end times, facts as label/value pairs, and links (a recorded visit, an error group, a payment).

- **Two sources, merged by time.** The event log covers what only the apps see: visits, onboarding steps, searches, taps on features, errors. Index it by the user id, and also by every anonymous id the user had before signing up. D1 covers what leaves a record: the account, checkouts and payments, grants, pauses, the work they did, the messages the app sent them.
- **Fold noise.** A visit's page views and taps become one moment ("Visited 6 pages in 4 min"), with the device facts from R0 (`deviceFacts`).
- **Stages** run left to right on the map, from arrived through signed up, onboarding, plan and payment, using it, account and messages, to errors and slowness. Rename them for your product in `JOURNEY_STAGES`.
- **Unfinished work** (a test started, never handed in) is "still going" while it is recent, and "abandoned" after that.
- **Cap** at `JOURNEY_MAX_MOMENTS` and say when it is cut.
- Read only, admins only, and audited if your policy requires it.

Each visit moment links to its recording (R4). Each error moment links to its group (R1), and the group lists every user it hit. That is the loop: **error group → users → journey → replay → fix → prove on the replay (R5)**.

## Flows (`templates/shared/journeys.ts`, `templates/api/journeys.ts`)

A flow is **data**: an ordered list of screens, each with the matches that count as reaching it:

```ts
{ id: "signup", title: "Sign up", steps: [
  { id: "landing", match: [{ page: "/" }] },
  { id: "form", match: [{ event: "signup.started" }] },
  { id: "account", match: [{ d1: "users.created" }] },     // a record beats an event where one exists
  { id: "verify", match: [], why: "The app sends no event for this yet." },
]}
```

- **A screen with no match is not measured.** The API returns null for it and the page says "not measured", with its `why`. Never a zero and never a guess.
- **Measure what the apps actually emit**, not what the event list allows. Check by querying the log before you add a match.
- **Who counts**: a user by account id, a visitor by anonymous id (joined to the account when one batch carried both). The team and test accounts are left out.
- **Report**: for each screen, the people who reached it, the drop from the previous screen, the median time from the previous screen, and the errors seen there. `GET /admin/journeys/:flow/people?step=` lists the people who stopped at a screen, each linking to their journey.
- **Cache** one report per window in a D1 snapshot row for about 15 minutes. A failed read is an error state and is **never cached**.

## Designed flows (optional)

If your designs are drawn as flows (screens and arrows on a canvas), export them to `journeys.json` (`templates/admin-next/src/module/journeys/data.ts` reads it). Each real moment is then placed on the designed screen it happened on (`designed.ts`), and the user's journey can be drawn over the design. It is empty in the templates, and the pages work without it.
