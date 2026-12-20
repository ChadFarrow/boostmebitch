import { type Event, type EventTemplate } from 'nostr-tools';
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
 * The re-sync backstop's first and longest wait. Measured on a quiet stream page
 * (2026-12-20, `e2e:nostrperf`): at a fixed 12 s the backstop sent 84 REQs in
 * three minutes across the six live relays and received 336 events, every one a
 * repeat of what the subscription had already delivered. The poll exists for a
 * subscription that went stale, and a re-sync that finds nothing new is the
 * evidence that it has not; one that finds a missed message is the evidence
 * that it has, and puts the cadence back to the minimum.
 *
 * The cost is bounded: with every relay's subscription dead at once, a message
 * shows at most RESYNC_MAX_MS late instead of RESYNC_MIN_MS. One dead relay of
 * six costs nothing, because the other five still push it. The case that kills
 * them all together — the device sleeping — is the `visibilitychange`/focus
 * re-sync, which does not wait for the timer.
 */
export const RESYNC_MIN_MS = 12_000;
export const RESYNC_MAX_MS = 60_000;

/** The wait before the next re-sync, after one that did (or did not) find a
 *  message the subscription had missed. */
export function nextResyncDelay(current: number, foundMissed: boolean): number {
  if (foundMissed) return RESYNC_MIN_MS;
  return Math.min(Math.max(current, RESYNC_MIN_MS) * 2, RESYNC_MAX_MS);
}

/**
 * Subscribe to a live stream's kind:1311 chat. Owns its own SimplePool (it stays
 * open for the returned unsubscribe's lifetime; withPool is request/response and
 * tears down too early). Three phases on the one pool:
 *  1. querySync the recent history in one batch — relays trickle stored events
 *     in slowly over a `subscribeMany`, so on reload you'd see only a handful;
 *     querySync waits up to maxWait and collects a complete snapshot.
 *  2. subscribeMany from now on for live messages (instant updates when healthy).
 *  3. periodic + on-focus incremental re-sync — the persistent subscription goes
 *     stale when a device backgrounds or a relay socket drops, so new messages
 *     stop arriving and the chat diverges across devices / from other clients
 *     (Fountain etc.). A lightweight `since`-bounded re-query on the same open
 *     pool catches whatever the subscription missed. Its cadence BACKS OFF
 *     ({@link nextResyncDelay}): 12 s, then twice as long after each re-sync
 *     that found nothing new, up to 60 s, and 12 s again the moment one finds a
 *     message the subscription missed. A return to the tab re-syncs at once.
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
  let sub: { close: () => void } | undefined;
  let newest = 0; // created_at of the newest delivered message — bounds re-syncs
  // Every id already handed to `onEvent`. It grows with the room, as the
  // caller's message list does, and is dropped with the subscription.
  const seen = new Set<string>();

  /** Hand `e` on unless it was already; returns whether it was new. */
  const deliver = (e: Event): boolean => {
    if (closed || seen.has(e.id)) return false;
    seen.add(e.id);
    if (e.created_at > newest) newest = e.created_at;
    onEvent(e);
    return true;
  };

  // Phase 1 — complete backfill snapshot.
  pool
    .querySync(relays, { ...filter, limit: 200 }, { maxWait: FEED_QUERY_MAX_WAIT_MS })
    .then((events) => { for (const e of events) deliver(e); })
    .catch(() => { /* ignore — later phases still stream */ });

  // Phase 2 — live subscription (carries a limit so recent ones also paint fast).
  try {
    sub = pool.subscribeMany(relays, { ...filter, limit: 100 }, { onevent: deliver });
  } catch {
    // A malformed relay URL makes nostr-tools throw synchronously; the relay set
    // is sanitized, but if one slips through we just rely on the re-sync below.
  }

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
      const since = newest ? newest - 30 : Math.floor(Date.now() / 1000) - 3600;
      const events = await pool.querySync(
        relays,
        { ...filter, since, limit: 200 },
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
  const resync = async () => {
    if (polling || closed) return;
    polling = true;
    clearTimeout(timer);
    let found = false;
    try { found = await pollOnce(); } finally { polling = false; }
    if (closed) return;
    delay = nextResyncDelay(delay, found);
    timer = setTimeout(resync, delay);
  };
  timer = setTimeout(resync, delay);
  const onVisible = () => { if (document.visibilityState === 'visible') void resync(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);

  return () => {
    closed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
    try { sub?.close(); } catch { /* already closed */ }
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
