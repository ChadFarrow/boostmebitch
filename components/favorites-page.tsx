'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Event as NostrEvent } from 'nostr-tools';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { clearShowSelection, useApp } from '@/lib/store';
import { storage, type FavView } from '@/lib/storage';
import { BRAND } from '@/lib/brand';
import {
  backupRefusal, backupSummary, favoritesBackupFilename, parseFavoritesBackup,
  serializeFavoritesBackup,
} from '@/lib/favorites-export';
import {
  auditHalves, auditSummary, favoriteIds, type PrivateOnlyEntry,
} from '@/lib/favorites-audit';
import {
  fetchFavoritesList, hydrateFavorites, publishFavoritesTags, resolvePublishRelays,
  syncFavoritesNow,
} from '@/lib/nostr';
import {
  EMPTY_PARSED, baselineOfList, checkRestore, massRemoval, parseFavoritesList, repairsProblem,
  restoreFeedGuids, restoreTags, type ParsedList, type RestoreCheck, type RestoreFeedFact, type RestoreFinding,
  type RestoreRepair,
} from '@/lib/nostr/favorites-list';
import { getErrorMessage } from '@/lib/util';
import { closedService, itemOnClosedHost } from '@/lib/moved-feeds';
import {
  loadEpisodeFromFeed, lookupFeedGuids, resolveEpisodeByGuid, resolvePodcastByGuid,
  warmEpisodeCache, warmPodcastCache,
} from '@/lib/podcast-meta';
import { FavoritesSyncNotice } from '@/components/favorites-sync-notice';
import { FavoritesNewEpisodes } from '@/components/favorites-new-episodes';
import { FavoritesNewMusic } from '@/components/favorites-new-music';
import { MutesSyncNotice } from '@/components/mutes-sync-notice';
import { FavoritesPrivacyControl } from '@/components/favorites-privacy';
import {
  OpmlImportControls, OpmlImportPanel, OpmlLibraryImport, useOpmlImport, type OpmlImporter,
} from '@/components/favorites-opml';
import { saveFile } from '@/lib/save-file';
import { SelectMenu, type SelectOption } from '@/components/select-menu';
import { DeviceFavoriteRows, FavoriteFeedRows, FavoriteItemRows, sortFavorites } from '@/components/lists/favorites';
import { useDeviceFavorites } from '@/lib/device-favorites';
import { FavoritesShuffleButton } from '@/components/favorites-shuffle-button';
import { displayMedium, lacksMediumOrImage, useParentFeeds } from '@/lib/use-parent-media';
import {
  groupByMedium, feedNoun, itemNoun, splitLabels, crossSplitLabel,
  useCollapsedGroups, CollapsibleHeading,
} from '@/components/lists/grouping';
import type { Episode, FavoriteEpisode, FavoritePodcast, Podcast } from '@/lib/types';

/**
 * The favorites library at `/favorites`.
 *
 * It replaces a `max-h-[70vh]` aside on the home page that was collapsed by
 * default and showed twelve rows per medium. That was survivable at a dozen
 * favorites and not at two hundred, which is the size of a real list — and
 * favorites are the app's most consequential local state, being what gets
 * published to the shared kind:10333 event.
 *
 * Three things it inherits and must not lose:
 *
 *  - **Every entry gets a row, resolved or not.** The store maps are what gets
 *    published; a row hidden because Podcast Index didn't answer makes an
 *    outage look like the user removed something. The FILTER may hide rows,
 *    because that is the user's own action — a guard hiding them is not.
 *  - **Twelve rows at a time.** `useRevealed`'s cap is a bytes cap: each row
 *    mounts a cover against arbitrary third-party artwork.
 *  - **A degraded read must say so.** `<FavoritesSyncNotice>` sits above the
 *    controls, so neither a filter nor a folded section can hide the reason the
 *    list is short.
 */
