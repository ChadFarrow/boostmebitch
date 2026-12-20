'use client';

// The playlist drafts on THIS device, as the player's "+ PLAYLIST" sees them.
// Browser-only (it reads `lib/storage.ts`). Nothing here sends anything: an add
// writes a draft, and only the maker's PUBLISH or SAVE signs and sends it, once,
// with one podping — never one per song (docs/feeds.md, "Community playlists").

import {
  storage, NEW_DRAFT_PREFIX,
  type PlaylistDraftCache, type PlaylistDraftSlot,
} from '@/lib/storage';
import { addSongs, type AddSongsOutcome, type PlaylistSong } from './rules';
import { fetchPlaylist } from './client';
import { randomId } from '@/lib/util';

/** What a song shows as in the maker's rows, before any fetch. */
export type SongLabel = PlaylistDraftCache['labels'][string];

/**
 * The draft slot of an edit of a Nostr-only playlist (kind 30333): `nostr-<d>`.
 * A slot may hold no `:` (`playlistDraft.list` skips one), so the address
 * `30333:<pubkey>:<d>` cannot be the key; the slot already sits under the
 * maker's npub, so `d` alone names the address. Never a UUID alone: a bare UUID
 * slot is an RSS playlist's id.
 */
export const NOSTR_DRAFT_PREFIX = 'nostr-';
export function nostrDraftSlot(d: string): string { return NOSTR_DRAFT_PREFIX + d; }
export function nostrDraftD(slot: string | null | undefined): string | null {
  return slot && slot.startsWith(NOSTR_DRAFT_PREFIX) && slot.length > NOSTR_DRAFT_PREFIX.length ? slot.slice(NOSTR_DRAFT_PREFIX.length) : null;
}

/** `new-<id>`: a further unpublished draft. The maker opens one at `?draft=<slot>`. */
export function isNewDraftSlot(slot: string | null | undefined): slot is `new-${string}` {
  return !!slot && slot.startsWith(NEW_DRAFT_PREFIX) && slot.length > NEW_DRAFT_PREFIX.length
    && !slot.includes(':') && slot.length <= 64;
}

/** An empty unpublished draft. */
function emptyCache(title: string): PlaylistDraftCache {
  return {
    draft: { title, description: '', ownerName: '', artUrl: null, songs: [] },
    editingId: null, expectedUpdatedAt: null, labels: {}, createdAt: Date.now(),
  };
}

/** A song to add, with what its row in the maker shows. */
export interface DraftSong { song: PlaylistSong; label: SongLabel | null }

/**
 * A label as it is stored, or null for none. Its text comes from a feed and has no limit
 * there, and a draft is never evicted, so one press on a hostile album must not fill the
 * browser's storage. A label is keyed by its item guid (up to 2,048 characters), so a song
 * with a very long one is kept without a label: its row asks for its name. 500 songs stay
 * at about a million characters.
 */
const MAX_LABEL_TEXT = 300;
const MAX_LABEL_KEY = 512;
function storedLabel({ song, label: l }: DraftSong): SongLabel | null {
  if (!l || song.itemGuid.length > MAX_LABEL_KEY) return null;
  return {
    title: l.title.slice(0, MAX_LABEL_TEXT),
    ...(l.artist ? { artist: l.artist.slice(0, MAX_LABEL_TEXT) } : {}),
    ...(l.image && l.image.length <= MAX_LABEL_KEY ? { image: l.image } : {}),
  };
}

/** `labels` with the label of each song in `fresh`, the ones that went in: one already there keeps its own. */
export function withLabels(
  labels: PlaylistDraftCache['labels'], fresh: readonly PlaylistSong[], items: readonly DraftSong[],
): PlaylistDraftCache['labels'] {
  const key = (x: PlaylistSong) => `${x.feedGuid}\u0000${x.itemGuid}`;
  const went = new Set(fresh.map(key));
  // `fromEntries`, never `out[guid] = …`: a feed may name an item `__proto__`.
  return {
    ...labels,
    ...Object.fromEntries(items.flatMap((i) => {
      const label = went.has(key(i.song)) ? storedLabel(i) : null;
      return label ? [[i.song.itemGuid, label]] : [];
    })),
  };
}

