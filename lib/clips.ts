// BROWSER-SIDE clip helpers that need the app's types (docs/feeds.md, "Clips"). The pure
// rules, `transcriptOfRange` and `cueEnd` too, are in lib/community/clip-rules.ts.
import { CLIPS_ON } from './clips-flag';
import { canResume } from './resume-position';
import { favoriteIdsFor, playsAsTracks, isPlaylistMedium } from './util';
import type { Episode, Podcast } from './types';

export interface ClipTarget {
  feedGuid: string;
  itemGuid: string;
  feedId?: number;
  itemId?: number;
  enclosureUrl: string;
}

/**
 * What a clip of this item names, or null when the item cannot be clipped. THE ONE TEST
 * every clip control asks (the ✂ CLIP tile, the sheet, the CLIPS tab):
 *
 * - the switch is on (`NEXT_PUBLIC_CLIPS`, alpha only);
 * - a podcast episode: not music, not a playlist row (`playsAsTracks`, `isPlaylistMedium`);
 * - a fixed file: `canResume` refuses no enclosure, HLS, live and pending items;
 * - its OWN feed guid and item guid, by `favoriteIdsFor` — a container's ids never stand in
 *   for the item's (CLAUDE.md, "A container feed is not always the parent").
 */
/**
 * The feed guid whose clips a SHOW page lists, or null when that show lists none: the
 * switch off, music, a playlist (its rows are other feeds' items, so their clips are not
 * this feed's), or no `podcast:guid`. The show-level twin of `clipTargetFor`: a show
 * that can hold no clip asks nothing.
 */
export function clipFeedGuidFor(podcast: Pick<Podcast, 'podcastGuid' | 'medium'> | null | undefined): string | null {
  if (!CLIPS_ON || !podcast?.podcastGuid) return null;
  if (playsAsTracks(podcast) || isPlaylistMedium(podcast)) return null;
  return podcast.podcastGuid;
}

export function clipTargetFor(episode: Episode, podcast: Podcast): ClipTarget | null {
  if (!CLIPS_ON) return null;
  if (playsAsTracks(podcast) || isPlaylistMedium(podcast)) return null;
  if (!canResume(episode, podcast)) return null;
  const ids = favoriteIdsFor(episode, podcast);
  if (!ids) return null;
  const t: ClipTarget = { feedGuid: ids.feedGuid, itemGuid: ids.itemGuid, enclosureUrl: episode.enclosureUrl };
  if (ids.feedId) {
    t.feedId = ids.feedId;
    if (Number.isSafeInteger(episode.id) && episode.id > 0) t.itemId = episode.id;
  }
  return t;
}
