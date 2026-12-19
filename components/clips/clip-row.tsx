'use client';
import { useState } from 'react';
import Link from 'next/link';
import { PodcastCover } from '@/components/podcast-cover';
import { useApp } from '@/lib/store';
import { clipTargetFor } from '@/lib/clips';
import { resolveEpisodeByGuid, resolvePodcastByGuid } from '@/lib/podcast-meta';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import type { ProfileMetadata } from '@/lib/nostr/profile-metadata';
import type { Episode, Podcast } from '@/lib/types';
import { ClipMaker, ClipMakerSuffix } from './clip-maker';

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
 */
export async function resolveClipEpisode(
  clip: Pick<StoredClip, 'feedGuid' | 'itemGuid'>,
  known?: { podcast?: Podcast | null; episodes?: readonly Episode[] },
): Promise<ClipEpisode | null> {
  const podcastKnown = known?.podcast && known.podcast.podcastGuid === clip.feedGuid ? known.podcast : null;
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
  return t && t.feedGuid === clip.feedGuid && t.itemGuid === clip.itemGuid ? found : null;
}

/** Only the LAST row pressed plays: a slow lookup for an earlier press must not start over it. */
let pressSeq = 0;

/**
 * One clip in a list. ▶ plays the clip in place (the episode, seeked to the start, paused
 * at the end: `playClip`); the rest of the row is ONE link to the clip's page. What the row
 * names depends on where it is: on an episode, the clip only; on a show, the episode too;
 * in Podcasts › Clips, the show and its cover.
 */
export function ClipRow({
  clip,
  makers,
  where,
  showEpisode = false,
  resolve,
}: {
  clip: StoredClip;
  makers: Map<string, ProfileMetadata> | null;
  where: 'episode' | 'show' | 'all';
  /** In an `all` row, name the episode on a line of its own (`/clips`). */
  showEpisode?: boolean;
  resolve: () => Promise<ClipEpisode | null>;
}) {
  const playClip = useApp((s) => s.playClip);
  const on = useApp((s) => !!s.clip && s.clip.id === clip.id && !s.clip.ended && s.isPlaying);
  const [state, setState] = useState<'idle' | 'busy' | 'missing'>('idle');
  const title = clipDisplayTitle(clip);
  const range = `${clipTimeLabel(clip.startSec)}–${clipTimeLabel(clip.endSec)} · ${clipTimeLabel(clip.endSec - clip.startSec)}`;

  const onPlay = async () => {
    const app = useApp.getState();
    if (app.clip?.id === clip.id && !app.clip.ended) { app.togglePlay(); return; }
    const press = ++pressSeq;
    setState('busy');
    const r = await resolve();
    if (press !== pressSeq) { setState('idle'); return; }
    if (!r) { setState('missing'); return; }
    setState('idle');
    playClip(r.episode, r.podcast, { id: clip.id, startSec: clip.startSec, endSec: clip.endSec, title });
  };

  return (
    <li className="py-2" data-clip-row={clip.id}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="btn-ghost min-h-11 w-11 px-0 shrink-0"
          aria-label={`Play clip ${title}`}
          aria-pressed={on}
          aria-busy={state === 'busy'}
          onClick={() => void onPlay()}
          data-clip-row-play={clip.id}
        >
          {state === 'busy' ? '…' : on ? '❚❚' : '▶'}
        </button>
        <Link
          href={`/clip/${clip.id}`}
          className="min-w-0 flex-1 min-h-11 flex items-center gap-3"
          data-recent-clip={where === 'all' ? clip.id : undefined}
          data-clip-row-link={clip.id}
        >
          {where === 'all' && (
            <PodcastCover
              image={clip.snapshot.episodeArt}
              artwork={clip.snapshot.showArt}
              title={clip.snapshot.showTitle || clip.snapshot.episodeTitle}
              seed={clip.feedGuid}
              lowPriority
              className="w-12 h-12 shrink-0 rounded"
            />
          )}
          <span className="min-w-0 flex-1 flex flex-col">
            <span className="text-sm text-bone break-words">{title}</span>
            {where === 'episode' ? (
              <span className="text-xs text-muted font-mono">
                {range}
                <ClipMakerSuffix clip={clip} profiles={makers} />
              </span>
            ) : (
              <>
                {where === 'all' && showEpisode && clip.snapshot.showTitle && (
                  <span className="text-xs text-muted break-words" data-clip-row-episode>{clip.snapshot.episodeTitle}</span>
                )}
                <span className="text-xs text-muted break-words" data-clip-row-source>
                  {where === 'show' ? clip.snapshot.episodeTitle : clip.snapshot.showTitle || clip.snapshot.episodeTitle}
                  {' · '}<span className="font-mono">{where === 'show' ? range : clipTimeLabel(clip.endSec - clip.startSec)}</span>
                </span>
                {/* Its own line, never in a truncated one: a cut line would drop
                    "(not verified)" and leave a typed name looking real. */}
                <span className="text-xs text-muted break-words">
                  <ClipMaker clip={clip} profiles={makers} />
                </span>
              </>
            )}
          </span>
        </Link>
      </div>
      {state === 'missing' && (
        <p className="text-xs text-muted pl-14 pt-1" role="status" data-clip-row-missing>
          This episode could not be found right now, so the clip cannot play. Open the clip to try again.
        </p>
      )}
    </li>
  );
}
