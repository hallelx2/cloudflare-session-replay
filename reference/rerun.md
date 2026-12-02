# R6: re-running one request against the data as it was

D1 Time Travel restores a database **in place**: it cannot clone a moment into a second database for you to poke at. So the request writes down what it saw while it runs, and a laptop replays that.

## The tape (`templates/api/tape.ts`)

While a fully recorded visit's request runs, the tracer holds a `TapeRecorder` and writes onto it:

- **every statement** through the store (`taped-store.ts` wraps both the D1 store and the laptop's SQLite store): op, SQL, parameters, the rows returned (or the error);
- **every outbound call** through the traced `fetch`: method, origin and path (never the query string), a hash of the request body, status, content type, and the answer's body, read from a clone in the background so a streamed answer still streams;
- **the request itself**: method, path, content type and body.

Caps: 2 MB a tape, 500 rows a statement, 1,500 entries, 256 KB an outbound answer, 64 KB a request body. Past a cap the tape keeps what fitted and counts what it dropped.

It is stored beside the visit's recording, `replay/<day>/<session>/tape/<request>.json.gz`, so the same R2 lifecycle rule removes both.

### What never reaches a tape

- Request headers, except the content type.
- Parameters of a statement on a credential table (sessions, sign-in codes, keys, push subscriptions, admin tokens): the statement is kept as `masked` and never answered from the tape.
- Columns named like a secret (`token`, `hash`, `secret`, `password`, `otp`, `api_key`, `signature`), in any row.
- Payment and contact keys in outbound answers (card, pan, cvv, account number, phone, authorization, tokens).

Edit the three regexes at the top of `tape.ts` for your schema. Then test them by scanning a real tape for the test account's session token.

### When a tape is kept

The tape starts in `onRequest` only when the record header is set, a session exists, and the request is not a play. In `onAfterResponse` it is taken off the tracer (so it is written once) and kept **only if** `keepResponse` confirms that the API itself opened this visit in full mode. A failed request skips `onAfterHandle`, so `onAfterResponse` is the one place that sees every request.

Reading a tape is an admin route that writes an audit row, and an MCP tool if you have an admin MCP.

## The re-run (`templates/api/rerun.ts`)

```
bun run rerun --file tape.json[.gz]
bun run rerun --day 2026-12-02 --session <visit> --request <request id>   # wrangler r2 object get … --remote
            [--copy-only] [--json]
```

1. Make a fresh in-memory SQLite from **this checkout's** migrations.
2. **Seed** it from the tape: each single-table read's rows are upserted (`ON CONFLICT DO UPDATE`), NOT NULL gaps get the type's zero, masked values are skipped, and foreign keys are off.
3. **Sign in** as the tape's user: seed the user row from taped rows, then insert a session whose hash the app's own auth accepts.
4. Run the request through `createApp` with two swaps:
   - the **store**: a statement whose SQL and parameters match a taped one exactly gets the taped rows (a recorded D1 error is thrown again); anything else reads the seeded copy. Writes land on the copy, and a write the partial copy refuses is listed as diverged instead of failing the run;
   - **`fetch`**: answered from the tape in order, picking by body hash when two calls share an address. A call the tape does not hold is **refused**, so nothing leaves the laptop.
5. Report the verdict: *still fails*, *fixed*, *now fails*, or *still works*. Exit 1 when the re-run answers 5xx, so main exits 1 on a recorded failure and the fix branch exits 0.

`--copy-only` reads only the seeded copy, for a fix that changes what is read.

## Where it stops

- A read the tape never saw (a fix that queries a new table) finds an empty table. The report says how many reads came from the copy.
- Rows past the 500-row cap are missing; the report notes dropped entries.
- Time: the app's clock starts at the tape's `at`; code that reads `Date.now()` directly drifts.
- Durable Object state, KV and R2 reads are not on the tape unless you wrap those bindings too (the tracer already spans them; add a `tapeFetch`-style hook if a bug depends on them).
