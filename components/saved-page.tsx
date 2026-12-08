'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { clearShowSelection, useApp } from '@/lib/store';
import { savedSide } from '@/lib/tabs';
import { downloadSection } from '@/lib/util';
import { downloadManager } from '@/lib/downloads/download-manager';
import { useDownloadsVersion } from '@/lib/downloads/use-downloads';
import { dbRowToPodcast, type DownloadRecord } from '@/lib/downloads/downloads-db';
import { useDeviceFavorites, deviceFavoritePodcast } from '@/lib/device-favorites';
import { displayImage, displayMedium, lacksMediumOrImage, useParentFeeds } from '@/lib/use-parent-media';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { useListHandoff } from '@/lib/use-list-handoff';
import { useOnline } from '@/lib/use-online';
import { crossSplitLabel, groupByMedium } from '@/components/lists/grouping';
import { sortFavorites } from '@/components/lists/favorites';
import { PodcastCover } from '@/components/podcast-cover';
import { FavoritesSyncNotice } from '@/components/favorites-sync-notice';
import { DownloadRow, useDownloadCovers } from '@/components/downloads-page';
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
 *   item grouped by its parent's medium), so `N` here is the number `/favorites`
 *   shows under the filter `ALL N →` opens (`?tab=&split=`, applied once there).
 * - **It renders and links, and writes nothing.** No heart: `/favorites` and the
 *   show page publish the shared kind:10333 event, and a third writer is how a
 *   list gets clobbered. A tile opens the show ("← back to saved").
 * - **DOWNLOADED never waits for the favorites read**, and offline it comes
 *   first (Chad: "Offline: Music and Podcasts open Saved with Downloaded first").
 *   It draws `/downloads`' own row, cover and play path, never a copy.
 */
export type SavedSide = 'music' | 'podcasts';

const ORIGIN = {
  music: { path: '/music/saved', label: 'saved' },
  podcasts: { path: '/podcasts/saved', label: 'saved' },
} as const;

/** Tiles drawn per feed section: 4 on a phone (one row), 8 from `lg`. */
const TILES = 8;
/** Rows drawn per episode or download section. */
const ROWS = 3;
/** Artist chips before `+N`. */
const CHIPS = 8;

type FeedRow = FavoritePodcast | DeviceFavorite;
const isDevice = (r: FeedRow): r is DeviceFavorite => !('podcastGuid' in r);

