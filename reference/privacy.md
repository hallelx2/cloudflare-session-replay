# What a recording may hold

One shared module defines the step shapes, the masking and the limits for every client and the API (`templates/shared/replay.ts`). A client and the server apply the same rules **twice**: the device strips before sending, and the API checks and strips again on ingest. A device is never trusted to have done it.

## Kept

- **Steps**: route; tap by stable selector (`data-testid`, id, role and name, nth-of-type path), plus the point; scroll position; focus; key names; screen size; tab visibility; errors (message and where).
- **Choices**: the value of a radio, checkbox or select. A picked option is the interesting part of a quiz bug.
- **API calls**: method, path, status, ms, request id.
- **The API's own answers**: full mode only, written by the API (not the device), with private fields stripped.

## Never kept

- **Typed text.** An input step carries the field and the **length** only. Ingest refuses a chunk where an input step carries a `value` for a text field (`typed_text`).
- **Element text.** A tap carries its selector, never `innerText`; text is where names and answers live.
- **Private keys** in any answer, at any depth, replaced by `[ref]`. The reference build's list is answer, answers, correct, key, explanation, solution, reasoning, rationale, worked, model_answer, marking, mark_scheme, why, teaching, note text and html, email, phone, token, access and refresh tokens, secret, password, code, otp, card, pan, cvv, account number, bvn, nin, address. Extend it per app: paid content and anything a stranger should not read.
- **Pixels.** No screenshots and no DOM snapshots.

## Limits (the reference build's numbers; set your own)

One upload at most 256 KB; 400 steps a chunk; 400 chunks a session; the ring keeps 3 minutes or 1,500 steps; full mode sends every 10 s; strings cut at 2,000 characters; an answer over 64 KB is kept as its shape only; 30 days' keeping.

## Who and when

- Signed out: nothing is recorded.
- **Ring** on every signed-in visit: sent only when an error happens.
- **Full** only when the API says so: an admin **watch** on the user (1–14 days, with a reason, audited), or a sample rate that defaults to 0.
- A device's "record me" header is honoured only when the API opened that visit in full mode for that same account. A server-rendered site strips the header from device requests and sets it only from its own httpOnly cookie.

## Retention

A bucket lifecycle rule (`replay-30d` on `replay/`) deletes the objects. A sweep deletes index rows past 30 days and watches once they expire. The privacy notice states the same 30 days: one number, three places, checked by a test.
