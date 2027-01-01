// Nostr-only playlists (kind 32333) — the relay half. Browser-only.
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
import { OWN_RELAY } from '../beta';
import { storage } from '../storage';
import type { Episode, Podcast } from '../types';
import type { PlaylistResponse } from '../podcast-meta';
import { fnvHash, httpUrl, playlistRowId } from '../util';
import { songIdsFit } from '../community/rules';
import { NOSTR_PLAYLISTS_ON, NOSTR_PLAYLIST_POINTERS_ON } from '../nostr-playlists-flag';
import { classifyPlaylist, type PointerTrust } from '../playlist-pointer';
import { textHoldsSecret } from './npub-input';
import { DEFAULT_RELAYS, besideOwn, fetchRelayList, resolvePublishRelays, sanitizeRelays } from './relays';
import { collectBesideOwn, ownSend } from './own-relay';
import { QUERY_MAX_WAIT_MS } from './pool';
import { afterList, asSigned, assertRemoved } from './own-list';
import { assertPublished, publishSignedEvent, signAndPublish } from './publish';
import type { NostrIdentity } from './auth';
import { BRAND, clientTag } from '../brand';
import { randomId } from '../util';
import type { PlaylistDraft } from '../community/rules';
import {
  NOSTR_PLAYLIST_KIND,
  buildPlaylistTemplate,
  buildPointerTemplate,
  buildTombstoneTemplate,
  pointerIsCurrent,
  type PointerDraft,
  deletedByKind5,
  newestPlaylistEvent,
  nextCreatedAt,
  moderatorsFrom,
  moderationHides,
  moderationTagsAfter,
  parseModeration,
  playlistsFromScan,
  BUDDY_PLAYLIST_MODERATION_D,
  PLAYLIST_MODERATION_D,
  PLAYLIST_MODERATION_KIND,
  PLAYLIST_MODERATOR_PUBKEYS,
  type ModerationAction,
  type PlaylistModeration,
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
  | { state: 'found'; playlist: ParsedNostrPlaylist; event: Event; answered: string[]; complete: boolean;
      /** Only the app's own relay gave this version (`dateOver`, own-list.ts). */
      ownAlone?: boolean }
  /** `at`: the newest `created_at` seen for the address (a version or a kind 5), for a writer's next version. */
  | { state: 'deleted'; at?: number }
  /** Every relay asked answered, and none holds it (`at`: a version it refuses, if one was seen).
   *  `ownSilent`: the app's own relay did not answer, and it can hold one that was saved in an outage. */
  | { state: 'missing'; at?: number; ownSilent?: boolean }
  /** Not every relay answered, and none that did holds it: NOT "there is none". */
  | { state: 'unreadable' };

interface RelayRead { events: Event[]; kind5s: Event[]; complete: boolean; answeredRelays: string[]; ownOnly: Set<string>; ownSilent: boolean }

async function readOn(asked: string[], p: NostrPlaylistPointer): Promise<RelayRead> {
  const relays = besideOwn(asked);
  if (!relays.length) return { events: [], kind5s: [], complete: true, answeredRelays: [], ownOnly: new Set(), ownSilent: false };
  // `before` true: a write can follow, so the app's own relay always gets its second.
  const [mine, dels] = await Promise.all([
    collectBesideOwn(relays, { kinds: [NOSTR_PLAYLIST_KIND], authors: [p.pubkey], '#d': [p.d] }, QUERY_MAX_WAIT_MS,
      { pubkey: p.pubkey, kinds: [NOSTR_PLAYLIST_KIND], dTag: p.d }, true),
    collectBesideOwn(relays, { kinds: [5], authors: [p.pubkey], '#a': [p.address] }, QUERY_MAX_WAIT_MS,
      { pubkey: p.pubkey, kinds: [5] }, true),
  ]);
  return {
    events: mine.events,
    kind5s: dels.events,
    // A delete we could not ask about is not an answer either.
    complete: mine.complete && dels.complete,
    answeredRelays: mine.answeredRelays,
    ownOnly: mine.ownOnly,
    ownSilent: mine.ownSilent,
  };
}

/** Each address's settled read, kept a minute (an `unreadable` is never kept). */
const READ_TTL_MS = 60_000;
const reads = new Map<string, { at: number; p: Promise<NostrPlaylistRead> }>();
/** The versions (event ids) that this tab already sent to the relays that lacked them. */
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
  return readCached(p, opts);
}

