import { nip19, type Event, type Filter } from 'nostr-tools';
import { withPool, FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS } from './pool';
import { collectEventsByAuthors, collectEventsDetailed } from './event-queries';
import { DEFAULT_RELAYS, sanitizeRelays } from './relays';
import { readIsTrustworthy } from './read-trust';
import { fetchProfileDetailed } from './profile';
import { storage } from '../storage';
import { fnvHash, isHlsUrl } from '../util';
import { keepNewestVersions } from './live-versions';
import type { Episode, Podcast, ValueBlock, ValueRecipient } from '../types';
import type { ProfileMetadata } from './auth';

// A live stream's id is its NIP-33 replaceable address tail: `<pubkey>:<dTag>`.
// These helpers centralize building/parsing it (also carried as Episode.guid).
export function streamIdOf(pubkey: string, dTag: string): string {
  return `${pubkey}:${dTag}`;
}
export function parseStreamId(id: string): { pubkey: string; dTag: string } | null {
  const i = id.indexOf(':');
  if (i !== 64) return null; // pubkey is exactly 64 hex chars
  return { pubkey: id.slice(0, i), dTag: id.slice(i + 1) };
}
export function isLiveStreamId(s: string | undefined | null): boolean {
  return !!s && /^[0-9a-f]{64}:/.test(s);
}

/**
 * The stream's actual host. NIP-53 lets a streaming provider (Shosho,
 * zap.stream, …) publish the kind:30311 event under the PLATFORM's key and tag
 * the real host as a `p` participant with role "host" — so `event.pubkey` is
 * not always the person on camera. Prefer the first host-role participant;
 * fall back to the event author (self-published streams).
 */
export function streamHostPubkey(stream: NostrLiveStream): string {
  const host = stream.participants.find((p) => p.role.toLowerCase() === 'host');
  return host?.pubkey ?? stream.pubkey;
}

/**
 * The SHARE link for a Nostr broadcast: the PERMANENT per-host `/live/<npub>`,
 * never the per-broadcast `/stream/<naddr>`, so one URL stays valid across
 * broadcasts (each gets a fresh dTag). `hostPubkey` must be the HOST's
 * (`streamHostPubkey`, `Episode.liveHostPubkey`), never the event author: a
 * platform-published stream is authored by the PLATFORM's key, and
 * `/live/<platform npub>` resolves to whatever that platform streams next.
 *
 * One builder for the fullscreen player's chat pane and the `/live` card, so
 * the two cannot hand out different links for one show. `null` on the server
 * and for a key that does not encode — `<CopyLinkButton>` renders nothing then.
 */
export function liveHostShareUrl(hostPubkey: string | undefined): string | null {
  if (!hostPubkey || typeof window === 'undefined') return null;
  try {
    return `${window.location.origin}/live/${nip19.npubEncode(hostPubkey)}`;
  } catch {
    return null;
  }
}

export interface NostrLiveStream {
  /** NIP-33 replaceable address: `${pubkey}:${dTag}` */
  id: string;
  eventId: string;
  dTag: string;
  pubkey: string;
  npub: string;
  title: string;
  summary?: string;
  image?: string;
  /** The playable `streaming` tag URL — see `pickStreamUrl`. */
  streamUrl?: string;
  status: 'live' | 'planned' | 'ended';
  /** Scheduled/actual start, unix seconds. */
  startsAt?: number;
  endsAt?: number;
  /** `p` tag participants with their declared role. */
  participants: Array<{ pubkey: string; role: string }>;
  hashtags: string[];
  /** NIP-53 `zap` split tags: pubkeys + relative weights for V4V. */
  zapWeights: Array<{ pubkey: string; relay?: string; weight: number }>;
  currentViewers?: number;
  rawEvent: Event;
}

// Union of DEFAULT_RELAYS and a few extras known to carry kind:30311 events
// (e.g. zap.stream publishes to these). Also the relays a live room's chat is
// READ from and WRITTEN to (`publishLiveChat`, the live-stream boost's
// kind:1311), so a relay goes here only when we mean to publish to it.
export const LIVE_STREAM_RELAYS = sanitizeRelays([
  ...DEFAULT_RELAYS,
  'wss://relay.zap.stream',
  'wss://nostr.wine',
]);

