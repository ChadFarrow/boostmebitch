'use client';

// The /new route's body: NEW EPISODES (from the shows the reader favorited) and
// NEW MUSIC (new albums from the artists they follow), as two underline tabs.
//
// WHY A PAGE OF ITS OWN. Layout E (Chad, 2026-12-05) made "what is new" a dock
// tab, one tap away, beside Live and Up Next. The two sections used to sit at
// the top of /favorites, above the whole library; that page is the library
// alone now. The sections themselves did not change: each one still checks for
// new items when it mounts (`CHECK_MIN_MS`), so the app looks when the reader
// opens New, as it looked when they opened Favorites — Chad's choice
// (`new-check: open`), with no check when the app starts.
//
// BOTH SECTIONS STAY MOUNTED, and the inactive one is `hidden`. Unmounting it
// would stop the NEW MUSIC check while Episodes shows, and
// `<FavoritesNewEpisodesBatch>` calls `forgetNewEpisodesBatchResult()` on
// unmount, so a switch would drop the result of a DOWNLOAD + QUEUE ALL run.
//
// The empty card is a CLAIM, so it waits for the same things /favorites waits
// for: the first client tick (the store seeds favorites from localStorage at
// module scope, so the server renders them empty) and, signed in, the relay
// read (`favoritesSync` 'idle' or 'loading'). Only the EMPTY case waits, as on
// /favorites: a device that already holds favorites shows its lists at once,
// as the sections did on /favorites, and a held read never blanks them. A
// degraded read with nothing on the device gets `<FavoritesSyncNotice>` alone:
// "nothing to check" would describe a read that failed as an empty library.

import { useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { clearShowSelection, useApp } from '@/lib/store';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { useNewCounts } from '@/lib/use-new-counts';
import { FavoritesSyncNotice } from './favorites-sync-notice';
import { FavoritesNewEpisodes } from './favorites-new-episodes';
import { FavoritesNewMusic, favoriteArtists } from './favorites-new-music';
import { newMusicArtists } from '@/lib/new-music';
import { UnderlineTabs, tabPanelProps } from './underline-tabs';

type View = 'episodes' | 'music';

const NEW_ORIGIN: ShowOrigin = { path: '/new', label: 'new' };

export function NewPage() {
  const identity = useApp((s) => s.identity);
  const npub = identity?.npub ?? null;
  const favorites = useApp((s) => s.favorites);
  // Each section hides when it has nothing to ask about; these are their two
  // rules, so the page can say why a half is empty instead of showing nothing.
  const hasFeeds = useMemo(() => Object.values(favorites).some((f) => f.id > 0), [favorites]);
  // The `checking` rule of /favorites: signed in and the relay read has not
  // answered. Signed out, the local list IS the library, so it is known at once.
  const checking = useApp(
    (s) => !!s.identity && (s.favoritesSync === 'idle' || s.favoritesSync === 'loading'),
  );
  const degraded = useApp((s) => !!s.identity && s.favoritesSync === 'degraded');
  const follows = useArtistFollows(npub);
  const hasArtists = useMemo(
    () => newMusicArtists(favoriteArtists(favorites), follows).length > 0,
    [favorites, follows],
  );
  const { episodes, music } = useNewCounts();
  const { openFeed, openNewEpisode } = useListHandoff(NEW_ORIGIN);
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState<View>('episodes');
  const idBase = useId();

  useEffect(() => {
    setMounted(true);
    // `?view=music` opens the Music half. Read here rather than with
    // `useSearchParams`, which would need a Suspense boundary around a page
    // that is otherwise static.
    if (new URLSearchParams(window.location.search).get('view') === 'music') setView('music');
  }, []);

  const label = (word: string, n: number) => (mounted && n > 0 ? `${word} · ${n}` : word);
  const nothingToAsk = !hasFeeds && !hasArtists;

  return (
    <div className="max-w-3xl lg:max-w-none">
      <div>
        <h1 className="headline text-3xl sm:text-5xl">new<span className="text-bolt">.</span></h1>
        <p className="text-muted text-sm mt-2">
          New episodes from the shows you favorited, and new albums from the artists you follow.
          Kept on this device.
        </p>
      </div>

      {/* Self-hiding unless signed in AND degraded. Above every branch, so the
          reason a list is short is never inside the thing it explains. */}
      <FavoritesSyncNotice />
      {!mounted || (nothingToAsk && checking) ? (
        <p className="text-muted text-sm py-8">loading your favorites…</p>
      ) : nothingToAsk ? (
        degraded ? null : <NothingToAsk />
      ) : (
        <>
          <UnderlineTabs
            className="mt-6"
            idBase={idBase}
            active={view}
            onChange={setView}
            tabs={[
              { id: 'episodes', label: label('Episodes', episodes) },
              { id: 'music', label: label('Music', music) },
            ]}
          />
          <div {...tabPanelProps(idBase, view)} className="mt-5">
            <div hidden={view !== 'episodes'}>
              <FavoritesNewEpisodes key={npub ?? 'guest'} onOpen={openNewEpisode} />
              {!hasFeeds && (
                <p className="text-muted text-sm py-4">Favorite a show, and its new episodes show up here.</p>
              )}
            </div>
            <div hidden={view !== 'music'}>
              <FavoritesNewMusic key={`music:${npub ?? 'guest'}`} onOpen={openFeed} />
              {!hasArtists && (
                <p className="text-muted text-sm py-4">
                  Follow an artist with ♡ ARTIST on an album, and its new albums show up here.
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function NothingToAsk() {
  return (
    <div className="card p-6 mt-6">
      <p className="font-display text-xl">Nothing to check yet.</p>
      <p className="text-muted text-sm mt-2">
        Favorite a show or follow an artist, and what is new shows up here.
      </p>
      {/* `clearShowSelection`, like every other page's home link: the store
          outlives the route change, so without it this lands on `/` re-opened
          to the last show. */}
      <Link href="/" onClick={clearShowSelection} className="btn-ghost btn-compact mt-4 inline-flex">
        ← FIND SOMETHING TO PLAY
      </Link>
    </div>
  );
}