/**
 * True when this deploy writes kind 32333 at all: the Nostr-only playlists, or
 * only the pointers of RSS playlists (`NOSTR_PLAYLIST_POINTERS_ON`, which www and
 * beta turn on with the Nostr-only playlists still off).
 */
const WRITES_ON = NOSTR_PLAYLISTS_ON || NOSTR_PLAYLIST_POINTERS_ON;

/**
 * A WRITER's read of its own address, fresh: the same read as a link's, but not
 * behind the reader's switch, so the pointer switch alone still finds the
 * version it replaces (a later `created_at`, also on a slow clock) and the copy
 * a DELETE must tombstone. `missing` when this deploy writes nothing.
 */
function readOwn(pubkey: string, d: string): Promise<NostrPlaylistRead> {
  if (!WRITES_ON) return Promise.resolve({ state: 'missing' });
  return readCached({ pubkey, d, relays: [], address: playlistAddress(pubkey, d) }, { fresh: true });
}

/** The newest `created_at` a read saw for the address: what a new version must come after. */
function writeBase(r: NostrPlaylistRead): number | null {
  if (r.state === 'found') return r.event.created_at;
  if (r.state === 'deleted' || r.state === 'missing') return r.at ?? null;
  return null;
}

function readCached(p: NostrPlaylistPointer, opts: { fresh?: boolean }): Promise<NostrPlaylistRead> {
  const held = reads.get(p.address);
  if (!opts.fresh && held && Date.now() - held.at < READ_TTL_MS) return held.p;
  const run = readPlaylist(p);
  reads.set(p.address, { at: Date.now(), p: run });
  void run.then((r) => { if (cannotTell(r) && reads.get(p.address)?.p === run) reads.delete(p.address); });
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
  // The newest time this address has, a kind 5 included: a writer's next version
  // must come after it, or a reader takes the address as still deleted. Counted
  // before the "none" answer: a relay that honours NIP-09 drops the deleted
  // versions and keeps only the kind 5.
  const deletes = kind5s
    .filter((e) => e.pubkey === p.pubkey && e.tags.some((t) => t[0] === 'a' && t[1] === p.address))
    .map((e) => e.created_at);
  if (!newest) {
    if (!(a.complete && b.complete)) return { state: 'unreadable' };
    return { state: 'missing', ...(deletes.length ? { at: Math.max(...deletes) } : a.ownSilent && { ownSilent: true }) };
  }
  const at = Math.max(newest.created_at, ...deletes);
  const complete = a.complete && b.complete;
  const answered = [...a.answeredRelays, ...b.answeredRelays];
  const gone = kind5s.find((k) => deletedByKind5(newest, p.address, [k]));
  // Only the app's own relay holds a version: the others were gone when it was saved, or this one
  // was when a newer one or the delete went out.
  const ofOwn = (e: Event) => [a, b].every((x) => x.ownOnly.has(e.id) || !x.events.some((o) => o.id === e.id));
  const onlyOwn = events.some(ofOwn);
  const word = gone ?? newest;
  /** The newest word on this address, once per tab, to the relays that answered. The app's own
   *  gets it only when it holds a version: it takes 10 new keys a day from one address, and the
   *  playlists that a visitor opens are of strangers.
   *
   *  It is a copy of the others, so it gets the word of a read that is not whole too: a playlist
   *  that was removed on a site that does not write there must not stay because one relay is down. */
  const passOn = () => {
    const once = complete ? word.id : `own ${word.id}`;
    if (rebroadcast.has(once) || (!complete && (!onlyOwn || (!gone && ofOwn(newest))))) return;
    // Somebody asked to remove it, and no relay did. It stays where it is until the next press.
    if (!gone && !newest.tags.some((t) => t[0] === 'deleted') && storage.askedGone.has(p.address)) return;
    rebroadcast.add(once);
    void publishSignedEvent(asSigned(word), complete ? answered : [], 'all', undefined, onlyOwn ? ownSend() : null).catch(() => {});
  };
  const playlist = parsePlaylistEvent(newest, READ_DEPS);
  // A version the reader refuses (a secret in its text, a title past its cap) is
  // not shown, and is not "deleted" either: to this reader there is none.
  if (!playlist) return { state: 'missing', at };
  if (playlist.deleted || gone) {
    if (onlyOwn) passOn();
    return { state: 'deleted', at };
  }
  // Two versions seen means some relay holds an old one: hand it the newest,
  // once per tab, on the relays that answered. A replaceable event a relay
  // already holds is a no-op there. Only after a WHOLE read: a relay whose kind 5
  // answer timed out may have honoured a delete we did not see.
  if (onlyOwn || new Set(events.map((e) => e.id)).size > 1) passOn();
  return { state: 'found', playlist, event: newest, answered, complete, ownAlone: ofOwn(newest) };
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
  identity: NostrIdentity, also: string[], signal?: AbortSignal, what = 'music playlist', assert = assertPublished): Promise<Event> {
  const relays = sanitizeRelays([...resolvePublishRelays(identity), ...also]).slice(0, 20);
  const note = assert(await signAndPublish(template, relays, { owner: identity.pubkey, signal, own: assert === assertRemoved ? afterList(ownSend()) : ownSend() }), what);
  return note.event;
}

