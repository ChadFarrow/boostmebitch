// A NIP-46 SESSION MUST STILL BE SUBSCRIBED ON EVERY RELAY IT PUBLISHES TO.
// Patched onto the pinned nostr-tools 2.19.4 `BunkerSigner`; pinned by
// `npm run check:relaysocket`, which drives the real library against local
// relays. See docs/signers.md ("One dropped relay lost every answer").
//
// THE FAULT (reproduced 2026-11-29, `e2e:claveentries` 3b, and in plain Node).
// `setupSubscription` opens ONE subscription across the session's relays, and
// `sendRequest` builds a new one only when `this.subCloser` is gone — which the
// library's `onclose` does only when EVERY relay of it has closed. So when one
// socket drops (an idle close, a Wi-Fi blip, iOS suspending a socket) and the
// other stays up, nothing subscribes on the dropped relay again. The next
// publish reconnects it through `ensureRelay`, so the request still REACHES the
// signer — but the answer comes back on a relay where this page no longer
// listens. Clave answers on relay.powr.build (its proxy keeps the primary
// subscription there, and the notification extension answers on the relay
// where it saw the request), so one powr.build drop lost every answer: the
// sign timed out at 30 s and the red dot came up over a signer that signed.
//
// THE FIX: before each request, subscribe again on exactly the relays whose
// relay object is gone or was replaced since the session subscription was made
// — never on a relay that still carries it. The library's own `onevent` is
// reused (captured when `setupSubscription` makes it), so its dispatcher, the
// `holdErrorsForResult` table under it and the `auth_url` path are untouched.
//
// WHY THIS SHAPE, and what each wrong one costs (the check replays them):
//   - `enableReconnect` on the pool: the reconnect waits a backoff, so the
//     FIRST request after a drop still loses its answer, and its connect-timeout
//     branch closes the subscriptions for good.
//   - closing the whole subscription and letting the library rebuild it: the
//     relay that stayed up loses its REQ for a moment, and an answer can land
//     in that gap.
//   - "re-subscribe when a relay has no open subscription": right after
//     `setupSubscription` the REQs are not registered yet (they wait for the
//     connect), so that test stacks a duplicate on every relay at start.
//   Relay OBJECT IDENTITY is the test: `SimplePool` deletes a relay from
//   `pool.relays` on every close path (`relay.onclose`), so the object that
//   carried the REQ is either still there or gone.
//
// A RELAY THAT IS DOWN costs one connect attempt per request, and it is the
// SAME attempt the publish makes: the subscribe creates the relay object
// synchronously, so `pool.publish`'s `ensureRelay` finds and shares it.
//
// IMPORT-FREE ON PURPOSE: the class and nostr-tools' `normalizeURL` are passed
// in, so the check loads this file under plain Node and patches the real
// library's class with it.

/** What a `pool.subscribe` returns. */
export type SubCloser = { close: (reason?: string) => void };

/** The part of `SimplePool` this touches. */
export type SessionPool = {
  relays: Map<string, unknown>;
  subscribe: (
    relays: string[],
    filter: object,
    params: { onevent?: (event: unknown) => void; [k: string]: unknown },
  ) => SubCloser;
};

/** The part of a `BunkerSigner` instance this touches. */
type SessionHost = {
  pool: SessionPool;
  isOpen?: boolean;
  subCloser?: SubCloser;
};

type Session = {
  pool: SessionPool;
  filter: object;
  onevent: (event: unknown) => void;
  /** normalized relay URL → the relay object that carries the session REQ. */
  carriers: Map<string, unknown>;
  /** normalized relay URL → the subscription THIS module made there. */
  extras: Map<string, SubCloser>;
};

const SESSIONS = new WeakMap<object, Session>();

function dropSession(host: object): void {
  const s = SESSIONS.get(host);
  if (!s) return;
  SESSIONS.delete(host);
  for (const closer of s.extras.values()) {
    try { closer.close(); } catch { /* a closed relay throws nothing we need */ }
  }
}

