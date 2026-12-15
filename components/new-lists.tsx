'use client';

// The two "what is new for you" pages of layout B (Chad, 2026-12-08): Podcasts
// (`/podcasts`, new episodes from the shows the reader favorited) and Music ›
// For you (`/music/for-you`, new albums from the artists they follow, and since
// PR 3b the new tracks of the albums they saved: Chad, Telegram 368, "new
// tracks of favorited MUSIC albums move from Podcasts to Music > For you").
// Both lists of new episodes and new tracks are ONE record and ONE check, split
// at paint time (`splitNewEpisodeRows`, lib/tabs.ts). Until
// layout B they were the two halves of /new (layout E, 2026-12-05); `/new` now
// redirects here. The sections themselves did not change: each one still checks
// for new items when it mounts (`CHECK_MIN_MS`), and the app runs the same
// passes when it opens and when it comes back (`<NewCheckOnOpen>`), so each
// tab's number is current before its page opens. One pass per account runs at a
// time, so a page and the app never ask twice.
//
// AN EMPTY PAGE IS A CLAIM, so each one waits for the read that could prove it
// wrong. The states, signed in or out ("read" is the relay read of the
// favorites; signed out it has always answered):
//
//   nothing at all (no favorite, no artist followed)
//     read running      -> `loading your favorites…`
//     read degraded     -> `<FavoritesSyncNotice>` alone: "nothing to check"
//                          would describe a failed read as an empty library
//     read answered     -> the empty card, with the way home
//   anything at all     -> the section, and where the section hides (no show
//                          Podcast Index has resolved; no artist that is not a
//                          playlist maker):
//     read running      -> `loading your favorites…`
//     read degraded     -> nothing: the notice above already says why
//     shows unresolved  -> `No new episodes to show yet.` (Podcasts) or
//                          `No new tracks to show yet.` (For you, with no
//                          artist followed): favorites a lookup has not
//                          resolved are still favorites, so never "favorite a
//                          show" over them. Each page counts its own side
//                          (`savedSide`): an unresolved album says nothing on
//                          Podcasts.
//     otherwise         -> the sentence that says how to get one
//
// Only the EMPTY case waits: a device that already holds favorites shows its
// list at once, and a held read never blanks it. Before the first client tick
// everything waits (the store seeds favorites from localStorage at module
// scope, so the server renders them empty). `useNewCounts` gives `feeds` and
// `artists` from the sections' own rules, so a page and its section cannot
// disagree about hiding.
//
// EACH PAGE CLEARS ONLY ITS OWN TAB'S NUMBER (`markSeen: 'podcasts' | 'music'`,
// `nextSeenRecord`): opening Podcasts never clears the Music badge, and back.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { clearShowSelection, useApp } from '@/lib/store';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { useNewCounts } from '@/lib/use-new-counts';
import { FavoritesSyncNotice } from './favorites-sync-notice';
import { PhoneShort } from './phone-short';
import { FavoritesNewEpisodes } from './favorites-new-episodes';
import { FavoritesNewMusic } from './favorites-new-music';
import { MostFavoritedPage } from './most-favorited-page';
import { favoriteArtists, newMusicArtists } from '@/lib/new-music';
import { savedSide, type NewPage } from '@/lib/tabs';

const PODCASTS_HOW = 'Favorite a show, and its new episodes show up here.';
const FOR_YOU_HOW = 'Favorite an album, and its new tracks show up here. Follow an artist with ♡ ARTIST, and its new albums do too.';

const PODCASTS_ORIGIN: ShowOrigin = { path: '/podcasts', label: 'podcasts' };
const FOR_YOU_ORIGIN: ShowOrigin = { path: '/music/for-you', label: 'following' };

/** The state table above, for one page. */
function useNewListState(page: NewPage) {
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
  // section's sentence rather than the empty card.
  const anything = useMemo(
    () => Object.keys(favorites).length > 0 || newMusicArtists(favoriteArtists(favorites), follows).length > 0,
    [favorites, follows],
  );
  // Shows (or, on For you, albums) a lookup has not resolved yet (`id` 0), on
  // THIS page's side (`savedSide`). Publishers are left out: an artist feed
  // Podcast Index never holds keeps id 0 for good, and it has no episodes or
  // tracks of its own to ask about.
  const unresolvedShows = useMemo(
    () => Object.values(favorites).some((f) => {
      if (f.id > 0 || f.medium?.trim().toLowerCase() === 'publisher') return false;
      return (savedSide(f.medium) === 'music') === (page === 'music');
    }),
    [favorites, page],
  );
  const { feeds, tracks, artists } = useNewCounts({ markSeen: page });
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  /** What the page says where its section hides — see the table at the top. */
  const instead = (sentence: string) =>
    checking ? <p className="text-muted text-sm py-4">loading your favorites…</p>
      : degraded ? null
        : <p className="text-muted text-sm py-4">{sentence}</p>;
  return { npub, checking, degraded, anything, unresolvedShows, feeds, tracks, artists, mounted, instead };
}