/** The read cache now holds what this tab just wrote. */
function remember(address: string, r: NostrPlaylistRead): void {
  storage.askedGone.set(address, false);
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
  if (cannotTell(r)) throw new PlaylistUnreadableError();
  if (r.state !== 'found') throw new PlaylistGoneError();
  if (r.playlist.feed) throw new PlaylistIsCopyError(r.playlist.feed);
  if (r.event.id !== base.id) throw new PlaylistChangedError(r.playlist, base);
  // Over a version that the app's own relay alone gave: a newer one on a relay that is down wins.
  const ev = await send(r.ownAlone ? { ...template, created_at: base.createdAt + 1 } : template, identity, r.answered, signal);
  remember(p.address, found(ev, r.answered));
  return { base: { createdAt: ev.created_at, id: ev.id } };
}

/** Nobody can say "it is not there": a relay did not answer, the app's own one included. */
export const cannotTell = (r: NostrPlaylistRead): boolean => r.state === 'unreadable' || (r.state === 'missing' && !!r.ownSilent);

/** What the playlist form knows about a playlist's own entry on Nostr. */
export type NostrEntry = 'on-nostr' | 'not-on-nostr' | 'unknown';

/**
 * Whether this account's playlist `d` is on Nostr now, for the playlist form: a READ, so
 * nothing is signed (the read can pass on a version this key already signed to a relay
 * that holds an older one, as every read of a playlist does). `unknown`: no version was
 * found and not every relay answered, so "not on Nostr" cannot be claimed.
 */
export async function playlistOnNostr(pubkey: string, d: string): Promise<NostrEntry> {
  return (await playlistEntry(pubkey, d)).state;
}

/**
 * `playlistOnNostr`, and whether the entry is already what `now` would send: the pointer
 * of `pointPlaylist` (feed, GUID, title) with the same picture. False without `now`, and
 * for the full copy of the alpha switch, whose songs only a new copy can bring up to date.
 */
