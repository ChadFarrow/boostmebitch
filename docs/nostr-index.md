# The read index (`services/nostr-index`)

Read before touching anything under `services/nostr-index/`, and before changing
`lib/nostr-index-server.ts`, `lib/nostr/index-client.ts` or `app/api/nostr/index/`.

Core rules live in [`../CLAUDE.md`](../CLAUDE.md); this file holds the reasoning.
The read-path rules it accelerates are in [`nostr.md`](nostr.md) (index section)
and [`feeds.md`](feeds.md) (batch section) — including the one that matters most,
that **this cache stores Podcast Index's RAW record and every reader must
normalize it**.

## It is a separate deployable, and merging does not ship it

A Node service on Railway with its own `package.json`, `tsconfig.json` and
dependencies, because it holds relay WebSockets open continuously and a
serverless function cannot. It is excluded from this repo's `tsconfig.json` and
`eslint.config.mjs`, so **`npm run typecheck` and `npm run lint` do not cover
it** — which is the standing reason it accumulates faults the app would not.

It must never import from `lib/`, and `lib/` never from it: the relay lists and
NIP-73 prefixes are deliberately duplicated. The app reaches it only through
`lib/nostr-index-server.ts`, server-side.

**Merging to `main` deploys the Vercel app and leaves the index running whatever
was uploaded last** — invisible from the diff, and it cost a session. Ship it
with `railway up` from `services/nostr-index`, **then read the build log for the
package name**: it must say `boostmebitch-nostr-index`, never `boostmebitch`. A
`BadRecordMac` upload failure still creates a deployment stuck at INITIALIZING
with no build log — retry. `railway up` ships your MAIN CHECKOUT rather than the
current directory, so it cannot be run from a worktree. → [`ops.md`](ops.md)

## Its checks are its own

