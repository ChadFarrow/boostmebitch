'use client';

// The selected show's header (artwork, value block, SHARE / SUPPORT / BOOST)
// and its episode or track list.

// `shrink-0 whitespace-nowrap` on both branches: .stamp is inline-flex with
// neither, and this sits in a flex row beside a truncating title with no slack,
// so on a phone `● LIVE` wrapped to two lines and blew up the row height.
import { Fragment, cloneElement, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type { Episode, PlayGroup, Podcast, ValueBlock } from '@/lib/types';
import type { PlaylistResponse } from '@/lib/podcast-meta';
import { useApp } from '@/lib/store';
import { fmtDate, fmtDuration, fmtLiveTime, fmtSats, scrollBehavior } from '@/lib/format';
import { valueNotRead, authorLine, coverStartSeeks, firstPlayableTrack, hasValueRecipients, httpUrl, isMusicMedium, isNostrPlaylistRef, isPlayingRow, isPlaylistMedium, liveItemIsAlwaysOn, noMusicIn, playlistCoverFallback, playsAsTracks, showShareUrl, showStorageKey, withAlternatesIfAbsent } from '@/lib/util';
import { storage } from '@/lib/storage';
import { Chip } from '@/components/chip';
import { ListSearch } from '@/components/filter-box';
import { applyLiveStatuses } from '@/lib/live-status';
import { cachedPodcastByGuid, loadFeed, loadItemValue, loadPlaylistPage } from '@/lib/podcast-meta';
import { OPEN_LIST } from '@/lib/kept-search';
import { filterFinds } from '@/lib/text-filter';
import { FEED_GONE_TEXT, PLAYLIST_GONE_TEXT } from '@/lib/curated-gone';
import { useLiveStatusPoll } from '@/lib/use-live-status-poll';
import { PlaylistZapButton, playlistMaker } from './playlist-zap';
import { BlockButton, BlockedNotice } from '../block-button';
import { playlistAuthor, useBlocked } from '@/lib/use-blocked';
// DEFERRED. It is already rendered conditionally at the site below, so its code
// was in the bundle for a modal most readers never open — `dynamic()` makes the
// download match that condition. `.then((m) => m.BoostModal)` because it is a
// NAMED export and a `dynamic()` resolving the wrong shape renders nothing and
// throws no error.
const BoostModal = dynamic(
  () => import('../boost-modal').then((m) => m.BoostModal),
  { ssr: false },
);
import { BoltIcon, CoinIcon, RssIcon } from '../icons';
import { CopyLinkButton } from '../copy-link-button';
import { PodcastCover } from '../podcast-cover';
import { LiveBadge } from '../live-badge';
import { DeferredOnScroll } from '../deferred-on-scroll';
import { ArtistFollowChip, FavHeart } from '../fav-heart';
import { AlbumDownload } from '../album-download';
import { PlaylistDownload } from '../playlist-download';
import { AlbumShuffleButton } from '../album-shuffle-button';
import { SaveAlbumButton } from '../community/save-to-playlist';
import { PlaylistRepeatButton, PlaylistShuffleButton } from '../playlist-shuffle-button';
import { ValueSplitRows } from '../value-split-rows';
import { useStreamPanel } from '../streaming-settings';
import { ResumeLeft } from './resume-left';
import { PlayedMark } from './played-mark';
import { useShowClips } from '../clips/episode-clips';
import { ShowClips, EpisodeClipMark, clipCountsByItem } from '../clips/show-clips';
import { EpisodeRowMarks, EpisodeRowMenu } from './episode-row-menu';
import { CoverPlayMark } from './cover-play-mark';
import { ActionsMenu } from '../actions-menu';
import { ArtistNameLink } from './artist-name';

/**
 * The two surfaces below the list, deferred in BYTES as well as on screen.
 *
 * Both already render inside `<DeferredOnScroll>`, which waits for the reader
 * to scroll near them — so the module graph was making every visitor download
 * and parse them up front for something the page deliberately does not show
 * yet. `<DeferredOnScroll>` defers the RENDER; these defer the download, and
 * the two now agree.
 *
 * Measured on a production build: `/` first-load JS 314 kB → 307 kB. It is the
 * larger of the two available cuts here precisely because both of these are the
 * last first-load users of the Nostr note card — a saving that only appeared
 * once `<GlobalNostrFeed>` had been split out of `<HomePage>` as well. That is
 * the shape of this whole bundle: the core is densely shared, so cutting one
 * edge to a module usually saves nothing at all, and cutting the LAST edge
 * saves everything behind it.
 *
 * `ssr: false` costs nothing: `<DeferredOnScroll>` renders its placeholder
 * until an observer fires, so neither of these is ever in the server HTML.
 */
const PodcastNostrFeed = dynamic(
  () => import('../podcast-nostr-feed').then((m) => m.PodcastNostrFeed),
  { ssr: false },
);
const Podroll = dynamic(() => import('../podroll').then((m) => m.Podroll), { ssr: false });

/**
 * Where the phone scroll on open stops: with the VIEW at its top, not only this
 * list. Over the list are the app header, `<BackBand>` with the padding it
 * reaches through, and the card's own `p-4` and border, so on a detail route
 * this is scroll 0. EVERY container below carries it: the scroll starts on
 * "loading…", which had none, so it aimed at the top of the SCREEN and left the
 * title behind the band (Chad, 2026-12-21; `e2e:backband`).
 */
const VIEW_TOP = 'scroll-mt-[calc(var(--app-header-h)+var(--back-row-h)+var(--band-reach,0px)+1rem+1px)]';

/** Rows revealed per press of "Load more episodes". */
const PAGE_SIZE = 50;

/**
 * A playlist loads EVERY page as soon as it is open (Chad, 2026-12-10: "It's 160
 * items but we can just load it once, when I go view the page"). Page 0 stays at
 * `PLAYLIST_PAGE_SIZE` (50), so the first rows paint as fast as before and the
 * `?playlist=` restore still shares its URL; the pages after it ask for this many
 * rows, `/api/playlist`'s own `MAX_BATCH` ceiling, so a 300-track list is four
 * requests rather than six.
 */
const PLAYLIST_REST_PAGE_LIMIT = 100;
/**
 * How many of those later pages are asked for back to back, with no wait. A
 * page is one request against `/api/playlist`'s 30 a minute per IP (the PI
 * lookups behind it run at `PI_FANOUT` on the server, one page at a time), so
 * page 0 plus four pages shows 450 tracks at full speed, and any list longer
 * than that waits `PLAYLIST_PAGE_GAP_MS` between pages.
 */
const PLAYLIST_FAST_PAGES = 4;
/**
 * The wait between pages after the fast ones: the shuffle's and the download's
 * gap (3 s), so a very long list stays at most 20 requests a minute (the gap
 * starts when a page lands, so a slow page makes it fewer) and leaves the
 * page room for its own requests.
 */
const PLAYLIST_PAGE_GAP_MS = 3_000;
/**
 * How long the page loader waits before it asks again for a page that FAILED,
 * one entry per automatic retry; past the end, the LAST entry repeats until the
 * page lands. Full-code review 2026-11-19: the effect bailed only on
 * `loadingMore`, so a failure (which clears it) re-armed the effect at once, and
 * one bad page became a request per render, against our Podcast Index quota. It
 * never STOPS, though: a listener with the phone down would end at the last
 * loaded row (the same answer as the streaming split retry: slow down, never
 * give up).
 */
const PLAYLIST_PREFETCH_RETRY_MS = [5_000, 20_000, 60_000, 300_000] as const;

/**
 * What this component tracks about a `musicL` playlist between pages.
 *
 * `nextOffset` is the server's answer and is passed back verbatim; the counts
 * ACCUMULATE across pages, because the sentence under the list speaks for
 * everything loaded so far, not for the last press.
 */
interface PlaylistMeta {
  feedUrl: string;
  nextOffset: number | null;
  total: number;
  notFound: number;
  couldNotAsk: number;
  /**
   * The show this playlist was built from — see `PlaylistResponse.sourceShow`.
   *
   * Read from page 0 and NOT accumulated, unlike the counts above: it is a
   * property of the playlist, so every page reports the same string and a later
   * page has nothing to add. It stays on `PlaylistMeta` rather than in its own
   * state because it arrives on the same response and must not be able to
   * disagree with the rows it captions.
   */
  sourceShow?: string | null;
  /**
   * The play-count runs of the whole list — see `PlaylistResponse.playGroups`.
   * Read from page 0 and not accumulated, for the same reason as `sourceShow`.
   */
  playGroups?: PlayGroup[];
}

/** The row's line starts with a date or a live time, so what follows it takes a dot. */
const hasWhen = (e: Episode) => !liveItemIsAlwaysOn(e) && !!(e.datePublished || (e.liveStatus && e.liveStartTime));

function ShareButton({ podcast }: { podcast: Podcast }) {
  return (
    <CopyLinkButton
      url={showShareUrl(podcast)}
      title="Copy link to this show"
      className="tile"
    />
  );
}

// Copies a PLAYLIST's own RSS address, as a tile beside SHARE (Chad,
// 2026-11-18: "i need to show the rss link for the v4vmusic music playlist";
// 2026-11-25: this tile, in place of the address written out under the title).
// Every playlist medium, on any host, in Podcast Index or not, on every deploy:
// a listener takes the address to another app. SHARE beside it copies this
// site's page of the playlist, never the feed: a playlist with no Podcast Index
// guid (a v4vmusic or kolomona one) is linked as `/?playlist=<feed url>`
// (`showShareUrl`; Chad, 2026-12-04). Through `httpUrl`, because a `?playlist=`
// link supplies this string.
function CopyRssButton({ podcast }: { podcast: Podcast }) {
  if (!isPlaylistMedium(podcast)) return null;
  return (
    <CopyLinkButton
      url={httpUrl(podcast.url)}
      title="Copy this playlist's RSS feed URL"
      word="RSS"
      className="tile"
      // The RSS mark, not the share mark: with the share mark this tile and
      // SHARE beside it read as two SHARE buttons (Chad, 2026-11-25).
      icon={<RssIcon className="w-4 h-4" />}
    />
  );
}

// <podcast:funding> — the host's non-Lightning support link (Patreon, etc.),
// shown next to the V4V BOOST button. Uses the first funding entry; its message
// is the tooltip. Renders nothing when the feed carries no funding tag.
function SupportButton({ podcast }: { podcast: Podcast }) {
  const funding = podcast.funding?.[0];
  if (!funding?.url) return null;
  return (
    <a
      href={funding.url}
      target="_blank"
      rel="noopener noreferrer"
      className="tile"
      title={funding.message || 'Support this show'}
    >
      <CoinIcon /> SUPPORT
    </a>
  );
}

function ValueBlockDetails({ value }: { value: ValueBlock }) {
  const suggestedSats =
    value.suggested && Number.isFinite(parseFloat(value.suggested))
      ? Math.round(parseFloat(value.suggested) * 100_000_000)
      : null;

  return (
    <div className="border-b border-bone/15 pb-4 mb-1">
      <div className="text-[11px] uppercase tracking-widest text-muted pt-3 pb-2 flex items-center justify-between gap-4 flex-wrap">
        <span>value-block splits ({value.type} · {value.method})</span>
        {suggestedSats !== null && (
          <span className="text-bolt">suggested: {fmtSats(suggestedSats)} / min</span>
        )}
      </div>
      <ValueSplitRows value={value} />
    </div>
  );
}

type RowValueState = 'reading' | 'none' | 'unread';

/**
 * The row BOOST's name. It says TRACK on an album or a playlist and EPISODE on
 * a show (a podcast's row read "Boost this track": UI review, 2026-12-08), and
 * it carries the row's title, so each row's BOOST has its own name and none is
 * the episode page's "Boost this episode".
 */
function rowBoostLabel(state: RowValueState | undefined, asTracks: boolean, title: string): string {
  if (state === 'reading') return 'Checking for a value block…';
  if (state === 'unread') return 'Could not read the value block — press to try again';
  return `Boost this ${asTracks ? 'track' : 'episode'}: ${title}`;
}

export function EpisodeList({
  feedId,
  feedUrl,
  playlistUrl,
}: {
  feedId: number | null;
  feedUrl?: string;
  /**
   * Set when the CALLER already knows this feed is a `musicL` playlist, which
   * skips a round trip: `/api/feed` would answer with a correct-looking show
   * carrying zero rows, because a playlist's tracks are channel-level remote
   * items that route cannot resolve. When it isn't set the effect below still
   * recovers — an empty musicL answer is the same signal, one request later —
   * so a caller that doesn't know the medium yet is not broken, only slower.
   */
  playlistUrl?: string;
}) {
  // `truncated`: the route could not serve the whole feed (PI's per-feed
  // ceiling, or the response byte budget). Rendered at the end of the list —
  // a list that just stops reads as a show that stopped.
  const [data, setData] = useState<{ podcast: Podcast | null; episodes: Episode[]; truncated?: boolean }>({
    podcast: null, episodes: [],
  });
  const [loading, setLoading] = useState(false);
  // A failed load used to fall through to the `not found` branch below, which
  // says the show doesn't exist when what actually happened is that the network
  // dropped. Separate state, separate message, and a way back.
  const [loadError, setLoadError] = useState(false);
  // A playlist that its owner deleted (`PlaylistResponse.gone`): no network fault, no RETRY.
  const [gone, setGone] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Generation counter for the feed fetch — the same guard lib/nostr/use-feed.ts
  // and components/podroll.tsx already use. See the effect below for why this
  // one is not merely a render optimisation.
  const feedGenRef = useRef(0);
  const [showBoostOpen, setShowBoostOpen] = useState(false);
  const [boostTrack, setBoostTrack] = useState<Episode | null>(null);
  // What a press of a not-read row's BOOST has found so far, keyed by `e.id`.
  const [rowValue, setRowValue] = useState<Record<number, RowValueState>>({});
  // The latest press. An answer that arrives after a newer press must not swap the
  // payee under a modal the listener is already reading.
  const boostPressRef = useRef(0);
  const [valueOpen, setValueOpen] = useState(false);
  // Episodes open at 10 rows and reveal PAGE_SIZE more per press of a "Load
  // more" button. The Nostr comments feed sits below this list, so a button
  // (not infinite scroll) keeps it at a stable, reachable position on mobile —
  // which is also why the step is bigger than the opening count: /api/feed
  // serves up to PI's full 1000 items, and 10 at a time is a hundred presses
  // to reach the bottom of an archive show.
  const [visibleCount, setVisibleCount] = useState(10);
  // The words of the box over the list (`<ListSearch>`), and its `keep`.
  const [words, setWords] = useState('');
  const keepSearchRef = useRef<() => void>(() => {});
  /**
   * Playlist paging state. A `musicL` feed publishes no `<item>` elements, so
   * its rows are RESOLVED one Podcast Index lookup at a time and "load more" is
   * a real request rather than the pure reveal above.
   *
   * `nextOffset` comes from the server and is used verbatim — see
   * `loadPlaylistPage`. Deriving it here from `episodes.length` would skip
   * tracks the moment the server's dedupe or ref cap removed any.
   */
  const [playlist, setPlaylist] = useState<PlaylistMeta | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState(false);
  // Automatic retries the run-up prefetch has spent on the current failure
  // (`PLAYLIST_PREFETCH_RETRY_MS`). Reset by a page that lands and by a new show.
  const prefetchRetriesRef = useRef(0);
  // Pages after page 0 that have landed for the current show: the first
  // `PLAYLIST_FAST_PAGES` of them are asked for with no wait.
  const restPagesRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Consecutive-miss counters for the two-misses-before-ended rule in
  // applyLiveStatuses — keyed per feedId so a stale count from the previous
  // show can't end an item on this one's very first poll.
  const liveMissesRef = useRef<Record<string, number>>({});
  const play = useApp((s) => s.play);
  const togglePlay = useApp((s) => s.togglePlay);
  const requestSeek = useApp((s) => s.requestSeek);
  const isPlaying = useApp((s) => s.isPlaying);
  const current = useApp((s) => s.current);
  const openEpisode = useApp((s) => s.openEpisode);
  const setEpisodeQueue = useApp((s) => s.setEpisodeQueue);
  const syncSelectedPodcast = useApp((s) => s.syncSelectedPodcast);

  useEffect(() => {
    setValueOpen(false);
    setVisibleCount(10);
    // All three reset together with `visibleCount`: a total carried over from
    // the previous show would render a "load more" for tracks this one doesn't
    // have, and a stale `loadingMore` would leave the button dead.
    setPlaylist(null);
    setLoadingMore(false);
    setPageError(false);
    prefetchRetriesRef.current = 0;
    restPagesRef.current = 0;
    liveMissesRef.current = {};
    // setLoading(false) matters on this branch: it returns before the fetch
    // below, so a `loading` left true by a PREVIOUS run was never cleared and
    // the render — which checks `loading` first — sat on "loading episodes…"
    // forever. Reachable whenever a favorite hasn't resolved an id yet, which
    // is exactly the state a slow or failed metadata fetch leaves behind.
    if (!feedId) { setData({ podcast: null, episodes: [] }); setLoading(false); setLoadError(false); return; }
    setLoading(true);
    // The generation guard is a CORRECTNESS gate, not a perf one. Switching
    // shows quickly can land A's response after B's, and the handler below
    // writes `episodeQueue` — the array <TransportControls> computes prev/next
    // from and playNext() traverses. A late response therefore repointed the
    // transport at the previous show while this one was on screen.
    //
    // The `.catch` is the other half. `.finally` does NOT handle rejection, so
    // an offline fetch, a 5xx serving an HTML body, or any r.json() parse
    // failure was an unhandled promise rejection: loading cleared, data stayed
    // empty, and the page rendered `not found`.
    const gen = ++feedGenRef.current;
    setLoadError(false);
    setGone(null);
    // `loadFeed` rather than a bare fetch, and it also owns the URL: a preview
    // (not-in-PI) feed loads by URL because its synthetic id cannot be resolved
    // server-side, and a PI feed by numeric id. It coalesces a request already
    // in flight for the same feed — which on a cold `?podcast=…&episode=…` deep
    // link is exactly what is happening, because `<HomePage>` puts the show in
    // the store first and this list mounts while `loadEpisodeFromFeed` is still
    // downloading the very same body. Nothing is cached past the promise
    // settling, so the retry button below still re-fetches.
    // Page 0 of a playlist, applied exactly as a feed response would be.
    const applyFirstPage = (p: PlaylistResponse, podcast: Podcast) => {
      const eps = Array.isArray(p.episodes) ? p.episodes : [];
      setData({ podcast, episodes: eps, truncated: false });
      // No setEpisodeQueue here — one effect derives it from the DISPLAY order,
      // because the order can also change without a load (the toggle).
      syncSelectedPodcast(podcast);
      setPlaylist({
        feedUrl: podcast.url ?? '',
        nextOffset: p.nextOffset ?? null,
        total: p.total ?? eps.length,
        notFound: p.notFound ?? 0,
        couldNotAsk: p.couldNotAsk ?? 0,
        sourceShow: p.sourceShow ?? null,
        playGroups: p.playGroups,
      });
    };

    (async () => {
      try {
        if (playlistUrl) {
          const p = await loadPlaylistPage({ feedUrl: playlistUrl });
          if (gen !== feedGenRef.current) return;
          if (!p?.podcast) { if (p?.gone) setGone(PLAYLIST_GONE_TEXT); else setLoadError(true); return; }
          applyFirstPage(p, p.podcast);
          return;
        }
        const d = await loadFeed(feedUrl ? { feedUrl } : { feedId });
        if (gen !== feedGenRef.current) return;
        // An `{ error }` body parses fine and would otherwise put `undefined`
        // into the store as the episode queue.
        const episodes = Array.isArray(d?.episodes) ? d.episodes : [];
        if (!d?.podcast) { setLoadError(true); return; }
        // A musicL feed answering with no rows is NOT an empty show — its
        // tracks are channel-level `<podcast:remoteItem>` entries, which
        // /api/feed does not resolve. `/api/feed?id=` backfills `medium` from
        // the RSS channel parse, so this is reached even when Podcast Index
        // (which does not reliably index the tag) gave us nothing to go on.
        // `episodes.length` is part of the test on purpose: a hybrid feed that
        // declares musicL and ALSO publishes real items keeps its items.
        //
        // A feed that its owner deleted is asked about under ANY medium: Podcast Index
        // keeps a record of it, often as `podcast` and with no title, and a link or a
        // favorite by guid opens that record. It drew a page with no name and no rows.
        // Not for a publisher feed: it never has episodes, and would wait for nothing.
        if (!episodes.length && d.podcast.url && d.podcast.medium !== 'publisher') {
          const isList = isPlaylistMedium(d.podcast);
          // For a show with no episodes it is only a question: no answer changes nothing.
          const p = await loadPlaylistPage({ feedUrl: d.podcast.url }).catch((e) => { if (isList) throw e; return null; });
          if (gen !== feedGenRef.current) return;
          if (isList && p?.podcast) { applyFirstPage(p, p.podcast); return; }
          if (p?.gone) { setGone(isList ? PLAYLIST_GONE_TEXT : FEED_GONE_TEXT); return; }
        }
        setData({ podcast: d.podcast, episodes, truncated: !!d.truncated });
        // The queue is derived from the DISPLAY order by an effect below, not
        // written here: the order can change without a load (the toggle), and
        // two writers would let the two disagree.
        // Push the RSS-enriched podcast (funding/medium/podroll) back into the
        // store so the episode detail view — which reads selectedPodcast — shows
        // the SUPPORT link the show page gets. No-op if it's a different show.
        syncSelectedPodcast(d.podcast);
      } catch {
        if (gen === feedGenRef.current) setLoadError(true);
      } finally {
        if (gen === feedGenRef.current) setLoading(false);
      }
    })();
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      containerRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    }
    // `reloadKey` is what the retry button below bumps — it re-runs this effect
    // without needing the feed to change.
  }, [feedId, feedUrl, playlistUrl, reloadKey, syncSelectedPodcast]);

  // Above the early returns — hook order has to stay stable, and the hook
  // itself no-ops (returns nulls) while the podcast is still null.
  const { button: streamButton, dialog: streamDialog } = useStreamPanel(
    data.podcast,
    hasValueRecipients(data.podcast?.value),
    useMemo(() => noMusicIn(data.podcast, data.episodes), [data.podcast, data.episodes]),
  );

  // A live item's status is fixed at load time otherwise: /api/feed is fetched
  // once per feedId and nothing asks again. Polls only while this feed has a
  // live item on screen, and patches liveStatus/liveStartTime in place —
  // `syncSelectedPodcast` is deliberately NOT re-fired, so playback is
  // undisturbed.
  //
  // `episodeQueue` IS re-derived now, because it hangs off `data.episodes`
  // rather than being written here (see the effect below). That is harmless
  // where re-running `syncSelectedPodcast` would not be: the patch keeps every
  // episode id, and `playNext`/`<TransportControls>` locate the current track by
  // `findIndex` on id rather than by a stored index, so a fresh array with the
  // same ids costs one re-render and changes nothing about where ⏭ goes.
  const hasLiveItem = data.episodes.some((e) => !!e.liveStatus && e.liveStatus !== 'ended');
  useLiveStatusPoll(feedId, hasLiveItem, (items) => {
    // Plain read of `data` (not a setData updater): useLiveStatusPoll refreshes
    // its callback ref on every render, so this closure is always the latest by
    // the time a poll actually fires — and computing the ref mutation outside
    // setState avoids double-counting misses under React 18 Strict Mode's
    // double-invoke of updater functions.
    const { episodes, misses } = applyLiveStatuses(data.episodes, items, liveMissesRef.current);
    liveMissesRef.current = misses;
    if (episodes !== data.episodes) setData((prev) => ({ ...prev, episodes }));
  });

  /**
   * Which way round this show's list runs, and the key it is remembered under.
   *
   * Seeded in an EFFECT rather than a `useState` lazy initializer. This
   * component reaches routes that are server-rendered, and reading storage
   * during the first render is the module-scope-vs-server mismatch
   * `<FavoritesPage>`'s `mounted` gate exists for — React 19 throws the subtree
   * away and rebuilds it. An effect is the cheaper form of that gate: the first
   * render is deterministic and the stored value lands on the next commit.
   *
   * Keyed on the SHOW, so opening a second show does not inherit the first
   * one's order — and the `false` in the else branch is what makes that true
   * rather than leaving the previous show's flag standing.
   */
  const [oldestFirst, setOldestFirst] = useState(false);
  const showKey = data.podcast ? showStorageKey(data.podcast) : '';
  useEffect(() => {
    setOldestFirst(showKey ? storage.episodeOrder.getShow(showKey) === 'oldest' : false);
  }, [showKey]);

  /**
   * The list as it is DISPLAYED — and the array everything downstream reads.
   *
   * **Only the non-live tail reverses.** `/api/feed` sorts in three tiers: live,
   * then pending, then the feed's own order (date desc, or disc/track asc on an
   * album). A whole-array `.reverse()` would drop a live broadcast to the bottom
   * of the page and put the "Live & upcoming" heading under the episodes it
   * introduces, because those dividers are computed from adjacency in the
   * rendered slice. A live show is the most time-sensitive thing this list can
   * hold; the order toggle is about the archive behind it.
   *
   * **Never a playlist.** Its pages are FETCHED, so the array here is a prefix
   * of the real list and reversing it would both misrepresent the list and make
   * "load more" append into the middle. The control is hidden there, and this
   * re-checks rather than trusting that — a flag left over from the previous
   * show would otherwise reverse the first playlist opened after it.
   *
   * Memoized because it feeds `setEpisodeQueue` below: a fresh array every
   * render would rewrite the store every render.
   */
  const orderedEpisodes = useMemo(() => {
    const eps = data.episodes;
    if (!oldestFirst || !data.podcast || isPlaylistMedium(data.podcast)) return eps;
    const live = eps.filter((e) => !!e.liveStatus);
    const rest = eps.filter((e) => !e.liveStatus);
    // `[...x].reverse()`, never an in-place reverse: `data.episodes` is state.
    return [...live, ...[...rest].reverse()];
  }, [data.episodes, data.podcast, oldestFirst]);

  /**
   * `episodeQueue` follows the DISPLAY, so ⏭ always means "the row below".
   *
   * One effect rather than a write at each of the three places `data.episodes`
   * is set, because the order can change after any of them — flipping the
   * toggle is not a load. Deriving it here means the queue cannot disagree with
   * the screen, which is the whole property: reversed, episode 1 is at the top,
   * and a queue still in feed order would leave ⏭ with nowhere to go from it.
   *
   * The generation guard the loaders carry is still what protects this: it
   * gates `setData`, and this only ever reflects whatever `data` settled on.
   */
  // `complete` is false while a playlist has pages left: REPEAT must not wrap
  // a prefix (docs/ui.md, "The playlist shuffle and repeat").
  const queueComplete = !playlist || playlist.nextOffset == null;
  useEffect(() => {
    setEpisodeQueue(orderedEpisodes, data.podcast, queueComplete);
  }, [orderedEpisodes, data.podcast, queueComplete, setEpisodeQueue]);

  /**
   * Load the REST of a playlist as soon as it is open — no LOAD MORE press.
   *
   * A `musicL` playlist is resolved a page at a time (one Podcast Index lookup
   * per track, `/api/playlist`), so the page used to stop at 50 rows behind a
   * button, and only the PLAYING track coming near the end fetched the next
   * page. Chad opened a 160-track list and had to press it (2026-12-10). Now
   * every page is fetched in turn while the list is on screen, and the rows
   * fill in as each page lands: the first `PLAYLIST_FAST_PAGES` back to back,
   * then one every `PLAYLIST_PAGE_GAP_MS`, under the route's 30 a minute per
   * IP. Pages run one at a time, never in parallel, so the server's PI fan-out
   * per moment is what one page always cost; the CDN `s-maxage` on each page
   * makes the next viewer's copy free.
   *
   * It also keeps a listener from running out of PAGE: the queue is the loaded
   * rows, and REPEAT waits for `queueComplete`.
   *
   * `loadingMore` is what stops it repeating: `loadNextPage` sets it
   * synchronously, so the re-renders between the request and the response bail
   * here.
   *
   * **A FAILED page is not retried at once.** A failure clears `loadingMore`
   * too, so with that gate alone the effect re-armed on the same render and
   * asked again, and again — a tight loop against a route that was already
   * failing. `pageError` waits instead, `PLAYLIST_PREFETCH_RETRY_MS` apart, and
   * then every 5 minutes. ↻ RETRY still asks at once.
   */
  useEffect(() => {
    if (!playlist || playlist.nextOffset == null || loadingMore) return;
    const delay = pageError
      ? PLAYLIST_PREFETCH_RETRY_MS[Math.min(prefetchRetriesRef.current, PLAYLIST_PREFETCH_RETRY_MS.length - 1)]
      : restPagesRef.current < PLAYLIST_FAST_PAGES ? 0 : PLAYLIST_PAGE_GAP_MS;
    if (delay === 0) { loadNextPage(); return; }
    const timer = setTimeout(() => {
      if (pageError) prefetchRetriesRef.current += 1;
      loadNextPage();
    }, delay);
    return () => clearTimeout(timer);
    // `loadNextPage` is a function declaration and so is new on every render;
    // listing it would run this effect every render for no gain. Everything it
    // reads is in the list below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlist, loadingMore, pageError]);

  /**
   * What the search box leaves, in the order of the display. ONLY WHAT IS DRAWN reads it: the
   * queue effect above, ⤮, the downloads and the header's ▶ keep `orderedEpisodes`, so after a
   * found song comes the next one of the show or the playlist.
   *
   * A playlist's row is also found by its album and its artist. A row from the database has both
   * in `searchText`; one from Podcast Index has its album, and the artist where this device
   * knows the album (never a request). On one show or album those texts are the same on every
   * row, so there only the title counts.
   */
  const foundEpisodes = useMemo(() => {
    if (!words) return orderedEpisodes;
    if (!data.podcast || !isPlaylistMedium(data.podcast)) return orderedEpisodes.filter((e) => filterFinds(words, e.title));
    return orderedEpisodes.filter((e) => {
      const album = e.searchText || !e.podcastGuid ? null : cachedPodcastByGuid(e.podcastGuid);
      return filterFinds(words, e.title, e.feedTitle, e.searchText, album?.author);
    });
  }, [orderedEpisodes, words, data.podcast]);

  function toggleOrder() {
    const next = !oldestFirst;
    setOldestFirst(next);
    if (showKey) storage.episodeOrder.setShow(showKey, next);
    // Same reason <FavoritesPage>'s reveal reset includes its sort: after a
    // flip, "revealed 200" names a different 200, and re-mounting that many
    // covers against arbitrary third-party artwork is the byte cost the pager
    // exists to bound.
    setVisibleCount(10);
  }

  // The show's listener clips (alpha only): ONE list for the Clips section and the
  // rows' ✂ marks. Music and playlists ask nothing (`clipFeedGuidFor`).
  const showClips = useShowClips(data.podcast);
  const clipCounts = useMemo(() => clipCountsByItem(showClips), [showClips]);

  // The maker of a community playlist, for ⋯ › MUTE MAKER; null on any show.
  const maker = playlistAuthor(data.podcast);
  const makerBlocked = useBlocked(maker?.pubkey);

  if (!feedId) {
    return (
      <div ref={containerRef} className={`${VIEW_TOP} text-muted text-sm py-12 text-center px-4 border border-dashed border-bone/15`}>
        <span className="lg:hidden">select a podcast above to see episodes</span>
        <span className="hidden lg:inline">select a podcast on the left to see episodes</span>
      </div>
    );
  }
  if (loading) return <div ref={containerRef} className={`${VIEW_TOP} text-muted text-sm py-8`}>loading episodes…</div>;
  if (gone) return <div ref={containerRef} className={`${VIEW_TOP} text-muted text-sm py-8`} role="status" data-testid="playlist-gone">{gone}</div>;
  // A dropped connection is not the same answer as "this show doesn't exist",
  // and telling a user the second when the first happened sends them looking
  // for a problem that isn't there.
  if (loadError) {
    return (
      <div ref={containerRef} className={`${VIEW_TOP} text-sm py-8 flex flex-wrap items-center gap-3`}>
        <span className="text-muted">couldn&apos;t load this show — check your connection</span>
        <button type="button" className="btn-ghost" onClick={() => setReloadKey((k) => k + 1)}>
          ↻ retry
        </button>
      </div>
    );
  }
  if (!data.podcast) return <div ref={containerRef} className={`${VIEW_TOP} text-muted text-sm py-8`}>not found</div>;

  if (maker && makerBlocked) {
    return (
      <div ref={containerRef} className={`${VIEW_TOP} py-4`}>
        <BlockedNotice pubkey={maker.pubkey} who="MAKER">You muted the person who made this playlist.</BlockedNotice>
      </div>
    );
  }

  const showHasValue = hasValueRecipients(data.podcast.value);
  // The header's pay action: BOOST, or a hosted playlist's ZAP (see the cluster).
  const showPays = showHasValue || !!playlistMaker(data.podcast);

  // A playlist row reaches the page with no payee, because only its own album feed
  // names one and a page spans dozens of them (app/api/playlist/route.ts). The
  // press reads that feed, then opens the modal on what it said.
  async function boostRow(e: Episode) {
    const press = ++boostPressRef.current;
    if (hasValueRecipients(e.value)) { setBoostTrack(e); return; }
    const gen = feedGenRef.current;
    setRowValue((prev) => ({ ...prev, [e.id]: 'reading' }));
    const answer = await loadItemValue(e, data.podcast);
    // The list moved to another show: this answer belongs to nothing on screen.
    if (gen !== feedGenRef.current) return;
    if (!answer.read) {
      setRowValue((prev) => ({ ...prev, [e.id]: 'unread' }));
      return;
    }
    // The read row REPLACES this one, and a later tap plays it with its value
    // already read, so `<Player>` asks no feed: keep the video rendition the
    // same read found, or that tap never offers 📺 Video.
    const read: Episode = withAlternatesIfAbsent(
      { ...e, value: answer.value, valueTimeSplits: answer.valueTimeSplits },
      answer.alternateEnclosures,
    );
    setData((prev) => ({
      ...prev,
      episodes: prev.episodes.map((row) => (row.id === e.id ? read : row)),
    }));
    if (hasValueRecipients(answer.value)) {
      setRowValue((prev) => { const rest = { ...prev }; delete rest[e.id]; return rest; });
      if (press === boostPressRef.current) setBoostTrack(read);
    } else {
      setRowValue((prev) => ({ ...prev, [e.id]: 'none' }));
    }
  }
  const isMusic = isMusicMedium(data.podcast);
  const isPlaylist = isPlaylistMedium(data.podcast);
  // The feed of the album's ARTIST. A playlist's channel is the curator's, so it has none.
  const artistFeed = isMusic && !isPlaylist ? data.podcast.publisherFeed : undefined;
  const author = authorLine(data.podcast.title, data.podcast.author);
  // A row here is a TRACK on both, so it plays on tap and the header cover is a
  // play button. `isMusic` alone keeps the two things a playlist must NOT do:
  // render every row at once, and sort by track number.
  const asTracks = playsAsTracks(data.podcast);

  /**
   * Fetch the next page of a playlist and APPEND it.
   *
   * The generation counter is read at press time and re-checked on resolve, for
   * the same reason the load effect gives: this writes `episodeQueue`, the array
   * `<TransportControls>` and `playNext` walk, so a response that lands after
   * the user has moved to another show must not be applied.
   *
   * `setData` gets the MERGED array, never the page — the queue is derived from
   * it, and a queue holding only the newest page would strand a listener who is
   * playing a track from an earlier one, with ⏭ doing nothing.
   */
  function loadNextPage() {
    if (!playlist || playlist.nextOffset == null || loadingMore) return;
    const gen = feedGenRef.current;
    const offset = playlist.nextOffset;
    setLoadingMore(true);
    setPageError(false);
    loadPlaylistPage({ feedUrl: playlist.feedUrl, offset, limit: PLAYLIST_REST_PAGE_LIMIT })
      .then((p) => {
        if (gen !== feedGenRef.current) return;
        const page = Array.isArray(p?.episodes) ? p.episodes : [];
        if (!p?.podcast) { setPageError(true); return; }
        prefetchRetriesRef.current = 0;
        restPagesRef.current += 1;
        // An updater so `merged` is computed off the freshest `prev` rather
        // than off a closure captured at click time. It no longer writes the
        // queue from in here — that is derived from `data` — which also removes
        // the Strict-Mode question the write used to have to answer.
        setData((prev) => ({ ...prev, episodes: [...prev.episodes, ...page] }));
        setPlaylist((prev) => (prev ? {
          ...prev,
          nextOffset: p.nextOffset ?? null,
          total: p.total ?? prev.total,
          notFound: prev.notFound + (p.notFound ?? 0),
          couldNotAsk: prev.couldNotAsk + (p.couldNotAsk ?? 0),
        } : prev));
      })
      .catch(() => { if (gen === feedGenRef.current) setPageError(true); })
      .finally(() => { if (gen === feedGenRef.current) setLoadingMore(false); });
  }
  // First non-pending track IN DISPLAY ORDER — normally track 1 of an album,
  // and the last track when the list is reversed, because the header's ▶ has to
  // start where the list starts or the button contradicts the rows under it. An
  // unresolved playlist placeholder has no enclosure, so it can never be the
  // thing that button starts.
  const firstPlayable = firstPlayableTrack(orderedEpisodes);
  // The header's ▶ ALWAYS starts the list over: `firstPlayable`, from 0:00, in
  // the list's order. A playlist since #652 (Chad, 2026-11-22, after a reload
  // brought back track 13 and ▶ resumed it), an album since the same day
  // ("album-over: yes"). It never pauses, so it never draws ❚❚: pause is the
  // mini player's. `play()` ends a shuffle; ⤮ starts a new one. When the first
  // row is already in the player, `play()` loads nothing, so the press seeks to
  // 0 too (`coverStartSeeks`, `check:queue`). `/demu`'s album covers, in a LIST
  // of albums, keep their pause and resume (`albumHoldsCurrent`).
  const coverLabel = isPlaylist ? 'Play playlist from the start' : 'Play album from the start';
  // Music feeds show the whole album (track order); other shows paginate 10 at a
  // time. A PLAYLIST renders everything it has fetched, because on that path the
  // fetch IS the page — a second reveal axis on top would make one new track
  // cost two presses.
  // Slices the ORDERED array, never the raw one: slicing first and reversing
  // after would show the last ten of the first ten.
  // A playlist is paged by FETCH, so the array here is a prefix of the real
  // list; one row has no order to choose. Both are "no choice, no control".
  const canReverse = !isPlaylist && orderedEpisodes.filter((e) => !e.liveStatus).length > 1;
  const visibleEpisodes = isMusic || isPlaylist
    ? foundEpisodes
    : foundEpisodes.slice(0, words ? Math.max(visibleCount, PAGE_SIZE) : visibleCount);
  const remaining = foundEpisodes.length - visibleEpisodes.length;
  const listOf = isPlaylist ? 'playlist' : isMusic ? 'album' : 'show';
  const oneOrNone = !!words && foundEpisodes.length < 2;
  const pagesToCome = !!playlist && playlist.nextOffset != null;
  // Said only about a list that was READ: not while a playlist has a page to come
  // or its tracks could not be asked for, and never about an artist's feed, which
  // lists albums.
  const emptyFeed = orderedEpisodes.length === 0 && data.podcast.medium !== 'publisher'
    && (playlist ? playlist.nextOffset == null : !isPlaylistMedium(data.podcast));

  return (
    // With words in the box: room to scroll it to the top of a phone, however few are found.
    <div ref={containerRef} className={`${VIEW_TOP} ${words ? 'max-sm:min-h-[200dvh]' : ''}`}>
      {/* NOT sticky on phones. Pinned, this header plus the app header held 282px
          of an 844px viewport — a third of the screen — and tracks scrolled
          underneath the album art, reading as three stacked layers fighting each
          other. It earns its keep on desktop, where it's ~156px of 900+ and the
          tracklist is long; on a phone it just eats the content.
          It pins under `<BackBand>` (the pinned "← back to …", which pins
          under the app header), so its `top` adds `--back-row-h`.
          `top-` MUST stay sm:-prefixed: `top` on a *relative* element offsets it
          rather than pinning it, so an unprefixed value would shove the whole
          header a header's-height down the page.
          `gap-x-4` keeps the original 16px cover-to-text gap; `gap-y-3`
          reproduces the `mt-3` that came OFF the action cluster when it was
          hoisted out of the text column below.
          SOLID `bg-ink` like <AppHeader>, which it pins under from sm:: the
          tracks that scroll under a 90% bar showed through it, blurred
          (2026-12-05).
          `z-[5]`: over the rows, UNDER the band's `z-10`. Both were `z-10`, and
          the later element wins a tie, so on a phone, where this header
          scrolls, it covered the back button (Chad, 2026-12-21). */}
      <header className="relative sm:sticky sm:top-[calc(var(--app-header-h)+var(--back-row-h))] z-[5] bg-ink -mx-4 px-4 flex flex-wrap items-start gap-x-4 gap-y-3 pb-4 border-b border-bone/15">
        {asTracks && firstPlayable ? (
          <button
            type="button"
            onClick={() => {
              if (!data.podcast) return;
              // Read in the press, not the render: the seek must follow what
              // the player holds NOW. Inside the press, as before: iOS ties
              // `play()` to the gesture.
              const seek = coverStartSeeks(firstPlayable, useApp.getState().current);
              play(firstPlayable, data.podcast, 0);
              if (seek) requestSeek(0);
            }}
            className="group relative w-20 h-20 lg:w-28 lg:h-28 flex-shrink-0"
            title={coverLabel}
            aria-label={coverLabel}
          >
            <PodcastCover
              image={data.podcast.image}
              artwork={data.podcast.artwork}
              title={data.podcast.title}
              seed={data.podcast.podcastGuid ?? String(data.podcast.id)}
              fallbackSrc={playlistCoverFallback(data.podcast)}
              className="w-full h-full border border-bone/20 group-hover:border-bolt text-3xl"
            />
            <div
              className="absolute inset-0 grid place-items-center bg-ink/45 transition pointer-events-none text-2xl text-bone group-hover:text-bolt group-hover:bg-ink/55"
            >
              ▶
            </div>
          </button>
        ) : (
          <PodcastCover
            image={data.podcast.image}
            artwork={data.podcast.artwork}
            title={data.podcast.title}
            seed={data.podcast.podcastGuid ?? String(data.podcast.id)}
            fallbackSrc={playlistCoverFallback(data.podcast)}
            className="w-20 h-20 lg:w-28 lg:h-28 border border-bone/20 flex-shrink-0 text-3xl"
          />
        )}
        {/* 7.5rem: at 200% text the cover left 134px beside it, three letters a line.
            Under that width the title goes below the cover. */}
        <div className="min-w-[min(100%,7.5rem)] flex-1">
          {/* text-lg on phones is sized to the COLUMN, not chosen for looks: the
              cover eats 80px + a 16px gap, leaving ~244px, and one long word
              ("Deprogramming") plus its article overflows that at text-xl and
              above — which orphaned "The" on its own line and pushed the rest
              past the clamp, ellipsizing an ordinary album title. The clamp
              bounds a STICKY header, so it has to stay, but at this size three
              lines hold ~60 characters before anything is lost. */}
          {artistFeed && data.podcast.author?.trim() && !author ? (
            // A record named after its artist prints no author line
            // (`authorLine`), so the title, which IS the name, is the link.
            // The clamp sits on the link: on the <h2> it would cut the focus ring.
            <h2 className="font-display text-lg sm:text-3xl leading-tight font-semibold">
              <ArtistNameLink feedUrl={artistFeed.feedUrl} name={data.podcast.title} className="w-fit py-0.5 -my-0.5 line-clamp-3 sm:line-clamp-none" />
            </h2>
          ) : (
            <h2 className="font-display text-lg sm:text-3xl leading-tight font-semibold break-words line-clamp-3 sm:line-clamp-none">
              {data.podcast.title}
            </h2>
          )}
          {author && (
            <p className="text-sm text-muted mt-1">
              {artistFeed ? <ArtistNameLink feedUrl={artistFeed.feedUrl} name={author} className="inline-block py-1 -my-1" /> : author}
            </p>
          )}
          {/* ♡ ARTIST — follow the album's artist for Music › Following,
              on this device only (see <ArtistFollowChip>). Under the artist's
              name, not in the tile row below: that row is measured tight at
              390px. Albums only — a playlist's channel is the curator's. */}
          {artistFeed && (
            <div className="mt-1.5">
              <ArtistFollowChip
                feedGuid={artistFeed.feedGuid}
                feedUrl={artistFeed.feedUrl}
                artistName={data.podcast.author}
              />
            </div>
          )}
          {/* Both stamps share one wrapper. They are `inline-flex` and each used
              to carry its own `mt-2`, so a preview feed that ALSO has a value
              block rendered them separated by nothing but a JSX whitespace node
              — which collides at 326px. */}
          {(data.podcast.isPreview || data.podcast.value) && (
            <div className="flex flex-wrap items-center gap-2 mt-2">
              {data.podcast.isPreview && (isNostrPlaylistRef(data.podcast.url) ? (
                // A Nostr-only playlist has no feed at all (lib/nostr/playlists.ts),
                // so "not in PI · preview" would read as a feed still on its way.
                data.podcast.nostrCopyOf ? (
                  <span className="stamp text-nostr border-nostr/40" title="The Nostr copy of a playlist that also has an RSS feed.">
                    NOSTR COPY
                  </span>
                ) : (
                  <span className="stamp text-nostr border-nostr/40" title="This playlist lives only on Nostr relays. It has no RSS feed.">
                    NOSTR ONLY
                  </span>
                )
              ) : (
                <span
                  className="stamp text-muted border-muted/40"
                  title="This feed isn't in Podcast Index — parsed directly from RSS for preview"
                >
                  NOT IN PI · PREVIEW
                </span>
              ))}
              {data.podcast.value && (
                <button
                  type="button"
                  onClick={() => setValueOpen((v) => !v)}
                  // `min-h-6`: 24px (WCAG 2.5.8); it was 21 (UI review, 2026-12-08).
                  // Not 44: on an album it sits 8px under ♡ ARTIST and 12px over
                  // BOOST, so a larger hit area would take a strip of each.
                  className="stamp min-h-6 text-bolt border-bolt/60 hover:bg-bolt/10 transition cursor-pointer"
                  aria-expanded={valueOpen}
                  title={valueOpen ? 'Hide split details' : 'Show split details'}
                >
                  ⚡ {data.podcast.value.recipients?.length ?? 0} recipient{data.podcast.value.recipients?.length === 1 ? '' : 's'}
                  <span className="ml-1">{valueOpen ? '▾' : '▸'}</span>
                </button>
              )}
            </div>
          )}
        </div>
        {/* A `basis-full` SIBLING of the text column, not a child of it. DOM
            nesting can't be responsive, and nested under the author line this
            cluster is capped at ~230px on a 390px screen — which stacks the
            controls one-per-line into a ragged column. As a basis-full sibling
            it claims the header's whole width at every breakpoint (the header
            is `flex-wrap` for exactly this).

            ONE PRIMARY AND ONE ⋯, the same shape as the episode page. This was
            five controls at three sizes wrapping unpredictably at 390px, with
            BOOST — the one that moves money — sitting last and looking like the
            others; then a full-width BOOST over a row of up to five `.tile`s,
            and the rule here was that all of them stay and none hides behind a
            menu. On 2026-12-05 Chad asked to try the episode page with only
            PLAY and BOOST in sight and every other action behind the ⋯ ("to
            see if that simplified version looks better"), and this header
            follows it so the two pages read as one design. A TRIAL on ui-batch
            (docs/ui.md); the tile row is in git history.

            The first column holds the page's PAY action: BOOST on a value show,
            or ZAP on a playlist this site hosts (its feed has no value block,
            so never both). ZAP stays OUT of the menu for a second reason: it
            renders its zap dialog inside its own tile, and a tile in the menu
            unmounts with the menu, so a press inside that dialog would close it
            mid-payment (`ActionsMenu`). With neither, the cluster is the ⋯
            alone, and it sits BESIDE the title instead of under it: a row
            that held only the ⋯ cost the header 56px for one button
            (measured at 390px, 2026-12-05). `playlistMaker` is the ZAP's own
            gate, read the same way. ZAP can still come to NOTHING after the
            profile read (no address, or the maker is the viewer: Chad on his
            own playlists), and then the empty column hides and the cluster
            shrinks to the ⋯ by CSS (`:has`), the same place as with neither. */}
        {/* From lg: the cluster stops being `basis-full` and sits BESIDE the
            title, 26rem wide. The header is sticky from sm:, so its height is
            screen the tracklist cannot use. */}
        <div className={showPays
          ? 'basis-full lg:basis-[26rem] lg:flex-none lg:self-center grid grid-cols-[minmax(0,1fr)_3rem] gap-2 has-[>div:empty]:basis-auto has-[>div:empty]:flex-none has-[>div:empty]:grid-cols-[3rem] lg:has-[>div:empty]:basis-auto'
          : 'flex-none'}
        >
          {showPays && (<div className="min-w-0 flex flex-col gap-2 empty:hidden">
            {showHasValue && (
              <button
                onClick={() => { boostPressRef.current++; setShowBoostOpen(true); }}
                className="btn-bolt h-11 w-full"
                title="Boost the show"
              >
                <BoltIcon /> BOOST
              </button>
            )}
            {/* ⚡ ZAP the maker of a playlist this site hosts; nothing on any
                other show (`playlistMaker`). */}
            <PlaylistZapButton podcast={data.podcast} />
          </div>)}
          {/* Not "More actions for …" nor "Actions for …": those prefixes name
              an episode ROW's ⋯ and its menu, and the e2e scripts find rows by
              them. */}
          <ActionsMenu
            label="More for this show"
            menuLabel="This show's actions"
            resetKey={data.podcast.id}
            tiles={(
              <>
                <FavHeart podcast={data.podcast} size="tile" />
                <ShareButton podcast={data.podcast} />
                <CopyRssButton podcast={data.podcast} />
                <SupportButton podcast={data.podcast} />
                {/* `cloneElement` to restyle rather than a prop on
                    `useStreamPanel`: the hook lives in streaming-settings.tsx, a
                    money-path file, and this is a class name. The button's
                    handler, aria-expanded and title are untouched. Same move the
                    episode page makes, for the same reason. Its dialog is
                    `{streamDialog}` below, outside the menu. */}
                {streamButton && cloneElement(
                  streamButton,
                  { className: 'tile' },
                  <span aria-hidden className="text-lg leading-none">≋</span>,
                  'STREAM',
                )}
                {maker && (
                  <BlockButton pubkey={maker.pubkey} name={data.podcast.author || 'this playlist’s maker'} className="tile">
                    <span aria-hidden className="text-lg leading-none">⊖</span>
                    MUTE MAKER
                  </BlockButton>
                )}
              </>
            )}
          />
        </div>
      </header>
      {/* Portalled by <ModalShell>; rendered bare, see `useStreamPanel`. */}
      {streamDialog}
      {valueOpen && data.podcast.value && (
        <ValueBlockDetails value={data.podcast.value} />
      )}
      {/* Over the row of actions: while words are in the box that row goes away (but for the
          order), because ⤮ and DOWNLOAD take the whole list and stood over the few rows found. */}
      <ListSearch
        path={OPEN_LIST}
        total={playlist ? playlist.total : orderedEpisodes.length}
        what={asTracks || isPlaylist ? 'tracks' : 'episodes'}
        label={`Search this ${listOf}`}
        finds={isPlaylist ? 'Finds a title, an album or an artist.' : 'Finds a title.'}
        words={words}
        onWords={setWords}
        keepRef={keepSearchRef}
        found={foundEpisodes.length}
        loading={pagesToCome ? (
          <>{pageError ? 'The rest did not load yet' : 'Still loading'}, {data.episodes.length.toLocaleString()} of {playlist.total.toLocaleString()} searched.</>
        ) : undefined}
        clear="scroll-mt-[calc(var(--app-header-h)+var(--back-row-h)+0.5rem)]"
        // From sm: this header is pinned too, and the box is in sight below it.
        rises="(pointer: coarse) and (max-width: 639px)"
      />
      {/* The order toggle, and the truncation warning that only exists when it
          is on.

          ABOVE the list rather than in the header cluster above it: that row is
          the show's actions (BOOST or ZAP and the ⋯ menu since the 2026-12-05
          trial), and the order is a way to read the LIST, not something to do
          with the show.

          Hidden on a playlist (its pages are fetched, so there is no full list
          to reverse) and on a list too short to have an order at all, which is
          <RailPicker>'s rule: no choice, no control. */}
      {canReverse && (
        // One found row, or none, has no order. The notice below stays: the search did not reach
        // the episodes that it names.
        <div className={`${oneOrNone && !(oldestFirst && data.truncated) ? 'hidden' : 'flex'} flex-wrap items-center gap-2 py-3`}>
          <Chip
            active={oldestFirst}
            onClick={toggleOrder}
            className={oneOrNone ? 'hidden' : 'hit-44'}
            title={oldestFirst ? 'Show newest first' : 'Show oldest first'}
          >
            {oldestFirst ? '↑ oldest first' : '↓ newest first'}
          </Chip>
          {/* DOWNLOAD ALBUM lives in THIS row, beside the order toggle, and not
              in the header's tile row above. That row is the show's actions and
              docs/ui.md measures it tight at 390px — a sixth tile means
              re-measuring the whole cluster. This is an action on the LIST, so
              it sits over the list. `canReverse` is true for any album of two
              tracks or more, which is exactly when this control renders.
              ⤮ SHUFFLE sits here for the same reason, and ahead of it: it
              plays, and DOWNLOAD only stores. A playlist has its own row
              below (`<PlaylistShuffleButton>`). */}
          {/* Out of sight, not unmounted, during a search: a download keeps its state. */}
          <div className={words ? 'hidden' : 'contents'}>
          {isMusic && !isPlaylist && data.podcast && (
            <AlbumShuffleButton episodes={orderedEpisodes} podcast={data.podcast} />
          )}
          {isMusic && !isPlaylist && data.podcast && (
            <AlbumDownload episodes={orderedEpisodes} podcast={data.podcast} />
          )}
          {/* `data.episodes`, never the ordered list: the songs go into a playlist
              in the album's own order, whatever the toggle shows. */}
          {isMusic && !isPlaylist && data.podcast && (
            <SaveAlbumButton episodes={data.episodes} podcast={data.podcast} truncated={data.truncated} />
          )}
          </div>
          {/* THE NOTICE MOVES, and that is the point rather than a nicety.
              Newest-first, a truncated feed simply ends early and the sentence
              belongs at the bottom, where the reader arrives at it. Reversed,
              the episodes we could not fetch are the ones BEFORE the first row —
              so the list opens on "the oldest we could reach" while looking
              exactly like episode 1, and the sentence explaining that would sit
              at the far end of a list nobody has scrolled. It is also ungated
              here: the bottom copy waits for every row to be revealed, which is
              the wrong moment for a claim the very first screen is making. */}
          {oldestFirst && data.truncated && (
            <p className="text-muted text-xs basis-full">
              This isn&apos;t the start of the show — it&apos;s longer than the app can load in
              one go, so the earliest episodes aren&apos;t here.
            </p>
          )}
        </div>
      )}
      {/* ⤮ SHUFFLE and ↻ REPEAT on a playlist (docs/ui.md, "The playlist
          shuffle and repeat"). Their own row: the album row above is gated on
          `canReverse`, which a playlist never is. */}
      {asTracks && isPlaylist && playlist && data.podcast && (
        <div className={`${words ? 'hidden' : 'flex'} flex-wrap items-center gap-2 py-3`} data-playlist-actions>
          <PlaylistShuffleButton
            episodes={orderedEpisodes}
            playlist={data.podcast}
            feedUrl={playlist.feedUrl}
            nextOffset={playlist.nextOffset}
            total={playlist.total}
          />
          <PlaylistRepeatButton playlist={data.podcast} />
          {/* After the two that play: DOWNLOAD only stores (the album row's
              order). docs/downloads.md, "Downloading a playlist". */}
          <PlaylistDownload
            episodes={orderedEpisodes}
            feedUrl={playlist.feedUrl}
            nextOffset={playlist.nextOffset}
            total={playlist.total}
          />
        </div>
      )}
      {emptyFeed && (
        <p data-no-episodes className="text-muted text-sm py-8">
          {asTracks || isPlaylist ? 'No tracks in this feed yet.' : 'No episodes in this feed yet.'}
        </p>
      )}
      <ul className="divide-y divide-bone/10">
        {visibleEpisodes.map((e, idx) => {
          // Two flags, because they answer different questions. `playing` is
          // identity — "is this row the current item" — and it drives the row
          // tint and keeps the artwork's control visible while paused.
          // `isThisPlaying` is the transport state, and only the glyph and the
          // labels may read it: an identity-only glyph draws ❚❚ over a paused
          // episode, which is the icon lying about what a press will do.
          // `isPlayingRow`, not `id`: a shuffled favorite carries an id its
          // album row does not, and the row stayed unlit while it played.
          const playing = !!current && isPlayingRow(e, current);
          const isThisPlaying = playing && isPlaying;
          const prev = idx > 0 ? visibleEpisodes[idx - 1] : null;
          const isFirstLive = !!e.liveStatus && (!prev || !prev.liveStatus);
          const isFirstRegular = !e.liveStatus && !!prev?.liveStatus;
          // A playlist's `<podcast:txt purpose="episode">` caption, rendered
          // once above the run of tracks it introduces. Derived from the SLICED
          // array like the two dividers above, and a plain comparison with the
          // previous row — which is what makes it survive "load more" appending
          // a page with no extra state.
          const groupHead = e.playlistGroup && e.playlistGroup !== prev?.playlistGroup
            ? e.playlistGroup : null;
          // A play-count-ordered playlist's `<podcast:txt purpose="playcount">`
          // run, the same way: a heading where the count changes. The track
          // total comes from the SERVER's whole-list count, never from the
          // rows loaded so far — the bottom run of the Greatest Hits list is
          // ~800 tracks and a page is 100.
          const playsHead = e.playlistPlays && e.playlistPlays !== prev?.playlistPlays
            ? e.playlistPlays : null;
          // Not over found rows: it counts the whole run.
          const playsTracks = playsHead && !words
            ? playlist?.playGroups?.find((g) => g.plays === playsHead)?.tracks : undefined;
          // What a press on the row itself does. Named because it now has TWO
          // mounts: the <li>'s tap area, and the real <button> around the title
          // block below. It was inline on the <li> alone, and that made the
          // `openEpisode` branch — the whole detail view, with the show notes,
          // chapters, transcript and discussion — reachable only with a
          // pointer. The artwork button beside it covers PLAY, so the gap was
          // invisible from the keyboard: the row appeared usable and simply
          // could not be opened.
          const openRow = () => {
            // Tracks carry little extra metadata, so a row tap just plays
            // the track rather than opening the episode detail view.
            // An unresolved playlist row has an EMPTY enclosure, so it must
            // do neither: playing it puts a dead track in the player, and
            // its detail page would be blank.
            if (e.unresolved) return;
            if (asTracks) {
              if (e.liveStatus === 'pending' || !data.podcast) return;
              // THE SAME BRANCH THE ARTWORK BUTTON USES, and the row must
              // not be the exception. `play()` on the current item sets
              // `positionSec: 0`, so on a STALLED track — the buffer-starved
              // case player.tsx's `stalledRef` branch exists for — the
              // reload it triggers reads that zero and restarts the song
              // from the top, while the artwork button two elements away
              // resumes where the listener was. One press, two behaviours,
              // on one row.
              if (playing) togglePlay();
              else play(e, data.podcast);
            } else {
              keepSearchRef.current();
              openEpisode(e);
            }
          };
          return (
            <Fragment key={e.id}>
              {/* The show NAMES the episode, because the episode title alone
                  does not say what it is. These markers are bare titles —
                  "Saddle Up", "Cycles", "FM Rodeo" — and above a run of songs
                  they read as random words; reported 2026-08-29 as "I see the
                  name but it looks random". The show comes from the playlist's
                  own `<podcast:txt purpose="source-feed">`, so it is the
                  document's answer rather than one derived from the playlist
                  title. It degrades to the bare title when that feed could not
                  be read, which is the state this shipped in. Some playlists
                  need it less than others — ITDV writes "Episode 72 - Miles for
                  miles", which says what it is already — but the qualifier is
                  not worth branching on per feed. */}
              {playsHead && (
                <li className="text-[11px] uppercase tracking-[0.18em] text-muted pt-4 pb-1 border-b-0 break-words">
                  <span className="text-bone/70">{playsHead} {playsHead === 1 ? 'play' : 'plays'}</span>
                  {playsTracks != null && (
                    <> · {playsTracks} {playsTracks === 1 ? 'track' : 'tracks'}</>
                  )}
                </li>
              )}
              {groupHead && (
                <li className="text-[11px] uppercase tracking-[0.18em] text-muted pt-4 pb-1 border-b-0 break-words">
                  {playlist?.sourceShow && (
                    <span className="text-bone/70">{playlist.sourceShow} · </span>
                  )}
                  {groupHead}
                </li>
              )}
              {isFirstLive && (
                <li className="text-[11px] uppercase tracking-[0.18em] text-muted pt-3 pb-1 border-b-0">
                  Live &amp; upcoming
                </li>
              )}
              {isFirstRegular && (
                <li className="text-[11px] uppercase tracking-[0.18em] text-muted pt-4 pb-1 border-b-0">
                  Episodes
                </li>
              )}
            <li
              className={`group transition ${
                playing ? 'bg-bolt/10' : 'hover:bg-bone/5'
              } cursor-pointer${
                // A music feed and a playlist render EVERY row (a playlist is
                // paged by fetch, see `visibleEpisodes`; the live HGH list is
                // ~800 tracks). `content-visibility: auto` lets the browser
                // skip layout and paint for the rows off screen, which is the
                // whole of the scroll cost; the intrinsic size seeds the
                // scrollbar before first paint and `auto` remembers the real
                // height after it. 73px = py-3 (24) + the 48px cover + the
                // 1px divider. No React tree changes: `episodeQueue` is still
                // built from the full array, ⏭ and play-all are untouched, and
                // each row's heart still subscribes (each is a map lookup).
                // Safari before 18 ignores the property and renders as before.
                asTracks || isPlaylist ? ' [content-visibility:auto] [contain-intrinsic-size:auto_73px]' : ''
              }`}
              onClick={openRow}
            >
              {/* BELOW lg: THE ROW IS BOOST AND A `⋯`, and the rest is in the
                  menu (<EpisodeRowMenu>). The title column pays for every
                  button on this line: ⚡, DOWNLOAD and ♡ at 44px each left it
                  108px at 390px — "Episode 459 ..." with its date, duration and
                  V4V stacked on three lines — and QUEUE was already hidden
                  below sm: for the same squeeze. From sm: the four take their
                  words (~450px), and the title measured 2px at 640, 130 at 768,
                  262 at 900 and 386 at 1024, which is why the break is lg: and
                  not sm:. From lg: up the row carries all four, as before. */}
              <div className="flex gap-2 sm:gap-3 py-3 pr-1 sm:pr-3">
              {/* An unresolved playlist row has an empty enclosure, so the
                  play control is SUPPRESSED rather than disabled — a disabled
                  button still says "there is a track here to play". */}
              {e.unresolved ? (
                <div className="relative w-12 h-12 flex-shrink-0">
                  <PodcastCover
                    image={undefined}
                    artwork={undefined}
                    title={e.title || '?'}
                    seed={e.guid ?? String(e.id)}
                    className="w-full h-full border border-dashed border-bone/25 opacity-50 text-base"
                  />
                </div>
              ) : (
              /* A control drawing ❚❚ has to pause. Calling `play()` on the
                 current item is a silent no-op: it writes `isPlaying: true`
                 over `true`, so neither the player's [isPlaying] effect nor its
                 [current.episode.id] source effect re-runs, and the press does
                 nothing at all. Same branch the album header above and
                 <EpisodeDetailView> already use. */
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (e.liveStatus === 'pending') return;
                  if (playing) togglePlay();
                  else if (data.podcast) play(e, data.podcast);
                }}
                disabled={e.liveStatus === 'pending'}
                className="relative w-12 h-12 flex-shrink-0 disabled:cursor-not-allowed"
                title={
                  e.liveStatus === 'pending' ? 'Not started yet'
                  : isThisPlaying ? 'Pause'
                  : playing ? 'Resume'
                  : 'Play'
                }
                // The episode's title after the verb: a list of rows that all
                // read "Play" gives a screen reader nothing to pick from
                // (HIG check 2026-12-10, finding 5). The verb stays FIRST and
                // is followed by one space. The e2e scripts find a row's control
                // by `data-row-play` AND the verb (`li button[data-row-play]
                // [aria-label^="Play "]`): the verb alone also matches "Play
                // stream" and "Play album" buttons elsewhere on a page.
                data-row-play
                aria-label={`${isThisPlaying ? 'Pause' : playing ? 'Resume' : 'Play'} ${e.title}`}
              >
                <PodcastCover
                  image={e.image}
                  artwork={e.feedImage || data.podcast?.artwork}
                  title={e.title}
                  seed={e.guid ?? String(e.id)}
                  playMark={e.liveStatus !== 'pending' && !playing}
                  className="w-full h-full border border-bone/40 [@media(hover:hover)]:group-hover:border-bolt text-base"
                />
                {/* The touch screen's faint ▶ on a row that is not the
                    current one (`<CoverPlayMark>`, the album cover's mark).
                    Before the scrim, so the current row's scrim covers it. */}
                {e.liveStatus !== 'pending' && !playing && <CoverPlayMark kind="row" />}
                {/* The SCRIM follows identity and the GLYPH follows the
                    transport, which is why this differs from the album header
                    above. Gating the scrim on `isThisPlaying` too would fade
                    the control out the moment the listener paused — no visible
                    way back, on the one row they are most likely to press.
                    The hover reveal is `(hover: hover)` only, as on
                    `<PodcastRow>`'s cover: iOS holds `:hover` on the last row
                    tapped, and a held scrim on a row that is not current read
                    as "this one plays". A phone has the badge above. */}
                {e.liveStatus !== 'pending' && (
                  <div
                    data-row-play-scrim
                    className={`absolute inset-0 grid place-items-center bg-ink/55 transition pointer-events-none ${
                      playing
                        ? 'opacity-100 text-bolt'
                        : 'opacity-0 [@media(hover:hover)]:group-hover:opacity-100 text-bone [@media(hover:hover)]:group-hover:text-bolt'
                    }`}
                  >
                    {isThisPlaying ? '❚❚' : '▶'}
                  </div>
                )}
              </button>
              )}
              {/* The title block is the row's keyboard control. It carries the
                  SAME handler as the <li>, and stops propagation so a pointer
                  press does not run it twice — the shape every other inner
                  control on this row already uses. `disabled` on an unresolved
                  row because `openRow` is a no-op there, and a focusable
                  control that does nothing is worse than none.

                  Deliberately NOT an aria-label: the button's text content is
                  the episode title plus its date and duration, which is the
                  accessible name we want. */}
              <button
                type="button"
                onClick={(ev) => { ev.stopPropagation(); openRow(); }}
                disabled={!!e.unresolved}
                className="min-w-0 flex-1 text-left disabled:cursor-default"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {e.liveStatus && <LiveBadge status={e.liveStatus} />}
                  {/* Two lines at every width: the `⋯` menu gives the title
                      the row's width on desktop too (docs/ui.md). */}
                  <div className={`text-base font-display font-medium leading-tight line-clamp-2 break-words ${e.unresolved ? 'text-muted italic' : ''}`}>
                    {e.unresolved
                      ? (e.unresolved === 'not-found' ? 'Track not in Podcast Index' : 'Track not looked up')
                      : e.title}
                  </div>
                </div>
                {/* Wraps, deliberately NOT truncates: at ~150px the date and
                    duration fit line 1 and `· ⚡ V4V` drops to line 2, whereas a
                    truncate here would silently eat the V4V signal. Without the
                    wrap these spans couldn't shrink below their content and
                    painted out sideways under the BOOST button. */}
                <div className="text-xs text-muted flex flex-wrap gap-x-2 gap-y-0.5 min-w-0 mt-0.5">
                  {/* No "started" on a 24-hour station: the date is months ago. */}
                  {liveItemIsAlwaysOn(e) ? null : e.liveStatus && e.liveStartTime ? (
                    <span className="whitespace-nowrap">
                      {e.liveStatus === 'pending' ? 'starts ' : 'started '}
                      {fmtLiveTime(e.liveStartTime)}
                    </span>
                  ) : (
                    // `? : null`, never `&&`: a missing date or length is 0, and React prints it.
                    e.datePublished ? (
                      <span className="whitespace-nowrap">
                        {fmtDate(e.datePublished)}
                      </span>
                    ) : null
                  )}
                  {e.duration ? (
                    <span className="whitespace-nowrap">
                      {hasWhen(e) ? '· ' : ''}{fmtDuration(e.duration)}
                    </span>
                  ) : null}
                  {data.podcast && <ResumeLeft episode={e} podcast={data.podcast} />}
                  {data.podcast && <PlayedMark episode={e} podcast={data.podcast} />}
                  {e.guid ? <EpisodeClipMark count={clipCounts.get(e.guid) ?? 0} /> : null}
                  {e.value && <span className="text-bolt whitespace-nowrap">{hasWhen(e) || e.duration ? '· ' : ''}⚡ V4V</span>}
                  {/* The state of what the `⋯` menu holds, at every width. */}
                  <EpisodeRowMarks episode={e} podcast={data.podcast} />
                </div>
                {/* These were bare inline <span>s carrying `mt-0.5`, which does
                    nothing on a non-replaced inline element, and they abutted
                    with only a JSX whitespace node between them when both ran. */}
                {e.socialInteract?.length || e.valueTimeSplits?.length ? (
                  <div className="flex flex-wrap items-center gap-x-2 text-[11px] mt-0.5">
                    {e.socialInteract?.length ? (
                      <span className="text-nostr">💬 discussion</span>
                    ) : null}
                    {e.valueTimeSplits?.length ? (
                      <span className="text-bolt">⚡ {e.valueTimeSplits.length} {e.valueTimeSplits.length === 1 ? 'track' : 'tracks'}</span>
                    ) : null}
                  </div>
                ) : null}
              </button>
              {rowValue[e.id] === 'none' && (
                <span role="status" className="self-center flex-shrink-0 text-xs text-muted">
                  No value block
                </span>
              )}
              {(hasValueRecipients(e.value) || valueNotRead(e)) && (
                // Icon-only below sm: — the word cost ~100px of a ~314px row and
                // left the title ~24px ("Vi…", "Co…"). aria-label is REQUIRED
                // now, not decorative: `title` is not an accessible name, so
                // without it this button reads as unlabelled once the word goes.
                <button
                  type="button"
                  onClick={(ev) => { ev.stopPropagation(); void boostRow(e); }}
                  disabled={rowValue[e.id] === 'reading'}
                  // The quiet .btn-bolt-soft, not the filled .btn-bolt: this
                  // BOOST repeats on every row, and the show's BOOST and the
                  // player's are the filled ones (UI review, 2026-12-08).
                  className="btn-bolt-soft btn-compact self-center flex-shrink-0 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0"
                  title={rowBoostLabel(rowValue[e.id], asTracks, e.title)}
                  aria-label={rowBoostLabel(rowValue[e.id], asTracks, e.title)}
                >
                  <BoltIcon />
                  <span className="hidden sm:inline">BOOST</span>
                </button>
              )}
              <EpisodeRowMenu episode={e} podcast={data.podcast} className="self-center" />
              </div>
            </li>
            </Fragment>
          );
        })}
      </ul>
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount(Math.min(visibleEpisodes.length + PAGE_SIZE, data.episodes.length))}
          className="btn-ghost w-full mt-3"
        >
          Load more episodes ({remaining})
        </button>
      )}
      {/* Not when reversed — the same fact is already stated above the list,
          where the missing episodes actually are. Printing it here too would
          point at the newest end and say "older episodes exist" about the
          direction the reader is heading away from. */}
      {remaining === 0 && data.truncated && !oldestFirst && (
        <p className="text-muted text-xs mt-3 text-center">
          Older episodes exist, but this feed is longer than the app can load in one go.
        </p>
      )}

      {/* Playlist paging. The rest of the list loads by itself (the effect
          above), so there is no button: one line says how far it has come.
          `nextOffset` is the server's answer and is never recomputed here. */}
      {pagesToCome && !pageError && !words && (
        <p role="status" className="text-muted text-xs mt-3 text-center tabular-nums">
          loading tracks… {data.episodes.length.toLocaleString()} of {playlist.total.toLocaleString()}
        </p>
      )}
      {pageError && (
        <p className="text-sm mt-3 flex flex-wrap items-center justify-center gap-3">
          <span className="text-muted">couldn&apos;t load more tracks — check your connection</span>
          <button type="button" onClick={loadNextPage} className="btn-ghost btn-compact">↻ RETRY</button>
        </p>
      )}
      {/* Say what is missing. Both counts describe everything loaded so far, and
          they are SEPARATE sentences because they are separate claims: Podcast
          Index answering "I don't have this" is settled, while never getting an
          answer is not a fact about the track at all — which is why only the
          second offers a retry. Collapsing them would tell somebody a track does
          not exist because our own rate limit was hit. */}
      {playlist && playlist.notFound > 0 && (
        <p className="text-muted text-xs mt-3 text-center">
          {playlist.notFound} of the {data.episodes.length} tracks loaded aren&apos;t in Podcast Index yet.
        </p>
      )}
      {playlist && playlist.couldNotAsk > 0 && (
        <p className="text-xs mt-2 flex flex-wrap items-center justify-center gap-3">
          <span className="text-muted">
            {playlist.couldNotAsk} track{playlist.couldNotAsk === 1 ? '' : 's'} couldn&apos;t be looked
            up — that isn&apos;t an answer about them.
          </span>
          <button type="button" onClick={() => { keepSearchRef.current(); setReloadKey((n) => n + 1); }} className="btn-ghost btn-compact">
            ↻ RETRY
          </button>
        </p>
      )}

      {showClips?.length ? (
        <ShowClips clips={showClips} podcast={data.podcast} episodes={data.episodes} />
      ) : null}

      {/* No placeholder: <Podroll> renders its own skeleton while resolving and
          nothing at all if no entry resolves, so a placeholder heading here
          would flash in and then vanish. */}
      {data.podcast.podroll?.length ? (
        <DeferredOnScroll>
          <Podroll items={data.podcast.podroll} />
        </DeferredOnScroll>
      ) : null}

      {data.podcast.podcastGuid && (
        <DeferredOnScroll
          placeholder={
            <h3 className="font-display text-lg mt-8 text-muted break-words">
              <span className="text-nostr">#</span> Boosts &amp; comments on Nostr
              {data.podcast.title ? (
                <span className="text-muted text-sm"> · {data.podcast.title}</span>
              ) : null}
            </h3>
          }
        >
          <PodcastNostrFeed
            podcastGuid={data.podcast.podcastGuid}
            podcastTitle={data.podcast.title}
            episodeGuids={
              // A playlist is excluded on purpose: these guids belong to OTHER
              // feeds' items, so asking for this feed's per-episode chatter with
              // them would pull in notes about somebody else's album.
              isMusic
                ? data.episodes.map((e) => e.guid).filter((g): g is string => !!g)
                : undefined
            }
          />
        </DeferredOnScroll>
      )}

      {showBoostOpen && data.podcast && showHasValue && (
        <BoostModal
          podcast={data.podcast}
          onClose={() => setShowBoostOpen(false)}
        />
      )}

      {boostTrack && data.podcast && (
        <BoostModal
          episode={boostTrack}
          podcast={data.podcast}
          onClose={() => setBoostTrack(null)}
        />
      )}

    </div>
  );
}
