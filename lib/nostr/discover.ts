import { nip19, type Event, type Filter, type SimplePool } from 'nostr-tools';
import { withPool, withExtraRelays, FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS, QUERY_MAX_WAIT_MS } from './pool';
import { DEFAULT_RELAYS, PROFILE_RELAYS, sanitizeRelays } from './relays';
import { BOOST_NOTE_RELAY } from './boost-relay';
import { storage } from '../storage';
import { parseProfileContent, type ProfileMetadata } from './auth';
import { collectEventsByAuthors } from './event-queries';
import { warmRelays } from './relay-health';
import { parseZapReceipts, zapReceiptAmountMsat, type ZapReceipt } from './zap-receipt';
import { nip73GuidsFromTags } from './zap-request';
import { stripNostrUris, extractImages, mentionedPubkeys } from '../format';
import { deletedNoteIds, withoutDeleted, NOTE_DELETION_KIND } from './note-deletions';

export interface DiscoveredNote {
  id: string;
  pubkey: string;
  npub: string;
  nevent: string;          // bech32-encoded for client deep-links (njump.me/<nevent>)
  createdAt: number;       // unix seconds
  content: string;
  amountMsat: number | null;
  client: string | null;
  isBoost: boolean;        // `t:boostagram` tag OR a positive `amount` tag
  /**
   * Every event this note quotes was in hand when it was built — vacuously
   * true when it quotes none.
   *
   * Until it is, `isBoost` is not an answer: a Fountain wrapper's payment IS
   * the kind:9735 it quotes, so a root paint (built before the quoted-event
   * stage) reads it as unpaid. `isPodcastComment` waits on this for that
   * reason. Optional only because a note cached before the field existed has
   * none, and absent must read as "not known".
   */
  quotesResolved?: boolean;
  podcastGuid: string | null; // first podcast:guid: ref on the note (the show)
  episodeGuids: string[];  // any podcast:item:guid: refs on the note
  author: ProfileMetadata | null;
  /**
   * Profiles for the pubkeys this note @mentions in its BODY, keyed by hex.
   *
   * Resolved in the same batch as the authors rather than by the card, because
   * <NoteCard> renders many at once and a fetch per card is the fan-out that
   * relays answer by silently dropping the overflow. Empty is normal: a mention
   * of somebody no relay in the set knows renders as a short npub.
   */
  mentioned?: Record<string, ProfileMetadata>;
  rawEvent: Event;         // signed source event — needed to thread replies and to embed in NIP-18 reposts
  replies: DiscoveredNote[]; // direct replies (NIP-10), oldest-first; recursive
}

// Defensive caps so a single noisy thread can't blow up the relay query budget.
const MAX_THREAD_DEPTH = 6;
const MAX_REPLIES_PER_THREAD = 200;
const REPLY_QUERY_LIMIT = 500;

/**
 * Resolve the direct parent event id for a kind:1 reply per NIP-10:
 *  - `mention` markers are ignored.
 *  - If any e-tag has marker `reply`, that's the parent.
 *  - Else if any e-tag has marker `root`, that's the parent (direct reply to root).
 *  - Else (legacy positional), the last unmarked e-tag is the parent.
 *  - Returns null when the event has no e-tag — i.e. it's top-level.
 */
function getParentEventId(e: Event): string | null {
  const eTags = e.tags.filter(
    (t) =>
      t[0] === 'e' &&
      typeof t[1] === 'string' &&
      t[1].length === 64 &&
      t[3] !== 'mention',
  );
  if (eTags.length === 0) return null;
  const replyTag = eTags.find((t) => t[3] === 'reply');
  if (replyTag) return replyTag[1];
  const rootTag = eTags.find((t) => t[3] === 'root');
  if (rootTag) return rootTag[1];
  return eTags[eTags.length - 1][1];
}

interface FetchOpts {
  relays?: string[];
  /** Cap on raw kind:1 events fetched; default 100. */
  limit?: number;
  /** Unix seconds. Forwarded to the relay as `since`, so only events with
   *  `created_at >= since` are returned. Used by `useNostrFeed.refresh` to
   *  pull only new boosts on a manual refresh instead of re-downloading the
   *  entire feed. */
  since?: number;
  /** Fired once the root event resolves, before the (slower) reply-tree /
   *  profile / quote assembly runs — lets a caller paint the thread anchor
   *  immediately and stream replies in afterward. The root note is built from
   *  the per-pubkey profile cache only (no extra network). */
  onRoot?: (root: DiscoveredNote) => void;
  /** The feed equivalent of `onRoot`: fired with EVERY top-level note as soon
   *  as the kind:1 scan returns, before replies, profiles and quoted events
   *  resolve. `useNostrFeed` commits it, so a relay-only load paints at the
   *  first stage instead of the last.
   *
   *  Only the three FEED fetchers accept it — global, per-podcast, per-episode
   *  — because they return `assembleNotes`' output unchanged. The two boost
   *  fetchers deliberately do NOT, and must not be "made consistent": they end
   *  with `notes.filter(n => n.isBoost)`, and `isBoost` for a Fountain wrapper
   *  is adopted from a quoted kind:9735 that has not been fetched at root time.
   *  Emitting there would publish notes the final answer excludes — and since
   *  `mergeNotes` unions and never removes, they would stay on screen for good. */
  onRoots?: (roots: DiscoveredNote[]) => void;
  /** Ids of notes whose own author published a NIP-09 kind:5 naming them.
   *  `assembleNotes` already leaves them out of what it returns; this exists
   *  because `useNostrFeed` UNIONS, so a note already on screen — from the
   *  cache, the index, or the `onRoots` paint — would otherwise stay there.
   *  Safe for every fetcher, unlike `onRoots`: it only ever removes. */
  onDeleted?: (ids: string[]) => void;
}

// Pull every event id this note quote-references, plus relay hints. Sources:
// `q`/`e` tags (NIP-18) and any `nostr:nevent…` / `nostr:note…` URI inline in
// content. Used to resolve Fountain-style boosts where the kind:1 wrapper
// carries no `amount` tag and the actual payment lives in a quoted kind:9735
// zap receipt.
function parseQuoteRefs(e: Event): { ids: string[]; relayHints: string[] } {
  const ids = new Set<string>();
  const relays = new Set<string>();
  for (const t of e.tags) {
    if ((t[0] === 'q' || t[0] === 'e') && typeof t[1] === 'string' && t[1].length === 64) {
      ids.add(t[1]);
      if (typeof t[2] === 'string' && t[2].startsWith('wss://')) relays.add(t[2]);
    }
  }
  const NOSTR_RE = /nostr:(n(?:event|ote)1[023456789acdefghjklmnpqrstuvwxyz]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = NOSTR_RE.exec(e.content)) !== null) {
    try {
      const decoded = nip19.decode(m[1]);
      if (decoded.type === 'nevent') {
        ids.add(decoded.data.id);
        for (const r of decoded.data.relays ?? []) relays.add(r);
      } else if (decoded.type === 'note') {
        ids.add(decoded.data);
      }
    } catch {
      // skip malformed refs
    }
  }
  return { ids: [...ids], relayHints: [...relays] };
}

/**
 * Build a DiscoveredNote from a single freshly-known event for optimistic UI
 * insertion (a just-published reply) or a root-only progressive paint. A new
 * reply has no quote-refs and no children, so we pass empty inputs; the shape
 * is byte-identical to a note produced by the full feed pipeline so a later
 * revalidation replaces it cleanly.
 */
