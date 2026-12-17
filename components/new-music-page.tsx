'use client';

// /music — New music (Chad, 2026-12-08: "Since BMB has a DeMu button I want to
// have a page to show all new music also", "sorted new to old like the DeMu").
// Every music album and single with a value block, from every host, newest
// first, without DeMu's spam (`/api/new-music`; the rules are in lib/demu.ts and
// docs/feeds.md). The DeMu page's list, search and groups, on another list:
// the whole answer arrives once, so the search is instant and complete.
// Design: docs/superpowers/specs/2026-12-08-music-podcasts-tabs-design.md.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { detailPathFor } from '@/lib/tabs';
import { rememberListPlace } from '@/lib/list-place';
import { PodcastResults } from '@/components/lists';
import { DateGroupHeading, ShowMore, useAutoReveal, useRevealed } from '@/components/lists/grouping';
import { PhoneShort } from '@/components/phone-short';
import { useAlbumCoverPlay } from '@/components/lists/use-album-cover-play';
import { useApp } from '@/lib/store';
import { DEMU_APPS, DEMU_HOUSE_APPS, DEMU_LIGHT_BADGE_APPS, demuAge, demuDateLabel, demuGroups, demuNewLabel, demuOrderSec, matchesDemuQuery, sortDemuAlbums } from '@/lib/demu';
import type { DemuAlbum } from '@/lib/demu';
import { newMusicView } from '@/lib/new-music-view';
import type { Podcast } from '@/lib/types';
import { EmuIcon } from './icons';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';

const NEW_MUSIC_ORIGIN = { path: '/music', label: 'new music' };

type Load =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'loaded'; albums: DemuAlbum[]; now: number };

const count = (n: number) => `${n.toLocaleString('en-US')} album${n === 1 ? '' : 's'}`;

function trackLabel(n: number | undefined): string {
  if (n === undefined) return '';
  return n === 1 ? 'single' : `${n} tracks`;
}