export function FavoritesPage() {
  const favorites = useApp((s) => s.favorites);
  const favoriteEpisodes = useApp((s) => s.favoriteEpisodes);
  const identity = useApp((s) => s.identity);
  // Signed in AND the relay read came back untrustworthy. Same expression
  // <FavoritesSyncNotice> gates itself on — 'idle' is the pre-hydration and
  // signed-out state, never a failure. Read here too because the EMPTY branch
  // below must not describe a degraded read as an empty library.
  const degraded = useApp((s) => !!s.identity && s.favoritesSync === 'degraded');
  // "Not on Nostr" — chosen, not pending. See `favoritesSync` in lib/store.ts.
  const syncOff = useApp((s) => !!s.identity && s.favoritesSync === 'off');
  // Signed in and the relay read has not answered yet — 'idle' is the state
  // before `runHydrate` starts, 'loading' is while it runs, and BOTH have to
  // count. Hydration no longer begins on the same tick as the mount (it waits
  // for this account's NIP-65 write set when the device has none cached), so
  // 'idle' is a real window rather than a theoretical one.
  //
  // Signed out is excluded on purpose: favorites are local with no key to sync
  // them under, so there is no read in flight and an empty list is known
  // immediately and honestly.
  const checking = useApp(
    (s) => !!s.identity && (s.favoritesSync === 'idle' || s.favoritesSync === 'loading'),
  );
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const syncSelectedPodcast = useApp((s) => s.syncSelectedPodcast);
  const openEpisode = useApp((s) => s.openEpisode);
  const router = useRouter();

  // `mounted` gate, for the reason <AuthControl> and the old home-page panel
  // both document: lib/store.ts hydrates `favorites` from localStorage at
  // MODULE scope, which is `{}` on the server and already populated on the
  // client before React hydrates. Everything below reads those maps, so a
  // first client render that used them would disagree with the server HTML and
  // React 19 would throw this subtree away and rebuild it. It also covers
  // `useCollapsedGroups`, whose lazy initializer reads storage for the same
  // reason.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Held HERE, above both of its triggers — see `useOpmlImport`.
  const opml = useOpmlImport();

  const [view, setView] = useState(() => storage.favView.get());
  const [q, setQ] = useState('');
  // Write through on every change: these are device settings, and a favorites
  // page you left filtered to music should still be filtered to music.
  function update(patch: Partial<typeof view>) {
    const next = { ...view, ...patch };
    setView(next);
    storage.favView.set(next);
  }

  // Counts presses of the quick buttons. The scroll has to wait for the commit,
  // because the press is what changes how much sits below the controls: on the
  // old, longer list the browser would clamp to a position the new list cannot
  // hold. A counter rather than a flag, so a second press of the same button
  // scrolls again.
  const controlsRef = useRef<HTMLDivElement>(null);
  const [quickPress, setQuickPress] = useState(0);
  useEffect(() => {
    if (quickPress) controlsRef.current?.scrollIntoView({ block: 'start' });
  }, [quickPress]);

  const feedRows = useMemo(() => Object.values(favorites), [favorites]);
  const itemRows = useMemo(() => Object.values(favoriteEpisodes), [favoriteEpisodes]);
  // Playlists favorited on THIS DEVICE until PI lists them (lib/device-favorites.ts): Podcast
  // Index does not hold them, so they are not on the shared list and not in
  // `favorites`. Rendered in their own section, counted in the tabs and the
  // total as the feed half of their medium, and never handed to anything that
  // reads `podcastGuid` (the backup, OPML, the moved-feed tools).
  const deviceFavs = useDeviceFavorites(identity?.npub ?? null);
  const deviceRows = useMemo(() => Object.values(deviceFavs), [deviceFavs]);
  const total = feedRows.length + itemRows.length + deviceRows.length;
  // An item with no medium of its own is GROUPED by its parent feed's, as
  // Podcast Index reports it — display only, the rows stay the store's
  // objects (`useParentFeeds` says why). Every place below that buckets an
  // item asks `itemMedium`, never `row.medium`, so the tab counts, the
  // sections and the SHUFFLE under music cannot disagree. An item with no
  // IMAGE draws its parent's cover from the same answer (`FavoriteItemRows`),
  // as Add songs does — before, the same song had its album's cover there and
  // a letter here (full-code review 2026-11-19).
  const parents = useParentFeeds(itemRows, lacksMediumOrImage);
  const itemMedium = (r: FavoriteEpisode) => displayMedium(r, parents);

  // The tab strip is `groupByMedium`'s own output, deliberately, rather than a
  // hand-written list of media. That keeps three properties this page would
  // otherwise have to re-earn: MEDIUM_ORDER's ordering, a feed-supplied label
  // never normalized beyond lowercasing for the bucket key, and — the one that
  // matters — `~unknown` as its OWN bucket. An entry whose medium nobody has
  // told us about is not a podcast, and folding it into one would make it
  // findable only by accident.
  const tabs = useMemo(() => {
    const merged = [
      ...feedRows.map((r) => ({ medium: r.medium, kind: 'feeds' as const })),
      ...deviceRows.map((r) => ({ medium: r.medium, kind: 'feeds' as const })),
      ...itemRows.map((r) => ({ medium: displayMedium(r, parents), kind: 'items' as const })),
    ];
    // Counted per HALF as well as per medium, because the mixed tab offers one
    // chip per (medium, half) pair and a chip that filters to nothing is worse
    // than no chip — `~unknown` routinely holds items and no feeds.
    return groupByMedium(merged, (r) => r.medium).map((g) => ({
      key: g.key,
      label: g.label,
      count: g.rows.length,
      feedCount: g.rows.filter((r) => r.kind === 'feeds').length,
      itemCount: g.rows.filter((r) => r.kind === 'items').length,
    }));
  }, [feedRows, deviceRows, itemRows, parents]);

  // A medium can disappear under the user (the last album of it unfavorited),
  // and a tab that no longer exists would filter everything away with no way
  // back. Fall through to All rather than showing an empty page.
  const tab = tabs.some((t) => t.key === view.tab) ? view.tab : 'all';

  // DERIVED, not stored, and it must land on a state the segmented row can
  // SHOW. `bmb:fav_view` is a device setting, not a cache, so it holds whatever
  // an older build of this page wrote and holds it across sessions — and a
  // `split` the row has no segment for renders the whole strip with nothing
  // active over a list that is still filtered. Nothing writes `split` back on
  // its own, so that state never heals; the user sees a short library and no
  // control claiming responsibility for it.
  //
  // Two ways in, and the derivation closes both. `{tab: 'music', split: 'all'}`
  // is what every medium press wrote before the two rows became one, so it is
  // sitting in storage on real devices today. And a half can vanish under the
  // user — unfavorite the last music track and `music|items` stops being a
  // segment while `view.split` still says 'items'.
  //
  // The rule is the same one `splitChips` builds by: a half is only meaningful
  // where the medium has BOTH, because with one half the medium segment and the
  // half segment would select the identical rows. Anything else falls to 'all',
  // which every medium always has.
  const activeTab = tabs.find((t) => t.key === tab);
  const tabHasBothHalves = !!activeTab && activeTab.feedCount > 0 && activeTab.itemCount > 0;
  const split =
    tab === 'all' || !tabHasBothHalves || view.split === 'all' ? 'all' : view.split;

  const query = q.trim().toLowerCase();
  const feeds = useMemo(
    () => sortFavorites(feedRows.filter((r) => inTab(r, tab) && matches(feedHay(r), query)), view.sort),
    [feedRows, tab, query, view.sort],
  );
  const items = useMemo(
    () => sortFavorites(itemRows.filter((r) => inTab({ medium: displayMedium(r, parents) }, tab) && matches(itemHay(r), query)), view.sort),
    [itemRows, tab, query, view.sort, parents],
  );
  const deviceShown = useMemo(
    () => sortFavorites(deviceRows.filter((r) => inTab(r, tab) && matches(`${r.title ?? ''} ${r.author ?? ''}`.toLowerCase(), query)), view.sort),
    [deviceRows, tab, query, view.sort],
  );

  // ONE hook for the whole page — see the note on useCollapsedGroups. A medium
  // tab folds by HALF under `favpage:feeds` / `favpage:items`, because the fold
  // there is a statement about albums or about tracks and not about music. The
  // mixed tab folds by (medium, half) under its own `favpage:all:` prefix, and
  // that is a DIFFERENT statement rather than the same one keyed twice.
  //
  // Neither reuses the old 'show:<medium>' / 'ep:<medium>' keys. Those named a
  // stacked medium heading this page no longer has, and a key that survives a
  // redesign folds a section its author never saw. They sit inertly in
  // `bmb:fav_collapsed` and need no migration; the read is a membership test.
  const [collapsed, toggleCollapsed] = useCollapsedGroups();
  const feedsListId = useId();
  const itemsListId = useId();

  // Everything that changes WHICH rows these are. Sort is in it even though it
  // changes no count: after a re-sort, "revealed sixty" names a different sixty.
  const resetKey = `${query}|${tab}|${view.sort}`;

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
  function openFeed(p: Podcast) {
    selectPodcast(p);
    // AFTER selectPodcast, never before: that action clears `showOrigin` so an
    // ordinary selection resets it without knowing the field exists. The show
    // page's back control reads this to offer a return HERE — it used to say
    // "← back to results" and clear the selection in place, which on this path
    // named a results list the visitor had never seen and left no way back to
    // the library they came from.
    setShowOrigin(FAVORITES_ORIGIN);
    router.push('/');
  }

  /**
   * Open a favorited item. Same handoff, one step longer.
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
    setShowOrigin(FAVORITES_ORIGIN); // see openFeed
    router.push('/');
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

  /**
   * Open a NEW EPISODES row — the same handoff as `openItem`, from a different
   * shape. Those rows are Podcast Index's indexed record, so they carry a
   * `feedId` and a guid and nothing else this page can trust: no value block,
   * no `valueTimeSplits` (see `<NoteQueueButton>`'s note in that section). The
   * show goes up first and unconditionally, for the three reasons `openItem`
   * gives, and the episode follows once the feed has answered.
   *
   * IT LIVES HERE rather than in `<FavoritesNewEpisodes>` because this is where
   * the three halves of the handoff already are — `selectPodcast`, then
   * `setShowOrigin`, then `router.push('/')` — and a second copy is how one of
   * them goes missing. A row with no guid still opens its SHOW: that is the
   * page the reader asked for minus one step, not a dead control.
   */
  async function openNewEpisode(e: Episode) {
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
    setShowOrigin(FAVORITES_ORIGIN); // see openFeed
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

  // The "show N more …" nouns follow the SECTION's medium, not the tab. Under
  // `all` the tab knows no medium and had to say "favorites"; a section does
  // know one, so the control under ALBUMS now offers more albums. `~unknown`
  // still resolves to the generic word, and that is not a fallback — the whole
  // reason that bucket is separate is that nobody declared what those entries
  // are, so "show"/"episode" there would assert what it exists to refuse.
  //
  // Passed as FUNCTIONS at each call site: <PagedList> reads the word against
  // what REMAINS, which the page does not know.

  // The split chips and the two section headings share ONE pair of words. They
  // sit one row apart, so a chip reading ALBUMS above a heading reading
  // "albums & shows" is the same confusion the compound caused in the first
  // place — the label has to say what the control did. See `splitLabels` for
  // why 'all' and '~unknown' keep the compound instead of guessing a noun.
  const half = splitLabels(tab);

  /**
   * The library filter's options.
   *
   * A single word for a half across the whole library would have to be a
   * compound — "albums & shows" — which is two concepts in one box on a library
   * that is nearly all one medium. So a half is always named INSIDE a medium
   * and every option sets both axes at once. That is why there is no separate
   * medium control: one press, one unambiguous state.
   *
   * Built from `tabs`, so only media the user actually has appear — there is no
   * hand-written list of media here for the same reason the medium strip had
   * none, and `~unknown` keeps its own entry.
   *
   * CLUSTERED BY MEDIUM, each cluster opening with the medium itself and its
   * halves indented under it. The medium entry is not decoration: it is the
   * "all of this medium, both halves" state, which the two-row version had as a
   * first-class control and which `bmb:fav_view` still holds on devices that
   * used it (see the `split` derivation). Without it that stored state has
   * nothing to select, and the control names a filter that is not in its own
   * list.
   *
   * A HALF ONLY WHERE THE MEDIUM HAS BOTH. `~unknown` routinely holds items and
   * no feeds; there, the medium entry and an `items` entry would select the
   * identical rows, so the pair would be two controls doing one thing — and the
   * derivation folds that half back to 'all' to match.
   *
   * IT IS A MENU, NOT A ROW, and it got there the same way the search box's
   * selector did — see `<SelectMenu>`. As a row this was up to sixteen
   * segments once every medium carried three, and at 390px it ran off the edge
   * mid-word: `ALL 287 · MUSIC 261 · ALBUMS · SINGLES · PO…`. It scrolled, but
   * a strip whose last option is sliced in half reads as broken rather than
   * scrollable, and the options past the cut are the ones nobody goes looking
   * for. The `id` is `<tab>|<split>` so the two axes travel as one value.
   */
  const filterOptions = useMemo<SelectOption<string>[]>(
    () => [
      { id: 'all|all', label: 'all', count: total },
      ...tabs.flatMap((t) => {
        const bothHalves = t.feedCount > 0 && t.itemCount > 0;
        return [
          { id: `${t.key}|all`, label: t.label, count: t.count },
          ...(bothHalves
            ? (['feeds', 'items'] as const).map((k) => ({
                id: `${t.key}|${k}`,
                label: crossSplitLabel(t.key, t.label, k),
                // The half entries carried no count while the medium above
                // them did, so the menu read `MUSIC 421` over two blank rows —
                // and the one number it withheld is the one that says how the
                // 421 divides. It is the same number the section heading below
                // states, and the two must not be able to disagree.
                count: k === 'feeds' ? t.feedCount : t.itemCount,
                // The trigger says which medium's half. "albums" alone does
                // not, and the trigger is the only thing on screen naming the
                // filter once the menu is shut.
                triggerLabel: `${t.label} · ${crossSplitLabel(t.key, t.label, k)}`,
                indent: true,
              }))
            : []),
        ];
      }),
    ],
    [tabs, total],
  );

  /**
   * One press to each of the four sections this page is mostly visited for,
   * where the menu above takes two and says nothing until it is opened.
   *
   * IT SETS THE FILTER, IT DOES NOT SCROLL TO AN ANCHOR. Under `all` a jump would
   * land just below the section above it, inside `useAutoReveal`'s 200px margin,
   * so that section reveals twelve more rows over the landing point. Chrome's
   * scroll anchoring hides that and Safari has none, so an iPhone would land on
   * albums after a press of the next button down. A filter has nothing above the
   * list to grow, and `resetKey` holds the bytes cap to twelve rows.
   *
   * Words from `crossSplitLabel`, for the same reason the menu takes them: the
   * button and the heading of the section it selects must not differ. A pair with
   * no rows gets no button, as it gets no menu entry. Every other medium, and
   * `~unknown`, stays in the menu: this row is four words wide at 320px and the
   * sixteen segment strip it must not grow back into is in the note above.
   */
  const quickButtons = tabs
    .filter((t) => t.key === 'music' || t.key === 'podcast')
    .flatMap((t) =>
      (['feeds', 'items'] as const)
        .filter((k) => (k === 'feeds' ? t.feedCount : t.itemCount) > 0)
        .map((k) => ({ tab: t.key, kind: k, label: crossSplitLabel(t.key, t.label, k) })),
    );
  function pressQuick(tabKey: string, kind: 'feeds' | 'items', on: boolean) {
    if (on) {
      update({ tab: 'all', split: 'all' });
    } else {
      update({ tab: tabKey, split: kind });
      // A press that opened on a folded heading would still leave the reader
      // with no rows and one more control to find.
      const fold = `favpage:${kind}`;
      if (collapsed.has(fold)) toggleCollapsed(fold);
    }
    setQuickPress((n) => n + 1);
  }

  const showFeeds = split !== 'items';
  const showItems = split !== 'feeds';

  // Per-medium unfiltered counts, for the `ofTotal` a narrowed section states.
  // Off `tabs`, which already counts each half per medium for the menu — so the
  // heading and the menu entry beside it cannot report different numbers.
  const halfTotals = useMemo(
    () => ({
      feeds: new Map(tabs.map((t) => [t.key, t.feedCount])),
      items: new Map(tabs.map((t) => [t.key, t.itemCount])),
    }),
    [tabs],
  );

  // A tab that names a medium keeps the two sections it had, under the two
  // words `splitLabels` gives it, folded by HALF — the fold there is a
  // statement about albums or about tracks, not about music. `all` splits each
  // half by medium instead; see `mediumSections`.
  //
  // `~unknown` is the exception, and it is the one `splitLabels` cannot answer.
  // It gives that key the compound, which under `all` is now unreachable for a
  // heading — so the same rows would read MEDIUM UNKNOWN FEEDS in the mixed
  // view and ALBUMS & SHOWS under their own tab. One of those names a bucket
  // that exists because nobody declared a medium; the other asserts two.
  const headingFor = (kind: 'feeds' | 'items') =>
    tab === '~unknown'
      ? crossSplitLabel(tab, activeTab?.label ?? 'medium unknown', kind)
      : half[kind];

  // Rows whose feed host CLOSED (RSS Blue — `lib/moved-feeds.ts`) leave their
  // medium's section for ONE section at the top: each carries something to do
  // (REPLACE, or the "no copy found" label and REMOVE), and fifteen of them
  // scattered through 470 rows were hard to find (Chad, 2026-11-14). The tabs
  // keep counting them — a closed favorite is still a favorite of its medium —
  // but each medium section's "of N" leaves them out, so it does not read as
  // filtered.
  const closedFeeds = useMemo(() => feeds.filter((r) => !!closedService(r.url)), [feeds]);
  const closedItems = useMemo(() => items.filter((r) => itemOnClosedHost(r)), [items]);
  const openFeeds = useMemo(() => feeds.filter((r) => !closedService(r.url)), [feeds]);
  const openItems = useMemo(() => items.filter((r) => !itemOnClosedHost(r)), [items]);
  const allClosedFeeds = useMemo(() => feedRows.filter((r) => !!closedService(r.url)), [feedRows]);
  const allClosedItems = useMemo(() => itemRows.filter((r) => itemOnClosedHost(r)), [itemRows]);
  const openTotals = useMemo(() => {
    const less = (totals: Map<string, number>, rows: { medium?: string }[]) => {
      const out = new Map(totals);
      for (const g of groupByMedium(rows, (r) => r.medium)) out.set(g.key, (out.get(g.key) ?? 0) - g.rows.length);
      return out;
    };
    return {
      // The device-only playlists have their own section, so the medium's own
      // feed section must not count them in its "N of M".
      feeds: less(less(halfTotals.feeds, allClosedFeeds), deviceRows),
      items: less(halfTotals.items, allClosedItems.map((r) => ({ medium: displayMedium(r, parents) }))),
    };
  }, [halfTotals, allClosedFeeds, allClosedItems, parents, deviceRows]);
  const closedShown = (showFeeds ? closedFeeds.length : 0) + (showItems ? closedItems.length : 0);
  const closedTotal = (showFeeds ? allClosedFeeds.filter((r) => inTab(r, tab)).length : 0)
    + (showItems ? allClosedItems.filter((r) => inTab({ medium: itemMedium(r) }, tab)).length : 0);
  const closedHeading = `${[...new Set([
    ...closedFeeds.map((r) => closedService(r.url)),
    ...closedItems.map((r) => closedService(r.enclosureUrl) ?? closedService(r.image)),
  ].filter(Boolean))].join(', ') || 'Host'} closed`;

  const feedSections = showFeeds
    ? tab === 'all'
      ? mediumSections(openFeeds, 'feeds', openTotals.feeds, !!query)
      : [{ fold: 'favpage:feeds', mediumKey: tab, heading: headingFor('feeds'), rows: openFeeds, ofTotal: openTotals.feeds.get(tab) ?? 0 }]
    : [];
  const itemSections = showItems
    ? tab === 'all'
      ? mediumSections(openItems, 'items', openTotals.items, !!query, itemMedium)
      : [{ fold: 'favpage:items', mediumKey: tab, heading: headingFor('items'), rows: openItems, ofTotal: openTotals.items.get(tab) ?? 0 }]
    : [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <h1 className="headline text-3xl sm:text-5xl">favorites<span className="text-bolt">.</span></h1>
        <div className="flex items-center gap-3">
          {/* Pre-mount this says nothing rather than "0 saved" — the store has
              not been read yet, and an empty claim here is a lie for anyone
              returning. */}
          {mounted && total > 0 && (
            <span className="text-[11px] uppercase tracking-widest text-muted">{total} saved</span>
          )}
        </div>
      </div>

      {/* Above the controls, not inside a section: a filter or a fold must not
          hide the reason the list is short. Self-hiding unless signed in AND
          degraded. */}
      <FavoritesSyncNotice />
      <MutesSyncNotice />

      {/* Under the notices, which stay the topmost thing, and over everything
          else. PINNED because the reader who most wants this row is deep in a
          long section, and a row that scrolled away would send them back up
          the whole list first. `mounted` for the reason the gate above gives:
          `tabs` is empty on the server. */}
      {mounted && quickButtons.length > 1 && (
        <div
          role="group"
          aria-label="Go to section"
          className="sticky top-[var(--app-header-h)] z-10 flex gap-1 py-1 bg-ink/90 backdrop-blur"
        >
          {quickButtons.map((b) => {
            const on = tab === b.tab && (split === b.kind || !tabHasBothHalves);
            return (
              <button
                key={`${b.tab}|${b.kind}`}
                type="button"
                aria-pressed={on}
                onClick={() => pressQuick(b.tab, b.kind, on)}
                // `.btn-ghost`, not `.btn-mini`: the mini's muted text read as
                // disabled on a real iPhone (see the OPML link box). `px-1` and
                // 11px are what fit EPISODES into a quarter of 320px.
                className={`btn-ghost h-11 min-w-0 flex-1 whitespace-nowrap px-1 text-[11px] sm:flex-none sm:px-6 ${
                  on ? 'border-bolt text-bolt hover:border-bolt' : ''
                }`}
              >
                {b.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Above the loading/empty/rows split on purpose, so it is reachable in
          every one of them. A signed-in user with nothing saved yet is exactly
          who most wants to set this BEFORE their first favorite, and putting it
          inside the rows branch would hide it from them. Self-hiding signed
          out, where all three options describe the same behaviour. */}
      {/* The privacy menu and <RelayTools> share ONE row — see the control
          itself for why they are passed in rather than stacked. They are the
          same question: where this list lives, and how to get a copy of it out
          or put one back.

          A FULL-WIDTH row, which is the constraint that has not changed. These
          were once in the header cluster beside `N saved`, where a refusal —
          a sentence, not a word — wrapped to four lines in a column two thirds
          of the page wide.

          Deliberately NOT gated on `total`: this reads the relays, so a device
          holding nothing local can still hold the account's list, and the empty
          branch below is exactly where somebody checking what is stored would
          look. NOT folded away either — <PrivateFavoritesTool> exists to make a
          both-halves state VISIBLE, and a disclosure defaulting closed would
          undo that (see its comment: deleted as clutter once, restored the same
          night). */}
      <FavoritesPrivacyControl trailing={<RelayTools />} />

      {/* BELOW the sync notices and ABOVE the loading/empty/rows split.
          Not above the notices: those explain why the library is short, and
          they stay the topmost thing. Not inside the rows branch either — but
          it self-hides when no favorite has a resolved feed id, so an empty
          library never gets a "new episodes" heading over "Nothing saved yet."
          It is NOT part of the tab / sort / split state: those describe the
          library, this describes the wire. */}
      <FavoritesNewEpisodes key={identity?.npub ?? 'guest'} onOpen={openNewEpisode} />

      {/* New albums from favorited PUBLISHER feeds (artists). Same place and
          same rules as the section above, and the same handoff — `openFeed`,
          because a row here is an album, i.e. a show. It self-hides when no
          favorite is a publisher feed. */}
      <FavoritesNewMusic key={`music:${identity?.npub ?? 'guest'}`} onOpen={openFeed} />

      {/* The progress and result of an OPML import started from the EMPTY
          card. Here, above the split, because that card turns into the library
          the moment the shows land — and the "not added" list must survive
          that. An import started under a library draws its result in
          <OpmlLibraryImport>'s box instead, so this one hides for it. */}
      <OpmlImportPanel importer={opml} where="empty" />

      {/* `checking` shares this branch with the pre-mount gate, and it is not
          cosmetic. Without it a signed-in user whose read was still in flight
          fell straight through to <EmptyLibrary>, which says "Nothing saved
          yet." in the largest type on the page — a positive claim about their
          library, made while the app did not yet know. That is the exact
          failure the comment on <EmptyLibrary> describes for a degraded read,
          one state earlier: it does not withhold silently, it withholds while
          asserting the opposite. Reported from a phone — the favorites button
          showed an empty library on the first press and the real list on the
          second, because the read landed in between. It self-corrects, which
          is what makes it worse: nobody presses twice after being told there
          is nothing there. */}
      {!mounted || (total === 0 && checking) ? (
        <p className="text-muted text-sm py-8">loading your favorites…</p>
      ) : total === 0 ? (
        <EmptyLibrary signedIn={!!identity} degraded={degraded} off={syncOff} importer={opml} />
      ) : (
        <>
          {/* ALL THREE CONTROLS ON ONE ROW. Six rows of chrome stood between
              the header and the first favorite; on a 287-entry library the
              controls were most of the first screen. The menu shrinks to its
              own width, the sort keeps its label, and the text box takes
              whatever is left — it is the one that degrades gracefully, since
              a narrowed placeholder still reads as a place to type.

              The menu comes FIRST, matching where the search box's selector
              sits relative to its input: the mode is a question about the
              whole list, and the text box narrows what the mode returned.

              A quick button lands HERE, under the pinned row: 60px is that
              row's 52px plus the page's own 8px of air. Landing on the first
              heading instead would hide the menu that names the filter. */}
          <div ref={controlsRef} className="flex items-center gap-2 scroll-mt-[calc(var(--app-header-h)+60px)]">
            {/* One menu naming the current one of up to sixteen (medium, half)
                states. See `filterOptions` above for what is in it, and
                `<SelectMenu>` for why it is a menu rather than the strip of
                segments it replaced. */}
            <SelectMenu
              options={filterOptions}
              active={`${tab}|${split}`}
              onChange={(id) => {
                const [nextTab, nextSplit] = id.split('|');
                update({ tab: nextTab, split: nextSplit as FavView['split'] });
              }}
              label="Show"
              className="shrink-0"
              // Matches the input and the sort toggle beside it. The privacy
              // menu and the backup tools are 27px because that cluster is
              // secondary; this row is the one people actually use.
              triggerClassName="h-11 px-3"
            />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="filter by title, show or artist…"
              aria-label="Filter favorites"
              className="input h-11 min-w-0 flex-1"
            />
            {/* One toggle, not two chips: the sort has exactly two states
                and the label names the one you are in. */}
            <button
              type="button"
              onClick={() => update({ sort: view.sort === 'recent' ? 'az' : 'recent' })}
              className="btn-ghost h-11 shrink-0 text-xs"
              aria-label={view.sort === 'recent' ? 'Sorted by most recent; switch to A–Z' : 'Sorted A–Z; switch to most recent'}
            >
              {view.sort === 'recent' ? 'Recent' : 'A–Z'}
            </button>
          </div>

          {/* A filter that matches nothing is NOT an empty library, and saying
              so in the same words would be the same mistake as reporting a
              degraded read as an empty list. The true total stays on screen. */}
          {query && !feeds.length && !items.length && !deviceShown.length ? (
            <p className="text-muted text-sm py-8">
              Nothing matches “{q.trim()}”.{' '}
              <button type="button" onClick={() => setQ('')} className="btn-inline hover:text-bone">
                clear the filter
              </button>{' '}
              to see all {total}.
            </p>
          ) : (
            <>
              {/* Every feed section, then every item section — the order the
                  two halves already had, with each half opened out by medium
                  under `all`. The list id is derived per section rather than
                  from a second `useId`, because the count is data-driven and a
                  hook cannot be. */}
              <Section
                key="favpage:closed"
                listId={`${feedsListId}closed`}
                heading={closedHeading}
                shown={closedShown}
                ofTotal={closedTotal}
                collapsed={collapsed.has('favpage:closed')}
                onToggle={() => toggleCollapsed('favpage:closed')}
              >
                {showFeeds && closedFeeds.length > 0 && (
                  <FavoriteFeedRows
                    id={`${feedsListId}closed`}
                    rows={closedFeeds}
                    resetKey={resetKey}
                    hidden={collapsed.has('favpage:closed')}
                    noun={(n) => (n === 1 ? 'album or show' : 'albums and shows')}
                    onSelect={openFeed}
                  />
                )}
                {showItems && closedItems.length > 0 && (
                  <FavoriteItemRows
                    id={`${itemsListId}closed`}
                    rows={closedItems}
                    parents={parents}
                    resetKey={resetKey}
                    hidden={collapsed.has('favpage:closed')}
                    noun={(n) => (n === 1 ? 'track or episode' : 'tracks and episodes')}
                    onOpen={openItem}
                  />
                )}
              </Section>
              {feedSections.map((sec) => (
                <Section
                  key={sec.fold}
                  listId={`${feedsListId}${sec.mediumKey}`}
                  heading={sec.heading}
                  shown={sec.rows.length}
                  ofTotal={sec.ofTotal}
                  collapsed={collapsed.has(sec.fold)}
                  onToggle={() => toggleCollapsed(sec.fold)}
                >
                  <FavoriteFeedRows
                    id={`${feedsListId}${sec.mediumKey}`}
                    rows={sec.rows}
                    resetKey={resetKey}
                    hidden={collapsed.has(sec.fold)}
                    noun={(n) => feedNoun(sec.mediumKey, n)}
                    onSelect={openFeed}
                  />
                </Section>
              ))}
              {showFeeds && (
                <Section
                  key="favpage:device"
                  listId={`${feedsListId}device`}
                  heading="playlists saved on this device"
                  shown={deviceShown.length}
                  ofTotal={deviceRows.filter((r) => inTab(r, tab)).length}
                  collapsed={collapsed.has('favpage:device')}
                  onToggle={() => toggleCollapsed('favpage:device')}
                >
                  <DeviceFavoriteRows
                    id={`${feedsListId}device`}
                    rows={deviceShown}
                    resetKey={resetKey}
                    hidden={collapsed.has('favpage:device')}
                    noun={(n) => (n === 1 ? 'playlist' : 'playlists')}
                    onSelect={openFeed}
                  />
                </Section>
              )}
              {itemSections.map((sec) => (
                <Section
                  key={sec.fold}
                  listId={`${itemsListId}${sec.mediumKey}`}
                  heading={sec.heading}
                  shown={sec.rows.length}
                  ofTotal={sec.ofTotal}
                  collapsed={collapsed.has(sec.fold)}
                  onToggle={() => toggleCollapsed(sec.fold)}
                  // SHUFFLE on the favorite singles only: the music items. An
                  // album is a list of its own, and a podcast episode is not a
                  // track. One row is not a shuffle.
                  action={sec.mediumKey === 'music' && sec.rows.length >= 2
                    ? <FavoritesShuffleButton rows={sec.rows} />
                    : undefined}
                >
                  <FavoriteItemRows
                    id={`${itemsListId}${sec.mediumKey}`}
                    rows={sec.rows}
                    parents={parents}
                    resetKey={resetKey}
                    hidden={collapsed.has(sec.fold)}
                    noun={(n) => itemNoun(sec.mediumKey, n)}
                    onOpen={openItem}
                  />
                </Section>
              ))}
            </>
          )}
          {/* UNDER the library, not above it: rarely pressed, and the controls
              above are judged on how fast they get you to a favorite. The
              empty branch offers the import in its own card instead. */}
          <OpmlLibraryImport importer={opml} />
        </>
      )}
    </div>
  );
}

/**
 * The three controls that ask the RELAYS something, on one row.
 *
 * They are siblings rather than one widget because they answer different
 * questions and cost different things: `⇩ BACKUP` writes a file from a plain
 * read, `⌕ CHECK PRIVATE FAVORITES` spends a signer prompt to open the
 * encrypted half and, where there is something to repair, repairs it, and
 * `⇧ RESTORE FROM BACKUP` puts a file back. Sharing a row is what says they
 * are about the same subject — the list as stored, not the list as painted.
 *
 * **The private-half controls were deleted on 2026-09-03 as clutter and
 * restored the same night, and the reason is the strongest argument they
 * have.** Within hours the reference account reached the both-halves state
 * again — 451 public `i` tags beside 38,320 characters of ciphertext — on a
 * fresh device whose baseline claimed nothing, which is the copy-instead-of-
 * move route this file's own comments describe. With them gone there was no
 * way to see that had happened and no way to undo it: the ordinary Public sync
 * only empties `content` for entries the baseline CLAIMS, and nothing else
 * writes that claim. A restore cannot substitute, because
 * `parseFavoritesBackup` verifies the signature and so refuses a hand-made
 * file. **Do not delete them again without a replacement for both halves of
 * that job — seeing the state, and clearing it.**
 *
 * <PrivateFavoritesTool> is that replacement and it keeps both halves. What
 * changed is WHEN it is on screen: it hides itself for an account the app has
 * positively observed to have no encrypted half, which is the answer to the
 * clutter complaint that does not cost anybody the repair.
 */
function RelayTools() {
  const identity = useApp((s) => s.identity);
  // Signed out there is no event, no key that signed one, and no signer.
  if (!identity) return null;
  // A FRAGMENT, not a wrapper. These are handed to <FavoritesPrivacyControl>
  // as its `trailing` and sit in the same flex row as the privacy menu, so a
  // container of their own would make the three of them one item that wraps as
  // a block instead of three controls that wrap individually. Each tool is
  // still its own column span, because each renders its refusal or result
  // sentence directly under its own button.
  return (
    <>
      <DownloadFavorites />
      <PrivateFavoritesTool />
      <RestoreBackup />
    </>
  );
}

/** One state for four causes — see `FavoritesRead.privateUnreadable`. */
const SIGNER_REFUSED =
  'Your signer did not open the encrypted half. If it opened a moment ago it most likely '
  + 'timed out — bring your signer to the front, unlock it, and press this again. If it never '
  + 'opens, the half was written in a cipher this signer cannot read: the app carries it '
  + 'untouched and never shows it, and switching to Private stays refused, because writing a '
  + 'new encrypted half would destroy this one.';

/** What `check()` found, painted before the titles arrive. */
interface Finding {
  audit: ReturnType<typeof auditHalves>;
  /** The decrypted half, kept so the repair needs no second read. */
  privateList: ParsedList;
  lines: string[];
}

/**
 * See the encrypted half, and clear it — ONE control, ONE read, ONE prompt.
 *
 * **Why it is a control rather than something the page just knows.** A list
 * can hold entries in the plaintext tags and in the encrypted `content` at
 * once, and from every other screen in this app that state is invisible: the
 * public half renders, the private half is carried byte for byte, and nothing
 * counts either. See `lib/favorites-audit.ts`.
 *
 * **The decrypt is `'user-initiated'`, and that word is the whole reason this
 * is a button.** Everything stored encrypted-to-self is otherwise read on page
 * load, before the user touches anything, which is why `decryptPrivate`
 * defaults to false and why `purpose` is a required argument. An external
 * signer renders the plaintext on its approval sheet, so a decrypt nobody
 * asked for puts a list of somebody's private favorites on screen uninvited.
 * The purpose is passed straight through from this click and never hardcoded
 * further down — hardcoding it one level up is how `fetchEncryptedMnemonic`
 * silently overrode every caller.
 *
 * **A refusal to decrypt is a real answer, not an error.** Not every signer
 * implements NIP-44, and the half may be another app's, written in a cipher
 * this one cannot open. That state is what makes a switch to Private
 * impossible (`planFavoritesPublish` refuses on `private-unreadable`), so it is
 * reported as the finding it is rather than as a failure.
 *
 * **It used to be two buttons and that is what made it unusable.** Looking
 * cost one signer prompt, acting cost a second one over the same bytes, and
 * the success message sent the user back for a third to confirm. Three
 * approval sheets, two panels of numbers that did not use the same words, and
 * no statement anywhere of what to do about it. The read is now done once and
 * the action is offered from the finding it produced. Building the plan from
 * that earlier read is no less safe: `syncFavoritesNow` re-reads before it
 * publishes, and an entry another app adds in between is simply not claimed by
 * the baseline, so it is carried rather than deleted — the correct direction
 * to fail in.
 *
 * **It is hidden unless it is needed.** `favoritesPrivateHalf` is read off
 * `content` being non-empty during ordinary hydration, at no cost — see the
 * store field. 'none' hides this; 'present' shows it; 'unknown' shows it only
 * while `favoritesSync` is 'degraded', because a read that never answered is
 * not evidence of an empty half and must not hide the one control that repairs
 * one. `engaged` then pins it open for the rest of the session, or a merge
 * that empties the half would unmount the message saying so.
 *
 * **The repair is refused in Private mode, where it would do the opposite of
 * its label.** `syncFavorites` in mode 'private' puts everything the store
 * holds INTO the encrypted half, so "move them into my public list" would have
 * emptied the public tags instead. The mode switch is the right instrument
 * there, and this says so rather than offering the button.
 *
 * **The merge itself is three steps and the order is the whole safety
 * argument.**
 *
 *  1. ADOPT the private-only entries into the local store first. They are
 *     about to stop existing in the half that holds them, and the public merge
 *     publishes what the STORE holds — so an entry not adopted before the sync
 *     is deleted rather than moved. Their `medium` hint comes along, because
 *     for an entry Podcast Index cannot resolve it is the only description
 *     that will ever exist.
 *  2. CLAIM the private half in the baseline, from the read we just verified.
 *     This is the promise the merge is waiting for: the removal is gated on
 *     `baselineHalf(baseline, 'private')`, and a device that never published
 *     the private half claims nothing in it, so without this the ciphertext
 *     rides forward on every publish forever. Found on a real account at 284
 *     entries in both halves at once. The guard is right to be there — a
 *     baseline is a promise that these entries are ours to delete — and what
 *     was missing was the evidence, which the decrypt above produces.
 *  3. SYNC normally. Nothing bespoke publishes here: the ordinary cycle sees a
 *     store holding everything and a private baseline claiming the half, and
 *     converges to one public list by itself.
 *
 * **What it deliberately cannot reach.** `baselineOfList` claims GROUPS only,
 * so a loose node in the private half — an identifier kind outside our table,
 * or an item that appeared before any feed group — is never claimed and
 * therefore never dropped. If another writer's entry is in there in a shape
 * this app does not model, it survives this repair. That is the correct
 * direction to fail in.
 *
 * **A refusal is a `null`, not a throw.** `syncFavoritesNow` returns null
 * without recording anything on a degraded read, a wholesale-delete guard, an
 * unreadable private half, or a publish that reached no relay. `await` looks
 * like success and a `try/catch` catches nothing, so the return value is
 * tested — telling someone their list was merged when it was not is the one
 * error they cannot check without another round trip. The success sentence is
 * DERIVED from `note.event.content` for the same reason: "the encrypted half
 * is empty" is a claim about bytes we just published, and the published event
 * is right there to be read rather than assumed.
 */
function PrivateFavoritesTool() {
  const identity = useApp((s) => s.identity);
  const addFavorite = useApp((s) => s.addFavorite);
  const addFavoriteEpisode = useApp((s) => s.addFavoriteEpisode);
  const setFavoritesPrivateHalf = useApp((s) => s.setFavoritesPrivateHalf);
  const privateHalf = useApp((s) => s.favoritesPrivateHalf);
  const sync = useApp((s) => s.favoritesSync);
  const [engaged, setEngaged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState<Finding | null>(null);
  const [named, setNamed] = useState<NamedEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const needed = privateHalf === 'present' || sync === 'degraded';
  if (!identity || (!needed && !engaged)) return null;

  const mode = storage.favPrivacy.get(identity.npub) ?? undefined;

  async function check() {
    if (!identity) return;
    setEngaged(true);
    setBusy(true);
    setFinding(null);
    setNamed(null);
    setProblem(null);
    setConfirming(false);
    setDone(null);
    try {
      const read = await fetchFavoritesList(identity.pubkey, resolvePublishRelays(identity), {
        decryptPrivate: true,
        purpose: 'user-initiated',
      });
      // Same rule the backup runs on: a read that could not be trusted says
      // nothing about what is stored, and a confident "no private half" over a
      // failed query is the worst answer available here — it is the one that
      // would send someone into a mode switch.
      if (!read.trustworthy) {
        setProblem('The relays could not be read just now — try again in a moment.');
        return;
      }
      if (!read.exists) {
        setProblem('No favorites list is stored on the relays for this account.');
        return;
      }
      if (read.privateUnreadable) {
        // TWO answers in one sentence, because `privateUnreadable` is one state
        // for four causes and only one of them is permanent. A signer that goes
        // away does not reject — it HANGS, and `withDecryptTimeout` lands the
        // hang in this same branch — so the common case is a retry, and copy
        // that reads as a verdict sends the user to look for a problem with
        // their list instead of opening their signer.
        setProblem(SIGNER_REFUSED);
        return;
      }
      const privateList = read.privateList ?? EMPTY_PARSED;
      const audit = auditHalves(read.list, privateList);
      // The counts paint first and the titles fill in after: `nameEntries`
      // fans out to Podcast Index, and a panel that waits for it reads as a
      // button that did nothing for several seconds.
      setFinding({ audit, privateList, lines: auditSummary(audit, mode) });
      // A free observation from a trustworthy read: keep the row's visibility
      // honest without waiting for the next page load.
      setFavoritesPrivateHalf(read.content !== '' ? 'present' : 'none');
      setNamed(await nameEntries(audit.privateOnlyEntries));
    } catch (e) {
      setProblem(getErrorMessage(e, 'The read failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function merge(f: Finding) {
    if (!identity) return;
    setBusy(true);
    setProblem(null);
    try {
      // 1. Adopt, BEFORE the baseline claim — see the note above.
      const now = Date.now();
      for (const e of f.audit.privateOnlyEntries) {
        if (e.kind === 'feed') {
          addFavorite({ id: 0, podcastGuid: e.guid, medium: e.medium, addedAt: now });
        } else if (e.parentFeedGuid) {
          addFavoriteEpisode({
            itemGuid: e.guid, feedGuid: e.parentFeedGuid, medium: e.medium, addedAt: now,
          });
        }
      }
      // 2. Claim the half we just read. The public claims are left exactly as
      //    they were: this promise is about the private half only, and
      //    rewriting the public one would disown entries this device published.
      const priv = baselineOfList(f.privateList);
      const existing = storage.favBaseline.get(identity.npub);
      storage.favBaseline.set(identity.npub, {
        ...existing, privateFeeds: priv.feeds, privateItems: priv.items,
      });
      // 3. One ordinary cycle.
      const note = await syncFavoritesNow(identity, 'user-initiated');
      if (!note) {
        setProblem(
          'The merge was not published — the app refused the cycle rather than write over '
          + 'something it could not verify. Nothing on the relays changed. Try again in a moment.',
        );
        return;
      }
      // What we actually published, never what we meant to publish.
      const emptied = note.event.content === '';
      setFavoritesPrivateHalf(emptied ? 'none' : 'present');
      setFinding(null);
      setNamed(null);
      setConfirming(false);
      setDone(emptied
        ? 'Done. Your favorites are in the public tags only, and the encrypted half is now '
          + 'empty. Take a fresh ⇩ BACKUP.'
        : 'Published, but the encrypted half is not empty — part of it belongs to another app '
          + 'and this device cannot claim it. Your own entries are in the public list now. '
          + 'Take a fresh ⇩ BACKUP.');
    } catch (e) {
      setProblem(getErrorMessage(e, 'The merge failed.'));
    } finally {
      setBusy(false);
    }
  }

  // Nothing in the encrypted half means nothing to repair, so the panel states
  // the finding and offers no action. `mode === 'private'` means the entries
  // are exactly where the user asked them to be.
  const repairable = !!finding && finding.audit.privateCount > 0 && mode !== 'private';

  return (
    <span className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={check}
        disabled={busy}
        className="btn-mini disabled:opacity-50"
        title="Open the encrypted half of your list and count what is in it. Nothing is published until you confirm."
      >
        {busy && !finding ? 'opening…' : '⌕ check private favorites'}
      </button>

      {problem && <span className="text-[11px] text-bone max-w-prose">{problem}</span>}
      {done && <span className="text-[11px] text-muted max-w-prose">{done}</span>}

      {finding && (
        <span className="card p-3 flex flex-col gap-2 items-start max-w-prose">
          {finding.lines.map((l) => (
            <span key={l} className="text-[11px] text-muted">{l}</span>
          ))}

          {named && named.length > 0 && (
            <ul className="text-[11px] text-muted flex flex-col gap-0.5">
              {named.map((e) => (
                <li key={e.id} className="flex flex-col">
                  <span className={e.title ? 'text-bone' : undefined}>
                    {e.title ?? 'Podcast Index does not know this track'}
                  </span>
                  {e.kind === 'item' && (
                    <span>
                      {e.parentTitle
                        ? `from ${e.parentTitle}`
                        : e.parentFeedGuid
                          ? `from feed ${e.parentFeedGuid}`
                          : 'no parent feed recorded — unopenable in any app'}
                    </span>
                  )}
                  {/* The identifier always, even when a title resolved: it is
                      what the entry IS, and it is the only thing that can be
                      matched against a raw event or handed to another app. */}
                  <span className="font-mono break-all opacity-70">{e.id}</span>
                </li>
              ))}
            </ul>
          )}

          {finding.audit.privateCount > 0 && mode === 'private' && (
            <span className="text-[11px] text-muted">
              Your favorites are set to Private, so this is where they belong. To bring them
              into the public list, press PUBLIC above — that moves them in one update.
            </span>
          )}

          {repairable && !confirming && (
            <button
              type="button"
              className="btn text-xs"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              move them into my public list
            </button>
          )}

          {repairable && confirming && (
            <span className="flex flex-col gap-2 items-start">
              <span className="text-[11px] text-bone">
                This will publish {finding.audit.publicCount + finding.audit.privateOnly}{' '}
                favorites as public tags and empty the encrypted half.
              </span>
              <span className="text-[11px] text-muted">
                {finding.audit.privateOnly > 0
                  ? `${finding.audit.privateOnly} of them ${finding.audit.privateOnly === 1 ? 'exists' : 'exist'} only in the encrypted half today and will be adopted first, so nothing is lost. `
                  : 'Every entry in the encrypted half is already public, so nothing new is published. '}
                The {finding.audit.inBoth} already in both halves
                {finding.audit.inBoth === 1 ? ' stays where it is' : ' stay where they are'}, in
                the clear.
              </span>
              {/* Named rather than implied: this is the irreversible half of the
                  operation, and "take a backup" is only useful advice before it. */}
              <span className="text-[11px] text-muted">
                Take a ⇩ BACKUP first if you have not. Emptying the encrypted half cannot be
                undone from inside this app.
              </span>
              <span className="flex gap-2">
                <button
                  type="button"
                  className="btn text-xs"
                  disabled={busy}
                  onClick={() => merge(finding)}
                >
                  {busy ? 'moving…' : 'move'}
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                >
                  cancel
                </button>
              </span>
            </span>
          )}

          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={busy}
            onClick={() => { setFinding(null); setNamed(null); setConfirming(false); }}
          >
            close
          </button>
        </span>
      )}
    </span>
  );
}

/**
 * Put a `⇩ BACKUP` file back on the relays. The most destructive control here.
 *
 * **It republishes the CONTENT of the backup, not the backup event.** A
 * replaceable event is superseded by `created_at`, so re-sending the original
 * signed bytes would be ignored by every relay already holding something newer
 * — which is exactly the case a restore is for. So this signs a NEW event
 * carrying the backup's `tags` and `content` verbatim. The signature in the
 * file is therefore not what lands; it is what proves the file is genuine
 * before we agree to publish it.
 *
 * **Every check in `parseFavoritesBackup` is a refusal to publish something
 * the user did not sign** — a verified signature, this account's pubkey, and
 * kind 10333. An edited file fails, which is correct: the value of a backup is
 * that it IS the event, and an edited one is a new list wearing an old
 * signature.
 *
 * **It refuses on a read it cannot trust, and that is not the usual reason.**
 * Elsewhere the danger of a bad read is writing over data we could not see.
 * Here the write happens regardless — the user asked for it — so the read is
 * what makes the CONFIRMATION honest. Without it the panel cannot say what is
 * being replaced, and "restore" with no statement of the cost is the one thing
 * this control must never be.
 *
 * **Afterwards the device is reset to a fresh-device state on purpose.** The
 * store and the baseline are cleared before `hydrateFavorites` runs, and the
 * ordering is the whole correctness argument: leave the OLD favorites in the
 * store and the next cycle reads them as local additions and republishes them,
 * silently undoing the restore; leave the OLD baseline and it claims ids the
 * restored list does not have, so the next cycle publishes their removal. An
 * empty store beside an empty baseline is the one combination that means
 * "adopt what the relay holds", which is precisely what we want and is the
 * path a new browser already takes. `favCleared` is cleared too, or the
 * wholesale-delete guard reads the empty store as a deliberate clear-all.
 *
 * **A signature proves who wrote the file, not that it is right**, so the panel
 * checks the public half first (`checkRestore`) and offers each repair as a box
 * (`restoreTags`). Nothing ticked publishes the file byte for byte; nothing
 * publishes at all before RESTORE. See docs/ui.md, "The restore check".
 */
function RestoreBackup() {
  const identity = useApp((s) => s.identity);
  const setFavorites = useApp((s) => s.setFavorites);
  const setFavoriteEpisodes = useApp((s) => s.setFavoriteEpisodes);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [check, setCheck] = useState<RestoreCheckState | null>(null);
  const [repair, setRepair] = useState<RestoreRepair>(DEFAULT_REPAIR);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'no'; text: string } | null>(null);
  // Which file the check in flight belongs to. A second file chosen while the
  // first is still being checked must not receive the first one's findings.
  const checkFor = useRef(0);

  // What RESTORE publishes, recomputed as the boxes change, so the numbers on
  // screen are always the numbers of the list that would land.
  const outTags = useMemo(
    () => (plan && check?.result ? restoreTags(plan.event.tags, check.result, repair) : plan?.event.tags ?? []),
    [plan, check, repair],
  );
  const outIds = useMemo(() => favoriteIds(parseFavoritesList(outTags)), [outTags]);
  const removed = useMemo(() => {
    if (!plan) return 0;
    const out = new Set(outIds);
    return plan.currentIds.filter((id) => !out.has(id)).length;
  }, [plan, outIds]);

  if (!identity) return null;

  async function runCheck(tags: string[][]) {
    const token = ++checkFor.current;
    setCheck({ result: null, stopped: false, titles: {} });
    // `lookupFeedGuids` answers a failure as "stopped" rather than throwing, but
    // RESTORE is held while this runs, so anything else that throws must still
    // end it: as the findings the tags alone give, every feed "not checked".
    const { answers, stopped } = await lookupFeedGuids(restoreFeedGuids(tags))
      .catch(() => ({ answers: {} as Record<string, Podcast | null>, stopped: true }));
    if (token !== checkFor.current) return;
    const feeds: Record<string, RestoreFeedFact | null> = {};
    const titles: Record<string, string> = {};
    for (const [guid, podcast] of Object.entries(answers)) {
      feeds[guid] = podcast ? { medium: podcast.medium } : null;
      if (podcast?.title) titles[guid] = podcast.title;
    }
    setCheck({ result: checkRestore(tags, feeds), stopped, titles });
  }

  async function chosen(file: File | undefined) {
    if (!identity || !file) return;
    setBusy(true);
    setPlan(null);
    setCheck(null);
    setRepair(DEFAULT_REPAIR);
    setMsg(null);
    checkFor.current += 1;
    try {
      const parsed = parseFavoritesBackup(await file.text(), identity.pubkey);
      if (!parsed.ok) {
        setMsg({ tone: 'no', text: `Not restored — ${parsed.error}.` });
        return;
      }
      // The confirmation has to name what is being REPLACED, so the current
      // state is read before anything is offered. A degraded read means the
      // panel would have to guess, and a restore panel that guesses is worse
      // than no restore.
      const read = await fetchFavoritesList(identity.pubkey, resolvePublishRelays(identity));
      if (!read.trustworthy) {
        setMsg({
          tone: 'no',
          text: 'The relays could not be read, so this cannot say what the restore would replace. '
            + 'Nothing was changed — try again in a moment.',
        });
        return;
      }
      const currentIds = read.exists ? favoriteIds(read.list) : [];
      setPlan({
        event: parsed.event,
        backupCount: favoriteIds(parseFavoritesList(parsed.event.tags)).length,
        backupHasPrivate: parsed.event.content.length > 0,
        currentIds,
        currentExists: read.exists,
        currentAt: read.updatedAt,
      });
      void runCheck(parsed.event.tags);
    } catch (e) {
      setMsg({ tone: 'no', text: getErrorMessage(e, 'That file could not be read.') });
    } finally {
      setBusy(false);
      // Always: without it, choosing the same file twice fires no change event.
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function apply(p: RestorePlan, tags: string[][], count: number, fixed: boolean) {
    if (!identity) return;
    setBusy(true);
    setMsg(null);
    try {
      // `publishFavoritesTags` asserts the publish reached a relay, so a
      // resolved promise here is not the empty claim `publishSignedEvent`
      // would have made. The encrypted half rides through untouched either way.
      // `currentAt`: the restored list must be NEWER than the one it replaces,
      // or a slow clock publishes a restore the relays discard.
      await publishFavoritesTags(tags, p.event.content, resolvePublishRelays(identity), p.currentAt, identity.pubkey);
      // Fresh-device state, in this order. See the note above.
      storage.favBaseline.set(identity.npub, { feeds: [], items: [] });
      storage.favCleared.set(identity.npub, false);
      setFavorites({});
      setFavoriteEpisodes({});
      await hydrateFavorites(identity, 'user-initiated');
      setPlan(null);
      setCheck(null);
      setMsg({
        tone: 'ok',
        text: `Restored ${count} favorites from the backup${fixed ? ', with the repairs you chose' : ''}. `
          + 'The list on screen is what the relays now hold.',
      });
    } catch (e) {
      setMsg({
        tone: 'no',
        text: `${getErrorMessage(e, 'The restore failed.')} `
          + 'If it reached no relay, nothing changed; reload and check before trying again.',
      });
    } finally {
      setBusy(false);
    }
  }

  const checking = !!check && !check.result;
  const fixed = !!check?.result && check.result.findings.some((f) => repairsProblem(repair, f.problem));
  const currentCount = plan?.currentIds.length ?? 0;
  // #600's rule, on the list that would land: more than half of what the
  // relays hold, and at least three. Then the button itself says the number.
  const mass = !!plan?.currentExists && massRemoval({ removed, total: currentCount });

  return (
    <span className="flex flex-col items-start gap-1">
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        data-restore-input
        onChange={(e) => chosen(e.target.files?.[0])}
      />
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={busy}
        className="btn-mini disabled:opacity-50"
        title="Publish a backup file back to the relays, replacing the list stored there."
      >
        {busy && !plan ? 'reading file…' : '⇧ restore from backup'}
      </button>
      {plan && (
        <span className="card p-3 flex flex-col gap-2 items-start max-w-prose" data-restore-panel>
          <span className="text-[11px] text-bone">
            Replace the list on the relays with this backup?
          </span>
          <span className="text-[11px] text-muted">
            The backup holds {plan.backupCount} favorites, saved{' '}
            {new Date(plan.event.created_at * 1000).toLocaleString()}
            {plan.backupHasPrivate ? ', with an encrypted half' : ''}.{' '}
            {plan.currentExists
              ? `The relays currently hold ${currentCount}, last written ${new Date(plan.currentAt * 1000).toLocaleString()}.`
              : 'The relays currently hold no list for this account.'}
          </span>
          {/* The number that decides it, stated as a loss rather than a diff:
              "replaces 287 with 284" is arithmetic a person has to do under
              pressure, and getting it wrong costs entries. It is the SET
              difference, so a backup of the same size that holds other
              favorites still says what goes. */}
          {plan.currentExists && removed > 0 && (
            <span className="text-[11px] text-bone" data-restore-removed={removed}>
              {removed} of the {currentCount} favorites on the relays are not in this backup.
              The restore removes them, and anything added since the backup was taken.
            </span>
          )}
          <RestoreFindings
            plan={plan}
            check={check}
            repair={repair}
            setRepair={setRepair}
            onRetry={() => runCheck(plan.event.tags)}
            disabled={busy}
          />
          <span className="text-[11px] text-muted">
            This replaces the whole event, including for every other app that reads your
            favorites. It cannot be undone except by restoring another backup.
          </span>
          <span className="flex gap-2 flex-wrap">
            <button
              type="button"
              className="btn text-xs"
              disabled={busy || checking}
              data-restore-apply
              onClick={() => apply(plan, outTags, outIds.length, fixed)}
            >
              {busy ? 'restoring…' : checking ? 'checking…'
                : `${fixed ? 'restore with repairs' : 'restore'}${mass ? ` — removes ${removed}` : ''}`}
            </button>
            <button
              type="button"
              className="btn-ghost text-xs"
              disabled={busy}
              onClick={() => { checkFor.current += 1; setPlan(null); setCheck(null); }}
            >
              cancel
            </button>
          </span>
        </span>
      )}
      {msg && (
        <span className={`text-[11px] max-w-prose ${msg.tone === 'ok' ? 'text-muted' : 'text-bone'}`}>
          {msg.text}
        </span>
      )}
    </span>
  );
}

interface RestorePlan {
  event: NostrEvent;
  backupCount: number;
  backupHasPrivate: boolean;
  /** Favorites on the relays now, by id — the removal is a set difference. */
  currentIds: string[];
  currentExists: boolean;
  currentAt: number;
}

/** `result` is null while Podcast Index is being asked. */
interface RestoreCheckState {
  result: RestoreCheck | null;
  /** Asking stopped early, so `notChecked` is "could not ask", not "no feed". */
  stopped: boolean;
  /** Feed titles by guid, from the same answers, to name the rows. */
  titles: Record<string, string>;
}

/**
 * The repairs a restore starts with. The two that lose nothing are on; the one
 * that drops rows is off, because a row this app cannot read may be another
 * app's, and dropping it is the user's call to make with the box.
 */
const DEFAULT_REPAIR: RestoreRepair = { medium: true, duplicates: true, unreadable: false };

const sumEntries = (fs: RestoreFinding[]) => fs.reduce((n, f) => n + f.entries, 0);

/**
 * Up to three feeds a set of findings comes from, named the way the library
 * names them: the title Podcast Index gave, else the start of the guid.
 */
function exampleFeeds(fs: RestoreFinding[], titles: Record<string, string>): string {
  const counts = new Map<string, number>();
  for (const f of fs) if (f.feedGuid) counts.set(f.feedGuid, (counts.get(f.feedGuid) ?? 0) + f.entries);
  const names = [...counts.entries()].slice(0, 3).map(([guid, n]) =>
    `${titles[guid] ?? `feed ${guid.slice(0, 8)}…`}${n > 1 ? ` ×${n}` : ''}`);
  return names.join(' · ') + (counts.size > 3 ? ` · and ${counts.size - 3} more` : '');
}

/**
 * The restore check, on screen: what is wrong with the backup, and a box for
 * each repair. It publishes nothing — RESTORE does, with the boxes as they are.
 */
function RestoreFindings({
  plan, check, repair, setRepair, onRetry, disabled,
}: {
  plan: RestorePlan;
  check: RestoreCheckState | null;
  repair: RestoreRepair;
  setRepair: (r: RestoreRepair) => void;
  onRetry: () => void;
  disabled: boolean;
}) {
  if (!check) return null;
  if (!check.result) {
    return <span className="text-[11px] text-muted" data-restore-checking>Checking the backup with Podcast Index…</span>;
  }
  const { findings, notChecked } = check.result;
  const of = (...ps: RestoreFinding['problem'][]) => findings.filter((f) => ps.includes(f.problem));
  const medium = of('no-medium', 'wrong-medium');
  const noMedium = of('no-medium');
  const wrong = of('wrong-medium');
  const dupes = of('duplicate');
  const broken = of('unreadable', 'no-parent');
  const unknown = of('unknown-feed');
  const unreadable = of('unreadable');
  const orphans = of('no-parent');
  const n = sumEntries;
  // The most common "filed as X, feed says Y" pair, so the line names the
  // actual mistake rather than "a different medium".
  const pairs = new Map<string, number>();
  for (const f of wrong) {
    const k = `${f.medium} → ${f.feedMedium}`;
    pairs.set(k, (pairs.get(k) ?? 0) + f.entries);
  }
  const topPair = [...pairs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const clean = !medium.length && !dupes.length && !broken.length && !unknown.length && !notChecked;

  const box = (key: keyof RestoreRepair, label: string, detail: string | null, attr: string) => (
    <label className="flex items-start gap-2 min-h-[24px] cursor-pointer" {...{ [attr]: '' }}>
      <input
        type="checkbox"
        className="mt-1 h-4 w-4 shrink-0 accent-bolt"
        checked={repair[key]}
        disabled={disabled}
        onChange={(e) => setRepair({ ...repair, [key]: e.target.checked })}
      />
      <span className="flex flex-col">
        <span className="text-[11px] text-bone">{label}</span>
        {detail && <span className="text-[11px] text-muted">{detail}</span>}
      </span>
    </label>
  );

  return (
    <span className="flex flex-col gap-1.5 items-start border-l-2 border-line pl-2" data-restore-findings>
      <span className="text-[11px] text-bone">
        {clean ? 'Checked: no problems found in the backup.' : 'The check found:'}
      </span>
      {medium.length > 0 && box(
        'medium',
        `Set the medium on ${n(medium)} ${n(medium) === 1 ? 'favorite' : 'favorites'} from what the feed declares`,
        [
          noMedium.length
            ? `${n(noMedium)} ${n(noMedium) === 1 ? 'has none, so it shows' : 'have none, so they show'} under “medium unknown”.`
            : null,
          wrong.length ? `${n(wrong)} ${n(wrong) === 1 ? 'carries' : 'carry'} another one (${topPair}).` : null,
          exampleFeeds(medium, check.titles),
        ].filter(Boolean).join(' '),
        'data-restore-fix-medium',
      )}
      {dupes.length > 0 && box(
        'duplicates',
        `Remove ${n(dupes)} duplicate ${n(dupes) === 1 ? 'row' : 'rows'}`,
        'The first copy of each stays.',
        'data-restore-fix-duplicates',
      )}
      {broken.length > 0 && box(
        'unreadable',
        `Remove ${n(broken)} ${n(broken) === 1 ? 'row' : 'rows'} no app can open`,
        [
          unreadable.length
            ? `${n(unreadable)} ${n(unreadable) === 1 ? 'names a feed id' : 'name feed ids'} this format cannot read.`
            : null,
          orphans.length
            ? `${n(orphans)} ${n(orphans) === 1 ? 'names no feed, so nothing can look it up' : 'name no feed, so nothing can look them up'}.`
            : null,
        ].filter(Boolean).join(' '),
        'data-restore-fix-unreadable',
      )}
      {unknown.length > 0 && (
        <span className="text-[11px] text-muted" data-restore-unknown>
          {n(unknown) === 1
            ? '1 favorite is from a feed Podcast Index does not know. It is kept as it is.'
            : `${n(unknown)} favorites are from feeds Podcast Index does not know. They are kept as they are.`}{' '}
          {exampleFeeds(unknown, check.titles)}
        </span>
      )}
      {notChecked > 0 && (
        <span className="text-[11px] text-muted" data-restore-notchecked>
          {notChecked} {notChecked === 1 ? 'favorite was' : 'favorites were'} not checked: Podcast Index did
          not answer.{' '}
          <button type="button" className="btn-inline" disabled={disabled} onClick={onRetry}>check again</button>
        </span>
      )}
      {plan.backupHasPrivate && (
        <span className="text-[11px] text-muted">
          The encrypted half is not checked. It is restored exactly as saved.
        </span>
      )}
    </span>
  );
}

interface NamedEntry extends PrivateOnlyEntry {
  /** Null when Podcast Index has no answer, which is not a failure. */
  title: string | null;
  /**
   * The album or show this item sits under, resolved from `parentFeedGuid`.
   *
   * Worth its own lookup because it answers a different question and answers
   * it more often. "Which track is this" fails whenever Podcast Index has not
   * indexed the item — the normal case for a music track — while "which album
   * is it from" only needs the FEED, which PI is far more likely to hold. On
   * the account this was built for, 224 of 228 item favorites resolve to no
   * title at all, so without this a private-only entry is a bare guid and the
   * user has no way to recognise their own favorite.
   *
   * It cannot tell you a track was favorited from a PLAYLIST: a `musicL`
   * container is never recorded as an item's parent (`containerIsParent`),
   * because the playlist is not the track's publisher. The album is the truth
   * the wire keeps.
   */
  parentTitle: string | null;
}

/**
 * Put a title on each private-only entry, where Podcast Index has one.
 *
 * **Capped, and the cap is not cosmetic.** This fans out one resolve per
 * entry, and the number of entries is whatever another writer put in the
 * encrypted half — an unbounded list against our own per-IP limiter, which a
 * real favorites hydration already runs close to. `NAME_LIMIT` bounds it; the
 * summary above already states the true count, so nothing is hidden by
 * stopping.
 *
 * **Batch door first, then resolve**, per the rule `<Podroll>` learned: the
 * warm fills the same memory the per-entry resolvers read, so the second pass
 * usually issues no requests at all — while still keeping what a batch cannot
 * do, which is answer for a guid the warm could not ask about.
 *
 * **A failure returns the entries unnamed rather than nothing.** The
 * identifier is the answer; the title is a convenience, and an entry Podcast
 * Index has never indexed is exactly the kind most likely to be sitting
 * forgotten in a private half.
 */
const NAME_LIMIT = 25;

async function nameEntries(entries: PrivateOnlyEntry[]): Promise<NamedEntry[]> {
  const slice = entries.slice(0, NAME_LIMIT);
  const feeds = slice.filter((e) => e.kind === 'feed');
  const items = slice.filter((e) => e.kind === 'item' && e.parentFeedGuid);
  // The parents go through the SAME batch door as the feed favorites — one
  // request for both sets, deduped by the warm itself.
  const feedGuids = [
    ...feeds.map((e) => e.guid),
    ...items.map((e) => e.parentFeedGuid!),
  ];
  try {
    await Promise.all([
      feedGuids.length ? warmPodcastCache(feedGuids) : Promise.resolve(),
      items.length
        ? warmEpisodeCache(items.map((e) => ({ feedGuid: e.parentFeedGuid!, itemGuid: e.guid })))
        : Promise.resolve(),
    ]);
  } catch {
    // A warm is an accelerator; the per-entry pass below stands on its own.
  }
  return Promise.all(slice.map(async (e): Promise<NamedEntry> => {
    try {
      if (e.kind === 'feed') {
        const p = await resolvePodcastByGuid(e.guid);
        return { ...e, title: p?.title ?? null, parentTitle: null };
      }
      if (!e.parentFeedGuid) return { ...e, title: null, parentTitle: null };
      // Both lookups, and the parent is not a fallback for the item — it is a
      // second fact. An item PI has never indexed still has a parent it may
      // know perfectly well, which is what turns a bare guid into something
      // the user can recognise.
      const [ep, parent] = await Promise.all([
        resolveEpisodeByGuid(e.parentFeedGuid, e.guid),
        resolvePodcastByGuid(e.parentFeedGuid),
      ]);
      return { ...e, title: ep?.title ?? null, parentTitle: parent?.title ?? null };
    } catch {
      return { ...e, title: null, parentTitle: null };
    }
  }));
}

/**
 * Save the kind:10333 event to a file, exactly as the relays hold it.
 *
 * Module-private: one consumer, and the pure half — the refusal rule, the
 * serializer, the filename — is `lib/favorites-export.ts`. This half owns the
 * relay read, the Blob and the `<a download>`.
 *
 * **It re-reads the relays; it does not serialize the store.** The store is a
 * merged, resolved, device-local view — the very thing a backup must not be,
 * because it cannot be published back. `fetchFavoritesList` is the same reader
 * the sync cycle uses, filter and `dTag: ''` intake expectation included, so
 * this cannot drift into accepting an event the sync path would reject.
 *
 * **A read it cannot trust produces NO file.** The two failures are not
 * symmetric: no file sends the user back tomorrow, while a file holding an
 * older event than the relays now have looks identical to a good one and
 * replaces the newer list the moment it is restored. `backupRefusal` owns that
 * decision and the reason is rendered, never swallowed.
 *
 * **It never decrypts.** A private half rides into the file as the ciphertext
 * the relay served, which is both what a backup needs and what keeps a signer
 * prompt — and the user's plaintext favorites on disk — out of a control
 * nobody asked that of. `backupSummary` says so on screen, because a private
 * list looks empty in a raw event.
 */
function DownloadFavorites() {
  const identity = useApp((s) => s.identity);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'no'; text: string } | null>(null);

  // Signed out there is no event and no key to have signed one.
  if (!identity) return null;

  async function download() {
    if (!identity) return;
    setBusy(true);
    setMsg(null);
    try {
      const read = await fetchFavoritesList(identity.pubkey, resolvePublishRelays(identity));
      const refusal = backupRefusal({
        trustworthy: read.trustworthy,
        exists: read.exists,
        mode: storage.favPrivacy.get(identity.npub),
      });
      if (refusal || !read.event) {
        setMsg({ tone: 'no', text: refusal ?? 'no event came back from the relays' });
        return;
      }
      saveFile(
        new Blob([serializeFavoritesBackup(read.event)], { type: 'application/json' }),
        favoritesBackupFilename(read.event, BRAND.domain),
      );
      // The COUNT, not the tag total: an `i` tag is a favorite or a
      // placement group, and `⇧ RESTORE FROM BACKUP` reads it the same way.
      const count = favoriteIds(parseFavoritesList(read.event.tags)).length;
      setMsg({ tone: 'ok', text: backupSummary(read.event, count) });
    } catch (e) {
      setMsg({ tone: 'no', text: getErrorMessage(e, 'the relay read failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={download}
        disabled={busy}
        className="btn-mini disabled:opacity-50"
        title="Save the Nostr event holding your favorites, exactly as the relays store it."
      >
        {busy ? 'reading relays…' : '⇩ backup'}
      </button>
      {msg && (
        <span className={`text-[11px] ${msg.tone === 'ok' ? 'text-muted' : 'text-bone'}`}>
          {msg.tone === 'ok' ? msg.text : `no backup written — ${msg.text}`}
        </span>
      )}
    </span>
  );
}

/** Read by `<HomePage>`'s back control — see `showOrigin` in lib/store.ts. */
const FAVORITES_ORIGIN = { path: '/favorites', label: 'favorites' };

function inTab(row: { medium?: string }, tab: string): boolean {
  if (tab === 'all') return true;
  if (tab === '~unknown') return !row.medium;
  return row.medium?.toLowerCase() === tab;
}

/**
 * The guid is part of the haystack on purpose.
 *
 * An `<UnresolvedFavoriteRow>` has no title and prints its identifier — it is
 * the row a user is most likely to be hunting for, because it is the one they
 * might want to clean up. Matching only on titles would make every placeholder
 * vanish the moment anyone typed.
 */
function feedHay(r: FavoritePodcast): string {
  return `${r.title ?? ''} ${r.author ?? ''} ${r.podcastGuid}`.toLowerCase();
}
function itemHay(r: FavoriteEpisode): string {
  return `${r.title ?? ''} ${r.podcastTitle ?? ''} ${r.itemGuid}`.toLowerCase();
}
function matches(hay: string, query: string): boolean {
  return !query || hay.includes(query);
}

/**
 * The mixed tab's sections: one per (medium, half) pair, in MEDIUM_ORDER.
 *
 * `splitLabels` cannot name these. Under `all` it has to answer with a compound
 * — "albums & shows" — and a compound heading carries a compound COUNT, which
 * answers neither of the two questions it is made of. It read `ALBUMS & SHOWS —
 * 217` directly under a menu that had already divided the same library into
 * `MUSIC 421` and `PODCAST 23`.
 *
 * `crossSplitLabel` is the same call that menu labels its own entries with, so
 * a heading and the option that filters to it read alike — and it is what keeps
 * an audiobook feed from rendering a second section called SHOWS.
 *
 * BUILT FROM THE ROWS THE FILTER LEFT, so a medium it emptied emits no section.
 * The alternative is a column of `— 0 of 194` headings, one per medium, which
 * is the compound heading's own problem with more of it. `ofTotal` still comes
 * from the unfiltered per-medium count, because that is the number `Section`
 * below is honest about.
 */
function mediumSections<T extends { medium?: string }>(
  rows: T[],
  kind: 'feeds' | 'items',
  totals: Map<string, number>,
  narrowed: boolean,
  mediumOf: (row: T) => string | undefined = (r) => r.medium,
) {
  return groupByMedium(rows, mediumOf).map((g) => ({
    // Its OWN namespace, not the `show:<medium>` / `ep:<medium>` keys an older
    // build of this page wrote. Those said "this medium's group is folded" about
    // a group that no longer exists, and a fold under `all` is a different
    // statement from the same fold under a medium tab.
    fold: `favpage:all:${g.key}:${kind}`,
    mediumKey: g.key,
    heading: crossSplitLabel(g.key, g.label, kind),
    rows: g.rows,
    ofTotal: narrowed ? totals.get(g.key) ?? g.rows.length : null,
  }));
}

/**
 * One foldable section.
 *
 * `shown` / `ofTotal`: the heading states how many rows the section HAS, never
 * how many happen to be revealed — a count that shrank to match the visible
 * slice would be a worse lie than a long list. When a filter is narrowing it, it
 * says so explicitly rather than quietly restating a smaller number as if it
 * were the whole. `ofTotal` is the medium's own count for that half. A medium tab
 * passed the whole library's once, so ALBUMS read `60 of 65` with no album hidden.
 */
function Section({
  listId, heading, shown, ofTotal, collapsed, onToggle, action, children,
}: {
  listId: string;
  heading: string;
  shown: number;
  ofTotal: number | null;
  collapsed: boolean;
  onToggle: () => void;
  /** A control on the heading row (⤮ SHUFFLE). It positions itself in this
   *  `relative` box, so the heading stays a direct child of the section. */
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  // `!ofTotal` covers both: null under `all`, and 0 for the half a medium tab
  // does not have, which would otherwise head an empty list `EPISODES — 0`.
  if (!shown && !ofTotal) return null;
  return (
    <section className="relative">
      <CollapsibleHeading
        label={
          <>
            {heading} — {shown}
            {ofTotal !== null && ofTotal !== shown ? ` of ${ofTotal}` : ''}
          </>
        }
        collapsed={collapsed}
        onToggle={onToggle}
        controls={listId}
        className="mt-3 mb-1"
      />
      {action}
      {children}
    </section>
  );
}

/**
 * Nothing to show. TWO different claims share this component, and telling them
 * apart is the whole reason it takes `degraded`.
 *
 * `total === 0` is reached in two ways, and only one of them is an empty
 * library. The other is a degraded relay read on a device with no cache — a new
 * browser, a private tab, a second device — which is precisely the case
 * <FavoritesSyncNotice> exists for. "Nothing saved yet." is a positive claim
 * about the user's library, in the largest type on the page, and in that case
 * it is false: the list may be full and unreadable.
 *
 * Putting the notice above this branch is necessary and was not sufficient.
 * Two elements on one screen made opposite claims and the louder one was wrong,
 * which is the same failure as the silent guard this repo already paid for
 * once, one step further along: it no longer withholds silently, it withholds
 * while asserting the opposite. So the headline changes with the read, and the
 * degraded copy never says "saved" — it says what this DEVICE holds and points
 * at the retry.
 *
 * The signed-out half is unaffected: with no key there is no relay read to
 * degrade, so `degraded` is false and the onboarding copy stands.
 */
function EmptyLibrary({
  signedIn,
  degraded,
  off,
  importer,
}: { signedIn: boolean; degraded: boolean; off: boolean; importer: OpmlImporter }) {
  return (
    <div className="card p-6 flex flex-col gap-3 items-start">
      <p className="font-display text-xl">
        {degraded ? 'Nothing on this device.' : 'Nothing saved yet.'}
      </p>
      <p className="text-sm text-muted leading-relaxed max-w-prose">
        {degraded
          ? 'Your favorites could not be read from the relays, so anything saved in another app or on another device is not shown. Use retry above once you are back online.'
          : 'Tap ♡ on any show, album, episode or track and it lands here.'}
        {/* Signed in but not syncing is its own sentence. Without it the line
            below fires instead — "sign in with Nostr to sync them" — told to
            somebody who IS signed in and turned syncing off on purpose. */}
        {signedIn && off && !degraded
          && ' Favorites are set to stay on this device, so nothing saved in another app is shown here.'}
        {!signedIn && ' Favorites are stored on this device — sign in with Nostr to sync them across apps.'}
      </p>
      {/* The new user this page most often meets: someone with a library in
          ANOTHER app. Not offered on a degraded read — the list may be full
          and unreadable, and "bring your shows over" would be the same false
          claim the headline above refuses to make. */}
      {!degraded && (
        <p className="text-sm text-muted leading-relaxed max-w-prose">
          Coming from another podcast app? Export your subscriptions there as an OPML file,
          then import it here, or paste a link to it.
        </p>
      )}
      {!degraded && <OpmlImportControls importer={importer} />}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {/* Clears the selection for the same reason <AppHeader>'s wordmark does
            on this route — see `clearShowSelection`. */}
        <Link href="/" onClick={clearShowSelection} className="btn-ghost text-xs">
          ← back to search
        </Link>
      </div>
    </div>
  );
}
