# Value Playback Events on Nostr

This spec lives at its own canonical, app-neutral home — not inside either
participating app's repo, so there's one copy to link to instead of several
that can silently drift apart:

**→ [github.com/ChadFarrow/PC20-Nostr/nip-value-playback-events.md](https://github.com/ChadFarrow/PC20-Nostr/blob/main/nip-value-playback-events.md)**

Three kinds — **3369** (a receipt for one interval, regular), **23369** (a live
ticker, ephemeral) and **33369** (running totals, addressable). All three
reference content with NIP-73 `i`/`k` tags, so one `#i` filter finds every event
for a feed, an episode or a track regardless of which kind produced it.

**`3369` is on ALPHA only since 2026-12-30, and "None" until the person chooses. `33369` stays
parked. `23369` is specified and not built.** No screen of this app reads or shows any of them.

## The quiet record: one 3369 for each streamed payment

Chad, 2026-12-30: *"I want to post auto posts to Nostr but not seem spammy"*, *"I like the 3369
idea"*, *"I want 3369 per auto boost"*, *"make [sure] it covers all the same info as the nip 73
post but just quiet"*, and *"I don't want these pinging the artist and these are so apps like BMB
and only boosts can share this data"*. Then, about the choice: *"these should have the same setting
as boosts do with my feed, anon or none for auto boosts"*, and "That's perfect" to the table below.

| "Streamed sats" on Settings › Nostr | What each streamed payment that SETTLED makes |
|---|---|
| None (the start) | nothing |
| My feed | one event under the listener's key, with the name on their boosts |
| Anonymous | one event under the SITE's key, with no name and no key of the listener |

No timeline draws the kind; an app that looks for a show, a song or a listener finds it. A boost the
person pressed keeps its kind:1 note and gets no 3369. **Do not "improve" the record into a
note**: a note per payment buries the person's own feed, which is why streaming publishes none.

| Part | Where |
|---|---|
| What was paid and where it was heard, and which feeds are never named | `paidPlaces`, `streamSentence` (`lib/util.ts`) |
| The event, the disk record, `maySignNow`, `relayRefused` | `lib/nostr/quiet-record.ts` (no imports; `check:quietrecord`) |
| From one settled payment to its facts | `noteRecord` (`lib/v4v/streaming.ts`) |
| The time that a record covers | `markHeard`, `withSpan` (`lib/v4v/stream-ledger.ts`; `check:stream`) |
| Disk, signer, relays | `lib/nostr/quiet-record-run.ts` (`e2e:streamrecord`) |
| Whose record it is | `recordAs`, `recordBy` (`lib/nostr/quiet-record-run.ts`) |
| The site's signature | `app/api/nostr/stream-record-sign` (`e2e:recordsigner`), [`security.md`](security.md) |
| The choice | "Streamed sats" in the table of `<PostChoice>`, Settings › Nostr ([`nostr.md`](nostr.md), "One choice for all posts"); signed out the row "When I stream sats" (`<GuestStreamChoice>`); `bmb:stream_record_as:<npub>` |

**It is a choice of its own, and the name on the payments can only make it less.** The choice for
boosts is not read here. The payment keeps its own word: with boosts on "Don't post" it says
`nostr: false`, with or without a record ([`money-boosts.md`](money-boosts.md)). That asks the
receivers not to post it. "Name on streamed payments" is read here: with Anonymous there, "My feed"
makes an Anonymous record too, and with None nothing (`stricterRecord`). A record under the
listener's key beside a payment without a name would say who paid. **"Not chosen yet" is stored as
no key at all, not as "None"**, so the choice for all posts can tell the two apart. The old yes to
`bmb:stream_receipts` does not count.

## An Anonymous record, which the site signs

**It says what was paid, where it was heard (the show and the episode, or the playlist, as an
Anonymous boost note does), how much and when.** Chad, 2026-12-30: *"anon just means your name isnt
tied to the nostr post using your keys"*. No `name`, no `position`, no `start` and `end`, no
`session` of the listen. Those four would tie the records of one listener together: the end of one
is the start of the next. `session` holds a random number of this ONE record instead, so two people
who pay the same in the same second make two events, and a record that is asked for twice is one.
What stays is the pattern: some records for one show, minutes apart, can be one listen, and a playlist
that one person plays can point to them.

- The browser sends guids, sats, the action and the time (`siteRecordAsk`). The server takes each
  word from Podcast Index, or from our own playlists, and writes the event (`siteRecordFacts`).
- A feed that Podcast Index does not hold gets none. An item that it does not hold, as a live show,
  is left out, and the sats are the show's. With `ask` (below) there is no record.
- It goes to the app's relays (`DEFAULT_RELAYS`), and to `relay.onlyboosts.social` beside them (below). Never to
  a list of the listener's: that would point to them.
- No signer is asked, so it goes out of a hidden tab too, and signed out as well (as a boost).
- `429` or no answer: it waits. A `408` or a `5xx`: it waits, and the next one is tried. Any other no: dropped.
  So a show whose `podcast:guid` is no UUID gets no Anonymous record, and a device whose clock is more
  than 5 minutes fast gets none.

**It has NO PROOF OF PAYMENT, and that has to be asked again before this leaves alpha.** The site
signs a boost note only with a paid stamp of 1%. A record comes with each streamed payment, and
those must not change, so it has no stamp: anyone can ask the route for a false one, within its
limits, and it stands under the account of the main site, because alpha signs with the same key. Chad
said yes to that for alpha only (2026-12-30); the proof is settled before it goes further. So a reader must take a record under an app's key as a claim, never as a proof. (A record
under a listener's key is a claim too, but one that a person signed.)

## A record under the listener's key

**The first pair is what was paid; every later one is where it was heard.** A song names its own
feed and item, then the show and the episode, or the playlist. A reader that adds sats up counts
the first pair only (`receiptMatchesId`), or a show's total holds the sats of every song in it.

**`name` is the name that the payment itself carried**, the one on the person's boosts. It is public
for good too, so the row and the privacy page say it before the press (the approver of #1138).

**No record at all, and the payment is the same:** "None" here or for the name on the payments, no
leg paid, or the wallet never answered (it may have paid or not, and a signed record cannot be
taken back).

**A feed that can be private is never named.** A feed opened by its own address can hold the
listener's key in that address, and its guid can be the public show's. So the runner names only a
feed that Podcast Index knows by its guid. A private feed that is PAID gets no record; a song
heard IN one gets its record without that place, its title, or a word of it. "Could not ask" is
no answer: the record waits.

**A copy forgets that its feed was private** (the review of #1138 found it): a download, a
favorite and a row of the queue keep a feed id of 0, "not known", beside the public show's guid.
`paidPlaces` marks such a place with `ask`, and the runner names it only when Podcast Index holds
that ITEM in that feed, with the title from there.

**The time is the time of these sats.** Until 2026-12-30 `start` was the last payment of the whole
item, one value for all its receivers, so a song's record began before the song and could cover
time heard as Anonymous. Now each receiver's balance keeps its own stretch, and a stretch begins
again after Anonymous, after a page load and after a change of the choice: no tick saw what was between. Sats
that waited on the disk keep their own. No stretch, no record. `amount` is the whole payment, so
sats of a balance from before a stretch are in it: the page loaded again, or the choice was None or
Anonymous when they were heard and is My feed when they are paid. Their time is not.

**The signer is asked once for each record, and never out of a page that is not on the screen.**
On 2026-12-11 a desktop signer asked Chad to sign a 3369 from a background tab, and the first
version was switched off that day.

- The key that this app keeps signs at once, also in the background.
- An extension can answer by itself or ask the person, and nothing tells which. So it is asked
  with the app on the screen, until it once answers faster than a person can (`PERSON_MS`); then
  it signs in the background too, for this page load. A permission of a few minutes that ends in
  the background can so open one question there, and its answer ends that.
- A remote signer (NIP-46) can ask on another device: only with the app on the screen.
- Amber opens as an app of its own each time: never, and the row says so.
- What cannot be signed waits on the disk (`bmb:stream_record:<id>`), 100 records and 7 days at
  most, and goes out when the app is on the screen, or at the next open, under the same account
  only. It leaves the disk BEFORE the signer sees it, so a page that dies cannot ask twice.
- One "no" drops all that wait and asks nothing more in this session. Silence asks nothing more
  either, but keeps what waits behind that one for the next open, and so does an answer with another
  account's key. The one that was asked is gone in each case. A press on "My feed" clears all three. Each account has its own.
- A record that each relay ANSWERED no to is dropped. One that some relay answered no to waits for
  the others, and does not stop the ones behind it. With no answer at all, everything waits. A relay
  that refuses the KIND is not asked again in this session; `invalid:` is about one event.
- The row says what holds the records back, and how many wait.
- A change of the choice drops what waits for that account. A record goes out under the choice it was
  made with, or not at all: never first as "My feed" and then signed by the site, or the reverse.
- `created_at` is the moment the payment settled, also when it is signed a day later.

**A relay that says no is no failed payment.** Its answer (`relayRefused`) keeps it out for the
rest of the session; a fault, a rate limit and no answer do not. When no relay takes a record it
waits with its signature, and the SAME event goes out later: a second signature would count the
sats twice. Relays are the person's write relays and the app's default ones (`resolvePublishRelays`),
never `relay.wavlake.com`.

**`relay.onlyboosts.social` gets each record too, BESIDE that list** (Chad, 2027-01-01; `sendRecord`,
`quiet-record-run.ts`), for "My feed" and for "Anonymous". Until then it was left out, because what
read it showed each event as a boost. That is over: its policy has a class of its own for this kind,
the site's live list and its collector ask for kind 1 only, and its table of records (`playback_receipts`)
is read by no page (ReedBTC/onlyboosts at `d91910d`, read 2027-01-01).

- **Nobody waits for it, and its answer counts nowhere.** A record that it alone took waits for the
  others, as before. So its limit stops nothing: 120 an hour for one key, and the site's key signs the
  Anonymous records of ALL listeners. Its collector copies records from Primal, nos.lol and
  `relay.fountain.fm` each hour, so one that it refused for the limit can still come there.
- **It is never marked as a relay that refuses the kind.** It also says "blocked" for one show on its
  list of excluded ones, and the next record can be of another show.
- It is not in `DEFAULT_RELAYS`, and no other kind goes there for this reason. A list that the person
  wrote by hand (`bmb:relays`) stays the whole list for a record under their own key.

`action` is `'auto'` for a payment to a song and `'stream'` for one to a show (`streamAction`), the
same word as in the boostagram: both read `actionFor`.

## The parked totals (33369)

Parked since 2026-12-06 (Chad: *"just remove it from the UI and stuff, but definitely keep the
code"*; 2026-12-11: *"stop the 3369/33369 events for now"*). **The one switch is
`STREAM_RECEIPTS_OFFERED` in `lib/stream-receipts-flag.ts`** (`NEXT_PUBLIC_STREAM_RECEIPTS=1` at build time; set
on no deploy). A build without it shows no switch and publishes no total. It KEEPS a stored opt-in
(`bmb:stream_receipts`, `bmb:stream_summaries`) and does not read it (Chad, 2026-12-12: *"keep the
stored choices"*), **so an old yes does not turn the quiet record on**. In a build with the
variable, `bmb:stream_receipts` does turn records on, as "My feed" does.
`RECEIPTS=1 npm run e2e:accountmenu` and `e2e:walletscreens` test such a dev server, and `npm run
e2e:receiptspaused` drives a streaming settle in both builds.

The code is `lib/nostr/value-playback.ts` (publish and the debounce),
`lib/nostr/value-playback-summary.ts` (the arithmetic, import-free, `check:vpsummary`) and
`maybeQueueSummaries` in `lib/v4v/streaming.ts`. It reads the records of August to December 2026
and the new ones alike.

Both publishes name their `owner`: a signature from another account (an extension that changed
accounts by itself) is not published, and a 33369 under the wrong key would replace that
account's own.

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

**Read on 2026-12-30, not written**: the question was which relays still hold the records that
the first version published from 27 August to 12 December 2026. The probe does not write to a
public relay, so "does it take a new one today" is not measured. An empty cell is not known.

| Relay | 3369 | 23369 | 33369 |
| --- | --- | --- | --- |
| relay.damus.io | holds them: 145 in one answer, which has a limit | | |
| relay.primal.net | holds them: 64 in one answer, which has a limit | | |
| relay.ditto.pub | holds them | | |
| nos.lol | not known: no connection, twice | | |
| relay.fountain.fm | refuses: "kinds not supported" | | |

Nobody else's 3369, 23369 or 33369 was on the nine relays that were read.

`npm run probe:kinds -- --read <npub>` also cross-checks a published summary
against the receipts it claims to sum, which is the check worth running after a
real listen. A summary **ahead** of what that read can see is expected and fine
— totals are monotonic and the writer may have seen more receipts than the probe
does. A summary **behind** the receipts means the writer under-derived, and
monotonicity has now pinned it there.

## Volume

One record for each payment, not for each minute. `STREAM_SETTLE_INTERVAL_MS` is ten minutes, so
talk makes about six an hour. A music show pays each song by itself, and a live show pays at each
change of the song, so there it is one for each song. A press on play after a pause pays what
waits, and that is one more.

Read the linked doc, not this stub, for the tag vocabulary and the rules.
