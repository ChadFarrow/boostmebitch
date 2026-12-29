'use client';
import { useEffect, useMemo, useState } from 'react';
import { clipFeedGuidFor, clipTargetFor } from '@/lib/clips';
import { fetchClips, markClipsChanged } from '@/lib/community/clip-client';
import type { StoredClip } from '@/lib/community/clip-rules';
import type { Episode, Podcast } from '@/lib/types';
import { useClipMakers } from './clip-maker';
import { ClipRow } from './clip-row';
import { resolveClipEpisode } from './use-clip-play';
import { useUnblockedClips } from '@/lib/use-blocked';

/** Fired after a clip is saved or deleted, so an open CLIPS tab reads its list again. `detail`: the
 *  clip that was saved, for My clips, whose own read would ask a remote signer once more. */
export const CLIPS_CHANGED = 'bmb:clips-changed';
export function announceClipsChanged(saved?: StoredClip): void {
  // Before the event: the lists it wakes must skip the CDN copy (`fetchClips`).
  markClipsChanged();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<StoredClip | undefined>(CLIPS_CHANGED, { detail: saved }));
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
  return useUnblockedClips(itemGuid && state?.guid === itemGuid ? state.clips : null);
}

/**
 * The PUBLIC clips of one SHOW, newest first (`GET /api/clips?feed=`, at most 50): the show
 * page's Clips section and the ✂ marks on its episode rows read this ONE list, never a
 * request per row. `null` while it asks, when it could not ask, or when the show holds no
 * clips (`clipFeedGuidFor`: music, playlists and the switch off ask nothing).
 */
export function useShowClips(podcast: Pick<Podcast, 'podcastGuid' | 'medium'> | null | undefined): StoredClip[] | null {
  const feedGuid = clipFeedGuidFor(podcast);
  const [state, setState] = useState<{ guid: string; clips: StoredClip[] | null } | null>(null);
  useEffect(() => {
    if (!feedGuid) return;
    let live = true;
    const read = () => {
      void fetchClips({ feedGuid }).then((clips) => { if (live) setState({ guid: feedGuid, clips }); });
    };
    read();
    window.addEventListener(CLIPS_CHANGED, read);
    return () => { live = false; window.removeEventListener(CLIPS_CHANGED, read); };
  }, [feedGuid]);
  return useUnblockedClips(feedGuid && state?.guid === feedGuid ? state.clips : null);
}

/** The CLIPS tab's panel: one row per clip, ▶ plays it in place, the title opens its page. */
export function EpisodeClips({ clips, episode, podcast }: { clips: StoredClip[]; episode: Episode; podcast: Podcast }) {
  const makers = useClipMakers(useMemo(() => clips.map((c) => c.ownerPubkey), [clips]));
  return (
    <ul className="flex flex-col divide-y divide-bone/10" data-episode-clips>
      {clips.map((c) => (
        <ClipRow
          key={c.id}
          clip={c}
          makers={makers}
          where="episode"
          resolve={() => resolveClipEpisode(c, { podcast, episodes: [episode] })}
        />
      ))}
    </ul>
  );
}
