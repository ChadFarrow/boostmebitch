'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PodcastCover } from '@/components/podcast-cover';
import { CopyLinkButton } from '@/components/copy-link-button';
import { clipHolds, useApp, clearShowSelection } from '@/lib/store';
import { showShareUrl } from '@/lib/util';
import { loadEpisodeFromFeed, resolveEpisodeByGuid, resolvePodcastByGuid } from '@/lib/podcast-meta';
import { transcriptIndexAt, useTranscript, type TranscriptCue } from '@/lib/transcript';
import { TranscriptPanel } from '@/components/transcript-ui';
import { FavEpisodeHeart, FavHeart } from '@/components/fav-heart';
import { clipDisplayTitle, clipTimeLabel, cuesOfRange, type StoredClip } from '@/lib/community/clip-rules';
import { openInOtherBrand } from '@/lib/clip-links';
import type { Episode, Podcast } from '@/lib/types';
import { ClipMaker, useClipMakers } from './clip-maker';
import { ClipPicture } from './clip-picture';
import { ClipZap } from './clip-zap';
import { SaveVideo } from './save-video';
import { BlockButton, BlockedNotice } from '@/components/block-button';
import { makerCredit } from '@/lib/community/clip-rules';
import { useBlocked } from '@/lib/use-blocked';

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

/**
 * True when the resolved episode's length differs from the one the clip was made on. For a clip
 * of an EXTRA video it says something else: the index has the length of the sound, so the two
 * files are different cuts (`data-clip-cut`). No shift is ever guessed from it.
 */
export function clipDrifted(clip: Pick<StoredClip, 'durationSec'>, episode: Episode): boolean {
  return !!clip.durationSec && !!episode.duration && Math.abs(episode.duration - clip.durationSec) > DURATION_DRIFT_SEC;
}

export function ClipView({ clip }: { clip: StoredClip }) {
  const blocked = useBlocked(clip.ownerPubkey);
  if (blocked) return <BlockedNotice pubkey={clip.ownerPubkey} who="MAKER">You muted the person who made this clip.</BlockedNotice>;
  return <ClipPage clip={clip} />;
}

