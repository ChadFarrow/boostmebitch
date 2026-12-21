import { type Event, type EventTemplate, type Filter } from 'nostr-tools';
import { LIVE_STREAM_RELAYS } from './live-streams';
import { FEED_QUERY_MAX_WAIT_MS, newPool, QUERY_MAX_WAIT_MS } from './pool';
import { signAndPublish, type PublishedNote } from './publish';
import { mentionParts, type MentionNpub } from './mention-tags';
import { clientTag } from '../brand';

// NIP-53 live chat. Messages are kind:1311 events tagged with the stream's
// NIP-33 address: `a` = `30311:<pubkey>:<dTag>`. A NostrLiveStream's `id` is
// already `<pubkey>:<dTag>`, so the address is just `30311:${stream.id}`.
export function streamChatAddr(streamId: string): string {
  return `30311:${streamId}`;
}

/**
 * The re-sync backstop's first and longest wait. At a fixed 12 s, a quiet stream
 * page sent 84 REQs in three minutes over the six live relays and got 336 events
 * back, every one a repeat of what the subscriptions had pushed (2026-12-20,
 * `e2e:nostrperf`).
 *
 * BACKING OFF IS SAFE ONLY WHILE A SUBSCRIPTION IS OPEN. nostr-tools never opens
 * a dropped one again, so after one phone lock the re-sync used to be the only
 * thing that delivered the chat for the rest of the visit. That is why a dropped
 * subscription is opened again here, and why with none open the wait stays at
 * the minimum.
 */
export const RESYNC_MIN_MS = 12_000;
export const RESYNC_MAX_MS = 60_000;

/** The wait before the next re-sync. `stale` is any evidence against the
 *  subscriptions: a message they missed, one that dropped, or none open. */
export function nextResyncDelay(current: number, stale: boolean): number {
  if (stale) return RESYNC_MIN_MS;
  return Math.min(Math.max(current, RESYNC_MIN_MS) * 2, RESYNC_MAX_MS);
}

/**
 * Subscribe to a live stream's kind:1311 chat. Owns its own SimplePool (it stays
 * open for the returned unsubscribe's lifetime; withPool is request/response and
 * tears down too early). Three phases on the one pool:
 *  1. querySync the recent history in one batch — relays trickle stored events
 *     in slowly over a `subscribeMany`, so on reload you'd see only a handful;
 *     querySync waits up to maxWait and collects a complete snapshot.
 *  2. one subscription per relay from now on for live messages (instant updates
 *     when healthy). One that dropped, or never opened, is opened again at the
 *     next re-sync, with `since`.
 *  3. periodic + on-focus incremental re-sync — the persistent subscription goes
 *     stale when a device backgrounds or a relay socket drops, so new messages
 *     stop arriving and the chat diverges across devices / from other clients
 *     (Fountain etc.). A lightweight `since`-bounded re-query on the same open
 *     pool catches whatever the subscription missed. Its cadence BACKS OFF
 *     ({@link nextResyncDelay}): 12 s, then twice as long after each re-sync
 *     that found nothing new, up to 60 s. It is 12 s again when one finds a
 *     message the subscriptions missed, when an open subscription drops, and
 *     while none is open. A return to the tab, or to the network, re-syncs at
 *     once.
 * `onEvent` fires ONCE per event id: the three phases overlap by design (the
 * backfill and the subscription's `limit` return the same history, and every
 * re-sync re-reads its 30 s of slack from every relay), and the repeats stop
 * here. Sort is the caller's.
 */