function withSongs(cache: PlaylistDraftCache, items: readonly DraftSong[]): { cache: PlaylistDraftCache; outcome: AddSongsOutcome } {
  const outcome = addSongs(cache.draft.songs, items.map((i) => i.song));
  if (outcome.result !== 'added') return { cache, outcome };
  const labels = withLabels(cache.labels, outcome.songs.slice(cache.draft.songs.length), items);
  return { cache: { ...cache, draft: { ...cache.draft, songs: outcome.songs }, labels }, outcome };
}

/**
 * What an add did. `'not-saved'`: the browser refused the write (full or blocked
 * storage), so nothing changed. `'not-loaded'`: the playlist could not be read.
 * `'gone'`: the draft is no longer in its slot.
 */
export type DraftAddOutcome =
  | Omit<AddSongsOutcome, 'songs'>
  | { result: 'not-saved' | 'not-loaded' | 'gone' };

function done(o: AddSongsOutcome): DraftAddOutcome {
  return { result: o.result, added: o.added, already: o.already, room: o.room };
}

/**
 * Start a new unpublished draft named `title` holding `items`, in order. Returns its
 * slot, or null when the browser refused the write.
 */
export function startDraftWith(
  npub: string | null, title: string, items: readonly DraftSong[],
): `new-${string}` | null {
  const slot = `${NEW_DRAFT_PREFIX}${randomId()}` as const;
  const { cache, outcome } = withSongs(emptyCache(title.trim()), items);
  if (outcome.result !== 'added') return null;
  return storage.playlistDraft.setOrKeep(npub, cache, slot) ? slot : null;
}

/**
 * Add `items` to an UNPUBLISHED draft (the default slot or a `new-<id>` one). A draft
 * that left its slot while the songs were checked (published, deleted, or moved to an
 * account by a sign-in) is `'gone'`: an empty one started in its place would hold the
 * songs under "Untitled playlist", and under `:guest` the next sign-in would take it.
 */
export function addToLocalDraft(
  npub: string | null, slot: PlaylistDraftSlot, items: readonly DraftSong[],
): DraftAddOutcome {
  const editId = slot === 'default' ? undefined : slot;
  const cur = storage.playlistDraft.get(npub, editId);
  if (!cur) return { result: 'gone' };
  const { cache, outcome } = withSongs(cur, items);
  if (outcome.result !== 'added') return done(outcome);
  return storage.playlistDraft.setOrKeep(npub, cache, editId) ? done(outcome) : { result: 'not-saved' };
}

/**
 * Add `items` to a PUBLISHED playlist's unsaved changes on this device. With no
 * changes held yet, they start from the stored playlist and the version it was
 * read at, exactly as the maker's EDIT view starts: a later SAVE against a
 * playlist changed elsewhere then gets the 409 "changed elsewhere" warning, never
 * a silent overwrite. `slotNpub` is whose slot holds the edit: the account's npub,
 * or the guest key's for a playlist this browser made with no account.
 */
export async function addToPublished(
  slotNpub: string, id: string, items: readonly DraftSong[],
): Promise<DraftAddOutcome> {
  let cur = storage.playlistDraft.get(slotNpub, id);
  if (!cur) {
    const p = await fetchPlaylist(id);
    if (!p) return { result: 'not-loaded' };
    // Read the slot AGAIN after the fetch: the maker, open on this playlist, may
    // have written its changes meanwhile, and a seed built from the server would
    // overwrite them.
    cur = storage.playlistDraft.get(slotNpub, id) ?? {
      draft: {
        title: p.title, description: p.description, ownerName: p.ownerName ?? '',
        artUrl: p.artUrl ?? null, songs: p.songs.map((s) => ({ feedGuid: s.feedGuid, itemGuid: s.itemGuid })),
      },
      editingId: id, expectedUpdatedAt: p.updatedAt, labels: {}, createdAt: Date.now(),
    };
  }
  const { cache, outcome } = withSongs(cur, items);
  if (outcome.result !== 'added') return done(outcome);
  return storage.playlistDraft.setOrKeep(slotNpub, cache, id) ? done(outcome) : { result: 'not-saved' };
}

