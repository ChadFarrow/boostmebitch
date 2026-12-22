# nostr-index

A read cache for the Nostr and Podcast Index data `boostmebitch` renders. Runs
on Railway; the web app stays on Vercel.

**Everything in here is rebuildable. Relays remain the source of truth.** Drop
the database and nothing is lost but speed. No code anywhere may publish,
delete, or decide anything on the strength of a row in this service.

## Why it exists

The app reads every Nostr surface in the browser, against relays, on every page
load. One feed load is four serial relay stages — notes, then the reply tree one
query per depth, then profiles in three passes — and nothing paints until all of
it resolves. Favorites hydration is a separate problem: ~445 Podcast Index calls
per device, drained six at a time because that is what a browser's connection
pool allows.

This service holds relay subscriptions open continuously, stores what it sees,
and answers a feed in **one** request with the notes, their whole reply forest,
quoted events and author profiles together.

It cannot run on Vercel. A serverless function has no persistent process to hold
WebSockets open in, and a cron poller would be staler and noisier than what it
replaced.

## What it will not index

Enforced in `src/ingest.ts` (`FORBIDDEN_KINDS`), not only in the subscription
filters — a filter is a request, and a relay may send whatever it likes.

| Kind | Why never |
|---|---|
| 10333 favorites | Read-merge-republish with no partial update. A stale read satisfies the removal test in `mergeFavoritesList` and deletes entries another app wrote, with no undo. |
| 10000 mutes | The private half is NIP-04 ciphertext. |
| 3 follows | A blind republish wipes a follow list. |
| 30078 | Encrypted wallet and settings backups. |
| 4 / 1059 | Direct messages. |
| 10002 | Relay lists belong to the outbox model, not to a cache. |

The favorites speed-up comes entirely from the Podcast Index tables. The
kind:10333 read itself keeps coming from relays, always.

## Running it

```bash
npm install
DATABASE_URL=postgres://... INDEX_API_KEY=... npm start
```

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres. Use Railway's private network URL. |
| `INDEX_API_KEY` | yes | Shared secret every read request must carry. |
| `PORT` | no | Default 8080. |
| `INDEX_ROLE` | no | `all` (default), `api`, or `indexer` — split into two services later without a code change. |
| `INDEX_RELAYS` | no | Comma-separated. Defaults to the app's five. |
| `INDEX_PROFILE_RELAYS` | no | Defaults to the app's three profile outboxes. |
| `INDEX_BOOST_RELAYS` | no | Relays asked for boost notes only (the two core filters). Defaults to `wss://relay.onlyboosts.social`. |
| `INDEX_BACKFILL_DAYS` | no | How far the first history sweep walks. Default 180. |
| `INDEX_RESUBSCRIBE_MS` | no | How often tracked subscriptions are reconsidered. Default 60000. |
| `INDEX_CONNECTIVITY_MS` | no | How often relay health is checked. Default 60000. |
| `INDEX_RELAY_RETRY_MS` | no | First wait before a subscription one relay closed is asked of it again (then 2x, 4x). Default 30000. |
| `PODCAST_INDEX_KEY` / `_SECRET` | no | Absent means the `pi_*` tables are only filled on demand, never warmed ahead. |
| `INDEX_PI_TTL_HOURS` | no | How stale a `pi_*` row may be. Default 168. |
| `INDEX_PI_MISS_TTL_HOURS` | no | How stale a `pi_*` row recording PI's "not found" may be. Default 1. |
| `INDEX_LIVE_PRUNE` | no | `on` (default) or `off`. On deletes kind:30311 versions older than the live window plus a day, once an hour (`src/retention.ts`). Any other value refuses to start. |
| `INDEX_LIVE_PRUNE_MS` | no | How often that runs. Default 3600000; the first run is 5 minutes after start. |

Migrations run automatically on boot; `npm run migrate` runs them alone.

## Staying alive

The one job of this process is to hold relay sockets open, so the two ways it
can stop doing that are the two things worth knowing about it.

`SimplePool` is constructed with `enableReconnect` and `enablePing`, both of
which nostr-tools 2.19.4 leaves **off** by default. Off, a dropped socket closed
every subscription on that relay and deleted the relay from the pool, and
nothing in the process could recover: the core subscriptions are created once at
boot, and `subscribeTracked` returns early unless the tracked-pubkey set changed
— which needs new events, which needs the sockets. That deadlock ran on the
deployed service for hours in August 2026 with no error anywhere.

Each relay holds its own subscriptions. When a relay ends one — its `CLOSED`,
or a connection that gave up on it — the indexer logs the relay, the group and
the reason, and asks that relay again after `INDEX_RELAY_RETRY_MS` (doubling to
4x). After a `CLOSED` the re-ask carries a `since` ten minutes before the closed
REQ was sent, because the same REQ would be closed again: relay.damus.io meters
the bytes it delivers per client IP (1,048,570 a minute) and closes a REQ it
cannot afford, and one core REQ with no `since` replays 1.42 MB, while the whole
set with that `since` replayed 13.6 KB (relay.primal.net, 2026-12-01). History
that relay did not deliver still comes from the others and from backfill. A REQ
that never reached the relay (no connection) is asked again unchanged.

