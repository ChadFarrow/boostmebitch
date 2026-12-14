// Nostr-only playlists (kind 30333) — the relay half. Browser-only.
//
// The wire format and every rule about what a reader trusts are in the
// import-free leaf `./playlist-event.ts`; this module only moves events.
// docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md.
//
// A Nostr playlist reaches the player as an ordinary `Podcast` whose `url` is its
// `naddr1…` (`nostrPlaylistPodcast`), so `loadPlaylistPage` (lib/podcast-meta.ts)
// — the one door `<EpisodeList>`, the `?playlist=` restore, shuffle and downloads
// all use — branches on that prefix and lands here. No server route reads the
// relays for the player.

import { nip19, type Event } from 'nostr-tools';
import type { Episode, Podcast } from '../types';
import type { PlaylistResponse } from '../podcast-meta';
import { fnvHash, httpUrl, playlistRowId } from '../util';
import { songIdsFit } from '../community/rules';
import { NOSTR_PLAYLISTS_ON } from '../nostr-playlists-flag';
import { textHoldsSecret } from './npub-input';
import { DEFAULT_RELAYS, fetchRelayList, sanitizeRelays } from './relays';
import { collectEventsDetailed } from './event-queries';
import { QUERY_MAX_WAIT_MS } from './pool';
import { publishSignedEvent } from './publish';
import {
  NOSTR_PLAYLIST_KIND,
  deletedByKind5,
  newestPlaylistEvent,
  parsePlaylistEvent,
  playlistAddress,
  type ParsedNostrPlaylist,
  type ReadDeps,
} from './playlist-event';

/** The shipping helpers the leaf's reader needs (it may import none of them). */
export const READ_DEPS: ReadDeps = { holdsSecret: textHoldsSecret, httpUrl, songFits: songIdsFit };

/** How many relays one read may name: hints, the maker's write set and the defaults. */
const MAX_READ_RELAYS = 12;

/** How many songs one page asks the batch route for (`PLAYLIST_PAGE_SIZE`). */
const PAGE = 50;

export interface NostrPlaylistPointer {
  pubkey: string;
  d: string;
  relays: string[];
  address: string;
}

/** True for a value that names a Nostr playlist rather than a feed URL or a guid. */
export { isNostrPlaylistRef } from '../util';

/**
 * The pointer an `naddr1…` holds, or null for anything that is not an naddr of
 * OUR kind. The relay hints are attacker-chosen (any page can mint an naddr), so
 * only `wss://` ones are kept, through `sanitizeRelays`, and at most four.
 */
