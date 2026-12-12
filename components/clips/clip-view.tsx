'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { PodcastCover } from '@/components/podcast-cover';
import { CopyLinkButton } from '@/components/copy-link-button';
import { useApp, clearShowSelection } from '@/lib/store';
import { resolveEpisodeByGuid, resolvePodcastByGuid } from '@/lib/podcast-meta';
import { useTranscript } from '@/lib/transcript';
import { clipDisplayTitle, clipTimeLabel, transcriptOfRange, type StoredClip } from '@/lib/community/clip-rules';
import type { Episode, Podcast } from '@/lib/types';
import { ClipMaker, useClipMakers } from './clip-maker';
import { ClipZap } from './clip-zap';

/** Off by more than this, the episode's audio changed since the clip was made (an ad swap). */
const DURATION_DRIFT_SEC = 2;

type Resolved = { episode: Episode; podcast: Podcast } | 'missing' | null;

/**
 * Resolves the clip's episode by its OWN feed and item guid (never a container's, CLAUDE.md
 * "A container feed is not always the parent") and plays it with the clip target. `null`
 * while it asks, `'missing'` when the index has no such episode now.
 */
export function useClipEpisode(clip: Pick<StoredClip, 'feedGuid' | 'itemGuid'>): Resolved {
  const [r, setR] = useState<Resolved>(null);
  useEffect(() => {
    let live = true;
    setR(null);
    void Promise.all([resolvePodcastByGuid(clip.feedGuid), resolveEpisodeByGuid(clip.feedGuid, clip.itemGuid)])
      .then(([podcast, episode]) => {
        if (live) setR(podcast && episode ? { episode, podcast } : 'missing');
      })
      .catch(() => { if (live) setR('missing'); });
    return () => { live = false; };
  }, [clip.feedGuid, clip.itemGuid]);
  return r;
}

/** True when the resolved episode's length differs from the one the clip was made on. */
export function clipDrifted(clip: Pick<StoredClip, 'durationSec'>, episode: Episode): boolean {
  return !!clip.durationSec && !!episode.duration && Math.abs(episode.duration - clip.durationSec) > DURATION_DRIFT_SEC;
}

export function ClipView({ clip }: { clip: StoredClip }) {
  const resolved = useClipEpisode(clip);
  const playClip = useApp((s) => s.playClip);
  const play = useApp((s) => s.play);
  const togglePlay = useApp((s) => s.togglePlay);
  const playing = useApp((s) => s.clip?.id === clip.id && !s.clip.ended && s.isPlaying);
  const loaded = useApp((s) => s.clip?.id === clip.id);
  const makers = useClipMakers(useMemo(() => [clip.ownerPubkey], [clip.ownerPubkey]));
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  useEffect(() => setShareUrl(`${location.origin}/clip/${clip.id}`), [clip.id]);

  const title = clipDisplayTitle(clip);
  const { episodeTitle, showTitle, episodeArt, showArt } = clip.snapshot;
  const length = clipTimeLabel(clip.endSec - clip.startSec);
  const ready = resolved && resolved !== 'missing' ? resolved : null;
  // The words come from the episode's own transcript, read now, never from the clip row: a
  // stored quote was the maker's to write (docs/feeds.md, "Clips").
  const { cues } = useTranscript(ready?.episode.transcriptUrl ?? '', ready?.episode.transcriptType);
  const transcript = transcriptOfRange(cues, clip.startSec, clip.endSec);

  const onPlay = () => {
    if (!ready) return;
    if (loaded && !useApp.getState().clip?.ended) { togglePlay(); return; }
    playClip(ready.episode, ready.podcast, { id: clip.id, startSec: clip.startSec, endSec: clip.endSec, title });
  };

  return (
    <article className="flex flex-col gap-4" data-clip-page={clip.id}>
      <div className="flex gap-4 items-start">
        <PodcastCover
          image={episodeArt}
          artwork={showArt}
          title={showTitle || episodeTitle}
          seed={clip.feedGuid}
          className="w-28 h-28 sm:w-36 sm:h-36 shrink-0 rounded"
        />
        <div className="min-w-0 flex flex-col gap-1">
          <p className="text-[11px] uppercase tracking-widest text-muted">✂ Clip</p>
          <h1 className="font-display text-xl sm:text-2xl leading-tight break-words">{title}</h1>
          <p className="text-sm text-muted break-words">
            {episodeTitle}{showTitle ? <> · {showTitle}</> : null}
          </p>
          <p className="text-xs text-muted font-mono">
            {clipTimeLabel(clip.startSec)}–{clipTimeLabel(clip.endSec)} · {length}
          </p>
          <p className="text-sm text-muted break-words" data-clip-credit>
            <ClipMaker clip={clip} profiles={makers} link />
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <button
          type="button"
          className="btn-bolt min-h-11 min-w-[9rem]"
          onClick={onPlay}
          disabled={!ready}
          aria-pressed={playing}
          data-clip-play
        >
          {resolved === null ? 'LOADING…' : playing ? '❚❚ PAUSE' : '▶ PLAY CLIP'}
        </button>
        {ready && (
          <button
            type="button"
            className="btn-ghost min-h-11"
            onClick={() => play(ready.episode, ready.podcast, clip.startSec)}
            data-clip-full
          >
            PLAY FULL EPISODE
          </button>
        )}
        <CopyLinkButton url={shareUrl} title="Copy link to this clip" className="btn-ghost min-h-11" />
        {/* Last in the row, so its late arrival (the maker's kind:0 is read first)
            moves none of the buttons before it. docs/money-boosts.md, "A clip
            maker's ZAP". */}
        <ClipZap clip={clip} profiles={makers} />
      </div>

      {resolved === 'missing' && (
        <p className="text-sm text-muted" role="status">
          This episode could not be found right now, so the clip cannot play. Try again later.
        </p>
      )}
      {ready && clipDrifted(clip, ready.episode) && (
        <p className="text-sm text-muted" role="note" data-clip-drift>
          This episode changed since the clip was made, so the clip may start in the wrong place.
        </p>
      )}

      {transcript && (
        <blockquote className="card p-4 text-sm leading-relaxed text-bone/90 whitespace-pre-line" data-clip-transcript>
          {transcript}
        </blockquote>
      )}
    </article>
  );
}

export function ClipGone() {
  return (
    <div className="py-16 flex flex-col items-center gap-4 text-center text-muted">
      <p className="text-sm">This clip was deleted.</p>
      <Link href="/" onClick={clearShowSelection} className="btn-ghost min-h-11">← Go home</Link>
    </div>
  );
}

export function ClipsOff() {
  return (
    <div className="py-16 flex flex-col items-center gap-4 text-center text-muted">
      <p className="text-sm">Clips are off on this site for now.</p>
      <Link href="/" onClick={clearShowSelection} className="btn-ghost min-h-11">← Go home</Link>
    </div>
  );
}