/**
 * Relays that are asked for kind:30311 ANNOUNCEMENTS and nothing else: never a
 * chat line, a profile, a boost note or any other write.
 *
 * `wss://relay.wavlake.com`: Wavlake's own live streams (a platform key, the
 * artist p-tagged as `Host`) name only this relay and reach none of the others
 * (measured 2026-12-19, its "Testing Live Streams" broadcast). Read-only
 * because Wavlake is still building this, and a chat line or a boost note from
 * here is not something it asked to receive. The relay also carries other
 * platforms' announcements, old ones still marked `live` among them —
 * `shapeLiveStreams`' freshness rule and `keepNewestVersions` keep those off.
 *
 * **Each read asks these SEPARATELY, never in one union with the others.** A
 * relay that takes the socket and never answers held the union to its deadline:
 * measured in a browser against local relays, +2.5 s on the /live list (the
 * quiet timer) and +8 s on every `/live/<npub>`, also for hosts who have
 * nothing to do with Wavlake. Read by the three kind:30311 reads only, each
 * beside its main read: `fetchNostrLiveEvents` takes what it holds when the
 * main read is done and never waits; `fetchLiveStreamByAddr` and
 * `fetchLatestStreamByPubkey` wait at most `ANNOUNCEMENT_ONLY_WAIT_MS`.
 */
const LIVE_ANNOUNCEMENT_ONLY_RELAYS = ['wss://relay.wavlake.com'];

/** How long a deep-link read waits for `LIVE_ANNOUNCEMENT_ONLY_RELAYS`. On
 *  2026-12-20 relay.wavlake.com connected in 0.25 s and sent EOSE at 0.4 s, so
 *  this only bounds one that connects and then says nothing. */
const ANNOUNCEMENT_ONLY_WAIT_MS = 2500;

const hostOf = (url: string): string => {
  try { return new URL(url).host.toLowerCase(); } catch { return url; }
};

/** The announcement-only relays that `relays` does not already ask. A link
 *  whose hints name one waits for it like any other relay, with the full
 *  window: the link says the event lives there. */
function announcementOnlyBeside(relays: string[]): string[] {
  const asked = new Set(relays.map(hostOf));
  return LIVE_ANNOUNCEMENT_ONLY_RELAYS.filter((r) => !asked.has(hostOf(r)));
}

// A `live`-tagged event whose newest version is older than this is treated as a
// stale/ended broadcast and dropped (streams that ended without an `ended`
// status update). Generous enough not to hide a real stream whose client
// updates the event infrequently.
const LIVE_FRESH_SECS = 2 * 3600;

/**
 * One `streaming` value that is EXACTLY one URL written twice, repaired to the
 * single URL. Any other value is returned untouched.
 *
 * Measured live on Bowl After Bowl's `Bowls With Buds ft. Sir Libre`, whose one
 * `streaming` tag read
 * `https://owncast.bowlafterbowl.com/hls/stream.m3u8https://owncast.bowlafterbowl.com/hls/stream.m3u8`
 * — the host pasted the URL twice into whatever publishes the event, and the
 * same host's previous 19 broadcasts all carried the single form. The doubled
 * value still ENDS in `.m3u8`, so `isHlsUrl` accepts it and `pickStreamUrl`
 * hands it over as the best candidate: the page opened, the badge said LIVE,
 * and hls.js loaded a 301 into a 404. Nothing on screen could distinguish that
 * from a host who was not broadcasting.
 *
 * The test is that the two halves are IDENTICAL, and that is the whole reason
 * this is safe to do to somebody else's event. A URL legitimately carrying
 * another URL — `https://cdn.example/play?src=https://origin.example/s.m3u8`,
 * a shape every HLS proxy on the planet emits — splits into two halves that
 * differ, so it is left alone. Never loosen this to "truncate at the second
 * scheme": that reads as the same repair and silently breaks every proxied
 * stream. A URL written three times fails the equality test too, and that is
 * correct — this repairs the one mistake it can prove, not every mistake.
 *
 * Deliberately NOT a general sanitizer, and deliberately not applied anywhere
 * a payee is chosen. It only decides which bytes the media element fetches.
 */
