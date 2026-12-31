'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import dynamic from 'next/dynamic';
import { SearchBar } from '@/components/search-bar';
import type { SearchInfo } from '@/components/search-bar';
import { Chip } from '@/components/chip';
import { PodcastResults, EpisodeList } from '@/components/lists';
import { SavedShowMatches } from '@/components/lists/saved-show-matches';
import { FavoritesSyncNotice } from '@/components/favorites-sync-notice';
import { AppHeader } from '@/components/app-header';
import Link from 'next/link';
import { demuView } from '@/lib/demu-view';
import { keepSearch, OPEN_LIST } from '@/lib/kept-search';
import { useApp } from '@/lib/store';
import { guidAnsweredMissing, loadEpisodeFromFeed, loadFeed, loadPlaylistPage, resolvePodcastByGuid, piMaybeUp, tripPiBreaker } from '@/lib/podcast-meta';
import { useRouter, useSearchParams } from 'next/navigation';
import { SEARCH_TYPES, isMusicMedium, isNostrPlaylistRef, isPlaylistMedium, linkStartSec, linkedShowGuid, readPlaylistParam } from '@/lib/util';
import type { SearchType } from '@/lib/util';

import { loadCollection } from '@/lib/playlist-collection';
import { PLAYLIST_GONE_TEXT } from '@/lib/curated-gone';
import { COMMUNITY_PLAYLISTS_ON, communityIdFromFeedUrl } from '@/lib/curated-playlists';
import { useUnblockedPlaylists } from '@/lib/use-blocked';
import { NOSTR_PLAYLISTS_ON } from '@/lib/nostr-playlists-flag';
import { communityStoreOff } from '@/lib/community/client';
import type { Podcast } from '@/lib/types';
import { NO_SELECTION, applyStoreView, backOr, currentEntryView, entryIsStamped, stepBackToOrigin, syncEntry, viewForEntry } from '@/lib/view-history';
import type { HomeView } from '@/lib/view-history';
import { artistHref } from '@/lib/page-step';
import { DETAIL_PATHS, landingTabFor, savedSide, tabHref } from '@/lib/tabs';
import { CLIPS_ON } from '@/lib/clips-flag';
import { DeferredOnScroll } from '@/components/deferred-on-scroll';
import { HomeClips } from '@/components/clips/home-clips';
import type { DetailTab } from '@/lib/tabs';
import { BackBand } from './back-band';

/**
 * Where the show page's back control returns on a detail route when no page
 * handed the show over: a reload (the origin is not in the URL), a link to the
 * detail route itself, or a show opened in place from a podroll card, which
 * clears the origin (`selectPodcast`). The tab's own first page, never "← back
 * to results": a detail route has no results list.
 */
const TAB_ORIGIN: Record<DetailTab, { path: string; label: string }> = {
  music: { path: tabHref('music', true), label: 'music' },
  podcasts: { path: tabHref('podcasts', true), label: 'podcasts' },
};
import { resolveStreamPlan } from '@/lib/v4v/streaming';

/**
 * The three heavy surfaces this page can show but usually does not, split out
 * of the first-load bundle.
 *
 * **Each one is already gated by a condition that is FALSE on the first commit,
 * and all three are false for the whole life of a deep link** — which is what
 * makes this a code-splitting question rather than a rendering one. The Nostr
 * feed waits for `entryResolved && !inDetailView`, so a `/?podcast=…` visitor
 * never sees it at all; the episode and discussion views wait for a store field
 * that is null on the server and on the first client render. Statically
 * imported, all three were downloaded, parsed and evaluated before the page
 * could hydrate, on every visit, to render nothing.
 *
 * `ssr: false` costs nothing here for the same reason: not one of them is in
 * the server HTML today, because every gate above is false at that point. So
 * this changes what the browser DOWNLOADS and never what it first paints.
 *
 * The trade is a chunk fetch at the moment each gate first opens. It is paid on
 * the same tick as work these surfaces already do — the feed opens relay
 * subscriptions, the episode view fetches chapters and a transcript — and
 * `<HomePage>` keeps rendering its own layout around them either way, so no
 * placeholder is needed for something that was blank a moment ago regardless.
 *
 * There were FOUR. `<NostrLiveStreams>` moved to `/live` when that route gained
 * a dock tab, so this page no longer opens a relay subscription to render a row
 * about broadcasts — see `components/live-page.tsx`.
 */
const GlobalNostrFeed = dynamic(
  () => import('@/components/global-nostr-feed').then((m) => m.GlobalNostrFeed),
  { ssr: false },
);
const DiscussionView = dynamic(
  () => import('@/components/discussion-view').then((m) => m.DiscussionView),
  { ssr: false },
);
const EpisodeDetailView = dynamic(
  () => import('@/components/episode-detail-view').then((m) => m.EpisodeDetailView),
  { ssr: false },
);

/** Whether a query string names a show the mount-time restore will look up —
 *  the same three params it reads: `?podcast=`/`?album=`/`?playlist=<guid>`,
 *  `?feed=<id>`, or `?playlist=<feed url>`. */
function arrivalNamesShow(search: string): boolean {
  const p = new URLSearchParams(search);
  return !!(linkedShowGuid((k) => p.get(k)) || p.get('feed') || readPlaylistParam(p.get('playlist')));
}

/**
 * `tab`: this page is a tab's DETAIL ROUTE (`/music/view`, `/podcasts/view`;
 * `DETAIL_PATHS` in lib/tabs.ts), where a show opened from a Music or a
 * Podcasts page lands (UI review finding 1, 2026-12-08). The views, the store,
 * the URL mirror and the history are `/`'s, under another path. What it leaves
 * out: the home hero, the search, the publisher aside and the Nostr feed, so
 * the show starts under the header and the dock keeps that tab lit
 * (`tabForPath`). It never shows an empty view: the mirror writes none, and a
 * mount with nothing to show replaces itself with the tab's first page.
 */
