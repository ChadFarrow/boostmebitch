// The indexer worker: holds relay subscriptions open, backfills history, and
// keeps the Podcast Index cache warm.
//
// This is the half that cannot run on Vercel. Its whole job is to keep
// WebSockets to several relays open continuously, and a serverless function has
// no persistent process to do that in.

import { SimplePool, type Event, type Filter } from 'nostr-tools';
import { normalizeURL } from 'nostr-tools/utils';
import type { AbstractRelay, Subscription } from 'nostr-tools/abstract-relay';
import type { SubCloser } from 'nostr-tools/abstract-pool';
import type { Db } from './db.ts';
import type { Config } from './config.ts';
import { emptyStats, indexedThrough, ingestEvent, recentNoteIds, setState, getState, trackedPubkeys, type IngestStats } from './store.ts';
import { fetchEpisodeByGuid, fetchPodcastByGuid, piConfigured } from './pi.ts';
import { ingestRetryDelay, LIVE_STREAM_KIND, LIVE_WINDOW_SECS } from './ingest.ts';
import { pruneLiveVersions } from './retention.ts';

/** The two filters that define this index's universe. Both mirror queries the
 *  app already makes of relays — `fetchAllPodcastNotes` and the tag half of
 *  `fetchBoostsReceivedBy` — so nothing is indexed that a client would not
 *  otherwise have asked for itself. */
export const CORE_FILTERS: { name: string; filter: Filter }[] = [
  { name: 'podcast-notes', filter: { kinds: [1], '#k': ['podcast:guid', 'podcast:item:guid'] } },
  { name: 'boostagrams', filter: { kinds: [1], '#t': ['boostagram', 'value4value'] } },
];

// Relay filters have a practical size limit, and a very long `authors` list is
// expensive for the relay to serve. Chunk, and cap how many tracked pubkeys
// take part at all.
const PUBKEY_CHUNK = 500;
const MAX_TRACKED_IN_FILTERS = 5_000;

// How many recently-stored notes are watched for REPLIES, and the per-filter
// chunk. A reply carries no `k`/`t` tag of its own, so it matches neither core
// filter and the only way to see one is to ask for it by its parent's id.
// Without this the index served bundles with `replies: []` forever — measured
// on production 2026-08-25, 50 notes and zero replies — and `replyForest`'s
// recursive CTE was correct all along, joining against rows nothing ingested.
//
// The window is generous against a corpus of roughly 26 notes a day, so it
// covers far more history than any feed page shows.
const REPLY_WATCH_IDS = 2_000;
const ID_CHUNK = 500;
// Reply filters carried by one REQ: 2 x 500 ids is about 67 KB.
const ID_FILTERS_PER_REQ = 2;

/**
 * How many subscriptions a relay keeps LIVE on one connection. nos.lol and
 * relay.primal.net stop at 20 — measured 2026-09-19 with 60 REQs on one
 * socket: 40 NOTICEs "ERROR: too many concurrent REQs". The dangerous part is
 * what a refused REQ still gets: its stored matches and an EOSE, then never a
 * live event (25 REQs for kind:1: numbers 1–20 got 31–34 events in 40 s, 21–25
 * got none). nostr-tools only sees the EOSE, so it holds the refused REQ as
 * open and nothing anywhere reports it.
 *
 * The indexer used to hold 37 per relay — one per filter — and a rebuild opened
 * the new set BEFORE closing the old one, so on those two relays the whole
 * tracked set went dead at its first rebuild and stayed dead: 943 to over 1,000
 * refusals in each of five three-hour windows sampled from the production log
 * between 2026-09-05 and 2026-09-18. Now every filter of a
 * group rides one REQ (`subscribeFilters`), and a group closes before it
 * reopens (`replaceSubs`).
 */
export const RELAY_SUB_CAP = 20;

/**
 * The largest REQ a relay has to accept. nos.lol CLOSES THE SOCKET on a REQ of
 * 134,064 bytes, taking every other subscription on it down with it; 100,590
 * bytes passed on all five configured relays (2026-09-19). A tracked REQ — three
 * filters over 500 pubkeys — is that 100,590.
 */
export const MAX_REQ_BYTES = 110_000;

/** Core, live, tracked and replies, one REQ per group per chunk. The ping takes
 *  one more while it runs and a backfill page one more, so this has to stay at
 *  least two under RELAY_SUB_CAP — which verify/check-indexer.mjs asserts. */
export const PLANNED_SUBS_PER_RELAY =
  1 + 1 + Math.ceil(MAX_TRACKED_IN_FILTERS / PUBKEY_CHUNK) +
  Math.ceil(REPLY_WATCH_IDS / (ID_CHUNK * ID_FILTERS_PER_REQ));

/** `items` in runs of `size`. */
export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The REQs the tracked set is asked for: one per PUBKEY_CHUNK authors, each
 * carrying three filters.
 *
 * kind:0 is its OWN filter, not folded in beside 6 and 5. A relay caps a
 * filter's result at its own default (strfry's is 500) and serves the NEWEST
 * matches first; a profile is written once and rarely touched, so kind:0 sorts
 * behind every recent repost and deletion from the same 500 authors and gets
 * truncated away. Measured on production 2026-08-25, the live bundle carried 6
 * profiles for 24 distinct note authors while relays held 20 of the 24. The cap
 * is per FILTER, so three filters in one REQ keep that separation.
 */
export function trackedReqs(pubkeys: string[]): Filter[][] {
  return chunks(pubkeys, PUBKEY_CHUNK).map((chunk) => [
    { kinds: [0], authors: chunk },
    { kinds: [6, 5], authors: chunk },
    { kinds: [9735], '#p': chunk },
  ]);
}

/** The REQs the reply watcher sends: `#e` filters of ID_CHUNK ids, ID_FILTERS_PER_REQ to a REQ. */
export function replyReqs(ids: string[]): Filter[][] {
  const filters: Filter[] = chunks(ids, ID_CHUNK).map((c) => ({ kinds: [1], '#e': c }));
  return chunks(filters, ID_FILTERS_PER_REQ);
}

// The live-activity window (`LIVE_WINDOW_SECS`, ingest.ts): wide enough to
// carry a stream scheduled ahead of time, narrow enough not to drag in
// broadcasts that ended months ago. Re-subscribed hourly so the `since` does
// not go stale on a long-lived process — a subscription filter is evaluated
// once, at REQ time.
const LIVE_RESUBSCRIBE_MS = 3_600_000;
const LIVE_SEED_LIMIT = 500;

// How often old kind:30311 versions are deleted (src/retention.ts), and how
// long after start the first run waits.
const LIVE_PRUNE_MS = 3_600_000;
const LIVE_PRUNE_FIRST_MS = 300_000;

