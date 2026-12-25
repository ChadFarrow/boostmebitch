'use client';

// `/music/artists`: every artist the reader follows, A to Z, with a search box
// (layout A, Chad, 2026-12-25). Opened by ALL N on Music › Following.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { ARTIST_PATH, useArrival, usePageStep } from '@/lib/page-step';
import { useFollowedArtists, useNewMusicRecord, type FollowedArtist } from '@/lib/use-followed-artists';
import type { ShowOrigin } from '@/lib/use-list-handoff';
import { ArtistFollowButton } from './artist-follow-button';
import { ArtistLink, FOLLOWING_ORIGIN } from './following-page';
import { FavoritesSyncNotice } from './favorites-sync-notice';
import { PageBack } from './page-back';
import { PodcastCover } from './podcast-cover';
import { SearchClear, SEARCH_CLEAR_PAD } from './search-clear';

const ARTISTS_ORIGIN: ShowOrigin = { path: '/music/artists', label: 'artists' };

/** Without case or accents, so "beyonce" finds "Beyoncé". */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function ArtistsPage() {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const { search, origin, onBack } = useArrival(FOLLOWING_ORIGIN);
  return (
    <>
      <PageBack origin={origin} onClick={onBack} />
      <h1 className="headline mt-4 text-3xl sm:text-5xl">artists<span className="text-bolt">.</span></h1>
      <FavoritesSyncNotice />
      {/* Nothing from storage in the server's HTML. */}
      {search === null
        ? <p className="py-8 text-sm text-muted">loading your artists…</p>
        : <List key={npub ?? 'guest'} npub={npub} />}
    </>
  );
}

function List({ npub }: { npub: string | null }) {
  const live = useFollowedArtists(npub);
  const checking = useApp((s) => !!s.identity && (s.favoritesSync === 'idle' || s.favoritesSync === 'loading'));
  const degraded = useApp((s) => !!s.identity && s.favoritesSync === 'degraded');
  const step = usePageStep(ARTISTS_ORIGIN, ARTIST_PATH);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLInputElement>(null);

  // A ROW STAYS AFTER AN UNFOLLOW, until the reader leaves the page: one more
  // press follows again, so a slip costs nothing and nothing moves under the
  // finger. The record is the one the row had while it was followed.
  const [kept, setKept] = useState<Record<string, FollowedArtist>>({});
  const now = useMemo(() => Object.fromEntries(live.map((a) => [a.podcastGuid, a])), [live]);
  useEffect(() => { setKept((s) => ({ ...s, ...now })); }, [now]);
  const shown = useMemo(() => ({ ...kept, ...now }), [kept, now]);
  // The device's follows are read in an effect, beside this record.
  const read = useNewMusicRecord(npub) !== null;

  const rows = useMemo(() => {
    const q = plain(query.trim());
    return Object.values(shown)
      .filter((a) => !q || plain(a.name).includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [shown, query]);
  const total = Object.keys(shown).length;
  const onDevice = live.every((a) => !a.favorite);

  if (!total && live.length === 0) {
    return checking || !read ? <p className="py-8 text-sm text-muted">loading your artists…</p>
      : degraded ? null
        : (
          <p data-artists-none className="mt-2 text-sm text-muted">
            You follow no artists yet. Open an album and press ♡ ARTIST under the artist’s name.
          </p>
        );
  }
  return (
    <>
      <p data-artists-count className="mt-2 text-sm text-muted" role="status">
        You follow {live.length} {live.length === 1 ? 'artist' : 'artists'}{onDevice ? ' on this device' : ''}.
      </p>
      <div className="relative mt-4 max-w-xl">
        <label htmlFor="find-artist" className="sr-only">Find an artist</label>
        <input
          id="find-artist"
          ref={box}
          type="text"
          className={`input min-h-11 ${SEARCH_CLEAR_PAD}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="find an artist…"
          enterKeyHint="search"
          autoComplete="off"
        />
        <SearchClear value={query} onClear={() => setQuery('')} inputRef={box} />
      </div>
      {rows.length === 0 ? (
        <p role="status" className="mt-4 px-1 text-sm text-muted">No artist matches “{query.trim()}”.</p>
      ) : (
        <div className="list-panel mt-3">
          <ul className="max-lg:divide-y max-lg:divide-bone/10 lg:grid lg:grid-cols-2 lg:gap-x-6 lg:[&>li]:border-b lg:[&>li]:border-bone/10">
            {/* At a large text size the button wraps under the name: beside it,
                the name had no width left and vanished at 200%. */}
            {rows.map((a) => (
              <li key={a.podcastGuid} data-artist-row className="flex flex-wrap items-center justify-end gap-3 px-1 py-2.5">
                <ArtistLink artist={a} step={step} className="flex min-w-[8rem] flex-1 items-center gap-3 active:opacity-70">
                  <PodcastCover
                    image={a.image} artwork={a.cover} title={a.name} seed={a.podcastGuid}
                    className="h-14 w-14 flex-shrink-0 border border-bone/20 text-xl"
                  />
                  <span className="line-clamp-2 min-w-0 break-words font-display text-base leading-tight">{a.name}</span>
                </ArtistLink>
                <ArtistFollowButton feedGuid={a.podcastGuid} feedUrl={a.url} name={a.name} favorite={a.favorite} quiet />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
