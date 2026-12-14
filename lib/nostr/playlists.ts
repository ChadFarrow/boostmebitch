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
import { DEFAULT_RELAYS, fetchRelayList, resolvePublishRelays, sanitizeRelays } from './relays';
import { collectEventsDetailed } from './event-queries';
import { QUERY_MAX_WAIT_MS } from './pool';
import { assertPublished, publishSignedEvent, signAndPublish } from './publish';
import type { NostrIdentity } from './auth';
import { clientTag } from '../brand';
import { randomId } from '../util';
import type { PlaylistDraft } from '../community/rules';
import {
  NOSTR_PLAYLIST_KIND,
  buildPlaylistTemplate,
  buildTombstoneTemplate,
  deletedByKind5,
  newestPlaylistEvent,
  nextCreatedAt,
  nostrDraftFrom,
  nostrDraftFits as leafDraftFits,
  overBudget,
  parsePlaylistEvent,
  playlistAddress,
  relayHintAllowed,
  type ParsedNostrPlaylist,
  type PlaylistTemplate,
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
      relays: sanitizeRelays((relays ?? []).filter((u) => /^wss:\/\//i.test(u) && relayHintAllowed(u))).slice(0, 4),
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
  /** `answered`: the relays that answered the read (a write sends the new version there too). */
  | { state: 'found'; playlist: ParsedNostrPlaylist; event: Event; answered: string[]; complete: boolean }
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
  // The maker's own list is attacker-made too (anyone can name a pubkey): the same hint rule.
  const extra = sanitizeRelays((list?.write ?? []).filter((u) => !known.has(u) && relayHintAllowed(u))).slice(0, Math.max(0, MAX_READ_RELAYS - first.length));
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
  const complete = a.complete && b.complete;
  const answered = [...a.answeredRelays, ...b.answeredRelays];
  // Two versions seen means some relay holds an old one: hand it the newest,
  // once per tab, on the relays that answered. A replaceable event a relay
  // already holds is a no-op there. Only after a WHOLE read: a relay whose kind 5
  // answer timed out may have honoured a delete we did not see.
  if (complete && new Set(events.map((e) => e.id)).size > 1 && !rebroadcast.has(playlist.address)) {
    rebroadcast.add(playlist.address);
    void publishSignedEvent(newest, answered).catch(() => {});
  }
  return { state: 'found', playlist, event: newest, answered, complete };
}

// ---- writing ------------------------------------------------------------------
//
// Every write is `signAndPublish(..., { owner })` + `assertPublished`, to the
// maker's publish set and the relays that answered the last read
// (docs/claude-reference/relay-publishing.md). A playlist is ONE replaceable
// event per address, so a write replaces the version every relay serves; an
// edit therefore re-reads first and refuses a base that is no longer the newest.

/** The version an edit was made against: the newest event's `created_at` and id. */
export interface NostrBase { createdAt: number; id: string }

/** SAVE refused: another device or app wrote a newer version since the base. */
export class PlaylistChangedError extends Error {
  constructor(readonly newer: ParsedNostrPlaylist, readonly base: NostrBase) {
    super('This playlist was changed somewhere else');
    this.name = 'PlaylistChangedError';
  }
}
/** Not every relay answered, so the newest version is not known: nothing was written. */
export class PlaylistUnreadableError extends Error {
  constructor() { super('The relays did not answer. Nothing was saved.'); this.name = 'PlaylistUnreadableError'; }
}
/** Over `NOSTR_PLAYLIST_MAX_BYTES`: refused before the signer is asked. */
export class PlaylistTooLargeError extends Error {
  constructor() { super('This playlist is too large for one Nostr event.'); this.name = 'PlaylistTooLargeError'; }
}
/** The playlist was deleted, or no relay holds it any more. */
export class PlaylistGoneError extends Error {
  constructor() { super('This playlist is no longer on the relays.'); this.name = 'PlaylistGoneError'; }
}

/**
 * The newest version is the Nostr copy of an RSS playlist (it carries `r`):
 * its source is the stored row, so a Nostr-only SAVE would drop the feed
 * pointer and fork the two. The maker edits the row instead (`?id=`).
 */
export class PlaylistIsCopyError extends Error {
  constructor(readonly feed: string) { super('This playlist is the Nostr copy of an RSS playlist.'); this.name = 'PlaylistIsCopyError'; }
}

/** A new address's `d`: a random UUID (any unique string would do; the address is pubkey + d). */
function newD(): string {
  try { return crypto.randomUUID(); } catch { return randomId(); }
}

/** True when `draft` fits one event, as `publishNostrPlaylist` would build it (pinned in the leaf). */
export function nostrDraftFits(draft: PlaylistDraft, feed: string | null = null): boolean {
  return leafDraftFits(draft, clientTag(), feed);
}

function nowSec(): number { return Math.floor(Date.now() / 1000); }

async function send(template: PlaylistTemplate | { kind: number; created_at: number; tags: string[][]; content: string },
  identity: NostrIdentity, also: string[], signal?: AbortSignal): Promise<Event> {
  const relays = sanitizeRelays([...resolvePublishRelays(identity), ...also]).slice(0, 20);
  const note = assertPublished(await signAndPublish(template, relays, { owner: identity.pubkey, signal }), 'music playlist');
  return note.event;
}

/** The read cache now holds what this tab just wrote. */
function remember(address: string, r: NostrPlaylistRead): void {
  reads.set(address, { at: Date.now(), p: Promise.resolve(r) });
}

function found(ev: Event, answered: string[]): NostrPlaylistRead {
  const playlist = parsePlaylistEvent(ev, READ_DEPS);
  return playlist ? { state: 'found', playlist, event: ev, answered, complete: true } : { state: 'missing' };
}

/**
 * PUBLISH a new Nostr-only playlist. Returns its naddr and the base a later
 * SAVE starts from. Throws `PlaylistTooLargeError` before any signer prompt.
 */
export async function publishNostrPlaylist(draft: PlaylistDraft, identity: NostrIdentity, signal?: AbortSignal):
  Promise<{ naddr: string; d: string; address: string; base: NostrBase }> {
  const d = newD();
  const template = buildPlaylistTemplate(nostrDraftFrom(d, draft), nowSec(), clientTag());
  if (overBudget(template)) throw new PlaylistTooLargeError();
  const ev = await send(template, identity, [], signal);
  const address = playlistAddress(identity.pubkey, d);
  const naddr = encodePlaylistNaddr(identity.pubkey, d);
  remember(address, found(ev, []));
  return { naddr, d, address, base: { createdAt: ev.created_at, id: ev.id } };
}

/**
 * SAVE an edit of a Nostr-only playlist made against `base`. Re-reads every
 * relay first (never the cache): `unreadable` refuses, a newest version that
 * is not the base refuses with the newer one, a deleted or vanished playlist
 * refuses. The new version is later than the base even on a slow clock.
 */
export async function saveNostrPlaylist(naddr: string, draft: PlaylistDraft, base: NostrBase, identity: NostrIdentity,
  signal?: AbortSignal): Promise<{ base: NostrBase }> {
  const p = decodePlaylistNaddr(naddr);
  if (!p || p.pubkey !== identity.pubkey) throw new PlaylistGoneError();
  const template = buildPlaylistTemplate(nostrDraftFrom(p.d, draft), nextCreatedAt(nowSec(), base.createdAt), clientTag());
  if (overBudget(template)) throw new PlaylistTooLargeError();
  const r = await fetchNostrPlaylist(naddr, { fresh: true });
  if (r.state === 'unreadable') throw new PlaylistUnreadableError();
  if (r.state !== 'found') throw new PlaylistGoneError();
  if (r.playlist.feed) throw new PlaylistIsCopyError(r.playlist.feed);
  if (r.event.id !== base.id) throw new PlaylistChangedError(r.playlist, base);
  const ev = await send(template, identity, r.answered, signal);
  remember(p.address, found(ev, r.answered));
  return { base: { createdAt: ev.created_at, id: ev.id } };
}

/**
 * DELETE the playlist at (`identity`, `d`): first a tombstone (a newer version
 * with no songs and `['deleted','1']`, which a relay that ignores NIP-09 still
 * serves), then a NIP-09 kind 5 naming the address, no older than the
 * tombstone. Both must reach a relay. It does not refuse on a changed base:
 * the maker asked to delete whatever version is newest. A read that could not
 * finish still deletes, after now.
 */
export async function deleteNostrAddress(d: string, identity: NostrIdentity, signal?: AbortSignal,
  opts: { onlyIfPresent?: boolean } = {}): Promise<boolean> {
  const address = playlistAddress(identity.pubkey, d);
  const r = await fetchNostrPlaylist(encodePlaylistNaddr(identity.pubkey, d), { fresh: true });
  // An RSS playlist that never had a copy (every relay answered, none holds one)
  // gets no tombstone; a read that could not finish still deletes.
  if (opts.onlyIfPresent && (r.state === 'missing' || r.state === 'deleted')) return false;
  const newest = r.state === 'found' ? r.event.created_at : null;
  const also = r.state === 'found' ? r.answered : [];
  const tomb = await send(buildTombstoneTemplate(d, nextCreatedAt(nowSec(), newest), clientTag()), identity, also, signal);
  await send({
    kind: 5,
    created_at: Math.max(tomb.created_at, nowSec()),
    content: '',
    tags: [['a', address], ['k', String(NOSTR_PLAYLIST_KIND)], clientTag()],
  }, identity, also, signal);
  remember(address, { state: 'deleted' });
  return true;
}

/** What `mirrorPlaylist` did. `removed`: the playlist grew past one event, so its old copy was deleted. */
export type MirrorResult =
  | { state: 'sent'; naddr: string }
  | { state: 'too-large'; removed: boolean };

/**
 * The Nostr copy of a playlist hosted as RSS (Chad, 2026-12-14: "Any new ones
 * do both"). Its `d` is the stored playlist's id, so every device and every
 * SAVE lands on ONE address, and its text is what the SERVER stored (masked on
 * Buddy), so the two copies match. The stored row is the source of truth: this
 * replaces the copy on every SAVE, an edit made in another app included. It
 * merges nothing, so a read that could not finish does not stop it; the read
 * only keeps the new version after any newer clock. A playlist past the byte
 * budget gets NO copy, and a copy from before it grew is deleted, so no relay
 * serves an old song list as current.
 */
export async function mirrorPlaylist(id: string, stored: PlaylistDraft, feedUrl: string, identity: NostrIdentity,
  signal?: AbortSignal): Promise<MirrorResult> {
  const naddr = encodePlaylistNaddr(identity.pubkey, id);
  const address = playlistAddress(identity.pubkey, id);
  const r = await fetchNostrPlaylist(naddr, { fresh: true });
  const newest = r.state === 'found' ? r.event.created_at : null;
  const template = buildPlaylistTemplate(nostrDraftFrom(id, stored, feedUrl), nextCreatedAt(nowSec(), newest), clientTag());
  if (overBudget(template)) {
    if (r.state !== 'found') return { state: 'too-large', removed: false };
    await deleteNostrAddress(id, identity, signal);
    return { state: 'too-large', removed: true };
  }
  const ev = await send(template, identity, r.state === 'found' ? r.answered : [], signal);
  remember(address, found(ev, r.state === 'found' ? r.answered : []));
  return { state: 'sent', naddr };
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
    ...(pl.feed ? { nostrCopyOf: pl.feed } : {}),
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
