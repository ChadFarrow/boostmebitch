// ---------------------------------------------------------------------------
// Kind 32333 as PC20-Nostr's `pc20-playlists.md` reads it: which form an event
// is, the newest version of an address, a delete, and whether a POINTER is
// trusted against the feed it names. The spec reader, in code.
//
// DELIBERATELY IMPORT-FREE, and ISOMORPHIC: the browser (an naddr that names a
// pointer, lib/nostr/playlists.ts), the server (the trust route and the collector,
// lib/playlist-trust.ts) and `node --experimental-strip-types` (the checks, and
// the PC20 conformance adapter `scripts/fixtures/playlists-adapter.mjs`) all load
// this one file. A feed reaches it as FACTS (`PlaylistFeedFacts`), already read
// out of the XML by `playlistFeedFacts` in lib/feed-xml.ts, so nothing here
// parses XML or touches the network.
//
// THE SAME FILE IS ON `main` AND ON `ui-batch`, byte for byte (plan "playlist
// directory and the Nostr update signal", PRs 4 and 6): the collector on main and
// the pointer writer on ui-batch both read pointers, and a second copy of the
// trust rule would drift. Change the pointer or the trust part on both, or not at
// all. The songs form may go to ui-batch first, and reaches main with the batch, as
// both tag orders did (2026-12-21): nothing on main reads `songs`.
//
// BMB's Nostr-only playlists keep their own, wider reader
// (`parsePlaylistEvent`, lib/nostr/playlist-event.ts): it applies BMB's text caps.
// This module decides only the FORM, and a pointer's trust; it never shows a songs
// event. Both read a song in either tag order (spec, "Songs", vector 11).
// ---------------------------------------------------------------------------

export const PLAYLIST_KIND = 32333;

const SHOW = 'podcast:guid:';
const ITEM = 'podcast:item:guid:';

/**
 * A playlist GUID as a key: two spellings that differ only in case are ONE GUID (spec,
 * "Trust"; Chad, 2026-12-16). Every compare, lookup and map of a playlist GUID goes
 * through this, the store's included: with one exact compare left, a copy of a stored
 * playlist's GUID in capitals passed for a new playlist. The medium has no such rule:
 * it is the fixed word `musicL`.
 */
export function playlistGuidKey(guid: string): string {
  return guid.toLowerCase();
}

/** The fields of a signed event this module reads. The signature is checked before. */
export interface PlaylistEventLike {
  kind: number;
  pubkey: string;
  created_at: number;
  id: string;
  tags: string[][];
}

export type PlaylistForm = 'tombstone' | 'pointer' | 'songs' | 'refused';

export interface ClassifiedPlaylist {
  /** Exactly one, in this order: tombstone, pointer, songs; anything else is refused. */
  form: PlaylistForm;
  /** `32333:<pubkey>:<d>`, or null when the event has no `d`. */
  address: string | null;
  title: string;
  /** Spec song pairs in tag order, each once. Always empty for a pointer, even with song tags. */
  songs: { feedGuid: string; itemGuid: string }[];
  /** A pointer's `r`: the https URL of the `musicL` feed that IS the playlist. */
  feedUrl: string | null;
  /** A pointer's `["i","podcast:guid:<G>"]` as it spells it, without the prefix; null when it has none. */
  feedGuid: string | null;
}

const first = (tags: string[][], name: string): string | undefined => {
  const t = tags.find((x) => Array.isArray(x) && x[0] === name);
  return t && typeof t[1] === 'string' ? t[1] : undefined;
};