export async function playlistEntry(pubkey: string, d: string, now?: PointerDraft):
  Promise<{ state: NostrEntry; current: boolean }> {
  const r = await readOwn(pubkey, d);
  if (r.state !== 'found') return { state: cannotTell(r) ? 'unknown' : 'not-on-nostr', current: false };
  const image = r.event.tags.find((t) => t[0] === 'image')?.[1] ?? null;
  return { state: 'on-nostr', current: !!now && pointerIsCurrent(r.event, now) && image === now.image };
}

/**
 * DELETE the playlist at (`identity`, `d`): first a tombstone (a newer version
 * with no songs and `['deleted','1']`, which a relay that ignores NIP-09 still
 * serves), then a NIP-09 kind 5 naming the address, no older than the
 * tombstone. Both must reach a relay, and not only the app's own: the playlist would still
 * stand on every other one. It does not refuse on a changed base:
 * the maker asked to delete whatever version is newest. A read that could not
 * finish still deletes, after now, unless `unread: 'skip'`.
 *
 * `onlyIfPresent` (the DELETE of an RSS playlist, which may never have been sent):
 * nothing is signed when every relay answered and none holds a version. `unread: 'skip'`
 * signs nothing either when the read could not finish and found nothing (`'unknown'`):
 * the playlist form passes it when this account never said yes to Nostr for it, so a
 * delete never puts a first public event about a playlist under the user's key (Chad,
 * 2026-12-20).
 */