// How often the tracked-pubkey subscriptions are RECONSIDERED. Resubscribing
// per new pubkey would thrash every relay, and the set grows constantly — but
// the rebuild only actually happens when the set changed, so checking often is
// cheap. On a cold index this is also the delay before the first author's
// profile, reposts, zaps and deletions are subscribed at all.
const RESUBSCRIBE_INTERVAL_MS = 60_000;

const BACKFILL_PAGE = 200;
const BACKFILL_PAUSE_MS = 750;

// Skip the database round trip for an id already ingested this run. Bounded so
// a long-lived process cannot grow it without limit.
const SEEN_CAP = 100_000;

// A failed first write is tried again (`ingestRetryDelay`): 30 s, 2 min, 10 min.
// At most this many events wait for a retry at once, so an outage that fails
// every write cannot hold the whole stream in memory.
const INGEST_RETRY_MS = 30_000;
const MAX_PENDING_RETRIES = 2_000;

// How often relay connectivity is checked, and how many consecutive all-dead
// checks are tolerated before the subscriptions are rebuilt from scratch.
// Two, not one, because a single check can land inside nostr-tools' own
// reconnect backoff (10s rising to 60s) and see zero connections while a
// perfectly good recovery is already in flight.
const CONNECTIVITY_CHECK_MS = 60_000;
const DEAD_CHECKS_BEFORE_REBUILD = 2;

/**
 * A subscription that ONE relay closed — its CLOSED, or a connection that gave
 * up on it — is asked of that relay again after this, doubling up to
 * 2^RELAY_RETRY_MAX_STEPS times it (30 s, 1 min, 2 min, 2 min, ...). The wait
 * starts again from the first step once an answered REQ has stayed open for
 * RELAY_RETRY_STABLE_STEPS waits.
 *
 * relay.damus.io meters the bytes it DELIVERS per client IP (damus-io/noteguard
 * `read_bandwidth`: 1,048,570 bytes a minute). Its source answers a REQ opened
 * while the bucket holds under 512 bytes with CLOSED "rate-limited", and stops
 * a replay it cannot afford; one probe on 2026-12-01 also got a CLOSED 1.3 s
 * into a large replay. One core REQ with no `since` replays 1.42 MB of stored
 * notes and one tracked REQ 1.88 MB (measured on relay.primal.net, 2026-12-01):
 * the first one empties the bucket, so the REQs after it are CLOSED as they
 * open. nostr-tools drops a CLOSED subscription, and the pool reported a close
 * only when EVERY relay of a group had closed, so nothing here logged one relay's
 * close — the log line below is the first record of them. `/health` named damus
 * in `relaysWithoutSubscriptions` from the deploy on, and the watchdog's
 * rebuild re-sent the same REQs, with no `since`, every two minutes.
 */
const RELAY_RETRY_MS = 30_000;
const RELAY_RETRY_MAX_STEPS = 2;
const RELAY_RETRY_STABLE_STEPS = 10;

/**
 * How far before the closed REQ was sent its re-ask starts.
 *
 * A relay that CLOSED a REQ closes the same REQ again, so the re-ask carries a
 * `since`: the relay then replays only what arrived around and after the close,
 * not the whole stored history that did not fit. History it did not deliver
 * still comes from the other relays and from `backfillLoop`. The slack covers
 * events whose `created_at` trails the clock. A REQ that never reached the relay
 * (no connection) is asked again UNCHANGED: nothing the relay said narrows it.
 */
const RETRY_SINCE_SLACK_SECS = 600;

/** A relay's own words (a CLOSED reason) for one log line: no control,
 *  line-separator or direction characters, so it cannot forge a second line or
 *  reorder this one, and at most 200 of them. Never throws: the reason is
 *  whatever JSON the relay sent, and `String({"toString":1})` throws — inside
 *  `onclose`, before the re-ask, so that relay's subscription would be lost. */
export function logText(text: unknown): string {
  let s: string;
  try {
    s = typeof text === 'string' ? text : JSON.stringify(text) ?? String(text);
  } catch {
    s = typeof text;
  }
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 200);
}

/**
 * `AbstractSimplePool.relays` is protected, and whether a socket is actually
 * open is exactly what the watchdog and /health have to read. This subclass
 * exists for that one accessor and nothing else.
 *
 * It normalises the url on the way in because the pool keys that map by the
 * NORMALISED form — look up the configured string and every relay reads as
 * missing, which would make the watchdog rebuild every subscription once a
 * minute forever while reporting zero relays connected.
 */
class IndexPool extends SimplePool {
  relayFor(url: string): AbstractRelay | undefined {
    try { return this.relays.get(normalizeURL(url)); } catch { return undefined; }
  }
}

export class Indexer {
  // `enableReconnect` and `enablePing` are BOTH off by default in nostr-tools
  // 2.19.4, and this process depends on neither being off.
  //
  // With reconnect off, `handleHardClose` calls `closeAllSubscriptions` and
  // `SimplePool.ensureRelay`'s `onclose` deletes the relay from the pool. The
  // core subscriptions are created ONCE in `start()`, and `subscribeTracked`
  // returns early unless the tracked-pubkey set changed — which needs new
  // events, which needs the sockets. So one dropped socket stopped ingestion
  // permanently, and the only symptom was `indexedThrough` drifting: `/health`
  // answered `{ok:true}` without touching the database and `reportStats`
  // returned early on all-zero counters, so a fully stalled indexer logged
  // nothing at all. Measured 2026-08-25 on the deployed service: newest note
  // 5.5 h old against a relay note 0.6 h old, `indexedThrough` ~2 h behind.
  //
  // With reconnect ON the relay stays in the pool, `reconnect()` retries on a
  // 10s→60s backoff forever, and `ws.onopen` re-fires every open subscription
  // with `since = lastEmitted + 1`, so a reconnect resumes rather than replays.
  //
  // `enablePing` detects the half-open socket that never fires `onclose` at
  // all. nostr-tools uses real WebSocket ping frames when the implementation
  // has them and otherwise falls back to a tiny `{ids:[…], limit:0}` REQ; this
  // process is on Node's global WebSocket, so it takes the REQ path. Measured
  // against all five configured relays before enabling it — every one answered
  // EOSE, the slowest (`relay.fountain.fm`) at 3206 ms against a 20 s ping
  // timeout — because a relay that does NOT answer would be closed and
  // reconnected every 29 s, which is worse than the problem.
  //
  // NOT switched to the `ws` package, though it is a declared dependency and
  // would give real ping frames: measured the same day, `relay.damus.io`
  // refuses a `ws` handshake ("non-101 status code") while accepting Node's
  // global WebSocket. That would cost a core relay to save a REQ.
  private pool = new IndexPool({ enableReconnect: true, enablePing: true });
  private deadChecks = 0;
  private seen = new Set<string>();
  // Events whose write failed, by id, each with its one pending retry timer.
  private retrying = new Map<string, NodeJS.Timeout>();
  // Subscriptions by GROUP, not one flat list. The flat list was replaced
  // per-generation with `closers.splice(CORE_FILTERS.length)` — arithmetic that
  // silently means the wrong thing the moment a third group exists, which is
  // exactly what the reply watcher below adds. A keyed map cannot drift.
  private subs = new Map<string, SubCloser[]>();
  private timers: NodeJS.Timeout[] = [];
  private stats: IngestStats = emptyStats();
  private stopped = false;
  private pruning = false;
  // A fingerprint of the tracked set, NOT its size. Comparing counts misses the
  // case where one pubkey is added while another falls out of the
  // MAX_TRACKED_IN_FILTERS window in the same interval: the count is unchanged,
  // the membership is not, and the subscriptions silently never rebuild.
  private trackedFingerprint = '';
  private replyFingerprint = '';
  // Relays with a re-ask scheduled (`relaySubscription`), by normalised url:
  // how many subscriptions wait on one. The watchdog leaves such a relay alone.
  private relayRetries = new Map<string, number>();

