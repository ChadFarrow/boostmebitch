# Park the streaming receipts

**Asked for (Chad, 2026-12-06):** "Let's work on removing the streaming
receipts, because I don't think that's something we need to work on now." The
site "is kind of focused on sending boost to Nostr currently." Then: "just
remove it from the UI and stuff, but definitely keep the code." Earlier: "it was
hard to tell what that is ... I haven't really tested it."

Asked whether LIKE, FOLLOW or ZAP on notes should go too: no, "they're helpful
features" (FOLLOW: "if you find someone's comment ... you can just follow them").

## Approaches

- **A. Park it (chosen, Chad: "A").** The two switches leave the app, nothing
  publishes, the code stays unused and easy to bring back.
- **B. Delete it.** Same visible result; ~1,000 lines, their checks and docs go.
  Bringing it back means a revert. Not chosen.

## Design

- **One switch for the feature, at build time:** `NEXT_PUBLIC_STREAM_RECEIPTS`.
  Unset (production, beta, ui-batch) = parked. `=1` brings the feature back as it
  is today. Defined once in `lib/storage.ts` next to the two accessors.
- **Nothing publishes while parked, also for a listener who switched it on.**
  `storage.streamReceipts.get()` and `storage.streamSummaries.get()` return
  `false` while parked. Every publish gate already reads them first (the receipt
  in `lib/v4v/streaming.ts`, the summary queue there, and the summary flush in
  `lib/nostr/value-playback.ts`), so `streaming.ts` does not change.
- **The saved choice is cleared while parked.** The getter removes
  `bmb:stream_receipts` and `bmb:stream_summaries`. A listener who opted in
  before the park is not opted in when the feature comes back.
- **The UI:** `<StreamReceipts>` renders nothing while parked, so the switches
  leave both hosts: "Posting to Nostr" (account menu) and the wallet's Streaming
  screen. The Posting row value loses "· streaming record on" by itself (it
  reads the getter).
- **Not changed:** streaming payments themselves, `paymentIds` (the boostagram
  uses it), `lib/nostr/value-playback*.ts`, the kinds, `check:vpsummary`,
  `e2e:vpsummary` (it calls the summary cycle directly), the bunker notice's kind
  labels, the sign-out cancel. LIKE, FOLLOW and ZAP stay.

## Tests

- `e2e:accountmenu` and `e2e:walletscreens` check the parked state by default:
  no receipts switch on either screen; a seeded `bmb:stream_receipts=1` reads
  back absent; the Posting row says only "Boosts: …".
- With `RECEIPTS=1`, against a dev server started with
  `NEXT_PUBLIC_STREAM_RECEIPTS=1`, they run today's receipts checks (names,
  tones, both disclosures from #828), so the parked code stays tested.

## Left to the builder

Exact names, where the parked branch sits in each test, and the doc wording
(`docs/value-playback.md`, `docs/streaming.md`, `docs/ui.md`, `docs/testing.md`
each get a "parked 2026-12-06" line).