export function noteFromEvent(
  event: Event,
  relays: string[],
  profile: ProfileMetadata | null,
): DiscoveredNote {
  return buildNote(event, relays, profile, new Map(), []);
}

/**
 * The subset of an already-resolved profile map that this note's body mentions.
 *
 * Undefined rather than {} when there is nothing, so `richer` can tell "this
 * pass resolved no mentions" from "this pass did not look" — the index path and
 * the relay path carry different profile sets, and a note is merged from both.
 */
function mentionedFrom(
  content: string,
  profiles?: Map<string, ProfileMetadata>,
): Record<string, ProfileMetadata> | undefined {
  if (!profiles?.size) return undefined;
  let out: Record<string, ProfileMetadata> | undefined;
  for (const pk of mentionedPubkeys(content)) {
    const p = profiles.get(pk);
    if (p) (out ??= {})[pk] = p;
  }
  return out;
}

function buildNote(
  e: Event,
  relays: string[],
  profile: ProfileMetadata | null,
  quoted: Map<string, Event>,
  replies: DiscoveredNote[] = [],
  profiles?: Map<string, ProfileMetadata>,
): DiscoveredNote {
  const amountTag = e.tags.find((t) => t[0] === 'amount')?.[1];
  let amountMsat: number | null = amountTag ? Number(amountTag) : null;
  if (!Number.isFinite(amountMsat) || (amountMsat ?? 0) <= 0) amountMsat = null;
  const client = e.tags.find((t) => t[0] === 'client')?.[1] ?? null;

  // Fountain et al. publish the payment as a kind:9735 zap receipt and post
  // a separate kind:1 narrative note that quote-references the receipt. The
  // wrapper note carries the NIP-73 podcast tags but no amount of its own,
  // so we resolve the first quoted zap receipt and adopt its amount.
  //
  // A quoted receipt is a payment even when none of its three amount sources
  // can be read: the note is still a boost (the card's amountless `⚡ boost`
  // stamp), and `isPodcastComment` would otherwise call it a COMMENT — over a
  // receipt that is in hand. The loop goes on looking for one that does state
  // an amount.
  const { ids: quotedIds } = parseQuoteRefs(e);
  let viaZapReceipt = false;
  if (amountMsat === null) {
    for (const id of quotedIds) {
      const q = quoted.get(id);
      if (q?.kind !== 9735) continue;
      viaZapReceipt = true;
      const m = zapReceiptAmountMsat(q);
      if (m !== null) {
        amountMsat = m;
        break;
      }
    }
  }

  // Different apps tag boosts differently: BoostMeBitch and Helipad-style
  // aggregators emit `t:boostagram`; some clients (Fountain, Wavlake
  // variants) may omit it but still emit a positive `amount` tag, or wrap
  // a kind:9735 zap receipt as above. Treat any of those as a boost so the
  // ⚡ stamp shows up consistently.
  const isBoost =
    e.tags.some((t) => t[0] === 't' && (t[1] === 'boostagram' || t[1] === 'value4value')) ||
    (amountMsat !== null && amountMsat > 0) ||
    viaZapReceipt;
  const { podcastGuid, episodeGuids } = nip73GuidsFromTags(e.tags);
  return {
    id: e.id,
    pubkey: e.pubkey,
    npub: nip19.npubEncode(e.pubkey),
    nevent: nip19.neventEncode({
      id: e.id,
      relays: relays.slice(0, 3),
      author: e.pubkey,
    }),
    createdAt: e.created_at,
    content: e.content,
    amountMsat,
    client,
    isBoost,
    quotesResolved: quotedIds.every((id) => quoted.has(id)),
    podcastGuid,
    episodeGuids,
    author: profile,
    mentioned: mentionedFrom(e.content, profiles),
    rawEvent: e,
    replies,
  };
}

/**
 * Whether a note shows the reader something a human actually wrote. Boosts
 * always qualify — the ⚡ amount is the point. Otherwise we strip nostr: refs
 * and image URLs the way <NoteCard> does and require either non-empty body
 * text or at least one image.
 *
 * This drops the empty auto-cards some clients (notably Amplify) publish once
 * per listen: they carry the NIP-73 podcast `i`/`k` tags but `content: ""`, so
 * they render as a bare podcast chip and — at ~1/3 of all podcast-tagged
 * kind:1 traffic — drown out the real posts people send. Filtering on content
 * (not the `client` tag) keeps genuine human comments made via those same
 * clients, and matches what Fountain surfaces. Applied at render time in the
 * feed components, alongside the mute filter.
 */
export function noteHasSubstance(note: DiscoveredNote): boolean {
  if (note.isBoost) return true;
  const { body, images } = extractImages(stripNostrUris(note.content));
  return body.length > 0 || images.length > 0;
}

/**
 * A podcast COMMENT: a top-level note carrying a NIP-73 podcast tag and no
 * payment. The same note with a payment is a boost, and the card stamps each.
 *
 * **It waits on `quotesResolved`, and `!isBoost` alone is the trap.** A
 * Fountain boost is a kind:1 wrapper with no `amount` tag whose payment is the
 * kind:9735 it quotes in a `nostr:nevent1…` body line — 132 of the 200 notes in
 * the global index on 2026-10-02. The relay pass paints its roots BEFORE the
 * quoted-event stage, so every one of those would read "comment" for seconds
 * and then turn into a boost. A wrapper whose receipt no relay returns stays
 * unlabelled for good, which is the honest answer: it may well be a boost.
 *
 * Top-level only, because `publishReply` copies the parent's NIP-73 tags onto
 * every reply — without the parent test each reply in a thread is stamped.
 */
export function isPodcastComment(note: DiscoveredNote): boolean {
  return (
    !note.isBoost &&
    note.quotesResolved === true &&
    (note.podcastGuid !== null || note.episodeGuids.length > 0) &&
    !!note.rawEvent &&
    getParentEventId(note.rawEvent) === null
  );
}

/**
 * Ask `BOOST_NOTE_RELAY` for the same boost notes, BESIDE the main read. Returns what
 * it has answered when you call the result.
 *
 * The five boost reads below and nothing else: that relay holds boost notes only, so
 * `assembleNotes` asks it for no reply, profile, quote or deletion.
 *
 * Its own read, never one more relay in the main one, for the reason at
 * `LIVE_ANNOUNCEMENT_ONLY_RELAYS` (live-streams.ts): a relay that takes the socket and
 * says nothing holds the whole read, 8 s on a page with no notes. The main read never
 * waits for this one. It starts first and needs about 0.6 s on a new socket (measured
 * 2026-12-22), where the main read opens four sockets before it asks.
 *
 * `opts.relays`: a caller that names its relays gets exactly those.
 */
function askBoostRelay(pool: SimplePool, filter: Filter, opts: FetchOpts): () => Event[] {
  let events: Event[] = [];
  if (!opts.relays) {
    void collectEventsByAuthors(pool, [BOOST_NOTE_RELAY], filter, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS)
      .then((r) => { events = r.events; })
      .catch(() => { /* the main read stands alone */ });
  }
  return () => events;
}

/**
 * Cap on the track guids folded into one `#i` filter.
 *
 * The caller hands over one guid per item in the feed, and `/api/feed` now
 * serves up to a thousand of them where it used to serve fifty. A REQ carrying
 * a thousand-element `#i` array is one plenty of relays refuse outright, which
 * would take the whole comment feed down — a worse outcome than missing notes
 * on the tail of an album longer than any real one. The show's own guid is
 * never subject to this: it is the first element and the cap applies to the
 * track guids alone.
 */
