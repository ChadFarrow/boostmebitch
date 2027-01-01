'use client';
import { clipTargetFor } from '@/lib/clips';
import { ClipTile } from './clips/clip-tile';
import { ClipSheet } from './clips/clip-sheet';
import { BookmarkButton, BookmarkLine, useBookmarkTap } from './clips/bookmark-tap';
import { EpisodeClips, useEpisodeClips } from './clips/episode-clips';
import dynamic from 'next/dynamic';
import { CopyLinkButton } from './copy-link-button';
import { ShareAtTimeButton } from './share-at-time-button';
import { createPortal } from 'react-dom';
import { useAnchoredMenu } from './use-anchored-menu';
import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { InPortal, OutPortal, createHtmlPortalNode, type HtmlPortalNode } from 'react-reverse-portal';
import { broughtVideo, isMusicItem, useApp } from '@/lib/store';
import { loadEpisodeFromFeed } from '@/lib/podcast-meta';
import { fmt } from '@/lib/format';
import { chapterState, buildChapterNav, type ChapterEntry } from '@/lib/chapters';
import { nowPlayingArt } from '@/lib/track-art';
import { lockScroll } from '@/lib/scroll-lock';
import { useSavedPosition, RESUME_GAP_SEC } from '@/lib/resume-position';
import { ChapterTicks, ChapterHoverTip, ChapterLabel } from './chapter-ui';
import { ErrorBoundary } from './error-boundary';
import type { TranscriptCue } from '@/lib/transcript';
// DEFERRED, all five, and the mount gate below is what makes it safe.
//
// `<FullscreenPlayer>`'s subtree is already gated on `everOpened`, so none of
// these RUNS until the player is opened — but a static import puts their code in
// the first load of every route regardless, because `<Player>` imports this
// component statically and `<Player>` is in the ROOT LAYOUT. `dynamic()` defers
// the download to match the gate that already defers the execution.
//
// `.then((m) => m.X)` on every one: these are NAMED exports, and a `dynamic()`
// that resolves the wrong shape renders nothing and throws no error. That is the
// one failure mode worth re-reading this block for.
//
// `ssr: false` because `everOpened` is false on the server and on the first
// client render, so there is nothing to server-render here in any case.
//
// **EVERY ONE OF THESE IS RENDERED INSIDE `<Pane>` BELOW, AND THAT IS NOT
// TIDINESS — IT IS THE DIFFERENCE BETWEEN LOSING A TAB AND LOSING PLAYBACK.**
// `dynamic()` downloads a chunk on first render, and a chunk that will not
// download makes `import()` REJECT, which React raises as a throw. `<Player>`
// is wrapped in `<ErrorBoundary label="Player">` with a `null` fallback
// (`app/layout.tsx`), and `<FullscreenPlayer>` renders inside `<Player>` — so
// that throw unmounted the ENTIRE player: the mini-bar, and with it the
// `<audio>` element that was playing.
//
// Reported from an iPhone on 2026-09-20, in airplane mode, playing a DOWNLOADED
// episode: *"I can play the episode in airplane mode but when I click the now
// playing bar at the bottom it stops playing and the now playing bar goes
// away."* — and, asked to describe it, *"it flashes open, then vanishes"*, with
// the same tap fine on wifi. Offline is the whole condition: these chunks are
// fetched on FIRST OPEN, so a listener who downloads episodes, goes offline and
// then opens the player for the first time asks for a file that was never
// cached. The service worker caches `/_next/static/*` cache-first, but only
// what it has already SEEN.
const TranscriptPanel = dynamic(
  () => import('./transcript-ui').then((m) => m.TranscriptPanel),
  { ssr: false },
);
const EpisodeContents = dynamic(
  () => import('./episode-contents').then((m) => m.EpisodeContents),
  { ssr: false },
);
const LivePlayedTracks = dynamic(
  () => import('./live-played-tracks').then((m) => m.LivePlayedTracks),
  { ssr: false },
);
import type { Episode, Podcast, ValueTimeSplit } from '@/lib/types';
import { parseStreamId, isLiveStreamId, liveHostShareUrl } from '@/lib/nostr';
import { BoltIcon, ChevronDownIcon, PipIcon, FullscreenIcon, ExitFullscreenIcon } from './icons';
import {
  episodeContentsLabel,
  splitsShownAt,
  hasValueRecipients,
  noMusicIn,
  payableValue,
  boostGate,
  boostButtonTitle,
  boostClosedLine,
  isFeedlessStation,
  showLine,
  playsAsTracks,
  transcriptWord,
  showShareUrl,
  targetWord,
  authorLine,
  stripHtml,
  fullscreenElement,
  fullscreenSupported,
  toggleFullscreen,
  exitFullscreen,
  FAST_PLAYBACK_RATES,
  isHlsUrl,
  epKey,
  shuffleIndexOf,
  isPlayingRow,
  playingRowIndex,
  sameList,
} from '@/lib/util';
// The two heaviest panes, and the ones the mount-gate comment below singles out:
// `<LiveChat>` opens a SECOND SimplePool (~7 WebSockets, a persistent
// subscription and a 12s poll) and `<EpisodeSocialThread>` fires a BFS relay
// query per episode.
const EpisodeSocialThread = dynamic(
  () => import('./episode-social-thread').then((m) => m.EpisodeSocialThread),
  { ssr: false },
);
/**
 * Pull the five pane chunks into the HTTP/service-worker cache WHILE THERE IS A
 * CONNECTION, so opening the player offline needs no network at all.
 *
 * `<Pane>` below stops a missing chunk from killing playback. It does not make
 * the tab WORK — and "Tracks" showing an apology on the one screen a listener
 * opened specifically because they are offline is a poor second prize. The
 * service worker caches `/_next/static/*` cache-first, but only what it has
 * already SEEN, and these are fetched on FIRST OPEN: download episodes, go
 * offline, open the player for the first time, and nothing ever cached them.
 *
 * ON IDLE, NOT ON MOUNT, and that ordering is the whole reason `dynamic()` is
 * here. A static import would put this code in the first load of every route,
 * because `<Player>` is in the ROOT LAYOUT — the deferral exists to keep it out.
 * Warming after the page is interactive keeps that win and pays the download
 * from spare time instead.
 *
 * `requestIdleCallback` with a `setTimeout` fallback: iOS Safari only shipped it
 * in 17.4, and this app is used on older iPhones — the exact devices this whole
 * offline path is for.
 *
 * Failures are swallowed on purpose. This is an optimisation; if it cannot run,
 * the boundary below is still there and nothing is worse than before.
 */
let panesWarmed = false;
export function warmPlayerPanes(): void {
  if (panesWarmed || typeof window === 'undefined') return;
  // `navigator.onLine` is a weak signal — true on a captive portal — but it is
  // the right one HERE, where a false positive costs a failed prefetch nobody
  // sees. It is only unusable where the answer must be trusted.
  if (navigator.onLine === false) return;
  panesWarmed = true;
  const run = () => {
    void import('./transcript-ui').catch(() => {});
    void import('./episode-contents').catch(() => {});
    void import('./live-played-tracks').catch(() => {});
    void import('./episode-social-thread').catch(() => {});
    void import('./live-chat').catch(() => {});
  };
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback;
  const schedule = () => {
    if (typeof idle === 'function') idle(run, { timeout: 8000 });
    else setTimeout(run, 4000);
  };
  // Wait for the worker before warming, so a chunk this DOES fetch is
  // intercepted and cached by it rather than only by the browser.
  //
  // MEASURED, and not what I first assumed: after a cold offline start the
  // panes load and `bmb-sw-static-*` does not exist at all. Next preloads these
  // chunks during the first page load — before the worker controls that load —
  // so they are already in the HTTP cache and this `import()` is usually a
  // no-op. It stays because it costs nothing on idle and covers the case where
  // that preload does not happen; it is NOT what makes the offline open work.
  // What makes it work is the HTTP cache, which survives an app close but is
  // the browser's to evict — and `<Pane>` below is what covers the eviction.
  const swReady = navigator.serviceWorker?.ready;
  if (swReady) swReady.then(schedule).catch(schedule);
  else schedule();
}

/**
 * The blast radius of a lazy pane, cut down to the pane.
 *
 * `<Player>` sits behind one `<ErrorBoundary label="Player">` whose fallback is
 * `null` — deliberately, because losing playback should cost the player and not
 * the page. **But a tab nobody is looking at is not playback**, and that
 * boundary could not tell the difference: an `import()` that rejected for a
 * chunk this device never cached took the mini-bar and the `<audio>` element
 * with it, mid-episode, offline, which is when a downloaded episode is the only
 * thing that still works.
 *
 * So each pane gets its own boundary, nested inside that one. The fallback is a
 * SENTENCE rather than `null`: this repo's rule is that a guard which silently
 * withholds is indistinguishable from a broken one, and an empty tab beside a
 * working transport reads as a bug in the tab.
 *
 * `id` is the episode, where the caller has one: the same contract the outer
 * boundary documents, so a chunk that failed for one episode does not leave the
 * tab dead for the next. The two panes inside `<EpisodeInfoPanel>` pass none and
 * need none — they are rendered only while their tab is `active`, so leaving the
 * tab unmounts the boundary with them and returning is already a fresh mount.
 * (`<EpisodeInfoPanel>` has never taken `episode`, and this is not the reason to
 * start.) Either way the chunk is not re-downloaded — React caches a rejected
 * `lazy()` — but the remount is what lets a later online open succeed.
 */
function Pane({ id, label, children }: { id?: string | number; label: string; children: ReactNode }) {
  return (
    <ErrorBoundary
      label={label}
      resetKey={id}
      fallback={
        <p className="text-xs text-muted">
          This part could not load. It needs a connection the first time you open it — the
          episode keeps playing.
        </p>
      }
    >
      {children}
    </ErrorBoundary>
  );
}


import { LinkedText } from './linked-text';
import { UnderlineTabs, tabPanelProps } from './underline-tabs';
import { PodcastCover } from './podcast-cover';
import { FavEpisodeHeart, FavHeart } from './fav-heart';
import { SaveToPlaylistButton, SaveToPlaylistSheet, targetFromEpisode, type SaveTarget } from './community/save-to-playlist';
import { EpisodeLikeButton } from './episode-like-button';
import { DownloadButton } from './download-button';
import { PlaySource, type PlaySourceKind } from './player/play-source';
import { SplitsRow } from './player/splits-row';
import { TransportControls } from './transport-controls';
import { SpeedButton, FastSpeedButton, SpeedSlider } from './player/speed-button';
import { VideoToggle, videoToggleShows } from './video-toggle';
const LiveChat = dynamic(() => import('./live-chat').then((m) => m.LiveChat), { ssr: false });
// The IRC chat beside an opted-in RSS live stream (docs/irc.md). Deferred like
// <LiveChat>, and rendered inside <Pane> for the reason the block above gives.
const IrcChat = dynamic(() => import('./irc-chat').then((m) => m.IrcChat), { ssr: false });
import { AuthControl } from './auth-control';
import { WalletBalanceBox } from './wallet-balance';
import { NowPlayingAccountMenu } from './nostr-auth/now-playing-account-menu';
import { StreamMeter, useStreamPanel } from './streaming-settings';
import { useLiveBlockImage } from './live-now-playing';
import { LiveEdge } from './player/live-edge';
import { VolumeControl } from './player/volume-control';
import { CoverTap } from './player/cover-tap';
import { LiveChatPager, type LivePagerPage } from './player/live-chat-pager';
import { useFollowActiveRow } from './player/use-follow-active-row';
import { usePlayerDialog } from './player/use-player-dialog';
import { IRC_GATEWAY_URL, ircChannelFor, ircGatewayOk } from '@/lib/irc/shows';
import { livePlayedSnapshot, subscribeLivePlayed } from '@/lib/live-played';

// THE TOP BAR'S CONTROLS FROM lg:, all five — ← BACK, ⋯, the balance box, the
// identity chip and ✕ — plus <AuthControl overlay>'s SIGN IN, which carries the
// same literal because it cannot import this file. Below lg: they stay 26px,
// the phone bar's size and the cover's reserve (docs/ui.md). From lg: the
// cover is capped by `lg:max-w-xl`, not by the bar, so the bar can match
// <AppHeader>'s 38px .btn-ghost and the two screens' top-right clusters read
// as one set. `h-`, not `py-`: the glyphs' line boxes differ (⋯ at text-xl,
// ← BACK at text-sm), and a fixed box keeps all six the same height.
const BAR_CHIP_LG = 'lg:h-[38px] lg:px-3';

// About-this-episode text + the episode's tracks + Podcasting 2.0 chapters +
// transcript, toggled by a tab strip — and, on a track, the list it plays in.
// Tabs show only for sections with real content (2+); a lone section renders
// under a plain label, except a track list, whose strip shows alone. A still-loading
// section renders its own loading state. Returns null when there's nothing to
// show and nothing loading.
//
// `contents` is ONE tab holding the tracks and the chapters interleaved — see
// <EpisodeContents>. They were two tabs of near-identical rows that largely
// named the same songs.
//
// `tracks` is the list of the album, playlist or shuffle this TRACK plays in,
// first in the strip when there is one (`trackList` in <FullscreenPlayer>).
type InfoTab = 'tracks' | 'about' | 'contents' | 'transcript' | 'clips' | 'lyrics';

/** See `songLyrics` on <FullscreenPlayer>. `title` is the song's, for the tab. */
export interface SongLyrics {
  cues: TranscriptCue[] | null;
  loading: boolean;
  activeIdx: number;
  title?: string;
}

/** The tabs over the RSS pane's body while the IRC chat shows (docs/irc.md). */
type LiveTab = 'chat' | 'played' | 'about';

/**
 * The IRC channel for what is playing, or null (docs/irc.md): a show on the
 * opt-in list, on a deploy with a gateway address, and not a Nostr stream —
 * that one keeps <LiveChat>. Whether the panel SHOWS also needs the item to be
 * live, or joined on (`showIrc`).
 */
