'use client';

// The NEW and DEMU tabs of Add songs (Chad, 2026-12-20: "could we also show the
// newest released songs on there also? … And let's add a demu tab in there as well").
// The SAME two lists as /music and /demu: the same routes, so Chad's red X's are
// already applied, the same order and the same dates (`lib/demu.ts`). Both lists hold
// ALBUMS and singles, never songs, so a row is the sheet's own album row (`row`).
// Design: docs/superpowers/specs/2026-12-20-add-songs-new-demu-design.md.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ShowMore, useAutoReveal, useRevealed } from '@/components/lists/grouping';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';
import { demuDateLabel, demuOrderSec, matchesDemuQuery, sortDemuAlbums, type DemuAlbum } from '@/lib/demu';
import type { Podcast } from '@/lib/types';

export type BrowseSource = 'new' | 'demu';

const SOURCES: Record<BrowseSource, { url: string; what: string; about: string }> = {
  new: { url: '/api/new-music', what: 'new music', about: 'New albums and singles, newest first.' },
  demu: { url: '/api/demu', what: 'DeMu albums', about: 'Self-hosted albums and singles, newest first.' },
};

type Load =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'loaded'; albums: DemuAlbum[]; now: number };

/** What the sheet's album row shows more than a search result's. */
export interface BrowseExtra { detail: ReactNode; single: boolean }

/**
 * `hidden`, never unmounted: the sheet keeps a list it has shown once, so an opened album
 * or another tab does not lose the filter, the rows already shown or the loaded list.
 */
export function AddSongsBrowse({ source, hidden, row }: {
  source: BrowseSource;
  hidden: boolean;
  row: (p: Podcast, extra: BrowseExtra) => ReactNode;
}) {
  const { url, what, about } = SOURCES[source];
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [query, setQuery] = useState('');
  const boxRef = useRef<HTMLInputElement>(null);

  const fetchList = useCallback(async () => {
    setLoad({ status: 'loading' });
    try {
      const r = await fetch(url);
      const data = r.ok ? await r.json() : null;
      // `answered: false` and an empty list are NOT LOADED, never "there is no new
      // music", as on the two pages.
      setLoad(data?.answered === true && Array.isArray(data.albums) && data.albums.length > 0
        ? { status: 'loaded', albums: data.albums as DemuAlbum[], now: Date.now() }
        : { status: 'failed' });
    } catch {
      setLoad({ status: 'failed' });
    }
  }, [url]);
  useEffect(() => { void fetchList(); }, [fetchList]);

  const now = load.status === 'loaded' ? load.now : 0;
  const nowSec = Math.floor(now / 1000);
  const albums = useMemo(() => (load.status === 'loaded' ? load.albums : []), [load]);
  const sorted = useMemo(
    () => sortDemuAlbums(albums.filter((a) => matchesDemuQuery(a, query)), nowSec),
    [albums, query, nowSec],
  );
  const { visible, remaining, more } = useRevealed(sorted, query);
  const sentinel = useAutoReveal(remaining, more);

  // The date first: on a phone the line is cut at its end, and the date is why a row is here.
  const detail = (a: DemuAlbum) => {
    const tracks = a.episodeCount === undefined ? '' : a.episodeCount === 1 ? 'single' : `${a.episodeCount} tracks`;
    return [demuDateLabel(demuOrderSec(a, nowSec), new Date(now)), tracks].filter(Boolean).join(' · ');
  };

  const q = query.trim();
  return (
    <div hidden={hidden} data-browse={source}>
      <div className="relative">
        <input
          ref={boxRef}
          type="text"
          enterKeyHint="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by artist or title"
          aria-label={`Filter ${what} by artist or title`}
          data-browse-filter
          className={`w-full min-h-11 bg-transparent border border-bone/40 px-3 py-2 text-sm focus:border-bone outline-none ${SEARCH_CLEAR_PAD}`}
          autoComplete="off"
        />
        <SearchClear value={query} onClear={() => setQuery('')} inputRef={boxRef} label="Clear filter" />
      </div>
      <p className="mt-2 text-xs text-muted">{about} Open an album to pick songs.</p>
      {load.status === 'loading' && <p className="mt-3 text-sm text-muted" role="status">Loading {what}…</p>}
      {/* The press takes this button away, so it hands focus to the sheet first: with focus
          on the page, the sheet hears neither Tab nor Escape. Not to the filter box, which
          would open a phone's keyboard. */}
      {load.status === 'failed' && (
        <p className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted" role="alert" data-browse-failed>
          Could not load {what}.
          <button type="button" className="btn-mini min-h-[44px] sm:min-h-8" onClick={(e) => { e.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true }); void fetchList(); }}>TRY AGAIN</button>
        </p>
      )}
      {load.status === 'loaded' && sorted.length === 0 && (
        <p className="mt-3 text-sm text-muted" role="status">No {what} match “{q}”. SEARCH looks through all albums.</p>
      )}
      {visible.length > 0 && (
        <>
          <ul className="mt-2 divide-y divide-bone/15" aria-label={source === 'new' ? 'New music' : 'DeMu albums'}>
            {visible.map((a) => row(a as Podcast, { detail: detail(a), single: a.episodeCount === 1 }))}
          </ul>
          <ShowMore remaining={remaining} onClick={more} noun="albums" innerRef={sentinel} />
        </>
      )}
    </div>
  );
}
