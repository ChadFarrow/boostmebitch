'use client';

import { memo, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { clearShowSelection, useApp } from '@/lib/store';
import { DETAIL_PATHS, savedSide } from '@/lib/tabs';
import { downloadSection } from '@/lib/util';
import { downloadManager } from '@/lib/downloads/download-manager';
import { useDownloadsReady, useDownloadsVersion } from '@/lib/downloads/use-downloads';
import { dbRowToPodcast, type DownloadRecord } from '@/lib/downloads/downloads-db';
import { useDeviceFavorites, deviceFavoritePodcast } from '@/lib/device-favorites';
import { displayImage, displayMedium, lacksMediumOrImage, useParentFeedsState } from '@/lib/use-parent-media';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { useOnline } from '@/lib/use-online';
import { ARTIST_PATH, artistHref, usePageStep } from '@/lib/page-step';
import { crossSplitLabel, groupByMedium } from '@/components/lists/grouping';
import { PhoneShort } from '@/components/phone-short';
import { sortFavorites } from '@/components/lists/favorites';
import { PodcastCover } from '@/components/podcast-cover';
import { FavoritesSyncNotice } from '@/components/favorites-sync-notice';
import {
  DeleteAfterPlaySwitch,
  downloadArtist,
  DownloadEntries,
  DownloadRow,
  DownloadSectionBlock,
  DownloadsReadError,
  useDownloadCovers,
  useFoundDownloads,
} from '@/components/downloads-page';
import { LibrarySearchBox, NothingFound, SEARCH_ROOM, useLibrarySearch } from '@/components/filter-box';
import { keepSearch } from '@/lib/kept-search';
import { feedFinds, filterFinds, itemFinds } from '@/lib/text-filter';
import { foundCount } from '@/lib/downloads/download-rules';
import type { DeviceFavorite, FavoriteEpisode, FavoritePodcast, Podcast } from '@/lib/types';

/**
 * Music › Saved and Podcasts › Saved (mockup B "no Library tab", Chad,
 * 2026-12-08: "Maybe we move favorites into music and podcast and remove the
 * library tab?", "Because this page has always been hard to read", "Then
 * downloads can be there too"). What the reader keeps, on the tab it belongs
 * to, in short sections with `ALL N →`.
 *
 * - **Which page lists a favorite is `savedSide`** (lib/tabs.ts, `check:tabs`):
 *   music, playlists and artists here on Music, every other declared medium on
 *   Podcasts. A favorite with no medium yet is on neither, and both pages say
 *   how many in one line that links to All favorites.
 * - **The sections are `/favorites`' own (medium, half) pairs**, built by the
 *   same `groupByMedium` over the same rows (device-only playlists included, an
 *   item grouped by its parent's medium), so `N` is the number `/favorites`
 *   counts under that filter too.
 * - **`ALL N →` opens that section's whole list ON THIS PAGE**:
 *   `?list=<medium key>&split=feeds|items`, or `?list=downloaded` (Chad,
 *   2026-12-08: "When I click all albums it should go to a page that just has
 *   the albums and not the old library page"). Same route, so the Music or
 *   Podcasts tab and the Saved switch stay lit, and offline the worker serves
 *   the precached document by its path (app/sw.js). The query is read, compared
 *   with the keys the rows make, and never stored or echoed.
 * - **It renders and links, and writes nothing.** No heart: `/favorites` and the
 *   show page publish the shared kind:10333 event, and a third writer is how a
 *   list gets clobbered. A tile opens the show ("← back to saved", or "← back
 *   to albums" from a whole list).
 * - **DOWNLOADED never waits for the favorites read**, and offline it comes
 *   first (Chad: "Offline: Music and Podcasts open Saved with Downloaded first").
 *   It draws `/downloads`' own row, section, cover and play path, never a copy.
 * - **"Search your library"** (Chad, 2026-12-30: "Maybe search here too") narrows what is on the
 *   page, and asks nobody anything. With words in it each section shows ALL its matches, and a
 *   section with none is not drawn. A whole list has the same box for that list. The
 *   words wait for the reader's way back from a show or a list (`keepSearch`).
 */
export type SavedSide = 'music' | 'podcasts';

const ORIGIN = {
  music: { path: '/music/saved', label: 'library' },
  podcasts: { path: '/podcasts/saved', label: 'library' },
} as const;

/** Tiles drawn per feed section: 4 on a phone (one row), 8 from `lg`. */
const TILES = 8;
/** Rows drawn per episode or download section. */
const ROWS = 3;
/** Artist chips before `+N`. */
const CHIPS = 8;

type FeedRow = FavoritePodcast | DeviceFavorite;
const isDevice = (r: FeedRow): r is DeviceFavorite => !('podcastGuid' in r);

/** One section's whole list, named by the address. */
export type SavedList = { kind: 'downloaded' } | { kind: 'feeds' | 'items'; medium: string };

/**
 * `?list=` and `?split=` as a list, or `null` for the Saved page itself. Any
 * medium key is taken as it is: it is only compared with the keys
 * `groupByMedium` makes, so a value that matches none draws "nothing here",
 * never the value.
 */
export function parseSavedList(list: string | null, split: string | null): SavedList | null {
  if (!list || list.length > 64) return null;
  if (list === 'downloaded') return { kind: 'downloaded' };
  return split === 'feeds' || split === 'items' ? { kind: split, medium: list } : null;
}

/** The address of one section's whole list: the ALL link and the show's way back. */
export function savedListHref(side: SavedSide, list: SavedList): string {
  const base = ORIGIN[side].path;
  return list.kind === 'downloaded'
    ? `${base}?list=downloaded`
    : `${base}?list=${encodeURIComponent(list.medium)}&split=${list.kind}`;
}

/**
 * The page, or one of its lists. `useSearchParams` needs a Suspense boundary
 * on a static page (`next build` fails without it), so this one wraps the
 * content only: the header and the switch stay in the prerendered document.
 */
export function SavedPage({ side }: { side: SavedSide }) {
  return (
    <Suspense fallback={<p className="text-muted text-sm">loading your favorites…</p>}>
      <SavedRoute side={side} />
    </Suspense>
  );
}

const noSubscribe = () => () => {};
/**
 * Whether the markup that React takes over was drawn for this address. The service
 * worker keeps one copy for each path, drawn with no query, and marks it
 * (app/sw.js/route.ts): its first render draws the page as that copy has it.
 */
const drawnForAddress = () => typeof document === 'undefined' || !document.documentElement.hasAttribute('data-from-cache');

function SavedRoute({ side }: { side: SavedSide }) {
  const params = useSearchParams();
  const readAddress = useSyncExternalStore(noSubscribe, () => true, drawnForAddress);
  const list = readAddress ? parseSavedList(params.get('list'), params.get('split')) : null;
  if (!list) return <SavedOverview side={side} />;
  if (list.kind === 'downloaded') return <SavedDownloadedList side={side} />;
  // Keyed, so going from one list to another starts it fresh.
  return <SavedListPage key={`${list.medium}|${list.kind}`} side={side} list={list} />;
}

/**
 * False while React hydrates the prerendered page, true on every render after
 * and on a mount by client navigation. The store hydrates from storage at
 * module scope: `{}` on the server, full on the client, so nothing from it
 * renders before this (see /favorites). Unlike a `mounted` effect, a list
 * reached by the show's BACK draws in its first commit, so the browser can put
 * the reader back where they were in a long list.
 */
function useHydrated(): boolean {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

type Section = {
  key: string;
  medium: string;
  kind: 'feeds' | 'items';
  heading: string;
  feeds?: FeedRow[];
  items?: FavoriteEpisode[];
};

/** What both the page and a whole list read: the sections, from one grouping. */
function useSavedLibrary(side: SavedSide) {
  const favorites = useApp((s) => s.favorites);
  const favoriteEpisodes = useApp((s) => s.favoriteEpisodes);
  const npub = useApp((s) => s.identity?.npub ?? null);
  // The `checking` rule of /favorites: signed in and the relay read has not
  // answered. Signed out, the local list IS the library.
  const checking = useApp((s) => !!s.identity && (s.favoritesSync === 'idle' || s.favoritesSync === 'loading'));
  const hydrated = useHydrated();

  const feedRows = useMemo(() => Object.values(favorites), [favorites]);
  const itemRows = useMemo(() => Object.values(favoriteEpisodes), [favoriteEpisodes]);
  const deviceFavs = useDeviceFavorites(npub);
  const deviceRows = useMemo(() => Object.values(deviceFavs), [deviceFavs]);
  const { parents, settled: parentsSettled } = useParentFeedsState(itemRows, lacksMediumOrImage);

  const sections = useMemo(() => {
    const feeds = groupByMedium<FeedRow>([...feedRows, ...deviceRows], (r) => r.medium);
    const items = groupByMedium(itemRows, (r) => displayMedium(r, parents));
    const mine = <T,>(gs: { key: string; label: string; rows: T[] }[]) =>
      gs.filter((g) => g.key !== '~unknown' && savedSide(g.key) === side);
    const out: Section[] = [];
    for (const g of mine(feeds)) {
      if (g.key === 'publisher') continue; // the ARTISTS chips below
      const heading = g.key === 'musicl' ? 'playlists' : crossSplitLabel(g.key, g.label, 'feeds');
      out.push({ key: `${g.key}|feeds`, medium: g.key, kind: 'feeds', heading, feeds: g.rows });
    }
    for (const g of mine(items)) {
      out.push({ key: `${g.key}|items`, medium: g.key, kind: 'items', heading: crossSplitLabel(g.key, g.label, 'items'), items: g.rows });
    }
    // `groupByMedium`'s order (music first, podcast first on its side), and
    // within a medium the feeds before the items: albums, then singles.
    const media = groupByMedium([...feeds, ...items].map((g) => g.key), (k) => k).map((g) => g.key);
    const order = (s: { medium: string; kind: string }) => media.indexOf(s.medium) * 2 + (s.kind === 'items' ? 1 : 0);
    return out.sort((x, y) => order(x) - order(y));
  }, [feedRows, deviceRows, itemRows, parents, side]);

  return { npub, checking, hydrated, feedRows, itemRows, parents, parentsSettled, sections };
}

/** The rows of a section that the words find; the section itself with no words. */
function searchSection(s: Section, words: string, favorites: Record<string, FavoritePodcast>): Section {
  if (!words) return s;
  return {
    ...s,
    feeds: s.feeds?.filter((r) => {
      if (!isDevice(r)) return feedFinds(words, r);
      const p = deviceFavoritePodcast(r);
      return filterFinds(words, p.title, p.author);
    }),
    items: s.items?.filter((r) => itemFinds(words, r, downloadArtist(favorites, r))),
  };
}
const sizeOf = (s: Section) => (s.feeds ?? s.items ?? []).length;

type SavedArtist = { guid: string; title: string; url?: string };

function SavedOverview({ side }: { side: SavedSide }) {
  const { npub, checking, hydrated, feedRows, itemRows, parents, sections } = useSavedLibrary(side);
  const online = useOnline();
  const follows = useArtistFollows(npub);

  const artists = useMemo(() => {
    if (side !== 'music') return [];
    const seen = new Set<string>();
    const out: SavedArtist[] = [];
    for (const f of feedRows) {
      if (savedSide(f.medium) !== 'music' || f.medium?.trim().toLowerCase() !== 'publisher') continue;
      const g = f.podcastGuid.toLowerCase();
      if (seen.has(g)) continue;
      seen.add(g);
      out.push({ guid: f.podcastGuid, title: f.title || f.podcastGuid, url: f.url });
    }
    for (const a of Object.values(follows)) {
      const g = a.feedGuid.toLowerCase();
      if (seen.has(g)) continue;
      seen.add(g);
      out.push({ guid: a.feedGuid, title: a.title || 'Artist', url: a.feedUrl });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }, [side, feedRows, follows]);

  // No medium yet (an entry PI has not answered for): on neither page.
  const unknown = useMemo(
    () => feedRows.filter((r) => savedSide(r.medium) === 'unknown').length
      + itemRows.filter((r) => savedSide(displayMedium(r, parents)) === 'unknown').length,
    [feedRows, itemRows, parents],
  );

  const stored = useSideDownloads(side);
  const total = sections.reduce((n, s) => n + sizeOf(s), 0) + artists.length + stored.rows.length;
  const search = useLibrarySearch(ORIGIN[side].path, hydrated ? total : 0);
  const { words } = search;
  const favorites = useApp((s) => s.favorites);
  const sectionsFound = useMemo(
    () => (words ? sections.map((s) => searchSection(s, words, favorites)).filter((s) => sizeOf(s) > 0) : sections),
    [sections, words, favorites],
  );
  const artistsFound = useMemo(() => artists.filter((a) => filterFinds(words, a.title)), [artists, words]);
  const downloadsFound = useFoundDownloads(stored.rows, words);
  const found = sectionsFound.reduce((n, s) => n + sizeOf(s), 0) + artistsFound.length + foundCount(downloadsFound);

  const downloads = <SavedDownloads side={side} stored={stored} found={downloadsFound} words={words} keep={search.keep} />;
  const anything = sections.length > 0 || artists.length > 0;

  return (
    <div data-saved-page={side}>
      <h1 className="headline text-3xl sm:text-5xl">library<span className="text-bolt">.</span></h1>
      <p className="text-muted text-sm mt-2">
        <PhoneShort phone="Your favorites and downloads.">
          {side === 'music'
            ? 'The albums, singles, playlists and artists you favorited, and the music on this device.'
            : 'The shows and episodes you favorited, and the episodes on this device.'}
        </PhoneShort>
      </p>
      <FavoritesSyncNotice />
      {search.offered && <div className="mt-4"><LibrarySearchBox search={search} what="library" found={found} /></div>}
      <div className={`mt-6 space-y-8 ${search.searching ? SEARCH_ROOM : ''}`}>
        {words && found === 0 && (checking
          ? <p className="text-muted text-sm">loading your favorites…</p>
          : <NothingFound search={search} count={total} what="things in your library" />)}
        {!online && downloads}
        {!hydrated ? (
          <p className="text-muted text-sm">loading your favorites…</p>
        ) : words ? (
          <SavedSections side={side} sections={sectionsFound} all={sections} artists={artistsFound} parents={parents} words={words} keep={search.keep} />
        ) : !anything ? (
          checking ? <p className="text-muted text-sm">loading your favorites…</p> : (
            <div className="card p-6">
              <p className="font-display text-xl">Nothing saved yet.</p>
              <p className="text-muted text-sm mt-2">
                {side === 'music'
                  ? 'Press ♡ on an album or a song, or ♡ ARTIST, and it shows here.'
                  : 'Press ♡ on a show or an episode, and it shows here.'}
              </p>
            </div>
          )
        ) : (
          <SavedSections side={side} sections={sections} all={sections} artists={artists} parents={parents} words="" keep={search.keep} />
        )}
        {online && downloads}
        {hydrated && unknown > 0 && (
          <p data-saved-unknown={unknown} className="text-muted text-sm">
            {unknown === 1 ? '1 favorite has' : `${unknown} favorites have`} no known type yet, so neither Music nor Podcasts lists {unknown === 1 ? 'it' : 'them'}.{' '}
            <Link href="/favorites?tab=~unknown" className="underline underline-offset-2 hover:text-bone">See {unknown === 1 ? 'it' : 'them'} in All favorites</Link>
          </p>
        )}
        <p className="border-t border-line pt-4">
          <Link href="/favorites" data-saved-all-favorites className="inline-flex min-h-6 items-center text-sm underline underline-offset-2 hover:text-bone text-muted">
            All favorites →
          </Link>
        </p>
      </div>
    </div>
  );
}

/**
 * The favorites' sections and the artist chips. `memo`: it is drawn again when its rows or the
 * words change, not on every letter while the phone is still busy with the last one.
 */
const SavedSections = memo(function SavedSections({ side, sections, all, artists, parents, words, keep }: {
  side: SavedSide;
  /** What to draw: with words, what they found. */
  sections: Section[];
  /** Every section, for the true number beside the found one. */
  all: Section[];
  artists: SavedArtist[];
  parents: ReadonlyMap<string, { medium?: string; image?: string }>;
  words: string;
  /** `LibrarySearch.keep`. */
  keep: () => void;
}) {
  const { openFeed, openItem } = useListHandoff(ORIGIN[side]);
  return (
    <>
      {sections.map((s) => (
        <SavedSection
          key={s.key}
          id={s.key}
          heading={s.heading}
          count={sizeOf(s)}
          of={sizeOf(all.find((x) => x.key === s.key) ?? s)}
          words={words}
          onAll={keep}
          allHref={savedListHref(side, { kind: s.kind, medium: s.medium })}
        >
          <SectionBody
            section={s}
            parents={parents}
            onOpenFeed={(p) => { keep(); openFeed(p); }}
            onOpenItem={(ep) => { keep(); return openItem(ep); }}
            all={!!words}
          />
        </SavedSection>
      ))}
      {artists.length > 0 && <ArtistChips artists={artists} everyone={!!words} onLeave={keep} />}
    </>
  );
});

/** A section's tiles or rows: the first few on the page, every one on its list. */
function SectionBody({ section, parents, onOpenFeed, onOpenItem, all = false }: {
  section: Section;
  parents: ReadonlyMap<string, { medium?: string; image?: string }>;
  onOpenFeed: (p: Podcast) => void;
  onOpenItem: (ep: FavoriteEpisode) => Promise<void>;
  all?: boolean;
}) {
  if (section.feeds) return <FeedTiles rows={section.feeds} onOpen={onOpenFeed} all={all} />;
  const items = section.items ?? [];
  return section.medium === 'music'
    ? <ItemTiles rows={items} parents={parents} onOpen={onOpenItem} all={all} />
    : <ItemRows rows={items} parents={parents} onOpen={onOpenItem} all={all} />;
}

/** "← library", above a whole list: the same look as the `ALL N →` that opened it. */
function BackToSaved({ side }: { side: SavedSide }) {
  return (
    <Link
      href={ORIGIN[side].path}
      data-saved-back
      aria-label={side === 'music' ? 'Back to Music › Library' : 'Back to Podcasts › Library'}
      className="inline-flex min-h-6 items-center font-mono text-xs uppercase tracking-widest text-bolt hover:underline"
    >
      ← library
    </Link>
  );
}

/**
 * Where the reader was on a whole list when a tile opened its show: MODULE
 * STATE, as /demu keeps its place (lib/demu-view.ts). It survives the trip to
 * the show and back, and a reload starts fresh. Saved at the press, because by
 * unmount the router may already have scrolled; an ALL press clears it, so a
 * list opened anew starts at its top.
 */
let listScroll: { path: string; y: number } | null = null;

/** The heading a list's address names before its rows are in, for the keys every library has. */
function knownHeading(list: { kind: 'feeds' | 'items'; medium: string }): string | null {
  if (list.medium === 'musicl' && list.kind === 'feeds') return 'playlists';
  if (list.medium === 'music' || list.medium === 'podcast') return crossSplitLabel(list.medium, list.medium, list.kind);
  return null;
}

/** A whole list's tiles or rows. `memo` as `SavedSections` is, and a list can be hundreds long. */
const ListRows = memo(function ListRows({ section, parents, origin, keep }: {
  section: Section;
  parents: ReadonlyMap<string, { medium?: string; image?: string }>;
  origin: ShowOrigin;
  /** `LibrarySearch.keep`. */
  keep: () => void;
}) {
  const { openFeed, openItem } = useListHandoff(origin);
  const leave = () => {
    listScroll = { path: origin.path, y: window.scrollY };
    keep();
  };
  return (
    <SectionBody
      section={section}
      parents={parents}
      onOpenFeed={(p) => { leave(); openFeed(p); }}
      onOpenItem={(ep) => { leave(); return openItem(ep); }}
      all
    />
  );
});

/**
 * One section's whole list: every album (or single, playlist, show, episode),
 * newest first, as the section draws them, with no sort or tabs (Chad,
 * 2026-12-08: "a page that just has the albums") and, since 2026-12-30, a search box. "Nothing here" is a claim, so
 * it waits for the favorites read and for the parent feeds that place a single.
 */
function SavedListPage({ side, list }: { side: SavedSide; list: { kind: 'feeds' | 'items'; medium: string } }) {
  const { checking, hydrated, parents, parentsSettled, sections } = useSavedLibrary(side);
  // Not before `hydrated`: the store is full on the client's first render, and the
  // heading of a medium that `knownHeading` has no word for would differ from the server's.
  const section = hydrated ? sections.find((s) => s.medium === list.medium && s.kind === list.kind) : undefined;
  const heading = section?.heading ?? knownHeading(list);
  const path = savedListHref(side, list);
  // One object per list (`useListHandoff` wants it stable): the show's back
  // control returns HERE, with this query, and names the list.
  const origin = useMemo<ShowOrigin>(() => ({ path, label: heading ?? ORIGIN[side].label }), [path, heading, side]);
  const count = section ? sizeOf(section) : 0;
  const search = useLibrarySearch(path, count);
  const { words } = search;
  const favorites = useApp((s) => s.favorites);
  const shown = useMemo(() => section && searchSection(section, words, favorites), [section, words, favorites]);
  const found = shown ? sizeOf(shown) : 0;
  const settled = hydrated && !checking && parentsSettled;
  const drawn = !!section;

  // Back from a show: the same place, once the tiles are on screen.
  useEffect(() => {
    if (!drawn || listScroll?.path !== path) return;
    const { y } = listScroll;
    listScroll = null;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [drawn, path]);

  return (
    // `data-saved-list` names the section the ROWS made, never the address's
    // value: one that matches nothing is not written anywhere on the page.
    // Both attributes follow `drawn`, which is false on the server AND in the
    // hydration render: React does not patch an attribute that differs only at
    // hydration, so one keyed on `section` (the store is read in the first
    // client render) stayed "none" on a direct load.
    <div data-saved-page={side} data-saved-list={drawn ? `${section.medium}|${section.kind}` : 'none'} data-saved-count={drawn ? count : undefined}>
      <BackToSaved side={side} />
      <h1 className="headline text-3xl sm:text-5xl mt-3">{heading ?? 'library'}<span className="text-bolt">.</span></h1>
      {/* In every state, as on the Saved page: a degraded read (relays down,
          a private half not opened) must say so over "Nothing saved here
          now.", not only over a drawn list. */}
      <FavoritesSyncNotice />
      {drawn ? (
        <>
          <p className="text-muted text-sm mt-2">{words ? `${found} of ${count} saved.` : count === 1 ? '1 saved.' : `${count} saved, newest first.`}</p>
          {search.offered && <div className="mt-4"><LibrarySearchBox search={search} what={section.heading} found={found} /></div>}
          <div className={`mt-6 ${search.searching ? SEARCH_ROOM : ''}`}>
            {words && found === 0
              ? <NothingFound search={search} count={count} what={section.heading} />
              : shown && <ListRows section={shown} parents={parents} origin={origin} keep={search.keep} />}
          </div>
        </>
      ) : !settled ? (
        <p className="text-muted text-sm mt-6">loading your favorites…</p>
      ) : (
        <div className="card p-6 mt-6">
          <p className="font-display text-xl">Nothing saved here now.</p>
          <p className="text-muted text-sm mt-2">
            <Link href={ORIGIN[side].path} className="underline underline-offset-2 hover:text-bone">Library</Link> lists what you favorited.
          </p>
        </div>
      )}
    </div>
  );
}

function toPodcast(f: FavoritePodcast): Podcast {
  // The cache carries no value block: the show page reads the feed itself.
  return { id: f.id, podcastGuid: f.podcastGuid, title: f.title ?? '', author: f.author, image: f.image, artwork: f.artwork, url: f.url };
}

function SavedSection({ id, heading, count, of = count, words, onAll, allHref, allLabel, children }: {
  id: string;
  heading: string;
  /** How many the section holds; with `words`, how many of `of` they found. */
  count: number;
  of?: number;
  words: string;
  /** Before the ALL link leaves the page. */
  onAll?: () => void;
  allHref: string;
  /** The link's words; default `ALL N`. */
  allLabel?: string;
  children: ReactNode;
}) {
  const headingId = `saved-${id.replace(/[^a-z0-9]+/gi, '-')}`;
  return (
    <section aria-labelledby={headingId} data-saved-section={id} data-saved-count={count}>
      <div className="flex items-baseline justify-between gap-3 mb-3">
        <h2 id={headingId} className="font-mono text-xs uppercase tracking-widest text-muted">
          {heading} · {words ? `${count} of ${of}` : count}
        </h2>
        <Link
          href={allHref}
          // The list opens at its top with an empty box, whatever was left there before.
          onClick={() => { listScroll = null; keepSearch(allHref, ''); onAll?.(); }}
          data-saved-all
          // Every section's link reads "ALL N →"; the name says which list.
          aria-label={allLabel ? undefined : `All ${of} ${heading}`}
          className="inline-flex min-h-6 items-center font-mono text-xs uppercase tracking-widest text-bolt hover:underline"
        >
          {allLabel ?? `all ${of}`} →
        </Link>
      </div>
      {children}
    </section>
  );
}

/** The page's tile grid (one row) and a whole list's (every tile, a larger cover on a phone). */
const GRID = {
  some: 'grid grid-cols-4 lg:grid-cols-8 gap-3',
  all: 'grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-x-3 gap-y-4',
};

function Tile({ title, sub, image, artwork, seed, repairGuid, onOpen, all }: {
  title: string;
  /** The artist or album under the title, on a whole list. */
  sub?: string;
  image?: string | null;
  artwork?: string | null;
  seed: string;
  /** The feed's podcast:guid: a dead cover asks once for the current one. */
  repairGuid?: string;
  onOpen?: () => void;
  all: boolean;
}) {
  const body = (
    <>
      <PodcastCover image={image} artwork={artwork} title={title} seed={seed} repairGuid={repairGuid} className="w-full aspect-square" />
      {/* No `block` beside a clamp: its display wins, and a title took 14 lines. */}
      <span className="mt-1.5 text-xs font-display leading-tight line-clamp-2 break-words">{title}</span>
      {all && sub && <span className="mt-0.5 block text-[11px] text-muted truncate">{sub}</span>}
    </>
  );
  return (
    // On the page, the 5th to 8th tile show from `lg` only: one row of four on
    // a phone. A whole list shows every tile.
    <li className={all ? 'min-w-0' : 'min-w-0 [&:nth-child(n+5)]:hidden lg:[&:nth-child(n+5)]:block'}>
      {onOpen ? (
        <button type="button" onClick={onOpen} className="block w-full text-left hover:opacity-90">{body}</button>
      ) : (
        <div>{body}</div>
      )}
    </li>
  );
}

function FeedTiles({ rows, onOpen, all }: { rows: FeedRow[]; onOpen: (p: Podcast) => void; all: boolean }) {
  // One order for both kinds: a playlist saved on this device only carries
  // `addedAt` too, so "newest first" holds across the whole list.
  const ordered: FeedRow[] = sortFavorites(rows, 'recent');
  const shown = all ? ordered : ordered.slice(0, TILES);
  return (
    <ul className={all ? GRID.all : GRID.some}>
      {shown.map((r) => {
        if (isDevice(r)) {
          const p = deviceFavoritePodcast(r);
          return <Tile key={r.feedUrl} title={p.title || r.feedUrl} sub={p.author} image={p.image} seed={r.feedUrl} onOpen={() => onOpen(p)} all={all} />;
        }
        // An entry PI has not answered for (id 0) or a carried private one has
        // no show to open yet: drawn, not pressable.
        const live = r.id > 0 && !r.carried;
        return (
          <Tile
            key={r.podcastGuid}
            title={r.title || 'Not found yet'}
            sub={r.author}
            image={r.image}
            artwork={r.artwork}
            seed={r.podcastGuid}
            repairGuid={r.podcastGuid}
            onOpen={live ? () => onOpen(toPodcast(r)) : undefined}
            all={all}
          />
        );
      })}
    </ul>
  );
}

function ItemTiles({ rows, parents, onOpen, all }: {
  rows: FavoriteEpisode[];
  parents: ReadonlyMap<string, { medium?: string; image?: string }>;
  onOpen: (ep: FavoriteEpisode) => Promise<void>;
  all: boolean;
}) {
  const sorted = sortFavorites(rows, 'recent');
  const shown = all ? sorted : sorted.slice(0, TILES);
  return (
    <ul className={all ? GRID.all : GRID.some}>
      {shown.map((r) => (
        <Tile
          key={`${r.feedGuid}|${r.itemGuid}`}
          title={r.title || r.podcastTitle || 'Not found yet'}
          sub={r.title ? r.podcastTitle : undefined}
          image={displayImage(r, parents)}
          seed={r.itemGuid}
          repairGuid={r.feedGuid || undefined}
          onOpen={r.feedGuid ? () => void onOpen(r) : undefined}
          all={all}
        />
      ))}
    </ul>
  );
}

function ItemRows({ rows, parents, onOpen, all }: {
  rows: FavoriteEpisode[];
  parents: ReadonlyMap<string, { medium?: string; image?: string }>;
  onOpen: (ep: FavoriteEpisode) => Promise<void>;
  all: boolean;
}) {
  const sorted = sortFavorites(rows, 'recent');
  const shown = all ? sorted : sorted.slice(0, ROWS);
  return (
    <ul className={all ? 'space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2' : 'space-y-2'}>
      {shown.map((r) => {
        const title = r.title || 'Not found yet';
        const body = (
          <>
            <PodcastCover image={displayImage(r, parents)} title={title} seed={r.itemGuid} repairGuid={r.feedGuid || undefined} className="w-12 h-12 flex-shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="text-sm font-display leading-tight line-clamp-2 break-words">{title}</span>
              {r.podcastTitle && <span className="block text-[11px] text-muted truncate">{r.podcastTitle}</span>}
            </span>
          </>
        );
        return (
          <li key={`${r.feedGuid}|${r.itemGuid}`} className="card p-2">
            {r.feedGuid ? (
              <button type="button" onClick={() => void onOpen(r)} className="flex w-full items-center gap-3 text-left">{body}</button>
            ) : (
              <div className="flex items-center gap-3">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ArtistChips({ artists, everyone, onLeave }: {
  artists: SavedArtist[];
  /** Every chip, no `+N`: a search shows all it found. */
  everyone: boolean;
  /** Before a chip leaves the page. */
  onLeave: () => void;
}) {
  const step = usePageStep(ORIGIN.music, ARTIST_PATH);
  const [all, setAll] = useState(false);
  const shown = all || everyone ? artists : artists.slice(0, CHIPS);
  const more = artists.length - shown.length;
  const chip = 'inline-flex max-w-full min-h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs [@media(hover:hover)]:hover:border-bone/40';
  return (
    <section aria-labelledby="saved-artists" data-saved-section="artists" data-saved-count={artists.length}>
      <h2 id="saved-artists" className="mb-3 font-mono text-xs uppercase tracking-widest text-muted">
        artists · {artists.length}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {shown.map((a) => (
          <li key={a.guid} className="min-w-0 max-w-full">
            {a.url ? (
              <a href={artistHref(a.url)} onClick={(e) => { onLeave(); step(e, artistHref(a.url!)); }} className={chip}>
                <span aria-hidden className="text-nostr">♡</span><span className="min-w-0 truncate">{a.title}</span>
              </a>
            ) : (
              // A favorite nothing resolved an address for: the show page's own
              // guid link looks it up (clearing the selection first, or the
              // page restores the last show instead), under the Music tab,
              // where artists are (`DETAIL_PATHS`, lib/tabs.ts).
              <Link href={`${DETAIL_PATHS.music}?podcast=${encodeURIComponent(a.guid)}`} onClick={() => { onLeave(); clearShowSelection(); }} className={chip}>
                <span aria-hidden className="text-nostr">♡</span><span className="min-w-0 truncate">{a.title}</span>
              </Link>
            )}
          </li>
        ))}
        {more > 0 && (
          <li>
            <button type="button" className={chip} onClick={() => setAll(true)} aria-label={`Show ${more} more artists`}>
              +{more}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** This side's finished downloads, read as `/downloads` reads them. */
function useSideDownloads(side: SavedSide) {
  useDownloadsVersion();
  // Not `downloadManager.ready()`: the server drew this page.
  const ready = useDownloadsReady();
  // The read THREW: what is in memory is not what is on disk, so no section
  // may say "nothing downloaded" (docs/downloads.md).
  const readError = ready && downloadManager.readError();
  const rows = ready ? downloadManager.listDownloads().filter((r) => downloadSection(r.feedMedium) === side) : [];
  return { ready, readError, rows };
}

/**
 * This side's downloads, as `/downloads` draws them (`DownloadRow`, its covers
 * from the stored bytes, its play path). Rendered whatever the favorites read is
 * doing: the downloads are on this device. Podcasts keeps its link at 0,
 * because its list holds "Delete after playing".
 *
 * With words in the search box: all that they found, grouped as `/downloads` groups them, under
 * its rule that no DELETE takes a download the search hides.
 */
function SavedDownloads({ side, stored, found, words, keep }: {
  side: SavedSide;
  stored: ReturnType<typeof useSideDownloads>;
  found: ReturnType<typeof useFoundDownloads>;
  words: string;
  /** `LibrarySearch.keep`. */
  keep: () => void;
}) {
  const play = useApp((s) => s.play);
  const currentEpisode = useApp((s) => s.current?.episode);
  const { openFeed } = useListHandoff(ORIGIN[side]);
  const { ready, readError, rows } = stored;
  const shown = rows.slice(0, ROWS);
  const covers = useDownloadCovers(words ? rows : shown);
  const show = (d: DownloadRecord) => {
    keep();
    openFeed(dbRowToPodcast(d));
  };
  const currentKey = downloadManager.storedKeyFor(currentEpisode);
  if (ready && !readError && rows.length === 0 && side === 'music') return null;
  // A read that failed keeps its line: what it could not read may hold the words.
  if (words && found.length === 0 && !(readError && rows.length === 0)) return null;
  return (
    <SavedSection
      id={`${side}-downloaded`}
      heading="downloaded"
      count={words ? foundCount(found) : rows.length}
      of={rows.length}
      words={words}
      onAll={keep}
      allHref={savedListHref(side, { kind: 'downloaded' })}
      allLabel={rows.length ? undefined : 'downloads'}
    >
      {!ready ? (
        <p className="text-muted text-sm">Reading your downloads…</p>
      ) : readError && rows.length === 0 ? (
        <p className="text-muted text-sm">Couldn&apos;t read your downloads.</p>
      ) : rows.length === 0 ? (
        <p className="text-muted text-sm">Nothing downloaded yet. Downloads also has the switch that deletes an episode after it plays.</p>
      ) : words ? (
        <DownloadEntries found={found} words={words} covers={covers} currentKey={currentKey} onPlay={play} onShow={show} />
      ) : (
        <ul className="space-y-2">
          {shown.map((r: DownloadRecord) => (
            <DownloadRow
              key={r.key}
              r={r}
              cover={covers[r.key]}
              isCurrent={r.key === currentKey}
              onPlay={play}
              onShow={show}
            />
          ))}
        </ul>
      )}
    </SavedSection>
  );
}

const DOWNLOADED_ORIGIN = {
  music: { path: savedListHref('music', { kind: 'downloaded' }), label: 'downloaded' },
  podcasts: { path: savedListHref('podcasts', { kind: 'downloaded' }), label: 'downloaded' },
} as const;

/**
 * This side's whole DOWNLOADED list: `/downloads`' own section for it
 * (`DownloadSectionBlock`: grouped by show, its count, size and DELETE), and
 * on Podcasts the DELETE AFTER PLAYING switch. The unfinished downloads and the
 * space line stay on `/downloads`, linked at the foot.
 */
function SavedDownloadedList({ side }: { side: SavedSide }) {
  const play = useApp((s) => s.play);
  const currentEpisode = useApp((s) => s.current?.episode);
  const { openFeed } = useListHandoff(DOWNLOADED_ORIGIN[side]);
  const { ready, readError, rows } = useSideDownloads(side);
  const covers = useDownloadCovers(rows);
  const currentKey = downloadManager.storedKeyFor(currentEpisode);
  const readOk = ready && !readError;
  const search = useLibrarySearch(DOWNLOADED_ORIGIN[side].path, rows.length);
  const { words } = search;
  const found = useFoundDownloads(rows, words);
  return (
    <div data-saved-page={side} data-saved-list="downloaded" data-saved-count={readOk ? rows.length : undefined}>
      <BackToSaved side={side} />
      <h1 className="headline text-3xl sm:text-5xl mt-3">downloaded<span className="text-bolt">.</span></h1>
      <p className="text-muted text-sm mt-2">
        {side === 'music' ? 'The music on this device. It plays with no connection.' : 'The episodes on this device. They play with no connection.'}
      </p>
      {search.offered && <div className="mt-4"><LibrarySearchBox search={search} what="downloads" found={foundCount(found)} /></div>}
      <div className={`mt-6 space-y-6 ${search.searching ? SEARCH_ROOM : ''}`}>
        {words && found.length === 0 && <NothingFound search={search} count={rows.length} what="downloads" />}
        {!ready && <p className="text-muted text-sm">Reading your downloads…</p>}
        {readError && <DownloadsReadError />}
        {ready && (
          <DownloadSectionBlock
            id={side}
            title={side === 'music' ? 'Music' : 'Podcasts'}
            noun={side === 'music' ? 'music' : 'podcast'}
            rows={rows}
            found={found}
            words={words}
            empty={readOk && rows.length === 0 ? 'Nothing downloaded yet.' : null}
            covers={covers}
            currentKey={currentKey}
            onPlay={play}
            onShow={(d) => {
              search.keep();
              openFeed(dbRowToPodcast(d));
            }}
            canDelete={readOk}
          >
            {side === 'podcasts' && <DeleteAfterPlaySwitch />}
          </DownloadSectionBlock>
        )}
        <p className="border-t border-line pt-4">
          <Link href="/downloads" data-saved-all-downloads className="inline-flex min-h-6 items-center text-sm underline underline-offset-2 hover:text-bone text-muted">
            Unfinished downloads and the space they use →
          </Link>
        </p>
      </div>
    </div>
  );
}
