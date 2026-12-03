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

/** `labels` with the label of each song in `fresh`, the ones that went in: one already there keeps its own. */
export function withLabels(
  labels: PlaylistDraftCache['labels'], fresh: readonly PlaylistSong[], items: readonly DraftSong[],
): PlaylistDraftCache['labels'] {
  const key = (x: PlaylistSong) => `${x.feedGuid}\u0000${x.itemGuid}`;
  const went = new Set(fresh.map(key));
  const out = { ...labels };
  for (const { song, label } of items) if (label && went.has(key(song))) out[song.itemGuid] = label;
  return out;
}

function withSongs(cache: PlaylistDraftCache, items: readonly DraftSong[]): { cache: PlaylistDraftCache; outcome: AddSongsOutcome } {
  const outcome = addSongs(cache.draft.songs, items.map((i) => i.song));
  if (outcome.result !== 'added') return { cache, outcome };
  const labels = withLabels(cache.labels, outcome.songs.slice(cache.draft.songs.length), items);
  return { cache: { ...cache, draft: { ...cache.draft, songs: outcome.songs }, labels }, outcome };
}

/**
 * Write a slot, or leave it as it was. A refused write (full or blocked storage)
 * stays readable in memory for this session (`safeSet`), so without putting `prev`
 * back the songs would show in the maker after the sheet said "Not saved", and be
 * gone at the next reload. One write for the whole list: never half of an album.
 */
function write(npub: string | null, next: PlaylistDraftCache, editId: string | undefined, prev: PlaylistDraftCache | null): boolean {
  if (storage.playlistDraft.set(npub, next, editId)) return true;
  if (prev) storage.playlistDraft.set(npub, prev, editId);
  else storage.playlistDraft.clear(npub, editId);
  return false;
}

/**
 * What an add did. `'not-saved'`: the browser refused the write (full or blocked
 * storage), so nothing changed. `'not-loaded'`: the playlist could not be read.
 */
export type DraftAddOutcome =
  | Omit<AddSongsOutcome, 'songs'>
  | { result: 'not-saved' | 'not-loaded' };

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
  const { cache } = withSongs(emptyCache(title.trim()), items);
  return write(npub, cache, slot, null) ? slot : null;
}

/** Add `items` to an UNPUBLISHED draft (the default slot or a `new-<id>` one). */
export function addToLocalDraft(
  npub: string | null, slot: PlaylistDraftSlot, items: readonly DraftSong[],
): DraftAddOutcome {
  const editId = slot === 'default' ? undefined : slot;
  const prev = storage.playlistDraft.get(npub, editId);
  const { cache, outcome } = withSongs(prev ?? emptyCache(''), items);
  if (outcome.result !== 'added') return done(outcome);
  return write(npub, cache, editId, prev) ? done(outcome) : { result: 'not-saved' };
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
  let prev = cur;
  if (!cur) {
    const p = await fetchPlaylist(id);
    if (!p) return { result: 'not-loaded' };
    // Read the slot AGAIN after the fetch: the maker, open on this playlist, may
    // have written its changes meanwhile, and a seed built from the server would
    // overwrite them.
    prev = storage.playlistDraft.get(slotNpub, id);
    cur = prev ?? {
      draft: {
        title: p.title, description: p.description, ownerName: p.ownerName ?? '',
        artUrl: p.artUrl ?? null, songs: p.songs.map((s) => ({ feedGuid: s.feedGuid, itemGuid: s.itemGuid })),
      },
      editingId: id, expectedUpdatedAt: p.updatedAt, labels: {}, createdAt: Date.now(),
    };
  }
  const { cache, outcome } = withSongs(cur, items);
  if (outcome.result !== 'added') return done(outcome);
  return write(slotNpub, cache, id, prev) ? done(outcome) : { result: 'not-saved' };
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
    if (storage.playlistDraft.set(npub, { ...cache, editingId: null, expectedUpdatedAt: null }, slot)) {
      storage.playlistDraft.clear(null, slot);
    }
  }
}
