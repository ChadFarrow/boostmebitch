'use client';
// Bookmarks for a clip, in the browser: the list, one tap that adds to it, and the way from a
// bookmark to its episode. The rules are in lib/community/bookmark-rules.ts, the screens in
// docs/ui.md, "Bookmarks for a clip".
import { useSyncExternalStore } from 'react';
import { storage } from './storage';
import { createObservable } from './pubsub';
import { clipTargetFor } from './clips';
import { clipVideoFile, clipVideoOf, randomId } from './util';
import { addBookmark, noBookmarks, putBackBookmark, removeBookmark, type BookmarkStore, type ClipBookmark } from './community/bookmark-rules';
import type { Episode, Podcast } from './types';

let cache: BookmarkStore | null = null;
const changes = createObservable();
const NONE = noBookmarks();

/** Every change starts from the disk: another tab may have written since. */
function change(next: (s: BookmarkStore) => BookmarkStore): boolean {
  const was = storage.clipBookmarks.get();
  cache = next(was);
  const kept = cache === was || storage.clipBookmarks.set(cache);
  changes.notify();
  return kept;
}

/** The bookmarks, newest first. */
export function useClipBookmarks(): ClipBookmark[] {
  return useSyncExternalStore(changes.subscribe, () => (cache ??= storage.clipBookmarks.get()), () => NONE).marks;
}
/** For a page that opens: what another tab wrote is in the list. */
export function rereadClipBookmarks(): void {
  cache = storage.clipBookmarks.get();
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
      id: randomId(), at: Date.now(), t: Math.max(0, Math.floor(at.t)),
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
