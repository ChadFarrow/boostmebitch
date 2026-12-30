'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { clearShowSelection, useApp } from '@/lib/store';
import { storage, type FavView } from '@/lib/storage';
import { closedService, itemOnClosedHost } from '@/lib/moved-feeds';
import { FavoritesSyncNotice } from '@/components/favorites-sync-notice';
import { useListHandoff } from '@/lib/use-list-handoff';
import { MutesSyncNotice } from '@/components/mutes-sync-notice';
import { useFavoritesTotal } from '@/components/favorites-settings';
import { useFavoritesMode } from '@/components/favorites-privacy';
import {
  OpmlImportControls, OpmlImportPanel, useOpmlImport, type OpmlImporter,
} from '@/components/favorites-opml';
import { SelectMenu, type SelectOption } from '@/components/select-menu';
import { DeviceFavoriteRows, FavoriteFeedRows, FavoriteItemRows, sortFavorites } from '@/components/lists/favorites';
import { useDeviceFavorites } from '@/lib/device-favorites';
import { FavoritesShuffleButton } from '@/components/favorites-shuffle-button';
import { displayMedium, lacksMediumOrImage, useParentFeeds } from '@/lib/use-parent-media';
import {
  groupByMedium, feedNoun, itemNoun, splitLabels, crossSplitLabel,
  useCollapsedGroups, CollapsibleHeading,
} from '@/components/lists/grouping';
import type { FavoriteEpisode, FavoritePodcast } from '@/lib/types';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';
import { usePageStep } from '@/lib/page-step';
import { settingsHref } from '@/lib/settings-groups';

const HERE = { path: '/favorites', label: 'favorites' };
const FAV_SETTINGS = settingsHref('favorites');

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
  const toSettings = usePageStep(HERE, FAV_SETTINGS);
  const privateHalf = useApp((s) => s.favoritesPrivateHalf);
  const { mode: favMode } = useFavoritesMode();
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
  const filterRef = useRef<HTMLInputElement>(null);
  // Write through on every change: these are device settings, and a favorites
  // page you left filtered to music should still be filtered to music.
  function update(patch: Partial<typeof view>) {
    const next = { ...view, ...patch };
    setView(next);
    storage.favView.set(next);
  }

  // A link may land here with a filter: `?tab=<medium key>&split=feeds|items`.
  // Today that is a Saved page's "no known type" line, `?tab=~unknown`
  // (`components/saved-page.tsx`); its `ALL N →` opens a list on the Saved
  // page itself since 2026-12-08, and old links still land here. Applied
  // ONCE, as if the reader had pressed that filter, so it is remembered like a
  // press and the controls show it. Read from `window.location`, not
  // `useSearchParams`, which would need a Suspense boundary around the page. A
  // tab the library does not hold falls to All by the derivation below. The
  // params are then dropped from the address, so a reload keeps whatever the
  // reader chose after landing rather than the link's filter. Only a value
  // shaped like a `groupByMedium` key is kept: `bmb:fav_view` is a setting, and
  // a setting displaces caches when space is short, so a link must not be able
  // to park kilobytes there (security review of #852).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const raw = p.get('tab');
    if (raw === null) return;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    const tab = raw.trim().toLowerCase();
    if (!/^~?[a-z0-9][a-z0-9._-]{0,39}$/.test(tab)) return;
    const s = p.get('split');
    const split: 'feeds' | 'items' | 'all' = s === 'feeds' || s === 'items' ? s : 'all';
    const next = { ...storage.favView.get(), tab, split };
    setView(next);
    storage.favView.set(next);
  }, []);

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
  // The same count the account menu shows (`useFavoritesTotal`): one expression.
  const total = useFavoritesTotal();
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

  // The show handoff — `openFeed` sets the selection, records where the show
  // page's back control returns to, and goes home. One copy, shared with /new
  // (lib/use-list-handoff.ts, which carries the reasoning).
  const { openFeed, openItem } = useListHandoff(FAVORITES_ORIGIN);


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
          {/* The settings that lived on this page (who can see the list,
              BACKUP, CHECK PRIVATE FAVORITES, RESTORE, OPML) are on Settings ›
              Favorites (components/favorites-settings.tsx). Signed out, only
              OPML is there. */}
          {mounted && (
            <Link
              href={FAV_SETTINGS}
              data-fav-settings-open=""
              onClick={(e) => toSettings(e, FAV_SETTINGS)}
              className="btn-mini min-h-6"
            >
              {identity ? '⇅ backup · restore · OPML' : '⇅ OPML'}
            </Link>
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
          `tabs` is empty on the server. SOLID `bg-ink` like <AppHeader>,
          which it pins under: rows that scroll under a 90% bar showed
          through it, blurred (2026-12-05). */}
      {mounted && quickButtons.length > 1 && (
        <div
          role="group"
          aria-label="Go to section"
          className="sticky top-[var(--app-header-h)] z-10 flex gap-1 py-1 bg-ink"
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

      {/* An encrypted half beside the public tags is a state no other screen
          shows (see <PrivateFavoritesTool> in components/favorites-settings.tsx:
          its control was deleted as clutter once and restored the same night,
          because with it gone nobody could SEE that state). The tool is in the
          settings now, so the state itself stays on
          this page: one line, and the button to the tool.

          NOT in Private mode: there the encrypted half IS the list (the
          hydrator marks it 'present' on every load), so the line would be a
          permanent banner about nothing (docs/nostr.md, "A withheld private
          half now says so": a banner that never leaves stops being read). */}
      {mounted && identity && privateHalf === 'present' && favMode !== 'private' && (
        <p data-fav-private-half="" className="text-[11px] text-muted">
          Your list on Nostr also has an encrypted half.{' '}
          <Link href={FAV_SETTINGS} onClick={(e) => toSettings(e, FAV_SETTINGS)} className="btn-inline min-h-6 underline underline-offset-2 hover:text-bone">
            Check private favorites
          </Link>
        </p>
      )}

      {/* NEW EPISODES and NEW MUSIC lived here until layout E (2026-12-05);
          they were the New tab of layout E, and since layout B (2026-12-08)
          they are Podcasts and Music › For you (components/new-lists.tsx).
          This page is the library alone. */}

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
          <div ref={controlsRef} data-fav-controls className="flex flex-wrap items-center gap-2 scroll-mt-[calc(var(--app-header-h)+60px)]">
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
            {/* 7.75rem is the hint and the ✕ beside it. A narrow phone has less
                (320px had nothing at all), so there the row wraps and the sort takes a
                line of its own. */}
            <div className="relative min-w-[7.75rem] flex-1">
              <input
                ref={filterRef}
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                // Seven letters: at 390px the box has room for eight.
                placeholder="filter…"
                aria-label="Filter favorites"
                aria-describedby="fav-filter-finds"
                enterKeyHint="search"
                className={`input h-11 ${SEARCH_CLEAR_PAD}`}
              />
              <span id="fav-filter-finds" className="sr-only">Finds a title, a show or an artist.</span>
              <SearchClear value={q} onClear={() => setQ('')} inputRef={filterRef} label="Clear the filter" />
            </div>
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
        </>
      )}
    </div>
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