const MAX_ITEM_GUIDS = 200;

/** One scan of root notes for a feed, then `assembleNotes`: the three feed fetchers below. */
function fetchBoostFeed(relays: string[], filter: Filter, opts: FetchOpts): Promise<DiscoveredNote[]> {
  return withPool(relays, async (pool) => {
    const beside = askBoostRelay(pool, filter, opts);
    // Drop dead/penalty-boxed relays so the scan isn't pinned by one of them,
    // then race the live set with a quiet-period early resolve.
    const live = await warmRelays(pool, relays);
    let events: Event[] = [];
    try {
      ({ events } = await collectEventsByAuthors(pool, live, filter, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS));
    } catch {
      return [];
    }
    // assembleNotes dedupes by id, so a note both reads hold is one note.
    return await assembleNotes(pool, live, [...events, ...beside()], opts.onRoots, opts.onDeleted);
  });
}

/**
 * Fetch every kind:1 note tagged with NIP-73 `podcast:guid:<podcastGuid>` from
 * the given relays. Resolves each unique author's kind:0 metadata in a single
 * follow-up query so the UI can render avatar + display_name without N+1
 * round-trips. Returns notes sorted newest-first, deduped by event id.
 *
 * `episodeGuids` widens the `#i` filter to also match those tracks'
 * `podcast:item:guid:<guid>` tags (OR semantics in one filter). Music album
 * pages pass every track guid so the show feed surfaces per-track boosts even
 * when a client tagged only the item guid — there are no per-track pages.
 * Capped at {@link MAX_ITEM_GUIDS}.
 */
export async function fetchPodcastNotes(
  podcastGuid: string,
  opts: FetchOpts = {},
  episodeGuids: string[] = [],
): Promise<DiscoveredNote[]> {
  const relays = opts.relays ?? DEFAULT_RELAYS;
  const limit = opts.limit ?? 100;
  const iTags = [
    `podcast:guid:${podcastGuid}`,
    ...episodeGuids.slice(0, MAX_ITEM_GUIDS).map((g) => `podcast:item:guid:${g}`),
  ];

  return fetchBoostFeed(relays, {
    kinds: [1],
    '#i': iTags,
    limit,
    ...(opts.since !== undefined ? { since: opts.since } : {}),
  }, opts);
}

/**
 * Fetch every kind:1 note tagged with NIP-73 `podcast:item:guid:<episodeGuid>` from
 * the given relays. Mirrors fetchPodcastNotes but scoped to a single episode.
 */
export async function fetchEpisodeNotes(
  episodeGuid: string,
  opts: FetchOpts = {},
): Promise<DiscoveredNote[]> {
  const relays = opts.relays ?? DEFAULT_RELAYS;
  const limit = opts.limit ?? 100;

  return fetchBoostFeed(relays, {
    kinds: [1],
    '#i': [`podcast:item:guid:${episodeGuid}`],
    limit,
    ...(opts.since !== undefined ? { since: opts.since } : {}),
  }, opts);
}

/**
 * Fetch the Nostr thread referenced by a `<podcast:socialInteract>` URI.
 * Decodes a `nostr:note1…` or `nostr:nevent1…` URI, fetches the root event
 * (using any relay hints embedded in the nevent), then assembles the full
 * reply tree exactly like the per-podcast feed does.
 *
 * Returns `[]` for a URI we can't decode or a root event no relay carries, so
 * callers can render a graceful empty state. THROWS when the relay query
 * itself fails, so callers can distinguish a transient outage (offer retry)
 * from a genuine "nothing there".
 */
export async function fetchSocialInteractThread(
  nostrUri: string,
  opts: FetchOpts = {},
): Promise<DiscoveredNote[]> {
  const bech32 = nostrUri.startsWith('nostr:') ? nostrUri.slice(6) : nostrUri;
  let eventId: string;
  let hintRelays: string[] = [];
  try {
    const decoded = nip19.decode(bech32);
    if (decoded.type === 'note') {
      eventId = decoded.data;
    } else if (decoded.type === 'nevent') {
      eventId = decoded.data.id;
      hintRelays = decoded.data.relays ?? [];
    } else {
      return [];
    }
  } catch {
    return [];
  }

  const baseRelays = opts.relays ?? DEFAULT_RELAYS;
  // sanitizeRelays the nevent hints — a malformed relay hint embedded in the
  // URI would otherwise crash normalizeURL when we query the merged set.
  const cappedHints = sanitizeRelays(hintRelays).slice(0, 4);

  return withPool(baseRelays, async (pool) => {
    // Through `withExtraRelays`, NOT a union handed to the shared pool.
    //
    // These hints come out of the `nevent` in a feed's <podcast:socialInteract>
    // tag, so the feed author chooses them. `withPool` returns the long-lived
    // shared pool and deliberately never closes anything, so unioning them in
    // opened a permanent socket per hint, per episode — the accumulation
    // pool.ts's own note says extras MUST be torn down to prevent. The two
    // sibling call sites that take nevent hints already do this; this one was
    // the exception. Twenty episodes carrying socialInteract tags meant up to
    // 80 sockets to feed-chosen hosts, held until the tab was reloaded.
    //
    // The whole read stays inside the scope — `assembleNotes` runs the reply,
    // profile and quote passes, and closing the extras before those would
    // leave them querying a relay set the anchor was not found on.
    return withExtraRelays(pool, baseRelays, cappedHints, async (allRelays) => {
      let rootEvents: Event[] = [];
      try {
        rootEvents = await pool.querySync(
          allRelays,
          { ids: [eventId] },
          { maxWait: QUERY_MAX_WAIT_MS },
        );
      } catch (e) {
        throw new Error('socialInteract thread fetch failed', { cause: e });
      }
      if (!rootEvents.length) return [];
      // Paint the thread anchor immediately; the reply tree + profile/quote
      // resolution below is the slow part and streams in afterward.
      if (opts.onRoot) {
        const r = rootEvents[0];
        opts.onRoot(noteFromEvent(r, allRelays, storage.profile.get(r.pubkey) ?? null));
      }
      return assembleNotes(pool, allRelays, rootEvents, undefined, opts.onDeleted);
    });
  });
}

/**
 * Fetch the global stream of every kind:1 note tagged with NIP-73 podcast
 * identifiers across ALL podcasts. Filters by `#k: ['podcast:guid',
 * 'podcast:item:guid']` so any client that follows the Podcasting 2.0 NIP-73
 * convention is included regardless of which show.
 */
export async function fetchAllPodcastNotes(
  opts: FetchOpts = {},
): Promise<DiscoveredNote[]> {
  const relays = opts.relays ?? DEFAULT_RELAYS;
  const limit = opts.limit ?? 100;

  return fetchBoostFeed(relays, {
    kinds: [1],
    '#k': ['podcast:guid', 'podcast:item:guid'],
    limit,
    ...(opts.since !== undefined ? { since: opts.since } : {}),
  }, opts);
}

/**
 * A boost, judged from the RAW event — before assembleNotes runs.
 *
 * Deliberately wider than `buildNote`'s `isBoost`, which can also adopt the
 * amount off a quoted kind:9735 and therefore needs the assembled note plus a
 * second relay round-trip. The wrapper notes that do that still carry the
 * NIP-73 podcast `i` tags, so the third clause below keeps them, and the
 * `isBoost` post-filter in each fetcher makes the final call.
 *
 * Its job is to keep `assembleNotes`' reply-tree BFS off events that were never
 * going to be shown: a `#p` query returns every ordinary mention and reply
 * addressed to that person, and running the tree walk over all of them costs a
 * relay query per depth level for nothing.
 */
