'use client';
import dynamic from 'next/dynamic';
import { EpisodeClips, useEpisodeClips } from './clips/episode-clips';
import { cloneElement, useEffect, useId, useRef, useState } from 'react';
import { ActionsMenu } from './actions-menu';
import { lookForLateFix, useAsPlaying } from '@/lib/late-fix';
import { useApp } from '@/lib/store';
import { backOr } from '@/lib/view-history';
import { fmt, fmtDate, fmtDuration, fmtSats } from '@/lib/format';
import { useSavedPosition } from '@/lib/resume-position';
import { askVideoSound, muteNote } from './player/video-sound';
import { episodeContentsLabel, episodeVideo, hasValueRecipients, httpUrl, noMusicIn, soundBeside, payableValue, showShareUrl, stripHtml, targetWord, transcriptWord } from '@/lib/util';
import { ValueSplitRows } from './value-split-rows';
import { useItemValue } from '@/lib/use-item-value';
import { useChapters } from '@/lib/chapters';
import { useResolvedSplits } from '@/lib/track-art';
import { EpisodeContents } from './episode-contents';
import { LivePlayedTracks } from './live-played-tracks';
import { useTranscript, transcriptIndexAt } from '@/lib/transcript';
import { TranscriptPanel } from './transcript-ui';
import { useNotesFollows } from './notes-follows';
import { LinkedText } from './linked-text';
import { CopyLinkButton } from './copy-link-button';
import { ShareAtTimeButton } from './share-at-time-button';
import { BoltIcon, CoinIcon } from './icons';
import { PodcastCover } from './podcast-cover';
import { FavEpisodeHeart } from './fav-heart';
import { EpisodeLikeButton } from './episode-like-button';
import { DownloadButton } from './download-button';
import { QueueButton } from './queue-button';
// DEFERRED. It is already rendered conditionally at the site below, so its code
// was in the bundle for a modal most readers never open — `dynamic()` makes the
// download match that condition. `.then((m) => m.BoostModal)` because it is a
// NAMED export and a `dynamic()` resolving the wrong shape renders nothing and
// throws no error.
const BoostModal = dynamic(
  () => import('./boost-modal').then((m) => m.BoostModal),
  { ssr: false },
);
import { BoostAllModal } from './boost-all-modal';
import { EpisodeNostrFeed } from './episode-nostr-feed';
import { useStreamPanel } from './streaming-settings';
import { UnderlineTabs, tabPanelProps } from './underline-tabs';
import { PlayedButton, PlayedMark } from './lists/played-mark';
import type { Episode, ValueBlock } from '@/lib/types';
import { BackBand } from './back-band';

function ValueSplitSection({ value }: { value: ValueBlock }) {
  const suggestedSats =
    value.suggested && Number.isFinite(parseFloat(value.suggested))
      ? Math.round(parseFloat(value.suggested) * 100_000_000)
      : null;

  return (
    <div>
      <p className="text-[11px] uppercase tracking-widest text-muted mb-1.5">Value split</p>
      <div className="text-[11px] text-muted mb-2">
        {value.type} · {value.method}
        {suggestedSats !== null && (
          <span className="text-bolt ml-3">suggested: {fmtSats(suggestedSats)}/min</span>
        )}
      </div>
      <ValueSplitRows value={value} />
    </div>
  );
}

/**
 * SHARE on the episode page — a link to THIS episode, not to its show.
 *
 * Two things it used to do itself and no longer does. It hand-rolled the
 * clipboard write and the COPIED flash, which is the fourth copy of a widget
 * whose whole reason for existing is that copies drift; `<CopyLinkButton>`
 * also clears its timeout on unmount, which this one never did. And it built
 * the URL from `window.location.pathname`, which `showShareUrl` exists to
 * forbid: `?podcast=`/`?episode=` are restored by `<HomePage>`'s mount effect
 * and by nothing else, so a pathname-based link is correct only while the app
 * is served from `/` — true of this view today, and silently false the moment
 * an episode renders anywhere else.
 *
 * The early return stays: on a page about one episode, a button labelled
 * "copy link to this episode" that copies a show link is worse than no button.
 */