export async function deleteNostrAddress(d: string, identity: NostrIdentity, signal?: AbortSignal,
  opts: { onlyIfPresent?: boolean; unread?: 'delete' | 'skip' } = {}): Promise<'sent' | 'none' | 'unknown'> {
  const address = playlistAddress(identity.pubkey, d);
  // Before the read, so that the read does not send the playlist to a relay first.
  if (OWN_RELAY) storage.askedGone.set(address, true);
  const r = await readOwn(identity.pubkey, d);
  // An RSS playlist that never had a copy (every relay answered, none holds one)
  // gets no tombstone; a read that could not finish still deletes, unless told not to.
  const unread = cannotTell(r);
  if (opts.onlyIfPresent && !unread && (r.state === 'missing' || r.state === 'deleted')) {
    // Nobody has it, nor a removal of it, and the app's own relay answered: nothing to hold back.
    if (r.state === 'missing' && r.at === undefined) storage.askedGone.set(address, false);
    return 'none';
  }
  if (opts.unread === 'skip' && unread) return 'unknown';
  const also = r.state === 'found' ? r.answered : [];
  const tomb = await send(buildTombstoneTemplate(d, nextCreatedAt(nowSec(), writeBase(r)), clientTag()), identity, also, signal, undefined, assertRemoved);
  const kind5 = await send({
    kind: 5,
    created_at: Math.max(tomb.created_at, nowSec()),
    content: '',
    tags: [['a', address], ['k', String(NOSTR_PLAYLIST_KIND)], clientTag()],
  }, identity, also, signal, undefined, assertRemoved);
  remember(address, { state: 'deleted', at: kind5.created_at });
  return 'sent';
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

/** What `pointPlaylist` did. `unchanged`: the relays already hold this pointer, and the SAVE changed nothing. */
export type PointerResult = { state: 'sent' | 'unchanged'; naddr: string };

/**
 * The POINTER of a playlist hosted as RSS (`NOSTR_PLAYLIST_POINTERS_ON`; PC20-Nostr
 * `pc20-playlists.md`): its feed URL, feed GUID, title and cover at `d` = the
 * stored playlist's id, and no songs, so it has no size limit and replaces the full
 * copy (and an old copy's songs) at the same address. Sent AFTER the SAVE answered:
 * the route has stored the row and dropped the feed's CDN copy by then, so a reader
 * that fetches on this signal gets the new feed.
 *
 * `changed`: the SAVE changed what the feed says (a PUBLISH always does). A SAVE
 * that changed nothing sends nothing, unless the relays answered and do not hold
 * this pointer (a send that failed before, or the old full copy). Every new version
 * is later than the newest the read saw, a kind 5 included, also on a slow clock.
 * The read merges nothing, so one that could not finish does not stop a change.
 */
export async function pointPlaylist(p: PointerDraft, identity: NostrIdentity, opts: { changed: boolean },
  signal?: AbortSignal): Promise<PointerResult> {
  const address = playlistAddress(identity.pubkey, p.d);
  const naddr = encodePlaylistNaddr(identity.pubkey, p.d);
  const r = await readOwn(identity.pubkey, p.d);
  if (!opts.changed && (r.state === 'unreadable' || (r.state === 'found' && pointerIsCurrent(r.event, p)))) {
    return { state: 'unchanged', naddr };
  }
  const answered = r.state === 'found' ? r.answered : [];
  const ev = await send(buildPointerTemplate(p, nextCreatedAt(nowSec(), writeBase(r)), clientTag()), identity, answered,
    signal, 'music playlist pointer');
  remember(address, found(ev, answered));
  return { state: 'sent', naddr };
}

/** A verdict this tab already has, a minute (an `unreadable` is never kept). */
const TRUST_TTL_MS = 60_000;
const verdicts = new Map<string, { at: number; v: PointerTrust }>();

/**
 * Whether the feed a pointer names answers for the key that signed it
 * (`/api/nostr/playlist-trust`, which reads the feed through `safeFetch`; the
 * browser cannot read another origin's feed). A failed request is `unreadable`:
 * "could not ask", never "refused".
 */
async function pointerVerdict(pubkey: string, feedUrl: string, feedGuid: string | null): Promise<PointerTrust> {
  if (!feedGuid) return 'refused';
  const key = `${pubkey}\n${feedUrl}\n${feedGuid}`;
  const held = verdicts.get(key);
  if (held && Date.now() - held.at < TRUST_TTL_MS) return held.v;
  let v: PointerTrust = 'unreadable';
  try {
    const q = new URLSearchParams({ url: feedUrl, pubkey, guid: feedGuid });
    const res = await fetch(`/api/nostr/playlist-trust?${q}`);
    const body = res.ok ? (await res.json()) as { verdict?: unknown } : null;
    if (body && (body.verdict === 'trusted' || body.verdict === 'refused' || body.verdict === 'deleted' || body.verdict === 'unreadable')) {
      v = body.verdict;
    }
  } catch { /* unreadable */ }
  if (v !== 'unreadable') verdicts.set(key, { at: Date.now(), v });
  return v;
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
  if (cannotTell(r)) return { error: 'The relays did not answer. Try again.' };
  if (r.state !== 'found') return { error: 'This playlist was not found on the relays' };
  // A hide on this site (spec, "Moderation without the database"). A hide list
  // that cannot be read shows the playlist: the link was shared on purpose, and
  // withholding it on a flaky relay reads as "gone" (plan, Task 4 ruling).
  const mod = await readModeration();
  if (mod.state === 'ok' && moderationHides(mod.mod, r.playlist.address, r.playlist.pubkey)) {
    return { error: 'This playlist is hidden on this site' };
  }
  // A POINTER (PC20-Nostr `pc20-playlists.md`, with the pointer switch on) opens
  // only through the trust rule: its feed must name the key that signed it, carry
  // the pointer's GUID and be `musicL`. Anyone can sign an event whose `r` names any
  // feed. A 410 is a delete, also with no delete event; a feed that does not answer
  // is "try again", never "deleted" and never "refused". An `r` that is not https
  // is refused before anything is asked.
  if (NOSTR_PLAYLIST_POINTERS_ON && r.event.tags.some((t) => t[0] === 'r')) {
    const c = classifyPlaylist(r.event);
    if (c.form !== 'pointer' || !c.feedUrl) return { error: 'This playlist does not match its feed, so it is not shown' };
    const v = await pointerVerdict(r.event.pubkey, c.feedUrl, c.feedGuid);
    if (v === 'deleted') return { error: 'This playlist was deleted' };
    if (v === 'unreadable') return { error: 'The playlist\'s feed did not answer. Try again.' };
    if (v !== 'trusted') return { error: 'This playlist does not match its feed, so it is not shown' };
    const { loadPlaylistPage } = await import('../podcast-meta');
    return loadPlaylistPage({ ...source, feedUrl: c.feedUrl });
  }
  // The Nostr copy of an RSS playlist (`['r', <feed>]`) opens through that feed: the
  // stored row is the authority, so an admin delete or ban that closes the feed closes
  // this link too, and the songs are what the feed lists now (security review, #912).
  // Opening any feed by URL is what `?playlist=<feed URL>` already does.
  if (r.playlist.feed) {
    const { loadPlaylistPage } = await import('../podcast-meta');
    return loadPlaylistPage({ ...source, feedUrl: r.playlist.feed });
  }
  const playlist = await maskForBrand(r.playlist);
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

// ---- Buddy's words ---------------------------------------------------------------
//
// The RSS route masks profanity when it STORES a Buddy playlist; a Nostr playlist
// has no store, so Buddy masks when it SHOWS one (spec, "Brand differences"). Only
// the display mapping: the cached read (`fetchNostrPlaylist`) stays raw, because
// the maker's edit form reads it and a SAVE would publish the asterisks.

/** The playlist as this brand shows it: on Buddy, its words masked. */
export async function maskForBrand(pl: ParsedNostrPlaylist): Promise<ParsedNostrPlaylist> {
  if (BRAND.id !== 'buddy') return pl;
  const { cleanText } = await import('../community/clean-text');
  return { ...pl, title: cleanText(pl.title), description: cleanText(pl.description), maker: cleanText(pl.maker) };
}

// ---- moderation ------------------------------------------------------------------
//
// A read filter, signed by a moderator's own key on /admin (D4); the site key and
// the server sign nothing. One kind 30078 per moderator and `d`; a reader unions
// them. Buddy also reads its own `d`, so it can hide more than BMB.

/** The moderators this build reads (hex): the public constant, plus a dev server's test list. */
export function playlistModerators(): string[] {
  return moderatorsFrom(PLAYLIST_MODERATOR_PUBKEYS, process.env.NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST, process.env.NODE_ENV);
}

/** The moderation `d` tags this brand reads, and the one its /admin writes. */
function moderationReadD(): string[] {
  return BRAND.id === 'buddy' ? [PLAYLIST_MODERATION_D, BUDDY_PLAYLIST_MODERATION_D] : [PLAYLIST_MODERATION_D];
}
function moderationWriteD(): string {
  return BRAND.id === 'buddy' ? BUDDY_PLAYLIST_MODERATION_D : PLAYLIST_MODERATION_D;
}

export type ModerationRead =
  | { state: 'ok'; mod: PlaylistModeration }
  /** Not every relay answered: a hide may be missing, so nothing that needs the list shows. */
  | { state: 'degraded' }
  /** This build has no moderator: nothing is hidden, and "Everyone" does not show. */
  | { state: 'none' };

/** The relays a moderation event is read from and written beside. */
async function moderationRelays(mods: string[]): Promise<string[]> {
  const lists = await Promise.all(mods.map((m) => fetchRelayList(m).catch(() => null)));
  const extra = lists.flatMap((l) => (l?.write ?? []).filter((u) => relayHintAllowed(u)));
  return besideOwn(sanitizeRelays([...DEFAULT_RELAYS, ...extra])).slice(0, MAX_READ_RELAYS);
}

const MOD_TTL_MS = 60_000;
let modRead: { at: number; p: Promise<ModerationRead> } | null = null;

/**
 * The union of the moderators' lists. `ok` only when every relay reached
 * answered (zero reached is not an answer); an absent event on a whole read is
 * an empty list. With no moderator it asks no relay at all.
 */
export function readModeration(opts: { fresh?: boolean } = {}): Promise<ModerationRead> {
  if (!NOSTR_PLAYLISTS_ON) return Promise.resolve({ state: 'none' });
  const mods = playlistModerators();
  if (!mods.length) return Promise.resolve({ state: 'none' });
  if (!opts.fresh && modRead && Date.now() - modRead.at < MOD_TTL_MS) return modRead.p;
  const run = (async (): Promise<ModerationRead> => {
    const relays = await moderationRelays(mods);
    const r = await collectBesideOwn(relays,
      { kinds: [PLAYLIST_MODERATION_KIND], authors: mods, '#d': moderationReadD() }, QUERY_MAX_WAIT_MS);
    // No relay of the list is there: the list that the app's own relay holds is enough, "none" is not.
    if (!r.complete && (r.reached || !r.events.length)) return { state: 'degraded' };
    // parseModeration checks each event's own pubkey and `d`, not only the filter.
    return { state: 'ok', mod: parseModeration(r.events, mods, moderationReadD()) };
  })().catch((): ModerationRead => ({ state: 'degraded' }));
  modRead = { at: Date.now(), p: run };
  void run.then((m) => { if (m.state === 'degraded' && modRead?.p === run) modRead = null; });
  return run;
}

/** The moderator's own list could not be read whole: nothing was changed. */
export class ModerationUnreadableError extends Error {
  constructor() { super('Could not read the current list. Nothing was changed.'); this.name = 'ModerationUnreadableError'; }
}
export class NotModeratorError extends Error {
  constructor() { super('This account is not a moderator on this site.'); this.name = 'NotModeratorError'; }
}

/**
 * One change to the signed-in moderator's OWN list: read it whole, merge the
 * change, publish a newer version (favorites rules: never on a degraded read,
 * `owner`, `assertPublished`, `created_at` after the version read).
 */
export async function moderatePlaylist(action: ModerationAction, identity: NostrIdentity, signal?: AbortSignal): Promise<void> {
  if (!playlistModerators().includes(identity.pubkey)) throw new NotModeratorError();
  const d = moderationWriteD();
  const relays = await moderationRelays([identity.pubkey]);
  const r = await collectBesideOwn(relays, { kinds: [PLAYLIST_MODERATION_KIND], authors: [identity.pubkey], '#d': [d] },
    QUERY_MAX_WAIT_MS, { pubkey: identity.pubkey, kinds: [PLAYLIST_MODERATION_KIND], dTag: d }, true);
  if (!r.complete) throw new ModerationUnreadableError();
  const mine = r.events.filter((e) => e.pubkey === identity.pubkey && e.tags.some((t) => t[0] === 'd' && t[1] === d));
  const prev = newestPlaylistEvent(mine);
  const kept = (prev?.tags ?? []).filter((t) => t[0] !== 'd' && t[0] !== 'client');
  const tags = [['d', d], ...moderationTagsAfter(kept, action), clientTag()];
  await send({ kind: PLAYLIST_MODERATION_KIND, created_at: nextCreatedAt(nowSec(), prev?.created_at ?? 0), tags, content: '' },
    identity, r.answeredRelays, signal, 'moderation list');
  modRead = null;
}

// ---- scans: /playlists with no database -------------------------------------------

/** A scanned playlist as a row shows it (on Buddy, masked). */
export interface NostrPlaylistRow {
  playlist: ParsedNostrPlaylist;
  naddr: string;
  podcast: Podcast;
}

/** Authors per REQ, and the most a scan of "People you follow" asks about. */
const AUTHORS_PER_REQ = 250;
const MAX_FOLLOW_AUTHORS = 1000;
const ADDRESSES_PER_REQ = 100;

/**
 * Kind 32333 playlists on the scan relays, newest first, with the makers' kind 5
 * deletes asked in batched `#a` REQs. `complete` is false when any relay reached
 * left a REQ unanswered: the list may then be short, and nothing may say "none".
 * The Nostr copy of an RSS playlist (it carries `r`) is left out: the RSS row is
 * how /playlists lists it (docs/feeds.md).
 */
export async function scanNostrPlaylists(opts: { authors?: string[]; limit?: number; relays?: string[] } = {}):
  Promise<{ rows: NostrPlaylistRow[]; complete: boolean }> {
  if (!NOSTR_PLAYLISTS_ON) return { rows: [], complete: true };
  const relays = sanitizeRelays([...(opts.relays ?? []), ...DEFAULT_RELAYS]).slice(0, MAX_READ_RELAYS);
  const limit = Math.min(500, Math.max(1, opts.limit ?? 200));
  const authorSets: (string[] | undefined)[] = [];
  if (opts.authors) {
    const all = [...new Set(opts.authors)].slice(0, MAX_FOLLOW_AUTHORS);
    if (!all.length) return { rows: [], complete: true };
    for (let i = 0; i < all.length; i += AUTHORS_PER_REQ) authorSets.push(all.slice(i, i + AUTHORS_PER_REQ));
  } else authorSets.push(undefined);
  const reads = await Promise.all(authorSets.map((authors) =>
    collectBesideOwn(relays, { kinds: [NOSTR_PLAYLIST_KIND], ...(authors ? { authors } : {}), limit }, QUERY_MAX_WAIT_MS)));
  const events = reads.flatMap((x) => x.events);
  let complete = reads.every((x) => x.complete);
  const addresses = [...new Set(events.map((e) => {
    const d = e.tags.find((t) => t[0] === 'd')?.[1];
    return d ? playlistAddress(e.pubkey, d) : null;
  }).filter((a): a is string => !!a))];
  const delReads = await Promise.all(Array.from({ length: Math.ceil(addresses.length / ADDRESSES_PER_REQ) }, (_, i) =>
    collectBesideOwn(relays, { kinds: [5], '#a': addresses.slice(i * ADDRESSES_PER_REQ, (i + 1) * ADDRESSES_PER_REQ) }, QUERY_MAX_WAIT_MS)));
  if (!delReads.every((x) => x.complete)) complete = false;
  const parsed = playlistsFromScan(events, delReads.flatMap((x) => x.events), READ_DEPS).filter((pl) => !pl.feed);
  const rows = await Promise.all(parsed.map(async (pl) => {
    const naddr = encodePlaylistNaddr(pl.pubkey, pl.d);
    const shown = await maskForBrand(pl);
    return { playlist: pl, naddr, podcast: nostrPlaylistPodcast(shown, naddr) };
  }));
  return { rows, complete };
}

/** The playlists at these addresses (Featured), each read as a direct link is. */
export async function readNostrPlaylists(addresses: string[]): Promise<{ rows: NostrPlaylistRow[]; complete: boolean }> {
  const out: NostrPlaylistRow[] = [];
  let complete = true;
  await Promise.all(addresses.slice(0, 20).map(async (a) => {
    const [, pubkey, ...rest] = a.split(':');
    const d = rest.join(':');
    if (!pubkey || !d) return;
    const naddr = encodePlaylistNaddr(pubkey, d);
    const r = await fetchNostrPlaylist(naddr);
    if (r.state === 'unreadable') { complete = false; return; }
    if (r.state !== 'found') return;
    const shown = await maskForBrand(r.playlist);
    out.push({ playlist: r.playlist, naddr, podcast: nostrPlaylistPodcast(shown, naddr) });
  }));
  const order = new Map(addresses.map((a, i) => [a, i]));
  out.sort((x, y) => (order.get(x.playlist.address) ?? 0) - (order.get(y.playlist.address) ?? 0));
  return { rows: out, complete };
}

/** True when this site hides the row (its maker banned, or the playlist hidden). */
export function moderationHidesRow(mod: PlaylistModeration, row: NostrPlaylistRow): boolean {
  return moderationHides(mod, row.playlist.address, row.playlist.pubkey);
}