`cd services/nostr-index && npm run typecheck && DATABASE_URL=... npm run verify`.
`verify/check-ingest.mjs` follows the same total-replay-against-`naive()` shape as
the repo's `check:*` scripts; `check-api.mjs`, `check-live-heads.mjs`,
`check-search.mjs` and `check-indexer.mjs` need a Postgres, and the indexer one
drives a scripted local relay (`verify/mock-relay.mjs`). `verify:ingest`,
`verify:yield`, `verify:rejections` and `verify:ua` (the `User-Agent` this service
sends PI, `src/user-agent.ts`) run with no database. No Postgres on the
machine and no Docker? `embedded-postgres` from npm, installed in a scratch
directory, runs a real one without root — the whole suite ran green that way on
2026-09-19. Homebrew's `postgresql@17` works too; give it `-c
unix_socket_directories=''` and TCP when the data directory's path is long.

**`check-indexer.mjs` prints `ok` and then does not exit** (seen on `main` at
9f9959dd, 2026-11-17), so `npm run verify` never reaches `verify:yield`,
`verify:rejections` and `verify:ua`. Run those three by name until that is fixed.

## A `void` on a background loop ends the process

`start()` launches `backfillLoop` and `piLoop` with a bare `void`, and neither
wrapped all of its `db.query` calls — the pi_queue page read, the attempts bump
and the backfill's `getState`/`setState` all sat outside a try. The pool is
`max: 10` with a ten-second connect timeout, so a Postgres restart or a saturated
pool rejects with **no handler anywhere**: Node's default for an unhandled
rejection is to throw, this service installs no `process.on('unhandledRejection')`,
and `pool.on('error')` covers only IDLE clients, never a rejected query. The
process exits and the relay sockets go with it.

Both loops now back off and continue across a database fault, and both `void`
calls carry a `.catch(logErr(...))` as the backstop. **Any new background loop
here needs both halves** — the local guard so a blip is survivable, and the
`.catch` so an escape is loud rather than fatal.

**There is now exactly one `process.on('unhandledRejection')`, and it is for
rejections nobody in this service can hold** (`src/relay-rejections.ts`).
nostr-tools 2.19.4 makes two inside a relay: `send()` is async and throws
`SendingOnClosedConnection`, which the try/catch in `Subscription.close()` never
sees, and while a connect is pending it hangs `connectionPromise.then(...)` off
it with no catch, so a timeout rejects a promise with no owner. Seven crashes
from 2026-09-03 to 2026-09-18 were all one of those, each a restart that
re-downloaded every subscription and spent one of `restartPolicyMaxRetries`.
The handler survives a bare-string reason (every `connect()` rejection is one)
or that error by name, and **exits 1 on anything else** — it is not a licence
to skip the two halves above, and `check-rejections.mjs` proves a pg timeout
still ends the process.

## An empty page is not evidence

`pool.querySync` **resolves with `[]`** when no relay connects. It does not
throw: a failed connection drives `handleClose` into the EOSE path, so the
`catch` around the page read never sees it. The backfill read that empty page as
"the relays have no more history", wrote `backfill_done = true` and logged
`backfill … complete` — on its first iteration, if it happened to start while the
relays were unreachable. That flag is read at the top of the loop on every later
start, so the 180-day sweep never ran again and only a manual
`delete from indexer_state` recovered it.

An empty page now counts only when a relay that the page ASKED is connected (a
boost-only relay, below, is not asked and does not count). A NON-empty page is its own evidence, which is why only the empty case is gated.
This is the service's copy of the app's oldest rule, in
[`nostr.md`](nostr.md): **never record an absence you did not reliably observe.**

## `/health` is the only unauthenticated route

Which makes it the one that has to be most careful, in two directions that both
shipped wrong.

It **reflected the raw thrown message** — `connect ECONNREFUSED
<private-ip>:5432`, the database role in an auth failure, a relation name — to
any caller who found the hostname. That is the rule `setErrorHandler` states in
the same file, broken on the route with no key. It is logged now, not returned.

It also runs `max(seen_at)` over `events` (`indexedThrough()`), and so does
**every feed answer**. With no index on `seen_at` that was a sequential scan of
the largest table: 10.3 s on production on 2026-11-17, against the app proxy's
6 s timeout (`lib/nostr-index-server.ts`) — so every index read on www answered
503 "index unavailable" and every feed fell back to the relays. There is no
rate limiter in this service at all; only the Vercel proxy has one, and `/health`
does not go through the proxy. The fix is the
index `events_seen_at_idx` (`migrations/006_events_seen_at_index.sql`), not
removing the probe, because a `/health` that never touches the database is what
let this service sit stalled for hours reporting `{ok:true}`.

**On production that index is built BY HAND, never by the migration.**
`migrate.ts` runs each file in a transaction, so the file can only hold a plain
`create index`, which blocks every insert into `events` for the whole build, at
service start. Build it first with `create index concurrently if not exists
events_seen_at_idx on events (seen_at)`; the migration is then a no-op there and
exists for a rebuild. `if not exists` matches the name only, so after a hand
build check `indisvalid` in `pg_index` — a failed concurrent build leaves an
INVALID index that the migration would skip while every query keeps scanning.

Built that way on 2026-11-17: 19.4 s, valid, 19 MB. `max(seen_at)` went from
10.1–12.4 s to 0.2 ms (`Index Scan Backward`), `/health` to 0.1 s, and
`/feed/podcast/<guid>` on www to 200 in 0.6 s. `/feed/global` and `/feed/live`
still passed the proxy timeout on queries of their own; see the next section.

**The database has no public address**: `postgres.railway.internal` only. Reach
it over SSH: the Mac mini key `mac-mini-id_ed25519` is registered on the Railway
account (2026-11-17). `railway ssh` (CLI 4.8.0) fails on every service, and CLI
5.x stops at its host-key prompt without a terminal, so take the host and user
from `railway ssh config --dry-run -s Postgres` and use plain `ssh` with
`StrictHostKeyChecking=accept-new`. Run a long build under `nohup` in the
container, so a dropped session cannot cancel it.

## A query the proxy gave up on still runs, unless the database is told

The app proxy stops waiting after 6 s; Postgres did not know. On 2026-11-17
every `/feed/live` call left a 29.7 s query running after the 503, and every
home page load started another. **The read API has its own pool, and that pool
carries `statement_timeout` = 5 s** (`createApiPool`, `API_STATEMENT_TIMEOUT_MS`
in `src/db.ts`); a cancelled statement (`57014`) answers 503 `index query timed
out`. Two rules ride on it:

- **Never give the indexer's pool the cap.** Migrations, backfill pages and the
  head promotion below may rightly run longer, and the cap would cancel them in a
  loop. `check-live-heads.mjs` asserts the indexer pool reads `0`.
- **Not lower than 5 s.** `zapsReceived` for a much-zapped artist measured
  2.2 s on production; a 3 s cap would fail a page that works.

Still open, and not fixed by the cap — only stopped sooner: for the one host
pubkey that 91,777 `p` tags name (most of them its own kind:30311 versions),
`notesMentioning` measured 8.1 s and `zapsReceived` 8.9 s. Both start from the
`p` tags, as `globalNotes` used to start from the `k` tags.

## The two feed queries, and why each has the shape it has

**`globalNotes` tests the `k` tag with a per-row scalar subquery, never
`exists`.** Postgres turns `exists` into a semi-join and planned it from the tag
side — every podcast `k` tag, ~11,800 events fetched one by one, then a sort:
5.9 s on production. A scalar subquery cannot become a join, so the plan walks
`events_kind_created_idx` newest-first and stops at `limit`: 92 ms cold on
production, and on a synthetic copy at production's row counts 696 pages read
against 39,403. Same rows, same order — compared for limits 1–200 and five
`until` pages.

**`liveStreams` reads `live_heads` (`migrations/007_live_heads.sql`), one row
per broadcast, instead of deduping versions at read time.** A streaming client
republishes kind:30311 every few seconds: 58,612 versions in the 7-day window
for 262 broadcasts, and the read-time dedupe cost 29.7 s. Ingest keeps the
table: `liveHeadAddress` (`src/ingest.ts`) is the old query's per-version rules
(status `live`/`planned`, the FIRST indexable `d`, the event id without one);
`offerLiveHead` replaces a head only with a newer `created_at`, and runs also for
a version already stored, so the hourly live re-subscribe repairs a head missed
while an old process ingested during a deploy; a kind:5 that removes a head
promotes the next-newest servable version (`retireLiveHeads`). The oracle in
`check-live-heads.mjs` is the old query verbatim, against every case and a
random replay with deletions.

The promotion walks the HOST's versions newest-first and looks back only
`LIVE_WINDOW_SECS` (`src/ingest.ts`, one constant for the route, the indexer and
the promotion — `live_heads` is exact only while the promotion looks back at
least as far as the route serves). **Never start it from every version that
carries the `d` value**: one production broadcast has ~91,000 versions, and that
form passed 20 s. Its `@>` pre-filter cut the worst case for the busiest host
(19,914 versions in the window) from 16.6 s to 1.6 s.

**Migration 007 backfills with the old query itself, about 30 s on
production**, inside the migration transaction and before the API listens, so
the index answers nothing for that long on the first deploy. It reads `events`
and writes only the new table, so ingest by the previous process is not blocked.
Its indexes are on a table the file creates, so nothing has to be built by hand.

## Old kind:30311 versions are deleted, by a loop and never by a migration

**Every kind:30311 version older than `LIVE_RETENTION_SECS` (the live window plus
one day) is deleted once an hour, except a `live_heads` row's version, a version
another event names in an `e` or `q` tag, and a tombstoned one**
(`src/retention.ts`). Nothing else in this service deletes rows. On 2026-11-26
the 5 GB volume was 80% full and growing 41-59 MB a day, about 85% of it from
this kind: 624,102 versions, 514,281 of them older than eight days and read by
nothing (`liveStreams` reads `live_heads` inside the window, the promotion looks
back the window, the live subscription asks for nothing older). A note that
quotes a pruned version later gets no copy from here; the client reads it from
the relays. `INDEX_LIVE_PRUNE=off` stops it.

- **Not a migration.** `migrate.ts` runs a file in one transaction before the
  API listens: half a million deletes there is one giant write on a nearly full
  disk, with the service down for all of it.
- **`deleted_at is null` is in the batch query for the plan, not only for the
  rule.** `events_kind_created_idx` is partial; without the predicate the batch
  read the whole heap and sorted on disk (18.4 s, 45 MB of temp files, on
  production), with it 0.38 s cold. So the 166 tombstoned old versions stay.
- **WAL, not rows, is what fills a nearly full disk first.** `data_checksums`
  and `full_page_writes` are on and `wal_compression` is off, so the first
  change to a page after a checkpoint writes the whole page. Measured on a
  quarter-scale copy (production widths, checksums on): the delete writes
  5.1-5.6 kB of WAL per version, up to 4 MB per 500-row batch, so each batch
  first reads `pg_control_checkpoint()` and waits while more than 64 MB was
  written since the last checkpoint. That bounds the loop. It does not bound the
  **autovacuum that follows**, which the guard cannot pause. Measured on
  production on 2026-11-26, in the first pass of the backlog: `event_tags` was
  vacuumed at about 700,000 dead rows and wrote 0.71 GB of WAL, and `events` at
  about 180,000 dead rows and wrote 0.70-0.77 GB. That is about 4.3 kB and
  3.7-4.1 kB per deleted version (the quarter-scale copy predicted 3.8 and 2.6).
  **Each pass took one to two minutes and forced a WAL checkpoint**
  (`max_wal_size` is 1 GB). `pg_wal` grew from 128 MB to 752 MB, and Postgres
  kept those segments for reuse. It repeats each time 20% of a table is dead:
  during the backlog, and after it about every two weeks. The volume was grown
  from 5 GB to 10 GB for this. Keep well over 1.5 GB free on it, or that vacuum
  can fill it, and a Postgres that cannot write WAL stops.
- **Deleting does not lower the volume meter.** The space goes back to Postgres
  for new rows and the files keep their size, so Railway's usage stays where it
  was and stops growing. `VACUUM FULL` would shrink the files, but it locks the
  tables and needs room for a full copy; do not run it here.
- **A batch takes `pg_try_advisory_xact_lock`** (two processes overlap during a
  deploy) and `skip locked` on its rows, so a kind:5 and the prune never wait on
  each other. `check-retention.mjs` pins all of it against the old live query.

## Everything a caller can name has to be bounded

- **`until` is CLAMPED, never refused.** node-postgres serializes a parameter
  with `toString()`, and JavaScript switches to exponential notation at 1e21, so
  `?until=1e21` reached the driver as `"1e+21"` and `$2::bigint` rejected it. The
  route answered 500, `askIndex` turned that into `null`, the proxy into 503, and
  `index-client.ts` set `indexOffUntil` — **one crafted URL switched the read
  index off for that visitor's whole tab.** Clamping rather than refusing is
  deliberate: every route taking `until` is one whose 4xx the client reads as
  "the index is unavailable".
- **A repeated query parameter arrives as an ARRAY.** Fastify's default parser is
  Node's `querystring.parse`, so `?ids=aa&ids=bb` gave the handlers an array where
  `as Record<string, string>` promised a string, and `.split` threw a TypeError
  into a 500. The cast is what hid it from the typechecker. `firstParam` narrows
  it. Not reachable through the app's proxy, which collapses duplicates with
  `forwarded.set` — but every holder of `INDEX_API_KEY` can reach it directly.
- **`/pi/*` is a bounded fan-out that never abandons its batch.** Both routes ran
  `Promise.all` over up to `MAX_BATCH` (100) Podcast Index calls: no concurrency
  cap, and a single rejection discarded every answer already collected in `out`
  after the quota had been spent fetching them. `eachLimit` bounds the width at
  `PI_FANOUT` and isolates a per-item failure, leaving that key **absent** — this
  service's established way of saying "could not ask".
- **`INDEX_ROLE` is validated, not cast.** `as 'all' | 'api' | 'indexer'` makes
  any string type-check, and `index.ts` tests the three literals exactly — so
  `API`, or a value pasted with a trailing character, started NEITHER half and the
  process exited 0 once the pool went idle. A deploy that looks clean, serves
  nothing, and reports nothing. Same class as `brandIdFrom`, and the same answer.
- **Podcast Index answers `{}` for a guid it does not hold**, which is truthy and
  not an array, so both clauses of the miss test passed it through and it was
  cached as a resolved feed for `piTtlHours` (default a week). The app's own
  reader guards this with `feed.id == null`, which is why it never surfaced there.

## A cached "not found" expires before a cached answer

Both `/pi/*` routes held PI's "not found" as long as a resolved record: a week
(`piTtlHours`). The two go stale in opposite directions. A feed rarely loses an
episode, while an episode PI has not crawled yet is the ordinary state of a new
one — so the newest entry of a playlist that lists each show's latest episodes
read "not in Podcast Index" for seven days after PI had it. Measured on the
Small Group Shows `podcastL`, 2026-10-23: `/api/episode-by-guid` found the
Podhome episode and `/api/playlist`, which asks this service first, did not. A
feed added to PI today has the same problem through `pi_podcasts`.

A miss now expires on `piMissTtlHours` (`INDEX_PI_MISS_TTL_HOURS`, default an
hour). Past it the row is ABSENT, never null, so the route asks PI again. The
cost is one PI call per miss per hour, which is small: a miss is the rare
answer, and the app's client caches its own per tab.

## The tracked set grows from the corpus, never from itself

`tracked_pubkeys` scopes the kind:0 / 6 / 5 / 9735 subscriptions, and its
window is the 5,000 rows with the newest `seen_at`. `trackedFrom` used to add
the author and every `p` tag of ANY stored event — including the reposts and zap
receipts the tracked subscription itself delivers. A repost p-tags whoever wrote
the reposted note, so the subscription widened its own scope: a stranger in,
someone out, a new fingerprint, all 30 tracked subscriptions rebuilt on every
relay with no `since`, and the re-downloaded history p-tagging more strangers.
Production rebuilt the tracked group 74 to 405 times a day from its deploy on
2026-09-03; from 2026-09-18 19:00 UTC it was about 35 times an hour (666 in 19
hours), index CPU went 0.08 → 0.38 vCPU and egress 0.06 → 0.29 GB/h, and it
did not settle on its own.

`TRACKED_SOURCE_KINDS` (kind:1 and kind:30311) is the rule now, pinned by
`check-ingest.mjs`, and `check-indexer.mjs` drives a repost through the real
subscription. `004_tracked_from_corpus.sql` rebuilt the table to match, because
the loop's rows would otherwise have held the window for months. This is the
SECOND road to the #301 rebuild storm — the first was an order-sensitive
fingerprint (`fingerprintOf`) — so **anything that changes what enters
`tracked_pubkeys` is a relay-load decision**: after it ships, count the
`tracked subscriptions rebuilt` lines in the log.

**One note may add at most `MAX_TRACKED_P_TAGS` (16) p-tags; a note with more
adds its author only** (full-code review 2026-11-19, finding 16). Every p-tag of
a corpus note is stamped `seen_at = now()`, so one signed note with 5,000 p-tags
and a podcast `i` tag — anybody can publish one — took the whole window and
pushed every real author's profile, zap and deletion subscriptions out. None
rather than "the first sixteen": the order of the list is the sender's choice.
Sixteen is twice the eight the site-sign route allows on a note of ours. The
cap shrinks what enters the table, so it can only make the rebuild rate fall.

## A failed write is retried, never marked seen

`Indexer.take` adds an id to `seen` BEFORE the write, so a duplicate from the
next relay skips the round trip. Before finding 16 a write that FAILED (a
Postgres restart, a dropped connection) left the id there: every later copy,
live or from backfill, was a "duplicate", and the event was lost for the life of
the process — for good, once backfill had walked past it. Now a failure forgets
the id and schedules one retry of the event itself (`ingestRetryDelay`: 30 s,
2 min, 10 min, then it gives up; `INDEX_INGEST_RETRY_MS` sets the base), because
the other copies usually arrived in the same second and are already gone. At
most 2,000 events wait at once, so an outage that fails every write cannot hold
the stream in memory. The write is idempotent, so a copy and a retry that both
land cost one no-op insert. `check-indexer.mjs` fails the first two connections
of a write and needs the note to land; against the code before the fix it never
does.

## A relay keeps 20 subscriptions live, and a refused one still answers

nos.lol and relay.primal.net keep **20** subscriptions live per connection
(measured 2026-09-19, 60 REQs on one socket: 40 NOTICEs). A REQ past that gets
`NOTICE: ERROR: too many concurrent REQs` **and** its stored matches **and** an
EOSE, then never a live event. nostr-tools only sees the EOSE, so it holds the
refused REQ as open, `/health` counts it, and nothing reports it. The indexer
held 37 per relay, one per filter, and a rebuild opened the new set BESIDE the
old one — so on those two relays the whole tracked set was dead from its first
rebuild, behind 943 to over 1,000 refusals in each of five three-hour windows
sampled from the log between 2026-09-05 and 2026-09-18.

Two rules now, both in `src/indexer.ts`:

- **Every filter of a group rides ONE REQ** (`subscribeFilters`, one
  `relaySubscription` per relay): 14 per relay, `PLANNED_SUBS_PER_RELAY`, which
  `check-indexer.mjs` holds at least two under `RELAY_SUB_CAP` for the ping
  and a backfill page. Each relay gets its own copy of each filter, because
  nostr-tools writes a reconnect's `since` INTO the filter object.
- **A group closes before it reopens** (`replaceSubs`), waiting for the CLOSEs
  to be sent. None of these filters carries a `since` the gap could fall
  behind.

**A REQ also has a size ceiling, and missing it costs the socket**: nos.lol drops
the connection on 134,064 bytes, taking every other subscription with it. A
tracked REQ is 100,590 bytes, under `MAX_REQ_BYTES`. So raising `PUBKEY_CHUNK`,
`MAX_TRACKED_IN_FILTERS` or the filters per REQ is a budget change on BOTH
axes. `check-indexer.mjs` drives a full-size index against a mock relay that
enforces both limits (`startMockRelay(…, { maxSubsPerConnection,
maxMessageBytes })`); the previous code fails it with 35 refusals.

## One relay is asked for boost notes only

`wss://relay.onlyboosts.social` (`BOOST_RELAYS`, `INDEX_BOOST_RELAYS`) gets the core
group and nothing else (Chad, 2026-12-22; the app's half is in [`nostr.md`](nostr.md)).
It refuses every other kind, so a tracked, reply or live REQ there could only be empty,
and each would cost one of its subscription slots. It is one REQ on one more socket. Nearly
all of its notes are on another relay too, so it adds next to nobody to `tracked_pubkeys`.

**No backfill page goes there, on purpose.** The core REQ has no `since`, so every start
replays its newest notes: 639 on 2026-12-22, about ten days. Of 948 of its notes sampled
over 180 days, 4 were on no other relay. `relays` is therefore the list for every group
and for backfill, and `allRelays` the list of sockets (`/health`, the watchdog, the core
group). Pinned by `check-indexer.mjs`.

**Its core REQ is a call of its own.** The relays of one `subscribeFilters` call share the
ids they have seen, and nostr-tools notes an id before it checks the signature. So a broken
copy that comes first hides every good one, and this app's boosts reach that relay first.
`/health`'s `ok` does not count it either: with it alone the index gets no reply, profile,
deletion or live event.

## A relay can CLOSE what it cannot afford, and it closes the same REQ again

relay.damus.io meters the bytes it DELIVERS per client IP (damus-io/noteguard
`read_bandwidth`, 1,048,570 bytes a minute, one bucket across reconnects). Its
source answers a REQ opened while the bucket holds under 512 bytes with
`CLOSED "ERROR: rate-limited: ..."`, and stops a replay it cannot afford; one
probe on 2026-12-01 also got a CLOSED, with a retry hint, 1.3 s into a large
replay. One core REQ with no `since` replays 1.42 MB of stored notes and one
tracked REQ 1.88 MB (measured on relay.primal.net, 2026-12-01), so the first REQ
empties the bucket and the REQs after it are closed as they open. A damus that
answers new connections 503 (seen the same day) loses the REQ at `ensureRelay`
instead, with the same result. nostr-tools deletes a CLOSED subscription, and
`subscribeMap` reported a close only when EVERY relay of a group had closed, so
nothing logged one relay's close: `/health` named damus in
`relaysWithoutSubscriptions` from the 2026-12-01 deploy on, and the watchdog
re-sent the same REQs, with no `since`, every two minutes. The live indexer's
closes were never logged, so the deploy log of the fix is their first record.
A zero-delivery REQ (`{ids:[…], limit:0}`) costs no budget, so it is how to
probe damus's admission without spending the bucket.

Three rules now, in `relaySubscription` (`src/indexer.ts`):

- **Each relay's subscription is its own**, so one relay's close is seen. The
  relays of a group share one `alreadyHaveEvent`, so an event is still parsed
  and verified once.
- **A close this process did not make is logged and asked again** after
  `INDEX_RELAY_RETRY_MS` (30 s, then 1 and 2 min). After a relay's CLOSED the
  re-ask carries a `since` ten minutes before the closed REQ was sent: history
  that relay did not deliver comes from the others and from backfill. A REQ
  that never reached the relay (no connection) is asked again unchanged, so a
  relay down at boot still replays its history when it comes back.
- **The watchdog leaves a relay with a re-ask waiting alone**: its rebuild from
  scratch would send that relay, at once, the replay it just closed.

The whole subscription set, asked with the re-ask's `since` (now − 630 s),
replayed 13,569 bytes on relay.primal.net (2026-12-01). A tracked or reply
rebuild still sends every relay its REQs with no `since`, so a short drop in
damus's count after a `tracked subscriptions rebuilt` line is expected; a
`closed it` line for the same group at every backoff step is not, and means the
window is too wide.

`relaysWithoutSubscriptions` names only a relay holding NONE; a partial loss
shows as a lower count in `subscriptionsByRelay`. That count includes what a
DOWN relay holds for its reconnect, so read it with `relaysDown`. `check-indexer.mjs` drives a
budgeted mock relay (`readBudget`) beside a healthy one and one that refuses
every connection at start (`refuse(true)`), then drops the budgeted relay's
sockets and refuses its reconnect, and a second index beside a relay that closes
every REQ (`readBudget: { bytes: 0 }`) checks the watchdog leaves it to its
re-ask. The previous code never holds the core group on the budgeted relay
again (13 failures); without the watchdog's exclusion, 3.

## A deletion can arrive before its note

A kind:5 is not stored as an event, but its targets are, in `deletion_requests`
keyed `(event_id, pubkey)`, and the kind:1 insert sets `deleted_at` when a
matching row exists. Before this a kind:5 updated only the rows already present
and was forgotten — and a deletion arriving first is ordinary here, because it
comes through the authors-scoped tracked group while its note may still be a
backfill page away. Both statements match on the pubkey: a deletion only ever
applies to its own author's events.

**The advisory lock in `store.ts` is not decoration.** `take` ingests
fire-and-forget, so a note and its deletion commit concurrently; without the
lock the deletion's UPDATE cannot see the uncommitted note and the insert has
already read no request. `check-indexer.mjs` races 40 pairs: with the lock
removed, 1 to 3 of 40 ended tombstoned. → [`nostr.md`](nostr.md) for the
browser half.

## The forbidden kinds are enforced in code, not in a filter

`ingest.ts` rejects on `FORBIDDEN_KINDS` before any store decision, and
`STORABLE_KINDS` is an allowlist — because **a subscription filter is a request
and a relay may send anything**. It must never hold kind 10333, 10000, 3, 30078,
4 or 1059: those drive destructive writes, and an accelerator is never an
authority. See [`nostr.md`](nostr.md).
