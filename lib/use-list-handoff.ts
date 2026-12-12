'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useApp } from './store';
import { loadEpisodeFromFeed, resolvePodcastByGuid } from './podcast-meta';
import { detailPathFor } from './tabs';
import { rememberListPlace } from './list-place';
import type { Episode, FavoriteEpisode, Podcast } from './types';

/** Where the show page's "← back to …" control returns: a route and the word it shows. */
export type ShowOrigin = { path: string; label: string };

/**
 * The handoff from a list page to a show — shared by /favorites, the New
 * lists, the Saved pages, Top and Recommended, so it exists once. A Music or a
 * Podcasts page opens the show under its own tab (`detailPathFor`), every other
 * page on `/`. `origin` is the page the show's back control returns to;
 * pass a module-level constant, so it is the same object on every render.
 */
export function useListHandoff(origin: ShowOrigin): {
  openFeed: (p: Podcast) => void;
  openNewEpisode: (e: Episode) => Promise<void>;
  openItem: (ep: FavoriteEpisode) => Promise<void>;
} {
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const syncSelectedPodcast = useApp((s) => s.syncSelectedPodcast);
  const openEpisode = useApp((s) => s.openEpisode);
  const router = useRouter();
  /**
   * Where the show opens: under the origin's tab for a Music or a Podcasts page
   * (`/music/view`, `/podcasts/view`), else `/` (`/favorites`). The one rule
   * is `detailPathFor` (lib/tabs.ts, `check:tabs`).
   */
  const showPath = detailPathFor(origin.path);
  /**
   * Fetch the detail route's page now, while the list is on screen. The
   * hand-off is a bare push with the show in the store, so the router needs
   * that page's RSC payload at the tap; offline it cannot fetch it, and its
   * fallback is a document load, which drops the store (the precached
   * document then has nothing to show). `router.prefetch` is a FULL prefetch
   * here (Next 15, no segment cache), kept for the router's stale time, so a
   * Saved tile tapped offline soon after the page loaded still opens its show.
   * `/` is left as it was.
   */
  useEffect(() => {
    if (showPath !== '/') router.prefetch(showPath);
  }, [router, showPath]);

  /**
   * Open a favorited feed: set the selection, then go to the show's route.
   *
   * The show and episode views are `<HomePage>` state, so this is a handoff
   * rather than a navigation with a payload. Setting the store rather than
   * pushing `/?podcast=<guid>` is the safe direction: the store is
   * module-level and survives the route change, and `<HomePage>`'s restore
   * effect early-returns whenever a selection is already set — so a user who
   * had opened any show earlier in the session would have had their param
   * silently ignored and landed back on that show. `<HomePage>`'s own
   * selection-to-URL mirror then writes `?podcast=` for them, so the address
   * bar still ends up shareable.
   *
   * It also keeps working during a Podcast Index outage. A URL handoff would
   * route back through `resolvePodcastByGuid` and land on a blank home page,
   * which is the failure mode this repo has already paid for once.
   */
  function openFeed(p: Podcast): void {
    selectPodcast(p);
    // AFTER selectPodcast, never before: that action clears `showOrigin` so an
    // ordinary selection resets it without knowing the field exists. The show
    // page's back control reads this to offer a return HERE — it used to say
    // "← back to results" and clear the selection in place, which on this path
    // named a results list the visitor had never seen and left no way back to
    // the library they came from.
    setShowOrigin(origin);
    // Back returns to this list at this place (lib/list-place.ts).
    rememberListPlace();
    router.push(showPath);
  }

  /**
   * Open a NEW EPISODES row — the same handoff as `openItem`, from a different
   * shape. Those rows are Podcast Index's indexed record, so they carry a
   * `feedId` and a guid and nothing else this page can trust: no value block,
   * no `valueTimeSplits` (see `<NoteQueueButton>`'s note in that section). The
   * show goes up first and unconditionally, for the three reasons `openItem`
   * (below) gives, and the episode follows once the feed has answered.
   *
   * IT LIVES HERE rather than in `<FavoritesNewEpisodes>` because this is where
   * the three halves of the handoff already are — `selectPodcast`, then
   * `setShowOrigin`, then `router.push(showPath)` — and a second copy is how one of
   * them goes missing. It moved here from `favorites-page.tsx` when the section
   * moved to /new (layout E, 2026-12-05): the origin is now a parameter, so the
   * back control names the page the reader really came from. A row with no guid still opens its SHOW: that is the
   * page the reader asked for minus one step, not a dead control.
   */
  async function openNewEpisode(e: Episode): Promise<void> {
    if (!e.feedId) return;
    // The SHOW's name from the reader's own favorite, as the row itself does:
    // these records carry no `feedTitle`, so `e.title` put the EPISODE's title
    // in the show header, where it stayed if the feed never answered.
    const fav = Object.values(useApp.getState().favorites).find((f) => f.id === e.feedId);
    selectPodcast({
      id: e.feedId,
      podcastGuid: e.podcastGuid ?? fav?.podcastGuid,
      title: e.feedTitle || fav?.title || e.title || '',
      image: e.feedImage ?? fav?.image ?? e.image,
    });
    setShowOrigin(origin); // see openFeed
    rememberListPlace();
    router.push(showPath);
    if (!e.guid) return;
    const loaded = await loadEpisodeFromFeed(e.feedId, e.guid);
    if (!loaded) return;
    // A second tap (or BACK) during the fetch wins — `openItem` says why.
    const selected = useApp.getState().selectedPodcast;
    if (!selected || selected.id !== e.feedId) return;
    syncSelectedPodcast(loaded.podcast);
    if (loaded.episode) openEpisode(loaded.episode);
  }


  /**
   * Open a favorited item. Same handoff, one step longer. It moved here from
   * `favorites-page.tsx` when the Saved pages (2026-12-08) opened the same rows:
   * a second copy is how one of the three halves goes missing.
   *
   * The show goes up FIRST and unconditionally: it is what the user sees while
   * the feed loads, it is where they land if the episode can't be found, and
   * `selectPodcast` clears `selectedEpisode`, so opening the episode before it
   * would immediately undo itself. It also means `<EpisodeList>` mounts on `/`
   * and fetches the same feed alongside this call — that looks like waste and
   * isn't, because `<EpisodeList>` is the only writer of `episodeQueue`, which
   * is what `<TransportControls>` computes prev/next from.
   */
  async function openItem(ep: FavoriteEpisode) {
    const { feedGuid } = ep;
    // feedId is present for anything this device resolved through PI. An entry
    // synced from another app before its backfill ran has only the guid, so
    // fall back to resolving it on demand.
    if (!feedGuid) return;
    const podcast: Podcast | null = ep.feedId
      ? {
          id: ep.feedId,
          podcastGuid: feedGuid,
          title: ep.podcastTitle ?? ep.title ?? '',
          image: ep.image,
          url: ep.feedUrl,
        }
      : await resolvePodcastByGuid(feedGuid);
    if (!podcast) return;
    selectPodcast(podcast);
    setShowOrigin(origin); // see openFeed
    rememberListPlace();
    router.push(showPath);
    const loaded = await loadEpisodeFromFeed(podcast.id, ep.itemGuid);
    if (!loaded) return;
    // A second tap (or a tap on BACK) during the fetch must win — otherwise a
    // slow response drags the user into an episode of a show they already left.
    // Compares ids, not mount identity, so it holds across the navigation.
    const selected = useApp.getState().selectedPodcast;
    if (!selected || selected.id !== podcast.id) return;
    // Fill in the RSS-derived funding/medium/podroll the by-guid resolve
    // doesn't carry, so the episode page shows the same SUPPORT link it would
    // if opened from the show.
    syncSelectedPodcast(loaded.podcast);
    // No episode means the feed doesn't list this guid (PI returns the latest
    // 50), which is a real state for an old favorite. The show page is already
    // on screen — leave them there rather than assembling an episode out of the
    // display cache.
    if (loaded.episode) openEpisode(loaded.episode);
  }

  return { openFeed, openNewEpisode, openItem };
}