function eventLooksLikeBoost(e: Event): boolean {
  if (e.kind !== 1) return false;
  if (e.tags.some((t) => t[0] === 't' && (t[1] === 'boostagram' || t[1] === 'value4value'))) return true;
  const amount = Number(e.tags.find((t) => t[0] === 'amount')?.[1]);
  if (Number.isFinite(amount) && amount > 0) return true;
  return e.tags.some((t) => t[0] === 'i' && t[1]?.startsWith('podcast:'));
}

/** How many of an author's own NIP-65 write relays a lookup may add. */
const MAX_AUTHOR_RELAYS = 6;

/**
 * Boosts this npub PUBLISHED, newest first.
 *
 * **This under-reports, by construction, and the UI must say so.** A boost note
 * is only authored by the sender when they chose "post to my Nostr feed";
 * `publishBoostNoteViaSite` signs everything else with the site's own key, and
 * an anonymous boost drops `sender_id`/`sender_name` on top of that. There is
 * no filter that recovers those — the sender is not on the wire.
 *
 * Takes the author's whole kind:1 timeline rather than filtering by tag at the
 * relay: `authors` already bounds the scan to one person, and a tag filter
 * would silently drop any client whose boost tags we haven't thought of.
 * `eventLooksLikeBoost` then trims it before the reply-tree walk.
 *
 * Queries DEFAULT_RELAYS (and BOOST_NOTE_RELAY) unioned with the author's own NIP-65 write relays —
 * an artist who publishes to their own relay is exactly the person whose page
 * this is, and their notes may reach none of the defaults.
 */
export async function fetchBoostsSentBy(
  pubkey: string,
  opts: FetchOpts = {},
): Promise<DiscoveredNote[]> {
  const relays = opts.relays ?? DEFAULT_RELAYS;
  const limit = opts.limit ?? 100;

  const filter: Filter = {
    kinds: [1],
    authors: [pubkey],
    limit,
    ...(opts.since !== undefined ? { since: opts.since } : {}),
  };

  return withPool(relays, async (pool) => {
    const beside = askBoostRelay(pool, filter, opts);
    const live = await warmRelays(pool, relays);
    // QUERY_MAX_WAIT_MS, not the 8 s feed window: this is a single-author
    // replaceable-event lookup, which is exactly what lib/nostr/pool.ts
    // documents that constant for. It also runs BEFORE the boost query rather
    // than as a fallback after one, so every second spent here is a second the
    // user waits before the real scan even opens.
    const extras = (await fetchAuthorWriteRelays(pool, live, [pubkey], QUERY_MAX_WAIT_MS))
      .slice(0, MAX_AUTHOR_RELAYS);
    let events: Event[] = [];
    try {
      ({ events } = await withExtraRelays(pool, live, extras, (queryRelays) =>
        collectEventsByAuthors(pool, queryRelays, filter, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS)));
    } catch {
      return [];
    }
    const notes = await assembleNotes(pool, live, [...events, ...beside()].filter(eventLooksLikeBoost), undefined, opts.onDeleted);
    return notes.filter((n) => n.isBoost);
  });
}

/**
 * Boosts that `p`-tagged this npub, newest first — "who boosted me".
 *
 * Unlike the sent half this is complete: `buildBoostNoteTemplate` writes the
 * recipient's `p` tag whoever signs the note, deliberately un-gated on the
 * share picker's Anonymous (an anonymous boost should still reach the artist).
 * So a site-signed boost lands here even though its sender is unrecoverable.
 *
 * TWO filters, unioned, because neither alone is right. A bare
 * `{kinds:[1], '#p':[pubkey]}` would spend the whole limit on ordinary replies
 * and mentions before a single boost arrived. The `#k` filter catches every
 * client following the Podcasting 2.0 NIP-73 convention; the `#t` filter
 * catches a Helipad-style aggregator that tagged the boost but no podcast.
 * They run in parallel, so this costs one query window, not two.
 *
 * DEFAULT_RELAYS and BOOST_NOTE_RELAY only: these notes are written by OTHER people,
 * so the target's own write relays are the wrong hint set.
 */
export async function fetchBoostsReceivedBy(
  pubkey: string,
  opts: FetchOpts = {},
): Promise<DiscoveredNote[]> {
  const relays = opts.relays ?? DEFAULT_RELAYS;
  const limit = opts.limit ?? 100;
  const since = opts.since !== undefined ? { since: opts.since } : {};
  const filters: Filter[] = [
    { kinds: [1], '#p': [pubkey], '#k': ['podcast:guid', 'podcast:item:guid'], limit, ...since },
    { kinds: [1], '#p': [pubkey], '#t': ['boostagram', 'value4value'], limit, ...since },
  ];

  return withPool(relays, async (pool) => {
    const beside = filters.map((filter) => askBoostRelay(pool, filter, opts));
    const live = await warmRelays(pool, relays);
    let events: Event[] = [];
    try {
      const reads = await Promise.all(filters.map((filter) =>
        collectEventsByAuthors(pool, live, filter, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS)));
      events = [...reads.flatMap((r) => r.events), ...beside.flatMap((held) => held())];
    } catch {
      return [];
    }
    // assembleNotes dedupes by id, so the overlap between the two filters —
    // which is most of a BoostMeBitch note, carrying both `k` and `t` tags —
    // costs nothing here.
    const notes = await assembleNotes(pool, live, events.filter(eventLooksLikeBoost), undefined, opts.onDeleted);
    return notes.filter((n) => n.isBoost);
  });
}

/**
 * Every event id the given notes quote-reference.
 *
 * Exists for one job: a Fountain-style boost is TWO events for ONE payment — a
 * kind:9735 receipt and a kind:1 wrapper that quotes it — and both can `p`-tag
 * the recipient. Without this the same payment renders twice on the same page,
 * once in the boosts section as the wrapper and once in the zaps section as the
 * receipt, and the zaps total double-counts money the boosts panel already
 * showed.
 *
 * Goes through `parseQuoteRefs` rather than an inline `e`/`q` tag scan, because
 * Fountain publishes the reference as a `nostr:nevent1…` URI inside the note
 * body, which a tag scan does not see.
 */
export function quotedEventIds(notes: DiscoveredNote[]): Set<string> {
  const out = new Set<string>();
  for (const n of notes) {
    for (const id of parseQuoteRefs(n.rawEvent).ids) out.add(id);
  }
  return out;
}

/** A kind:9735 zap to this npub, with its sender's profile already resolved. */
export interface ReceivedZap extends ZapReceipt {
  zapperNpub: string;
  zapperProfile: ProfileMetadata | null;
}

/**
 * NIP-57 zaps this npub RECEIVED, newest first.
 *
 * The other half of "who paid me". BoostMeBitch itself pays boostagrams over
 * keysend/LNURL and publishes a kind:1, so most of this comes from elsewhere —
 * the Fountain, zap.stream and Wavlake senders, whose payment IS the receipt —
 * plus this app's own live-stream boosts, which go out as real NIP-57 zaps.
 * Without them an artist's page shows a fraction of what they were sent.
 *
 * **The bare `#p` here is not the widening the two kind:1 filters above are
 * forbidden from doing.** That rule exists because `{kinds:[1], '#p':[pubkey]}`
 * is the person's whole mentions firehose and the limit would be spent on
 * ordinary replies. A kind:9735 is not a conversational kind: every event this
 * filter returns is a payment to them.
 *
 * The zapper is the kind:9734 author inside the receipt's `description`, never
 * `rawEvent.pubkey` (that is the recipient's LNURL server) — see
 * `parseZapReceipt`. A receipt with no usable request is dropped rather than
 * attributed to the server, which is a guard that withholds, so the surface has
 * to say so.
 */
