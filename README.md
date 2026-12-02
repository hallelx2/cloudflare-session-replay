# Users, journeys and replay for Cloudflare apps

A Claude Code skill, with working templates, for building the whole "see what each user did" stack into an app on Cloudflare Workers, D1, R2 and Analytics Engine, plus its admin pages:

- **Ids on every request**: session, request, build, device.
- **An event log** from every surface: web, phone, bot, API, cron.
- **Each user's journey**: everything one person did, in order.
- **Flows and funnels**: where everyone stops, how long each step takes, what broke.
- **Grouped errors**, with regressions and the users each one reached.
- **A trace per request**, drawn as a waterfall.
- **Session replay**: an admin watches a user's visit run again **through the app's own build**, every API call answered from what the API sent that user then. It records inputs and API answers, never pixels, so private content stays out.
- **Proving a fix** against the user's own visit, exported as a Playwright test.
- **Re-running one request** on a laptop against the data as it was, with no model or payment call made again.

## Install

```bash
git clone https://github.com/hallelx2/cloudflare-session-replay ~/.claude/skills/session-replay
```

For one project only, clone it into `<project>/.claude/skills/session-replay`. Claude Code loads the skill when you ask for analytics events, user journeys, funnels, error tracking, tracing, session replay, a "reproduce this user's bug" tool, or any of their admin pages.

## What is inside

- `SKILL.md`: the layers in the order to build them, each with its done-when check.
- `reference/`:
  - `cloudflare.md`: each layer on Workers, D1, R2, Analytics Engine, Pipelines and HTMLRewriter, with the bindings.
  - `events.md`, `journeys.md`: the event log, one user's journey, and flows.
  - `privacy.md`, `player.md`, `rerun.md`: what a recording may hold, the replay protocol and its trust model, and the request tape.
  - `admin-ui.md`: every admin page, the player's controls, and the rules for each page.
  - `pitfalls.md`: mistakes that each cost a failed build, a leak or a wrong answer once.
- `templates/`: TypeScript from a production build with the names made generic, covering the shared shapes, the client tracker, the API services, D1 migrations, the replay host Worker, the admin pages in Next.js, and a framework-free player. `reference/templates.md` lists the names to change.

To typecheck the templates:

```bash
bun install && bun run typecheck
```

## Not a pixel recorder

Tools like rrweb copy whatever was on screen. This approach replays the real app from recorded inputs and API answers, so:

- no typed text, element text or private fields are kept (they are refused on ingest, not just stripped on the device);
- only admins can watch, and every view, play and tape read is audited;
- recordings expire with an R2 lifecycle rule.

## License

MIT. The icons in `templates/admin-next/src/components/icons.ts` are from Phosphor Icons (MIT).
