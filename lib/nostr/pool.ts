import { SimplePool } from 'nostr-tools';
import { OWN_RELAY } from '../beta';
import { storage } from '../storage';
import { bare } from './boost-relay';
import { installRelaySocketFix } from './relay-socket';

// Wall-time bounds on `pool.querySync`. Without these, a relay that never
// sends EOSE keeps the subscription open indefinitely, the pool can't close,
// and the browser tab keeps showing the loading spinner.
//
// QUERY_MAX_WAIT_MS — single-author / single-event / replaceable-event
// lookups (kind:0, kind:10000, kind:10002, NIP-78 app data (favorites + backups), viewer
// reposts). These EOSE quickly because the relay scans by `authors` index;
// 4s is comfortably above the typical sub-second response.
//
// FEED_QUERY_MAX_WAIT_MS — broad lookups that scan many events across many
// relays (the global / per-podcast feed kind:1 queries, the reply-tree BFS,
// profile bulk fetches, quoted-event resolution). These need more breathing
// room or the result is incomplete and the cached version (which had a
// successful prior load) gets replaced with a smaller set on revisit.
export const QUERY_MAX_WAIT_MS = 4000;
export const FEED_QUERY_MAX_WAIT_MS = 8000;

// Quiet-period early-resolve for broad feed scans. Once events have started
// arriving, if none of the live relays sends a new one for this long, the scan
// resolves rather than waiting out FEED_QUERY_MAX_WAIT_MS for a connected-but-
// stalled relay that never sends EOSE. Generous enough not to truncate normal
// trickle from a slow-but-healthy relay; far under the hard ceiling. Paired
// with warmRelays (relay-health.ts), which has already dropped dead relays, so
// the remaining set should go quiet quickly when genuinely done.
export const FEED_QUIET_MS = 2500;

// A single long-lived pool reused across every read query and publish. Relay
// WebSockets live inside the pool keyed by URL, so a second query to the same
// relay rides the already-open socket instead of paying a fresh TLS+WS
// handshake — the dominant, variable latency on flaky networks. (This is
// nostr-tools' intended usage: a SimplePool is built once and kept; it
// reconnects dropped relays on the next query on its own.) Lazily constructed
// so importing this module during SSR doesn't build a pool the server never
// uses.
let sharedPool: SimplePool | null = null;
function getSharedPool(): SimplePool {
  if (!sharedPool) {
    sharedPool = newPool();
    if (OWN_RELAY) openOwnFirst(sharedPool, OWN_RELAY);
  }
  return sharedPool;
}

/**
 * How long a connect to the app's own relay may take. Chrome holds each new socket of a tab back
 * by up to 5 s when many of its sockets failed (16 failed: the next one opened after 1.7 to 4.8 s,
 * measured 2026-12-31), and in an outage of the other relays they all do. nostr-tools gives up
 * after 4.4 s, so the one relay that works was the one that no read and no send reached.
 */
const OWN_CONNECT_MS = 7000;

/** The app's own relay gets the first socket of a page, before any other can fail, and that time. */
function openOwnFirst(pool: SimplePool, own: string): void {
  const ensure = pool.ensureRelay.bind(pool);
  pool.ensureRelay = (url, params) => ensure(url, bare(url) === own ? { ...params, connectionTimeout: OWN_CONNECT_MS } : params);
  // A person's own list of relays sends it nothing and asks it nothing (own-relay.ts).
  if (!storage.relays.get()) void pool.ensureRelay(own).catch(() => { /* a read or a send asks again */ });
}

/**
 * Build a pool. **Never `new SimplePool()` directly** — this is the one place
 * that installs the leaked-socket fix (`relay-socket.ts`), and the pinned
 * nostr-tools drops a WebSocket stuck in CONNECTING on every failed relay
 * connect. A pool built the raw way looks identical and quietly spends the
 * tab's WebSocket budget until sockets stop opening at all.
 *
 * The install is a prototype patch, so one call covers every pool in the tab.
 * Routing every construction site through here anyway is what keeps that true
 * when another is added: the shared pool here, the live-chat pool, and the
 * three short-lived NIP-46 pools in
 * `bunker.ts` — which need it most, since a
 * `nostrconnect://` pairing waits out its whole window against relays a phone
 * may never reach.
 */
export function newPool(): SimplePool {
  installRelaySocketFix();
  return new SimplePool();
}

// Runs `fn` against the shared pool. Used for every kind:0 / 10002 / 30078
// query and every publish. Deliberately does NOT close the pool's relays
// afterwards — that's what the old create-per-query version did, throwing away
// every warm connection on each call. The only sockets still torn down are the
// one-off extras opened by `withExtraRelays`, which bounds the persistent set
// to the relays we actually want to keep warm. `relays` is now unused here
// (callers pass their own relay list to querySync/subscribeMany inside `fn`),
// but the signature is kept so callers read unchanged.
export async function withPool<T>(
  _relays: string[],
  fn: (pool: SimplePool) => Promise<T>,
): Promise<T> {
  return fn(getSharedPool());
}

/**
 * A pool of its own for `fn`, closed after it: for relays that the event of a stranger names. In the
 * shared pool they stay open, and `withExtraRelays` closes one there under another read that uses it
 * at the same moment, which then counts it as a relay that was never there.
 */
export async function withOneUsePool<T>(relays: string[], fn: (pool: SimplePool) => Promise<T>): Promise<T> {
  const pool = newPool();
  try {
    return await fn(pool);
  } finally {
    try { pool.close(relays); } catch { /* one of them is gone already */ }
  }
}

/**
 * Run `fn` with the union of `baseRelays` + `extraRelays` (deduped),
 * closing only the newly-opened extras when done. Use inside a `withPool`
 * scope when a sub-query needs extra relays beyond the outer base set. The
 * shared pool is never closed, so these one-off extras (quote-ref hints,
 * other authors' write relays, nevent hints) MUST be torn down here or they
 * accumulate open sockets for the life of the tab — closing them keeps the
 * persistent connection set bounded to the relays we actually reuse. Close
 * errors are swallowed since extras going down mid-query is a normal
 * condition we never want to propagate.
 *
 * That teardown only actually reclaims a DEAD extra because of the fix in
 * `relay-socket.ts`: the pinned nostr-tools guards its own `close()` on
 * `readyState === OPEN`, so for a relay that never finished connecting — the
 * case this list is most likely to contain, since these are feed-supplied
 * hints — `pool.close()` is a no-op. See docs/nostr.md.
 *
 * A hint that names `OWN_RELAY` is left out: the reads ask it beside the list
 * (own-relay.ts), and the teardown here would close its socket under them.
 */
export async function withExtraRelays<T>(
  pool: SimplePool,
  baseRelays: string[],
  extraRelays: string[],
  fn: (relays: string[]) => Promise<T>,
): Promise<T> {
  const baseSet = new Set(baseRelays);
  const merged = [...baseRelays];
  const opened: string[] = [];
  for (const r of extraRelays) {
    if (!baseSet.has(r) && !(OWN_RELAY && bare(r) === OWN_RELAY)) {
      merged.push(r);
      opened.push(r);
    }
  }
  try {
    return await fn(merged);
  } finally {
    if (opened.length) {
      try { pool.close(opened); } catch { /* ignore */ }
    }
  }
}