function EpisodeShareButton({ episode, podcast }: { episode: Episode; podcast: NonNullable<ReturnType<typeof useApp.getState>['selectedPodcast']> }) {
  if (!episode.guid || !podcast.podcastGuid) return null;
  return (
    <CopyLinkButton
      url={showShareUrl(podcast, episode.guid)}
      title="Copy link to this episode"
      className="tile"
    />
  );
}

// Tabs over the long content sections so the page doesn't stack them all.
// Mirrors the fullscreen player's EpisodeInfoPanel (About/Contents/Transcript),
// plus a Boosts tab for the episode's Nostr feed.
//
// `contents` is ONE tab holding the tracks and the chapters interleaved — see
// <EpisodeContents>. They were two tabs of near-identical rows that largely
// named the same songs.
type InfoTab = 'notes' | 'contents' | 'transcript' | 'clips' | 'boosts';

export function EpisodeDetailView() {
  const selected = useApp((s) => s.selectedEpisode);
  const podcast = useApp((s) => s.selectedPodcast);
  // A row opened from a playlist reaches this page with no payee.
  const read = useItemValue(selected, podcast);
  const closeEpisode = useApp((s) => s.closeEpisode);
  const play = useApp((s) => s.play);
  const requestSeek = useApp((s) => s.requestSeek);
  const togglePlay = useApp((s) => s.togglePlay);
  const current = useApp((s) => s.current);
  // The item in the player: its song windows and chapters file can be newer than this page's
  // own copy, and BOOST and BOOST ALL here pay by them (docs/feeds.md, "A late correction").
  const episode = useAsPlaying(read);
  const inPlayer = !!current && !!episode && current.episode.id === episode.id;
  useEffect(() => { if (inPlayer) void lookForLateFix(); }, [inPlayer]);
  const lateFixLook = useApp((s) => (inPlayer ? s.lateFixLook : 0));
  const isPlaying = useApp((s) => s.isPlaying);
  // Read ONLY while this page's episode is the one playing — every use below is
  // gated on `isThisPlaying`, so an ungated selector re-rendered the whole view
  // (show notes, contents, transcript) once a second for audio it never shows.
  const positionSec = useApp((s) =>
    s.current && s.selectedEpisode && s.current.episode.id === s.selectedEpisode.id ? s.positionSec : 0,
  );
  const openDiscussion = useApp((s) => s.openDiscussion);
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);

  const [boostFor, setBoostFor] = useState<Episode | null>(null);
  const [boostAllFor, setBoostAllFor] = useState<Episode | null>(null);
  const [valueOpen, setValueOpen] = useState(false);
  // Above the early return below, so hook order stays stable.
  const { button: streamButton, dialog: streamDialog } = useStreamPanel(
    podcast,
    hasValueRecipients(payableValue(episode, podcast)),
    noMusicIn(podcast, episode ? [episode] : []),
  );
  const [infoTab, setInfoTab] = useState<InfoTab>('notes');
  // Set by COMMENT, cleared by the comment box once it has scrolled into view
  // and taken focus. A flag rather than a counter: the feed mounts only while
  // its tab is open, so a counter still set from last time would re-focus the
  // box on every later visit to the tab.
  const [commentFocus, setCommentFocus] = useState(false);
  // `useId()`: this view and `<FullscreenPlayer>` can be mounted at the same
  // time, and both strips would otherwise emit the same tab ids.
  const infoTabsId = useId();

  // Lifted here (not in child components) so the tab strip below knows which
  // sections have content. Both hooks no-op on an empty url. Above the early
  // return for stable hook order.
  const { chapters, loading: chaptersLoading } = useChapters(episode?.chaptersUrl ?? '', lateFixLook);
  const { cues: transcriptCues, loading: transcriptLoading } = useTranscript(
    episode?.transcriptUrl ?? '',
    episode?.transcriptType,
  );
  // The episode's tracks. Same reason as the two above — the tab strip has to
  // know whether the section has content. Fetched here rather than passed in:
  // this view is showing a *chosen* episode, which is usually not the one
  // playing, so <Player>'s copy is for a different episode entirely. The
  // endpoint is CDN-cached and shared with both boost modals, and the hook
  // issues nothing at all for an episode with no windows.
  const splits = useResolvedSplits(episode ?? undefined);
  // Callback ref for the show-notes container: injects Follow buttons after each
  // npub when signed in. No-op signed out.
  const notesFollowRef = useNotesFollows(episode?.id);
  // Where this episode was left, if the listener started it and did not finish.
  // `handlePlay` needs nothing for it: `play()` starts there by itself.
  const saved = useSavedPosition(episode, podcast);
  // Listener clips of this episode (alpha only: `useEpisodeClips` asks nothing while
  // NEXT_PUBLIC_CLIPS is off). A tab only when there is at least one.
  const clips = useEpisodeClips(episode, podcast);

  // Before play: can this browser play the sound of its video? Said here only for an item with
  // no audio file. One with an audio file starts with that, and the player says why.
  const noSoundFiles = useApp((s) => s.noSoundFiles);
  const goneFiles = useApp((s) => s.goneFiles);
  const video = episode && episodeVideo(episode)?.source;
  const muteWhy = video ? noSoundFiles.get(video) : undefined;
  const asking = useRef(episode);
  asking.current = episode;
  useEffect(() => { if (video && asking.current) void askVideoSound(asking.current); }, [video]);

  // The ⋯ menu closes itself when the episode changes (`resetKey` below).
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [episode?.id]);

  if (!episode || !podcast) return null;

  const value = payableValue(episode, podcast);
  const hasValue = hasValueRecipients(value);
  const isThisPlaying = current?.episode.id === episode.id;
  const description = !episode.contentEncoded && episode.description
    ? stripHtml(episode.description)
    : '';

  function handlePlay() {
    if (isThisPlaying) {
      togglePlay();
    } else {
      play(episode!, podcast!);
    }
  }

  // Which content sections exist, and which tab is active. A section gets a tab
  // only once it has content; a still-loading chapters/transcript renders its
  // own loading state under the active tab. Mirrors EpisodeInfoPanel.
  const hasShowNotes = !!episode.contentEncoded || !!description;
  // `link` is raw feed text, and React does NOT block a `javascript:` href —
  // it only warns in dev. Same allowlist rule the show-notes sanitizer applies
  // to every other feed-supplied URL that reaches the DOM.
  const episodePageUrl = httpUrl(episode.link);
  const hasTracks = !!splits?.length;
  const hasChapters = !!chapters?.length;
  // One tab for both — <EpisodeContents> interleaves them.
  const hasContents = hasTracks || hasChapters;
  // One label for both sources — chapters win when present. See
  // `episodeContentsLabel`; the fullscreen player's tab strip shares it.
  const contentsLabel = episodeContentsLabel(splits, chapters);
  const hasTranscript = !!transcriptCues?.length;
  const hasBoosts = !!episode.guid; // the feed owns its own loading/empty state
  const chaptersPending = !!episode.chaptersUrl && chaptersLoading;
  const transcriptPending = !!episode.transcriptUrl && transcriptLoading;
  const anyInfo = hasShowNotes || hasContents || hasTranscript || hasBoosts || chaptersPending || transcriptPending;

  const infoTabs: InfoTab[] = [];
  if (hasShowNotes) infoTabs.push('notes');
  if (hasContents) infoTabs.push('contents');
  if (hasTranscript) infoTabs.push('transcript');
  if (clips?.length) infoTabs.push('clips');
  if (hasBoosts) infoTabs.push('boosts');
  const showInfoTabs = infoTabs.length >= 2;
  const activeInfo: InfoTab =
    showInfoTabs && infoTabs.includes(infoTab) ? infoTab
    : infoTabs.length ? infoTabs[0]
    : chaptersPending ? 'contents'
    : transcriptPending ? 'transcript'
    : 'notes';
  // "Lyrics" on a song, "Transcript" on an episode — the player's word too.
  const transcriptLabel = transcriptWord(podcast);
  const infoLabel = (t: InfoTab) =>
    t === 'contents' ? contentsLabel
    : t === 'transcript' ? transcriptLabel
    // One word, not "Boosts & comments": that label is 171px of a 324px strip
    // at 390px and cut the tab off on a three-tab episode. A show with no
    // value block takes no boosts, so its notes are comments; the panel's
    // own heading names both.
    : t === 'clips' ? 'Clips'
    : t === 'boosts' ? (hasValue ? 'Boosts' : 'Comments')
    // The fullscreen player's words for the same panel: ABOUT as a tab, and
    // "About this episode" standing alone. It was SHOW NOTES here, ABOUT
    // there (UI review, 2026-12-08), and the shorter tab helps the strip fit.
    : `About this ${targetWord('item', podcast).toLowerCase()}`;

  // COMMENT: the Comments tab, scrolled to its box with the cursor in it. The
  // box needs the episode guid to tag, which is also what gates the tab.
  // Signed out there is nothing to type into, so it asks for the sign-in.
  const canComment = !!episode.guid;
  const openComment = () => {
    setInfoTab('boosts');
    if (!identity) {
      setSignInOpen(true);
      return;
    }
    setCommentFocus(true);
  };

  const transcriptActiveIdx = isThisPlaying ? transcriptIndexAt(transcriptCues, positionSec) : -1;

  // Jump playback to a timestamp from a chapter/transcript tap. If this episode
  // is already current, seek in place; otherwise start it at that point.
  const seekEpisodeTo = (t: number) => {
    if (isThisPlaying) requestSeek(t);
    else play(episode!, podcast!, t);
  };

  // A link to one moment of this episode, for the rows of <EpisodeContents>.
  // `undefined` — not a builder returning null — when the episode has no guid:
  // `showShareUrl(guid, undefined, t)` returns a SHOW link, so a builder that
  // fell through would give every row a button copying the same link to the
  // whole show, which is the failure <ShareTargets> already documents.
  const rowShareUrl = episode.guid
    ? (t: number) => showShareUrl(podcast, episode.guid, t)
    : undefined;

  return (
    <div>
      {/* `backOr`: a step back through the browser history when the entry
          behind is this show — see lib/view-history.ts. */}
      <BackBand>
        <button onClick={() => backOr({ selectedEpisode: null }, closeEpisode)} className="btn-ghost text-xs">
          ← back to episodes
        </button>
      </BackBand>

      <section className="card p-4 space-y-5">
        {/* Cover beside the title, not above it. Centred at 192px the cover
            cost a phone the whole first screen before a word of the title;
            at 112px in the left column the title, show and date sit level
            with it and the actions land above the fold. Larger from sm: up,
            where there is room. */}
        <div className="grid grid-cols-[112px_1fr] sm:grid-cols-[160px_1fr] gap-4 items-start">
          <PodcastCover
            image={episode.image ?? podcast.image}
            artwork={podcast.artwork}
            title={episode.title}
            seed={episode.guid ?? String(episode.id)}
            className="w-28 h-28 sm:w-40 sm:h-40 border border-bone/20 text-3xl sm:text-4xl"
          />
          <div className="min-w-0">
            <h2 className="font-display text-xl sm:text-3xl font-semibold leading-tight break-words">
              {episode.title}
            </h2>
            {/* The show name opens the show — on a music feed, the album page.
                The same step as `← back to episodes` above, because the
                selected podcast IS that show: a music row plays on tap rather
                than opening this page, so a track reaches it only through a
                deep link, a favorite or a boost card, and each of those
                selects the track's own feed first.

                `.btn-inline`'s underline, not a hover colour, is the signal
                that this line acts: a phone has no hover (docs/ui.md, "What
                makes a control look like a control"). `py-1` makes the
                target 24px at text-xs (WCAG 2.5.8); it replaces `mt-1`, so the
                name sits where it did. `.hit-44` makes the touch target 44px
                tall without moving anything: the title above and the date
                line below are not controls (UI review, 2026-12-08). The accessible name keeps the visible
                text and adds the noun, e.g. "Open album that lasts forever".
                No title, no button: an empty one is a focus stop with no name. */}
            {podcast.title ? (
              <button
                type="button"
                onClick={() => backOr({ selectedEpisode: null }, closeEpisode)}
                className="btn-inline hit-44 block max-w-full text-left break-words py-1 text-xs sm:text-sm text-muted [@media(hover:hover)]:hover:text-bone"
                aria-label={`Open ${targetWord('feed', podcast).toLowerCase()} ${podcast.title}`}
              >
                {podcast.title}
              </button>
            ) : null}
            <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted ${podcast.title ? 'mt-1' : 'mt-2'}`}>
              {episode.datePublished ? <span>{fmtDate(episode.datePublished)}</span> : null}
              {episode.duration ? <span>{fmtDuration(episode.duration)}</span> : null}
              {episode.episode ? <span>Episode {episode.episode}</span> : null}
              {episode.season ? <span>Season {episode.season}</span> : null}
              <PlayedMark episode={episode} podcast={podcast} bare />
            </div>
          </div>
        </div>

        {/* THE PRIMARIES AND ONE ⋯. Every other action is in the menu.

            This was eight buttons in a wrapping row at four sizes, then two
            44px primaries over a row of up to nine `.tile`s, with the two rare
            actions behind a MORE tile. On 2026-12-05 Chad asked to try the page
            with only PLAY and BOOST in sight: "let's see what just a play and
            boost button looks like, and then put queue, favorite, like,
            download and everything else behind the 3 dots, to see if that
            simplified version looks better". The episode, its notes, its
            chapters and its transcript are the page; the ⋯ is the same shape
            as the fullscreen player's, which he named as the model. A TRIAL on
            ui-batch (docs/ui.md); the tile row is in git history.

            BOOST is gated on `hasValue` exactly as before; without a value
            block COMMENT takes its column, and with neither PLAY runs up to
            the ⋯. The FAB that used to float BOOST over the page is gone: BOOST
            is a primary up here, and the mini-bar carries its own once playback
            starts. */}
        <div
          className={hasValue || canComment
            ? 'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3rem] gap-2'
            : 'grid grid-cols-[minmax(0,1fr)_3rem] gap-2'}
        >
          <button
            type="button"
            onClick={handlePlay}
            // The player's filled white in every state, PLAY, RESUME and
            // PAUSE: one look for Play across the app (UI review, 2026-12-08,
            // finding 5). It was `.btn-bolt-soft`, a yellow outline, while this
            // episode was the current one, which made BOOST beside it the
            // stronger of the two. The word already says the state.
            className="btn h-11 w-full"
            aria-label={isThisPlaying && isPlaying ? 'Pause' : isThisPlaying ? 'Resume' : saved ? `Resume at ${fmt(saved.t)}` : 'Play'}
          >
            {isThisPlaying && isPlaying ? '❚❚ PAUSE' : isThisPlaying ? '▶ RESUME' : saved ? `▶ RESUME ${fmt(saved.t)}` : '▶ PLAY'}
          </button>
          {hasValue && (
            <button
              type="button"
              onClick={() => setBoostFor(episode)}
              className="btn-bolt h-11 w-full"
              aria-label="Boost this episode"
            >
              <BoltIcon /> BOOST
            </button>
          )}
          {/* A show with no value block takes no boosts, so COMMENT is the
              second primary — the column BOOST holds on a value show. On a
              value show there is NO comment control up here at all: BOOST is
              the response that show asks for, and a free COMMENT beside it
              competes with the payment. The Boosts tab drops its comment box on
              a value show for the same reason (`commentable`). */}
          {!hasValue && canComment && (
            <button
              type="button"
              onClick={openComment}
              className="btn-nostr h-11 w-full"
              aria-label="Comment on this episode"
            >
              <span aria-hidden>💬</span> COMMENT
            </button>
          )}
          {/* "More actions" is the MORE tile's old name, kept so the e2e
              scripts that open the menu for "Boost all N tracks" still find it. */}
          <ActionsMenu
            label="More actions"
            menuLabel="This episode's actions"
            resetKey={episode.id}
            tiles={(close) => (
              <>
                {/* QUEUE first, the closest sibling of PLAY: both answer "when
                    do I hear this". It was kept OUT of the menu while the menu
                    held only the rare actions ("queueing is the feature");
                    Chad's 2026-12-05 trial puts every action here, QUEUE first. */}
                <QueueButton episode={episode} podcast={podcast} size="tile" />
                <FavEpisodeHeart episode={episode} podcast={podcast} size="tile" />
                {/* Beside the heart and never merged with it: ♡ is a FAVORITE in
                    this app's synced list, 👍 is a public kind:17 other apps count. */}
                <EpisodeLikeButton episode={episode} podcast={podcast} />
                <DownloadButton episode={episode} podcast={podcast} size="tile" />
                <PlayedButton episode={episode} podcast={podcast} />
                <EpisodeShareButton episode={episode} podcast={podcast} />
                {/* While THIS episode is the one in the player: a link that starts
                    it at the player's second (Chad, 2026-12-12). Nothing otherwise —
                    the player's place belongs to whatever it is playing. */}
                <ShareAtTimeButton podcast={podcast} episode={episode} />
                {/* Streaming is a SHOW-scoped setting, so this edits the same
                    keys as the show header's STREAM — it's here because this is
                    the page a listener is on when they decide to play something.
                    SUPPORT below is show-scoped from an episode page for the
                    same reason.
                    `cloneElement` to restyle rather than a prop on
                    `useStreamPanel`: the hook lives in streaming-settings.tsx, a
                    money-path file, and this is a class name. Its DIALOG is
                    rendered by this page (`streamDialog`), not by the tile, so
                    the menu closes on the press (`ActionsMenu`, it opens a
                    dialog) and the dialog stays. */}
                {streamButton && cloneElement(
                  streamButton,
                  { className: 'tile' },
                  <span aria-hidden className="text-lg leading-none">≋</span>,
                  'STREAM',
                )}
                {/* <podcast:funding>: this episode's own link when its <item>
                    names one, else the show's. Both were checked by `httpUrl`
                    at parse. */}
                {(() => {
                  const link = episode.funding?.[0]?.url ? episode.funding[0] : podcast.funding?.[0];
                  // Again here: a history or queue episode comes back from disk.
                  const url = httpUrl(link?.url);
                  return link && url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="tile"
                      title={link.message || 'Support this show'}
                    >
                      <CoinIcon /> SUPPORT
                    </a>
                  ) : null;
                })()}
                {episode.socialInteract?.length ? (
                  <button
                    type="button"
                    onClick={() => { close(); openDiscussion(episode); }}
                    className="tile hover:border-nostr/70 hover:text-nostr"
                    aria-label="Open episode discussion"
                  >
                    <span aria-hidden className="text-lg leading-none">💬</span> DISCUSS
                  </button>
                ) : null}
              </>
            )}
            // The two rare actions keep their sentence: "Boost all 15 tracks"
            // does not fit a tile's one word.
            rows={(episode.valueTimeSplits?.length || episodePageUrl) ? (close) => (
              <>
                {episode.valueTimeSplits?.length ? (
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => { close(); setBoostAllFor(episode); }}
                    className="w-full text-left px-3 h-11 hover:bg-bone/5 transition flex items-center gap-2 text-sm"
                  >
                    <span className="text-bolt">⚡</span>
                    <span>Boost all {episode.valueTimeSplits.length} tracks</span>
                  </button>
                ) : null}
                {/* `link` is raw feed text, and React does NOT block a
                    `javascript:` href — it only warns in dev. `httpUrl` is the
                    same allowlist the show-notes sanitizer applies. */}
                {episodePageUrl ? (
                  <a
                    role="menuitem"
                    href={episodePageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={close}
                    className="w-full text-left px-3 h-11 hover:bg-bone/5 transition flex items-center gap-2 text-sm"
                  >
                    <span className="text-muted">↗</span>
                    <span>Open episode page</span>
                  </a>
                ) : null}
              </>
            ) : undefined}
          />
        </div>
        {muteWhy && !soundBeside(episode, goneFiles) && (
          <p className="text-xs text-muted" data-video-no-sound>{muteNote('mute', muteWhy, false).full}</p>
        )}

        {/* Value split — a hairline disclosure row, not a stamp. The stamp was
            the one 10px bordered thing among 38px buttons, and it read as a
            badge rather than a control. A full-width 44px row is a control. */}
        {value && (
          <div className="border-t border-bone/10">
            <button
              type="button"
              onClick={() => setValueOpen((v) => !v)}
              className="flex w-full items-center gap-2 h-11 text-xs text-muted hover:text-bone transition"
              aria-expanded={valueOpen}
            >
              <BoltIcon className="w-3.5 h-3.5 text-bolt" />
              <span>Splits to {value.recipients?.length ?? 0} recipient{(value.recipients?.length ?? 0) === 1 ? '' : 's'}</span>
              <span aria-hidden className={`ml-auto transition-transform ${valueOpen ? 'rotate-180' : ''}`}>▾</span>
            </button>
            {valueOpen && <div className="pb-2"><ValueSplitSection value={value} /></div>}
          </div>
        )}

        {/* Portalled by <ModalShell>; rendered bare, see `useStreamPanel`. */}
        {streamDialog}

        {/* The songs a live broadcast has played so far, each favoritable — the
            live twin of the contents tab below, which has no timeline to list on
            a live item. Above the tabs rather than inside them: the log only
            exists while the show is on air, and a tab is a thing you have to
            know to open. Renders nothing on an ordinary episode, and nothing on
            a live item that is not the one playing — the log belongs to the
            broadcast being listened to, not to whichever page is open. */}
        <LivePlayedTracks
          episode={episode}
          fallbackImg={episode.image || podcast.image || podcast.artwork}
          className="border-t border-bone/10 pt-4"
        />

        {/* Show notes / Chapters / Transcript — tabbed so they don't all stack. */}
        {anyInfo && (
          <div className="border-t border-bone/10 pt-4">
            {showInfoTabs ? (
              // One strip shared with the fullscreen player — see
              // <UnderlineTabs> for why it is an underline and not a pill.
              <UnderlineTabs
                className="mb-4"
                tabs={infoTabs.map((t) => ({ id: t, label: t === 'notes' ? 'About' : infoLabel(t) }))}
                active={activeInfo}
                onChange={setInfoTab}
                idBase={infoTabsId}
              />
            ) : (
              <p className="text-[11px] uppercase tracking-widest text-muted mb-2">{infoLabel(activeInfo)}</p>
            )}

            {/* THE PANEL the strip above points at — one element for all the
                panes, because only one renders at a time. See `tabPanelProps`. */}
            <div {...tabPanelProps(infoTabsId, activeInfo)}>
            {activeInfo === 'notes' && (
              <>
                {/* `overflow-x-clip`, NOT `overflow-x-hidden` — the same rule
                    `html, body` carries in globals.css, and it bit here for the
                    same reason. CSS will not let one axis be `hidden` while the
                    other is `visible`: `overflow-x: hidden` computes overflow-y
                    to `auto`, so this became a vertical SCROLL CONTAINER. Show
                    notes are arbitrary feed HTML and this container also has
                    Follow buttons injected into it (`notesFollowRef`), so a few
                    pixels of overflow are routine — an inline-flex chip sitting
                    below the text baseline is enough. The result was a panel
                    that scrolled a little inside the page, on a section that
                    should simply be as tall as its content. `clip` gives the
                    identical horizontal clipping and creates no scroll box. */}
                {episode.contentEncoded ? (
                  <div
                    ref={notesFollowRef}
                    className="show-notes text-sm text-bone/80 leading-relaxed overflow-x-clip lg:max-w-[80ch]"
                    dangerouslySetInnerHTML={{ __html: episode.contentEncoded }}
                  />
                ) : description ? (
                  <div className="text-sm text-bone/80 leading-relaxed whitespace-pre-wrap break-words overflow-x-clip lg:max-w-[80ch]">
                    <LinkedText text={description} />
                  </div>
                ) : null}
              </>
            )}

            {/* The episode's own timeline — the tracks it played and its
                chapters, in ONE list. See <EpisodeContents>: the heart still
                rides on the valueTimeSplit window, and no chapter is ever mapped
                to one.

                `currentSec` is UNDEFINED unless this is the episode actually
                playing, so nothing highlights on a list someone is only reading
                — 0 would be a real position and would light up any window
                authored at startTime 0.

                `||`, never `??`, and `artwork` is not optional. Podcast Index
                returns "" rather than omitting an absent image, and `'' ?? x` is
                `''` — so on exactly the episodes with no art of their own, the
                ones this fallback exists for, it silently did nothing.
                `podcast.artwork` is the third link because a dead channel
                <image> beside a working <itunes:image> is the documented case
                (Homegrown Hits) that PodcastCover was written for; omitting it
                here fell back to a 404. */}
            {activeInfo === 'contents' && (
              hasContents ? (
                <EpisodeContents
                  splits={splits}
                  chapters={chapters}
                  currentSec={isThisPlaying ? positionSec : undefined}
                  onSeek={seekEpisodeTo}
                  shareUrlFor={rowShareUrl}
                  fallbackImg={episode.image || podcast?.image || podcast?.artwork}
                />
              ) : (
                <p className="text-xs text-muted">Loading chapters…</p>
              )
            )}

            {activeInfo === 'transcript' && (
              <TranscriptPanel
                cues={transcriptCues}
                activeIdx={transcriptActiveIdx}
                onSeek={seekEpisodeTo}
                loading={transcriptLoading}
                noun={transcriptLabel === 'Lyrics' ? 'lyrics' : 'transcript'}
              />
            )}

            {/* Mounted only when active — lazy-loads the relay query (the feed
                paints its cache instantly on remount) and keeps its own
                loading/empty state. min-height reserves the feed's area so its
                short "searching relays…" first frame can't collapse the page
                height and yank the scroll position up when you open this tab. */}
            {activeInfo === 'clips' && clips?.length ? (
              <EpisodeClips clips={clips} episode={episode} podcast={podcast} />
            ) : null}

            {activeInfo === 'boosts' && episode.guid && (
              <div className="min-h-[70vh]">
                <EpisodeNostrFeed
                  episode={episode}
                  episodeGuid={episode.guid}
                  podcast={podcast}
                  commentable={!hasValue}
                  focusComment={commentFocus}
                  onCommentFocused={() => setCommentFocus(false)}
                />
              </div>
            )}
            </div>
          </div>
        )}
      </section>

      {boostFor && (
        <BoostModal
          episode={boostFor}
          podcast={podcast}
          positionSec={isThisPlaying ? positionSec : 0}
          onClose={() => setBoostFor(null)}
        />
      )}
      {boostAllFor && (
        <BoostAllModal
          episode={boostAllFor}
          podcast={podcast}
          onClose={() => setBoostAllFor(null)}
        />
      )}
    </div>
  );
}