export async function fetchZapsReceivedBy(
  pubkey: string,
  opts: FetchOpts = {},
): Promise<ReceivedZap[]> {
  const relays = opts.relays ?? DEFAULT_RELAYS;
  const limit = opts.limit ?? 100;

  return withPool(relays, async (pool) => {
    const live = await warmRelays(pool, relays);
    let events: Event[] = [];
    try {
      ({ events } = await collectEventsByAuthors(pool, live, {
        kinds: [9735],
        '#p': [pubkey],
        limit,
        ...(opts.since !== undefined ? { since: opts.since } : {}),
      }, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS));
    } catch {
      return [];
    }

    const receipts = await parseZapReceipts(events);
    if (!receipts.length) return [];

    // Same batch profile path the feeds use, so zapper avatars come out of the
    // shared bmb:profile4 cache instead of a second lookup per card.
    const profiles = await fetchProfiles(
      pool,
      live,
      Array.from(new Set(receipts.map((r) => r.zapper))),
    );
    return receipts.map((r) => ({
      ...r,
      zapperNpub: nip19.npubEncode(r.zapper),
      zapperProfile: profiles.get(r.zapper) ?? null,
    }));
  });
}

async function assembleNotes(
  pool: import('nostr-tools').SimplePool,
  relays: string[],
  events: Event[],
  onRoots?: (roots: DiscoveredNote[]) => void,
  onDeleted?: (ids: string[]) => void,
): Promise<DiscoveredNote[]> {
  if (!events.length) return [];

  // Dedupe by id (relays often return overlapping copies) and split top-level
  // notes from replies. Shared with assembleFromBundle so the two paths cannot
  // disagree about what counts as a top-level note.
  const { topLevel: topLevelEvents, replies: seedReplies } = splitTopLevel(events);

  // Hand the roots over BEFORE the three slow stages below. Everything after
  // this line is enrichment — replies, profiles, quoted events — and none of it
  // changes which notes exist or what they say. Holding all of it back until
  // the last stage finishes is why the feed used to sit empty for the whole
  // relay pass while the notes themselves had arrived seconds earlier.
  //
  // This lives HERE, in the one funnel all six fetchers pass through, rather
  // than at each of their `assembleNotes` call sites — six places to add it is
  // six places to forget it, and a fetcher that silently skipped it would look
  // no different from a slow network.
  //
  // The FIRST paint's profiles come from the localStorage cache only, so it
  // costs no network: an author we have not seen paints as a bare npub and
  // fills in on the next one. Same for a Fountain wrapper's amount, which is
  // adopted from a quoted kind:9735 that has not been fetched yet. A note can
  // therefore gain detail on each later commit but can never lose any —
  // `mergeNotes` merges the two copies field by field and keeps whichever of
  // them actually has each one, so a paint that knows less about a note cannot
  // undo one that knew more.
  //
  // How many roots the last paint could name. The first paint always happens —
  // it is what puts the notes on screen — and every one after it has to earn
  // its place by resolving an author the previous one could not. Without that
  // test the profile stage below repaints on a fallback pass that commonly adds
  // nothing, and each repaint is a full feed re-render: `noteFromEvent` builds
  // fresh objects every time, so `<NoteCard>`'s memo cannot absorb it.
  let paintedAuthors = -1;
  const paintRoots = (profiles: Map<string, ProfileMetadata>): void => {
    if (!onRoots || !topLevelEvents.length) return;
    const roots = topLevelEvents.map((e) => noteFromEvent(
      e, relays, profiles.get(e.pubkey) ?? storage.profile.get(e.pubkey) ?? null,
    ));
    const named = roots.reduce((n, r) => n + (r.author ? 1 : 0), 0);
    if (named <= paintedAuthors) return;
    paintedAuthors = named;
    onRoots(roots);
  };
  paintRoots(EMPTY_PROFILES);

  // THE AUTHOR PROFILES START HERE, NOT AFTER THE REPLY TREE.
  //
  // Nothing about a kind:0 lookup depends on the reply forest, and the authors
  // of the top-level notes are known on the line above — but the profile stage
  // used to sit below the `await` for the tree, so every avatar and display
  // name on the page waited out a query it has no relationship with. The tree
  // is a BFS that runs one relay round PER DEPTH LEVEL in series, each with its
  // own multi-second ceiling, so on a cold load that was the whole reason the
  // feed sat on bare npubs for tens of seconds after the notes themselves had
  // painted.
  //
  // `paintRoots` is handed to it as the partial callback, so the roots repaint
  // the moment the first kind:0 pass lands rather than waiting on the NIP-65
  // outbox fallback that only a minority of authors need. Every commit is
  // additive — `useNostrFeed`'s merge keeps the richer copy field by field — so
  // an extra paint can only fill detail in, never take it away.
  //
  // The reply authors are NOT prefetched here on purpose: they are unknown
  // until the tree resolves, and the batch below picks them up. It re-reads the
  // per-pubkey cache first, so awaiting this prefetch before it runs is what
  // keeps the two from querying the same author twice.
  const rootAuthors = Array.from(new Set(topLevelEvents.map((e) => e.pubkey)));
  const rootProfiles = fetchProfiles(pool, relays, rootAuthors, paintRoots)
    .then((profiles) => { paintRoots(profiles); return profiles; })
    // A profile lookup is never a reason to fail a feed, and this promise is
    // awaited long after it is created — an unhandled rejection in between
    // would take the tab's error handler, not this call site.
    .catch(() => EMPTY_PROFILES);

  const childrenByParent = await fetchReplyTree(
    pool,
    relays,
    topLevelEvents.map((e) => e.id),
    seedReplies,
  );

  // Flatten the entire tree so profile + quoted resolution covers every
  // author once, not N+1.
  const allTreeEvents: Event[] = [...topLevelEvents];
  function collectChildren(parentId: string): void {
    const children = childrenByParent.get(parentId);
    if (!children) return;
    for (const c of children) {
      allTreeEvents.push(c);
      collectChildren(c.id);
    }
  }
  for (const e of topLevelEvents) collectChildren(e.id);

  // Await the root prefetch BEFORE the batch below, not alongside it. It has
  // been running for the whole length of the reply tree, and its results are in
  // the per-pubkey cache, which is the first thing `fetchProfiles` reads — so
  // this batch queries only the authors the tree just introduced.
  const rootMap = await rootProfiles;
  // Pubkeys the bodies @mention join the authors in ONE batch. They are added
  // here rather than fetched by the card for the reason in `mentioned`'s
  // docblock: a fetchProfile per card is the fan-out relays answer by dropping
  // the overflow in silence. fetchProfiles reads the per-pubkey cache first, so
  // a mention of somebody already on screen costs nothing.
  const authors = Array.from(new Set([
    ...allTreeEvents.map((e) => e.pubkey),
    ...allTreeEvents.flatMap((e) => mentionedPubkeys(e.content)),
  ]));
  // The kind:5 read rides the last stage BESIDE the profile and quote reads, so
  // it adds no round trip of its own.
  const [replyMap, quoted, deletions] = await Promise.all([
    fetchProfiles(pool, relays, authors),
    fetchQuotedEvents(pool, relays, allTreeEvents),
    fetchDeletionRequests(pool, relays, allTreeEvents),
  ]);
  const profiles = new Map([...rootMap, ...replyMap]);

  const deleted = deletedNoteIds(deletions, allTreeEvents);
  if (deleted.size) onDeleted?.([...deleted]);
  return withoutDeleted(buildTree(topLevelEvents, childrenByParent, profiles, quoted, relays), deleted);
}

