# Session replay for Cloudflare apps

A Claude Code skill, with working templates, for building session replay into any app on Cloudflare Workers, D1 and R2.

An admin opens a user's visit and watches it run again **through the app's own build**, every API call answered from what the API sent that user at the time, with each call's waterfall underneath. It records inputs and API answers, never pixels, so private content stays out. A fix can then be proved against the user's own visit, and one request can be re-run on a laptop against the data as it was.

## Install

```bash
git clone https://github.com/hallelx2/cloudflare-session-replay ~/.claude/skills/session-replay
```

Or for one project only: clone it into `<project>/.claude/skills/session-replay`. Claude Code picks the skill up when you ask for session replay, request tracing, error grouping or "reproduce this user's bug".

## What is inside

- `SKILL.md`: the phases in order (R0 ids → R1 errors → R2 traces → R8 privacy → R3 recorder → R4 player → R5 prove the fix → R7 phone → R6 data as it was), each with its done-when check.
- `reference/`: the Cloudflare mapping, the privacy rules, the player protocol, the re-run, and the pitfalls that each cost a failed build or a leak once.
- `templates/`: TypeScript from a production build with the names made generic: recorder shapes and masking, the replay driver, the timeline, the tracer, the replay service, the request tape and re-run, and the replay host Worker.

## Not a pixel recorder

Tools like rrweb copy whatever was on screen. This approach replays the real app from recorded inputs and API answers, so:

- no typed text, element text or private fields are kept (refused on ingest, not just stripped on the device);
- only admins can watch, and every view, play and tape read is audited;
- recordings expire with an R2 lifecycle rule.

## License

MIT
