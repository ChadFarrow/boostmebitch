'use client';
import { clipTargetFor } from '@/lib/clips';
import { ScissorsIcon } from '@/components/icons';
import type { Episode, Podcast } from '@/lib/types';

/**
 * ✂ CLIP, a tile of the player's ⋯ menu (and the row under BOOST from `lg:`). It renders
 * nothing when the item cannot be clipped (`clipTargetFor`: the switch off, music, a
 * playlist row, live, HLS, no guids). The sheet itself is mounted by <FullscreenPlayer>,
 * outside the menu, as "+ PLAYLIST"'s is: the menu closes on an outside click.
 */
export function ClipTile({ episode, podcast, onOpen }: { episode: Episode; podcast: Podcast; onOpen: () => void }) {
  if (!clipTargetFor(episode, podcast)) return null;
  return (
    <button
      type="button"
      className="tile hover:border-bolt/70 hover:text-bolt"
      onClick={(e) => { e.stopPropagation(); onOpen(); }}
      aria-haspopup="dialog"
      title="Make a clip of this episode"
      data-clip-tile
    >
      <ScissorsIcon />
      CLIP
    </button>
  );
}