function NewListFrame({ title, intro, phone, how, state, after, children }: {
  title: string;
  intro: string;
  /** The intro on a phone: one line at 320px (`<PhoneShort>`). */
  phone: string;
  /** The empty card's sentence: how to put something on THIS page. */
  how: string;
  state: ReturnType<typeof useNewListState>;
  /** Shown under the empty card, and only there. */
  after?: ReactNode;
  children: ReactNode;
}) {
  const { mounted, anything, checking, degraded } = state;
  return (
    <div className="max-w-3xl lg:max-w-none">
      <h1 className="headline text-3xl sm:text-5xl">{title}<span className="text-bolt">.</span></h1>
      <p className="text-muted text-sm mt-2"><PhoneShort phone={phone}>{intro}</PhoneShort></p>
      {/* Self-hiding unless signed in AND degraded. Above every branch, so the
          reason a list is short is never inside the thing it explains. */}
      <FavoritesSyncNotice />
      {!mounted || (!anything && checking) ? (
        <p className="text-muted text-sm py-8">loading your favorites…</p>
      ) : !anything ? (
        degraded ? null : <><NothingToAsk how={how} />{after}</>
      ) : (
        // `list-panel`: from `lg:` the rows sit on a solid panel, off the
        // photo (globals.css, UI review finding 9).
        <div className="mt-6 list-panel">{children}</div>
      )}
    </div>
  );
}

/** `/podcasts`: new episodes from the shows the reader favorited (no albums: PR 3b). */
export function PodcastsPage() {
  const state = useNewListState('podcasts');
  const { openNewEpisode } = useListHandoff(PODCASTS_ORIGIN);
  // TOP PODCASTS UNDER AN EMPTY PAGE (UI review, 2026-12-08, finding 7): the
  // Podcasts tab lands here, and a new or signed-out listener saw only
  // "Nothing to check yet." Chad keeps this landing, so the page shows the Top
  // list under its sentence until a show is saved. Only where the page says
  // HOW to fill it: never while the read runs or is degraded (that would put a
  // discovery list over a library we could not read), and never over shows a
  // lookup has not resolved yet.
  const top = <MostFavoritedPage side="podcasts" embedded={{ origin: PODCASTS_ORIGIN }} />;
  const noShow = !state.feeds && !state.unresolvedShows && !state.checking && !state.degraded;
  return (
    <NewListFrame
      // The switch's word, as on Music › Following (UI review, 2026-12-08;
      // "For you" until 2026-12-14).
      title="following"
      intro="New episodes from the shows you favorited. Kept on this device."
      phone="New episodes of your saved shows."
      how={PODCASTS_HOW}
      state={state}
      after={top}
    >
      <FavoritesNewEpisodes key={state.npub ?? 'guest'} page="podcasts" onOpen={openNewEpisode} />
      {!state.feeds && state.instead(state.unresolvedShows ? 'No new episodes to show yet.' : PODCASTS_HOW)}
      {noShow && top}
    </NewListFrame>
  );
}

/**
 * `/music/for-you`: the new tracks of the albums the reader saved (PR 3b), then
 * the new albums from the artists they follow. Tracks first: they are on
 * albums the reader chose one by one, where a followed artist's new album is a
 * wider net. Each section hides on its own rule, and the page's sentence shows
 * only when both hide.
 */
export function MusicForYou() {
  const state = useNewListState('music');
  const { openFeed, openNewEpisode } = useListHandoff(FOR_YOU_ORIGIN);
  return (
    <NewListFrame
      title="following"
      intro="New tracks on the albums you saved, and new albums from the artists you follow. Kept on this device."
      phone="New from the music you saved."
      how={FOR_YOU_HOW}
      state={state}
    >
      <FavoritesNewEpisodes key={`tracks:${state.npub ?? 'guest'}`} page="music" onOpen={openNewEpisode} />
      <FavoritesNewMusic key={`music:${state.npub ?? 'guest'}`} onOpen={openFeed} />
      {!state.artists && !state.tracks
        && state.instead(state.unresolvedShows ? 'No new tracks to show yet.' : FOR_YOU_HOW)}
    </NewListFrame>
  );
}

/**
 * Each page names ITS way to fill it: layout E's one card said "favorite a show
 * or follow an artist" over both halves, and on `/podcasts` an artist followed
 * adds nothing (the final review of layout B).
 */
function NothingToAsk({ how }: { how: string }) {
  return (
    <div className="card p-6 mt-6">
      <p className="font-display text-xl">Nothing to check yet.</p>
      <p className="text-muted text-sm mt-2">{how}</p>
      {/* `clearShowSelection`, like every other page's home link: the store
          outlives the route change, so without it this lands on `/` re-opened
          to the last show. */}
      <Link href="/" onClick={clearShowSelection} className="btn-ghost btn-compact mt-4 inline-flex">
        FIND SOMETHING TO PLAY →
      </Link>
    </div>
  );
}