export function HomePage({ tab }: { tab?: DetailTab } = {}) {
  /** The path this page draws its views on: `/`, or the tab's detail route. */
  const ownPath = tab ? DETAIL_PATHS[tab] : '/';
  const [foundFeeds, setFeeds] = useState<Podcast[]>([]);
  // Without the playlists of people blocked here (a search lists community playlists too).
  const feeds = useUnblockedPlaylists(foundFeeds);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  /**
   * Which lane produced `feeds`, and how many rows the same query has unfiltered.
   *
   * Held beside the results rather than read off the search bar's selector,
   * because the selector moves on the click and the rows do not move until a
   * response lands. Reading the control would let the empty state say "no albums
   * match" over a list of podcasts for the length of one round trip — and the
   * feed-URL branch ignores the selector entirely, so the menu is not even the
   * right answer once the response arrives.
   */
  const [searchInfo, setSearchInfo] = useState<SearchInfo>({ type: 'all', total: 0 });
  /**
   * The content type the search box is CURRENTLY set to — what the user picked
   * in the menu, as opposed to `searchInfo.type`, which is the lane that
   * produced the rows on screen.
   *
   * Lifted out of <SearchBar> because the menu is not its only control: a
   * narrowed search that comes back empty offers a way back to ALL from down in
   * the results panel, and both have to move one piece of state or the selector
   * ends up naming a lane that is no longer running.
   */
  const [searchType, setSearchType] = useState<SearchType>('all');
  // Bumped by "Try again" under a search that got no answer (`searchInfo.failed`).
  const [searchRetry, setSearchRetry] = useState(0);
  const [searchKey, setSearchKey] = useState(0);
  const [publisherSource, setPublisherSource] = useState<Podcast | null>(null);
  const [publisherAlbums, setPublisherAlbums] = useState<Podcast[] | null>(null);
  const [publisherLoading, setPublisherLoading] = useState(false);
  /**
   * "We could not load these" is NOT "there are none", and until there was a
   * button in front of this path both rendered as an empty aside. A publisher
   * whose children we failed to fetch reading as a publisher with no children
   * is the silent-withholding failure CLAUDE.md names — and now that BROWSE
   * PLAYLISTS is one tap from the home page, a Podcast Index outage would have
   * said "ChadF has no playlists" to everybody who pressed it.
   */
  const [publisherError, setPublisherError] = useState(false);
  // **What the publisher feed LISTED, and whether Podcast Index was asked.**
  // `/api/publisher` returns both, and this surface discarded them — so the two
  // faults `<PlaylistsPage>` fixes were still live for anyone arriving through
  // a shared `?publisher=` link or a search hit: every RSS-read child stamped
  // NOT IN PI over feeds PI does hold, and the survivor count printed as the
  // size of the collection. Same route, same body, same repair.
  const [publisherListed, setPublisherListed] = useState(0);
  const [publisherNoPi, setPublisherNoPi] = useState(false);
  const router = useRouter();
  // `selected` lives in the Zustand store so cross-component surfaces (e.g.
  // the podcast-name link in a Nostr note card) can route into the detail
  // view without prop-drilling through the feed components.
  const selected = useApp((s) => s.selectedPodcast);
  const setSelected = useApp((s) => s.selectPodcast);
  const selectedEpisode = useApp((s) => s.selectedEpisode);
  const openEpisode = useApp((s) => s.openEpisode);
  const discussionEpisode = useApp((s) => s.discussionEpisode);
  const openDiscussion = useApp((s) => s.openDiscussion);
  const showOrigin = useApp((s) => s.showOrigin);
  /**
   * Whether we yet know which page this is — the home page, or a `?podcast=` /
   * `?feed=` deep link on its way to a show.
   *
   * **It gates the relay-backed home surface, and it is a load-time rule
   * rather than a rendering preference.** `inDetailView` cannot answer it:
   * it is `!!selectedPodcast`, which a deep link does not set until
   * `resolvePodcastByGuid` has been to the server and back. So on a cold
   * `/?podcast=…&episode=…` the first commit mounted `<GlobalNostrFeed>` (and,
   * until it moved to `/live`, `<NostrLiveStreams>` beside it), whose effects
   * run BEFORE this component's, and threw the whole thing away a moment later.
   * One section rather than two does not weaken the rule — the cost was never
   * the count, it was the relay path each one opens. Measured against a stubbed API, both
   * of their index requests went out ahead of the deep link's own first
   * request — and behind an index that answers 503 (or none at all) that is not
   * two requests, it is the full relay path: a kind:1 scan, a reply-tree BFS,
   * the profile ladder and a PI metadata batch, all of it competing for sockets
   * and main-thread time with the page the visitor actually asked for.
   *
   * It starts FALSE on the server and on the first client render, so the markup
   * is deterministic and there is no hydration mismatch — which is why this is
   * a state flag set from an effect rather than a read of
   * `window.location.search` during render. The cost is that an ordinary home
   * visit paints its feed section one commit later than it used to; it is
   * below the hero and the search box, and its own skeleton is what appears
   * either way.
   *
   * It is only ever set, never cleared, and that is deliberate: once the URL
   * question is answered `inDetailView` alone governs, so pressing "← back to
   * results" out of a deep-linked show brings the home surfaces up as it always
   * did.
   */
  const [entryResolved, setEntryResolved] = useState(false);
  /**
   * A `?playlist=<guid>` link that resolved NOTHING on a deploy with no
   * community store (alpha until its `COMMUNITY_DB_URL` is set). A playlist
   * this site hosts is found only through the store (`/api/by-guid`), so the
   * link fell to Home without a word; now one line says why (#845). Set only
   * when the store itself answers `configured: false`, never on a miss alone,
   * and only when `/api/by-guid` ANSWERED not-found: Podcast Index down or a
   * 429 is not this cause (`guidAnsweredMissing`).
   */
  const [playlistLinkOff, setPlaylistLinkOff] = useState(false);
  // An artist's own guid was opened, and its listing is being read (the restore below).
  const [artistWait, setArtistWait] = useState(false);
  // A `?playlist=naddr1…` (a Nostr-only playlist) that opened nothing, and why:
  // deleted, not on the relays, or the relays did not answer (`retry`). Also a
  // `?playlist=<feed url>` whose owner deleted the playlist (`page.gone`). A link
  // that falls back to browse with no word reads as a broken site.
  const [nostrLinkNote, setNostrLinkNote] = useState<{ text: string; retry: boolean } | null>(null);
  // Set once the visitor opens anything: a store answer that lands after that
  // must not bring the line back on the way home.
  const playlistLinkSpent = useRef(false);

  /**
   * Whether the mount-time restore below has FINISHED — the show, and the
   * episode or discussion after it, or the answer that there is none.
   *
   * It is what ends "landing" for the history mirror: until it is true every
   * write REPLACES the entry, because the restore is still describing the page
   * the visitor arrived on, and a deep link to an episode must not leave a
   * Back step to its show behind it. `entryResolved` cannot answer this: it is
   * set before the episode is loaded. See lib/view-history.ts.
   */
  const [urlSettled, setUrlSettled] = useState(false);
  /** Flips once the first write after `urlSettled` has happened. From then on a
   *  view change PUSHES a history entry. */
  const landed = useRef(false);

  /**
   * The query string as it was when the page LOADED.
   *
   * A `useRef` initializer runs during render, ahead of every effect, which is
   * the point: the mirror effects rewrite the URL on mount from state that has
   * not hydrated yet, so by the time a restore effect runs, the params it exists
   * to read are already gone. Unlike reading `location` in the render body this
   * never reaches the rendered output, so it cannot cause a hydration mismatch —
   * the reason `entryResolved` is a state flag and this is not.
   *
   * **It sits above the restore effects rather than below them, and the restore
   * below now reads it rather than `window.location.search`.** That was already
   * the documented rule and only the `?publisher=` restore obeyed it; reading
   * live happened to work here because this effect is declared ahead of the
   * mirror. `?t=` removed that luck: the mirror DELETES `t` (a stale one would
   * otherwise sit in the address bar attached to a different episode), so a live
   * read races a rewrite that is now guaranteed to erase the parameter.
   */
  //
  // **Read from the router while a client navigation is still on its way in.**
  // Next writes the new address in an insertion effect AFTER this render, so a
  // page reached by a push renders with the OLD `window.location`. On `/` that
  // never mattered (no other page carried show params); with the detail
  // routes it does: Home from `/music/view?album=X` rendered `/` with
  // `?album=X` and reopened the album there. `routerSearch` is the address
  // being rendered, so a push with a query (`/music/view?podcast=…`, the Saved
  // page's artist link) still restores from it.
  const routerSearch = useSearchParams();
  const arrivedHere = typeof window !== 'undefined' && window.location.pathname === ownPath;
  const initialSearch = useRef<string>(
    typeof window === 'undefined' ? ''
      : arrivedHere ? window.location.search
        : (routerSearch?.size ? `?${routerSearch.toString()}` : ''),
  );

  /**
   * The view this page already wrote into the history entry it mounted on, if
   * any — a step back (or forward) into `/` from another route.
   *
   * Read during the first render for the reason `initialSearch` is: the mirror
   * effect stamps the entry on mount, so under StrictMode's second effect run a
   * live read would find this page's own stamp and skip a deep link's restore.
   */
  //
  // Only when the browser is already ON this page's path (a load, Back or
  // Forward): mid-push, `history.state` is still the page being left, and when
  // that page was the other `<HomePage>` route its record would be applied
  // here (Home from an album on `/music/view` opened the album on `/`).
  const landedOn = useRef<HomeView | null>(
    arrivedHere ? currentEntryView() : null,
  );

  /**
   * An old or shared show link that LANDS on `/` goes on under its tab (Chad,
   * 2026-12-09, the follow-up to finding 1): `/?album=X` becomes
   * `/music/view?album=X`, `/?podcast=X` becomes `/podcasts/view?podcast=X`,
   * the whole query carried (`episode`, `discussion`, `t`). `landingTabFor`
   * (lib/tabs.ts) says where; this says WHETHER, and the answer is only for a
   * document load of a link nobody in this tab opened yet:
   *
   * - On `/` itself, read before the push writes the address (`arrivedHere`):
   *   every in-app hand-off pushes a BARE `/` with the show in the store (Home's
   *   search, Live, `/favorites`, a note's show link), so a push never lands
   *   here with a query.
   * - With no stamp of this app's on the entry (`entryIsStamped`): a show opened
   *   on `/` (Home's search, Live's PLAY) is stamped by the mirror, and the
   *   browser keeps the stamp across a reload and a Back. So a reload of that
   *   show stays on `/`, as `e2e:liveurl` §3 requires, and only a pasted,
   *   shared or bookmarked link moves.
   *
   * Read during the first render, for the reason `landedOn` is. The page acts
   * on it in the restore effect, before anything resolves: no request, and the
   * mirror (which waits for `urlSettled`) never strips the params.
   */
  //
  // Decided ONCE, on the first client render (`undefined` until then): a later
  // render reads the entry after the mirror stamped it.
  const landingMove = useRef<string | null | undefined>(undefined);
  if (landingMove.current === undefined && typeof window !== 'undefined') {
    const to = !tab && arrivedHere && !entryIsStamped() ? landingTabFor(initialSearch.current) : null;
    landingMove.current = to ? `${DETAIL_PATHS[to]}${initialSearch.current}` : null;
  }

  // Which publisher load is current. Opening B, or leaving the publisher view,
  // retires A's still-running `loadCollection`, or A's albums land late under
  // B's header and A's `finally` clears B's spinner.
  const publisherGen = useRef(0);

  // Mount-time hydration: restore the detail / episode / discussion view from
  // the URL. Podcast resolves by ?podcast=<guid> (resolvePodcastByGuid, with its
  // own caches + PI breaker) or falls back to ?feed=<id> for shows that have no
  // podcastGuid. ?episode=<guid> opens that episode; +?discussion=1 opens its
  // Nostr thread. Bad/unresolvable params fall back to browse silently.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // An old link that landed on `/` restores on its tab's detail route
    // instead (`landingMove`): that page runs this same restore.
    if (landingMove.current) { router.replace(landingMove.current); return; }
    // **The entry's own view wins over its URL and over the store.** Back from
    // `/favorites` into `/?podcast=A` must show A — but the store, which
    // outlives this page, may hold show B, handed to `/` from favorites after A
    // was left. The URL restore below early-returns on any selection, so
    // without this the page showed B and the mirror rewrote A's entry to B.
    if (landedOn.current) {
      applyStoreView(landedOn.current);
      setEntryResolved(true);
      setUrlSettled(true);
      return;
    }
    const params = new URLSearchParams(initialSearch.current);
    // `?podcast=<guid>`, `?album=<guid>` or `?playlist=<guid>` — an album's and
    // a playlist's links have said so since 2026-11-20. All three resolve the
    // same way; an old `?podcast=` link to either keeps opening, and the mirror
    // then rewrites it.
    const guid = linkedShowGuid((k) => params.get(k));
    const feedId = params.get('feed');
    // `?playlist=<feed url>`: a playlist with no guid (`readPlaylistParam`).
    const playlistParam = readPlaylistParam(params.get('playlist'))?.feedUrl;
    const episodeGuid = params.get('episode');
    const wantDiscussion = params.get('discussion') === '1';
    // ?t=<seconds> — a link to one moment, built by `showShareUrl` from a row of
    // <EpisodeContents>. Anything else drops it, and the link degrades to the
    // plain episode link it otherwise is. `linkStartSec` says why the shape is
    // tested before `Number`; <Player> reads a moment link through the same
    // function, so a saved live stream yields to exactly these links.
    const startSec = linkStartSec(params.get('t'));
    if (!guid && !feedId && !playlistParam) { setEntryResolved(true); setUrlSettled(true); return; }
    if (useApp.getState().selectedPodcast) { setEntryResolved(true); setUrlSettled(true); return; }
    // **Every write below has to be able to give up.**
    //
    // This effect runs two network round trips and then writes to the MODULE
    // store, which outlives <HomePage> — so without a cancellation flag a
    // visitor who opens `/?podcast=…&episode=…&t=90` and taps FAVORITES before
    // the resolve lands gets the deep link applied anyway, on a page that is no
    // longer showing it. The `t=` branch is the one that shows: its
    // `!isPlaying` guard is still true on a load, so the app STARTS PLAYING
    // by itself while the reader is somewhere else. `selectedPodcast` is set
    // too, so a later plain link to `/` reopens that show instead of home.
    //
    // Checked after each await rather than once at the top, because it is the
    // awaits that let the navigation happen.
    let cancelled = false;
    // Set when the restore hands the link to the other tab's route: then this
    // page must not settle (an empty settled detail route replaces itself with
    // its tab's first page, which would race the move).
    let moved = false;
    (async () => {
      let podcast: Podcast | null = null;
      // A playlist with no guid restores by FEED URL, because a musicL feed
      // Podcast Index has not indexed may have no id or guid to restore by (one
      // WITH a guid took the `guid` branch below) — the same reason
      // ?publisher=<feedUrl> exists. `/api/playlist` answers with the channel,
      // so one request both validates the URL and supplies the header.
      if (playlistParam && !guid && !feedId) {
        try {
          // Through `loadPlaylistPage` so the URL is built in one place, and
          // asking for the DEFAULT page rather than a token `limit=1`: it is
          // then byte-identical to the request `<EpisodeList>` makes for page 0
          // a moment later. The two are SEQUENTIAL (this await gates the
          // selection that mounts the list), so the in-flight map cannot
          // collapse them — what does is the route's own `max-age=60`, which
          // makes the second a browser cache hit. A token `limit=1` would have
          // been a third distinct cache key answering nobody.
          const page = await loadPlaylistPage({ feedUrl: playlistParam });
          podcast = page.podcast ?? null;
          if (!podcast && page.gone && !cancelled) setNostrLinkNote({ text: PLAYLIST_GONE_TEXT, retry: false });
          if (!podcast && isNostrPlaylistRef(playlistParam) && NOSTR_PLAYLISTS_ON && !cancelled) {
            setNostrLinkNote({ text: page.error ?? 'This playlist could not be opened.', retry: /did not answer/.test(page.error ?? '') });
          }
        } catch { /* fall back to browse */ }
      } else if (guid) {
        podcast = await resolvePodcastByGuid(guid);
      } else if (feedId) {
        const id = Number(feedId);
        if (Number.isInteger(id) && id > 0 && piMaybeUp()) {
          try {
            // Through `loadFeed`, never a bare fetch: it is the one place the
            // URL is built and it coalesces with <EpisodeList>'s own request
            // for the same feed, which mounts a moment later on this path.
            const d = await loadFeed({ feedId: id });
            if (d.status >= 500) tripPiBreaker();
            else if (d.status < 300) podcast = d.podcast ?? null;
          } catch { /* ignore */ }
        }
      }
      // Whatever happened, the question this flag gates is now answered. On a
      // successful restore `inDetailView` is what hides the home surfaces from
      // here on; on a failure — a guid PI doesn't hold, PI down, offline — the
      // visitor is looking at the browse page and must get the whole one.
      if (cancelled) return;
      // A `?podcast=` or `?feed=` link is a guess at its tab (`landingTabFor`):
      // an album shared before albums said `?album=` lands here. It goes on to
      // Music before it opens, so that page restores it whole (episode, `t`).
      // One way only, and only from this restore (a hand-off never reaches it),
      // so it cannot loop. `savedSide` is the rule the Saved pages split by.
      if (tab === 'podcasts' && podcast && savedSide(podcast.medium) === 'music') {
        moved = true;
        router.replace(`${DETAIL_PATHS.music}${initialSearch.current}`);
        return;
      }
      // An ARTIST'S OWN GUID goes on to the artist's page (Chad, 2026-12-28): a
      // publisher feed has no tracks, so here it was a page with no albums. The
      // listing decides, as for `?publisher=` below: a playlist maker, a
      // publisher of podcasts and a feed nobody could read open as before.
      if (podcast?.medium === 'publisher' && podcast.url) {
        setArtistWait(true);
        const music = (await loadCollection(podcast.url))?.feeds.some(isMusicMedium);
        if (cancelled) return;
        setArtistWait(false);
        if (music && !useApp.getState().selectedPodcast) {
          moved = true;
          router.replace(artistHref(podcast.url));
          return;
        }
      }
      setEntryResolved(true);
      // Only a bare `?playlist=<guid>` (an album's or a show's own link keeps
      // its old fall to Home), and only where the maker is on at all.
      const playlistGuid = !params.get('podcast') && !params.get('album') ? readPlaylistParam(params.get('playlist'))?.guid : undefined;
      if (!podcast && playlistGuid && COMMUNITY_PLAYLISTS_ON && guidAnsweredMissing(playlistGuid)) {
        void communityStoreOff().then((off) => { if (off && !cancelled && !playlistLinkSpent.current) setPlaylistLinkOff(true); });
      }
      if (!podcast || useApp.getState().selectedPodcast) return;
      setSelected(podcast);
      if (!episodeGuid) return;
      // Same lookup the favorites list makes when a favorited episode is
      // tapped — see loadEpisodeFromFeed for why the episode comes out of the
      // feed rather than out of /api/episode-by-guid.
      const loaded = await loadEpisodeFromFeed(podcast.id, episodeGuid);
      if (cancelled || !loaded) return;
      // Enrich the selection with the RSS-derived funding/medium/podroll (the
      // by-guid resolve above doesn't carry them), so a cold deep-link to an
      // episode also shows the SUPPORT link. No-op if it's a different show.
      useApp.getState().syncSelectedPodcast(loaded.podcast);
      const ep = loaded.episode;
      if (!ep) return;
      if (wantDiscussion && ep.socialInteract?.length) {
        if (!useApp.getState().discussionEpisode) openDiscussion(ep);
      } else if (!useApp.getState().selectedEpisode) {
        openEpisode(ep);
      }
      // A moment link starts the episode there. `play` writes `positionSec`
      // before <Player>'s source effect runs, which applies it on
      // `loadedmetadata` — so this is the same path a chapter tap already takes
      // for a not-current episode, not a new one. A browser that blocks the
      // autoplay leaves the episode loaded and parked at `startSec` with
      // <Player> having already flipped `isPlaying` false, so the transport
      // never claims to be playing over silence.
      //
      // **The guard is "nothing is PLAYING", not "nothing is in the player".**
      // It was `!current`, and that dropped `t` on every device that had ever
      // played anything: `<Player>`'s mount effect reveals `bmb:now_playing`
      // (or the queue's head) PAUSED, synchronously, while this effect is
      // still on its two network reads — so the link opened the episode page
      // and left the old item in the mini-bar at its own place (2026-12-12,
      // `e2e:sharetime` step 2). A revealed item is a suggestion nobody acted
      // on; the link is an explicit request, so it wins. Sound the visitor
      // STARTED while the link loaded (▶ on that revealed item, a live stream
      // `restoreLive` brought back playing) is a choice, and it stays.
      // StrictMode's double mount is settled by `cancelled`, not by this.
      //
      // **A link never starts SPENDING.** While streaming sats is on for this
      // show (`resolveStreamPlan(...).ratePerMin > 0`, the per-show override
      // or the global rate), playback pays the show's value block on a timer
      // with no confirmation — and the show is whatever the link names, so
      // anyone can post a link to a feed that pays them and have it start
      // paying on open. It parks there instead, as a blocked autoplay does,
      // and the visitor's ▶ is the press that starts the meter (security
      // review of #898; `e2e:sharetime` step 7).
      //
      // **And only under the LINKED show.** `pod` is the selection because
      // `syncSelectedPodcast` just enriched it — but the visitor can open
      // another show (or go back to browse) while `loadEpisodeFromFeed` runs,
      // and pairing the linked episode with THAT show makes ▶ pay the wrong
      // value block (security review of #898, round 2). A selection that is
      // not the linked show means the visitor moved on: play nothing.
      const sel = useApp.getState().selectedPodcast;
      const linked = loaded.podcast;
      const sameShow = !!sel && !!linked && (sel.id === linked.id
        || (!!sel.podcastGuid && sel.podcastGuid === linked.podcastGuid));
      if (startSec !== null && sameShow && !useApp.getState().isPlaying) {
        const pod = sel;
        if (pod) {
          if (resolveStreamPlan(pod).ratePerMin > 0) useApp.getState().cue(ep, pod, startSec);
          else useApp.getState().playFromLink(ep, pod, startSec);
        }
      }
    })().finally(() => { if (!cancelled && !moved) setUrlSettled(true); });
    return () => { cancelled = true; };
  }, [setSelected, openEpisode, openDiscussion, router, tab]);

  // A detail route with NOTHING to show — a bare `/music/view`, a link that
  // resolved no show, an entry the history no longer describes — is the tab's
  // first page, with no step back to an empty page. Only once the restore has
  // finished, and only then: a selection cleared LATER is a press on Home or
  // the wordmark (`clearShowSelection`) on its way to `/`, and a replace here
  // would race that navigation.
  useEffect(() => {
    if (!tab || !urlSettled) return;
    if (!useApp.getState().selectedPodcast) router.replace(TAB_ORIGIN[tab].path);
  }, [tab, urlSettled, router]);

  // Back-compat: old shared links used ?stream=<naddr> on the home route.
  // Redirect them to the dedicated /stream/<naddr> page.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const naddr = new URLSearchParams(window.location.search).get('stream');
    if (naddr) router.replace(`/stream/${naddr}`);
  }, [router]);

  // View → URL and browser history. One effect for every view on this page —
  // show, episode, discussion and the publisher aside — because "did the view
  // change?" is one question, and two effects writing the same entry would each
  // answer it alone. The URL lets SHARE copy a real deep link and a refresh
  // restore the view; the history lets the browser's back button (and
  // Android's) step back through them instead of leaving the site.
  //
  // REPLACE while landing, PUSH after: until the restore above has finished,
  // the write describes the entry the visitor arrived on. `syncEntry` writes
  // nothing when the URL already matches — which is what a `popstate` restore
  // produces, so stepping back never pushes. The mapping, and why each param is
  // or is not written, is `viewUrl` in lib/view-history.ts.
  //
  // **While a link to a show is still being restored, the address it arrived
  // on IS the description, so nothing is written.** The first commit has no
  // selection yet, and writing it put a bare `/` in the entry. Anything that
  // pushes in that gap copies the bare `/`: a refresh with a live stream in the
  // full-screen player reopens the player (`restoreLive`) before the show has
  // resolved, so its entry sat on a `/` entry, and closing the player showed
  // the show under a bare `/` — or, the other way round, a `/` that a second
  // refresh opened as the home page. Measured 2026-12-02 by `e2e:liveurl`,
  // once PLAY on `/live` started putting live shows at `/?podcast=`. The write
  // at `urlSettled` is a REPLACE either way, and it names whatever the restore
  // ended on, a dead link's `/` included.
  //
  // **A detail route never writes an empty view.** Its selection is cleared
  // only on the way out (Home, the wordmark), and that write would push a bare
  // `/music/view` entry under the next page, so Back from Home would land on
  // a page with nothing to show.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!urlSettled && arrivalNamesShow(initialSearch.current)) return;
    if (tab && !selected) return;
    syncEntry(
      { selectedPodcast: selected, selectedEpisode, discussionEpisode, showOrigin, publisher: publisherSource },
      landed.current ? 'push' : 'replace',
    );
    if (urlSettled) landed.current = true;
  }, [tab, urlSettled, selected, selectedEpisode, discussionEpisode, showOrigin, publisherSource]);

  // Mount-time hydration of the publisher view from ?publisher=<feedUrl>. Detail
  // wins, so skip if a podcast/feed param is present. The publisher record isn't
  // fetched anywhere today, so reconstruct a minimal stub (back-button label
  // shows "Publisher" on a cold restore) and refetch the album list.
  //
  // **It reads the query as it was at LOAD, never `window.location.search`.**
  // The mirror effect directly above is declared first and therefore runs first,
  // and on mount `publisherSource` is null — so it DELETED the param through
  // `replaceState` before this effect ever looked at it. Every `?publisher=`
  // link ever shared opened the plain home page with the address bar silently
  // rewritten. Measured on this branch and on main before the fix.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // A detail route has no publisher aside.
    if (tab) return;
    const params = new URLSearchParams(initialSearch.current);
    const feedUrl = params.get('publisher');
    // `playlist` belongs in this skip set beside `podcast` and `feed`: all
    // three are a DETAIL the visitor asked for, and the aside is context. It
    // was missing, and this branch never ran at all before the fix above — so
    // `?publisher=…&playlist=…` would newly restore a publisher aside on top of
    // the show the link actually names.
    if (!feedUrl || params.get('podcast') || params.get('album') || params.get('feed') || params.get('playlist')) return;
    if (publisherSource) return;
    setPublisherSource({ id: 0, title: 'Publisher', medium: 'publisher', url: feedUrl } as Podcast);
    setPublisherAlbums(null);
    // **A withheld restore must say so.** `piMaybeUp()` reads `bmb:pi:dead`,
    // which is sessionStorage and survives a reload — so a visitor who loaded
    // any page while PI was down and then opened a shared `?publisher=` link in
    // the same tab hit a bare `return`. The mirror effect above has already
    // stripped the param via `replaceState`, so they got the plain home page
    // with the address bar quietly rewritten: indistinguishable from the bug
    // this effect was just written to fix. The source is set first, so the
    // "← Publisher" header and a RETRY are on screen; the retry runs
    // `handleSelect`, which is not gated on the breaker and can still answer
    // from RSS.
    if (!piMaybeUp()) {
      setPublisherError(true);
      setPublisherAlbums([]);
      return;
    }
    setPublisherLoading(true);
    const gen = ++publisherGen.current;
    let gone = false;
    (async () => {
      try {
        const collection = await loadCollection(feedUrl);
        if (gen !== publisherGen.current) return;
        if (!collection) { setPublisherError(true); setPublisherAlbums([]); return; }
        // AN ARTIST HAS A PAGE OF ITS OWN since 2026-12-25 (`/music/artist`), so
        // an old link goes on to it. Only the listing tells an artist from a
        // playlist maker or a publisher of podcasts or videos: those stay here,
        // as does a feed that lists nothing or could not be read. `replace`:
        // Back must not land on this link and be sent forward again. Never for a
        // reader who left while it loaded, or who opened a show here meanwhile.
        if (gone) return;
        if (collection.feeds.some(isMusicMedium) && !useApp.getState().selectedPodcast) {
          router.replace(artistHref(feedUrl));
          return;
        }
        setPublisherAlbums(collection.feeds);
        setPublisherListed(collection.listed);
        setPublisherNoPi(collection.couldNotAskPi);
      } catch { if (gen === publisherGen.current) { setPublisherError(true); setPublisherAlbums([]); } }
      finally { if (gen === publisherGen.current) setPublisherLoading(false); }
    })();
    return () => { gone = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * What a publisher's children are CALLED.
   *
   * "albums" was hardcoded, and a publisher feed of `musicL` playlists — which
   * is what ChadF's musicL publisher is — then advertised "9 albums" over nine
   * things that are not albums. Derived from what actually came back rather than
   * from the publisher's own medium, because the publisher tag says `publisher`
   * either way and only the children know what they are.
   */
  const publisherChildWord = !publisherAlbums?.length
    ? 'feeds'
    : publisherAlbums.every(isPlaylistMedium)
      ? 'playlists'
      : publisherAlbums.every((p) => isMusicMedium(p))
        ? 'albums'
        : 'feeds';

  function clearPublisher() {
    publisherGen.current++;
    setPublisherSource(null);
    setPublisherAlbums(null);
    setPublisherLoading(false);
    setPublisherError(false);
  }

  // Referentially stable — it's an effect dependency inside <SearchBar>.
  // An inline arrow here loops: empty query → onResults([], '') → setState →
  // new arrow → effect refires. (setFeeds/setQuery are stable state setters;
  // setSelected is a stable Zustand action.)
  const handleResults = useCallback((f: Podcast[], q: string, info: SearchInfo) => {
    setFeeds(f);
    setQuery(q);
    setSearchInfo(info);
    clearPublisher();
    // Deliberately does NOT change which view is showing — see
    // handleQueryChange. Results arriving is the wrong moment to navigate on:
    // this callback runs for a response the user may have abandoned several
    // keystrokes ago, and `SearchBar`'s generation counter only suppresses
    // OUT-OF-ORDER results, not ones that are still the newest for a query the
    // user has moved on from. Resetting here let the newest response land
    // moments after a click into a show and throw the user back out of it.
  }, []);

  /**
   * A search must LEAVE the drilled-in views, not just refill `feeds` behind
   * them. The results section is a ternary that checks discussion → episode →
   * detail before it ever reaches the branch that renders `feeds`, and the
   * search bar is rendered on all of them — so typing a new query from a show
   * page fetched, matched and stored results that nothing on screen could
   * display. The bar looked dead: the old query stayed in the input, the same
   * show stayed open, and there was no error anywhere to notice.
   *
   * `setSelected(null)` is the one lever that exits all three (selectPodcast
   * clears selectedEpisode and discussionEpisode too). It hangs off the EDIT
   * rather than off the results because the edit is the user's own action:
   * it can't arrive late, and it can't be for a query they've abandoned.
   * Clearing the box is an edit too, which is the old `!f.length` half.
   *
   * Read through getState() rather than the subscribed `selected`, so the
   * callback stays stable and a keystroke on the home page — where there is
   * nothing to leave — doesn't touch the store at all.
   */
  const handleQueryChange = useCallback(() => {
    const st = useApp.getState();
    if (st.selectedPodcast || st.selectedEpisode || st.discussionEpisode) setSelected(null);
  }, [setSelected]);

  /**
   * Changing the content type is an edit of what the query MEANS, so it goes
   * through `handleQueryChange` exactly as a keystroke does.
   *
   * Without that, picking a type from inside a show refetches and refills
   * `feeds` behind a view whose ternary never reaches the branch that renders
   * them — the show stays open, the menu updates, and nothing else moves. That
   * is the same bug the search box itself had before `onQueryChange` existed,
   * and it reads the same way: a dead control.
   *
   * Both callers land here — the menu in <SearchBar> and the empty state's way
   * back to ALL — which is the whole reason this state is lifted.
   */
  const changeType = useCallback((t: SearchType) => {
    setSearchType(t);
    handleQueryChange();
  }, [handleQueryChange]);

  const handleSelect = useCallback(async (p: Podcast) => {
    if (p.medium === 'publisher') {
      setPublisherSource(p);
      setPublisherAlbums(null);
      setPublisherError(false);
      setPublisherListed(0);
      setPublisherNoPi(false);
      setPublisherLoading(true);
      const gen = ++publisherGen.current;
      try {
        if (!p.url) { setPublisherAlbums([]); return; }
        const collection = await loadCollection(p.url);
        if (gen !== publisherGen.current) return;
        if (!collection) { setPublisherError(true); setPublisherAlbums([]); return; }
        setPublisherAlbums(collection.feeds);
        setPublisherListed(collection.listed);
        setPublisherNoPi(collection.couldNotAskPi);
      } catch {
        if (gen !== publisherGen.current) return;
        setPublisherError(true);
        setPublisherAlbums([]);
      } finally {
        if (gen === publisherGen.current) setPublisherLoading(false);
      }
    } else {
      setSelected(p);
    }
  }, [setSelected]);

  function goHome() {
    setFeeds([]);
    setSelected(null);
    setQuery('');
    setLoading(false);
    // The type resets with everything else. `searchKey` remounts the box, so
    // leaving this set would put the app back on the home page with a filter
    // still on and an empty box — and now that the filter is folded into a
    // menu, nothing on screen would be showing it either.
    setSearchType('all');
    setSearchInfo({ type: 'all', total: 0 });
    setSearchKey((n) => n + 1);
    clearPublisher();
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
  }

  /**
   * Back and forward between entries of THIS page put that entry's view back.
   *
   * Only on this page's own path (`/`, or the detail route): a step to another
   * route is Next.js's, and this page unmounts. A step INTO it from another
   * route is the mount path (`landedOn`).
   *
   * `flushSync`, because the view is two kinds of state — the store half and the
   * publisher aside, which is this component's — and the mirror effect above
   * PUSHES on any change once landed. Committed separately, the first half
   * would show it a view that is neither entry's, and it would push that. In
   * one commit the mirror sees exactly the entry's view, finds the URL already
   * says so, and writes nothing.
   *
   * An entry this page has no record of (`viewForEntry` → null) names a show
   * only its URL can describe now, and the restore that reads a URL runs on
   * load — so it reloads.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = (e: PopStateEvent) => {
      if (window.location.pathname !== ownPath) return;
      const view = viewForEntry(e.state, window.location.href);
      if (!view) { window.location.reload(); return; }
      // A detail route has no empty view to step to (see the replace above).
      if (tab && !view.selectedPodcast) { router.replace(TAB_ORIGIN[tab].path); return; }
      flushSync(() => {
        applyStoreView(view);
        if ((view.publisher?.url ?? null) === (publisherSource?.url ?? null)) return;
        if (view.publisher) void handleSelect(view.publisher);
        else clearPublisher();
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [publisherSource, handleSelect, ownPath, tab, router]);
  // Favorites moved to `/favorites`, and the `mounted` gate this page used to
  // carry went with them: it existed solely because `hasFavorites` fed
  // `showLeftRightLayout`, and lib/store.ts hydrates `favorites` from
  // localStorage at MODULE scope — `{}` on the server, already populated on the
  // client before React hydrates — so a returning user's first client render
  // disagreed with the server HTML and React 19 threw this subtree away. Every
  // term below is in-memory and null on both sides, so the hazard is gone
  // rather than merely moved. The gate now lives in <FavoritesPage>, which is
  // the surface that actually reads those maps.
  /**
   * The vocabulary for the lane that produced what is on screen.
   *
   * Read from `searchInfo`, never from `searchType`: the selector moves on the
   * click and the rows arrive a round trip later, so what the menu names is a
   * claim about the future while these two sentences are claims about the list
   * underneath them.
   */
  const applied = SEARCH_TYPES.find((s) => s.type === searchInfo.type) ?? SEARCH_TYPES[0];
  const resultNoun = applied.noun;

  /**
   * What an empty result set says.
   *
   * Under ALL it is the sentence that has always been there — a genuine "the
   * index did not match this phrase". Under a narrowed type that sentence is
   * FALSE: the
   * index may hold plenty for the query and none of it music, and printing "no
   * results" makes a filter the user applied look like an absence in Podcast
   * Index. It is the same distinction `<FavoritesPage>` draws between a filter
   * that matches nothing and an empty library, and the same reason
   * `<EmptyLibrary>` takes a `degraded` flag: withholding while asserting the
   * opposite is worse than withholding.
   *
   * So the narrowed form names the lane, keeps the true cross-type count on
   * screen, and offers the way out — a control, not a suggestion to go and find
   * one. `total` is only shown when we actually learned it: a fetch that threw
   * reports 0, and an invented number here would be the same kind of confident
   * wrong answer.
   */
  //
  // A search that got NO ANSWER outranks both: it is not a result, so neither
  // sentence about an empty result may print (full-code review 2026-11-19).
  const emptyState = searchInfo.failed ? (
    <div className="flex flex-col items-start gap-2" role="status">
      <p className="text-muted text-sm">
        {searchInfo.failed === 'busy'
          ? 'Search is busy right now, so “' + query + '” was not looked up. Wait a moment, then try again.'
          : 'Search didn’t answer, so “' + query + '” was not looked up.'}
      </p>
      <Chip active={false} onClick={() => setSearchRetry((n) => n + 1)}>
        ↻ try again
      </Chip>
    </div>
  ) : searchInfo.type === 'all' ? undefined : (
    <div className="flex flex-col items-start gap-2">
      <p className="text-muted text-sm">
        No {applied.noun} match “{query}”.
        {searchInfo.total > 0 && ` ${searchInfo.total} result${searchInfo.total === 1 ? '' : 's'} across all types.`}
      </p>
      <Chip active={false} onClick={() => changeType('all')}>
        ← search all types
      </Chip>
    </div>
  );

  /**
   * `query` is in here, and it has to be: without it a search that matches
   * NOTHING takes the whole panel off the screen.
   *
   * The terms were `loading || feeds.length > 0 || …`, so the moment a request
   * settled with no rows the aside stopped rendering — and the aside is what
   * holds both the count line and `<PodcastResults>`' empty state. The result on
   * screen was the hero, the live-streams row, and no acknowledgement of the
   * search at all: the "no results yet" sentence flashed during the fetch and
   * then vanished at exactly the moment it became true. The inner gate one level
   * down has always included `query` for this reason; this one had not.
   *
   * It matters more now, because a narrowed search is a much easier way to reach
   * zero rows, and the sentence that belongs there is the one explaining that a
   * filter — not Podcast Index — is why the list is empty.
   */
  const showLeftRightLayout = loading || !!query || feeds.length > 0 || selected || !!publisherSource;
  const inDetailView = !!selected;
  const inDiscussion = useApp((s) => !!s.discussionEpisode);
  const inEpisodeDetail = useApp((s) => !!s.selectedEpisode);
  const drilledIn = inDetailView || inEpisodeDetail || inDiscussion;
  // The words of a show's search box wait for the way back from its episode, not for another show.
  const openShowId = selected?.id;
  useEffect(() => () => keepSearch(OPEN_LIST, ''), [openShowId]);
  // The show page's back control: the page that handed the show over, else on
  // a detail route the tab's first page (`TAB_ORIGIN`), else none ("← back to
  // results", on `/`).
  const backTarget = showOrigin ?? (tab ? TAB_ORIGIN[tab] : null);
  // The line answers the link it came with, once: opening anything clears it.
  useEffect(() => { if (drilledIn) { playlistLinkSpent.current = true; setPlaylistLinkOff(false); } }, [drilledIn]);

  return (
    // NO min-h-screen AND NO BOTTOM PADDING. `<body>` already carries
    // `min-h-screen`, and the layout footer's `calc(var(--dock-b) + 7rem)` is
    // the one clearance under every route — this main had both on top of it, so
    // a page with one search result still scrolled ~490px of nothing.
    <main>
      {/* Shared with /favorites — see <AppHeader> for why the wordmark is a
          button here and a link everywhere else, and for the 71px it owes
          `--app-header-h`. */}
      {/* No `onHome` on a detail route: there the wordmark is the plain link
          home every other route has, and `goHome` would clear the view in place
          and leave the visitor on an empty detail route. */}
      <AppHeader onHome={tab ? undefined : goHome} />

      {/* A detail route: no hero and no search, so the show starts under the
          header. Its one level-1 heading names the tab, as each tab's other
          pages do with their big title; the show's own title follows it. */}
      {tab && <h1 className="sr-only">{tab === 'music' ? 'Music' : 'Podcasts'}</h1>}
      {artistWait && <p role="status" className="max-w-7xl mx-auto px-safe pt-6 text-sm text-muted">loading the artist…</p>}

      {/* Hero. From lg: a drilled-in view (show, episode, discussion) drops
          the headline from SIGHT and keeps it for screen readers: at 1440px
          the three words and their margin cost ~180px above every show and
          episode, and the search box below is the part still in use there. */}
      {!tab && (
      <section className={`max-w-7xl mx-auto px-safe pt-10 pb-6 ${drilledIn ? 'lg:pt-6' : ''}`}>
        {/* An <h1>: this is the home page's one top-level heading, and every
            other route has one. The document outline started at level 2 here
            (with the wordmark a <button>), so a screen reader's heading list
            had no level-1 entry on `/`. `.headline` carries the styling. */}
        <h1 className={`headline text-4xl sm:text-6xl lg:text-7xl drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)] ${drilledIn ? 'lg:sr-only' : ''}`}>
          search<span className="text-bolt">.</span>{' '}
          listen<span className="text-bolt">.</span>{' '}
          <span className="text-bolt animate-bolt">boost</span><span className="text-bone">.</span>
        </h1>
        {/* Load-bearing for Google OAuth verification, not just marketing copy:
            the app home page must "fully describe your app's functionality" and
            "explain with transparency the purpose for which your app requests
            user data". The headline above is three words and carries neither.
            Hidden in the drilled-in views (show / episode / discussion) so it's
            landing copy rather than a permanent banner — deliberately NOT gated
            on `showLeftRightLayout`, because that flips on stored favorites and
            a compliance-critical string shouldn't disappear based on
            localStorage.

            REMOVED ON REQUEST, 2026-08-20: a second sentence naming the
            optional Google sign-in, the Nostr identity it mints, the encrypted
            Drive backup, and that we never see the key or the PIN. That
            sentence was the "purpose for which your app requests user data"
            half of the requirement above, and the app still requests the Drive
            scope — so this page now satisfies the functionality half only.
            app/privacy/page.tsx still carries the full disclosure, which meets
            the separate privacy-policy-URL requirement but is NOT the home-page
            one. If Google re-reviews the consent screen (a re-submission or a
            scope change triggers one), restore it here first. */}
        {!inDetailView && !inEpisodeDetail && !inDiscussion && (
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-bone/80">
            Search Podcasting 2.0 shows, stream episodes, and send Lightning boosts straight
            to creators — no account, no middleman.
          </p>
        )}
        {playlistLinkOff && !drilledIn && (
          <p role="status" data-testid="playlist-link-off" className="mt-4 max-w-xl border border-line px-3 py-2 text-sm leading-relaxed text-bone">
            Saving playlists is off on this site for now, so this playlist link opens nothing here.
          </p>
        )}
        {nostrLinkNote && !drilledIn && (
          <p role="status" data-testid="nostr-playlist-link" className="mt-4 max-w-xl border border-line px-3 py-2 text-sm leading-relaxed text-bone flex flex-wrap items-center gap-3">
            <span>{nostrLinkNote.text}</span>
            {nostrLinkNote.retry && (
              <button type="button" className="btn-ghost btn-compact" onClick={() => window.location.reload()}>↻ RETRY</button>
            )}
          </p>
        )}
        <div className={`mt-8 max-w-xl ${drilledIn ? 'lg:mt-0' : ''}`}>
          <SearchBar
            key={searchKey}
            type={searchType}
            onTypeChange={changeType}
            onResults={handleResults}
            onLoading={setLoading}
            onQueryChange={handleQueryChange}
            retryKey={searchRetry}
          />
          {/* BROWSE DEMU sat here from 2026-12-03 to layout B (2026-12-08): DeMu
              is a page of the Music tab now (`<MusicNav>`), and Home is search
              all and the Nostr feed (Chad: "Main page is still the search all
              and Nostr feed but there is a music section with this new music
              addition, DeMu and playlist"). The search's DEMU type and its
              "browse all DeMu →" link stay. */}
          {/* Still here after the favorites panel moved to /favorites, and it
              has to be: hearts render all over this page — search results, the
              podroll, the episode detail view, the layout-mounted fullscreen
              player — so a user toggling one during a degraded read is being
              silently withheld from right here. Its old slot was inside the
              panel that just went away. Unconditional now rather than gated on
              a panel; the component self-hides unless signed in AND degraded. */}
          {/* `empty:hidden`: the notice is null almost always, and an empty
              box's margin was part of the gap above the Nostr feed. */}
          <div className="mt-3 empty:hidden">
            <FavoritesSyncNotice />
          </div>
        </div>
      </section>
      )}

      {/* The Music playlists section (BROWSE PLAYLISTS, + MAKE PLAYLIST) sat here
          until layout B (2026-12-08): Playlists is a page of the Music tab now
          (`<MusicNav>`), one tap from every route, so Home no longer has to be
          its way in. The search box's Playlists lane stays. */}

      {/* Results grid. Only when it has something to draw: idle, its empty
          box and padding sat between the search and the Nostr feed (Chad,
          2026-12-08: "We could close that gap between search and the Nostr
          feed"). */}
      {(drilledIn || showLeftRightLayout) && (
      <section className={`max-w-7xl mx-auto px-safe ${tab ? 'pt-6 [--band-reach:1.5rem]' : 'pt-2 [--band-reach:0.5rem]'}`}>
        {/* The sync notice sits in the hero on `/`; a detail route has none,
            and its hearts are on this page. */}
        {tab && (
          <div className="mb-3 empty:hidden">
            <FavoritesSyncNotice />
          </div>
        )}
        {inDiscussion ? (
          <DiscussionView />
        ) : inEpisodeDetail ? (
          <EpisodeDetailView />
        ) : inDetailView ? (
          // Detail "page" — once a podcast is picked, the search aside hides so
          // the episode list + per-podcast Nostr feed get the full viewport.
          //
          // The back control has TWO forms, because a show is no longer only
          // ever opened from this page. `/favorites` and `/npub/<npub>` open
          // one by setting the store and navigating here, and for them
          // "← back to results" named a results list the visitor had never seen
          // while offering no way back to the page they actually came from — a
          // dead end that reads as a broken button. `showOrigin` (lib/store.ts)
          // carries the answer; it is null for every ordinary selection, since
          // `selectPodcast` clears it.
          //
          // The origin form is a real <Link>, so the browser gets a real
          // navigation, and it deliberately does NOT clear the selection: the
          // store is what makes stepping back into the show cheap, and
          // <AppHeader>'s wordmark already clears it on that route.
          //
          // A plain click STEPS BACK when the entry behind is the origin page
          // (`stepBackToOrigin`), like every other back control on this page
          // (`backOr`): pushed, the origin landed on top of the show, and the
          // browser's back button reopened the show just left. A modified click
          // (new tab, new window) stays the browser's.
          //
          // PINNED under the header while the list scrolls (`<BackBand>`).
          <div>
            <BackBand>
              {backTarget ? (
                <Link
                  href={backTarget.path}
                  className="btn-ghost hit-44 text-xs w-fit"
                  aria-label="Back"
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    if (stepBackToOrigin(backTarget.path)) e.preventDefault();
                  }}
                >
                  ← back to {backTarget.label}
                </Link>
              ) : (
                <button
                  onClick={() => backOr(NO_SELECTION, () => setSelected(null))}
                  className="btn-ghost hit-44 text-xs"
                  aria-label="Back"
                >
                  ← back to results
                </button>
              )}
            </BackBand>
            <section className="card p-4 min-h-[40vh]">
              <EpisodeList
                feedId={selected!.id}
                feedUrl={selected!.isPreview ? selected!.url : undefined}
                playlistUrl={isPlaylistMedium(selected!) ? selected!.url : undefined}
              />
            </section>
          </div>
        ) : showLeftRightLayout ? (
          // Browse mode: just the aside. Clicking a row flips to detail view
          // (`inDetailView` branch above) so this layer never needs to host
          // an episode pane.
          <aside className="card p-3 max-h-[70vh] overflow-y-auto">
            {publisherSource ? (
              <>
                <button
                  type="button"
                  onClick={() => backOr({ publisher: null }, clearPublisher)}
                  className="btn-ghost text-xs mb-2 px-1"
                >
                  ← {publisherSource.title}
                </button>
                {/* No count while it failed: "0 feeds" over a load error states
                    as fact the very thing we just said we could not determine. */}
                {!publisherError && (
                  <div className="text-[11px] uppercase tracking-widest text-muted mb-2 px-1">
                    {publisherLoading
                      ? `loading ${publisherChildWord}…`
                      // "N of M" whenever children dropped out. The bare number
                      // is a statement about the collection, and the route drops
                      // a child it can neither find in PI nor read from RSS —
                      // right, since one dead entry must not cost the reader the
                      // other nine, but it leaves the survivors indistinguishable
                      // from the whole. Reported as "4 playlists" over a
                      // collection of eleven while PI was rate limiting.
                      : (publisherAlbums?.length ?? 0) < publisherListed
                        ? `${publisherAlbums?.length ?? 0} of ${publisherListed} ${publisherChildWord}`
                        : `${publisherAlbums?.length ?? 0} ${publisherChildWord}`}
                  </div>
                )}
                {publisherLoading ? null : publisherError ? (
                  <p className="text-sm py-4 px-1 flex flex-wrap items-center gap-3">
                    <span className="text-muted">couldn&apos;t load these — check your connection</span>
                    <button
                      type="button"
                      onClick={() => { if (publisherSource) handleSelect(publisherSource); }}
                      className="btn-ghost btn-compact"
                    >
                      ↻ RETRY
                    </button>
                  </p>
                ) : !publisherAlbums?.length ? (
                  // Not "no INDEXED albums": the route reads a child straight
                  // from its RSS when Podcast Index has never seen it. But an
                  // empty list is only "listed nothing" when `listed` is ALSO
                  // zero — otherwise the feed named children and every one of
                  // them failed to resolve, which is the opposite claim.
                  publisherListed > 0 ? null : (
                    <p className="text-muted text-sm py-4 px-1">this publisher feed lists nothing</p>
                  )
                ) : (
                  // `piUnasked`: with PI rate limiting every child comes back
                  // from RSS as `isPreview`, and without this each row is
                  // stamped NOT IN PI — a claim about the feed built out of our
                  // own failure to ask. Reported as "why does it say not in PI
                  // when some are?".
                  <PodcastResults feeds={publisherAlbums} selected={null} piUnasked={publisherNoPi} onSelect={(p) => { clearPublisher(); setSelected(p); }} />
                )}
              </>
            ) : (
              // The noun follows the lane that produced the rows, not what
              // the menu names — "12 albums" has to be true of the twelve rows
              // under it, and during a round trip those two disagree.
              <div className="text-[11px] uppercase tracking-widest text-muted mb-2 px-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span>{loading ? 'searching…' : searchInfo.failed ? 'no answer' : query ? `${feeds.length} ${resultNoun}` : 'feeds'}</span>
                {/* The DEMU type is a filter over Podcast Index's ranked rows,
                    so a broad word comes back short (`bitcoin`: 0 under DEMU,
                    11 on /demu). This hands the same words to /demu, whose list
                    holds every DeMu album. Beside the count, never under the
                    search input — that space is the npub suggestion's and the
                    nsec warning's (docs/ui.md). Read from `searchInfo`, so it
                    names the type the server applied. */}
                {!loading && searchInfo.type === 'demu' && (
                  <Link
                    href="/demu"
                    onClick={() => { demuView.query = query; demuView.shown = 0; demuView.scrollY = 0; }}
                    className="normal-case tracking-normal text-bolt underline underline-offset-2 inline-flex min-h-6 items-center"
                  >
                    browse all DeMu →
                  </Link>
                )}
              </div>
            )}
            {/* Search results only, now that favorites have their own route.
                `showLeftRightLayout` no longer flips on stored favorites, so
                reaching this branch means the user is searching or browsing a
                publisher — there is no third thing for the aside to hold. */}
            {!publisherSource && (query || feeds.length > 0 || loading) ? (
              <>
                <PodcastResults
                  feeds={feeds}
                  selected={null}
                  onSelect={handleSelect}
                  // A stored community playlist is `isPreview` because it is not a
                  // Podcast Index record, not because PI was asked and missed it.
                  piUnasked={(p) => !!communityIdFromFeedUrl(p.url)}
                  empty={emptyState}
                />
                {/* After the search's own rows and its empty sentence, and only
                    once they have settled: a typo match is a second, local
                    answer and must not read as Podcast Index's. docs/ui.md,
                    "Typo matches from your saved shows". */}
                {!loading && (
                  <SavedShowMatches query={query} listed={feeds} type={searchInfo.type} onSelect={handleSelect} />
                )}
              </>
            ) : null}
          </aside>
        ) : null}
      </section>
      )}

      {/* Idle, the hero's pb-6 and this pt-2 make 32 px, the hero's own gap
          above the search (mt-8). Under results or an open episode it keeps
          pt-12. */}
      {!tab && entryResolved && !inDetailView && (
        <section className={`max-w-7xl mx-auto px-safe ${drilledIn || showLeftRightLayout ? 'pt-12' : 'pt-2'}`}>
          {/* Alpha only (NEXT_PUBLIC_CLIPS): the five newest listener clips, above
              the boosts. Mounted on scroll, as the feed below it, and nothing
              while there is no clip. */}
          {CLIPS_ON && (
            <DeferredOnScroll>
              <HomeClips />
            </DeferredOnScroll>
          )}
          <GlobalNostrFeed />
        </section>
      )}
    </main>
  );
}
