'use client';

import { useRouter } from 'next/navigation';
import { useApp } from './store';
import { loadEpisodeFromFeed } from './podcast-meta';
import type { Episode, Podcast } from './types';

/** Where the show page's "← back to …" control returns: a route and the word it shows. */
export type ShowOrigin = { path: string; label: string };

/**
 * The handoff from a list page to a show on `/` — shared by /favorites and /new
 * so it exists once. `origin` is the page the show's back control returns to;
 * pass a module-level constant, so it is the same object on every render.
 */
export function useListHandoff(origin: ShowOrigin): {
  openFeed: (p: Podcast) => void;
  openNewEpisode: (e: Episode) => Promise<void>;
} {
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const syncSelectedPodcast = useApp((s) => s.syncSelectedPodcast);
  const openEpisode = useApp((s) => s.openEpisode);
  const router = useRouter();

  /**
   * Open a favorited feed: set the selection, then go home.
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
    router.push('/');
  }

  /**
   * Open a NEW EPISODES row — the same handoff as `openItem`, from a different
   * shape. Those rows are Podcast Index's indexed record, so they carry a
   * `feedId` and a guid and nothing else this page can trust: no value block,
   * no `valueTimeSplits` (see `<NoteQueueButton>`'s note in that section). The
   * show goes up first and unconditionally, for the three reasons `openItem`
   * (components/favorites-page.tsx) gives, and the episode follows once the feed has answered.
   *
   * IT LIVES HERE rather than in `<FavoritesNewEpisodes>` because this is where
   * the three halves of the handoff already are — `selectPodcast`, then
   * `setShowOrigin`, then `router.push('/')` — and a second copy is how one of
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
    router.push('/');
    if (!e.guid) return;
    const loaded = await loadEpisodeFromFeed(e.feedId, e.guid);
    if (!loaded) return;
    // A second tap (or BACK) during the fetch wins — `openItem` says why.
    const selected = useApp.getState().selectedPodcast;
    if (!selected || selected.id !== e.feedId) return;
    syncSelectedPodcast(loaded.podcast);
    if (loaded.episode) openEpisode(loaded.episode);
  }

  return { openFeed, openNewEpisode };
}