  // Plain assignments, not parameter properties - strip-only TypeScript
  // rejects those, and this service runs without a build step.
  private db: Db;
  private cfg: Config;

  constructor(db: Db, cfg: Config) {
    this.db = db;
    this.cfg = cfg;
  }

  /** The relays asked for every group. */
  private get relays(): string[] {
    return Array.from(new Set([...this.cfg.relays, ...this.cfg.profileRelays]));
  }

  /**
   * Every relay with a connection: `relays`, plus the ones that hold boost notes
   * only (`BOOST_RELAYS`, config.ts). The core group is asked of all of these and
   * is the ONLY group that is: the other kinds are not there.
   *
   * No backfill page goes to a boost relay. The core REQ has no `since`, so it
   * replays that relay's newest notes at every start (639 of them, about ten
   * days, on 2026-12-22), and of 948 notes sampled there over 180 days the other
   * relays held all but 4.
   */
  private get allRelays(): string[] {
    return [...this.relays, ...this.boostOnlyRelays];
  }

  /** The boost relays that no other list names. */
  private get boostOnlyRelays(): string[] {
    const wide = new Set(this.relays.map((u) => normalizeURL(u)));
    // `?? []`: a config literal in a check may not name it.
    return Array.from(new Set(this.cfg.boostRelays ?? [])).filter((u) => !wide.has(normalizeURL(u)));
  }

  async start(): Promise<void> {
    if (PLANNED_SUBS_PER_RELAY + 2 > RELAY_SUB_CAP) {
      console.error(
        `[indexer] ${PLANNED_SUBS_PER_RELAY} subscriptions per relay plus ping and backfill ` +
        `exceeds the ${RELAY_SUB_CAP} that nos.lol and relay.primal.net keep live`,
      );
    }
    await this.subscribeCore();
    await this.subscribeTracked();
    await this.subscribeReplies();
    await this.subscribeLive();
    // **`.catch` on both, because a bare `void` on a rejecting promise ENDS
    // THE PROCESS.** Neither loop wraps all of its `db.query` calls — the page
    // read and the `pi_queue` bump sit outside their try blocks — so a
    // Postgres restart, or ten seconds of pool saturation against
    // `connectionTimeoutMillis`, rejects with no handler anywhere. Node's
    // default for an unhandled rejection is to throw, this file installs no
    // `process.on('unhandledRejection')`, and `pool.on('error')` covers only
    // IDLE clients, not a rejected query. The relay sockets go with it.
    //
    // The loops themselves retry across a transient database fault (see their
    // own try/catch below); this is the backstop for the case that escapes,
    // and it fails the way the rest of this file does — loudly, and without
    // taking the live subscriptions down with it.
    void this.backfillLoop().catch(logErr('backfill'));
    void this.piLoop().catch(logErr('pi warm-fill'));

    const interval = this.cfg.resubscribeIntervalMs ?? RESUBSCRIBE_INTERVAL_MS;
    this.timers.push(setInterval(() => void this.subscribeTracked().catch(logErr('resubscribe')), interval));
    this.timers.push(setInterval(() => void this.subscribeReplies().catch(logErr('reply resubscribe')), interval));
    this.timers.push(setInterval(
      () => void this.subscribeLive().catch(logErr('live resubscribe')),
      this.cfg.liveResubscribeMs ?? LIVE_RESUBSCRIBE_MS,
    ));
    this.timers.push(setInterval(() => this.reportStats(), 60_000));
    this.timers.push(setInterval(
      () => void this.checkConnectivity().catch(logErr('connectivity')),
      this.cfg.connectivityCheckMs ?? CONNECTIVITY_CHECK_MS,
    ));
    // `!== false`, so a config that does not name it (an older literal in a
    // check) prunes, like an unset variable does.
    if (this.cfg.livePrune !== false) {
      const every = this.cfg.livePruneMs ?? LIVE_PRUNE_MS;
      // The first run waits a few minutes, so a deploy's subscriptions and the
      // live re-seed settle before it starts; then once an interval.
      this.timers.push(setTimeout(() => void this.pruneLive().catch(logErr('live prune')), Math.min(every, LIVE_PRUNE_FIRST_MS)));
      this.timers.push(setInterval(() => void this.pruneLive().catch(logErr('live prune')), every));
    } else {
      console.log('[indexer] INDEX_LIVE_PRUNE=off — kind:30311 versions are kept');
    }
    for (const t of this.timers) t.unref();
  }

  /**
   * One retention run (src/retention.ts), never two at once: a backlog run can
   * outlast the interval, and the next tick then finds it still going.
   */
  private async pruneLive(): Promise<void> {
    if (this.pruning || this.stopped) return;
    this.pruning = true;
    try {
      const run = await pruneLiveVersions(this.db, {
        shouldStop: () => this.stopped,
        // A backlog run lasts hours; one line per 20 batches (10,000 rows).
        onBatch: (r, cursor) => {
          if (r.batches % 20 === 0) {
            console.log(`[retention] ${r.deleted} deleted so far, ${r.walWaits} WAL waits, up to ${new Date(cursor * 1000).toISOString()}`);
          }
        },
      });
      console.log(
        `[retention] kind:30311 older than ${new Date(run.cutoff * 1000).toISOString()}: ` +
        `deleted ${run.deleted} in ${run.batches} batches, ${run.walWaits} WAL waits, ` +
        `${Math.round(run.ms / 1000)}s, ended ${run.end}`,
      );
    } finally {
      this.pruning = false;
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const t of this.retrying.values()) clearTimeout(t);
    this.retrying.clear();
    void this.closeAllSubs();
    try { this.pool.close(this.allRelays); } catch { /* already gone */ }
  }