Behind that sits a watchdog, on `INDEX_CONNECTIVITY_MS`. It re-dials relays that
are down, and rebuilds every subscription when a relay is **connected and
carrying none** with no re-ask waiting — which is the failure itself rather than
a proxy for it. It leaves a relay with a re-ask waiting alone: a rebuild from
scratch would send it, at once, the full replay it just closed. It
deliberately does not trigger on event freshness: this corpus is quiet enough
that hours can pass between notes.

`GET /health` needs no key and reports what it can actually see:

```json
{ "ok": true, "indexedThrough": 1787700777, "secondsBehind": 42,
  "relaysConnected": 6, "relaysConfigured": 6, "boostOnlyConnected": 1,
  "relaysDown": [], "relaysWithoutSubscriptions": [], "subscriptions": 14,
  "subscriptionsByRelay": { "wss://relay.damus.io": 14, "wss://relay.primal.net": 14, "...": 14 } }
```

`relaysWithoutSubscriptions` names only a relay that holds NONE. A relay that
closed some of its subscriptions shows a lower count in `subscriptionsByRelay`
(nostr-tools' own ping REQ is not counted). A down relay keeps its count, the
subscriptions nostr-tools holds for its reconnect, so read it with `relaysDown`.

`ok` is relay connectivity (`INDEX_BOOST_RELAYS` do not count: `boostOnlyConnected`)
AND no unsubscribed relay — never freshness, for the
reason above. It answers **HTTP 200 in every case on purpose**: Railway reads
this route, and a 503 during a relay-side outage would restart-loop the
container while the in-process watchdog was already recovering, throwing away
the backfill cursor and the seen-set to no benefit. Read `ok`; do not wire it to
a restart.

## Verifying

```bash
npm run typecheck
npm run verify:ingest                       # no database needed
DATABASE_URL=postgres://... npm run verify   # all three
```

- **`verify/check-ingest.mjs`** pins `src/ingest.ts`. Every vector is a recorded
  call, and the replay runs the whole list against a `naive()` control as well as
  against the shipping module — a vector that does not discriminate fails the
  run rather than sitting green. Exemptions are per-vector (`alsoNaive: true`)
  and carry a reason.
- **`verify/check-api.mjs`** seeds signed events through the real ingest path and
  asks the real API for them: bundle shapes, tombstone exclusion on *every*
  endpoint, and the three-state Podcast Index answer.
- **`verify/check-indexer.mjs`** runs the indexer against a scripted local relay
  (`verify/mock-relay.mjs`) — backfill paging and resume, live delivery, a
  deletion arriving after its note, one arriving BEFORE it (and racing it),
  a deletion from the wrong author, a
  relay pushing kinds nobody subscribed to, and a relay that CLOSES a replay it
  cannot afford (relay.damus.io's per-IP byte budget) beside one that refused
  every connection at start, that relay's reconnect, and a relay that closes
  every REQ, which the watchdog must leave to its re-ask. It prints `ok` and then does not exit (nostr-tools
  reconnect timers from closed mock relays), so run it with a timeout.

## The three-state Podcast Index answer

`/pi/podcasts` and `/pi/episodes` return a map, and the difference between two
of its shapes is load-bearing:

| Response | Meaning | Cacheable |
|---|---|---|
| key present, object | PI resolved it | yes |
| key present, `null` | PI answered "not found" | yes — a 404 IS an answer |
| **key absent** | we could not ask | **never** |

Filling an absent key with `null` is the negative-cache poisoning bug the app's
`COULD_NOT_ASK` set exists to prevent, arriving from the server side. It is
pinned by `check-api.mjs`.

## How big does this get

Measured, not estimated. `verify/measure-size.mjs` loads a corpus through the
real ingest path and asks Postgres what it holds:

```bash
DATABASE_URL=postgres://... npm run measure:size
```

At today's corpus — roughly 22,400 boost notes, from `ReedBTC/onlyboosts`'
published measurement of the same network-wide stream:

| Table | Rows | Total |
|---|---|---|
| `event_tags` | 240,600 | 107 MB |
| `events` | 34,100 | 59 MB |
| `pi_episodes` | 6,700 | 6 MB |
| `pi_podcasts` | 1,300 | 3 MB |
| `pi_queue` | transient | 3 MB |
| `profiles` | 2,000 | 2 MB |
| **Database** | | **~188 MB** |

Per event, all-in: a boost note costs about **5.6 KB** (9 indexable tags at
~445 bytes per `event_tags` row, plus ~1.6 KB of event), a zap receipt about
2.3 KB, a repost about 1.4 KB.

**`event_tags` is 57% of the total and most of that is its index**, because an
event id is a 64-character `TEXT` that appears in the events primary key, the
`event_tags` primary key and the lookup index. Storing ids as `bytea` would
roughly halve it. Not worth doing at this size; it is the lever if it ever is.

Growth is about **1,000 boost notes a month** (21,956 over ~21.5 months in the
measurement above), so with replies and zaps in proportion, **under 10 MB a
month**. Ten times today's corpus is under 2 GB — everything here is
row-proportional, so it scales linearly.

`pi_queue` drains once `PODCAST_INDEX_KEY` is set; it only accumulates while
the warm-fill is disabled.

