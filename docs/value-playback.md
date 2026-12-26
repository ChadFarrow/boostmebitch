# Value Playback Events on Nostr

This spec lives at its own canonical, app-neutral home — not inside either
participating app's repo, so there's one copy to link to instead of several
that can silently drift apart:

**→ [github.com/ChadFarrow/PC20-Nostr/nip-value-playback-events.md](https://github.com/ChadFarrow/PC20-Nostr/blob/main/nip-value-playback-events.md)**

Three kinds — **3369** (a receipt for one interval, regular), **23369** (a live
ticker, ephemeral) and **33369** (running totals, addressable). All three
reference content with NIP-73 `i`/`k` tags, so one `#i` filter finds every event
for a feed, an episode or a track regardless of which kind produced it.

**PARKED since 2026-12-06** (Chad: *"I don't think that's something we need to
work on now"*; *"just remove it from the UI and stuff, but definitely keep the
code"*; and 2026-12-11, after a desktop signer asked him to sign a kind:3369
from a background tab of www: *"stop the 3369/33369 events for now"*). **The one
switch is `STREAM_RECEIPTS_OFFERED` in `lib/storage.ts`**
(`NEXT_PUBLIC_STREAM_RECEIPTS=1` at build time; set on no deploy). A build
without it shows no switch and signs and publishes neither kind. It KEEPS a
stored opt-in (`bmb:stream_receipts`, `bmb:stream_summaries`) and does not read
it (Chad, 2026-12-12: *"keep the stored choices, remove the clean-up"*; #829 had
removed them once per page load). The payments do not read these accessors: a
settle pays, debits and writes its boostagram and `action` exactly as before.
The park reached `main` only on 2026-12-11 (#888: the same gate, the switch still
drawn). The code below is unchanged and comes back with that variable;
`RECEIPTS=1 npm run e2e:accountmenu` and `e2e:walletscreens` test it against such
a dev server, and `npm run e2e:receiptspaused` drives a streaming settle in both
builds. **To fix before it comes back:** `start` is the start of the whole batch
(`windowStartMs`, one value for all its buckets), so the receipt of a song paid
with the name can have a `start` in time that was heard as Anonymous.

**This app emits `3369` and `33369`** (when not parked). The ephemeral ticker `23369` is
specified and not implemented; nothing here publishes or reads it.
`npm run probe:kinds` covers all three, so the relay answer is on hand if it is
added later.

## What this app publishes, and what it deliberately doesn't

`3369` is emitted for **streaming settles only** — the unattended payments in
`lib/v4v/streaming.ts`, whose `action` is `'auto'` for a leg paying a song and
`'stream'` for one paying the show (`streamAction`, `lib/util.ts`). The receipt
carries whichever word the boostagram carried: both read it from `actionFor`, so
the Lightning payment and the Nostr record of it cannot disagree about what
earned the sats. A boost the user pressed keeps its
kind:1 note (`lib/nostr/boost-notes.ts`), and gets no 3369.

That split is the whole reason this feature is allowed to exist. `CLAUDE.md`
states that streaming publishes nothing to Nostr, because the only vehicle
available was a kind:1 and a note per ten-minute settle would bury the user's
own feed under machine output. A 3369 is queryable by any client and rendered by
none, so the prohibition on kind:1 is unchanged and this sits beside it rather
than replacing it. **Do not "improve" the receipt into a note.**

Implemented in `lib/nostr/value-playback.ts` (templates + publish + the summary
debounce), `lib/nostr/value-playback-summary.ts` (the arithmetic and the publish
predicate, import-free so `check:vpsummary` pins the real thing) and
`lib/v4v/streaming.ts` (`maybePublishReceipt`, `maybeQueueSummaries`, and
`paymentIds`, which is the single source of the identifiers both the boostagram
and the receipt carry). Opt-ins are `bmb:stream_receipts` and
`bmb:stream_summaries`, both default **off**; the control is `<StreamReceipts>`
in `components/streaming-settings.tsx`, shown on the wallet's Streaming screen
and, since 2026-12-05, in the account menu's "Nostr settings" screen.

Both publishes name their `owner`: a signature from another account (an extension
that changed accounts by itself) is not published, and a 33369 under the wrong
key would replace that account's own.

## Why a summary is derived and not accumulated

**This is the rule the whole 33369 implementation hangs off, and the obvious
design is the broken one.** A 33369 is ADDRESSABLE: one event per
`(pubkey, kind, d)`. Two people never collide — different pubkey, different
address — but a person signed into two apps on one key has **two writers at one
address**. An app that keeps a running total and adds to it has built a number
nobody else can reproduce, which is exactly why the other app's next publish
destroys it, silently, on someone else's device.

Deriving fixes it structurally rather than by coordination: both apps read the
same receipts, compute the same `amount` and `count`, and the second finds
nothing to say. The collision stops existing.

Kind `10333` solves its version with a read-merge-union, which works because
favorites are set members. Totals are not — merging two numbers whose overlap is
unknown double-counts — so the answer here is not to merge two results but to
make both writers compute the same one.

Three rules ride on that, and **not one of them can fail on a single device**:

- **Monotonic.** `amount` and `count` never decrease at an address. A writer
  deriving less has an incomplete relay view, not a smaller truth — relays lose
  events, a query hits a narrower set, a page truncates — and payments do not
  un-happen. The guard is `>=` on **both** fields rather than `!==` on either:
  an amount that grew while the count shrank is a partial read that happened to
  include one large receipt, and publishing it would lower `count`, which is the
  field a consumer uses to tell that a summary is behind.
- **Changed by VALUE, never by bytes.** `alt` is free text that two
  implementations will not word identically, and `first`/`last` are optional so
  one writer emits them and another does not. Under a byte comparison each app
  sees a "changed" event, rewrites it, and hands the other the same trigger —
  two devices rewriting one address forever, every publish locally reasonable,
  the only symptom being that it never stops.
- **Never publish on a read you cannot trust — and for a SUM that is a stricter
  question than the usual one.** `readIsTrustworthy` short-circuits on
  `eventInHand`, which is right for *may I believe this absence* and wrong here:
  one receipt arriving out of eighty-four is an event in hand and a badly
  incomplete total. `collectEventsDetailed` therefore calls the same pinned
  predicate with `eventInHand: false` forced, reducing it to "did every relay I
  reached actually answer". Reuse the function, decline the shortcut.

**The receipt walk proves it reached the END of every relay's history, or the
summary is not published** (`walkReceiptHistory`, `value-playback-summary.ts`,
pinned by `check:vpsummary` against the walk it replaced). Two rules, each a way
the published total stayed low — and stayed there, because the address is
monotonic (full-code review, 2026-11-19, finding 17):

- **A cursor per relay, never one for the union.** The old walk asked every
  relay for a page and took ONE `until` from the oldest event of any of them.
  A relay that missed the recent receipts answers a page reaching further back,
  so the next page started below every receipt the denser relay held between
  the two. `e2e:vpsummary` rebuilds it: 250 receipts on one relay, the oldest
  80 on another, both capping a REQ at 100 — the old walk published 180.
- **A short page is not the end.** A relay caps a REQ at a number of its own
  choosing and says nothing, so 100 events against a `limit` of 500 is either
  the whole history or a cap of 100. The end is a page that adds nothing new:
  `until` is inclusive, so the walk re-asks the boundary second and stops when
  that answer holds only receipts already seen. One extra page per relay.

It fails closed on: a page ceiling (`MAX_RECEIPT_PAGES`, now PER RELAY at that
relay's cap — 20 × 100 receipts on a relay capping at 100, past which the summary
stops updating and logs why); a relay that ignores `until`; a relay that connects
and stops answering (which `perRelayRead` counts correctly only since #687); a
relay lost after its first page; and a page lying wholly in the cursor's second
that is as large as any page the relay has returned, since NIP-01 has no cursor
finer than a second. The one shape it cannot see is named in the function's
comment. This is scan mechanics: the wire format, the three rules above and the
publish predicate are unchanged.

The stored summary is read too, and a degraded read of *that* also refuses:
without it there is nothing to enforce monotonicity against, so publishing would
be a blind write over a number that may be larger.

`receiptMatchesId` re-checks every event even though the `#i` filter already
narrowed it at the relay. A filter is how you ask, not proof of what you got,
and an over-answering relay here does not produce a visibly wrong event — it
produces a total that is quietly too big.

## Relay acceptance

`3369`, `23369` and `33369` sit in valid NIP-01 ranges (`1000 <= n < 10000`
regular, `20000 <= n < 30000` ephemeral, `30000 <= n < 40000` addressable) and
none of the three appears in the NIPs event-kind table, so there is no
collision. **Neither fact says a relay will take one.** Most general-purpose
relays store any regular kind, but this app's defaults are not all
general-purpose — `relay.fountain.fm` is an app's own relay — and a kind
allowlist or a rate limit is invisible until you write to one.

`npm run probe:kinds` is the measurement, **on a relay on this machine only since
2026-12-19**: it wrote receipts that look real to public relays, and no test may
do that (docs/testing.md). It signs with a key it generates, writes each kind to
each relay individually, and **reads each back**, which is
the half that matters: a relay can answer `OK true` and store nothing, and a
publisher trusting the OK then believes it has a durable record it does not
have. That verdict is reported as `accepted-not-stored` and is the dangerous
one.

For `23369` an empty read is the **correct** result — ephemeral events are
forwarded and not stored — so the probe reports that as `usable (ephemeral)`
rather than as a failure. Collapsing the two would mark every properly behaving
relay as broken in a table someone later trusts.

### Measured results

> Not measured on the public relays, and the probe no longer writes there: that
> needs Chad's yes. The table below is empty on purpose rather than guessed at —
> a plausible invented row is worse than no row.

| Relay | 3369 | 23369 | 33369 |
| --- | --- | --- | --- |
| relay.damus.io | | | |
| relay.primal.net | | | |
| nos.lol | | | |
| relay.fountain.fm | | | |

`npm run probe:kinds -- --read <npub>` also cross-checks a published summary
against the receipts it claims to sum, which is the check worth running after a
real listen. A summary **ahead** of what that read can see is expected and fine
— totals are monotonic and the writer may have seen more receipts than the probe
does. A summary **behind** the receipts means the writer under-derived, and
monotonicity has now pinned it there.

## Volume

Receipts are per settle, not per minute. `STREAM_SETTLE_INTERVAL_MS` is ten
minutes, so a continuous listen produces about six an hour — but that is the
floor, not the shape to plan for. A music show accrues into a bucket per
`<podcast:valueTimeSplit>` track and each settles against its own value block,
and a **live Split Kit show force-settles at every block change**, which is once
per song. The per-track case is what will meet a rate limit first, not the
timer.

Read the linked doc, not this stub, for the tag vocabulary and the rules.