function undoubleStreamUrl(u: string): string {
  const scheme = /^https?:\/\//i.exec(u);
  if (!scheme) return u;
  // Start the search PAST the first scheme, or it matches itself at index 0.
  const at = u.slice(scheme[0].length).search(/https?:\/\//i);
  if (at < 0) return u;
  const cut = scheme[0].length + at;
  return u.slice(0, cut) === u.slice(cut) ? u.slice(0, cut) : u;
}

/**
 * The `streaming` tag a BROWSER can actually play.
 *
 * NIP-53 permits several `streaming` tags on one kind:30311 and says nothing
 * about their order, so publishers list what they have: an HLS playlist beside
 * an RTMP ingest/egress URL, sometimes a WHEP endpoint. We took `tags.find`,
 * which is whichever the host happened to write first — and when that was the
 * RTMP one the page did everything right except make a sound. `streamUrl` was
 * truthy, so `/live/<npub>` opened the player, `<video>` got a URL no browser
 * has ever been able to load, and the only signal was an `error` event.
 *
 * Order: HLS (hls.js, or native on Safari), then any other http(s) URL (a plain
 * progressive/icecast stream, which the media element can try), then the first
 * tag whatever it is. That last arm is deliberate rather than a `undefined`: it
 * preserves the old behaviour for an event carrying only an unplayable URL, so
 * the failure keeps surfacing as the player's own error instead of becoming
 * "this host isn't live right now" — which is a claim about the host, and false.
 */
export function pickStreamUrl(tags: string[][]): string | undefined {
  const urls = tags
    .filter((t) => t[0] === 'streaming' && typeof t[1] === 'string' && t[1].trim() !== '')
    // Repair BEFORE the tests below, not after: a doubled URL that does not end
    // in `.m3u8` would otherwise lose the HLS classification its repaired form
    // deserves, and the order below is the only thing choosing between tags.
    .map((t) => undoubleStreamUrl(t[1]));
  if (!urls.length) return undefined;
  return (
    urls.find((u) => isHlsUrl(u)) ??
    urls.find((u) => /^https?:\/\//i.test(u)) ??
    urls[0]
  );
}

function parseNostrLiveStream(event: Event): NostrLiveStream {
  const getTag = (name: string) => event.tags.find((t) => t[0] === name)?.[1];
  const getAllTags = (name: string) =>
    event.tags.filter((t) => t[0] === name).map((t) => t[1]).filter(Boolean) as string[];
  /**
   * The first of these tags carrying an actual value.
   *
   * `getTag(a) ?? getTag(b)` is wrong for every pair below, because `??` only
   * falls through on `undefined`: a publisher that writes `["image", ""]` — and
   * they do, the tag is emitted from a template whether or not a thumbnail
   * exists yet — hands the caller an empty string, which SATISFIES the fallback
   * and takes `thumb` out of play. `<PodcastCover>` then has one dead slot and
   * one it was never given, so the card renders no picture and nothing anywhere
   * says why. Only for tags where empty means absent; `d` is deliberately not
   * one of them, since `d: ""` is a real NIP-33 address that `streamAddrOf`
   * must keep agreeing with.
   */
  const firstTagValue = (...names: string[]): string | undefined => {
    for (const name of names) {
      const v = getTag(name)?.trim();
      if (v) return v;
    }
    return undefined;
  };

  const dTag = getTag('d') ?? event.id;
  const rawStatus = getTag('status') ?? '';
  const status: NostrLiveStream['status'] =
    rawStatus === 'live' ? 'live' : rawStatus === 'planned' ? 'planned' : 'ended';

  let npub = '';
  try { npub = nip19.npubEncode(event.pubkey); } catch { /* ignore */ }

  // NIP-53 zap splits: ["zap", "<pubkey>", "<relay>", "<weight>"]. Default a
  // missing/garbage weight to 1, but preserve an explicit 0 (host opted this
  // participant out) — `parseFloat(...) || 1` would wrongly turn 0 into 1.
  const zapWeights = event.tags
    .filter((t) => t[0] === 'zap' && typeof t[1] === 'string' && t[1].length === 64)
    .map((t) => {
      const w = parseFloat(t[3] ?? '1');
      return {
        pubkey: t[1],
        relay: t[2] || undefined,
        weight: Number.isFinite(w) ? w : 1,
      };
    });

  return {
    id: streamIdOf(event.pubkey, dTag),
    eventId: event.id,
    dTag,
    pubkey: event.pubkey,
    npub,
    title: firstTagValue('title') ?? 'Untitled Stream',
    summary: firstTagValue('summary', 'about'),
    image: firstTagValue('image', 'thumb'),
    streamUrl: pickStreamUrl(event.tags),
    status,
    startsAt: getTag('starts') ? parseInt(getTag('starts')!, 10) : undefined,
    endsAt: getTag('ends') ? parseInt(getTag('ends')!, 10) : undefined,
    participants: event.tags
      .filter((t) => t[0] === 'p' && typeof t[1] === 'string' && t[1].length === 64)
      .map((t) => ({ pubkey: t[1], role: t[3] ?? 'participant' })),
    hashtags: getAllTags('t'),
    zapWeights,
    currentViewers: getTag('current_participants')
      ? parseInt(getTag('current_participants')!, 10)
      : undefined,
    rawEvent: event,
  };
}

/**
 * Fetch every NIP-53 kind:30311 VERSION the relays hold in the window — `ended`
 * ones included — as raw events, NOT shaped.
 *
 * Unshaped on purpose: `<NostrLiveStreams>` unions this with the read index by
 * address before it shapes (`keepNewestVersions`), and an `ended` version is
 * the one thing that can take a broadcast the index still serves as `live` off
 * the air. Shaping here dropped exactly that version, and a restarted stream
 * showed twice. Callers that want rows run `shapeLiveStreams` on the result.
 */
export async function fetchNostrLiveEvents(opts?: {
  limit?: number;
}): Promise<Event[]> {
  const { limit = 200 } = opts ?? {};

  const collect = (relays: string[]) => withPool(relays, async (pool) => {
    try {
      // Quiet-timer backstop, NOT `pool.querySync`. This runs on the homepage
      // beside the global feed, on the same shared pool, and it repolls every
      // 60s — so it is the one live-stream query where a stalled relay is paid
      // over and over. querySync resolves only at aggregate EOSE: measured on
      // 2026-08-25, this query took 7027ms with `relay.nostr.band` in the set
      // and 1682ms without it, for the same 229 events.
      //
      // Deliberately NOT applied to `fetchLiveStreamByAddr` /
      // `fetchLatestStreamByPubkey` below. Those back a deep link that must
      // find one specific event, often held only by a slow host relay, and
      // their own comments say completeness beats the early resolve. The quiet
      // timer would arm on some OTHER stream's event and cut the slow relay
      // off — turning a valid link into "stream not found". A missing row in
      // this list is a gap; a missing row there is a dead link.
      const { events } = await collectEventsByAuthors(
        pool,
        relays,
        {
          kinds: [30311],
          // 7-day window catches planned streams scheduled ahead-of-time
          // without pulling stale ended broadcasts from months ago
          since: Math.floor(Date.now() / 1000) - 7 * 86400,
          limit,
        },
        [],
        FEED_QUERY_MAX_WAIT_MS,
        FEED_QUIET_MS,
      );

      return events;
    } catch {
      return [];
    }
  });

  // The announcement-only relays are their own read, and THIS ONE NEVER WAITS
  // FOR IT (see LIVE_ANNOUNCEMENT_ONLY_RELAYS): what it holds when the main
  // read is done goes in; a late answer is left for the next poll, 60 s on, on
  // a socket that is warm by then. relay.wavlake.com answered in 0.4 s against
  // the main read's ~1.7 s, so in practice it is always in.
  let extra: Event[] = [];
  void collect(LIVE_ANNOUNCEMENT_ONLY_RELAYS).then((events) => { extra = events; });
  const main = await collect(LIVE_STREAM_RELAYS);
  return [...main, ...extra];
}

// `streamAddrOf` lives in the import-free leaf beside the merge that keys on it.
export { streamAddrOf } from './live-versions';

/**
 * Raw kind:30311 events → the rows the homepage renders.
 *
 * Extracted so the relay path and the read index cannot disagree about which
 * broadcast is current or which one is over. The two arrive from different
 * places and they overlap, so a second copy of this would not fail loudly — it
 * would show the same show twice, or show an ended one, depending on which
 * source happened to answer first.
 */
export function shapeLiveStreams(events: Event[]): NostrLiveStream[] {
  // Deduplicate replaceable events: keep the newest version per NIP-33 address,
  // BEFORE the status filter below — see `keepNewestVersions`.
  const byAddr = keepNewestVersions(new Map<string, Event>(), events);

  // A genuinely-live kind:30311 event is re-published periodically while
  // broadcasting (zap.stream et al. bump `current_participants` ~every
  // minute), so an active stream always has a fresh `created_at`. When a
  // stream ends, most clients never publish the `ended` status — they just
  // stop updating — so a stale event tagged `live` is almost certainly a
  // dead broadcast. Require live events to have been updated recently;
  // planned streams are exempt (their event is set once, ahead of time).
  const liveFreshAfter = Math.floor(Date.now() / 1000) - LIVE_FRESH_SECS;

  return Array.from(byAddr.values())
    .map(parseNostrLiveStream)
    .filter((s) =>
      s.status === 'planned' ||
      (s.status === 'live' && s.rawEvent.created_at >= liveFreshAfter),
    )
    .sort((a, b) => {
      // Upcoming (planned) first, then live. Within a group, newest first.
      if (a.status !== b.status) return a.status === 'planned' ? -1 : 1;
      return (b.startsAt ?? 0) - (a.startsAt ?? 0);
    });
}

/**
 * Encode a stream's NIP-33 address as a shareable `naddr` (kind:30311 +
 * pubkey + d-tag + a couple of relay hints) for deep-link URLs.
 */
export function streamNaddr(pubkey: string, dTag: string): string {
  return nip19.naddrEncode({
    kind: 30311,
    pubkey,
    identifier: dTag,
    // Lead with the stream-specific relays (zap.stream, fountain) — a stream's
    // event often lives ONLY on its host's relay, so generic defaults aren't
    // enough relay hints for other clients to resolve the naddr.
    relays: ['wss://relay.zap.stream', 'wss://relay.fountain.fm', 'wss://nos.lol'],
  });
}

/**
 * Fetch a single kind:30311 stream by its NIP-33 address (used by the
 * `?stream=<naddr>` deep-link). No status/freshness filter — opens exactly what
 * was shared. Returns the newest matching event, or null if none is found.
 */
export async function fetchLiveStreamByAddr(
  pubkey: string,
  dTag: string,
  relayHints: string[] = [],
): Promise<NostrLiveStream | null> {
  const relays = sanitizeRelays([...relayHints, ...LIVE_STREAM_RELAYS]).slice(0, 20);
  const beside = announcementOnlyBeside(relays);
  // Use querySync (waits for all relays to EOSE or maxWait), NOT fetchLatestEvent
  // — a stream's event often lives ONLY on a slow host relay (e.g. fountain.fm),
  // and fetchLatestEvent resolves as soon as the fast empty relays EOSE, giving
  // up before the slow one delivers → "stream not found" on a valid link. A
  // deep-link MUST find the event, so completeness beats the early-resolve.
  return withPool(relays, async (pool) => {
    try {
      // Query by AUTHOR only (no `#d` tag filter) and match the d-tag
      // client-side. Some relays — notably fountain.fm, which is often the only
      // relay carrying a stream's event — don't honor the `#d` tag filter
      // reliably in-browser, so the filtered query came back empty and the
      // deep-link said "not found" even though the main-page list (a broad,
      // unfiltered query) found the same stream. A host has few streams, so
      // fetching all and filtering is cheap.
      const filter = { kinds: [30311], authors: [pubkey], limit: 30 };
      // The announcement-only relays beside it, with their own short window
      // (see LIVE_ANNOUNCEMENT_ONLY_RELAYS). A failure there is not this read's.
      const [main, extra] = await Promise.all([
        pool.querySync(relays, filter, { maxWait: FEED_QUERY_MAX_WAIT_MS }),
        beside.length
          ? pool.querySync(beside, filter, { maxWait: ANNOUNCEMENT_ONLY_WAIT_MS }).catch(() => [] as Event[])
          : ([] as Event[]),
      ]);
      const matches = [...main, ...extra]
        .filter((e) => (e.tags.find((t) => t[0] === 'd')?.[1] ?? '') === dTag)
        .sort((a, b) => b.created_at - a.created_at);
      return matches[0] ? parseNostrLiveStream(matches[0]) : null;
    } catch {
      return null;
    }
  });
}

/**
 * Fetch a host's *current* live stream by pubkey — the backing query for the
 * permanent `/live/<npub>` share link. Unlike `fetchLiveStreamByAddr` (which
 * pins one broadcast by its dTag), this ignores the dTag entirely so the link
 * stays valid across broadcasts: most clients mint a fresh random dTag per
 * stream, so a host's durable identity is their pubkey, not any one naddr.
 *
 * "Hosted by pubkey" means authored by it OR p-tagged with role "host" —
 * platform-published streams (Shosho, zap.stream) are authored by the
 * platform's key, so an author-only query can never find an artist's stream.
 *
 * Priority: a genuinely-live stream (fresh `live` status, newest first); else
 * the soonest upcoming `planned` stream (so the page can show a "next up" hint);
 * else null. Ended broadcasts are never returned — we don't auto-open a dead
 * stream behind a permanent link.
 *
 * **`trustworthy` says whether "not live" may be believed** (full-code review
 * 2026-11-19). The two reads were `pool.querySync`, which resolves at the
 * library's aggregate EOSE — and a failed connection fires that too, in
 * milliseconds — so an offline phone or a relay outage read as an empty answer,
 * and `/live/<npub>` told the listener the host "isn't live right now" while
 * they were on air. Both reads now count relays (`collectEventsDetailed`): a
 * live stream in hand is its own proof, and otherwise the absence holds only
 * when BOTH reads are complete — reached at least one relay, and every relay
 * reached answered.
 */
export async function fetchLatestStreamByPubkey(
  pubkey: string,
  relayHints: string[] = [],
): Promise<{ stream: NostrLiveStream | null; trustworthy: boolean }> {
  const relays = sanitizeRelays([...relayHints, ...LIVE_STREAM_RELAYS]).slice(0, 20);
  const beside = announcementOnlyBeside(relays);
  try {
    // Two queries: streams the pubkey AUTHORED (self-published) and streams
    // that p-TAG the pubkey (platform-published on their behalf). Neither
    // uses a `#d` filter — same reasoning as fetchLiveStreamByAddr:
    // fountain.fm and other host relays don't honor tag filters reliably
    // in-browser — and the host-role check is applied client-side below.
    //
    // Each query also goes to the announcement-only relays, as its own read
    // with a short window (see LIVE_ANNOUNCEMENT_ONLY_RELAYS). Their relays
    // COUNT toward `complete` exactly as they would in one union — a reached
    // relay that did not answer still means "not live" is not proved — only
    // the wait for one is shorter.
    const both = async (filter: Filter) => {
      const [main, extra] = await Promise.all([
        collectEventsDetailed(relays, filter, FEED_QUERY_MAX_WAIT_MS),
        beside.length ? collectEventsDetailed(beside, filter, ANNOUNCEMENT_ONLY_WAIT_MS) : null,
      ]);
      return {
        events: [...main.events, ...(extra?.events ?? [])],
        complete: readIsTrustworthy({
          eventInHand: false,
          reached: main.reached + (extra?.reached ?? 0),
          answered: main.answered + (extra?.answered ?? 0),
        }),
      };
    };
    const [authored, tagged] = await Promise.all([
      both({ kinds: [30311], authors: [pubkey], limit: 50 }),
      both({ kinds: [30311], '#p': [pubkey], limit: 50 }),
    ]);
    const events = [...authored.events, ...tagged.events];
    const complete = authored.complete && tagged.complete;

    // Dedupe replaceable events by NIP-33 address (newest version wins).
    const byAddr = new Map<string, Event>();
    for (const e of events) {
      const dTag = e.tags.find((t) => t[0] === 'd')?.[1] ?? e.id;
      const addr = `${e.pubkey}:${dTag}`;
      const existing = byAddr.get(addr);
      if (!existing || e.created_at > existing.created_at) byAddr.set(addr, e);
    }

    const liveFreshAfter = Math.floor(Date.now() / 1000) - LIVE_FRESH_SECS;
    // Keep only streams this pubkey actually HOSTS: authored it, or is a
    // host-role participant. A mere guest/speaker p-tag doesn't qualify —
    // /live/<npub> must not hijack to a show they're only tagged in.
    const streams = Array.from(byAddr.values())
      .map(parseNostrLiveStream)
      .filter(
        (s) =>
          s.pubkey === pubkey ||
          s.participants.some((p) => p.pubkey === pubkey && p.role.toLowerCase() === 'host'),
      );

    // A fresh `live` event = broadcasting right now (clients re-publish it
    // periodically). Newest first if the host somehow has two.
    const live = streams
      .filter((s) => s.status === 'live' && s.rawEvent.created_at >= liveFreshAfter)
      .sort((a, b) => (b.startsAt ?? 0) - (a.startsAt ?? 0));
    if (live[0]) return { stream: live[0], trustworthy: true };

    // Otherwise the soonest upcoming planned stream (drives the "next up" hint
    // on the offline placeholder). A planned stream in hand proves nothing
    // about a live one on a relay that did not answer.
    const planned = streams
      .filter((s) => s.status === 'planned')
      .sort((a, b) => (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity));
    return { stream: planned[0] ?? null, trustworthy: complete };
  } catch {
    return { stream: null, trustworthy: false };
  }
}

/**
 * What a V4V read of a live stream concluded.
 *
 * `value: null` alone is two different facts, and they need different words on
 * screen: this host takes no boosts, versus we could not find out. The second
 * one rendered as the first — BOOST disabled under "Stream has no value block"
 * — is a claim the app had not earned, about money, on a show that was in fact
 * payable.
 */
export interface StreamV4V {
  /** The block to pay, or null for no payee AND for no answer — read
   *  `trustworthy` to tell which. */
  value: ValueBlock | null;
  /** True when `value` may be stated as fact. False when at least one
   *  recipient's kind:0 read was too degraded to believe a missing address. */
  trustworthy: boolean;
}

/**
 * Resolve a ValueBlock for V4V boosts against a Nostr live stream.
 *
 * Two paths:
 *  1. If the event has NIP-53 `zap` split tags → resolve each participant's
 *     Lightning address from their kind:0 profile and build a split ValueBlock.
 *  2. Most streams have no split tags → pay the HOST (the p-tag with role
 *     "host"), not the event author: platform-published streams (Shosho,
 *     zap.stream) are authored by the platform's bot key, and paying that key
 *     sends the artist's boosts to the platform. The author is only tried as
 *     a last resort when the host has no Lightning address.
 *
 * Returns null when no resolvable Lightning address is found.
 */
export async function resolveStreamV4V(
  stream: NostrLiveStream,
): Promise<StreamV4V> {
  async function resolveRecipients(
    candidates: Array<{ pubkey: string; relay?: string; weight: number }>,
  ): Promise<{ recipients: ValueRecipient[]; trustworthy: boolean }> {
    // Starts true and only ever goes false: one candidate we could not read
    // makes the whole answer unsafe to state, whatever the others said.
    let trustworthy = true;
    const results = await Promise.all(
      candidates.map(async ({ pubkey, relay, weight }) => {
        const cached = storage.profile.get(pubkey);
        let profile: ProfileMetadata | null | undefined = cached;
        // Re-fetch when absent (undefined) OR a cached miss (null): the recipient's
        // lud16 is what gates BOOST, and a streamer's profile can miss transiently
        // or live on the stream's relays (zap.stream/nostr.wine) rather than a
        // viewer's defaults — don't let one earlier miss hide BOOST for 15 min.
        // A cached profile object (even without lud16) is trusted, so this never
        // re-queries hosts that genuinely have no Lightning address in a hot loop.
        if (profile === undefined || profile === null) {
          const relays = sanitizeRelays([...(relay ? [relay] : []), ...LIVE_STREAM_RELAYS]);
          const read = await fetchProfileDetailed(pubkey, relays);
          if (read.profile) profile = read.profile;
          // The ONE case where a missing address is not an answer. A read that
          // found a kind:0 without an lud16, or that trustworthily found none
          // at all, has told us what we asked; a degraded one has not, and the
          // two are the same `null` without this flag.
          else if (!read.trustworthy) trustworthy = false;
        }
        const address = profile?.lud16 ?? profile?.lud06;
        if (!address) return null;
        const recipient: ValueRecipient = {
          name: profile?.display_name ?? profile?.name ?? pubkey.slice(0, 8),
          type: 'lnaddress',
          address,
          split: weight,
        };
        return recipient;
      }),
    );
    return { recipients: results.filter((r): r is ValueRecipient => r !== null), trustworthy };
  }

  const block = (recipients: ValueRecipient[]): ValueBlock | null =>
    recipients.length ? { type: 'lightning', method: 'lnaddress', recipients } : null;

  // Explicit zap splits win (dropping any the host opted out with weight <= 0).
  const splitCandidates = stream.zapWeights.filter((z) => z.weight > 0);
  if (splitCandidates.length) {
    const read = await resolveRecipients(splitCandidates);
    return { value: block(read.recipients), trustworthy: read.trustworthy };
  }

  // No splits: host first, event author as the fallback (they're the same key
  // on self-published streams, so the second attempt only runs for
  // platform-published events whose host profile has no LN address).
  const host = streamHostPubkey(stream);
  const hostRead = await resolveRecipients([{ pubkey: host, weight: 1 }]);
  if (hostRead.recipients.length) {
    return { value: block(hostRead.recipients), trustworthy: hostRead.trustworthy };
  }

  // THE FALLBACK NEEDS `hostRead.trustworthy`, AND IT IS NOT BELT-AND-BRACES.
  // On a platform-published broadcast the author IS the platform's bot key —
  // measured: a zap.stream event whose author profile is `zap.stream` itself —
  // so this arm pays the platform rather than the artist. That is only the
  // right answer when the host has genuinely published no Lightning address.
  // A degraded host read is not that answer, and spending it as one routes a
  // listener's boost to the platform over a host who has an address we merely
  // failed to reach. Fail closed: report that we could not tell.
  if (!hostRead.trustworthy) return { value: null, trustworthy: false };
  if (host === stream.pubkey) return { value: null, trustworthy: true };

  const authorRead = await resolveRecipients([{ pubkey: stream.pubkey, weight: 1 }]);
  return { value: block(authorRead.recipients), trustworthy: authorRead.trustworthy };
}

/**
 * `resolveStreamV4V`, retried while the read cannot tell.
 *
 * The standalone stream pages already retry the kind:30311 fetch three times,
 * for a reason written down there: a cold browser has no warm DNS/TLS/socket
 * to a slow relay like fountain.fm, and the first query times out before it
 * answers. The V4V read goes to THE SAME RELAYS, over a host whose kind:0 may
 * live on only one or two of them — measured 2026-09-11, a live host's profile
 * was on `nos.lol` and `relay.fountain.fm` and absent from `relay.damus.io`,
 * `relay.primal.net` and `relay.zap.stream` — and it had one attempt, swallowed
 * by a `.catch(() => null)`, with nothing to re-run it afterwards.
 *
 * The retry is cheap BECAUSE it is gated on trust rather than on emptiness: a
 * host who genuinely has no Lightning address answers on the first attempt and
 * returns immediately. Only a read that could not tell pays for another one.
 */
export async function resolveStreamV4VRetrying(
  stream: NostrLiveStream,
  opts: { attempts?: number; delayMs?: number; cancelled?: () => boolean } = {},
): Promise<StreamV4V> {
  const attempts = opts.attempts ?? 3;
  const delayMs = opts.delayMs ?? 800;
  // A throw is indistinguishable from a degraded read, so it reports as one.
  const unread: StreamV4V = { value: null, trustworthy: false };
  let last = unread;
  for (let i = 0; i < attempts; i++) {
    if (opts.cancelled?.()) return last;
    if (i > 0) await new Promise((r) => setTimeout(r, delayMs));
    last = await resolveStreamV4V(stream).catch(() => unread);
    // Stop on an ANSWER: a block, or a trustworthy "this host has no address".
    if (last.value || last.trustworthy) return last;
  }
  return last;
}

/**
 * Convert a NostrLiveStream to an Episode so the existing player, boost modal,
 * and live-item UI (LiveBadge, seek-bar hiding, "● LIVE streaming now") all
 * work without modification.
 */
export function streamToEpisode(
  stream: NostrLiveStream,
  // The whole READ, not a bare block. A caller that holds the block holds the
  // reason it is null too, so it cannot paint "no value block" over a read
  // that never answered — the way a third boolean parameter would let it, by
  // simply not being passed.
  v4v?: StreamV4V | null,
): Episode {
  return {
    id: fnvHash(stream.id),
    guid: stream.id,
    title: stream.title,
    description: stream.summary,
    enclosureUrl: stream.streamUrl ?? '',
    datePublished: stream.startsAt ?? Math.floor(Date.now() / 1000),
    feedId: 0,
    liveStatus: stream.status === 'planned' ? 'pending' : stream.status,
    liveStartTime: stream.startsAt,
    liveHostPubkey: streamHostPubkey(stream),
    value: v4v?.value ?? null,
    liveValueState: !v4v ? 'pending' : v4v.value || v4v.trustworthy ? undefined : 'unread',
  };
}

/**
 * Build a synthetic Podcast context for the player. The player stores
 * `current: { episode, podcast }` so a podcast stub is required even for
 * standalone live streams that have no PI feed.
 */
export function streamToPodcast(
  stream: NostrLiveStream,
  hostProfile?: ProfileMetadata | null,
): Podcast {
  return {
    id: 0,
    title: stream.title,
    author: hostProfile?.display_name ?? hostProfile?.name ?? stream.npub.slice(0, 12) + '…',
    description: stream.summary,
    image: stream.image ?? hostProfile?.picture,
    artwork: hostProfile?.picture,
  };
}