export function NewMusicPage() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [query, setQuery] = useState(newMusicView.query);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const router = useRouter();
  const coverPlay = useAlbumCoverPlay();

  const fetchList = useCallback(async () => {
    setLoad({ status: 'loading' });
    try {
      const r = await fetch('/api/new-music');
      const data = r.ok ? await r.json() : null;
      // `answered: false` is NOT LOADED, never "no new music": say so, with a retry.
      if (data?.answered === true && Array.isArray(data.albums) && data.albums.length > 0) {
        setLoad({ status: 'loaded', albums: data.albums as DemuAlbum[], now: Date.now() });
      } else {
        setLoad({ status: 'failed' });
      }
    } catch {
      setLoad({ status: 'failed' });
    }
  }, []);
  useEffect(() => { void fetchList(); }, [fetchList]);

  const now = load.status === 'loaded' ? load.now : 0;
  const albums = useMemo(() => (load.status === 'loaded' ? load.albums : []), [load]);
  const sorted = useMemo(
    () => sortDemuAlbums(albums.filter((a) => matchesDemuQuery(a, query)), Math.floor(now / 1000)),
    [albums, query, now],
  );
  const { visible, remaining, more, shown } = useRevealed(
    sorted,
    query,
    newMusicView.query === query ? newMusicView.shown : undefined,
  );
  const sentinel = useAutoReveal(remaining, more);
  const groups = useMemo(() => demuGroups(visible, new Date(now)), [visible, now]);

  // Remembered on unmount (the album route), and the scroll restored once the list is back.
  const latest = useRef({ query, shown });
  useEffect(() => { latest.current = { query, shown }; }, [query, shown]);
  useEffect(() => () => {
    newMusicView.query = latest.current.query;
    newMusicView.shown = latest.current.shown;
  }, []);
  useEffect(() => {
    if (load.status !== 'loaded' || newMusicView.scrollY <= 0) return;
    const y = newMusicView.scrollY;
    newMusicView.scrollY = 0;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [load.status]);

  function openAlbum(p: Podcast) {
    newMusicView.query = query;
    newMusicView.shown = shown;
    newMusicView.scrollY = window.scrollY;
    selectPodcast(p);
    setShowOrigin(NEW_MUSIC_ORIGIN);
    // Under the Music tab (`detailPathFor`, lib/tabs.ts): `/music/view`.
    // Back returns here at this place (lib/list-place.ts).
    rememberListPlace();
    router.push(detailPathFor(NEW_MUSIC_ORIGIN.path));
  }

  const meta = (p: Podcast) => trackLabel((p as unknown as DemuAlbum).episodeCount) || null;
  const detail = (p: Podcast) => {
    const a = p as unknown as DemuAlbum;
    const at = new Date(now);
    const sec = demuOrderSec(a, Math.floor(now / 1000));
    const date = demuDateLabel(sec, at);
    const age = demuAge(sec, at);
    if (!date && !age) return null;
    const fresh = demuNewLabel(a, Math.floor(now / 1000));
    return (
      <span className="flex flex-wrap gap-x-2">
        <span>
          {date}
          {age ? <span data-newmusic-age className="text-bolt">{date ? ' · ' : ''}{age}</span> : null}
        </span>
        {fresh ? <span className="text-bone">{fresh}</span> : null}
      </span>
    );
  };

  // The app's logo; the yellow emu only on a DeMu feed (the server sends `self`
  // only for one); no badge for any other feed.
  const coverBadge = (p: Podcast) => {
    const app = (p as unknown as DemuAlbum).app;
    const appLabel = app && DEMU_APPS[app]?.label;
    if (!appLabel) return null;
    const house = DEMU_HOUSE_APPS.includes(app);
    const label = house ? 'DeMu' : appLabel;
    return (
      <span
        data-newmusic-app={app}
        role="img"
        aria-label={label}
        title={label}
        className={`absolute -top-1.5 -left-1.5 w-5 h-5 rounded-full overflow-hidden border border-ink flex items-center justify-center ${DEMU_LIGHT_BADGE_APPS.includes(app) ? 'bg-bone' : 'bg-ink'}`}
      >
        {house ? (
          <EmuIcon className="w-3.5 h-3.5 text-bolt" />
        ) : (
          // A 96 px file from /public, drawn at 20 px, as on /demu: `next/image`
          // would only add a resize round trip for an icon this small.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/demu-apps/${app}.png`} alt="" width={20} height={20} className="w-full h-full object-cover" />
        )}
      </span>
    );
  };

  const q = query.trim();

  return (
    <>
      {/* The switch's word, New: see the Top page. */}
      <h1 className="headline text-3xl sm:text-5xl">new<span className="text-bolt">.</span></h1>
      <p data-newmusic-intro className="mt-2 max-w-xl text-sm leading-relaxed text-bone/80">
        <PhoneShort phone="New albums with a value block.">
          Every album and single with a value block, from every host, newest first.
        </PhoneShort>
      </p>

      {/* Below `sm:` the label is `sr-only`: the placeholder already says what
          the box searches, and the line it took is a row of albums on a small
          phone (UI review, 2026-12-08, finding 2). It still names the box for a
          screen reader. `mt-3` there, and `mt-3` over each week, for the same
          reason: #864's 13px row text made a row 85px tall, and at 320 x 568
          with the player open the first row then cleared the mini player by
          1px; 12px gaps give it 9. */}
      {/* A div, not a <label> round the box: the × (`<SearchClear>`) is a
          button, and a label may hold only the one control it names. */}
      <div className="mt-3 sm:mt-6 max-w-xl">
        {/* 12px, not 10: the smallest size here (UI review, 2026-12-08, finding 15). */}
        <label htmlFor="new-music-search" className="sr-only sm:not-sr-only sm:block text-xs uppercase tracking-[0.18em] text-muted sm:mb-1.5">Search new music</label>
        <div className="relative">
          <input
            id="new-music-search"
            ref={searchRef}
            type="text"
            className={`input min-h-11 ${SEARCH_CLEAR_PAD}`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="artist, album or single…"
            enterKeyHint="search"
          />
          <SearchClear value={query} onClear={() => setQuery('')} inputRef={searchRef} />
        </div>
      </div>

      {load.status === 'loading' && (
        <p className="text-xs uppercase tracking-widest text-muted mt-4 px-1">loading new music…</p>
      )}

      {load.status === 'failed' && (
        <p className="text-sm mt-4 px-1 flex flex-wrap items-center gap-3">
          <span className="text-muted">Could not load new music.</span>
          <button type="button" onClick={() => void fetchList()} className="btn-ghost btn-compact">
            try again
          </button>
        </p>
      )}

      {load.status === 'loaded' && (
        <>
          {/* Without a search, a phone shows the count on the first week line
              (`<DateGroupHeading>`), and this line from `sm:` only. */}
          <div className={`${q ? '' : 'hidden sm:block '}text-xs uppercase tracking-widest text-muted mt-4 mb-2 px-1`}>
            {q ? `${count(sorted.length)} match “${q}”` : count(sorted.length)}
          </div>
          {sorted.length === 0 ? (
            <p className="text-muted text-sm py-4 px-1">No albums match “{q}”.</p>
          ) : (
            // `list-panel`: from `lg:` the rows sit on a solid panel, off the
            // photo (globals.css, UI review finding 9).
            <div className="list-panel">
              {groups.map((g, i) => (
                <section key={g.key} className="mt-3 sm:mt-4">
                  <DateGroupHeading label={g.label} count={i === 0 && !q ? count(sorted.length) : null} />
                  <PodcastResults feeds={g.albums} selected={null} onSelect={openAlbum} meta={meta} detail={detail} coverBadge={coverBadge} coverPlay={coverPlay} />
                </section>
              ))}
              <ShowMore remaining={remaining} onClick={more} noun="albums" innerRef={sentinel} />
            </div>
          )}
        </>
      )}
    </>
  );
}