  /**
   * One subscription per relay carrying EVERY filter in `filters` — one REQ,
   * where `subscribeMany` would send one per filter. That is what keeps a relay
   * under RELAY_SUB_CAP.
   *
   * Each relay gets its own copy of each filter. nostr-tools writes
   * `since = lastEmitted + 1` INTO the filter object when a relay reconnects,
   * and `subscribeMany` hands every relay the same object — so one relay's
   * reconnect moved the `since` of every other relay's next re-fire, and, for
   * the core group, of the module-level CORE_FILTERS that `backfillLoop`
   * spreads into its paging query.
   *
   * Each relay's subscription is its OWN (`relaySubscription`), not one
   * `subscribeMap` over every relay: that call reports a close only once every
   * relay has closed, which is how one relay's CLOSED went unseen. The relays
   * of one call share `alreadyHaveEvent`, as `subscribeMap`'s own dedupe did, so
   * an event every relay sends is still parsed and verified once.
   */
  private subscribeFilters(
    group: string,
    filters: Filter[],
    onevent: (e: Event) => void,
    relays: string[] = this.relays,
  ): SubCloser {
    const urls = Array.from(new Set(relays.map((u) => normalizeURL(u))));
    const known = new Set<string>();
    const alreadyHaveEvent = (id: string): boolean => {
      if (known.has(id)) return true;
      known.add(id);
      return false;
    };
    const closers = urls.map((url) => this.relaySubscription(url, group, filters, onevent, alreadyHaveEvent));
    return { close: () => { for (const close of closers) close(); } };
  }