export function decodePlaylistNaddr(naddr: string): NostrPlaylistPointer | null {
  try {
    const r = nip19.decode(naddr.trim());
    if (r.type !== 'naddr') return null;
    const { kind, pubkey, identifier, relays } = r.data;
    if (kind !== NOSTR_PLAYLIST_KIND || !/^[0-9a-f]{64}$/.test(pubkey) || !identifier) return null;
    return {
      pubkey,
      d: identifier,
      relays: sanitizeRelays((relays ?? []).filter((u) => /^wss:\/\//i.test(u))).slice(0, 4),
      address: playlistAddress(pubkey, identifier),
    };
  } catch {
    return null;
  }
}

export function encodePlaylistNaddr(pubkey: string, d: string, relays: string[] = []): string {
  return nip19.naddrEncode({ kind: NOSTR_PLAYLIST_KIND, pubkey, identifier: d, relays: relays.slice(0, 2) });
}

export type NostrPlaylistRead =
  | { state: 'found'; playlist: ParsedNostrPlaylist; event: Event }
  | { state: 'deleted' }
  /** Every relay asked answered, and none holds it. */
  | { state: 'missing' }
  /** Not every relay answered, and none that did holds it: NOT "there is none". */
  | { state: 'unreadable' };

interface RelayRead { events: Event[]; kind5s: Event[]; complete: boolean; answeredRelays: string[] }

async function readOn(relays: string[], p: NostrPlaylistPointer): Promise<RelayRead> {
  if (!relays.length) return { events: [], kind5s: [], complete: true, answeredRelays: [] };
  const [mine, dels] = await Promise.all([
    collectEventsDetailed(relays, { kinds: [NOSTR_PLAYLIST_KIND], authors: [p.pubkey], '#d': [p.d] }, QUERY_MAX_WAIT_MS,
      { pubkey: p.pubkey, kinds: [NOSTR_PLAYLIST_KIND], dTag: p.d }),
    collectEventsDetailed(relays, { kinds: [5], authors: [p.pubkey], '#a': [p.address] }, QUERY_MAX_WAIT_MS,
      { pubkey: p.pubkey, kinds: [5] }),
  ]);
  return {
    events: mine.events,
    kind5s: dels.events,
    // A delete we could not ask about is not an answer either.
    complete: mine.complete && dels.complete,
    answeredRelays: mine.answeredRelays,
  };
}

/** Each address's settled read, kept a minute (an `unreadable` is never kept). */
const READ_TTL_MS = 60_000;
const reads = new Map<string, { at: number; p: Promise<NostrPlaylistRead> }>();
/** Addresses whose newest version this tab already sent to the relays that lacked it. */
const rebroadcast = new Set<string>();

/**
 * One playlist, read from its naddr's relay hints, the maker's NIP-65 write
 * relays and `DEFAULT_RELAYS`, with the maker's kind 5 for the address asked on
 * the same relays (spec, "Edit and delete"). The newest version wins
 * (`newestPlaylistEvent`); a tombstone or a kind 5 at least as new reads as
 * deleted. Only a read where every relay answered may say `missing`
 * (docs/claude-reference/relay-publishing.md, "an absence you did not observe").
 */
export function fetchNostrPlaylist(naddr: string, opts: { fresh?: boolean } = {}): Promise<NostrPlaylistRead> {
  const p = decodePlaylistNaddr(naddr);
  if (!p || !NOSTR_PLAYLISTS_ON) return Promise.resolve({ state: 'missing' });
  const held = reads.get(p.address);
  if (!opts.fresh && held && Date.now() - held.at < READ_TTL_MS) return held.p;
  const run = readPlaylist(p);
  reads.set(p.address, { at: Date.now(), p: run });
  void run.then((r) => { if (r.state === 'unreadable' && reads.get(p.address)?.p === run) reads.delete(p.address); });
  return run;
}

async function readPlaylist(p: NostrPlaylistPointer): Promise<NostrPlaylistRead> {
  const first = sanitizeRelays([...p.relays, ...DEFAULT_RELAYS]).slice(0, MAX_READ_RELAYS);
  // The maker's write relays are asked AT THE SAME TIME as the first read, so a
  // playlist on the defaults costs one round, not two.
  const [a, list] = await Promise.all([readOn(first, p), fetchRelayList(p.pubkey).catch(() => null)]);
  const known = new Set(first);
  const extra = sanitizeRelays((list?.write ?? []).filter((u) => !known.has(u))).slice(0, Math.max(0, MAX_READ_RELAYS - first.length));
  const b = await readOn(extra, p);
  const events = [...a.events, ...b.events];
  const kind5s = [...a.kind5s, ...b.kind5s];
  const newest = newestPlaylistEvent(events);
  if (!newest) return a.complete && b.complete ? { state: 'missing' } : { state: 'unreadable' };
  const playlist = parsePlaylistEvent(newest, READ_DEPS);
  // A version the reader refuses (a secret in its text, a title past its cap) is
  // not shown, and is not "deleted" either: to this reader there is none.
  if (!playlist) return { state: 'missing' };
  if (playlist.deleted || deletedByKind5(newest, playlist.address, kind5s)) return { state: 'deleted' };
  // Two versions seen means some relay holds an old one: hand it the newest,
  // once per tab, on the relays that answered. A replaceable event a relay
  // already holds is a no-op there.
  if (new Set(events.map((e) => e.id)).size > 1 && !rebroadcast.has(playlist.address)) {
    rebroadcast.add(playlist.address);
    void publishSignedEvent(newest, [...a.answeredRelays, ...b.answeredRelays]).catch(() => {});
  }
  return { state: 'found', playlist, event: newest };
}

/**
 * The `Podcast` a Nostr playlist plays as. `url` is the naddr — what the URL
 * mirror writes as `?playlist=` and what `loadPlaylistPage` branches on. A
 * negative id that cannot collide with a Podcast Index id (`-fnvHash`, the
 * repo's "not a PI record" convention), `isPreview` so no `?feed=<id>` is
 * written, NO `podcastGuid` and NO `value`: the playlist is a container that is
 * never a song's parent, so nothing falls back to it to pay (docs/feeds.md).
 */
export function nostrPlaylistPodcast(pl: ParsedNostrPlaylist, naddr: string): Podcast {
  return {
    id: -(fnvHash(pl.address) || 1),
    title: pl.title || 'Untitled playlist',
    author: pl.maker || undefined,
    description: pl.description,
    image: pl.image ?? undefined,
    artwork: pl.image ?? undefined,
    url: naddr,
    medium: 'musicL',
    isPreview: true,
    nostrNpubs: [{ npub: nip19.npubEncode(pl.pubkey), pubkey: pl.pubkey }],
  } as Podcast;
}

function placeholder(feedGuid: string, itemGuid: string, unresolved: NonNullable<Episode['unresolved']>): Episode {
  return {
    id: playlistRowId(feedGuid, itemGuid),
    guid: itemGuid,
    podcastGuid: feedGuid,
    title: '',
    enclosureUrl: '',
    feedId: 0,
    unresolved,
  } as Episode;
}

/**
 * One page of a Nostr playlist, in the shape `/api/playlist` answers, so every
 * reader of `loadPlaylistPage` takes it unchanged. The rows come from
 * `/api/episode-by-guid/batch` exactly as the route resolves an RSS playlist:
 * a key the batch answer does not carry is `could-not-ask` (retryable), a
 * `null` is `not-found`. The leaf already dropped every pair the batch route
 * would refuse (`songIdsFit`), so no row is forever retryable.
 */
export async function loadNostrPlaylistPage(source: { feedUrl: string; offset?: number; limit?: number }): Promise<PlaylistResponse> {
  if (!NOSTR_PLAYLISTS_ON) return { error: 'Nostr playlists are off on this site' };
  const r = await fetchNostrPlaylist(source.feedUrl);
  if (r.state === 'deleted') return { error: 'This playlist was deleted' };
  if (r.state === 'missing') return { error: 'This playlist was not found on the relays' };
  if (r.state === 'unreadable') return { error: 'The relays did not answer. Try again.' };
  const { playlist } = r;
  const podcast = nostrPlaylistPodcast(playlist, source.feedUrl.trim());
  const offset = Math.max(0, Math.floor(source.offset ?? 0));
  const limit = Math.min(100, Math.max(1, Math.floor(source.limit ?? PAGE)));
  const page = playlist.songs.slice(offset, offset + limit);
  const total = playlist.songs.length;
  const nextOffset = offset + page.length < total ? offset + page.length : null;
  if (!page.length) return { podcast, episodes: [], total, offset, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null };
  let answer: Record<string, Episode | null> = {};
  try {
    const res = await fetch('/api/episode-by-guid/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refs: page }),
    });
    if (res.ok) answer = ((await res.json()) as { episodes?: Record<string, Episode | null> }).episodes ?? {};
  } catch { /* every row reads as could-not-ask */ }
  const episodes: Episode[] = [];
  let notFound = 0;
  let couldNotAsk = 0;
  for (const s of page) {
    const key = `${s.feedGuid}:${s.itemGuid}`;
    if (!Object.hasOwn(answer, key)) { couldNotAsk += 1; episodes.push(placeholder(s.feedGuid, s.itemGuid, 'could-not-ask')); continue; }
    const ep = answer[key];
    if (ep) episodes.push(ep);
    else { notFound += 1; episodes.push(placeholder(s.feedGuid, s.itemGuid, 'not-found')); }
  }
  return { podcast, episodes, total, offset, nextOffset, notFound, couldNotAsk, sourceShow: null };
}
