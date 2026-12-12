'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { clipTargetFor } from '@/lib/clips';
import { fetchClips } from '@/lib/community/clip-client';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import type { Episode, Podcast } from '@/lib/types';
import { ClipMakerSuffix, useClipMakers } from './clip-maker';

/** Fired after a clip is saved or deleted, so an open CLIPS tab reads its list again. */
export const CLIPS_CHANGED = 'bmb:clips-changed';
export function announceClipsChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CLIPS_CHANGED));
}

/**
 * The PUBLIC clips of one episode, newest first; `null` while it asks, when it could
 * not ask, or when the episode cannot be clipped (`clipTargetFor`, so the switch off asks
 * nothing at all). A caller shows the CLIPS tab only for a non-empty list: during the
 * alpha trial most episodes have none, and an empty tab on every page is noise.
 */
export function useEpisodeClips(episode: Episode | null | undefined, podcast: Podcast | null | undefined): StoredClip[] | null {
  const itemGuid = useMemo(
    () => (episode && podcast ? clipTargetFor(episode, podcast)?.itemGuid ?? null : null),
    [episode, podcast],
  );
  const [state, setState] = useState<{ guid: string; clips: StoredClip[] | null } | null>(null);
  useEffect(() => {
    if (!itemGuid) return;
    let live = true;
    const read = () => {
      void fetchClips({ itemGuid }).then((clips) => { if (live) setState({ guid: itemGuid, clips }); });
    };
    read();
    window.addEventListener(CLIPS_CHANGED, read);
    return () => { live = false; window.removeEventListener(CLIPS_CHANGED, read); };
  }, [itemGuid]);
  return itemGuid && state?.guid === itemGuid ? state.clips : null;
}

/** The CLIPS tab's panel: one row per clip, ▶ plays it in place, the title opens its page. */
export function EpisodeClips({ clips, episode, podcast }: { clips: StoredClip[]; episode: Episode; podcast: Podcast }) {
  const playClip = useApp((s) => s.playClip);
  const playingId = useApp((s) => (s.clip && !s.clip.ended && s.isPlaying ? s.clip.id : null));
  const makers = useClipMakers(useMemo(() => clips.map((c) => c.ownerPubkey), [clips]));
  return (
    <ul className="flex flex-col divide-y divide-bone/10" data-episode-clips>
      {clips.map((c) => {
        const title = clipDisplayTitle(c);
        const on = playingId === c.id;
        return (
          <li key={c.id} className="flex items-center gap-3 py-2">
            <button
              type="button"
              className="btn-ghost min-h-11 min-w-11 shrink-0"
              aria-label={on ? `Pause ${title}` : `Play clip ${title}`}
              aria-pressed={on}
              onClick={() => {
                if (on) { useApp.getState().togglePlay(); return; }
                playClip(episode, podcast, { id: c.id, startSec: c.startSec, endSec: c.endSec, title });
              }}
              data-clip-row-play={c.id}
            >
              {on ? '❚❚' : '▶'}
            </button>
            <Link href={`/clip/${c.id}`} className="min-w-0 flex-1 min-h-11 flex flex-col justify-center">
              <span className="text-sm text-bone break-words">{title}</span>
              <span className="text-xs text-muted font-mono">
                {clipTimeLabel(c.startSec)}–{clipTimeLabel(c.endSec)} · {clipTimeLabel(c.endSec - c.startSec)}
                <ClipMakerSuffix clip={c} profiles={makers} />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