/** Ids per kind:5 query, and how many such queries one assembly may open. The
 *  roots come first in `events`, so a capped read still covers every top-level
 *  note; only the tail of a very large reply forest goes unchecked. Four, not
 *  one per chunk: relays keep about 20 subscriptions live per connection and
 *  drop the overflow in silence (docs/nostr.md). */
const DELETION_ID_CHUNK = 250;
const MAX_DELETION_CHUNKS = 4;

/**
 * The NIP-09 kind:5 events the authors of `events` published naming them.
 *
 * Many relays do not honor NIP-09, so a deleted note is still served; reading
 * the deletion ourselves is what takes it off the feed. `authors` narrows the
 * read to deletions that CAN count — `deletedNoteIds` ignores any other author
 * anyway — so a relay spends no bandwidth on a stranger's kind:5.
 *
 * A failed or empty read returns `[]`, which leaves every note on screen: the
 * safe direction, and the behaviour before this read existed. Nothing here
 * records an absence.
 */
async function fetchDeletionRequests(
  pool: import('nostr-tools').SimplePool,
  relays: string[],
  events: Event[],
): Promise<Event[]> {
  const chunks: Event[][] = [];
  for (let i = 0; i < events.length && chunks.length < MAX_DELETION_CHUNKS; i += DELETION_ID_CHUNK) {
    chunks.push(events.slice(i, i + DELETION_ID_CHUNK));
  }
  const results = await Promise.all(chunks.map(async (chunk) => {
    try {
      const { events: found } = await collectEventsByAuthors(pool, relays, {
        kinds: [NOTE_DELETION_KIND],
        authors: Array.from(new Set(chunk.map((e) => e.pubkey))),
        '#e': chunk.map((e) => e.id),
      }, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS);
      return found;
    } catch {
      return [];
    }
  }));
  return results.flat();
}

/**
 * Turn a resolved set of events into the nested `DiscoveredNote[]` a feed
 * surface renders.
 *
 * Extracted so `assembleNotes` (which resolves its inputs from relays, in four
 * serial stages) and `assembleFromBundle` (which gets the same inputs from the
 * read index in one request) cannot disagree about how a thread is shaped. Two
 * copies of this is how the same boost comes to render differently depending on
 * where its replies happened to come from.
 */
function buildTree(
  topLevelEvents: Event[],
  childrenByParent: Map<string, Event[]>,
  profiles: Map<string, ProfileMetadata>,
  quoted: Map<string, Event>,
  relays: string[],
): DiscoveredNote[] {
  function build(e: Event): DiscoveredNote {
    const children = childrenByParent.get(e.id) ?? [];
    const replies = [...children]
      .sort((a, b) => a.created_at - b.created_at)
      .map(build);
    return buildNote(e, relays, profiles.get(e.pubkey) ?? null, quoted, replies, profiles);
  }
  return topLevelEvents.map(build);
}

/** Split events into top-level notes and replies, exactly as `assembleNotes`
 *  does. `publishReply` inherits the parent's NIP-73 i/k tags, so a reply
 *  authored by this app arrives on the same tag query as its parent boost and
 *  must be pulled out of the top-level list or it renders twice. */
function splitTopLevel(events: Event[]): { topLevel: Event[]; replies: Event[] } {
  const byId = new Map<string, Event>();
  for (const e of events) byId.set(e.id, e);
  const topLevel: Event[] = [];
  const replies: Event[] = [];
  for (const e of byId.values()) {
    if (getParentEventId(e) === null) topLevel.push(e);
    else replies.push(e);
  }
  topLevel.sort((a, b) => b.created_at - a.created_at);
  return { topLevel, replies };
}

/**
 * Build the same `DiscoveredNote[]` from a read-index bundle — no relay queries
 * at all.
 *
 * This is the seam the whole index exists for. `assembleNotes` costs four
 * serial relay stages: the notes, then one query PER REPLY DEPTH, then profiles
 * in three passes (kind:0, then a NIP-65 outbox lookup for whoever is missing,
 * then kind:0 again against those relays). Every one of those has its own
 * multi-second ceiling and nothing paints until the last one resolves. The
 * bundle carries all of it in one response.
 *
 * Reply nesting is recomputed here from NIP-10 rather than taken from the
 * server's shape: the index finds a reply by walking `e` tags in either
 * direction, so a note carrying both a `root` and a `reply` marker is reachable
 * from two parents. `getParentEventId` is the one place that decides which is
 * the real one, and it stays the one place.
 */
export function assembleFromBundle(
  bundle: { notes: Event[]; replies: Event[]; quoted: Event[]; profiles: Event[] },
  relays: string[],
): DiscoveredNote[] {
  if (!bundle.notes.length) return [];
  const { topLevel, replies: seedReplies } = splitTopLevel(bundle.notes);

  const known = new Set(topLevel.map((e) => e.id));
  const allReplies = new Map<string, Event>();
  for (const e of [...seedReplies, ...bundle.replies]) allReplies.set(e.id, e);

  // Place replies against their parents, repeating until nothing new attaches.
  // A reply can only be placed once its own parent is, and the bundle is not
  // ordered by depth, so one pass would silently drop everything below depth 1.
  const childrenByParent = new Map<string, Event[]>();
  let placedSomething = true;
  while (placedSomething) {
    placedSomething = false;
    for (const [id, e] of allReplies) {
      const parent = getParentEventId(e);
      if (!parent || !known.has(parent)) continue;
      const list = childrenByParent.get(parent) ?? [];
      list.push(e);
      childrenByParent.set(parent, list);
      known.add(id);
      allReplies.delete(id);
      placedSomething = true;
    }
  }
  // Anything left in `allReplies` replies to a note outside this bundle. It is
  // deliberately dropped rather than promoted to top level: rendering a reply
  // as if it were a standalone boost is worse than not showing it.

  const profiles = new Map<string, ProfileMetadata>();
  for (const p of bundle.profiles) {
    const meta = parseProfileContent(p.content);
    if (meta) {
      profiles.set(p.pubkey, meta);
      // Feed the app's own per-pubkey cache, so the relay pass that runs after
      // this one — and every other surface in the tab — skips the lookup.
      storage.profile.set(p.pubkey, meta);
    }
  }

  const quoted = new Map<string, Event>();
  for (const q of bundle.quoted) quoted.set(q.id, q);

  return buildTree(topLevel, childrenByParent, profiles, quoted, relays);
}

/**
 * Breadth-first reply discovery. Starting from the top-level note ids, batch
 * one relay query per depth level: `{ kinds:[1], '#e': [...idsAtThisLevel] }`.
 * Stops when no new ids are found, when MAX_THREAD_DEPTH is hit, or when a
 * single root subtree exceeds MAX_REPLIES_PER_THREAD events.
 *
 * `seedReplies` are events that came in on the original tag-based query and
 * are themselves replies; they're placed iteratively against known ancestors
 * before BFS so we don't refetch them.
 */
