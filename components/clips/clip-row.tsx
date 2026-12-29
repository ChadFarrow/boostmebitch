'use client';
import Link from 'next/link';
import { PodcastCover } from '@/components/podcast-cover';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import type { ProfileMetadata } from '@/lib/nostr/profile-metadata';
import { ClipMaker, ClipMakerSuffix } from './clip-maker';
import { VideoMark } from './clip-picture';
import { useClipPlay, type ClipEpisode } from './use-clip-play';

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
  const title = clipDisplayTitle(clip);
  const range = `${clipTimeLabel(clip.startSec)}–${clipTimeLabel(clip.endSec)} · ${clipTimeLabel(clip.endSec - clip.startSec)}`;
  const { on, state, press } = useClipPlay({ id: clip.id, startSec: clip.startSec, endSec: clip.endSec, title, video: clip.snapshot.video }, resolve);

  return (
    <li className="py-2" data-clip-row={clip.id}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="btn-ghost min-h-11 w-11 px-0 shrink-0"
          aria-label={`Play clip ${title}`}
          aria-pressed={on}
          aria-busy={state === 'busy'}
          onClick={() => void press()}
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
            <span className="text-sm text-bone break-words">{title}{clip.snapshot.video && <VideoMark />}</span>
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
                {/* Its own line, never in a truncated one: a cut line would drop the maker. */}
                <span className="text-xs text-muted break-words">
                  <ClipMaker clip={clip} profiles={makers} />
                </span>
              </>
            )}
          </span>
        </Link>
      </div>
      {(state === 'missing' || state === 'past') && (
        <p className="text-xs text-muted pl-14 pt-1" role="status" data-clip-row-missing>
          {state === 'past'
            ? 'This clip starts after the end of the episode, so it cannot play.'
            : 'This episode could not be found right now, so the clip cannot play. Open the clip to try again.'}
        </p>
      )}
    </li>
  );
}