  /**
   * One relay's subscription to `filters`, which asks again when the relay —
   * not this process — ends it. Returns the function that closes it for good.
   *
   * A close is ours when `closed` is set first (`replaceSubs`, the watchdog,
   * `stop`); anything else is the relay's CLOSED or a connection that gave up
   * on it, and is retried (RELAY_RETRY_MS, RETRY_SINCE_SLACK_SECS).
   */
  private relaySubscription(
    url: string,
    group: string,
    filters: Filter[],
    onevent: (e: Event) => void,
    alreadyHaveEvent: (id: string) => boolean,
  ): () => void {
    const base = this.cfg.relayRetryMs ?? RELAY_RETRY_MS;
    let closed = false;
    let attempt = 0;
    let timer: NodeJS.Timeout | undefined;
    let sub: Subscription | undefined;

    const retry = (since: number | undefined, why: string): void => {
      if (closed || this.stopped) return;
      const delay = base * 2 ** Math.min(attempt, RELAY_RETRY_MAX_STEPS);
      attempt++;
      console.warn(
        `[indexer] ${url} ${why} (${group}); asking again in ${Math.round(delay / 1000)} s` +
        (since === undefined ? '' : ` from ${new Date(since * 1000).toISOString()}`),
      );
      this.relayRetries.set(url, (this.relayRetries.get(url) ?? 0) + 1);
      timer = setTimeout(() => {
        timer = undefined;
        this.retryDone(url);
        void open(since).catch(logErr(`${group} subscription on ${url}`));
      }, delay);
      timer.unref?.();
    };

    const open = async (since?: number): Promise<void> => {
      let relay: AbstractRelay;
      try {
        relay = await this.pool.ensureRelay(url);
      } catch (e) {
        retry(since, `could not connect: ${logText(e instanceof Error ? e.message : e)}`);
        return;
      }
      if (closed || this.stopped) return;
      const openedAt = Date.now();
      sub = relay.subscribe(
        filters.map((f) => (since === undefined ? { ...f } : { ...f, since: Math.max(f.since ?? 0, since) })),
        {
          onevent,
          alreadyHaveEvent,
          onclose: (reason) => {
            sub = undefined;
            if (closed || this.stopped) return;
            if (Date.now() - openedAt >= base * RELAY_RETRY_STABLE_STEPS) attempt = 0;
            retry(Math.floor(openedAt / 1000) - RETRY_SINCE_SLACK_SECS, `closed it: ${logText(reason)}`);
          },
        },
      );
    };

    void open().catch(logErr(`${group} subscription on ${url}`));
    return () => {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
        this.retryDone(url);
      }
      sub?.close();
    };
  }

  private retryDone(url: string): void {
    const n = (this.relayRetries.get(url) ?? 1) - 1;
    if (n > 0) this.relayRetries.set(url, n);
    else this.relayRetries.delete(url);
  }

  /**
   * Replace one named group of subscriptions: close what it held, WAIT for the
   * CLOSEs to be sent, then open the new set.
   *
   * The order is the point. Opening first put old and new on the relay at once
   * — 37 + 30 during a tracked rebuild — and on a relay that keeps 20 the new
   * set was refused whole, while looking open. Nothing is lost in the gap: none
   * of these filters carries a `since` the gap could fall behind, so the new REQ
   * is answered with the stored matches first.
   *
   * A relay subscription's close sends its CLOSE through the relay's connection
   * promise, and the next REQ leaves through the same promise after
   * `ensureRelay`, so they reach the relay in order. One still waiting for its
   * connection never sends a REQ at all once it is closed.
   */
  private async replaceSubs(group: string, open: () => SubCloser[]): Promise<void> {
    const old = this.subs.get(group) ?? [];
    this.subs.set(group, []);
    await Promise.all(old.map((c) => Promise.resolve(c.close()).catch(() => { /* already gone */ })));
    if (this.stopped) return;
    this.subs.set(group, open());
  }

  private async closeAllSubs(): Promise<void> {
    const all = Array.from(this.subs.values()).flat();
    this.subs.clear();
    await Promise.all(all.map((c) => Promise.resolve(c.close()).catch(() => { /* already gone */ })));
  }

  private subCount(): number {
    let n = 0;
    for (const list of this.subs.values()) n += list.length;
    return n;
  }

  /**
   * Live subscriptions for the two core filters, in one REQ per relay, the
   * boost-only relays included.
   *
   * Those are a call of their own. The relays of one call share the ids they have
   * seen, and nostr-tools notes an id BEFORE it checks the signature, so a relay
   * that sends a broken copy first makes the call skip everyone's good one. This
   * app's boosts reach the boost relay first (`sendBoostNote`), so it would be the
   * one to do that to all of them. `take` still stores a note once.
   */
  private async subscribeCore(): Promise<void> {
    const core = (relays: string[]) =>
      this.subscribeFilters('core', CORE_FILTERS.map(({ filter }) => filter), (e) => void this.take(e, 'core'), relays);
    await this.replaceSubs('core', () => [this.relays, this.boostOnlyRelays].filter((r) => r.length).map(core));
  }

  /**
   * NIP-53 live activities (kind:30311), for the homepage's "Live on Nostr" row.
   *
   * No backfill and no separate seed query: a relay answers a REQ with the
   * stored events matching the filter and THEN streams new ones, so a
   * subscription carrying `since` seeds itself. That is also why it is not in
   * CORE_FILTERS — `backfillLoop` walks those back to the 180-day floor, which
   * for this kind would page in thousands of broadcasts that ended in spring.
   *
   * Re-subscribed on a timer because the `since` is baked in at REQ time. A
   * process up for a week would otherwise be asking about a window that
   * started a week before it booted.
   */
  private async subscribeLive(): Promise<void> {
    const since = Math.floor(Date.now() / 1000) - LIVE_WINDOW_SECS;
    await this.replaceSubs('live', () => [
      this.subscribeFilters('live', [{ kinds: [LIVE_STREAM_KIND], since, limit: LIVE_SEED_LIMIT }], (e) => void this.take(e, 'live')),
    ]);
  }

  /**
   * Replies to notes this index already holds.
   *
   * A reply is a kind:1 carrying an `e` tag to its parent and nothing else that
   * identifies it — no `k: podcast:guid`, no `t: boostagram` — so it matches
   * neither core filter, and the tracked filter asks its authors for kinds
   * 0/6/5 rather than 1. There is no filter shape that finds replies except
   * asking for them by parent id, which is what this does.
   *
   * `ingest.ts` already accepts kind:1, so nothing else had to change: the
   * subscription was the only thing missing, and `replyForest` has been
   * returning `[]` from a correct query over an empty set for the life of the
   * feature.
   */
  private async subscribeReplies(): Promise<void> {
    const ids = await recentNoteIds(this.db, REPLY_WATCH_IDS);
    const fingerprint = fingerprintOf(ids);
    if (!ids.length || fingerprint === this.replyFingerprint) return;
    this.replyFingerprint = fingerprint;

    await this.replaceSubs('replies', () => replyReqs(ids).map((filters) =>
      this.subscribeFilters('replies', filters, (e) => void this.take(e, 'replies')),
    ));
    console.log(`[indexer] reply subscriptions rebuilt for ${ids.length} notes`);
  }

  /**
   * Subscriptions scoped to pubkeys we have actually seen.
   *
   * kind:9735 is never subscribed unfiltered — that is every zap on the
   * network. The explorer only ever shows zaps for a pubkey it is already
   * displaying, so growing the scope from observed notes covers exactly what is
   * needed and nothing more.
   *
   * kind:5 is authors-scoped for the same reason and a stronger one: a
   * deletion only ever applies to its own author's events, so a kind:5 from
   * someone we have never indexed can have nothing to delete.
   */
  private async subscribeTracked(): Promise<void> {
    const pubkeys = await trackedPubkeys(this.db, MAX_TRACKED_IN_FILTERS);
    const fingerprint = fingerprintOf(pubkeys);
    if (!pubkeys.length || fingerprint === this.trackedFingerprint) return;
    this.trackedFingerprint = fingerprint;

    await this.replaceSubs('tracked', () => trackedReqs(pubkeys).map((filters) =>
      this.subscribeFilters('tracked', filters, (e) => void this.take(e, 'tracked')),
    ));
    console.log(`[indexer] tracked subscriptions rebuilt for ${pubkeys.length} pubkeys`);
  }

  /**
   * Each configured relay sorted into the three states that matter.
   *
   * `subless` is the one worth naming: a relay with an OPEN socket and no
   * subscriptions on it. That is the shape of the failure this whole change
   * exists for — the process looks perfectly healthy from outside and indexes
   * nothing — and it is invisible to a plain connected/disconnected count.
   *
   * `open` is how many subscriptions each relay holds, by configured url. Zero
   * is only the TOTAL loss; a relay that closed 13 of its 14 reads as healthy in
   * `subless`, so /health reports the number. nostr-tools' own `forced-ping:`
   * REQ is not one of ours and is not counted.
   */
  connectedRelays(): { connected: string[]; down: string[]; subless: string[]; open: Record<string, number> } {
    const connected: string[] = [];
    const down: string[] = [];
    const subless: string[] = [];
    const open: Record<string, number> = {};
    for (const url of this.allRelays) {
      const relay = this.pool.relayFor(url);
      let n = 0;
      for (const id of relay?.openSubs.keys() ?? []) if (!id.startsWith('forced-ping:')) n++;
      open[url] = n;
      if (!relay?.connected) { down.push(url); continue; }
      connected.push(url);
      if (n === 0) subless.push(url);
    }
    return { connected, down, subless, open };
  }

  /**
   * The watchdog behind nostr-tools' own reconnect.
   *
   * The library's reconnect is the primary recovery and handles every case
   * seen so far. This exists because the failure it covers is SILENT and
   * total: if reconnect ever leaves a relay in the pool without re-firing its
   * subscriptions, the process keeps running, keeps answering /health, and
   * indexes nothing — which is exactly the state this service was found in.
   *
   * The trigger is SUBSCRIPTION state, not event freshness and not a plain
   * connected count. Both of the obvious triggers are wrong:
   *
   *  - Freshness is wrong because this corpus is genuinely quiet — roughly 26
   *    podcast notes a day — so "no events for an hour" is an ordinary
   *    afternoon, and a watchdog that rebuilt on it would thrash the relays
   *    for nothing.
   *  - "No relay connected" is wrong because this method REPAIRS that itself,
   *    by re-dialling. Measured while building this: with the fix's pool
   *    options reverted, the watchdog re-dialled the dropped relay, the next
   *    check saw it connected and cleared the counter, and the rebuild never
   *    fired — while the fresh relay object carried no subscriptions and
   *    ingestion stayed dead. A backstop whose own repair clears its trigger
   *    is not a backstop.
   *
   * So it triggers on a relay that is CONNECTED and carries no subscriptions,
   * which is the failure itself rather than a proxy for it. Two consecutive
   * observations, because `subscribeMany` reaches a relay asynchronously and a
   * relay legitimately has no subs for a moment right after start.
   *
   * A relay whose subscriptions wait on a re-ask (`relaySubscription`) is left
   * out: the relay ended them, the re-ask is already scheduled, and a rebuild
   * from scratch would send it, at once, the full replay it just refused — the
   * loop that kept relay.damus.io without subscriptions (RELAY_RETRY_MS).
   */
  private async checkConnectivity(): Promise<void> {
    if (this.stopped) return;
    const { connected, down, subless: unsubscribed } = this.connectedRelays();
    const subless = unsubscribed.filter((url) => !this.relayRetries.has(normalizeURL(url)));

    // Re-dial anything down. With reconnect enabled `ensureRelay` returns the
    // SAME relay object, so its existing subscriptions come back with it; this
    // only shortens the wait when the library is mid-backoff.
    for (const url of down) {
      try { await this.pool.ensureRelay(url, { connectionTimeout: 5_000 }); } catch { /* still down */ }
    }
    if (down.length) console.warn(`[indexer] ${down.length}/${this.allRelays.length} relay(s) down: ${down.join(', ')}`);

    if (!subless.length) { this.deadChecks = 0; return; }

    this.deadChecks++;
    console.warn(
      `[indexer] ${subless.length} relay(s) connected with NO subscriptions ` +
      `(check ${this.deadChecks}/${DEAD_CHECKS_BEFORE_REBUILD}): ${subless.join(', ')}`,
    );
    if (this.deadChecks < DEAD_CHECKS_BEFORE_REBUILD) return;
    this.deadChecks = 0;
    console.warn(`[indexer] rebuilding every subscription from scratch (${connected.length} relays connected)`);
    // Every CLOSE out before any REQ goes back in, for the reason in
    // `replaceSubs`: reopening beside the old set is what a relay refuses.
    await this.closeAllSubs();
    await this.subscribeCore();
    // Neither dynamic set has changed while nothing was being ingested, so
    // clear both fingerprints or their rebuilds return early and only the core
    // half comes back — which would look like a recovery and index no replies
    // and no profiles.
    this.trackedFingerprint = '';
    this.replyFingerprint = '';
    await this.subscribeTracked().catch(logErr('rebuild tracked'));
    await this.subscribeReplies().catch(logErr('rebuild replies'));
    await this.subscribeLive();
  }

  /** What /health reports. Cheap enough to serve unauthenticated on every
   *  request: one indexed `max(seen_at)` and an in-memory socket count. */
  async health(): Promise<{
    indexedThrough: number;
    secondsBehind: number;
    relaysConnected: number;
    relaysConfigured: number;
    boostOnlyConnected: number;
    relaysDown: string[];
    relaysWithoutSubscriptions: string[];
    subscriptions: number;
    subscriptionsByRelay: Record<string, number>;
  }> {
    const through = await indexedThrough(this.db);
    const { connected, down, subless, open } = this.connectedRelays();
    return {
      indexedThrough: through,
      secondsBehind: through ? Math.max(0, Math.floor(Date.now() / 1000) - through) : -1,
      relaysConnected: connected.length,
      relaysConfigured: this.allRelays.length,
      boostOnlyConnected: connected.filter((u) => this.boostOnlyRelays.includes(u)).length,
      relaysDown: down,
      relaysWithoutSubscriptions: subless,
      subscriptions: this.subCount(),
      subscriptionsByRelay: open,
    };
  }

  private async take(event: Event, source: string, attempt = 0): Promise<void> {
    if (this.stopped) return;
    // kind:0 and kind:5 are replaceable / repeatable, so they must reach the
    // store even when the id was seen: a profile update carries a new id, but a
    // relay replaying the SAME kind:5 is worth re-applying cheaply.
    if (event.kind !== 5 && this.seen.has(event.id)) return;
    if (this.seen.size >= SEEN_CAP) this.seen.clear();
    this.seen.add(event.id);
    try {
      await ingestEvent(this.db, event, this.stats);
    } catch (e) {
      // **A FAILED WRITE IS NOT A SEEN EVENT** (finding 16). Left in `seen`, the
      // id made every later copy — from the other relays, from backfill — a
      // "duplicate", and the event was lost for the life of the process. So the
      // id is forgotten, which lets the next copy in, and the event is tried
      // again on its own, because the copies usually arrived together and are
      // already gone. The write is idempotent (`on conflict`), so a copy and a
      // retry both landing costs one no-op insert.
      this.seen.delete(event.id);
      const delay = ingestRetryDelay(attempt + 1, this.cfg.ingestRetryMs ?? INGEST_RETRY_MS);
      console.error(
        `[indexer] ingest failed (${source}), ${delay === null ? 'giving up on it' : `retrying in ${delay < 1_000 ? `${delay} ms` : `${Math.round(delay / 1000)} s`}`}:`,
        e instanceof Error ? e.message : e,
      );
      if (delay !== null) this.retryLater(event, source, attempt + 1, delay);
    }
  }

  private retryLater(event: Event, source: string, attempt: number, delay: number): void {
    if (this.stopped || this.retrying.has(event.id)) return;
    if (this.retrying.size >= MAX_PENDING_RETRIES) {
      console.error(`[indexer] ${MAX_PENDING_RETRIES} writes already waiting to retry — dropping ${event.id}`);
      return;
    }
    const timer = setTimeout(() => {
      this.retrying.delete(event.id);
      // `take` catches its own failures; the `catch` is for anything it does not.
      this.take(event, `${source}, retry ${attempt}`, attempt).catch(logErr('ingest retry'));
    }, delay);
    timer.unref?.();
    this.retrying.set(event.id, timer);
  }

  /**
   * Walk history backwards, one page at a time, resuming from whatever the last
   * run reached. `until` paging is the only portable way to page a relay.
   *
   * Deliberately slow (a pause between pages). This is background catch-up
   * against relays we do not own; the live subscriptions already carry
   * everything new.
   */
  private async backfillLoop(): Promise<void> {
    const floor = Math.floor(Date.now() / 1000) - this.cfg.backfillDays * 86_400;
    for (const { name, filter } of CORE_FILTERS) {
      if (this.stopped) return;
      const key = `backfill:${name}`;
      // Guarded, like every other database call in these two loops: a reject
      // here had nothing to catch it and took the process with it. Skipping
      // this filter is the safe direction — the sweep is background catch-up,
      // and the next start reads the same state row.
      let state: Awaited<ReturnType<typeof getState>>;
      try {
        state = await getState(this.db, key);
      } catch (e) {
        console.error(`[indexer] backfill ${name} state read failed:`, e instanceof Error ? e.message : e);
        continue;
      }
      if (state?.backfill_done) {
        console.log(`[indexer] backfill ${name} already complete`);
        continue;
      }
      let until = state?.backfill_until ?? Math.floor(Date.now() / 1000);
      for (;;) {
        if (this.stopped) return;
        let page: Event[] = [];
        try {
          page = await this.pool.querySync(this.relays, { ...filter, until, limit: BACKFILL_PAGE }, { maxWait: 10_000 });
        } catch (e) {
          console.error(`[indexer] backfill ${name} page failed:`, e instanceof Error ? e.message : e);
          await sleep(5_000);
          continue;
        }
        const fresh = page.filter((e) => !this.seen.has(e.id));
        for (const e of page) await this.take(e, `backfill:${name}`);

        const oldest = page.reduce((min, e) => Math.min(min, e.created_at), until);
        // **An EMPTY page is only evidence when something actually answered.**
        //
        // `querySync` RESOLVES with `[]` when no relay connects — it does not
        // throw, because a failed connection drives `handleClose` into the EOSE
        // path, so the `catch` above never sees it. Without this test a process
        // that started while the relays were unreachable wrote
        // `backfill_done = true` on its very first page and logged "backfill
        // complete". The flag is read at the top of this loop on every later
        // start, so the whole history sweep never ran again, and the only way
        // back was a manual `delete from indexer_state`.
        //
        // This is the service's copy of the app's oldest rule: never record an
        // absence you did not reliably observe. A page that came back NON-empty
        // is its own evidence, which is why only the empty case is gated.
        //
        // Only the relays this page ASKED count: a boost-only relay is connected
        // beside them (`allRelays`) and says nothing about their history.
        if (!page.length && !this.connectedRelays().connected.some((u) => this.relays.includes(u))) {
          console.warn(`[indexer] backfill ${name}: no relay connected — not recording "complete"`);
          await sleep(30_000);
          continue;
        }
        // No page, or the page did not move the cursor: relays have no more
        // history for this filter.
        // Every `setState` below is guarded for the reason given in `start()`:
        // an unhandled reject out of this loop ends the process. A failed
        // cursor write only costs this filter its progress, which the next
        // start re-reads and redoes.
        try {
          if (!page.length || oldest >= until) {
            await setState(this.db, key, { backfillDone: true, backfillUntil: oldest, status: 'done' });
            console.log(`[indexer] backfill ${name} complete at ${oldest}`);
            break;
          }
          until = oldest;
          await setState(this.db, key, { backfillUntil: until, status: 'running' });
          if (until <= floor) {
            await setState(this.db, key, { backfillDone: true, status: 'floor' });
            console.log(`[indexer] backfill ${name} reached the ${this.cfg.backfillDays}-day floor`);
            break;
          }
        } catch (e) {
          console.error(`[indexer] backfill ${name} state write failed:`, e instanceof Error ? e.message : e);
          await sleep(30_000);
          continue;
        }
        console.log(`[indexer] backfill ${name}: ${fresh.length} new, cursor ${new Date(until * 1000).toISOString()}`);
        await sleep(BACKFILL_PAUSE_MS);
      }
    }
  }

  /**
   * Warm pi_podcasts / pi_episodes for identifiers seen on indexed notes.
   *
   * An entry only lands in the tables when Podcast Index actually ANSWERED —
   * either with a feed or with "not found". A failure leaves the queue row
   * alone to be retried, and writes nothing, because a row here is read by the
   * client as a cached answer.
   */
  private async piLoop(): Promise<void> {
    if (!piConfigured()) {
      console.log('[indexer] PODCAST_INDEX_KEY unset — warm-fill disabled');
      return;
    }
    for (;;) {
      if (this.stopped) return;
      // The queue read is INSIDE a try of its own. It was the one `db.query`
      // in this loop with nothing around it, so a database blip did not slow
      // the warm-fill down, it terminated the process — see the `.catch` in
      // `start()`. Backing off and going round again is the honest response:
      // the rows are still there when Postgres comes back.
      let rows: { key: string; kind: string; feed_guid: string; item_guid: string | null }[];
      try {
        ({ rows } = await this.db.query<{ key: string; kind: string; feed_guid: string; item_guid: string | null }>(
          `select key, kind, feed_guid, item_guid from pi_queue
             where attempts < 5 and (last_try is null or last_try < now() - interval '1 hour')
             order by attempts, queued_at limit 20`,
        ));
      } catch (e) {
        console.error('[indexer] pi queue read failed:', e instanceof Error ? e.message : e);
        await sleep(30_000);
        continue;
      }
      if (!rows.length) { await sleep(30_000); continue; }

      for (const row of rows) {
        if (this.stopped) return;
        try {
          // Inside the try for the same reason. The attempts bump must not be
          // the thing that kills the loop, and skipping the row on a failure
          // is right: without the bump recorded, re-reading it later is
          // exactly what should happen.
          await this.db.query('update pi_queue set attempts = attempts + 1, last_try = now() where key = $1', [row.key]);
          if (row.kind === 'podcast') {
            const ans = await fetchPodcastByGuid(row.feed_guid);
            if (!ans) continue; // could not ask — nothing recorded, retried later
            await this.db.query(
              `insert into pi_podcasts (guid, data, miss, fetched_at) values ($1, $2::jsonb, $3, now())
               on conflict (guid) do update set data = excluded.data, miss = excluded.miss, fetched_at = now()`,
              [row.feed_guid, 'found' in ans ? JSON.stringify(ans.found) : null, !('found' in ans)],
            );
          } else if (row.item_guid) {
            const ans = await fetchEpisodeByGuid(row.feed_guid, row.item_guid);
            if (!ans) continue;
            await this.db.query(
              `insert into pi_episodes (feed_guid, item_guid, data, miss, fetched_at) values ($1, $2, $3::jsonb, $4, now())
               on conflict (feed_guid, item_guid) do update set data = excluded.data, miss = excluded.miss, fetched_at = now()`,
              [row.feed_guid, row.item_guid, 'found' in ans ? JSON.stringify(ans.found) : null, !('found' in ans)],
            );
          }
          await this.db.query('delete from pi_queue where key = $1', [row.key]);
        } catch (e) {
          console.error('[indexer] pi warm-fill failed:', e instanceof Error ? e.message : e);
        }
        // PI is a shared quota and this is background work. One request a
        // second is plenty to keep up with new notes.
        await sleep(1_000);
      }
    }
  }

  private reportStats(): void {
    const s = this.stats;
    // Deliberately prints on an all-zero minute too. It used to return early
    // there, which meant the one state worth shouting about — ingesting
    // nothing at all — was the single state that produced no log line, and
    // the service sat stalled for hours saying nothing.
    if (!s.stored && !s.profiles && !s.deleted && !s.rejected) {
      const { connected, subless } = this.connectedRelays();
      console.log(
        `[indexer] idle: nothing ingested this minute, ` +
        `${connected.length}/${this.allRelays.length} relays connected` +
        (subless.length ? `, ${subless.length} WITHOUT SUBSCRIPTIONS` : '') +
        ` ${this.memoryLine()}`,
      );
      return;
    }
    console.log(
      `[indexer] stored=${s.stored} profiles=${s.profiles} deleted=${s.deleted} ` +
      `rejected=${s.rejected} ${JSON.stringify(s.rejectReasons)} ${this.memoryLine()}`,
    );
    this.stats = emptyStats();
  }

  /**
   * The four numbers needed to explain an OOM, on the line that already prints
   * every minute.
   *
   * This service ran out of heap at ~2046 MB after 3h22m and stopped itself,
   * and nothing in any log said the memory was climbing — the outage was found
   * three days later by someone reading `/api/nostr/index` 503s. A growth curve
   * costs one line a minute and is the difference between a leak that is
   * measurable and one that has to be reproduced from scratch, which was tried
   * and failed: a local run under the same code sat FLAT for 18 minutes because
   * it ingests ~6 events a minute where production ingests thousands.
   *
   * Each number answers a specific question that reading the code did not:
   *
   *  - `heap` and `rss` — is it growing at all, and how fast. Both, because a
   *    gap between them is external memory (sockets, buffers), which is not
   *    what `--max-old-space-size` bounds and not what the OOM reported.
   *  - `subs` — `subCount()` across every group. The first hypothesis was that
   *    rebuilds leaked subscriptions; an isolated probe opened and closed 1,290
   *    and rejected it, but that was against ONE mock relay, and the real thing
   *    runs five, one of which refuses REQs. If this climbs while heap climbs,
   *    that hypothesis is back.
   *  - `libsubs` — what the LIBRARY holds open, which `subs` cannot see. `subs`
   *    counts the closers WE hold; each relay keeps its own `openSubs` map, and
   *    nothing outside the process could read it. That blind spot is the reason
   *    this number exists, not any particular suspicion about it.
   *  - `pings` — the `forced-ping:` subset of the same map. On Node's global
   *    WebSocket there is no `ws.ping`, so `pingpong` takes `waitForDummyReq`,
   *    which opens a REQ and closes it FROM ITS `oneose`; a ping that times out
   *    resolves `Promise.any` from the timer instead, and with `enableReconnect`
   *    on `handleHardClose` deliberately KEEPS `openSubs` so it can re-fire
   *    them. That reads like an unbounded leak against a relay refusing REQs,
   *    which production does — 312 refusals from one relay in 2h36m.
   *    IT IS NOT ONE, and this is written down so nobody re-derives it: driving
   *    the shipping Relay against a relay that answers every REQ except the
   *    ping, `forced-ping` rises to 1 and returns to 0. The timeout closes the
   *    socket, and the reconnect re-arms the ping interval that the close
   *    cleared, so pings happen about once per reconnect rather than every 29s.
   *    The count stays because it is one `startsWith` and it keeps the ruling
   *    out true over a library bump, which is the only way it could change.
   *  - `seen` — the dedupe set, capped at SEEN_CAP and then CLEARED WHOLE. That
   *    is the one number that explains production's `profiles=5206` minutes: at
   *    the clear, every re-delivered profile stops being a duplicate and gets
   *    reprocessed. A sawtooth here that lines up with heap steps identifies it;
   *    a flat `seen` under a climbing heap rules it out.
   *
   * `rss` uses `process.memoryUsage.rss()`, which does not allocate the object
   * the full call does — this runs on a timer for the life of the process.
   */
  /**
   * What nostr-tools itself is holding open, across every configured relay.
   *
   * `total` is every entry in each relay's `openSubs`; `pings` is the subset
   * whose id starts with `forced-ping:`, the prefix `AbstractRelay.subscribe`
   * builds from the `label` that `waitForDummyReq` passes. Reading a library
   * internal is not something to do lightly, but the alternative here is to
   * infer the number from behaviour, and inferring is what has already cost
   * this issue two wrong answers.
   *
   * A relay that is not in the pool contributes nothing rather than throwing:
   * this runs on a timer and must never be the reason a report is missed.
   */
  private librarySubs(): { total: number; pings: number; max: number } {
    let total = 0;
    let pings = 0;
    // The most on any ONE relay — the number RELAY_SUB_CAP bounds, and the one
    // that says from the log alone whether nos.lol and primal are refusing.
    let max = 0;
    for (const url of this.allRelays) {
      const open = this.pool.relayFor(url)?.openSubs;
      if (!open) continue;
      total += open.size;
      max = Math.max(max, open.size);
      for (const id of open.keys()) if (id.startsWith('forced-ping:')) pings += 1;
    }
    return { total, pings, max };
  }

  private memoryLine(): string {
    const mb = (n: number) => Math.round(n / 1024 / 1024);
    const m = process.memoryUsage();
    const lib = this.librarySubs();
    return `heap=${mb(m.heapUsed)}/${mb(m.heapTotal)}MB rss=${mb(process.memoryUsage.rss())}MB `
      + `ext=${mb(m.external)}MB subs=${this.subCount()} libsubs=${lib.total} `
      + `relaymax=${lib.max} pings=${lib.pings} seen=${this.seen.size}`;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * FNV-1a over the tracked pubkeys, without materialising the concatenation.
 * Only used to answer "did this set change?" — never as an identifier.
 *
 * ORDER-INSENSITIVE, and that is the whole point rather than a nicety.
 *
 * It used to fold the list sequentially, so the digest depended on the ORDER as
 * well as the membership. `trackedPubkeys` reads `order by seen_at desc`, and
 * `seen_at` bumps every time an already-tracked pubkey posts — so the order
 * churns constantly while the membership barely moves. Every 60-second tick
 * therefore saw a "changed" set and tore down all 30 tracked subscriptions
 * across every relay to rebuild the identical ones.
 *
 * Measured in production on 2026-09-03: 33 rebuilds in 39 minutes — one per
 * interval, exactly as if the comparison were not there — each pushing about
 * 4.6 MB of REQ payload (5,000 pubkeys x 3 filters x 5 relays). RSS climbed
 * 780 MB/hour with `subs` flat at 37 and 428 MB unaccounted for outside the V8
 * heap: the payload sitting in socket and TLS buffers, on relays that were not
 * draining it — primal refused 238 REQs in the same window. That is the leak in
 * #301, which OOMed the service at 2 GB and stopped it for three days.
 *
 * So each pubkey is hashed on its own and the results are combined with
 * operations that do not care about order. XOR alone would let a pair of equal
 * hashes cancel, so a wrapping sum is carried too — a swap that preserves the
 * XOR has to preserve the sum as well. The count stays in the string because it
 * is free and catches the case both accumulators miss.
 *
 * Membership changes are still caught, which is what the comparison is FOR: a
 * pubkey entering as another leaves keeps the count identical, and that was the
 * reason this is a digest rather than a length check.
 */
export function fingerprintOf(pubkeys: string[]): string {
  let xor = 0;
  let sum = 0;
  for (const pk of pubkeys) {
    let h = 0x811c9dc5;
    for (let i = 0; i < pk.length; i++) {
      h ^= pk.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    xor = (xor ^ h) >>> 0;
    sum = (sum + h) >>> 0;
  }
  return `${pubkeys.length}:${xor.toString(16)}:${sum.toString(16)}`;
}

function logErr(what: string) {
  return (e: unknown) => console.error(`[indexer] ${what} failed:`, e instanceof Error ? e.message : e);
}