function isHttps(u: string): boolean {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The one song a spec `i` tag names, in either order; position 1 says which:
 *   feed-first ['i', 'podcast:guid:F', 'podcast:item:guid:X']
 *   item-first ['i', 'podcast:item:guid:X', <URL hint, not read>, 'podcast:guid:F']
 * Nothing after the last of those positions is read.
 */
function songOf(tag: string[]): { feedGuid: string; itemGuid: string } | null {
  if (tag[0] !== 'i' || typeof tag[1] !== 'string') return null;
  const [feed, item] = tag[1].startsWith(ITEM) ? [tag[3], tag[1]] : [tag[1], tag[2]];
  if (typeof feed !== 'string' || typeof item !== 'string' || !feed.startsWith(SHOW) || !item.startsWith(ITEM)) return null;
  const feedGuid = feed.slice(SHOW.length);
  const itemGuid = item.slice(ITEM.length);
  return feedGuid && itemGuid ? { feedGuid, itemGuid } : null;
}

/**
 * One event, classified (spec, "Telling the forms apart"). A tombstone first, so
 * nothing else in it is read; then a pointer, whose song tags are NOT read (the
 * feed is the playlist); then songs. No `d`, no title, an `r` that is not https,
 * or nothing to read: refused.
 */
export function classifyPlaylist(ev: PlaylistEventLike): ClassifiedPlaylist {
  const out: ClassifiedPlaylist = { form: 'refused', address: null, title: '', songs: [], feedUrl: null, feedGuid: null };
  if (!ev || ev.kind !== PLAYLIST_KIND || !Array.isArray(ev.tags) || typeof ev.pubkey !== 'string') return out;
  const d = first(ev.tags, 'd');
  if (!d) return out;
  out.address = `${PLAYLIST_KIND}:${ev.pubkey}:${d}`;
  if (ev.tags.some((t) => Array.isArray(t) && t[0] === 'deleted' && t[1] === '1')) return { ...out, form: 'tombstone' };
  const title = (first(ev.tags, 'title') ?? '').trim();
  if (!title) return out;
  out.title = title;
  const r = first(ev.tags, 'r');
  if (r !== undefined) {
    if (!isHttps(r)) return out;
    const g = ev.tags.find((t) => Array.isArray(t) && t[0] === 'i' && t.length === 2 && typeof t[1] === 'string' && t[1].startsWith(SHOW));
    const guid = g ? g[1].slice(SHOW.length) : '';
    return { ...out, form: 'pointer', feedUrl: r, feedGuid: guid || null };
  }
  const seen = new Set<string>();
  for (const t of ev.tags) {
    if (!Array.isArray(t)) continue;
    const s = songOf(t);
    if (!s) continue;
    const k = `${s.feedGuid}\n${s.itemGuid}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.songs.push(s);
  }
  return out.songs.length ? { ...out, form: 'songs' } : out;
}

/** NIP-01 replaceable order: the later `created_at`; on a tie, the LOWEST id. */
export function newerVersion(a: { created_at: number; id: string }, b: { created_at: number; id: string } | null | undefined): boolean {
  if (!b) return true;
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id < b.id;
}

/**
 * The newest version of each address among `events` (spec, "Versions"). Pick the
 * newest FIRST, then classify it: a newer version that is refused hides the older
 * ones, and never brings an older playlist back.
 */
export function newestVersions<T extends PlaylistEventLike>(events: readonly T[]): T[] {
  const by = new Map<string, T>();
  for (const e of events) {
    const { address } = classifyPlaylist(e);
    if (!address) continue;
    if (newerVersion(e, by.get(address))) by.set(address, e);
  }
  return [...by.values()];
}

/** A NIP-09 kind 5, as far as a delete of an address goes. */
export interface DeleteLike {
  kind: number;
  pubkey: string;
  created_at: number;
  tags: string[][];
}

/**
 * True when `ev` (the newest version of its address) is a tombstone, or a kind 5
 * from its author names its address and is at least as new (spec, "Delete").
 */
export function playlistDeleted(ev: PlaylistEventLike, kind5s: readonly DeleteLike[]): boolean {
  const c = classifyPlaylist(ev);
  if (c.form === 'tombstone') return true;
  if (!c.address) return false;
  return kind5s.some((k) => k && k.kind === 5 && k.pubkey === ev.pubkey && k.created_at >= ev.created_at
    && Array.isArray(k.tags) && k.tags.some((t) => Array.isArray(t) && t[0] === 'a' && t[1] === c.address));
}

/**
 * What a reader takes from a feed's CHANNEL to trust a pointer: the keys its
 * `<podcast:txt purpose="npub|nostr">` tags name (hex), its `<podcast:guid>` and
 * its `<podcast:medium>`. `playlistFeedFacts` (lib/feed-xml.ts) reads them; the
 * store reads them for a feed this app serves (lib/playlist-trust.ts).
 */
export interface PlaylistFeedFacts {
  keys: string[];
  guid: string | null;
  medium: string | null;
}

/**
 * What a fetch of a pointer's `r` came to. `null`: it never answered (a timeout,
 * a refused address, a network error). `facts: null` with status 200: the body
 * was not an RSS feed.
 */
export type PlaylistFeedAnswer = { status: number; facts: PlaylistFeedFacts | null } | null;

export type PointerTrust = 'trusted' | 'refused' | 'unreadable' | 'deleted';

/**
 * A pointer checked against its feed (spec, "Trust"). Three checks, all on the
 * feed's channel: the feed names the event's pubkey, its `<podcast:guid>` equals
 * the pointer's `i` GUID in any case (`playlistGuidKey`), and its medium is exactly
 * `musicL`.
 * Only a 410 is a delete; a timeout, a 404, a 5xx or a body that is not a feed is
 * `unreadable`, which a reader keeps apart from `refused` (it shows nothing new
 * and keeps what it last trusted). A non-pointer is refused.
 */
export function pointerTrust(
  pointer: { pubkey: string; feedGuid: string | null },
  answer: PlaylistFeedAnswer,
): PointerTrust {
  if (!answer || typeof answer.status !== 'number') return 'unreadable';
  if (answer.status === 410) return 'deleted';
  if (answer.status !== 200 || !answer.facts) return 'unreadable';
  const f = answer.facts;
  if (!f.keys.includes(pointer.pubkey)) return 'refused';
  if (!pointer.feedGuid || !f.guid || playlistGuidKey(f.guid) !== playlistGuidKey(pointer.feedGuid)) return 'refused';
  if (f.medium !== 'musicL') return 'refused';
  return 'trusted';
}

/** `pointerTrust` for a whole event: anything but a pointer is refused before any feed is read. */
export function eventTrust(ev: PlaylistEventLike, answer: PlaylistFeedAnswer): PointerTrust {
  const c = classifyPlaylist(ev);
  if (c.form !== 'pointer') return 'refused';
  return pointerTrust({ pubkey: ev.pubkey, feedGuid: c.feedGuid }, answer);
}

/**
 * The pointers among `events` that name playlist GUID `guid`, in any case (spec, "A GUID is a
 * claim"). A songs event that holds a song of that feed is not one, though a
 * `#i` filter returns it. With `knownFeedUrl`, only a pointer whose `r` is that
 * URL: an attacker's own feed can claim a victim's GUID and still pass trust.
 */
export function pointersForGuid<T extends PlaylistEventLike>(events: readonly T[], guid: string, knownFeedUrl: string | null = null): T[] {
  const key = playlistGuidKey(guid);
  return events.filter((e) => {
    const c = classifyPlaylist(e);
    if (c.form !== 'pointer' || !c.feedGuid || playlistGuidKey(c.feedGuid) !== key) return false;
    return knownFeedUrl === null || c.feedUrl === knownFeedUrl;
  });
}