/**
 * How many songs a published playlist's held changes ADD over the stored list:
 * the "+3 unsaved" hint. `storedCount` is the stored playlist's song count.
 */
export function heldExtra(slotNpub: string, id: string, storedCount: number): number {
  const c = storage.playlistDraft.get(slotNpub, id);
  return c ? Math.max(0, c.draft.songs.length - storedCount) : 0;
}

/**
 * The moves that a full store REFUSED, by the slot of the account's copy. That copy is in
 * memory only and the original is still on the disk, so one draft is in two places until the
 * page reloads. `was` is the original as it was copied: one changed since is another draft.
 */
const refusedMoves = new Map<string, { from: PlaylistDraftSlot | undefined; was: string }>();
const originalOf = (slot: string): boolean => {
  const r = refusedMoves.get(slot);
  return !!r && JSON.stringify(storage.playlistDraft.get(null, r.from)) === r.was;
};
function moveGuestDraft(npub: string, cache: PlaylistDraftCache, from: PlaylistDraftSlot | undefined, to: string): void {
  if (storage.playlistDraft.set(npub, { ...cache, editingId: null, expectedUpdatedAt: null }, to)) {
    storage.playlistDraft.clear(null, from);
    refusedMoves.delete(to);
  } else refusedMoves.set(to, { from, was: JSON.stringify(cache) });
}
/** The slot in which this account holds the signed-out DEFAULT draft after a refused move. */
function defaultDraftSlot(npub: string): string | null {
  for (const [slot, r] of refusedMoves) {
    if (r.from === undefined && originalOf(slot) && storage.playlistDraft.get(npub, slot)) return slot;
  }
  return null;
}

/**
 * The `new-<id>` drafts made signed out MOVE to the account that signs in, as the
 * maker's default `:guest` draft does: left under `:guest`, the next account to
 * sign in on this device would take them. Each is cleared from `:guest` only
 * once the account's copy LANDED, so a refused write never loses it from both.
 * A slot the account already holds is left where it is.
 */
export function moveGuestNewDrafts(npub: string): void {
  for (const { slot, cache } of storage.playlistDraft.list(null)) {
    if (!isNewDraftSlot(slot)) continue;
    if (storage.playlistDraft.get(npub, slot)) continue;
    moveGuestDraft(npub, cache, slot, slot);
  }
}

/**
 * The same for the maker's DEFAULT signed-out draft, into a `new-<id>` slot of its own:
 * the account's own default draft opens at the same address, `/playlists/make`, and
 * opening that one would write the signed-out draft over it. For "On this device", which
 * lists both; the maker takes the default draft over itself, at a sign-in there. A refused
 * move is not tried again under a new name: each look listed one more copy (review of #977).
 */
export function moveGuestDefaultDraft(npub: string): void {
  const work = storage.playlistDraft.get(null);
  if (!work || (!work.draft.title.trim() && !work.draft.songs.length) || defaultDraftSlot(npub)) return;
  moveGuestDraft(npub, work, undefined, `${NEW_DRAFT_PREFIX}${randomId()}`);
}

/** The default signed-out draft is listed in a slot of its own, so the bare address is the account's. */
export const guestDefaultHasOwnSlot = (npub: string): boolean => defaultDraftSlot(npub) !== null;

/**
 * A draft is done with (DISCARD, or it was published): its slot, and the signed-out original
 * that a refused move left on the disk, or the draft came back at the next look. An original
 * changed since is newer work that no row showed, and it stays (reviews of #979).
 */
export function dropLocalDraft(npub: string | null, slot?: string): void {
  if (npub && slot && originalOf(slot)) storage.playlistDraft.clear(null, refusedMoves.get(slot)?.from);
  if (slot) refusedMoves.delete(slot);
  storage.playlistDraft.clear(npub, slot);
}
