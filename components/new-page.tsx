'use client';

// The /new route's body: NEW EPISODES (from the shows the reader favorited) and
// NEW MUSIC (new albums from the artists they follow), as two underline tabs.
//
// WHY A PAGE OF ITS OWN. Layout E (Chad, 2026-12-05) made "what is new" a dock
// tab, one tap away, beside Live and Up Next. The two sections used to sit at
// the top of /favorites, above the whole library; that page is the library
// alone now. The sections themselves did not change: each one still checks for
// new items when it mounts (`CHECK_MIN_MS`). Since 2026-12-05 the app also runs
// the same passes when it opens and when it comes back (`<NewCheckOnOpen>`,
// Chad: "whenever someone opens the app, can we just check to see what's
// new"), so the tab's number is current before New opens. One pass per account
// runs at a time, so this page and the app never ask twice.
//
// BOTH SECTIONS STAY MOUNTED, and the inactive one is `hidden`. Unmounting it
// would stop the NEW MUSIC check while Episodes shows, and
// `<FavoritesNewEpisodesBatch>` forgets a finished run's sentence on
// unmount (`viewNewEpisodesBatch`), so a switch would drop the result of a
// DOWNLOAD + QUEUE ALL run.
//
// AN EMPTY PAGE OR HALF IS A CLAIM, so each one waits for the read that could
// prove it wrong. The states, signed in or out ("read" is the relay read of
// the favorites; signed out it has always answered):
//
//   nothing at all (no favorite, no artist followed)
//     read running      -> `loading your favorites…`
//     read degraded     -> `<FavoritesSyncNotice>` alone: "nothing to check"
//                          would describe a failed read as an empty library
//     read answered     -> the empty card, with the way home
//   anything at all     -> the two tabs; each half shows its section, and
//                          where the section hides (no show Podcast Index has
//                          resolved; no artist that is not a playlist maker):
//     read running      -> `loading your favorites…`
//     read degraded     -> nothing: the notice above already says why
//     shows unresolved  -> `No new episodes to show yet.` (Episodes only):
//                          favorites a lookup has not resolved are still
//                          favorites, so never "favorite a show" over them
//     otherwise         -> the sentence that says how to get one
//
// Only the EMPTY case waits: a device that already holds favorites shows its
// lists at once, as the sections did on /favorites, and a held read never
// blanks them. Before the first client tick everything waits (the store seeds
// favorites from localStorage at module scope, so the server renders them
// empty). `useNewCounts` gives `feeds` and `artists` from the sections' own
// rules, so a half and its section cannot disagree about hiding.
//
// THE OPEN HALF IS IN THE ADDRESS (`?view=music`, by `replaceCurrentUrl`, on
// the same entry): an album opened from Music hands `/new?view=music` to the
// show page, and its "← back to new" steps back to this entry, which mounts on
// Music again. Episodes is the plain `/new`. The half FOLLOWS the address on
// every change, not only the first load (`<ViewFromAddress>`): the dock's New is
// a link to the plain `/new`, the same page, so nothing remounts, and a tap on
// it from Music left the address on Episodes and the screen on Music.

