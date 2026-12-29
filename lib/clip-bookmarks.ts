'use client';
// Bookmarks for a clip, in the browser: the list, one tap that adds to it, and the way from a
// bookmark to its episode. The rules are in lib/community/bookmark-rules.ts, the screens in
// docs/ui.md, "Bookmarks for a clip".
import { useSyncExternalStore } from 'react';
import { storage, subscribeNostrSettings } from './storage';
import { IS_ALPHA } from './beta';
import { createObservable } from './pubsub';
import { clipTargetFor } from './clips';
import { clipVideoFile, clipVideoOf, randomId } from './util';
import { addBookmark, noBookmarks, putBackBookmark, removeBookmark, type BookmarkStore, type ClipBookmark } from './community/bookmark-rules';
import type { Episode, Podcast } from './types';

/**
 * WHOSE LIST. `null` = the list of this device, which everybody who uses it sees, signed in or
 * out. WHILE an account has "Sync my bookmarks" on, it has a list of its own here, so another
 * account and a signed-out person do not see it. A switch that stopped by itself keeps that list.
 * Turned off, the list becomes the device's: then everybody who uses this browser sees it.
 */
function owner(): string | null {
  const npub = IS_ALPHA ? storage.npub.get() : null;
  return npub && storage.bookmarkSync.get(npub) !== null ? npub : null;
}

let cache: { of: string | null; store: BookmarkStore } | null = null;
const changes = createObservable();
const acts = createObservable();
/** Told after each change of a bookmark on this device, by a person or by the sync. */
export const subscribeClipBookmarks = acts.subscribe;
const NONE = noBookmarks();
const now = (): BookmarkStore => {
  const of = owner();
  if (!cache || cache.of !== of) cache = { of, store: storage.clipBookmarks.get(of) };
  return cache.store;
};
const listen = (fn: () => void) => { const a = changes.subscribe(fn), b = subscribeNostrSettings(fn); return () => { a(); b(); }; };

/** Every change starts from the disk: another tab may have written since. */
function change(next: (s: BookmarkStore) => BookmarkStore): boolean {
  const of = owner();
  const was = storage.clipBookmarks.get(of);
  const store = next(was);
  const kept = store === was || storage.clipBookmarks.set(store, of);
  cache = { of, store };
  changes.notify();
  acts.notify();
  return kept;
}

/** The sync's own change, to the list of `npub`. Gives the list as it is then. */
export function takeClipBookmarks(npub: string, next: (s: BookmarkStore) => BookmarkStore): BookmarkStore {
  const was = storage.clipBookmarks.get(npub);
  const store = next(was);
  if (owner() === npub && JSON.stringify(store) !== JSON.stringify(was)) change(() => store);
  return store;
}

/** The bookmarks, newest first. */
export function useClipBookmarks(): ClipBookmark[] {
  return useSyncExternalStore(listen, now, () => NONE).marks;
}
/** For a page that opens: what another tab wrote is in the list. */
export function rereadClipBookmarks(): void {
  cache = null;
  changes.notify();
}

export type Marked =
  | { result: 'added' | 'same'; mark: ClipBookmark; /** It did not reach the disk: gone at the next load. */ lost: boolean }
  | { result: 'full' };

/** The tap. Asks no network and no signer. Null when the item cannot be clipped. */
export function bookmarkNow(episode: Episode, podcast: Podcast, at: { t: number; duration: number; picture: boolean }): Marked | null {
  const target = clipTargetFor(episode, podcast);
  if (!target) return null;
  const file = at.picture ? clipVideoOf(episode) : undefined;
  const video = file && clipVideoFile(episode, file);
  const showImage = podcast.image || episode.feedImage;
  let out: ReturnType<typeof addBookmark> | null = null;
  const kept = change((s) => {
    out = addBookmark(s, {
      ...target,
      // 60 random bits: enough for one list, and half the place in the note of the sync.
      id: randomId().slice(0, 18), at: Date.now(), t: Math.max(0, Math.floor(at.t)),
      episodeTitle: episode.title, showTitle: podcast.title ?? '',
      // A stream's length is not that of the sound file, which is what this bookmark is of.
      ...(at.duration > 0 && Number.isFinite(at.duration) && !(at.picture && !video) ? { durationSec: at.duration } : {}),
      ...(episode.image ? { image: episode.image } : {}),
      ...(showImage ? { showImage } : {}),
      ...(file && video ? { video: { file, url: video.source, ...(video.type ? { type: video.type } : {}) } } : {}),
    });
    return out.store;
  });
  const { result, mark } = out!;
  return result === 'full' ? { result } : { result, mark, lost: !kept };
}

export const removeClipBookmark = (id: string): boolean => change((s) => removeBookmark(s, id, Date.now()));
export const putBackClipBookmark = (b: ClipBookmark): boolean => change((s) => putBackBookmark(s, b, Date.now()));