/** `sm:`. Below it a live show with the IRC chat is the phone pager. */
const WIDE_QUERY = '(min-width: 640px)';
function subscribeWide(cb: () => void): () => void {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

function ircChannelOf(episode: Episode, podcast: Podcast): string | null {
  if (!ircGatewayOk(IRC_GATEWAY_URL)) return null;
  if (isHlsUrl(episode.enclosureUrl) && isLiveStreamId(episode.guid)) return null;
  return ircChannelFor(podcast.podcastGuid);
}

/** The TRACKS tab, built by <FullscreenPlayer>, which owns the rows' presses.
 *  `attrs` go on the panel: `data-shuffle-panel` or `data-track-panel`, which
 *  `e2e:shuffle` and `e2e:lyrics` find the list by. */
interface TrackListTab {
  label: string;
  attrs: Record<`data-${string}`, string>;
  body: ReactNode;
}

/**
 * A now-playing track list's scroll box, kept on the playing row
 * (`useFollowActiveRow`). The hook lives here, not in <FullscreenPlayer>,
 * because the list now MOUNTS WITH THE TRACKS TAB: a look at LYRICS unmounts
 * it, and the box that comes back is a new one. Keyed on `[open, index]` from
 * the sheet, the hook never scrolled that box, so the list came back at row 1
 * with the playing row out of sight — Chad's report of 2026-11-14 again. Here
 * every mount is the hook's first run on its box: the instant first scroll.
 */
function FollowList({ open, activeIndex, children }: { open: boolean; activeIndex: number; children: ReactNode }) {
  const ref = useFollowActiveRow<HTMLUListElement>(open, activeIndex);
  return (
    <ul ref={ref} className="space-y-1 text-sm max-h-80 overflow-y-auto pr-2">
      {children}
    </ul>
  );
}

function EpisodeInfoPanel({
  description,
  splits,
  chapters,
  chaptersLoading,
  hasChaptersUrl,
  transcriptCues,
  transcriptLoading,
  transcriptActiveIdx,
  hasTranscriptUrl,
  transcriptLabel,
  songLyrics,
  trackList,
  onSeek,
  currentSec,
  shareUrlFor,
  chapterFallbackImg,
  clipsPanel,
}: {
  description: string;
  /** Resolved `<podcast:valueTimeSplit>` windows — the tracks this episode
   *  played. Fetched once by <Player> for the same reason `chapters` is: this
   *  component is always mounted, so its own hook would double the request. */
  splits: ValueTimeSplit[] | null;
  chapters: ChapterEntry[] | null;
  chaptersLoading: boolean;
  hasChaptersUrl: boolean;
  transcriptCues: TranscriptCue[] | null;
  transcriptLoading: boolean;
  transcriptActiveIdx: number;
  hasTranscriptUrl: boolean;
  /** The item's own transcript is "Lyrics" on a song and "Transcript" on an
   *  episode (`transcriptWord`). */
  transcriptLabel: 'Lyrics' | 'Transcript';
  /** A song inside a show: its own tab, beside the show's transcript. */
  songLyrics: SongLyrics | null;
  /** The TRACKS tab, or null for an item no list belongs to (an episode, a
   *  track opened on its own). */
  trackList: TrackListTab | null;
  onSeek: (s: number) => void;
  currentSec: number;
  /** Builds a link to one moment of this episode, for the rows of
   *  <EpisodeContents>. Threaded from the render site rather than rebuilt here:
   *  this panel has never taken `episode`/`podcast`, and the guard against
   *  `showShareUrl(guid, undefined, t)` falling through to a SHOW link belongs
   *  where those are in scope. */
  shareUrlFor?: (startSec: number) => string | null;
  // The episode's own art, for chapters that ship no `img` of their own.
  chapterFallbackImg?: string;
  /** The CLIPS tab's panel, built at the render site (where `episode`/`podcast` are
   *  in scope, as `shareUrlFor`), or null for no tab: alpha only, and only when the
   *  episode has a public clip. */
  clipsPanel?: ReactNode;
}) {
  // NULL UNTIL THE LISTENER PICKS ONE, and then `tabs[0]` shows: TRACKS on a
  // track with a list, ABOUT on an episode with notes. It was `'about'`, which
  // was `tabs[0]` until TRACKS went in front of it. A pick is kept across the
  // tracks of an album: a listener reading LYRICS stays on LYRICS, and a song
  // with none shows TRACKS until the next one that has some.
  const [tab, setTab] = useState<InfoTab | null>(null);
  // `useId()`, per `<CollapsibleHeading>`'s stated contract for the same kind of
  // wiring: the id must be unique per instance, and this component and
  // `<EpisodeDetailView>` can both be mounted at once.
  const tabsId = useId();

  const hasDescription = !!description;
  const hasTracks = !!splits?.length;
  const hasChapters = !!chapters?.length;
  // One tab for both — <EpisodeContents> interleaves them.
  const hasContents = hasTracks || hasChapters;
  // One label for both sources — chapters win when present. See
  // `episodeContentsLabel`; the episode page's tab strip shares it.
  const contentsLabel = episodeContentsLabel(splits, chapters);
  const hasTranscript = !!transcriptCues?.length;
  // Only once it has lines: a window whose file is still loading, failed or
  // parsed to nothing shows no tab, so there is never an empty LYRICS.
  const hasSongLyrics = !!songLyrics?.cues?.length;
  const chaptersPending = hasChaptersUrl && chaptersLoading;
  const transcriptPending = hasTranscriptUrl && transcriptLoading;

  // Only sections with loaded content get a tab; a pending section joins once
  // it resolves. TRACKS first, then ABOUT, then LYRICS — Chad's order.
  const tabs: InfoTab[] = [];
  if (trackList) tabs.push('tracks');
  if (hasDescription) tabs.push('about');
  if (hasContents) tabs.push('contents');
  if (hasTranscript) tabs.push('transcript');
  if (clipsPanel) tabs.push('clips');
  if (hasSongLyrics) tabs.push('lyrics');

  // WITH A TRACK LIST THE STRIP SHOWS EVEN ALONE. Lyrics join after their fetch
  // and a song may have no notes, so a strip that came and went with the
  // second tab swapped a 25px label for a 61px strip and moved the list 36px
  // under the listener, on every track that differed — the jump Chad reported
  // on 2026-11-13 for the splits row. One tab, one height, every track.
  const showTabs = tabs.length >= 2 || !!trackList;
  // A song's LYRICS tab goes when its window ends. Somebody reading along lands
  // on the show's track list then — the timeline the next song is on — rather
  // than on the About text at the top.
  const active: InfoTab =
    showTabs && tab && tabs.includes(tab) ? tab
    : showTabs && tab === 'lyrics' && tabs.includes('contents') ? 'contents'
    : tabs.length ? tabs[0]
    : chaptersPending ? 'contents'
    : 'transcript';

  // THE PANEL KEEPS THE LIST'S HEIGHT while ABOUT or LYRICS shows. On a phone
  // the strip sits low on the sheet, the sheet is scrolled as far as it goes,
  // and the first LYRICS of a page renders nothing for a frame (TranscriptPanel
  // is a `dynamic()` chunk). The 320px list left, the sheet got shorter than its
  // scroll offset, the browser clamped it to 0, and the tap on LYRICS showed
  // the cover with the lyrics under the fold — measured at 390x844. A short
  // ABOUT did the same. So the panel's floor is the list's own height, read off
  // the list while it shows: a three-track album keeps a three-row floor.
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [listPx, setListPx] = useState(0);
  const listShown = active === 'tracks' && !!trackList;
  const listKey = trackList?.label;
  useLayoutEffect(() => {
    if (!listShown) return;
    const ul = panelRef.current?.querySelector<HTMLElement>(':scope > ul');
    if (!ul) return;
    const read = () => setListPx(ul.offsetHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(ul);
    return () => ro.disconnect();
  }, [listShown, listKey]);

  if (
    !trackList && !hasDescription && !hasContents && !hasTranscript && !hasSongLyrics
    && !chaptersPending && !transcriptPending
  ) {
    return null;
  }

  const label = (t: InfoTab) =>
    t === 'tracks' ? trackList?.label ?? 'Tracks'
    : t === 'contents' ? contentsLabel
    : t === 'transcript' ? transcriptLabel
    : t === 'clips' ? 'Clips'
    : t === 'lyrics' ? 'Lyrics'
    : 'About this episode';

  return (
    <div className="border-t border-bone/10 pt-5" {...trackList?.attrs}>
      {showTabs ? (
        // One strip shared with the episode page — see <UnderlineTabs>. The
        // tab says "About" where the lone-section label below says "About this
        // episode": a tab is one word among peers, a label stands alone.
        <UnderlineTabs
          className="mb-4"
          tabs={tabs.map((t) => ({ id: t, label: t === 'about' ? 'About' : label(t) }))}
          active={active}
          idBase={tabsId}
          onChange={setTab}
        />
      ) : (
        <p className="text-[11px] uppercase tracking-widest text-muted mb-2">{label(active)}</p>
      )}

      {/* THE PANEL the strip above points at. One element for all of it: only
          one pane renders at a time, so this is one logical tabpanel whose
          contents swap, and `tabPanelProps`' `aria-labelledby` names which tab is
          showing. Without this the `role="tablist"` was a promise the markup
          broke — see `tabPanelProps`. */}
      <div
        {...tabPanelProps(tabsId, active)}
        ref={panelRef}
        style={trackList && listPx ? { minHeight: listPx } : undefined}
      >
      {/* The list mounts with its tab — see <FollowList>. */}
      {active === 'tracks' && trackList && trackList.body}

      {active === 'about' && hasDescription && (
        <div className="text-sm text-bone/80 leading-relaxed whitespace-pre-wrap break-words">
          {/* Bare URLs a feed wrote as plain text become real links — this pane
              renders the stripHtml'd description, so without it a "Links:"
              block is text you can only select and paste. */}
          <LinkedText text={description} />
        </div>
      )}

      {/* The episode's own timeline — the tracks it played and its chapters, in
          ONE list, each row seekable and each TRACK row favoritable. The heart
          rides on the valueTimeSplit window; no chapter is ever mapped to one.
          See <EpisodeContents>. */}
      {active === 'contents' &&
        (hasContents ? (
          <Pane label="EpisodeContents">
            {/* `pr-2`: each row bleeds its highlight 8px past BOTH sides of
                its list (`-mx-2`). On the episode page that falls into the
                page's own padding; here the list fills a scrolling pane, so
                the right bleed was 8px of sideways scroll, a scroll bar under
                CHAPTERS and + PLAYLIST / FAVORITE cut at the edge (Chad,
                2026-12-11, desktop: 880px of content in 872px). Narrowing the
                list by the bleed ends each row on the pane's edge. Not
                `-ml-2` on the row: that cost the page list 8px too, and a
                pinned title there wrapped. `npm run e2e:chapterlink` pins
                both. */}
            <div className="pr-2">
              <EpisodeContents
                splits={splits}
                chapters={chapters}
                currentSec={currentSec}
                onSeek={onSeek}
                shareUrlFor={shareUrlFor}
                fallbackImg={chapterFallbackImg}
              />
            </div>
          </Pane>
        ) : (
          <p className="text-xs text-muted">Loading chapters…</p>
        ))}

      {active === 'transcript' && (
        <Pane label="TranscriptPanel">
          <TranscriptPanel
            cues={transcriptCues}
            activeIdx={transcriptActiveIdx}
            onSeek={onSeek}
            loading={transcriptLoading}
            noun={transcriptLabel === 'Lyrics' ? 'lyrics' : 'transcript'}
          />
        </Pane>
      )}

      {active === 'clips' && clipsPanel ? <Pane label="EpisodeClips">{clipsPanel}</Pane> : null}

      {active === 'lyrics' && songLyrics && (
        <Pane label="TranscriptPanel">
          {songLyrics.title ? (
            <p className="text-xs text-muted mb-2 truncate">{songLyrics.title}</p>
          ) : null}
          <TranscriptPanel
            cues={songLyrics.cues}
            activeIdx={songLyrics.activeIdx}
            onSeek={onSeek}
            loading={songLyrics.loading}
            noun="lyrics"
          />
        </Pane>
      )}
      </div>
    </div>
  );
}

// SHARE for a Nostr live stream. It hands out the PERMANENT per-host link
// `/live/<npub>` — not the per-broadcast `/stream/<naddr>` — so a show can
// share one URL that stays valid across broadcasts (each gets a fresh dTag).
// The npub is the HOST's (episode.liveHostPubkey), NOT the stream id's author
// half: platform-published streams (Shosho, zap.stream) are authored by the
// PLATFORM's key, and `/live/<platform npub>` resolves to whatever that
// platform streams next — a different show entirely.
//
// Separate from <ShareTargets> below, and not a branch inside it: this renders
// only in the live-chat pane, where `liveStreamId` is the condition of the
// branch, so the podcast case was unreachable code that read as a fallback.
function LiveShareButton({
  liveStreamId,
  liveHostPubkey,
}: {
  liveStreamId: string;
  liveHostPubkey?: string;
}) {
  const parsed = parseStreamId(liveStreamId);
  const url = parsed ? liveHostShareUrl(liveHostPubkey ?? parsed.pubkey) : null;
  return <CopyLinkButton url={url} title="Copy link to this stream" />;
}

/**
 * The player's two SHARE buttons: one for the show, one for the episode on
 * screen, each naming its target the way the two hearts beside them do.
 *
 * They are two controls rather than one because this surface presents two
 * things and the links are not interchangeable: a show link opens the show, an
 * episode link opens that episode. A single button has to pick, and whichever
 * it picks is wrong for someone — sharing the show loses the episode you were
 * listening to, sharing the episode loses the way to hand somebody the show.
 * Neither failure is visible from here: the copy succeeds, the URL reads
 * plausibly, and the person who finds out is the one who opens it.
 *
 * `targetWord` supplies the noun, so a music feed reads `[↗ ALBUM] [↗ TRACK]`
 * and the hearts above never disagree with the shares below about what an item
 * is called.
 */
function ShareTargets({ podcast, episode }: { podcast: Podcast; episode: Episode }) {
  const showWord = targetWord('feed', podcast);
  const itemWord = targetWord('item', podcast);
  // Never `showShareUrl(guid, undefined)` for the episode button: that returns
  // the SHOW link, so a guid-less episode would render two identical links
  // under two different words.
  const episodeUrl = episode.guid ? showShareUrl(podcast, episode.guid) : null;
  return (
    <>
      <CopyLinkButton
        url={showShareUrl(podcast)}
        title={`Copy link to this ${showWord.toLowerCase()}`}
        word={showWord}
        className="tile"
      />
      <CopyLinkButton
        url={episodeUrl}
        title={`Copy link to this ${itemWord.toLowerCase()}`}
        word={itemWord}
        className="tile"
      />
      {/* The same link, starting at the second the player is at: `[↗ AT 30:00]`
          (Chad, 2026-12-12). Absent at 0:00, on a live item, with no guid. */}
      <ShareAtTimeButton podcast={podcast} episode={episode} />
    </>
  );
}

export function FullscreenPlayer({
  open,
  duration,
  fileSec,
  onSeek,
  onSkip,
  videoNode,
  videoRef,
  isVideo,
  coverOverVideo,
  pictureLoads,
  audioErr,
  soundNote,
  waiting,
  loading,
  playSource,
  liveBehindSec,
  onGoLive,
  artOk,
  splitArt,
  chapterImage,
  splits,
  splitsRead,
  pipAvailable,
  onPip,
  chapters,
  chaptersLoading,
  transcriptCues,
  transcriptLoading,
  transcriptActiveIdx,
  hasTranscriptUrl,
  songLyrics,
  onClose,
  onBoost,
  returnFocusRef,
}: {
  open: boolean;
  duration: number;
  /** The length of the file that plays now, 0 until that one said it (`duration` can be the last one's). */
  fileSec: number;
  /** Seek the active media element (audio or video) — owned by <Player>, which
      knows which element is live. Also updates the store position. */
  onSeek: (s: number) => void;
  /** Jump by a signed number of seconds from wherever playback actually is.
   *  Separate from `onSeek` because it is RELATIVE — see `skipBy` in
   *  <Player> for why that can't be built out of `onSeek` + `positionSec`. */
  onSkip: (deltaSec: number) => void;
  videoNode: HtmlPortalNode | null;
  /** The single <video> element, owned by <Player>. Needed only for the iPhone
   *  fullscreen fallback (`webkitEnterFullscreen`), which takes the element
   *  itself — everything else fullscreens the stage div around it. */
  videoRef: RefObject<HTMLVideoElement | null>;
  /** The stage shows the <video>. False for a file with no picture, which plays on the
      <video> under the ordinary cover. */
  isVideo: boolean;
  /** No frame of this file yet: the cover stands over the stage, never a black box. */
  coverOverVideo: boolean;
  /** The picture loads, muted, behind the sound: not to be put in a window of its own yet. */
  pictureLoads: boolean;
  /** Playback error from <Player> — the fullscreen surface must show it too,
      or a failing live stream reads as a silent black box (the mini-bar's tiny
      error line is hidden behind this overlay). */
  audioErr: string | null;
  /** Why the sound plays and not the picture, when the listener did not choose that; or that
   *  the picture has no sound in this browser. */
  soundNote?: string;
  /** The player waits for a lost signal. Said IN PLACE of the show's title, as the
   *  mini-bar says it: a line of its own would come out of the cover's height. */
  waiting: boolean;
  /** It plays, but is not at its place yet: nothing is heard. Said in the same place. */
  loading: boolean;
  /** Where the playing bytes come from (#669), as <Player> attached them;
   *  `null` while a download's local read is in flight. A live item has no
   *  seek row, and so no mark. */
  playSource: PlaySourceKind | null;
  /** Whole seconds a playing live item is behind a fresh connect, 0 when on
   *  time or paused — <Player>'s measure, so both rows show one number. */
  liveBehindSec: number;
  /** ⏭ GO LIVE: <Player>'s reconnect at the live edge. */
  onGoLive: () => void;
  /** False when audio is playing and the buffer can't afford heavy artwork —
   *  <Player>'s `artUsable`, which is the gate AND the "is anything actually
   *  playing" test, since a paused element has no enclosure to starve. Passed
   *  down rather than recomputed so both art surfaces share one verdict; a gate
   *  applied to only one of them doesn't help at all. */
  artOk: boolean;
  /** Cover of the track a <podcast:valueTimeSplit> is redirecting to right now,
   *  resolved once per episode by <Player> (`useResolvedSplits` + `splitArtAt`,
   *  `lib/track-art.ts`) — this component is
   *  always mounted, so its own hook would double every episode's request. */
  splitArt?: string;
  /** The chapter picture for this second (`chapterPictureAt`), a picture-only
   *  chapter's included. Not `activeChapter.img`: `chapters` holds the listed
   *  ones only. */
  chapterImage?: string;
  /** The same windows `splitArt` was picked out of, in full — the episode's
   *  tracks, for the Tracks tab. One fetch, two readers, for the reason above. */
  splits: ValueTimeSplit[] | null;
  /** The same read with its state kept (`useResolvedSplitsRead`): undefined
   *  while it is out, null when it failed. The splits row needs the difference
   *  (`splitsShownAt`); the third reader of the one fetch. */
  splitsRead: ValueTimeSplit[] | null | undefined;
  pipAvailable: boolean;
  onPip: () => void;
  // Fetched once by <Player> and passed down (so it isn't fetched twice).
  chapters: ChapterEntry[] | null;
  chaptersLoading: boolean;
  transcriptCues: TranscriptCue[] | null;
  transcriptLoading: boolean;
  transcriptActiveIdx: number;
  hasTranscriptUrl: boolean;
  /** The lyrics of the song a `<podcast:valueTimeSplit>` window is playing,
   *  already on the show's clock, or null outside a window whose track names a
   *  transcript. Fetched once by <Player>, like the rest. */
  songLyrics: SongLyrics | null;
  onClose: () => void;
  onBoost: () => void;
  /** Where focus goes when the player closes: the mini-bar title that opens it. See `usePlayerDialog`. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  // Per-field selectors (see the note in player.tsx) — a bare useApp() here
  // re-renders the whole fullscreen surface on every unrelated store write.
  const current = useApp((s) => s.current);
  // Read from the store rather than threaded as a prop: <Player> is the only
  // writer and owns revoking it, and a prop is what a future surface forgets
  // to pass — the fault this whole change exists to fix.
  const nowPlayingCover = useApp((s) => s.nowPlayingCover);
  const isPlaying = useApp((s) => s.isPlaying);
  const positionSec = useApp((s) => s.positionSec);
  const episodeQueue = useApp((s) => s.episodeQueue);
  const episodeQueueOwner = useApp((s) => s.episodeQueueOwner);
  const shuffle = useApp((s) => s.shuffle);
  const play = useApp((s) => s.play);
  const playFromShuffle = useApp((s) => s.playFromShuffle);
  const togglePlay = useApp((s) => s.togglePlay);
  const setPlaying = useApp((s) => s.setPlaying);
  const isPlayingNow = useApp((s) => s.isPlaying);
  const liveResumeBlocked = useApp((s) => s.liveResumeBlocked);
  // The browser refused the start a refresh made by itself (docs/ui.md, "A
  // refresh picks a live stream back up"): <LiveEdge> says TAP TO RESUME.
  const onResume = current && !isPlayingNow && liveResumeBlocked === epKey(current.episode)
    ? () => setPlaying(true) : undefined;
  const [valueOpen, setValueOpen] = useState(false);
  // THE IRC CHAT (docs/irc.md). `ircJoinedKey` is the episode the listener
  // joined the chat on: the panel stays for it after the show stops being
  // live, so a chat that is going on is not cut off by a status flag.
  // `liveTab` is the strip that replaces the scroll body while the chat shows.
  const [ircJoinedKey, setIrcJoinedKey] = useState<string | null>(null);
  // The phone pager's page for this channel; see `pagerStart`.
  const pagerPageRef = useRef<{ channel: string; page: string } | null>(null);
  const [liveTab, setLiveTab] = useState<LiveTab>('chat');
  const [liveTabChannel, setLiveTabChannel] = useState<string | null>(null);
  const liveTabsId = useId();
  // The closed BOOST's reason line (`boostClosedLine`), named by the button it
  // explains.
  const boostReasonId = useId();
  // How many songs this broadcast has played, so PLAYED is a tab only when it
  // has rows. The same log <LivePlayedTracks> reads.
  const livePlayedCount = useSyncExternalStore(
    subscribeLivePlayed,
    () => livePlayedSnapshot(current?.episode.guid).length,
    () => 0,
  );
  // Up here, not beside `liveStreamId`, because the cover-fit effect below
  // must know it: with the chat, the cover keeps its CSS cap.
  const ircChannel = current ? ircChannelOf(current.episode, current.podcast) : null;
  const showIrc = !!ircChannel && !!current
    && (current.episode.liveStatus === 'live' || ircJoinedKey === epKey(current.episode));
  // THE PHONE PAGER (docs/ui.md, "With the IRC chat on a phone: a pager"). A
  // media query, not a class: the two layouts are two trees. `<IrcChat>` is
  // rendered once into `ircNode` and shown through an <OutPortal> in whichever
  // tree is up, because an unmount sends QUIT — a turn of the phone across
  // 640px must move the chat, never end it.
  const wide = useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches, () => true);
  const [ircNode] = useState(() => (typeof window === 'undefined'
    ? null
    : createHtmlPortalNode({ attributes: { class: 'h-full min-h-0 flex flex-col' } })));
  // Another show opens on CHAT (Chad: CHAT first), whatever tab was left open
  // on the last one. Set during render, React's pattern for state that follows
  // a value, so no frame paints the old tab.
  if (liveTabChannel !== ircChannel) {
    setLiveTabChannel(ircChannel);
    setLiveTab('chat');
  }

  // Lock the page behind the overlay. This used to be a local `overflow:
  // hidden` on <html> and <body>, which is not a scroll lock on iOS: in the
  // installed home-screen app WebKit scrolled the web view anyway, and
  // `position: fixed` elements travel with the document when it does — so this
  // overlay slid off the top of the screen and the browse page showed in the
  // strip below it. The shared module is the fix AND the refcount: a BOOST
  // modal opens from in here, and two independent locks over one <body> mean
  // whichever releases first unlocks the page under the other one.
  useEffect(() => {
    if (!open) return;
    return lockScroll();
  }, [open]);

  // Above the `!current` return — hook order has to stay stable, and the hook
  // no-ops while there's nothing playing.
  const { button: streamButton, dialog: streamDialog } = useStreamPanel(
    current?.podcast,
    hasValueRecipients(payableValue(current?.episode, current?.podcast)),
    noMusicIn(current?.podcast, current ? [current.episode] : [], splits),
  );

  // Above the early return, like useStreamPanel — it takes an optional guid and
  // returns null for anything that isn't a live block, so hoisting costs nothing.
  const liveBlockImage = useLiveBlockImage(current?.episode.guid);

  // Native fullscreen for the video stage. `fsOk` is feature detection (recomputed
  // per item and per audio/video switch, mirroring <Player>'s pipOk effect — the
  // stage div only exists while isVideo, so it has to run after that render).
  const stageRef = useRef<HTMLDivElement>(null);
  const [fsOk, setFsOk] = useState(false);
  const [fsOn, setFsOn] = useState(false);

  // Keep the button's label honest. The iPhone path (webkitEnterFullscreen) fires
  // neither event and never sets document.fullscreenElement, so there the label
  // stays "Full screen" — iOS draws its own player chrome and owns the exit.
  useEffect(() => {
    const sync = () => setFsOn(!!fullscreenElement());
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  // The ⋯ in the top bar: the five secondary tiles — both hearts, both SHAREs
  // and STREAM — in a menu, so the screen keeps what the listener came for.
  // See the block that renders it for why they left the screen.
  const tiles = useAnchoredMenu({ roomBelow: 200, menuWidth: 224 });
  // The song "+ PLAYLIST" was pressed for; its sheet renders outside the ⋯ menu.
  const [saveTarget, setSaveTarget] = useState<SaveTarget | null>(null);
  const [clipOpen, setClipOpen] = useState(false);
  // Public clips of what is playing (alpha only; nothing is asked while the switch is off).
  const clips = useEpisodeClips(current?.episode, current?.podcast);
  const bookmark = useBookmarkTap(current?.episode, current?.podcast, fileSec, isVideo);

  // The boxes the cover's size is measured against, plus the cover itself.
  // See the effect below the `everOpened` latch.
  const coverBoxRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const scrollRowRef = useRef<HTMLDivElement | null>(null);

  // Latches on first open and never resets — see the mount gate in the render
  // below for why the subtree is gated on this rather than on `open`.
  const [everOpened, setEverOpened] = useState(false);
  useEffect(() => { if (open) setEverOpened(true); }, [open]);

  useEffect(() => {
    setFsOk(isVideo && fullscreenSupported(stageRef.current, videoRef.current));
    // `everOpened`: an item that starts with its picture is a video before the first open
    // mounts the stage, and nothing else here changes at that open.
  }, [isVideo, everOpened, current?.episode.id, videoRef]);

  // A modal dialog while open: role, name, the page behind it inert, focus in
  // and back out, Escape. See the hook.
  const dialogRef = useRef<HTMLDivElement | null>(null);
  usePlayerDialog({ open, ready: everOpened, rootRef: dialogRef, returnRef: returnFocusRef, onClose });

  // Collapsing the player while the stage is fullscreen would leave a top-layer
  // video covering the whole app with no way back — the overlay it belongs to is
  // gone. Exit with it.
  useEffect(() => {
    if (!open) void exitFullscreen();
  }, [open]);

  // SHOW NOTES FOR AN EPISODE PLAYED FROM THE QUEUE. `trimForQueue` deletes
  // `description` and `contentEncoded` before the queue reaches localStorage —
  // they are the two large fields and the queue list renders neither — so an
  // episode reached through `playFromQueue`, `queueStepTo`, `revealQueue` or
  // `handlePlaybackEnded` arrives here with no notes at all, and the About tab
  // had nothing to show. Reported from the phone, on an episode whose sibling
  // opened from a feed row showed its notes in the same build.
  //
  // THE FETCH IS HERE rather than in the four store paths: this is the one
  // surface that renders notes for whatever is playing. `loadFeed`
  // (`lib/podcast-meta.ts`) coalesces a request already in flight and keeps
  // nothing once it settles. It runs ONLY when the episode carries neither
  // field — an episode opened from a list already has them — and the result is
  // keyed by episode id, so a step to the next item cannot paint the previous
  // one's notes.
  //
  // KEYED ON PRIMITIVES, NEVER ON THE EPISODE OBJECT. `refreshCurrentValue`
  // below replaces `current.episode` whenever the value block differs by
  // reference, and a fresh parse of the feed never equals the last one — so
  // with the object as a dep, the refresh re-ran this effect, which fetched and
  // refreshed again, for as long as the episode sat in the player: 984 feed
  // reads in 15 s on a PAUSED queue head, each a full JSON parse the 60 s
  // browser cache answered. The live watcher's `syncCurrentValue` replaces the
  // same object on every poll. Nothing here needs to re-run for either.
  const [queuedNotes, setQueuedNotes] = useState<{ id: number; description: string } | null>(null);
  const notesEpisode = current?.episode;
  const notesId = notesEpisode?.id;
  const notesGuid = notesEpisode?.guid;
  const notesMissing = !!notesEpisode && !notesEpisode.description && !notesEpisode.contentEncoded;
  const notesLive = !!notesEpisode?.liveStatus;
  const notesFeedId = current?.podcast?.id ?? current?.episode?.feedId;
  useEffect(() => {
    if (!notesMissing || notesId === undefined || !notesGuid || !notesFeedId) return;
    const guid = notesGuid;
    const id = notesId;
    let cancelled = false;
    void loadEpisodeFromFeed(notesFeedId, guid).then((r) => {
      if (cancelled || !r?.episode) return;
      const text = r.episode.description;
      if (text) setQueuedNotes({ id, description: text });
      // The queued copy's value block may be stale (same fix as the download
      // path in <Player>). `loadFeed` coalesces, so this read is free when
      // <Player> fires the same one.
      //
      // NOT FOR A LIVE ITEM. There `episode.value` belongs to the live-value
      // watcher, which swaps the on-air track's block in (`syncCurrentValue`,
      // docs/streaming.md); the feed's copy is the SHOW's block, so writing it
      // here repaints the track's share as the show's until the next poll. A
      // live item is never queued — `enqueueEpisode` refuses one — but it
      // reaches this effect from `/live` when its roster entry has no notes.
      if (notesLive) return;
      useApp.getState().refreshCurrentValue(
        guid,
        // Undefined when the feed did not answer, and that leaves `value` alone.
        r.episode.value,
        r.episode.valueTimeSplits,
      );
      // `<Player>`'s own read of the item gives up once the value is here, and that read brings
      // a video clip (or a bookmark of a video) the feed's list of files. This one has the same list.
      if (broughtVideo(useApp.getState())) useApp.getState().refreshCurrentAlternates(guid, r.episode.alternateEnclosures);
    }).catch(() => {
      // OFFLINE IS THE ORDINARY CASE HERE, not an exception: this is the surface
      // a listener opens to play a DOWNLOADED episode with no connection.
      // Without this the rejection was unhandled. The About tab simply stays as
      // it was, which is the honest result — the notes live on a server we
      // cannot reach.
    });
    return () => { cancelled = true; };
  }, [notesMissing, notesId, notesGuid, notesLive, notesFeedId]);

  // THE COVER TAKES THE ROOM THAT IS LEFT, and below sm: only JS can know how
  // much that is. The `max-w` on the box carries a measured CONSTANT (30rem) for
  // the first paint, and a constant is wrong for a title the reserve never saw:
  // "OBDM1424 - Recycled UFO Disclosure | China Nuclear War Scare | Greenland
  // Deal | Missing 411 Cruise" is FOUR lines at 390px, 120px where the reserve
  // budgeted two, and it put the tile row on the edge of the screen. CSS cannot
  // measure a sibling, so this measures the slack and hands it to the cover.
  //
  // THE SLACK, NOT A RESERVE. `controlsRef` is the BOOST line, the last thing
  // that must stay on the screen: the title, the seek bar and the transport are
  // above it, and everything under it — the value split, Up Next, the album
  // list, the notes — is allowed to be scrolled to. It was the tile row until
  // those five moved into the ⋯ menu. `slack = row.clientHeight - where BOOST ends`, measured
  // in the row's own content coordinates so a scrolled row reads the same, and
  // the cover's cap moves by exactly that. One pass settles it: the cover gives
  // up or takes the slack and the slack becomes ~0.
  //
  // IT CANNOT LOOP. The observer watches the row and the controls block; the
  // cover is neither, and shrinking it changes neither's height (the block's
  // width does not move). The floor and ceiling are the CSS cap's own: 11rem
  // and 28rem.
  //
  // From sm: up it clears the inline value and the class takes over, because
  // there the panes sit side by side and the cover competes with nothing.
  const switchShown = videoToggleShows(current?.episode, useApp((s) => s.soundOnlyFiles));
  useLayoutEffect(() => {
    const box = coverBoxRef.current;
    const controls = controlsRef.current;
    const row = scrollRowRef.current;
    if (!box || !controls || !row) return;
    const apply = () => {
      // With the IRC chat the cover keeps its class cap: in the phone
      // pager it has a page of its own (`pagerLayout`).
      if (window.matchMedia('(min-width: 640px)').matches || showIrc) {
        box.style.maxWidth = '';
        return;
      }
      const rowTop = row.getBoundingClientRect().top;
      const endsAt = controls.getBoundingClientRect().bottom - rowTop + row.scrollTop;
      // 12px of it stays unspent: at slack 0 the tiles sit ON the bottom edge,
      // which reads as a cut row rather than as the end of the page.
      const slack = row.clientHeight - endsAt - 12;
      // 144px, where the CSS cap's floor is 11rem: on a 375x667 phone a
      // four-line title left BOOST 11px under the edge at 176, and BOOST is
      // the one control on this screen that may not need a scroll. A 144px
      // cover is small; a boost button below the fold is worse.
      let next = Math.max(144, Math.min(448, box.offsetWidth + slack));
      // THE SWITCH TAKES ITS ROOM FROM THE COVER, never from what is below it.
      // An episode Podcast Index built gets its <VideoToggle> 1-2 s into
      // playback, when its feed is read (docs/ui.md), and the row it adds
      // under the art pushed play/pause 50px down at 390x844, measured. So
      // with the switch on screen the cover is the width it would be without
      // it, less the switch's slot (its height plus the pane's gap): the
      // controls end where they ended. Every video episode gets the same
      // smaller cover, so the two states are one layout. Chad, 2026-11-26:
      // "layout: b".
      const pane = box.parentElement;
      const toggle = pane?.querySelector<HTMLElement>(':scope > [data-video-toggle]');
      if (pane && toggle) {
        const cs = getComputedStyle(pane);
        const inner = pane.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const slot = toggle.offsetHeight + (parseFloat(cs.rowGap) || 0);
        next = Math.max(144, Math.min(next, inner - slot));
      }
      box.style.maxWidth = `${Math.round(next)}px`;
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(controls);
    ro.observe(row);
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', apply);
      window.removeEventListener('orientationchange', apply);
      box.style.maxWidth = '';
    };
    // `everOpened` and `open` mount the subtree these refs point at, and the
    // episode decides which branch renders (a Nostr live stream has no cover at
    // all). Everything else that moves — a longer title, a chapter label
    // appearing — is the ResizeObserver's job.
    //
    // `isVideo` too, because the cover box and the video stage are both a
    // <div> in the same slot: without their `key`s React kept ONE node, and
    // the cover's inline cap stayed on it as the video's width — reported
    // from an iPhone as a video at ~57% of the screen. The keys stop the
    // node being shared; this dep re-measures the cover on the way back.
    //
    // `switchShown` because the switch can ARRIVE with the episode already on
    // screen, and nothing the observer watches changes size when it does. A
    // LAYOUT effect, so the cover gives up the room in the same frame the
    // switch takes it: a passive effect let play/pause paint 50px low first.
    //
    // `showIrc` because the IRC chat swaps the tree these refs point at (the
    // phone pager below sm:) and, with it on, the cover keeps its class cap.
  }, [everOpened, open, current?.episode?.id, current?.episode?.guid, isVideo, switchShown, showIrc]);

  // ABOVE the early return: a hook may not be called conditionally, and
  // `useSavedPosition` takes null precisely so a surface can call it over its
  // own "nothing selected" guard. Reactive, so the control appears and clears
  // as the entry moves; null for anything that never resumes (a track, a live
  // item, an HLS URL), so the control is absent there by construction.
  const savedPos = useSavedPosition(current?.episode ?? null, current?.podcast ?? null);

  // THE TRACK LISTS FOLLOW THE PLAYING ROW. Each list below is a `max-h-80`
  // box of its own, and a 230-track shuffle opened at row 1 with the playing
  // row out of sight (Chad, 2026-11-14). The playing row's index in the list
  // the sheet shows, or -1 — the same tests the two lists render on. The hook
  // itself is in <FollowList>, which mounts with the TRACKS tab.
  //
  // `open && everOpened`, NOT `open`: on the FIRST open of a page the lists do
  // not exist yet — the subtree mounts a commit later, when the latch's effect
  // flips — so a hook keyed on `open` alone ran against no box, and the first
  // open, the one the screenshot shows, still opened at row 1. Measured by
  // `e2e:shuffle` section 10, which opens on a fresh page every time.
  const followShuffleIdx = current ? shuffleIndexOf(shuffle?.items ?? null, current.episode) : -1;
  // `playsAsTracks`, not `isMusicMedium`: a `musicL` playlist's rows are tracks
  // too, and the panel is how a listener sees what plays next (Chad, 2026-11-15,
  // on a community playlist: the now-playing screen listed nothing).
  // `sameList`: the queue is the list OPENED LAST, and the playing song is a row
  // of its album and of every playlist naming it, so a row match alone listed
  // the other one (full-code review 2026-11-19, `e2e:albumpanel`).
  const followAlbumIdx =
    current && followShuffleIdx < 0 && playsAsTracks(current.podcast) && episodeQueue.length > 1
      && sameList(episodeQueueOwner, current.podcast)
      ? playingRowIndex(episodeQueue, current)
      : -1;
  const listsMounted = open && everOpened;

  if (!current) return null;

  const { episode, podcast } = current;
  // A `musicL` playlist plays as tracks, so it gets the track panel too. Its row
  // number is the row's POSITION: a song's `episode` number is its track number
  // on its OWN album, so "12" would label the playlist's first row.
  const isPlaylist = podcast.medium?.toLowerCase() === 'musicl';
  // -1 with no shuffle, or when it does not hold this track.
  const shuffleIdx = shuffleIndexOf(shuffle?.items ?? null, episode);
  // Not `isMusic`: a playlist's tracks count too, and from /downloads the show has
  // no medium, so only the download record can say.
  const musicItem = isMusicItem(current);
  const isLive = episode.liveStatus === 'live';
  // Also after the show ends, for a listener who joined: the after-show chat
  // is the busy part, and a swap back to the tabs would hand the messages 74px
  // again. The PLAYER page then carries the seek bar (`seekBlock`).
  const pagerLayout = showIrc && !wide;
  const resumeTo =
    savedPos && !isLive && savedPos.t - positionSec > RESUME_GAP_SEC ? savedPos.t : null;
  // A Nostr live stream's NIP-33 id is `<64-hex pubkey>:<dTag>`, carried as the
  // episode guid. When present (and it's an HLS stream) the right pane becomes
  // the kind:1311 live chat instead of the usual episode info. The HLS test,
  // NOT `isVideo`: on Safari a stream plays on the <audio> until the listener
  // picks 📺 Video, and the chat belongs to the stream, not to its picture.
  const liveStreamId =
    isHlsUrl(episode.enclosureUrl) && isLiveStreamId(episode.guid) ? episode.guid! : null;
  // Video mode hands the left column more of the screen at lg+ (60/40); audio
  // mode keeps the square-artwork 50/50. Both panes carry EXPLICIT complementary
  // widths: the media column is flex-shrink-0, so leaving the info pane at
  // sm:w-1/2 would make the real split a side effect of flex shrinking. The
  // widening starts at lg, not sm — between 640 and 1023 a 40% info pane is
  // 256–410px, too tight for the title + seek + transport/BOOST row it pins.
  const mediaPane = isVideo ? 'sm:w-1/2 lg:w-3/5' : 'sm:w-1/2';
  const infoPane = isVideo ? 'sm:w-1/2 lg:w-2/5' : 'sm:w-1/2';
  // NOT `episode.value ?? podcast.value`. On a PLAYLIST the container's block
  // is the curator's, and this one expression decides both the BOOST button and
  // (through useStreamPanel above) the unattended streaming payer. `boostGate`
  // is the same question <Player> asks before it renders the modal, and it
  // keeps "no value block" for the one case where that is true — see its note.
  const boost = boostGate(episode, podcast);
  const value = boost.value;
  const hasValue = boost.hasValue;
  const notes = episode.description
    || (queuedNotes && queuedNotes.id === episode.id ? queuedNotes.description : '');
  const description = notes ? stripHtml(notes) : '';
  const { index: activeIdx, chapter: activeChapter, end: activeChapterEnd } = chapterState(
    chapters,
    positionSec,
    duration,
  );

  function seekTo(s: number) {
    onSeek(s);
  }

  // When the episode has chapters, the prev/next transport buttons step between
  // chapters instead of episodes (chapters are already gated off upstream in
  // <Player> for live items and for anything that plays as tracks, a playlist's
  // tracks included: `readsEpisodeDocs`, #647). Prev restarts the current chapter if >3s in, else
  // jumps to the previous one.
  const chapterNav = buildChapterNav(chapters, activeIdx, positionSec, seekTo);

  // The ⋯ menu's tiles (below lg:). From lg: the same actions are a shorter
  // row under BOOST — see the row itself for what it merges and why.
  const secondaryTiles = (
    <>
      <FavHeart podcast={podcast} size="tile" nameTarget />
      <FavEpisodeHeart episode={episode} podcast={podcast} size="tile" nameTarget />
      {/* 👍 completes the first row of three: the two hearts and the like are
          the three things said ABOUT this episode, so they read as one row. It
          shares one store with the episode page's tile, so a like pressed in
          either shows in both. */}
      <EpisodeLikeButton episode={episode} podcast={podcast} />
      {/* "+ PLAYLIST": save the song to a playlist instead of to favorites.
          Music only, and only while the playlist maker is on; it renders
          nothing otherwise, so a podcast's tiles are unchanged. */}
      <SaveToPlaylistButton target={targetFromEpisode(episode, podcast)} size="tile" onOpen={setSaveTarget} />
      {/* DOWNLOAD IS HERE TOO, and it is the one whose STATE the screen no
          longer shows: ↓, a progress fill, ✓ when the episode is on the
          device. It was a chip in the bar for one afternoon, and the bar
          keeps ⋯, the account control and ✕. It renders nothing for a live
          item or an HLS stream. */}
      <DownloadButton episode={episode} podcast={podcast} size="tile" />
      <ShareTargets podcast={podcast} episode={episode} />
      {/* ✂ CLIP (alpha only, NEXT_PUBLIC_CLIPS): a podcast episode with its own
          guids. Renders nothing otherwise (`clipTargetFor`). Its sheet is
          mounted below, outside this menu, as "+ PLAYLIST"'s is. */}
      <ClipTile episode={episode} podcast={podcast} onOpen={() => { tiles.setOpen(false); setClipOpen(true); }} />
      {streamButton && cloneElement(
        streamButton,
        { className: 'tile' },
        <span aria-hidden className="text-lg leading-none">≋</span>,
        'STREAM',
      )}
      {/* SPEED, then 3.5× and 5×, then the 1×–2× slider as a full-width row
          of its own. Without STREAM the tiles are a third row of three; with
          it, 5× sits alone in a fourth (docs/ui.md). Last because they are
          about playback, not about this show or episode. No speed on a live
          item: <Player> holds it at 1×, since there is nothing ahead of the
          live edge to play into. None on an album or playlist track either:
          music is hard-coded at 1×. */}
      {!isLive && !musicItem && <SpeedButton />}
      {!isLive && !musicItem && FAST_PLAYBACK_RATES.map((r) => <FastSpeedButton key={r} rate={r} />)}
      {!isLive && !musicItem && <SpeedSlider />}
    </>
  );

  // THE TRACKS TAB: the list of what plays before and after this track, the
  // first tab of <EpisodeInfoPanel> beside its ABOUT and LYRICS. It was a panel
  // of its own above that strip until 2026-11-26, which put a song's lyrics
  // under a 320px list, 1133px down the sheet on a phone (Chad, beta: "I think
  // about and lyrics need to be tabs in the tracks area"). Null when no list
  // belongs to this track, and the panel is then what it is for an episode.
  //
  // THE SHUFFLE replaces the album list while it owns the track.
  // `episodeQueue` is the list of whatever show was opened last, which during a
  // shuffle is an album the listener browsed past — and a tap there would
  // `play` it under THIS track's show. Each row here carries its own show, so a
  // tap is `playFromShuffle`.
  //
  // THE ALBUM LIST only while the playing track IS a row of `episodeQueue`.
  // `episodeQueue` is the show opened last, so after browsing to another album
  // it lists THAT album under this track, and a tap there played its song under
  // this track's show. Widening the panel to playlists widened that too, so the
  // panel now asks.
  const trackList: TrackListTab | null = shuffleIdx >= 0 && shuffle ? {
    label: `Shuffle ${shuffle.items.length}`,
    attrs: { 'data-shuffle-panel': '' },
    body: (
      <FollowList open={listsMounted} activeIndex={followShuffleIdx}>
        {shuffle.items.map((t, i) => {
          const active = i === shuffleIdx;
          const key = epKey(t.episode);
          return (
            <li key={key} data-key={key} aria-current={active ? 'true' : undefined}>
              {/* The active row draws ❚❚, so it pauses — the album
                  list's rule below. */}
              <button
                type="button"
                onClick={() => {
                  if (active) togglePlay();
                  else playFromShuffle(i);
                }}
                className={`w-full flex items-center gap-3 text-left transition py-1.5 px-2 -mx-2 ${
                  active ? 'bg-bolt/10 text-bolt' : 'text-bone/80 hover:bg-bone/5'
                }`}
              >
                <span className="text-muted tabular-nums w-5 flex-shrink-0 text-right">
                  {active && isPlaying ? '❚❚' : i + 1}
                </span>
                <span className="truncate flex-1 min-w-0">
                  {t.episode.title}
                  {t.podcast.title ? <span className="text-muted"> · {t.podcast.title}</span> : null}
                </span>
                {t.episode.duration ? (
                  <span className="text-muted tabular-nums text-xs flex-shrink-0">{fmt(t.episode.duration)}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </FollowList>
    ),
  } : followAlbumIdx >= 0 ? {
    // The count without brackets, as `episodeContentsLabel` writes it.
    label: `Tracks ${episodeQueue.length}`,
    attrs: { 'data-track-panel': isPlaylist ? 'playlist' : 'album' },
    body: (
      <FollowList open={listsMounted} activeIndex={followAlbumIdx}>
        {episodeQueue.map((t, i) => {
          const active = isPlayingRow(t, current);
          return (
            <li key={t.id} aria-current={active ? 'true' : undefined}>
              {/* The active row draws ❚❚, so it has to pause.
                  `play()` on the current track writes
                  `isPlaying: true` over `true` and re-runs neither of
                  the player's two effects, so the press was a silent
                  no-op. */}
              <button
                type="button"
                onClick={() => {
                  if (active) togglePlay();
                  else play(t, podcast);
                }}
                className={`w-full flex items-center gap-3 text-left transition py-1.5 px-2 -mx-2 ${
                  active ? 'bg-bolt/10 text-bolt' : 'text-bone/80 hover:bg-bone/5'
                }`}
              >
                {/* THE FEED'S TRACK NUMBER, not the row's position.
                    `i + 1` only ever agreed with the track number by
                    coincidence — the server sorts an album by
                    `<podcast:episode>` ascending, so position matched
                    until a track was missing from the feed or the
                    list was reversed, at which point this panel
                    confidently labelled track 1 as "12". Position is
                    the fallback because a feed that numbers nothing
                    leaves nothing truer to show, and "which row am I
                    on" is the honest floor. */}
                <span className="text-muted tabular-nums w-5 flex-shrink-0 text-right">
                  {active && isPlaying ? '❚❚' : isPlaylist ? i + 1 : t.episode ?? i + 1}
                </span>
                <span className="truncate flex-1">
                  {t.title}
                  {/* A playlist mixes artists: name the song's own album, as the shuffle list does. */}
                  {isPlaylist && t.feedTitle ? <span className="text-muted"> · {t.feedTitle}</span> : null}
                </span>
                {t.duration ? (
                  <span className="text-muted tabular-nums text-xs flex-shrink-0">{fmt(t.duration)}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </FollowList>
    ),
  } : null;

  // THE PLAYED AND ABOUT BODIES, built once: the ordinary scroll body stacks
  // them, and with the IRC chat they are two of its tabs (docs/irc.md). One
  // copy, so the two layouts cannot drift apart.
  //
  // PLAYED: what this broadcast has played, with a heart on each song.
  // <EpisodeContents> has nothing to list on a live item — there are no
  // valueTimeSplit windows to enumerate, only the blocks that have already gone
  // by — so this is its live twin and sits above it. Renders nothing on an
  // ordinary episode.
  const playedBody = (
    <Pane id={episode.id} label="LivePlayedTracks">
      <LivePlayedTracks
        episode={episode}
        fallbackImg={episode.image || podcast.image || podcast.artwork}
        className="border-t border-bone/10 pt-5"
      />
    </Pane>
  );
  const aboutBody = (
    <>
      <EpisodeInfoPanel
        description={description}
        splits={splits}
        chapters={chapters}
        chaptersLoading={chaptersLoading}
        hasChaptersUrl={!isLive && !!episode.chaptersUrl}
        transcriptCues={transcriptCues}
        transcriptLoading={transcriptLoading}
        transcriptActiveIdx={transcriptActiveIdx}
        hasTranscriptUrl={hasTranscriptUrl}
        transcriptLabel={transcriptWord(podcast)}
        songLyrics={songLyrics}
        trackList={trackList}
        onSeek={seekTo}
        currentSec={positionSec}
        // `undefined`, not a builder returning null, when the episode has
        // no guid: `showShareUrl(guid, undefined, t)` returns a SHOW link,
        // so a builder that fell through would give every row a button
        // copying the same whole-show link. Same guard <ShareTargets>
        // makes a few hundred lines up, for the same reason.
        shareUrlFor={
          episode.guid
            ? (t: number) => showShareUrl(podcast, episode.guid, t)
            : undefined
        }
        // `||` not `??`, plus artwork — see the same prop in
        // <ChaptersList> (episode-detail-view.tsx) for why.
        chapterFallbackImg={episode.image || podcast.image || podcast.artwork}
        clipsPanel={clips?.length ? <EpisodeClips clips={clips} episode={episode} podcast={podcast} /> : null}
      />

      {episode.socialInteract?.length ? (
        <div className="border-t border-bone/10 pt-5">
          <Pane id={episode.id} label="EpisodeSocialThread"><EpisodeSocialThread entries={episode.socialInteract} feedGuid={clipTargetFor(episode, podcast)?.feedGuid ?? null} /></Pane>
        </div>
      ) : null}
    </>
  );
  // `trackList` too: the TRACKS tab lives inside <EpisodeInfoPanel> now, so a
  // track list with no notes is still something behind ABOUT.
  const aboutHasContent = !!description || !!splits?.length || !!transcriptCues?.length
    || !!trackList || !!clips?.length
    || !!episode.socialInteract?.length || (hasTranscriptUrl && transcriptLoading);
  const liveTabs: { id: LiveTab; label: string }[] = [
    { id: 'chat', label: 'Chat' },
    ...(livePlayedCount > 0 ? [{ id: 'played' as const, label: 'Played' }] : []),
    ...(aboutHasContent ? [{ id: 'about' as const, label: 'About' }] : []),
  ];
  const activeLiveTab: LiveTab = liveTabs.some((t) => t.id === liveTab) ? liveTab : 'chat';

  // THE PIECES THE TWO LAYOUTS SHARE, built once: the ordinary tree below and,
  // below sm: with the IRC chat, the phone pager (<LiveChatPager>). One copy of
  // each, so the two cannot drift apart.
  //
  // The big cover: on its own for an item that plays as sound, and over the video stage
  // until the file has a picture.
  //
  // Whatever is playing at this second, via `nowPlayingArt`: the
  // LIVE BLOCK's art first — on a Split Kit show that's the cover
  // of the record actually playing, and it's the one thing on
  // screen that makes a redirected payment self-evident — then the
  // track a <podcast:valueTimeSplit> redirects to (the same thing,
  // one episode later: BOOST pressed here pays that artist), then
  // the chapter picture (Podcasting 2.0 chapters `img`).
  // PodcastCover falls back image→artwork→initial-tile, so a
  // broken/missing image degrades to the episode/podcast art.
  // lowPriority is not cosmetic here. This pane is ALWAYS MOUNTED —
  // the fullscreen player is translated off-screen when collapsed,
  // not unmounted — so without lazy loading a collapsed player
  // downloads the art for every chapter the listener passes, at
  // 20–36 MB apiece on a real music feed, over the same connection
  // the audio is streaming on. See PodcastCover's own note.
  const bigCover = (className: string) => (
    <PodcastCover
      image={
        nowPlayingArt({
          liveBlockImage,
          splitImage: splitArt,
          chapterImage,
          artOk,
        }) || episode.image || podcast.image
      }
      // `|| podcast.image`: `buildPodcast` drops an `artwork` equal to
      // `image`, and without a second small copy `smallFirst` below has
      // nothing to fall to: a track's 10 MB original, with the gate shut.
      artwork={podcast.artwork || podcast.image}
      // The downloaded cover, and it is the LAST rung — see
      // <PodcastCover>'s `localSrc` and `nowPlayingCover` in the
      // store. Chapter and track art still win whenever the network
      // answers; this is what stops an offline launch painting a
      // coloured initial tile over an episode whose cover is sitting
      // on the device.
      localSrc={nowPlayingCover}
      title={podcast.title}
      seed={podcast.id?.toString()}
      lowPriority
      // While the art gate is shut (`preferOriginal` below is off): no
      // full-size original on a starved connection.
      smallFirst
      // The one surface that paints a cover large. Every other
      // caller takes the 320 default, which is a list tile at 2x.
      w={640}
      // ANIMATION, and the two conditions are both load-bearing.
      //
      // `/api/art` takes frame one — a chapter whose `img` is an
      // animated GIF is still under it — so the picture moved in the
      // 48px now-playing tile, which used to render the raw URL, and
      // stood still here where it is 400px across. Reported from an
      // iPhone: *"This is a GIF but it only plays in the now playing
      // bar at the bottom."*
      //
      // `open`: this pane is always mounted, merely translated
      // off-screen, so without it a collapsed player downloads the
      // original of every chapter it passes. Measured on Mutton, Mead
      // & Music: 4,472,805 bytes against 5,502 proxied at w=160, on
      // the connection the audio is streaming over, 9 chapters deep.
      //
      // `artOk`: the same verdict every other art decision here
      // takes. It is not belt-and-braces — `nowPlayingArt` only
      // suppresses CHAPTER and TRACK art when the gate shuts, so
      // without this an episode cover that is itself a huge GIF would
      // still be fetched whole while the buffer is in trouble.
      preferOriginal={open && artOk}
      // The cover changes IN PLACE — per track, per chapter, and twice
      // more per track as the art gate shuts and reopens — so it holds
      // the painted picture until the next one has loaded. Without it
      // every change is an empty box until the file arrives: the
      // "flashes just once" reported from beta (e2e:coverhold).
      hold
      // The whole picture, letterboxed — never a crop. Episode art
      // is not reliably square: a show that reuses its video
      // thumbnail publishes 16:9, and `object-cover` in a square box
      // took a 16:9 episode cover's title off both edges. Cropping
      // is right for a tile, where the row's geometry matters more
      // than the edges of the art; here the picture IS the content.
      // The box stays square so nothing below it moves when the art
      // changes shape mid-episode (chapter art, a live block's
      // cover, a valueTimeSplit's track), and `bg-bone/5` makes the
      // letterbox read as a canvas rather than a gap in the layout.
      fit="contain"
      className={className}
    />
  );

  // The cover or the video, and the video toggle under it.
  const mediaBody = (
    <>
      {isVideo ? (
        // The width cap is bounded by the AVAILABLE HEIGHT, not by a max-h:
        // the box is aspect-video, so height derives from width, and clamping
        // the height while w-full held the width would break the 16:9 frame.
        // 13rem is what the screen spends around it — the header (63px,
        // ~4rem, from lg: — BAR_CHIP_LG), lg:p-10 top+bottom, the gap-4, and the
        // AUDIO/VIDEO pill — rounded UP deliberately: this column has no
        // overflow of its own, so anything it can't fit becomes a scrollbar
        // on the row. `video-stage` sheds all of this in the browser's top
        // layer (see app/globals.css).
        <div
          key="video-stage"
          ref={stageRef}
          className={`video-stage relative w-full max-w-md sm:max-w-lg lg:max-w-[min(64rem,calc((100dvh-13rem)*16/9))] aspect-video rounded-xl border border-bone/10 shadow-2xl overflow-hidden ${isHlsUrl(episode.enclosureUrl) ? 'bg-black' : 'bg-bone/5'}`}
        >
          {/* A file's bars, beside a picture that is not 16:9, are the same canvas as the
              cover's (`bg-bone/5`). A stream keeps black, as does the browser's own full
              screen (`.video-stage:fullscreen`). */}
          {/* Out of sight under the cover, which is square: a frame would show at both its sides. */}
          {open && videoNode && <div className={`w-full h-full ${coverOverVideo ? 'opacity-0' : ''}`}><OutPortal node={videoNode} /></div>}
          {coverOverVideo && <div className="absolute inset-0">{bigCover('w-full h-full text-5xl')}</div>}
          {/* Play/pause lives on the video itself (tap anywhere to toggle).
              The glyph is prominent while paused and fades out while playing
              — reappearing on tap — so it doesn't cover the stream. */}
          <button
            type="button"
            onClick={() => togglePlay()}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="group absolute inset-0 flex items-center justify-center"
          >
            <span
              className={`flex items-center justify-center w-16 h-16 rounded-full bg-ink/55 text-bone text-2xl backdrop-blur-sm transition-opacity duration-200 ${
                isPlaying ? 'opacity-0 group-hover:opacity-100 group-active:opacity-100' : 'opacity-100'
              }`}
            >
              {isPlaying ? '❚❚' : '▶'}
            </span>
          </button>
          {/* Playback error banner — sits over the (black) video so the
              failure is readable right where the stream should be.
              pointer-events-none keeps the tap-to-play surface intact. */}
          {audioErr && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-ink/85 backdrop-blur-sm px-3 py-2 text-center text-xs text-nostr break-words">
              ⚠ {audioErr}
            </div>
          )}
          {/* Our own video controls. Desktop Chrome and Firefox paint their own
              PiP control on hover in this same corner, which is why `pipAvailable`
              is the stage-specific test (see pipNeedsOwnButton) rather than
              plain PiP support. */}
          <div className="absolute top-2 right-2 z-10 flex items-center gap-2">
            {pipAvailable && (
              <button
                type="button"
                onClick={onPip}
                aria-label="Picture-in-Picture"
                title="Picture-in-Picture"
                disabled={pictureLoads}
                className="flex items-center justify-center w-9 h-9 rounded-lg bg-ink/55 text-bone backdrop-blur-sm hover:bg-ink/75 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <PipIcon className="w-5 h-5" />
              </button>
            )}
            {fsOk && (
              <button
                type="button"
                onClick={() => void toggleFullscreen(stageRef.current, videoRef.current)}
                aria-label={fsOn ? 'Exit full screen' : 'Full screen'}
                title={fsOn ? 'Exit full screen' : 'Full screen'}
                disabled={pictureLoads && !fsOn}
                className="flex items-center justify-center w-9 h-9 rounded-lg bg-ink/55 text-bone backdrop-blur-sm hover:bg-ink/75 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {fsOn ? <ExitFullscreenIcon className="w-5 h-5" /> : <FullscreenIcon className="w-5 h-5" />}
              </button>
            )}
          </div>
        </div>
      ) : (
        // THE WIDTH CAP IS BOUNDED BY THE AVAILABLE HEIGHT below sm:,
        // exactly as the video stage above is and for the same reason: the
        // box is `aspect-square`, so its height derives from its width. A
        // `max-h` would leave `w-full` holding the width and break the
        // square, and the square is what keeps everything below from
        // moving when the art changes shape mid-episode.
        //
        // WHY IT NEEDS ONE AT ALL. This pane is `flex-shrink-0`, so a
        // full-width square has no relationship to the space left under
        // it, and the action tiles — ♡ SHOW / ♡ EPISODE / SHARE / SHARE /
        // ≋ STREAM — fell off the bottom of the screen. The installed app
        // is `viewport-fit: cover`, so `100dvh` spans the safe areas and
        // the overlay pads them back off; that is 93px on a notched
        // iPhone (59 top, 34 bottom) which a desktop browser never
        // spends, so this is invisible unless you emulate the insets.
        // Measured under CDP with them: at 390x844 the tile row's bottom
        // landed at 847 against a visible bottom of 810, and at 402x874 at
        // 859 against 840. Only the WORD line of each tile was cut, which
        // reads as a broken layout rather than as something to scroll to.
        //
        // 30rem is what the screen spends around the art below sm:: the
        // player's own header (59px), both panes' padding, and the title,
        // seek bar or ● LIVE stamp, transport, BOOST and the tile row
        // beneath it. Rounded UP, so the tiles clear the edge instead of
        // sitting on it.
        //
        // IT WAS 28rem, AND AN ORDINARY EPISODE STILL DID NOT FIT — 46px
        // of the tile row was under the fold at 393x852, while the live
        // item it was measured against cleared by 10px. The two are not
        // 4px apart: `isLive` replaces the seek bar, its times row AND the
        // active-chapter label with one stamp, which is 52px on a show
        // that publishes chapters. Measure the EPISODE, not the live item
        // — it is the taller of the two, and it is the one that was
        // reported.
        //
        // THE 42px THAT PAID FOR PART OF THIS CAME OFF THE PADDING AND THE
        // GAPS, not off the reserve: both panes' `p-4` and the cluster's
        // `gap-5` are phone-only now (see the note above that cluster), so
        // the same controls need 42px less room. Without them this would
        // be 32.5rem and the cover 42px smaller again. Re-measure the
        // number when you add a control under BOOST — CSS cannot measure a
        // sibling, so nothing will tell you the reserve went stale except
        // the tile row on a phone.
        //
        // Measured with the reserve at 30rem, ordinary episode / live item,
        // clearance under the tile row: 375x667 -60 / -4 (the floor below
        // wins there and nothing fits), 390x844 +22 / +78, 393x852 +22 /
        // +78, 402x874 +22 / +78, 430x932 +52 / +78.
        //
        // `min(28rem,…)` because 28rem is also the `max-w-md` this
        // replaces, and two `max-w-*` classes on one element resolve by
        // stylesheet order rather than by which is smaller. `max(11rem,…)`
        // is a floor for a short screen, where nothing makes everything
        // fit and a vanishing cover helps no one. From sm: up
        // `sm:max-w-lg` takes over — that pane is `sm:h-full` beside the
        // info column, so its height is not the constraint.
        // WITH THE IRC CHAT, below sm: (`pagerLayout`), the cover has the
        // phone pager's PLAYER page to itself, under the strip and over the
        // pinned bar: the reserve is 22rem (header 51px, strip 44, marks and
        // bar ~80, a two-line title, the splits row and the gaps), and the
        // page scrolls past that. From sm: up the chat is the right-hand
        // pane and the cover is unchanged (docs/irc.md).
        <div key="cover" ref={coverBoxRef} className={`w-full ${pagerLayout ? 'max-w-[min(28rem,max(11rem,calc(100dvh_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_22rem)))]' : 'max-w-[min(28rem,max(11rem,calc(100dvh_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_30rem)))]'} sm:max-w-lg lg:max-w-xl aspect-square`}>
          <CoverTap isPlaying={isPlaying} onToggle={togglePlay} sole={!!liveStreamId}>
            {bigCover('w-full h-full rounded-xl border border-bone/10 bg-bone/5 shadow-2xl text-5xl')}
          </CoverTap>
        </div>
      )}
      {/* Audio/Video picker sits directly UNDER the art/video (centered), so
          it never covers the media. Only present when there's a video
          rendition (the component returns null otherwise). */}
      <VideoToggle className="inline-flex" />
    </>
  );
  // The seek bar, its times and the chapter label: everything but a live item.
  const seekBlock = (
    <div className="flex flex-col gap-1.5">
      <div className="relative flex items-center">
        <ChapterTicks chapters={chapters} duration={duration} />
        <ChapterHoverTip chapters={chapters} duration={duration} />
        <input
          type="range"
          className="seek block w-full relative"
          min={0}
          max={duration || 0}
          value={positionSec}
          onChange={(e) => seekTo(Number(e.target.value))}
          aria-label="Seek"
          aria-valuetext={fmt(positionSec)}
        />
      </div>
      {/* `1fr auto 1fr`, not `justify-between`: the clocks stay on
          the row's edges and the source mark (#669) stays centred
          while either clock changes width. On this row, not a line
          of its own — every pixel below the cover is the cover's
          size on a phone (see "The cover is capped…" in docs/ui.md). */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[11px] text-muted tabular-nums">
        <span>{fmt(positionSec)}</span>
        <PlaySource kind={playSource} variant="full" />
        <span className="text-right">{fmt(duration)}</span>
      </div>
      <ChapterLabel chapter={activeChapter} end={activeChapterEnd} className="text-xs" />
    </div>
  );
  // The title, the show, the author line and, unless the caller shows them
  // elsewhere (the phone pager's bar), a playback error or the wait for the signal.
  const titleBlock = (withErr = true) => (
    <div className="min-w-0">
      <h1 className="font-display text-2xl lg:text-3xl leading-tight break-words">{episode.title}</h1>
      <p className="text-sm text-muted mt-1.5 break-words">{waiting && withErr ? '⋯ waiting for signal' : loading && withErr && !audioErr ? '⋯ buffering' : showLine(episode, podcast)}</p>
      {authorLine(podcast.title, podcast.author) && (
        <p className="text-xs text-muted mt-0.5 break-words">{authorLine(podcast.title, podcast.author)}</p>
      )}
      {soundNote && !audioErr && <p className="text-xs text-muted mt-2">{soundNote}</p>}
      {withErr && audioErr && (
        <p className="text-xs text-nostr mt-2 break-words">⚠ {audioErr}</p>
      )}
    </div>
  );
  // STREAM's dialog, the stream meter and the splits row (or its placeholder).
  const valueBlock = (
    <>
      {/* STREAM's dialog. Portalled by <ModalShell>, so this spot is not
          where it appears — and it is rendered BARE: the old inline panel
          sat here under BOOST, off the bottom of a phone, while its
          button was in the ⋯ menu at the top. */}
      {streamDialog}

      {/* Sits with the value split, which is what streaming pays into.
          Renders nothing unless streaming is actually running (or has
          failed), so it costs a signed-out / rate-off user no space. */}
      <StreamMeter className="-mt-1" />

      {/* Same hairline disclosure row as the episode page — one control
          for one question, drawn the same way wherever it is asked. It FOLLOWS
          PLAYBACK: inside a <podcast:valueTimeSplit> window it lists the song
          a boost pays and the show's share (`splitsShownAt`), and outside one
          the show's block, as before. Gated on the show's block, as BOOST is:
          with none, BOOST is closed and nothing streams. */}
      {hasValue && value && (
        <SplitsRow
          value={value}
          showTitle={podcast.title}
          shown={splitsShownAt({
            windows: episode.valueTimeSplits,
            resolved: splitsRead,
            hostHasRecipients: hasValue,
            positionSec,
            askable: !!episode.feedId && !!episode.id,
            live: episode.liveStatus === 'live',
          })}
          open={valueOpen}
          onToggle={() => setValueOpen((v) => !v)}
        />
      )}
      {/* WHILE THE BLOCK IS UNREAD THE ROW HOLDS ITS PLACE. A favorites
          shuffle track (and a playlist row) starts with no value block
          and asks `/api/item-value` as it plays, so on every ⏭ the row
          above unmounted and came back, and the list under it jumped
          61px up and down (Chad, beta, 2026-11-13). Same box, same
          height; no count, because the last track's would be wrong.
          Pinned by `e2e:shuffle` section 8. */}
      {!hasValue && boost.reason === 'pending' && (
        <div className="-mt-1 border-t border-bone/10" data-splits-pending>
          <p className="flex w-full items-center gap-2 h-11 text-xs text-muted" aria-busy="true">
            <BoltIcon className="w-3.5 h-3.5 text-bolt/40" />
            <span>Checking splits…</span>
          </p>
        </div>
      )}
    </>
  );
  // BOOST. `layout` is the flex sizing the row it sits in needs.
  const feedless = isFeedlessStation(episode);
  const boostButton = (layout: string) => feedless ? null : (
    <button
      onClick={onBoost}
      disabled={!hasValue}
      className={`btn-bolt ${layout} disabled:opacity-40 disabled:cursor-not-allowed`}
      title={boostButtonTitle(boost, 'Episode')}
      aria-describedby={boostClosedLine(boost, 'Episode') ? boostReasonId : undefined}
    >
      <BoltIcon /> BOOST
    </button>
  );
  // WHY BOOST IS CLOSED, IN WORDS ON THE SCREEN (`boostClosedLine`). The title
  // above is all there was, and a phone never shows a title: a dim BOOST read as
  // "the wallet is not connected" (Chad, 2026-12-07, iPhone, a feed with no
  // value block). Nothing for an open BOOST or a pending read, which keeps its
  // own "Checking splits…" row below.
  //
  // INSIDE THE BOOST LINE (`controlsRef`), never in `valueBlock` under it: the
  // cover takes the slack down to 12px under that line, so a row below it is
  // under the fold on a phone. Inside, the slack measure counts it and the
  // cover gives up its height, which is the trade docs/ui.md makes for BOOST.
  const boostReason = (noun: 'Episode' | 'Stream', layout: string) => {
    const line = boostClosedLine(boost, noun);
    if (!line || feedless) return null;
    return (
      <p id={boostReasonId} data-boost-closed={boost.reason} className={`text-xs text-muted leading-snug ${layout}`}>
        {line}
      </p>
    );
  };
  // THE PAGE THE PAGER OPENS ON: PLAYER, the art first (Chad, 2026-11-24: "I
  // want the [art] to be the first thing people see … then they can swipe over
  // to the chat"). The pager remounts on a turn of the phone across 640px, so
  // the page this show was left on is kept here, and a turn or a reopen lands
  // where the listener was. Another show starts on PLAYER again.
  const pagerStart = ircChannel && pagerPageRef.current?.channel === ircChannel ? pagerPageRef.current.page : 'player';
  // The phone pager's pages. The chat page is the portal's second home; a page
  // with nothing in it is left out, as the tabs leave theirs out.
  const pagerPages: LivePagerPage[] = pagerLayout && ircChannel ? [
    {
      id: 'player', label: 'Player', scroll: true,
      body: (
        <div className="my-auto flex flex-col gap-4 px-4 py-3">
          <div className="flex flex-col items-center gap-4">{mediaBody}</div>
          <div className="flex flex-col gap-3.5">
            {titleBlock(false)}
            {/* SHARE IN SIGHT ON A LIVE ITEM, as in the tree below (#681): the
                pinned bar has no room for it, so it sits under the title on
                PLAYER (code review, 2026-11-27: the pager had none). The SHOW
                link, never the live item's guid. */}
            {isLive && (
              <CopyLinkButton
                url={showShareUrl(podcast)}
                title={`Copy link to this ${targetWord('feed', podcast).toLowerCase()}`}
                className="btn-mini min-h-6 py-0 self-start"
              />
            )}
            {!isLive && seekBlock}
            {valueBlock}
          </div>
        </div>
      ),
    },
    {
      id: 'chat', label: 'Chat', scroll: false,
      body: <div className="flex-1 min-h-0 flex flex-col px-4 pt-3 pb-1">{ircNode && <OutPortal node={ircNode} />}</div>,
    },
    ...(livePlayedCount > 0 ? [{ id: 'played', label: 'Played', scroll: true, body: <div className="px-4 pb-4">{playedBody}</div> }] : []),
    ...(aboutHasContent ? [{ id: 'about', label: 'About', scroll: true, body: <div className="px-4 py-4">{aboutBody}</div> }] : []),
  ] : [];

  return (
    <div
      // Height is the *dynamic* viewport (100dvh), not inset-0 / 100vh: on iOS
      // Safari a fixed inset-0 element sizes to the large (toolbar-hidden)
      // viewport, so its bottom — the live-chat composer — hides behind Safari's
      // bottom address bar. 100dvh tracks the visible area as the bar shows/hides.
      //
      // CLOSED IS `invisible`, NOT `translate-y-full` ALONE. The transform moves
      // the element by 100% of ITS OWN height, which is 100dvh, while a `fixed`
      // element is laid out against the initial containing block — the LARGE
      // (100lvh) viewport. The two units are the same number only while the
      // browser chrome is hidden. Any moment they disagree, the closed overlay
      // stops exactly (lvh - dvh) short of clearing the screen and its header
      // strip — `← back  NOW PLAYING  ✕` — sits at the bottom of the page under
      // the dock, on top of whatever the user is actually reading. It reads as a
      // second, broken back button rather than as the player, because the rest
      // of the player is off-screen. The safe-area padding below makes the same
      // mismatch on its own in the installed app, where there is no chrome to
      // blame. `visibility` is in the transition list so the slide-out is still
      // seen: CSS keeps a visible→hidden transition visible for its whole
      // duration and flips at the end, while hidden→visible shows immediately.
      className={`fixed inset-x-0 top-0 h-[100dvh] z-50 flex flex-col bg-ink transition-[transform,visibility] duration-300 ease-in-out outline-none ${open ? 'translate-y-0 visible' : 'translate-y-full invisible pointer-events-none'}`}
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      // The dialog while open: see `usePlayerDialog` for the role, the name,
      // `tabIndex` (focus lands here) and `data-fullscreen-player`.
      ref={dialogRef}
      data-fullscreen-player
      role={open ? 'dialog' : undefined}
      aria-modal={open ? true : undefined}
      aria-label={open ? 'Now playing' : undefined}
      tabIndex={-1}
    >
      {/* `<Player>` has one too, which `aria-modal` hides while this is open. */}
      <span role="status" className="sr-only">{waiting ? 'Waiting for signal' : soundNote ?? ''}</span>
      {/* MOUNT GATE. "Closed" here is a CSS transform, not an unmount, so this
          whole subtree used to be live whenever an episode was loaded — and it
          is not a passive tree. <LiveChat> opens a SECOND SimplePool (~7
          WebSockets, a persistent subscription and a 12 s poll) and
          <EpisodeSocialThread> fires a BFS relay query per episode, both of them
          off-screen, for a user who may never open this player. The subtree also
          subscribes to positionSec, so it reconciled once a second while
          invisible.

          `everOpened`, not `open`: once the user has been in here, the panes
          keep their state (scroll position, selected tab, loaded chat history)
          across a close/reopen. The slide transition still works because the
          container itself is always mounted — only its contents are gated. */}
      {everOpened && (<>
      {/* THE IRC CHAT, MOUNTED ONCE. Each layout shows it through an
          <OutPortal node={ircNode}>; see `ircNode`. Keyed by channel: another
          show is another session. */}
      {showIrc && ircChannel && ircNode && (
        <InPortal node={ircNode}>
          <Pane key={ircChannel} id={ircChannel} label="IrcChat">
            <IrcChat channel={ircChannel} onJoined={() => setIrcJoinedKey(epKey(episode))} />
          </Pane>
        </InPortal>
      )}
      <div className="relative flex items-center justify-between px-5 pt-4 pb-2 flex-shrink-0 border-b border-bone/10">
        <div className="flex items-center gap-3">
          {/* ONE CLOSE, a ⌄ at the top left (UI review, 2026-12-08, finding 12).
              ← BACK here and ✕ at the right both ran `onClose`, so the bar had
              two exits that did the same thing, and a listener stopped to think
              which one keeps the music playing. ⌄ says "put this away", the
              mark Apple Music, Spotify and Apple Podcasts use. Its chip is the
              bar's 26px shape (⋯ beside it on the right), and `.hit-44` gives
              it a 44 x 44 target without making the bar taller. The label is
              the one the e2e scripts and the ✕ used. */}
          <button onClick={onClose} className={`btn-ghost hit-44 px-2 py-1 leading-none flex-shrink-0 ${BAR_CHIP_LG}`} aria-label="Close fullscreen player" title="Close">
            <ChevronDownIcon className="w-4 h-4 lg:w-5 lg:h-5" />
          </button>
          {/* HIDDEN BELOW sm:, because the bar's right-hand cluster is now four
              controls wide — ⋯, ↓, the account chip and ✕ — and at 390px that
              leaves this label 39px of the ~54px its shortest word needs. It
              overlapped the ⋯ rather than folding. The screen it labels is a
              full-screen cover with the show's title under it, so the label is
              the one thing on this bar that says what is already obvious. */}
          <span className="hidden sm:inline text-[11px] lg:text-xs text-muted uppercase tracking-widest">Now Playing</span>
        </div>
        {/* `flex-shrink-0`, here and on the ⌄, because neither may grow
            taller. Signed out below ~400px this cluster held ↓, SIGN IN ▾ and
            ✕ (the ✕ is gone since the UI review of 2026-12-08), and SIGN IN wrapped onto two lines and took the bar from 63px to
            83px — 20px off the cover's reserve. The squeeze lands on NOW
            PLAYING instead, which folds onto two 16px lines and so stays inside
            the 38px the chips already set. Not `whitespace-nowrap`: that is
            inherited, and the SIGN IN menu opens inside this cluster. */}
        <div className="flex items-center gap-2 lg:gap-3 flex-shrink-0">
          {/* THE HEADER'S OWN AUTH CONTROL, not a second copy of it. This was a
              bare "◆ Sign in" button, and it offered exactly one of the app's
              two logins: the Nostr one, opened with no intent, so its modal
              could not reach Google — the row lives in <AuthControl>'s
              dropdown and nowhere else. On `/live/<npub>`, which renders no
              header at all, that left a listener with no login in reach.

              `overlay` drops the theme row, the balance number AND both wallet
              chips; see <AuthControl>. The balance box below opens the wallet
              when one is connected, and the boost modal this screen opens says
              "⚡ NO WALLET — CONNECT ONE" when there is none. So with both logins set this renders nothing
              and the bar is the ⌄ and ⋯ — the account menu belongs to
              <NostrAuth>, which these routes mount hidden. */}
          {/* ONE TAP MARKS THE PLACE, so it is not in the ⋯ menu (Chad, 2026-12-29: of three places,
              "3 for bookmarks"). `mr-1.5` keeps its 44px target and that of ⋯ apart. */}
          {bookmark && <BookmarkButton tap={bookmark} className={`btn-ghost hit-44 px-2 py-1 leading-none flex-shrink-0 mr-1.5 lg:mr-0 ${BAR_CHIP_LG}`} />}
          {/* Hangs under the BAR (the `relative` one), always in sight: the title scrolls away on a phone.
              After its button, so UNDO is the next stop of a keyboard and a screen reader. */}
          {bookmark && <BookmarkLine tap={bookmark} className="absolute top-full right-3 mt-2 max-w-[calc(100%-1.5rem)]" />}
          {/* THE SEVEN SECONDARY ACTIONS, one tap away instead of on the screen.
              The now-playing screen is for the show, the transport and BOOST;
              both favorites, DOWNLOAD, the two SHAREs, STREAM and SPEED are
              none of those, and as a row of tiles they were the thing a long
              title pushed off the bottom of the phone. The menu is the same shape the
              episode rows use, and every tile is the shared control, not a copy
              of it. */}
          {/* Not for a station with no feed: every tile in it renders nothing there. */}
          {!feedless && <button
            ref={tiles.triggerRef}
            type="button"
            onClick={() => tiles.setOpen((v) => !v)}
            // ← BACK's and ✕'s own shape, because those are what it sits
            // between now: the wallet chip it was sized against has left the
            // bar. It was 36 x 38 beside them at 30, which read as one control
            // shouting. 30 x 26 still clears WCAG 2.5.8's 24px floor, and the
            // bar's height — what the cover measures against — is unchanged.
            // At EVERY width: desktop uses the phone's menu too, by request,
            // instead of the row of five tiles it had from lg: (docs/ui.md).
            className={`btn-ghost hit-44 px-2 py-1 text-base leading-none flex-shrink-0 ${BAR_CHIP_LG} ${
              tiles.open ? 'border-bone bg-bone/5 text-bone' : ''
            }`}
            aria-haspopup="menu"
            aria-expanded={tiles.open}
            aria-label="More actions for this episode"
            title="More actions"
          >
            {/* text-base, the ✕'s own size: at text-lg the glyph's line box
                made this button 28px beside a 26px ✕. From lg: the box is a
                fixed 38px, so the glyph can grow without moving it. */}
            <span aria-hidden className="text-base lg:text-xl leading-none">⋯</span>
          </button>}
          {/* THE BALANCE, AND A PRESS ON IT OPENS THE WALLET on top of this
              screen, as the header's balance does (Chad, 2026-11-20: "when I
              click my wallet here it should open the wallet modal like on the
              main page"). The bar dropped both wallet CHIPS when the boost
              modal became the route to that modal and kept only the number;
              a number that looked like the header's and did nothing read as
              broken. Still no chip while nothing is connected: the boost modal
              says "⚡ NO WALLET — CONNECT ONE". `open` is the gate, not `everOpened`:
              this overlay stays mounted for the session once it has been
              opened, and a mounted `useWalletBalance` is a NIP-47 read on
              every `payment_sent` — see <WalletBalanceBox>. */}
          {open && <WalletBalanceBox className={BAR_CHIP_LG} />}
          {/* WHO SIGNS THE NOTE, beside what pays for it — and now the same
              account menu the header opens (Chad, 2026-11-13: "if I click my
              avatar in the top right, I'd like it to open the same menu that
              it does on the home screen"). `<AuthControl overlay>` below
              offers the two logins while signed OUT; this renders nothing
              then. `open &&`, like the balance: the menu holds bunker
              subscriptions, so it is mounted only while the screen is. */}
          {open && <NowPlayingAccountMenu className={BAR_CHIP_LG} />}
          <AuthControl overlay />
        </div>
      </div>

      {/* Live streams lock to the viewport on mobile (overflow-hidden) so the
          chat — not the page behind — fills the space below the video; the page
          used to scroll past the overlay and reveal the browse view. Non-live
          (podcast/music) keeps the normal single-scroll-container behavior. */}
      {/* `overscroll-contain` on this row, which is the overlay's scroll
          boundary: a swipe past its end chains outward to the document, and on
          iOS a document scroll drags every `position: fixed` element with it —
          this overlay and the mini-player bar both. Containing it here covers
          the nested lists too (the album list, the transcript box), because
          chaining walks outward to the nearest scrollable ancestor. */}
      {/* THE ⋯ MENU'S PANEL. Portalled and `fixed`, for the reason
          `useAnchoredMenu` states: the layout's `relative z-0` wrapper is a
          stacking context, so an in-place z-index cannot leave it. `z-[55]` and
          not the rows' `z-40`: this one has to clear THIS overlay's own `z-50`,
          and it still sits under <ModalShell> (`z-[60]`) and the iOS status
          strip (`z-[70]`), so a boost modal opened from a tile covers it.

          The tiles are the SHARED controls, never menu items that re-implement
          them: both hearts name their target (SHOW/EPISODE, or ALBUM/TRACK on a
          music feed), the two SHAREs name theirs (see <ShareTargets>), and
          STREAM is `useStreamPanel`'s own button restyled with `cloneElement`
          — a class name, not a new prop on a money-path file. The menu stays
          open after a press, so the tile's own state change is the answer —
          except STREAM, whose answer is a DIALOG over the menu. It used to
          open a panel under BOOST, below the bottom of a phone, which read as
          a press that did nothing. */}
      {tiles.open && tiles.at && createPortal(
        <div
          ref={tiles.menuRef}
          role="menu"
          aria-label="Actions for this episode"
          // THREE COLUMNS, not `auto-fit`: five tiles in a four-wide grid put
          // STREAM alone on a second row beside three empty cells. 3 + 2 reads
          // as a block. 224px is the width `useAnchoredMenu` is told about as
          // its FIRST GUESS; it then measures the mounted panel (larger text
          // widens a rem width), so the panel cannot hang off the left of the
          // screen.
          //
          // CAPPED TO THE ROOM IT OPENS INTO, and it scrolls past that. A
          // `fixed` panel cannot be scrolled to by the page, and the speed
          // slider made it ~60px taller as its LAST row: on a phone in
          // landscape (~320px of viewport) the slider sat under the screen's
          // bottom edge with no way to reach it. The edge it grows toward
          // keeps the safe-area inset, `max()` and never a sum (CLAUDE.md).
          // The height is the `innerHeight` that `at` was measured against
          // (`useAnchoredMenu` re-measures on resize, which re-renders this),
          // so the edge and the cap come from one number.
          className="fixed w-56 max-w-[calc(100vw-1rem)] card bg-ink p-2 z-[55] shadow-xl grid grid-cols-3 gap-2 overflow-y-auto overscroll-contain"
          style={{
            top: tiles.at.top,
            bottom: tiles.at.bottom,
            right: tiles.at.right,
            maxHeight: `calc(${window.innerHeight - (tiles.at.top ?? tiles.at.bottom ?? 0)}px - max(0.5rem, env(safe-area-inset-${tiles.at.top !== undefined ? 'bottom' : 'top'})))`,
          }}
          // `useMenuKeys` focuses with `preventScroll`, which stops this
          // panel's own scroll too: an arrow key onto a row scrolled out of
          // the capped panel would focus something nobody can see.
          onFocus={(e) => (e.target as HTMLElement).scrollIntoView({ block: 'nearest' })}
        >
          {secondaryTiles}
        </div>,
        document.body,
      )}
      {/* "+ PLAYLIST"'s sheet lives OUT here, as STREAM's dialog does: the ⋯
          menu closes on an outside click, and the sheet is outside it. */}
      {saveTarget && <SaveToPlaylistSheet target={saveTarget} onClose={() => setSaveTarget(null)} />}
      {clipOpen && (
        <ClipSheet
          episode={episode}
          podcast={podcast}
          duration={duration}
          picture={isVideo}
          cues={transcriptCues}
          onSeek={onSeek}
          onSkip={onSkip}
          audioErr={audioErr}
          waiting={waiting}
          onClose={() => setClipOpen(false)}
        />
      )}

      {/* BELOW sm:, A LIVE SHOW WITH THE IRC CHAT IS PAGES YOU FLICK — PLAYER ·
          CHAT · PLAYED · ABOUT — with ▶/❚❚, the LIVE state and BOOST pinned
          under them on every page (Chad, 2026-11-24: the chat was "only
          basically two lines"; docs/ui.md, "With the IRC chat on a phone: a
          pager"). It opens on PLAYER, the art first, like any live page, and
          the listener flicks to CHAT (Chad, 2026-11-24). Everything else is
          the tree below. */}
      {pagerLayout && ircChannel && (
        <LiveChatPager
          resetKey={ircChannel}
          initial={pagerStart}
          onPageChange={(page) => { pagerPageRef.current = { channel: ircChannel, page }; }}
          pages={pagerPages}
          bar={
            <div className="flex flex-col gap-2">
              {/* Here, not on the PLAYER page: a stream that died must say so
                  on whichever page the listener is on — CHAT, most of a show. */}
              {audioErr && <p className="text-xs text-nostr break-words">⚠ {audioErr}</p>}
              {waiting && !audioErr && <p className="text-xs text-muted">⋯ waiting for signal</p>}
              {/* ▶/❚❚ IN THE MIDDLE, the LIVE state at the left, BOOST at the
                  right (Chad, 2026-11-24, on CHAT during MMO: "Move the play
                  button to the middle on the bottom"). Two `minmax(0,1fr)`
                  sides keep ▶ on the centre line whatever either side holds;
                  a plain `1fr` grows to its content and pushes ▶ over. After
                  the show the left cell stays, empty, for the same reason.
                  The LIVE group wraps under its badge, and at 320px TAP TO
                  RESUME wraps its own words (`wrapResume`): a side is ~108px
                  there and the label is 129px on one line. */}
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2">
                {isLive
                  ? <LiveEdge variant="mini" wrapResume className="justify-self-start min-w-0 flex-wrap gap-y-1" behindSec={liveBehindSec} onGoLive={onGoLive} onResume={onResume} />
                  : <div />}
                <TransportControls size="lg" playOnly />
                {boostButton('justify-self-end')}
              </div>
              {/* Its own line under the bar's grid: BOOST's cell is ~108px at
                  320, too narrow for a sentence beside it. */}
              {boostReason('Episode', 'text-right')}
            </div>
          }
        />
      )}
      {!pagerLayout && (
      <div ref={scrollRowRef} className={`flex-1 min-h-0 flex flex-col sm:flex-row overscroll-contain ${liveStreamId || showIrc ? 'overflow-hidden sm:overflow-y-auto' : 'overflow-y-auto'}`}>
        {/* Artwork (or live video) — centered in the left half; sticky so it
            stays put as the page scrolls. For HLS streams the shared <video>
            is displayed here via its OutPortal while the player is open; when
            closed it moves back to the mini-bar so audio keeps playing. */}
        {/* sm:h-full, NOT a calc against the viewport. Both panes used to be
            `h-[calc(100vh-3.5rem)]`, which guesses at the header's height and
            measures against the wrong viewport unit: the overlay is 100dvh, the
            header is whatever its buttons make it (the signed-out SIGN IN button
            alone changes it), and every pixel the guess is short by is overflow
            in this row — which is `overflow-y-auto`, so it shows up as a
            scrollbar down the whole page. `h-full` resolves against the row's own
            definite height, so the panes fit exactly whatever the header does. */}
        <div className={`flex flex-col items-center justify-center gap-4 px-4 pt-2 pb-2 sm:p-6 lg:p-10 flex-shrink-0 ${mediaPane} sm:sticky sm:top-0 sm:self-start sm:h-full`}>
          {mediaBody}
        </div>

        {/* Right pane: kind:1311 live chat for Nostr streams, else episode info */}
        {liveStreamId ? (
          <div className={`flex-1 min-h-0 sm:flex-none ${infoPane} p-4 sm:p-6 lg:p-10 flex flex-col gap-3 sm:gap-4 sm:h-full`}>
            <div className="flex-shrink-0 flex flex-col gap-3 min-w-0">
              <div>
                <LiveEdge variant="full" className="flex-wrap" behindSec={liveBehindSec} onGoLive={onGoLive} onResume={onResume} />
                <h1 className="font-display text-xl sm:text-2xl lg:text-3xl leading-tight mt-2 break-words">{episode.title}</h1>
                {podcast.title && podcast.title !== episode.title && (
                  <p className="text-sm text-muted mt-1 break-words">{podcast.title}</p>
                )}
                {authorLine(podcast.title, podcast.author) && (
                  <p className="text-xs text-muted mt-0.5 break-words">{authorLine(podcast.title, podcast.author)}</p>
                )}
              </div>
              {/* Play/pause now lives on the video, or on the cover while the stream
                  plays as sound (<CoverTap sole>); prev/next aren't meaningful
                  for a single live stream, so this row is just the actions —
                  BOOST stretches as the primary one, FAV / SHARE share it. This
                  keeps the controls short and hands the space to the chat. */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={onBoost}
                  disabled={!hasValue}
                  className="btn-bolt flex-1 min-w-[7rem] disabled:opacity-40 disabled:cursor-not-allowed"
                  title={boostButtonTitle(boost, 'Stream')}
                  aria-describedby={boostClosedLine(boost, 'Stream') ? boostReasonId : undefined}
                >
                  <BoltIcon /> BOOST
                </button>
                <FavHeart podcast={podcast} size="md" />
                <LiveShareButton
                  liveStreamId={liveStreamId}
                  liveHostPubkey={episode.liveHostPubkey}
                />
                {/* Mute at every width (a stream looping one ad, Chad
                    2026-12-05); the slider beside it from lg:. Stretched to
                    the row, so the square is as tall as SHARE. */}
                <VolumeControl className="inline-flex self-stretch" />
                {boostReason('Stream', 'basis-full')}
              </div>
            </div>
            <div className="flex-1 min-h-0">
              <Pane id={liveStreamId} label="LiveChat"><LiveChat streamId={liveStreamId} payees={episode.livePayeePubkeys} /></Pane>
            </div>
          </div>
        ) : (
        <div className={`${infoPane} px-4 pt-2 pb-4 flex flex-col min-w-0 sm:h-full ${showIrc ? 'sm:px-6 sm:py-4 lg:px-10 lg:py-6 gap-3 sm:gap-2 flex-1 min-h-0 sm:flex-none' : 'sm:p-6 lg:p-10 gap-5'}`}>
          {/* WITH THE IRC CHAT, from sm: up, the pane is tighter above the chat
              (Chad, 2026-11-22: "the chat window is kind of small … squeeze a
              little space out of the sections above"): less padding top and
              bottom, smaller gaps between the rows and before the tabs. Nothing
              moves, and below sm: nothing changes. */}
          {/* Fixed header: title, seek + transport controls stay put; only the
              About/Chapters body below scrolls (on desktop). */}
          {/* BELOW sm: A GAP IS THE COVER'S SIZE, not whitespace. The cover is
              capped by what is left under it (see its `max-w`), so every pixel
              taken out of this `gap`, out of both panes' padding and out of the
              boundary between them is a pixel the cover gets back — 42px at
              393x852, which took a 311px cover to 353px. The boundary was the
              worst of the three: the media pane's `p-4` bottom met this pane's
              `p-4` top and read as one 32px gap between the art and the title.
              `sm:` RESTORES ALL THREE, here and on both panes. From sm: up the
              panes sit side by side with their own heights, the cover competes
              with nothing, and the open layout is what the width is for. */}
          <div className={`flex-shrink-0 flex flex-col gap-3.5 ${showIrc ? 'sm:gap-3' : 'sm:gap-5'}`}>
            {titleBlock()}

            {isLive ? (
              /* SHARE IN SIGHT ON A LIVE ITEM, at every width (Chad,
                 2026-11-26, on Homegrown Hits 160 at desktop width: "no share
                 here"). The ⋯ menu holds the two SHAREs, and a live item has
                 nothing else under BOOST, so the screen offered no way to hand
                 the broadcast on while it is on air. The SHOW link, never the
                 live item's guid: the item is gone when the show ends, and the
                 show page lists the broadcast at the top while it runs.
                 It shares the LIVE row and must not make it taller: on a
                 short phone every pixel here comes off the cover (a plain
                 `.btn-mini` is 27px against the 21px stamp, and took 5px
                 at 390x664). So it is the mini GO LIVE's shape — a 24px
                 target, `-my-0.5` so the line box stays the stamp's. */
              <div className="flex flex-wrap items-center justify-between gap-2">
                <LiveEdge variant="full" behindSec={liveBehindSec} onGoLive={onGoLive} onResume={onResume} />
                {/* Mute shares the row in the same 24px shape, so the row
                    stays the stamp's height. */}
                <div className="flex items-center gap-2">
                  <VolumeControl variant="mini" />
                  <CopyLinkButton
                    url={showShareUrl(podcast)}
                    title={`Copy link to this ${targetWord('feed', podcast).toLowerCase()}`}
                    className="btn-mini min-h-6 py-0 -my-0.5"
                  />
                </div>
              </div>
            ) : seekBlock}

            <div className="flex flex-col gap-2">
              {/* `flex-wrap` + `basis-full sm:basis-auto` on BOOST, because the
                  transport is five buttons wide once skip is in it and they do
                  not fit beside BOOST on a phone. Measured at 390px: the pane's
                  p-4 leaves 358px, and ⏮ + −15 + ▶ + +30 + ⏭ is 248px of button
                  plus 48px of gap-3, so BOOST would have been left ~50px — the
                  same squeeze the mini-bar solved by shedding ⏮/⏭. Skip has
                  nowhere to be shed TO, so BOOST takes its own line instead and
                  gets the full width, which is the better shape for the primary
                  action anyway. Unchanged from sm: up, where it is flex-1 on one
                  line exactly as before.

                  `justify-center` because the wrap is what makes it necessary:
                  once BOOST leaves the line, the five transport buttons are the
                  only thing on it and they measured 248px + 48px of gap against
                  a 358px content box at 390px — so a left-aligned row left 62px
                  of dead space on the right, under a full-width BOOST and a
                  full-width tile grid that are both symmetric. It costs nothing
                  from sm: up: BOOST is `sm:flex-1` there, so the line has no
                  free space for justify-content to distribute. */}
              {/* THE WAY BACK TO WHERE YOU WERE, and it exists because there was
                  none. Reported 2026-09-21: "I was listening to this downloaded
                  episode but when I went back to it and hit play it just started
                  over… The episode was at 17 minutes." The play control on the
                  bar and in here is `togglePlay()` — it flips the element's
                  play state and NEVER consults the saved position, which is read
                  only when playback is STARTED from a list row or an episode
                  page. So once the element had been reset to the start, nothing
                  on this screen could take the listener back, and the saved
                  17:04 was sitting in storage unreachable.

                  IT APPEARS ONLY WHEN IT IS USEFUL, and the rule is a comparison
                  rather than a flag: `saved.t` is more than RESUME_GAP_SEC ahead
                  of where the element is. While playing normally the writer
                  updates `saved.t` every ten seconds, so the two track each
                  other and this stays hidden; pausing writes the current second,
                  so a deliberate scrub backwards hides it too. It shows exactly
                  in the case it is for — the element sitting at 0:05 while
                  storage still says 17:04.

                  IT DOES NOT HIJACK PLAY. The listener asked for play, and play
                  is what they get; this is a separate, named control beside it.
                  Jumping them 17 minutes on a press they meant as "start over"
                  is the complaint one step further on.

                  CAUTION — THE WINDOW IS SHORT, and that is not this control's
                  doing: `recordPosition` refuses anything under RESUME_MIN_SEC
                  (15 s), so the old entry survives only while the element stays
                  inside the first 15 seconds. Play on from zero and the writer
                  overwrites 17:04 with 16, then 26. Whether that overwrite
                  should be refused when it moves the point back by many minutes
                  is a separate question this does not answer. */}
              {resumeTo !== null && (
                <div className="flex justify-center">
                  <button type="button" onClick={() => onSeek(resumeTo)} className="btn-mini">
                    ↺ Resume {fmt(resumeTo)}
                  </button>
                </div>
              )}
              {/* Under 360px the five buttons and four 12px gaps are 296px of a 288px
                  row, and ⏭ dropped to a line of its own. */}
              <div ref={controlsRef} className="flex flex-wrap items-center justify-center gap-3 max-[359px]:gap-x-2">
                <TransportControls
                  size="lg"
                  prev={chapterNav?.prev}
                  next={chapterNav?.next}
                  // No fixed-interval skip on a live stream: there is no
                  // timeline to jump within, and the seek bar above is
                  // replaced by a ● LIVE stamp for the same reason.
                  onSkip={isLive ? undefined : onSkip}
                />
                {/* With the IRC chat a live item has no skip buttons, so
                    BOOST shares the transport's line and the chat keeps it. */}
                {boostButton(showIrc ? 'flex-1' : 'basis-full sm:basis-auto sm:flex-1')}
                {/* A line of its own under BOOST, inside this measured block;
                    `-mt-1` takes the row gap from 12px to 8px, so it reads as
                    BOOST's caption, not as the next control. */}
                {boostReason('Episode', 'basis-full -mt-1 text-center sm:text-right')}
              </div>
            </div>

            {valueBlock}
          </div>

          {/* WITH THE IRC CHAT the body is three tabs — CHAT · PLAYED · ABOUT,
              CHAT first (Chad, 2026-11-21) — and an empty one is left out. The
              chat stays MOUNTED behind the other two (`hidden`), because
              unmounting it leaves the channel: a look at ABOUT must not drop
              the listener out of the conversation. Below sm: the list scrolls
              inside the pane, as <LiveChat>'s does (docs/irc.md). */}
          {showIrc && ircChannel ? (
            <div className="flex-1 min-h-0 flex flex-col">
              {liveTabs.length > 1 && (
                <div data-live-tabs className="flex-shrink-0">
                  <UnderlineTabs className="mb-2" tabs={liveTabs} active={activeLiveTab} idBase={liveTabsId} onChange={setLiveTab} />
                </div>
              )}
              <div {...tabPanelProps(liveTabsId, activeLiveTab)} className="flex-1 min-h-0 flex flex-col">
                {/* `sm:min-h-80`: on a phone turned sideways the pane above left the
                    message list 0px. With a floor, the row scrolls to it. */}
                <div className={activeLiveTab === 'chat' ? 'flex-1 min-h-0 sm:min-h-80' : 'hidden'}>
                  {ircNode && <OutPortal node={ircNode} />}
                </div>
                {activeLiveTab !== 'chat' && (
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
                    {activeLiveTab === 'played' ? playedBody : aboutBody}
                  </div>
                )}
              </div>
            </div>
          ) : (
          /* Scrollable body — Tracks / About / Chapters / Transcript (+ discussion). */
          <div className="flex-1 sm:min-h-0 sm:overflow-y-auto">
            {playedBody}
            {aboutBody}
          </div>
          )}
        </div>
        )}
      </div>
      )}
      </>)}
    </div>
  );
}