/**
 * Subscribe again on the session relays that lost the subscription. Returns the
 * normalized URLs it subscribed on (empty when every relay still carries it).
 * Exported for the check; `sendRequest` calls it before every request.
 */
export function resubscribeLostRelays(host: object): string[] {
  const s = SESSIONS.get(host);
  if (!s) return [];
  const lost: string[] = [];
  for (const [url, carrier] of s.carriers) {
    if (carrier !== undefined && s.pool.relays.get(url) === carrier) continue;
    lost.push(url);
  }
  for (const url of lost) {
    // At most one of ours per relay: the earlier one sits on a relay object
    // that is gone, so closing it frees nothing live.
    const old = s.extras.get(url);
    if (old) { try { old.close(); } catch { /* ignore */ } }
    s.extras.set(url, s.pool.subscribe([url], s.filter, { onevent: s.onevent }));
    // `ensureRelay` puts the new relay object in the map synchronously, before
    // its first await — so this is the object the REQ will ride.
    s.carriers.set(url, s.pool.relays.get(url));
  }
  return lost;
}

/** How many relays of this session carry the REQ through a subscription this
 *  module made. For the check. */
export function resubscribedRelayCount(host: object): number {
  return SESSIONS.get(host)?.extras.size ?? 0;
}

let installed = false;

/**
 * Patch `BunkerSigner.prototype` (nostr-tools 2.19.4, `nostr-tools/nip46`).
 * Idempotent. `normalizeURL` must be nostr-tools' own, so the keys match the
 * ones `SimplePool` stores relays under.
 */
export function installNip46Resubscribe(
  cls: { prototype: object },
  normalizeURL: (url: string) => string,
): void {
  if (installed) return;
  installed = true;
  const proto = cls.prototype as {
    setupSubscription: (this: SessionHost, params: unknown) => unknown;
    sendRequest: (this: SessionHost, method: string, params: string[]) => Promise<string>;
    close: (this: SessionHost) => Promise<void>;
  };
  const setup = proto.setupSubscription;
  const send = proto.sendRequest;
  const close = proto.close;

  proto.setupSubscription = function setupSubscription(this: SessionHost, params: unknown) {
    // A rebuild (every relay closed, `subCloser` gone) replaces the session:
    // our extras would stack on top of the library's new REQ.
    dropSession(this);
    const pool = this.pool;
    const own = Object.prototype.hasOwnProperty.call(pool, 'subscribe');
    const real = pool.subscribe;
    let seen: { relays: string[]; filter: object; onevent: (e: unknown) => void } | null = null;
    // The library's subscribe call is synchronous inside the original, so this
    // shadow lives for that one call and catches exactly its arguments.
    pool.subscribe = function subscribe(relays, filter, p) {
      const closer = real.call(pool, relays, filter, p);
      if (!seen && typeof p?.onevent === 'function') {
        seen = { relays: [...relays], filter, onevent: p.onevent };
      }
      return closer;
    };
    try {
      return setup.call(this, params);
    } finally {
      if (own) pool.subscribe = real;
      else delete (pool as { subscribe?: unknown }).subscribe;
      const got = seen as { relays: string[]; filter: object; onevent: (e: unknown) => void } | null;
      if (got) {
        const carriers = new Map<string, unknown>();
        for (const u of got.relays) {
          const url = normalizeURL(u);
          carriers.set(url, pool.relays.get(url));
        }
        SESSIONS.set(this, { pool, filter: got.filter, onevent: got.onevent, carriers, extras: new Map() });
      }
    }
  };

  proto.sendRequest = function sendRequest(this: SessionHost, method: string, params: string[]) {
    // With no `subCloser` the library rebuilds the whole subscription itself;
    // a closed signer rejects on its own. Only a live session is topped up.
    if (this.isOpen && this.subCloser) resubscribeLostRelays(this);
    return send.call(this, method, params);
  };

  proto.close = function closeSigner(this: SessionHost) {
    dropSession(this);
    return close.call(this);
  };
}