export function SavedPage({ side }: { side: SavedSide }) {
  const favorites = useApp((s) => s.favorites);
  const favoriteEpisodes = useApp((s) => s.favoriteEpisodes);
  const identity = useApp((s) => s.identity);
  const npub = identity?.npub ?? null;
  // The `checking` rule of /favorites: signed in and the relay read has not
  // answered. Signed out, the local list IS the library.
  const checking = useApp((s) => !!s.identity && (s.favoritesSync === 'idle' || s.favoritesSync === 'loading'));
  const online = useOnline();
  const { openFeed, openItem } = useListHandoff(ORIGIN[side]);
  // The store hydrates from storage at module scope: `{}` on the server, full
  // on the client. Nothing from it renders before mount (see /favorites).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const feedRows = useMemo(() => Object.values(favorites), [favorites]);
  const itemRows = useMemo(() => Object.values(favoriteEpisodes), [favoriteEpisodes]);
  const deviceFavs = useDeviceFavorites(npub);
  const deviceRows = useMemo(() => Object.values(deviceFavs), [deviceFavs]);
  const parents = useParentFeeds(itemRows, lacksMediumOrImage);
  const follows = useArtistFollows(npub);

  const sections = useMemo(() => {
    const feeds = groupByMedium<FeedRow>([...feedRows, ...deviceRows], (r) => r.medium);
    const items = groupByMedium(itemRows, (r) => displayMedium(r, parents));
    const mine = <T,>(gs: { key: string; label: string; rows: T[] }[]) =>
      gs.filter((g) => g.key !== '~unknown' && savedSide(g.key) === side);
    const out: { key: string; medium: string; kind: 'feeds' | 'items'; heading: string; feeds?: FeedRow[]; items?: FavoriteEpisode[] }[] = [];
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

  const artists = useMemo(() => {
    if (side !== 'music') return [];
    const seen = new Set<string>();
    const out: { guid: string; title: string; podcast?: Podcast }[] = [];
    for (const f of feedRows) {
      if (savedSide(f.medium) !== 'music' || f.medium?.trim().toLowerCase() !== 'publisher') continue;
      const g = f.podcastGuid.toLowerCase();
      if (seen.has(g)) continue;
      seen.add(g);
      out.push({ guid: f.podcastGuid, title: f.title || f.podcastGuid, podcast: f.id > 0 ? toPodcast(f) : undefined });
    }
    for (const a of Object.values(follows)) {
      const g = a.feedGuid.toLowerCase();
      if (seen.has(g)) continue;
      seen.add(g);
      out.push({ guid: a.feedGuid, title: a.title || 'Artist' });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }, [side, feedRows, follows]);

  // No medium yet (an entry PI has not answered for): on neither page.
  const unknown = useMemo(
    () => feedRows.filter((r) => savedSide(r.medium) === 'unknown').length
      + itemRows.filter((r) => savedSide(displayMedium(r, parents)) === 'unknown').length,
    [feedRows, itemRows, parents],
  );

  const downloads = <SavedDownloads side={side} />;
  const anything = sections.length > 0 || artists.length > 0;

  return (
    <div data-saved-page={side}>
      <h1 className="headline text-3xl sm:text-5xl">saved<span className="text-bolt">.</span></h1>
      <p className="text-muted text-sm mt-2">
        {side === 'music'
          ? 'The albums, singles, playlists and artists you favorited, and the music on this device.'
          : 'The shows and episodes you favorited, and the episodes on this device.'}
      </p>
      <FavoritesSyncNotice />
      <div className="mt-6 space-y-8">
        {!online && downloads}
        {!mounted ? (
          <p className="text-muted text-sm">loading your favorites…</p>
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
          <>
            {sections.map((s) => (
              <SavedSection
                key={s.key}
                id={s.key}
                heading={s.heading}
                count={(s.feeds ?? s.items ?? []).length}
                allHref={`/favorites?tab=${encodeURIComponent(s.medium)}&split=${s.kind}`}
              >
                {s.feeds ? (
                  <FeedTiles rows={s.feeds} onOpen={openFeed} />
                ) : s.medium === 'music' ? (
                  <ItemTiles rows={s.items ?? []} parents={parents} onOpen={openItem} />
                ) : (
                  <ItemRows rows={s.items ?? []} parents={parents} onOpen={openItem} />
                )}
              </SavedSection>
            ))}
            {artists.length > 0 && <ArtistChips artists={artists} onOpen={openFeed} />}
          </>
        )}
        {online && downloads}
        {mounted && unknown > 0 && (
          <p data-saved-unknown={unknown} className="text-muted text-sm">
            {unknown === 1 ? '1 favorite has' : `${unknown} favorites have`} no known type yet, so neither Music nor Podcasts lists {unknown === 1 ? 'it' : 'them'}.{' '}
            <Link href="/favorites?tab=~unknown" className="underline underline-offset-2 hover:text-bone">See {unknown === 1 ? 'it' : 'them'} in All favorites</Link>
          </p>
        )}
        <p className="border-t border-line pt-4">
          <Link href="/favorites" data-saved-all-favorites className="inline-flex min-h-6 items-center text-sm underline underline-offset-2 hover:text-bone text-muted">
            All favorites, with backup, restore and OPML →
          </Link>
        </p>
      </div>
    </div>
  );
}

function toPodcast(f: FavoritePodcast): Podcast {
  // The cache carries no value block: the show page reads the feed itself.
  return { id: f.id, podcastGuid: f.podcastGuid, title: f.title ?? '', author: f.author, image: f.image, artwork: f.artwork, url: f.url };
}

function SavedSection({ id, heading, count, allHref, allLabel, children }: {
  id: string;
  heading: string;
  count: number;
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
          {heading} · {count}
        </h2>
        <Link
          href={allHref}
          data-saved-all
          // Every section's link reads "ALL N →"; the name says which list.
          aria-label={allLabel ? undefined : `All ${count} ${heading}`}
          className="inline-flex min-h-6 items-center font-mono text-xs uppercase tracking-widest text-bolt hover:underline"
        >
          {allLabel ?? `all ${count}`} →
        </Link>
      </div>
      {children}
    </section>
  );
}

function Tile({ title, image, artwork, seed, onOpen }: {
  title: string;
  image?: string | null;
  artwork?: string | null;
  seed: string;
  onOpen?: () => void;
}) {
  const body = (
    <>
      <PodcastCover image={image} artwork={artwork} title={title} seed={seed} className="w-full aspect-square" />
      <span className="mt-1.5 block text-xs font-display leading-tight line-clamp-2 break-words">{title}</span>
    </>
  );
  return (
    // The 5th to 8th tile show from `lg` only: one row of four on a phone.
    <li className="min-w-0 [&:nth-child(n+5)]:hidden lg:[&:nth-child(n+5)]:block">
      {onOpen ? (
        <button type="button" onClick={onOpen} className="block w-full text-left hover:opacity-90">{body}</button>
      ) : (
        <div>{body}</div>
      )}
    </li>
  );
}

function FeedTiles({ rows, onOpen }: { rows: FeedRow[]; onOpen: (p: Podcast) => void }) {
  const fav = sortFavorites(rows.filter((r): r is FavoritePodcast => !isDevice(r)), 'recent');
  const shown: FeedRow[] = [...fav, ...rows.filter(isDevice)].slice(0, TILES);
  return (
    <ul className="grid grid-cols-4 lg:grid-cols-8 gap-3">
      {shown.map((r) => {
        if (isDevice(r)) {
          const p = deviceFavoritePodcast(r);
          return <Tile key={r.feedUrl} title={p.title || r.feedUrl} image={p.image} seed={r.feedUrl} onOpen={() => onOpen(p)} />;
        }
        // An entry PI has not answered for (id 0) or a carried private one has
        // no show to open yet: drawn, not pressable.
        const live = r.id > 0 && !r.carried;
        return (
          <Tile
            key={r.podcastGuid}
            title={r.title || 'Not found yet'}
            image={r.image}
            artwork={r.artwork}
            seed={r.podcastGuid}
            onOpen={live ? () => onOpen(toPodcast(r)) : undefined}
          />
        );
      })}
    </ul>
  );
}

function ItemTiles({ rows, parents, onOpen }: {
  rows: FavoriteEpisode[];
  parents: ReturnType<typeof useParentFeeds>;
  onOpen: (ep: FavoriteEpisode) => Promise<void>;
}) {
  const shown = sortFavorites(rows, 'recent').slice(0, TILES);
  return (
    <ul className="grid grid-cols-4 lg:grid-cols-8 gap-3">
      {shown.map((r) => (
        <Tile
          key={`${r.feedGuid}|${r.itemGuid}`}
          title={r.title || r.podcastTitle || 'Not found yet'}
          image={displayImage(r, parents)}
          seed={r.itemGuid}
          onOpen={r.feedGuid ? () => void onOpen(r) : undefined}
        />
      ))}
    </ul>
  );
}

function ItemRows({ rows, parents, onOpen }: {
  rows: FavoriteEpisode[];
  parents: ReturnType<typeof useParentFeeds>;
  onOpen: (ep: FavoriteEpisode) => Promise<void>;
}) {
  const shown = sortFavorites(rows, 'recent').slice(0, ROWS);
  return (
    <ul className="space-y-2">
      {shown.map((r) => {
        const title = r.title || 'Not found yet';
        const body = (
          <>
            <PodcastCover image={displayImage(r, parents)} title={title} seed={r.itemGuid} className="w-12 h-12 flex-shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-display leading-tight line-clamp-2 break-words">{title}</span>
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

function ArtistChips({ artists, onOpen }: {
  artists: { guid: string; title: string; podcast?: Podcast }[];
  onOpen: (p: Podcast) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? artists : artists.slice(0, CHIPS);
  const more = artists.length - shown.length;
  const chip = 'inline-flex min-h-8 items-center gap-1.5 rounded border border-line px-2.5 text-xs hover:border-bone/40';
  return (
    <section aria-labelledby="saved-artists" data-saved-section="artists" data-saved-count={artists.length}>
      <h2 id="saved-artists" className="mb-3 font-mono text-xs uppercase tracking-widest text-muted">
        artists · {artists.length}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {shown.map((a) => (
          <li key={a.guid}>
            {a.podcast ? (
              <button type="button" className={chip} onClick={() => onOpen(a.podcast as Podcast)}>
                <span aria-hidden className="text-nostr">♡</span>{a.title}
              </button>
            ) : (
              // A followed artist whose feed this device never resolved: the
              // show page's own guid link opens it (clearing the selection
              // first, or `/` restores the last show instead).
              <Link href={`/?podcast=${encodeURIComponent(a.guid)}`} onClick={clearShowSelection} className={chip}>
                <span aria-hidden className="text-nostr">♡</span>{a.title}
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

/**
 * This side's downloads, as `/downloads` draws them (`DownloadRow`, its covers
 * from the stored bytes, its play path). Rendered whatever the favorites read is
 * doing: the downloads are on this device. Podcasts keeps its link at 0,
 * because "Delete after playing" is set on `/downloads`.
 */
function SavedDownloads({ side }: { side: SavedSide }) {
  useDownloadsVersion();
  const play = useApp((s) => s.play);
  const currentEpisode = useApp((s) => s.current?.episode);
  const { openFeed } = useListHandoff(ORIGIN[side]);
  const ready = downloadManager.ready();
  const rows = downloadManager.listDownloads().filter((r) => downloadSection(r.feedMedium) === side);
  const shown = rows.slice(0, ROWS);
  const covers = useDownloadCovers(shown);
  const currentKey = downloadManager.storedKeyFor(currentEpisode);
  if (ready && rows.length === 0 && side === 'music') return null;
  return (
    <SavedSection
      id={`${side}-downloaded`}
      heading="downloaded"
      count={rows.length}
      allHref="/downloads"
      allLabel={rows.length ? undefined : 'downloads'}
    >
      {!ready ? (
        <p className="text-muted text-sm">Reading your downloads…</p>
      ) : rows.length === 0 ? (
        <p className="text-muted text-sm">Nothing downloaded yet. Downloads also has the switch that deletes an episode after it plays.</p>
      ) : (
        <ul className="space-y-2">
          {shown.map((r: DownloadRecord) => (
            <DownloadRow
              key={r.key}
              r={r}
              cover={covers[r.key]}
              isCurrent={r.key === currentKey}
              onPlay={play}
              onShow={(d) => openFeed(dbRowToPodcast(d))}
            />
          ))}
        </ul>
      )}
    </SavedSection>
  );
}