async function fetchReplyTree(
  pool: import('nostr-tools').SimplePool,
  relays: string[],
  rootIds: string[],
  seedReplies: Event[],
): Promise<Map<string, Event[]>> {
  const childrenByParent = new Map<string, Event[]>();
  const allEventsById = new Map<string, Event>();
  const rootByEventId = new Map<string, string>();
  const eventsPerRoot = new Map<string, number>();

  for (const id of rootIds) rootByEventId.set(id, id);

  function addReply(parentId: string, replyEvent: Event): boolean {
    if (allEventsById.has(replyEvent.id)) return false;
    const root = rootByEventId.get(parentId);
    if (!root) return false; // orphan — parent unknown
    if ((eventsPerRoot.get(root) ?? 0) >= MAX_REPLIES_PER_THREAD) return false;
    allEventsById.set(replyEvent.id, replyEvent);
    rootByEventId.set(replyEvent.id, root);
    eventsPerRoot.set(root, (eventsPerRoot.get(root) ?? 0) + 1);
    const arr = childrenByParent.get(parentId) ?? [];
    arr.push(replyEvent);
    childrenByParent.set(parentId, arr);
    return true;
  }

  // Iteratively place seed replies whose ancestor chain is already known.
  // Repeats until a pass makes no progress so depth-N seeds find their depth-(N-1)
  // seed parents.
  let progress = true;
  while (progress) {
    progress = false;
    for (const e of seedReplies) {
      if (allEventsById.has(e.id)) continue;
      const parentId = getParentEventId(e);
      if (!parentId) continue;
      if (rootByEventId.has(parentId) && addReply(parentId, e)) progress = true;
    }
  }

  // BFS down. Frontier on each round = ids whose direct replies we still need
  // to fetch. Start from every event we currently know about.
  let frontier = new Set<string>(rootByEventId.keys());
  for (let depth = 0; depth < MAX_THREAD_DEPTH; depth++) {
    if (frontier.size === 0) break;
    let events: Event[] = [];
    try {
      // `collectEventsByAuthors` rather than `pool.querySync`, for the quiet
      // timer alone — the early exit is off (`[]` authors), because a reply
      // scan has no "we have everyone" condition to exit on. querySync resolves
      // only at AGGREGATE eose, so one relay that connects and then says nothing
      // pinned each round at the full 8s, and this loop runs up to
      // MAX_THREAD_DEPTH rounds IN SERIES. That was the single largest stage of
      // a cold homepage. The quiet timer cannot truncate a healthy relay: it
      // only starts once events have arrived, and each event re-arms it.
      ({ events } = await collectEventsByAuthors(pool, relays, {
        kinds: [1],
        '#e': Array.from(frontier),
        limit: REPLY_QUERY_LIMIT,
      }, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS));
    } catch {
      break;
    }
    const nextFrontier = new Set<string>();
    for (const e of events) {
      const parentId = getParentEventId(e);
      if (!parentId) continue;
      if (addReply(parentId, e)) nextFrontier.add(e.id);
    }
    frontier = nextFrontier;
  }

  return childrenByParent;
}

// Batch-fetch every event quote-referenced by the given notes. Used to
// resolve kind:9735 zap receipts that wrapper kind:1 notes (Fountain) point
// at — see the kind:9735 fallback in buildNote.
async function fetchQuotedEvents(
  pool: import('nostr-tools').SimplePool,
  relays: string[],
  notes: Event[],
): Promise<Map<string, Event>> {
  const out = new Map<string, Event>();
  const ids = new Set<string>();
  const hintRelays = new Set<string>();
  for (const e of notes) {
    const refs = parseQuoteRefs(e);
    for (const id of refs.ids) ids.add(id);
    for (const r of refs.relayHints) hintRelays.add(r);
  }
  if (ids.size === 0) return out;
  // Cap the hint extras so a noisy quote-ref payload doesn't fan out to
  // dozens of niche relays. The base relays are always preferred. sanitizeRelays
  // first so a malformed `q`/`e`/nevent relay hint can't crash normalizeURL.
  const cappedHints = sanitizeRelays(Array.from(hintRelays)).slice(0, Math.max(0, 12 - relays.length));
  // Same quiet-timer backstop as the reply tree, and it matters more here: the
  // hint relays are taken from feed-supplied `q`/`e` tags, so this is the one
  // stage whose relay set an author we've never met gets to choose. A single
  // silent hint used to cost the full window.
  const events = await withExtraRelays(pool, relays, cappedHints, async (queryRelays) => {
    try {
      const res = await collectEventsByAuthors(pool, queryRelays, {
        ids: Array.from(ids),
      }, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS);
      return res.events;
    } catch {
      return [] as Event[];
    }
  });
  for (const e of events) out.set(e.id, e);
  return out;
}

// Reduce a list of kind:0 events to "newest per pubkey, parsed". Skips events
// whose content isn't valid JSON.
function newestProfilesByAuthor(
  events: Event[],
): Map<string, ProfileMetadata> {
  const newest = new Map<string, Event>();
  for (const e of events) {
    const prev = newest.get(e.pubkey);
    if (!prev || e.created_at > prev.created_at) newest.set(e.pubkey, e);
  }
  const out = new Map<string, ProfileMetadata>();
  for (const [pubkey, e] of newest) {
    const profile = parseProfileContent(e.content);
    if (profile) out.set(pubkey, profile);
  }
  return out;
}

// Pull NIP-65 (kind:10002) for the given authors and return the union of
// their write-marked / unmarked relay URLs. Used as a fallback hint set when
// the default-relay batch couldn't find a profile — the author may publish
// their kind:0 only to their personal write relays. Queries the union of
// the caller's relays + PROFILE_RELAYS so authors whose NIP-65 only lives
// on purplepag.es still get resolved.
async function fetchAuthorWriteRelays(
  pool: import('nostr-tools').SimplePool,
  relays: string[],
  authors: string[],
  maxWait = FEED_QUERY_MAX_WAIT_MS,
): Promise<string[]> {
  // Stream-collect (early-exit once every author's kind:10002 is in hand) so a
  // dead relay in the union can't pin this fallback at the full maxWait. Health
  // signal is unused here — absent write relays aren't cached, so we just need
  // the events.
  //
  // `maxWait` is a parameter because the early exit only fires when the author
  // HAS a kind:10002. An author with none waits out the window, so a caller
  // that runs this BEFORE its own query (rather than as a fallback after one)
  // stacks two windows back to back and doubles its worst case. Measured
  // against a relay that accepts the socket and then says nothing: 16 s for the
  // sent panel against 8 s for the other two. The `FEED_QUIET_MS` backstop
  // shortens that once events start arriving, but it does not remove it — an
  // author whose kind:10002 nobody holds produces no event to arm the timer
  // with, so the ordering rule above still stands.
  const res = await collectEventsByAuthors(
    pool, withProfileOutbox(relays), { kinds: [10002], authors }, authors, maxWait, FEED_QUIET_MS,
  );
  const newest = new Map<string, Event>();
  for (const e of res.events) {
    const prev = newest.get(e.pubkey);
    if (!prev || e.created_at > prev.created_at) newest.set(e.pubkey, e);
  }
  const urls: string[] = [];
  for (const e of newest.values()) {
    for (const tag of e.tags) {
      if (tag[0] !== 'r' || !tag[1]) continue;
      const marker = tag[2];
      if (!marker || marker === 'write') urls.push(tag[1]);
    }
  }
  // sanitizeRelays (not a bare startsWith('wss://') check) drops garbage r-tag
  // values — e.g. a spammer's `wss://SOLUTION TO ALL PHONE HACKING…, …` ad —
  // that merely *start* with wss:// but fail `new URL()`. Without this they
  // reach nostr-tools' normalizeURL when this set is queried, which throws
  // `Invalid URL` synchronously and aborts the whole feed load. Dedupes +
  // strips trailing slashes too.
  return sanitizeRelays(urls);
}

