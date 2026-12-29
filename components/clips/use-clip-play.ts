'use client';
import { useState } from 'react';
import { useApp } from '@/lib/store';
import { clipTargetFor } from '@/lib/clips';
import { resolveEpisodeByGuid, resolvePodcastByGuid } from '@/lib/podcast-meta';
import type { ClipVideo, StoredClip } from '@/lib/community/clip-rules';
import type { Episode, Podcast } from '@/lib/types';

export type ClipEpisode = { episode: Episode; podcast: Podcast };

/**
 * The episode a stored clip plays, as the INDEX lists it now, or null. Never an Episode
 * built from the clip's snapshot: `id` is a money key (value splits, streaming, the
 * boostagram `itemID`; CLAUDE.md, "An Episode rebuilt from storage keeps the id it was
 * LISTED under"), and the snapshot has none of the value block.
 *
 * `known` is what the caller already holds: the show page passes its podcast and its
 * loaded rows, so a clip of an episode on screen plays with no request. The answer must
 * name the clip's OWN feed guid and item guid (`clipTargetFor`, which refuses a
 * container's ids), or it is not this clip's episode and the clip does not play.
 * A feed guid is a UUID, so its case does not matter: a note on Nostr has it in lower case.
 */
export async function resolveClipEpisode(
  clip: Pick<StoredClip, 'feedGuid' | 'itemGuid'>,
  known?: { podcast?: Podcast | null; episodes?: readonly Episode[] },
): Promise<ClipEpisode | null> {
  const sameFeed = (guid: string | undefined) => guid?.toLowerCase() === clip.feedGuid.toLowerCase();
  const podcastKnown = known?.podcast && sameFeed(known.podcast.podcastGuid) ? known.podcast : null;
  const row = podcastKnown ? known?.episodes?.find((e) => e.guid === clip.itemGuid) : undefined;
  let found: ClipEpisode | null = null;
  if (podcastKnown && row) {
    found = { episode: row, podcast: podcastKnown };
  } else {
    const [podcast, episode] = await Promise.all([
      podcastKnown ?? resolvePodcastByGuid(clip.feedGuid),
      resolveEpisodeByGuid(clip.feedGuid, clip.itemGuid),
    ]).catch(() => [null, null] as const);
    if (podcast && episode) found = { episode, podcast };
  }
  if (!found) return null;
  const t = clipTargetFor(found.episode, found.podcast);
  return t && sameFeed(t.feedGuid) && t.itemGuid === clip.itemGuid ? found : null;
}

/** Only the LAST ▶ pressed plays: a slow lookup for an earlier press must not start over it. */
let pressSeq = 0;

/** `past`: the clip starts after the end of the file, as the player found it (`useClipStop`). Never
 *  the feed's own length: that is often shorter than the file, or wrong, and refused good clips. */
export type ClipPlayState = 'idle' | 'busy' | 'missing' | 'past';

/** The ▶ of one clip, in a list and in a note: play the stretch, pause it, play it again. */
export function useClipPlay(
  clip: { id: string; startSec: number; endSec: number; title: string; video?: ClipVideo },
  resolve: () => Promise<ClipEpisode | null>,
): { on: boolean; state: ClipPlayState; press: () => Promise<void> } {
  const playClip = useApp((s) => s.playClip);
  const on = useApp((s) => !!s.clip && s.clip.id === clip.id && !s.clip.ended && s.isPlaying);
  const past = useApp((s) => s.clip?.id === clip.id && !!s.clip.past);
  const [state, setState] = useState<ClipPlayState>('idle');
  const press = async () => {
    const app = useApp.getState();
    if (app.clip?.id === clip.id && !app.clip.ended) { app.togglePlay(); return; }
    const mine = ++pressSeq;
    setState('busy');
    const r = await resolve();
    if (mine !== pressSeq) { setState('idle'); return; }
    if (!r) { setState('missing'); return; }
    setState('idle');
    playClip(r.episode, r.podcast, { id: clip.id, startSec: clip.startSec, endSec: clip.endSec, title: clip.title, video: clip.video });
  };
  return { on, state: past ? 'past' : state, press };
}