import { Suspense, useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { clearShowSelection, useApp } from '@/lib/store';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { useNewCounts } from '@/lib/use-new-counts';
import { replaceCurrentUrl } from '@/lib/view-history';
import { FavoritesSyncNotice } from './favorites-sync-notice';
import { FavoritesNewEpisodes } from './favorites-new-episodes';
import { FavoritesNewMusic } from './favorites-new-music';
import { favoriteArtists, newMusicArtists } from '@/lib/new-music';
import { UnderlineTabs, tabPanelProps } from './underline-tabs';

type View = 'episodes' | 'music';

const EPISODES_ORIGIN: ShowOrigin = { path: '/new', label: 'new' };
const MUSIC_ORIGIN: ShowOrigin = { path: '/new?view=music', label: 'new' };

export function NewPage() {
  const identity = useApp((s) => s.identity);
  const npub = identity?.npub ?? null;
  const favorites = useApp((s) => s.favorites);
  // The `checking` rule of /favorites: signed in and the relay read has not
  // answered. Signed out, the local list IS the library, so it is known at once.
  const checking = useApp(
    (s) => !!s.identity && (s.favoritesSync === 'idle' || s.favoritesSync === 'loading'),
  );
  const degraded = useApp((s) => !!s.identity && s.favoritesSync === 'degraded');
  const follows = useArtistFollows(npub);
  // "Anything at all": a favorite of any kind, resolved or not, or an artist
  // followed — a playlist maker included, so following only a maker gets the
  // Music half's sentence rather than the empty card.
  const anything = useMemo(
    () => Object.keys(favorites).length > 0 || newMusicArtists(favoriteArtists(favorites), follows).length > 0,
    [favorites, follows],
  );
  // Shows a lookup has not resolved yet (`id` 0). Publishers are left out: an
  // artist feed Podcast Index never holds keeps id 0 for good, and it is not a
  // show the Episodes half could ever ask about.
  const unresolvedShows = useMemo(
    () => Object.values(favorites).some((f) => !(f.id > 0) && f.medium?.toLowerCase() !== 'publisher'),
    [favorites],
  );
  // The sections' own rules (`newEpisodesAskable`, `askableArtistGuids`).
  // `markSeen`: this page open clears the New tab's number — every row it
  // paints, in both halves, counts as shown — and the rows stay until the
  // reader acts on them (Chad, 2026-12-07: "When I click the new tab can the
  // notification clear?").
  const [view, setView] = useState<View>('episodes');
  const { episodes, music, feeds, artists } = useNewCounts({ markSeen: view });
  const { openNewEpisode } = useListHandoff(EPISODES_ORIGIN);
  const { openFeed } = useListHandoff(MUSIC_ORIGIN);
  const [mounted, setMounted] = useState(false);
  const idBase = useId();

  useEffect(() => setMounted(true), []);

  const label = (word: string, n: number) => (mounted && n > 0 ? `${word} · ${n}` : word);
  const choose = (v: View) => {
    setView(v);
    const url = new URL(window.location.href);
    if (v === 'music') url.searchParams.set('view', 'music');
    else url.searchParams.delete('view');
    replaceCurrentUrl(`${url.pathname}${url.search}${url.hash}`);
  };
  /** What a half says where its section hides — see the table at the top. */
  const instead = (sentence: string) =>
    checking ? <p className="text-muted text-sm py-4">loading your favorites…</p>
      : degraded ? null
        : <p className="text-muted text-sm py-4">{sentence}</p>;

  return (
    <div className="max-w-3xl lg:max-w-none">
      <div>
        <h1 className="headline text-3xl sm:text-5xl">new<span className="text-bolt">.</span></h1>
        <p className="text-muted text-sm mt-2">
          New episodes from the shows you favorited, and new albums from the artists you follow.
          Kept on this device.
        </p>
      </div>

      {/* Its own Suspense boundary: `useSearchParams` needs one on a page that is
          otherwise static, and this child renders nothing, so nothing else on
          the page waits for the client. */}
      <Suspense fallback={null}>
        <ViewFromAddress onView={setView} />
      </Suspense>

      {/* Self-hiding unless signed in AND degraded. Above every branch, so the
          reason a list is short is never inside the thing it explains. */}
      <FavoritesSyncNotice />
      {!mounted || (!anything && checking) ? (
        <p className="text-muted text-sm py-8">loading your favorites…</p>
      ) : !anything ? (
        degraded ? null : <NothingToAsk />
      ) : (
        <>
          <UnderlineTabs
            className="mt-6"
            idBase={idBase}
            active={view}
            onChange={choose}
            tabs={[
              { id: 'episodes', label: label('Episodes', episodes) },
              { id: 'music', label: label('Music', music) },
            ]}
          />
          <div {...tabPanelProps(idBase, view)} className="mt-5">
            <div hidden={view !== 'episodes'}>
              <FavoritesNewEpisodes key={npub ?? 'guest'} onOpen={openNewEpisode} />
              {!feeds && instead(unresolvedShows
                ? 'No new episodes to show yet.'
                : 'Favorite a show, and its new episodes show up here.')}
            </div>
            <div hidden={view !== 'music'}>
              <FavoritesNewMusic key={`music:${npub ?? 'guest'}`} onOpen={openFeed} />
              {!artists && instead('Follow an artist with ♡ ARTIST on an album, and its new albums show up here.')}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Keeps the open half equal to `?view=` — on the first load, on a step back
 *  to this entry, and on a link to the plain `/new` from the Music half. */
function ViewFromAddress({ onView }: { onView: (v: View) => void }) {
  const music = useSearchParams().get('view') === 'music';
  useEffect(() => onView(music ? 'music' : 'episodes'), [music, onView]);
  return null;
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