/**
 * The relay set every kind:0 / kind:10002 lookup runs against: the caller's own
 * relays plus the profile outbox.
 *
 * **Unioned directly rather than opened as `withExtraRelays` extras, and that
 * is the point of the function.** `withExtraRelays` closes what it opened, which
 * is right for the relay sets this app does not choose — a note's `q`/`e` relay
 * hints, another author's write relays — because those are feed-supplied and
 * unbounded, and holding them open would grow the socket set for the life of
 * the tab. PROFILE_RELAYS is neither: it is one fixed relay that nearly every
 * profile lookup in the app queries. Torn down after each batch it was
 * re-handshaked on the next one, and a fresh TLS + WebSocket handshake is the
 * dominant and most variable part of a lookup that is otherwise a few hundred
 * milliseconds. `fetchProfile` (the single-pubkey path) already keeps it warm
 * by passing it straight to `withPool`, so the two paths were also working
 * against each other: every batch closed the socket the single path had opened.
 */
function withProfileOutbox(relays: string[]): string[] {
  return Array.from(new Set([...relays, ...PROFILE_RELAYS]));
}

/** Shared empty map, so a "nothing yet" paint allocates nothing and every
 *  caller's fallback is the same object. Never mutated. */
const EMPTY_PROFILES: Map<string, ProfileMetadata> = new Map();

/**
 * Resolve kind:0 metadata for a LIST of pubkeys in one batched pass.
 *
 * This is the component-facing door onto `fetchProfiles`, and using it rather
 * than a `fetchProfile` per pubkey is a latency rule, not a tidiness one.
 * `fetchProfile` opens a subscription PER RELAY (that is what makes its
 * `trustworthy` flag countable), so N of them in a `Promise.all` is 5N
 * concurrent REQs across the same five sockets — relays cap concurrent
 * subscriptions per connection and quietly drop the overflow, so the profiles
 * that lose the race do not arrive late, they do not arrive at all, and the
 * caller waits out the full window for each of them. One batched
 * `{ kinds:[0], authors:[…] }` is a single subscription per relay with an
 * all-found early exit.
 *
 * Cached hits and cached misses are served without any network at all, so it
 * is safe to hand it the whole list every time.
 */
export function fetchProfilesFor(
  pubkeys: string[],
  relays?: string[],
): Promise<Map<string, ProfileMetadata>> {
  const useRelays = relays ?? DEFAULT_RELAYS;
  return withPool(useRelays, (pool) => fetchProfiles(pool, useRelays, pubkeys));
}

async function fetchProfiles(
  pool: import('nostr-tools').SimplePool,
  relays: string[],
  authors: string[],
  /** Fired with everything known after the FIRST kind:0 pass, before the
   *  NIP-65 outbox fallback runs. A surface that paints author names can show
   *  the majority immediately instead of holding all of them for the minority
   *  whose profile is not on the default set. Never fired when there is
   *  nothing to add. */
  onPartial?: (profiles: Map<string, ProfileMetadata>) => void,
): Promise<Map<string, ProfileMetadata>> {
  const out = new Map<string, ProfileMetadata>();
  if (!authors.length) return out;

  // 1. Serve from per-pubkey localStorage cache where possible. `null` means
  //    "we recently looked and they have no kind:0" — skip the fetch.
  //    `undefined` means stale or never cached — fetch.
  const toFetch: string[] = [];
  for (const pubkey of authors) {
    const cached = storage.profile.get(pubkey);
    if (cached === undefined) toFetch.push(pubkey);
    else if (cached !== null) out.set(pubkey, cached);
  }
  if (!toFetch.length) return out;

  // 2. First pass: stream kind:0 from the standard relay set unioned with the
  //    profile-outbox relays (purplepag.es etc.). The outbox relays exist
  //    specifically to host kind:0 for arbitrary authors, so this catches the
  //    common case where an author's profile isn't on DEFAULT_RELAYS.
  //    `collectEventsByAuthors` early-exits the moment all `toFetch` authors
  //    are seen, otherwise at aggregate EOSE, the quiet timer, or maxWait.
  //
  //    The quiet timer is load-bearing and used not to be. This pass was left
  //    at `quietMs = 0` on the theory that the all-found exit plus EOSE covered
  //    it. On the global feed the exit essentially never fires — it needs EVERY
  //    author, and measured on 2026-08-25 18 of 24 had no kind:0 on the default
  //    set — so the pass fell through to maxWait on every single load, and this
  //    ladder runs up to three of them in series.
  const firstRes = await collectEventsByAuthors(
    pool, withProfileOutbox(relays), { kinds: [0], authors: toFetch }, toFetch,
    FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS,
  );
  for (const [pubkey, profile] of newestProfilesByAuthor(firstRes.events)) {
    out.set(pubkey, profile);
    storage.profile.set(pubkey, profile);
  }
  if (onPartial && out.size) onPartial(out);

  // 3. NIP-65 fallback: for any author still missing, look up their write
  //    relays via kind:10002 and re-query kind:0 against the union. Cap the
  //    extra relay set so latency stays bounded.
  const missing = toFetch.filter((p) => !out.has(p));
  let fallbackRan = false;
  let fallbackHealthy = false;
  if (missing.length) {
    const extras = await fetchAuthorWriteRelays(pool, relays, missing);
    const cappedExtras = extras.slice(0, Math.max(0, 12 - relays.length));
    if (cappedExtras.length) {
      fallbackRan = true;
      const fbRes = await withExtraRelays(pool, relays, cappedExtras, (queryRelays) =>
        collectEventsByAuthors(
          pool, queryRelays, { kinds: [0], authors: missing }, missing,
          FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS,
        ),
      );
      fallbackHealthy = fbRes.allEosed && fbRes.gotAnyEvent;
      for (const [pubkey, profile] of newestProfilesByAuthor(fbRes.events)) {
        out.set(pubkey, profile);
        storage.profile.set(pubkey, profile);
      }
    }
  }

  // 4. Negative-cache anything still missing so a returning visitor doesn't
  //    re-issue the same lookups within the miss-TTL — but ONLY when the query
  //    responsible for that author was demonstrably healthy. "Healthy" =
  //    aggregate EOSE fired (not a maxWait timeout, so the absence is real) AND
  //    at least one event came back (so a relay blackout isn't mistaken for
  //    "nobody has a profile"). Without this gate a transient outage poisons
  //    every author with a 15-min miss and the feed shows raw npubs long after
  //    relays recover. A quiet-timer finish lands on the right side of this by
  //    construction: only `oneose` sets `allEosed`, so a scan that stopped on
  //    silence has not established that anybody is missing a profile. An author carried into the NIP-65 fallback is gated on
  //    the fallback's health (its own write relays are authoritative); one that
  //    wasn't is gated on the first pass.
  const firstHealthy = firstRes.allEosed && firstRes.gotAnyEvent;
  for (const p of toFetch) {
    if (out.has(p)) continue;
    const wentToFallback = fallbackRan && missing.includes(p);
    if (wentToFallback ? fallbackHealthy : firstHealthy) storage.profile.setMiss(p);
  }

  return out;
}