function ClipPage({ clip }: { clip: StoredClip }) {
  const resolved = useClipEpisode(clip);
  const playClip = useApp((s) => s.playClip);
  const togglePlay = useApp((s) => s.togglePlay);
  // Not after ⏭ to another item, which leaves `clip` where it was (`clipHolds`).
  const loaded = useApp((s) => s.clip?.id === clip.id && clipHolds(s.clip, s.current?.episode));
  const playing = useApp((s) => loaded && !s.clip?.ended && s.isPlaying);
  const makers = useClipMakers(useMemo(() => [clip.ownerPubkey], [clip.ownerPubkey]));
  /** The panel stays in the page once it was opened, so a video that is made or posted is not lost. */
  const [saving, setSaving] = useState<'never' | 'open' | 'shut'>('never');
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  useEffect(() => setShareUrl(`${location.origin}/clip/${clip.id}`), [clip.id]);

  const otherBrand = openInOtherBrand(clip.id);

  const title = clipDisplayTitle(clip);
  const { episodeTitle, showTitle, episodeArt, showArt, video } = clip.snapshot;
  const length = clipTimeLabel(clip.endSec - clip.startSec);
  const ready = resolved && resolved !== 'missing' ? resolved : null;
  // The words come from the episode's own transcript, read now, never from the clip row: a
  // stored quote was the maker's to write (docs/feeds.md, "Clips"). Every line of the
  // clip's range, whole (never cut at a length), as lines that follow playback.
  const { cues, loading: cuesLoading } = useTranscript(ready?.episode.transcriptUrl ?? '', ready?.episode.transcriptType);
  const rangeCues = useMemo(() => cuesOfRange(cues, clip.startSec, clip.endSec), [cues, clip.startSec, clip.endSec]);

  const router = useRouter();
  /**
   * Opens the show page, or with `withEpisode` the episode page. PLAY FULL EPISODE (Chad,
   * 2026-12-12: "it should start that episode from the beginning ... and takes you to that
   * episode's page") plays from 0:00 first, not from the clip's start (`play` with no time
   * would pick up a saved place). The page opens the way <NostrNoteCard> opens a boosted episode: the show goes up first and the page moves
   * to `/` (a new page that opens a show sets the store, never `?podcast=`), the back
   * control returns here (`showOrigin`, set AFTER `selectPodcast`, which clears it), and
   * the feed's own Episode is opened when it arrives, unless another show was picked.
   */
  const openPage = async (withEpisode: boolean) => {
    if (!ready) return;
    const { podcast } = ready;
    const app = useApp.getState();
    app.selectPodcast(podcast);
    app.setShowOrigin({ path: `/clip/${clip.id}`, label: 'clip' });
    router.push('/');
    window.scrollTo({ top: 0 });
    if (!withEpisode || !(podcast.id > 0)) return;
    const loaded = await loadEpisodeFromFeed(podcast.id, clip.itemGuid).catch(() => null);
    if (!loaded || useApp.getState().selectedPodcast?.id !== podcast.id) return;
    useApp.getState().syncSelectedPodcast(loaded.podcast);
    if (loaded.episode) useApp.getState().openEpisode(loaded.episode);
  };
  const onFull = () => {
    if (!ready) return;
    // `play` sets the place only for an item it loads: with this episode already in the
    // player (the clip played first, or a reload brought it back at its saved place), the
    // element keeps its time. So the start also goes through `requestSeek`, the store's
    // seek, which moves a loaded element or retargets one still waiting to start.
    const app = useApp.getState();
    app.play(ready.episode, ready.podcast, 0);
    app.requestSeek(0);
    void openPage(true);
  };
  // The episode and show names link to their pages (Chad, 2026-12-12: "a link on those
  // clip pages back to the main show"). A real href (`showShareUrl`, the site root), so a
  // new tab or a long press works too; a plain click takes the store path of `openPage`.
  const pageLink = (withEpisode: boolean) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0 || !ready) return;
    e.preventDefault();
    void openPage(withEpisode);
  };
  const showHref = ready ? showShareUrl(ready.podcast) : null;
  const episodeHref = ready ? showShareUrl(ready.podcast, clip.itemGuid) : null;

  const onPlay = () => {
    if (!ready) return;
    if (loaded && !useApp.getState().clip?.ended) { togglePlay(); return; }
    playClip(ready.episode, ready.podcast, { id: clip.id, startSec: clip.startSec, endSec: clip.endSec, title, video });
  };

  return (
    <article className="flex flex-col gap-4" data-clip-page={clip.id}>
      {/* A video clip: its picture, with the art there until ▶ (docs/ui.md, "Video clips"). At
          most 40% of the screen's height, so PLAY CLIP stays on the screen of a desktop. */}
      {video && (
        <ClipPicture place="page" on={loaded} image={episodeArt} artwork={showArt} title={showTitle || episodeTitle} seed={clip.feedGuid} className="w-full max-w-[71dvh]">
          {/* A tap on the picture does what the button under it does. That one is the control
              for a keyboard and a screen reader, so this one is no second stop. */}
          <button type="button" tabIndex={-1} aria-hidden disabled={!ready} onClick={onPlay} className="group absolute inset-0 flex items-center justify-center" data-clip-picture-tap>
            {ready && (
              <span className={`flex items-center justify-center w-16 h-16 rounded-full bg-ink/70 text-bone text-2xl transition-opacity duration-200 ${playing ? 'opacity-0 [@media(hover:hover)]:group-hover:opacity-100' : ''}`}>
                {playing ? '❚❚' : '▶'}
              </span>
            )}
          </button>
        </ClipPicture>
      )}
      <div className="flex gap-4 items-start">
        {!video && (
          <PodcastCover
            image={episodeArt}
            artwork={showArt}
            title={showTitle || episodeTitle}
            seed={clip.feedGuid}
            className="w-28 h-28 sm:w-36 sm:h-36 shrink-0 rounded"
          />
        )}
        <div className="min-w-0 flex flex-col gap-1">
          <p className="text-[11px] uppercase tracking-widest text-muted">✂ {video ? 'Video clip' : 'Clip'}</p>
          <h1 className="font-display text-xl sm:text-2xl leading-tight break-words">{title}</h1>
          <p className="text-sm text-muted break-words">
            {episodeHref
              ? <a href={episodeHref} onClick={pageLink(true)} className="underline underline-offset-2 hover:text-bone" data-clip-episode-link>{episodeTitle}</a>
              : episodeTitle}
            {showTitle ? <> · {showHref
              ? <a href={showHref} onClick={pageLink(false)} className="underline underline-offset-2 hover:text-bone" data-clip-show-link>{showTitle}</a>
              : showTitle}</> : null}
          </p>
          {/* ♡ EPISODE ♡ SHOW beside the names they save (Chad, 2026-12-17: "I think the
              favorites need to be at the top and not the bottom"), small and quiet ("new
              buttons small, no second button row"): size 'quiet' is text with no box and
              keeps its word ('sm' drops it below 640 px, and two bare ♡ would not say which
              is which). The app's own hearts, as on the episode and show pages: signed out
              they save on this device, signed in they go through the favorites cycle
              (docs/claude-reference/favorites-rules.md); ids from the RESOLVED episode and
              show, never the clip row. The row keeps its height before the episode resolves,
              so nothing under it moves when the hearts arrive. `-ml-1` lines the glyph up
              with the text above (the control has px-1). */}
          <div className="-ml-1 flex flex-wrap gap-x-3 min-h-11 sm:min-h-6" data-clip-favs>
            {ready && <FavEpisodeHeart episode={ready.episode} podcast={ready.podcast} size="quiet" nameTarget />}
            {ready && <FavHeart podcast={ready.podcast} size="quiet" nameTarget />}
          </div>
          <p className="text-xs text-muted font-mono">
            {clipTimeLabel(clip.startSec)}–{clipTimeLabel(clip.endSec)} · {length}
          </p>
          <p className="text-sm text-muted break-words" data-clip-credit>
            <ClipMaker clip={clip} profiles={makers} link />
          </p>
          {/* Nothing for a maker who hid their name: that clip carries no key. */}
          <BlockButton
            pubkey={clip.ownerPubkey}
            name={makerCredit(makers?.get(clip.ownerPubkey), clip.ownerName)?.name ?? 'this clip’s maker'}
            className="self-start min-h-11 sm:min-h-6 text-xs text-muted hover:text-stop"
          >
            ⊖ mute maker
          </BlockButton>
        </div>
      </div>

      {/* Tighter from 640 px up: five buttons then stand on one line of this column. */}
      <div className="flex flex-wrap gap-3 sm:gap-1.5 sm:[&>.btn-ghost]:px-2.5 items-center">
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
            onClick={onFull}
            data-clip-full
          >
            PLAY FULL EPISODE
          </button>
        )}
        <CopyLinkButton url={shareUrl} title="Copy link to this clip" className="btn-ghost min-h-11" />
        {ready && (
          <button
            type="button"
            className="btn-ghost min-h-11"
            aria-expanded={saving === 'open'}
            aria-controls="clip-save-video"
            onClick={() => setSaving(saving === 'open' ? 'shut' : 'open')}
            data-clip-save-video
          >
            SAVE VIDEO
          </button>
        )}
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
      {ready && clipDrifted(clip, ready.episode) && (video?.file === 'alternate' ? (
        <p className="text-sm text-muted" role="note" data-clip-cut>
          The video and the audio of this episode have different lengths. The clip has the times of the video, so on Audio you can hear different words.
        </p>
      ) : (
        <p className="text-sm text-muted" role="note" data-clip-drift>
          This episode changed since the clip was made, so the clip may start in the wrong place.
        </p>
      ))}

      {/* After the lines about a wrong place: a person reads them before a video of it is posted. */}
      {saving !== 'never' && ready && (
        <div hidden={saving !== 'open'}>
          {/* The file that ▶ plays: a sound clip and a `main` one follow the episode when its
              feed names a new file, as the player does. */}
          <SaveVideo key={clip.id} clip={clip} shown={saving === 'open'} url={video?.file === 'alternate' ? video.url : ready.episode.enclosureUrl} />
        </div>
      )}

      {ready && (rangeCues.length > 0 || cuesLoading) && (
        <section className="card p-4" data-clip-transcript aria-label="Transcript of the clip">
          <ClipTranscript cues={rangeCues} loading={cuesLoading} episodeId={ready.episode.id} startSec={clip.startSec} endSec={clip.endSec} />
        </section>
      )}

      {/* Buddy build only (lib/clip-links.ts; Chad, 2026-12-17, "Clip link 1"): by Chad's link
          rule a clip's public link is the Buddy address, so a Boost Me Bitch listener can land
          here signed out, with no wallet. A small text link under the words, never in the
          button row (⚡ ZAP stays its last button; "keep them simple"). */}
      {otherBrand && (
        <div className="flex" data-clip-secondary>
          <a
            href={otherBrand.href}
            className="inline-flex items-center min-h-11 sm:min-h-6 px-1 text-xs text-muted underline underline-offset-2 hover:text-bone"
            data-clip-open-other
          >
            Open in {otherBrand.name}
          </a>
        </div>
      )}
    </article>
  );
}

/**
 * The clip's lines, following playback: the line at the playhead is marked and kept in view
 * inside the box (`<TranscriptPanel>`, the episode transcript's own panel), only while THIS
 * episode plays inside the clip's range. Its own component, so the position tick re-renders
 * these lines and not the page.
 */
function ClipTranscript({ cues, loading, episodeId, startSec, endSec }: {
  cues: TranscriptCue[];
  loading: boolean;
  episodeId: number;
  startSec: number;
  endSec: number;
}) {
  const at = useApp((s) => (s.current?.episode.id === episodeId ? s.positionSec : null));
  const activeIdx = at !== null && at >= startSec && at < endSec ? transcriptIndexAt(cues, at) : -1;
  return <TranscriptPanel cues={cues} activeIdx={activeIdx} loading={loading} search={false} />;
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