export function subscribeLiveChat(
  streamId: string,
  onEvent: (e: Event) => void,
): () => void {
  const pool = newPool();
  const relays = LIVE_STREAM_RELAYS;
  // kind:1311 = chat messages, kind:9735 = zap receipts (boosts from Fountain /
  // zap.stream / any NIP-57 client) — both tagged with the stream's `a` address.
  const filter = { kinds: [1311, 9735], '#a': [streamChatAddr(streamId)] };
  let closed = false;
  let newest = 0; // created_at of the newest delivered message — bounds re-syncs
  // Every id already handed to `onEvent`: ids only, for as long as the chat is open.
  const seen = new Set<string>();

  /** Hand `e` on unless it was already; returns whether it was new. */
  const deliver = (e: Event): boolean => {
    if (closed || seen.has(e.id)) return false;
    seen.add(e.id);
    // Clamped: one message dated in the future would move `since` past every
    // honest one, and no catch-up read would find anything again.
    newest = Math.max(newest, Math.min(e.created_at, Math.floor(Date.now() / 1000)));
    onEvent(e);
    return true;
  };

  /** Where a catch-up read starts: 30 s of slack for a late or skewed clock. */
  const sinceNow = () => (newest ? newest - 30 : Math.floor(Date.now() / 1000) - 3600);

  // Phase 1 — complete backfill snapshot.
  pool
    .querySync(relays, { ...filter, limit: 200 }, { maxWait: FEED_QUERY_MAX_WAIT_MS })
    .then((events) => { for (const e of events) deliver(e); })
    .catch(() => { /* ignore — later phases still stream */ });

  // Phase 2 — live subscriptions, one per relay so that one can be opened again
  // alone. `subscribeMany` reports a close only when EVERY relay has closed.
  type Live = { open: boolean; close: () => void };
  const subs = new Map<string, Live>();
  const subscribe = (url: string, f: Filter) => {
    const live: Live = { open: false, close: () => {} };
    subs.set(url, live);
    // Current until it closes: the library fires its synthetic EOSE on a
    // subscription that has already closed.
    const current = () => !closed && subs.get(url) === live;
    pool
      .ensureRelay(url)
      .then((relay) => {
        if (!current()) return;
        const sub = relay.subscribe([f], {
          onevent: deliver,
          // Skips the signature check of a repeat. `seen` holds verified ids
          // only, so a forged event cannot keep the real one out.
          alreadyHaveEvent: (id) => seen.has(id),
          oneose: () => { if (current()) live.open = true; },
          onclose: () => {
            if (!current()) return;
            subs.delete(url);
            // One that was never open (refused, or a dead relay) is no news.
            if (live.open) onDrop();
          },
        });
        live.close = () => sub.close();
      })
      .catch(() => { if (current()) subs.delete(url); });
  };
  // Carries a limit so recent ones also paint fast.
  for (const url of relays) subscribe(url, { ...filter, limit: 100 });

  // Phase 3 — re-sync backstop. Returns whether it found a message the
  // subscription had not delivered.
  const pollOnce = async (): Promise<boolean> => {
    // Every other poller in the app gates on `document.hidden`
    // (lib/use-live-status-poll.ts is the house pattern); a backgrounded tab
    // otherwise keeps issuing a `querySync` across the live relays for as long
    // as it is open. The `visibilitychange` listener below does the catch-up
    // poll the moment the tab comes back.
    if (closed || (typeof document !== 'undefined' && document.hidden)) return false;
    try {
      const events = await pool.querySync(
        relays,
        { ...filter, since: sinceNow(), limit: 200 },
        { maxWait: QUERY_MAX_WAIT_MS },
      );
      let found = false;
      for (const e of events) if (deliver(e)) found = true;
      return found;
    } catch {
      return false;
    }
  };
  let delay = RESYNC_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One re-sync at a time: a return to the tab fires `visibilitychange` AND
  // `focus`, which used to be two identical queries to every relay.
  let polling = false;
  let dropped = false; // a subscription dropped since the last re-sync began
  const resync = async () => {
    if (polling || closed) return;
    polling = true;
    clearTimeout(timer);
    dropped = false;
    if (!document.hidden) {
      const since = sinceNow();
      for (const url of relays) if (!subs.has(url)) subscribe(url, { ...filter, since, limit: 100 });
    }
    let found = false;
    try { found = await pollOnce(); } finally { polling = false; }
    if (closed) return;
    const noneOpen = ![...subs.values()].some((l) => l.open);
    delay = nextResyncDelay(delay, found || dropped || noneOpen);
    timer = setTimeout(resync, delay);
  };
  timer = setTimeout(resync, delay);
  function onDrop() {
    dropped = true;
    // Bring a long wait forward, and leave a short one alone: a relay that
    // keeps dropping must not push the re-sync back each time.
    if (polling || delay === RESYNC_MIN_MS) return;
    delay = RESYNC_MIN_MS;
    clearTimeout(timer);
    timer = setTimeout(resync, delay);
  }
  // What the last re-syncs said about the subscriptions no longer counts after
  // a sleep or a network change.
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    delay = RESYNC_MIN_MS;
    void resync();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  window.addEventListener('online', onVisible);

  return () => {
    closed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
    window.removeEventListener('online', onVisible);
    for (const l of subs.values()) try { l.close(); } catch { /* already closed */ }
    try { pool.close(relays); } catch { /* ignore */ }
  };
}

/**
 * Publish a kind:1311 live chat message to the stream. Interoperates with
 * zap.stream and other NIP-53 clients. Returns the signed event so the caller
 * can append it optimistically (publish relays may not echo it back quickly).
 *
 * `mentions` are the people the sender picked with `@` in `<MessageInput>`.
 * They reach the event two ways and both are needed: `nostr:npub…` in the body
 * where the sender typed the name, which is what every client renders, and a
 * `p` tag, which is the only thing that puts the message in the mentioned
 * person's notifications. A body reference with no `p` tag reads correctly to
 * everybody except the one person it names.
 *
 * `selfSigned` is TRUE here, and it is a fact about this function rather than
 * an assumption: `signAndPublish` reads `activeNostr()` and throws without a
 * signer, and there is no site-signed path for kind:1311 — `<LiveChat>` renders
 * the composer only when `identity` is set, and the boost modal's chat fallback
 * is gated on the same. **A site-signed chat message would have to answer that
 * question differently on the day it is added.**
 *
 * The `a` root tag stays FIRST. NIP-53 addresses the message to the stream with
 * it, and appending the `p` tags and the `client` tag after it leaves that shape
 * untouched for every other client reading the room.
 *
 * The NIP-89 `client` tag is the same one a reply, a quote and a boost note
 * carry, from `clientTag` (`lib/brand.ts`) and never a literal. A chat message
 * is user-authored public prose like any of those, and this is the one
 * publisher of it that went without: a reader printing "via …" under the boost
 * note and nothing under the message the same person typed into the room is the
 * drift that rule exists to stop. What any particular client renders is its own
 * business and is not asserted here — an ignored tag costs nothing.
 *
 * `relays` defaults to `LIVE_STREAM_RELAYS` and no app caller passes it. It
 * exists so `e2e:mentions` can drive this function against the local relay: a
 * publisher that takes no `relays` argument cannot be exercised without putting
 * test events on the public set permanently, which is why that script already
 * SKIPS the one section whose publisher has none. A default rather than a
 * required argument, so no caller can quietly publish a chat message somewhere
 * the room is not reading.
 */
export async function publishLiveChat(
  streamId: string,
  content: string,
  mentions?: readonly MentionNpub[],
  relays: string[] = LIVE_STREAM_RELAYS,
): Promise<PublishedNote> {
  const { content: body, pTags } = mentionParts(content, mentions, true);
  const template: EventTemplate = {
    kind: 1311,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['a', streamChatAddr(streamId), '', 'root'], ...pTags, clientTag()],
    content: body,
  };
  return signAndPublish(template, relays);
}
