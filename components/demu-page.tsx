'use client';

// /demu — every self-hosted (DeMu) music album, the newest thing first, in week,
// month and year groups, with a search box that filters the whole list.
// Design: docs/superpowers/specs/2026-11-15-demu-page-design.md; the list
// logic is pure and pinned in lib/demu.ts (`check:demu`).
//
// The whole roster arrives in one answer (`/api/demu`, ~110 KB compressed) and
// everything after that happens here: that is what makes the search instant
// AND complete — a broad word like "bitcoin" finds every DeMu album, which the
// DEMU search type (a filter over PI's ranked rows) cannot.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { detailPathFor } from '@/lib/tabs';
import { rememberListPlace } from '@/lib/list-place';
import { PodcastResults } from '@/components/lists';
import { DateGroupHeading, ShowMore, useAutoReveal, useRevealed } from '@/components/lists/grouping';
import { useAlbumCoverPlay } from '@/components/lists/use-album-cover-play';
import { useApp } from '@/lib/store';
import { DEMU_APPS, DEMU_HOUSE_APPS, DEMU_LIGHT_BADGE_APPS, demuAge, demuBreakdown, demuDateLabel, demuGroups, matchesDemuQuery, sortDemuAlbums } from '@/lib/demu';
import type { DemuAlbum } from '@/lib/demu';
import { demuHolidayFor } from '@/lib/demu-holiday';
import { demuView } from '@/lib/demu-view';
import { demuNewLabel, demuOrderSec } from '@/lib/demu';
import type { Podcast } from '@/lib/types';
import { EmuIcon } from './icons';
import { HolidayEmuIcon } from './demu-costumes';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';

const DEMU_ORIGIN = { path: '/demu', label: 'DeMu' };

/**
 * The title emu's look for the day, from the VISITOR'S clock (lib/demu-holiday.ts);
 * there is one for every day of the year. The page is prerendered, so the server
 * snapshot is `null` — the plain emu — and React swaps the costume in right
 * after hydration, with no mismatch. The costume keeps the emu's box
 * (`HolidayEmuIcon`, components/demu-costumes.tsx), so the swap moves nothing.
 * Nothing to subscribe to: no event says a look changed. `getSnapshot` runs on
 * every render, so a look that starts while the page is open shows at the next
 * render (a keystroke in the search box) or the next load.
 */
const noSubscribe = () => () => {};
const holidayNow = () => demuHolidayFor(new Date(), new URLSearchParams(window.location.search).get('holiday'));
const noHolidayOnServer = () => null;

/**
 * `failed` covers BOTH a failed request and `answered: false` (a cold or
 * unreachable roster). It is never rendered as an empty list: "no DeMu albums"
 * would be a claim about the music, made out of our own failure to ask.
 */
type Load =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'loaded'; albums: DemuAlbum[]; now: number };

const count = (n: number) => `${n.toLocaleString('en-US')} DeMu album${n === 1 ? '' : 's'}`;

function trackLabel(n: number | undefined): string {
  if (n === undefined) return '';
  return n === 1 ? 'single' : `${n} tracks`;
}

export function DemuPage() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  // Restored from where the listener left off (or from the DEMU search that
  // linked here) — see lib/demu-view.ts.
  const [query, setQuery] = useState(demuView.query);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const router = useRouter();
  // A press on a cover plays the album; the rest of the row opens it.
  const coverPlay = useAlbumCoverPlay();
  const holiday = useSyncExternalStore(noSubscribe, holidayNow, noHolidayOnServer);

  const fetchList = useCallback(async () => {
    setLoad({ status: 'loading' });
    try {
      const r = await fetch('/api/demu');
      const data = r.ok ? await r.json() : null;
      // An answered roster with NO albums read nothing (the server no longer
      // caches one, but a CDN copy or an older server could still send it):
      // "could not load", never "0 DeMu albums" over an empty-quotes no-match.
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

  // One `now` per load, so the headings do not move while somebody scrolls.
  const now = load.status === 'loaded' ? load.now : 0;
  const albums = useMemo(() => (load.status === 'loaded' ? load.albums : []), [load]);
  const sorted = useMemo(
    () => sortDemuAlbums(albums.filter((a) => matchesDemuQuery(a, query)), Math.floor(now / 1000)),
    [albums, query, now],
  );
  const { visible, remaining, more, shown } = useRevealed(
    sorted,
    query,
    demuView.query === query ? demuView.shown : undefined,
  );
  const sentinel = useAutoReveal(remaining, more);
  const groups = useMemo(() => demuGroups(visible, new Date(now)), [visible, now]);
  // The whole roster, never the filtered rows: the total does not move with the search.
  const totals = useMemo(() => (albums.length ? demuBreakdown(albums) : null), [albums]);

  // Keep the words and the revealed count for a return visit; the scroll
  // position is saved at the moment an album opens (see `openAlbum`), because
  // by the time this component unmounts the router may already have scrolled.
  const latest = useRef({ query, shown });
  useEffect(() => { latest.current = { query, shown }; }, [query, shown]);
  useEffect(() => () => {
    demuView.query = latest.current.query;
    demuView.shown = latest.current.shown;
  }, []);

  // Back from an album: return to the same place once the rows are on screen.
  useEffect(() => {
    if (load.status !== 'loaded' || demuView.scrollY <= 0) return;
    const y = demuView.scrollY;
    demuView.scrollY = 0;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [load.status]);

  /**
   * Open an album the way /playlists does: set the store, THEN navigate to `/`.
   * Never `router.push('/?podcast=…')` — see `openPlaylist` in
   * components/playlists-page.tsx for why. `setShowOrigin` comes AFTER
   * `selectPodcast`, which clears it, and gives the show page "← back to DeMu".
   */
  function openAlbum(p: Podcast) {
    demuView.query = query;
    demuView.shown = shown;
    demuView.scrollY = window.scrollY;
    selectPodcast(p);
    setShowOrigin(DEMU_ORIGIN);
    // Under the Music tab (`detailPathFor`, lib/tabs.ts): `/music/view`.
    // Back returns here at this place (lib/list-place.ts).
    rememberListPlace();
    router.push(detailPathFor(DEMU_ORIGIN.path));
  }

  // The track count rides on the author line (it may be cut on a narrow
  // phone); the date and age get their own line, which is never cut — Chad
  // chose this layout for the dates, "especially for mobile".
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
      // The row never wraps this line; with the label it must, on a 320 px phone.
      <span className="flex flex-wrap gap-x-2">
        <span>
          {date}
          {age ? <span data-demu-age className="text-bolt">{date ? ' · ' : ''}{age}</span> : null}
        </span>
        {fresh ? <span data-demu-new className="text-bone">{fresh}</span> : null}
      </span>
    );
  };

  // Shown without a value block (Homegrown Hits plays it, or MSP made it): say so
  // rather than hide it — Chad, 2026-11-16. Only when PI said none (`valueMissing`).
  const stamp = (p: Podcast) =>
    (p as unknown as DemuAlbum).valueMissing ? (
      <span
        data-demu-novalue
        className="stamp text-muted border-muted/40"
        title="This feed has no <podcast:value> block, so a boost has no one to pay."
      >
        NO VALUE BLOCK
      </span>
    ) : null;

  // Which app made the feed, as a logo in the cover's top-left corner — LNBeats'
  // idea, "just for at a glance" (Chad, 2026-11-16). Top-left, not top-right, at
  // Chad's choice after the mockups. A cached answer from before `app` existed
  // draws no badge.
  const coverBadge = (p: Podcast) => {
    const app = (p as unknown as DemuAlbum).app;
    // An answer newer than this page can name an app it has no label for.
    const appLabel = app && DEMU_APPS[app]?.label;
    if (!appLabel) return null;
    // A named tool wears its logo; every other cover (a custom generator, or none) the
    // yellow emu (Chad, 2026-12-02). The image path is built from an app the page knows.
    const house = DEMU_HOUSE_APPS.includes(app);
    return (
      <span
        data-demu-app={app}
        role="img"
        aria-label={appLabel}
        title={appLabel}
        className={`absolute -top-1.5 -left-1.5 w-5 h-5 rounded-full overflow-hidden border border-ink flex items-center justify-center ${DEMU_LIGHT_BADGE_APPS.includes(app) ? 'bg-bone' : 'bg-ink'}`}
      >
        {house ? (
          // The search menu's DEMU glyph, so the badge and the type it was
          // found under are one shape.
          <EmuIcon className="w-3.5 h-3.5 text-bolt" />
        ) : (
          // A 96 px file from /public, drawn at 20 px: `next/image` would only add a
          // resize round trip for an icon this small.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/demu-apps/${app}.png`}
            alt=""
            width={20}
            height={20}
            className="w-full h-full object-cover"
          />
        )}
      </span>
    );
  };

  const q = query.trim();

  return (
    <>
      {/* The emu: the search menu's DEMU glyph, so the page wears the shape of the
          type it lists (Chad, 2026-11-19: "use that logo for the DeMu page as well").
          The badge on a self-hosted cover below is the same component. The
          title's emu, and only that one, wears the day's costume. */}
      {/* The subtitle sits to the RIGHT of the logo (Chad, 2026-12-02: "can we have
          'Self-hosted music' to the right of DeMu maybe?"), at the foot of the
          heading. It says what DeMu is short for (Chad, 2026-12-02: "the /demu needs
          to mention decentralized music somewhere"), and "Self-hosted" opens the line
          below. It wraps under the logo only when the row is too narrow for both
          (a 320 px phone); from 360 px up they share one line. */}
      <div data-demu-head className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <h1 data-demu-title className="headline text-3xl sm:text-4xl flex items-center gap-2">
          {holiday ? (
            <HolidayEmuIcon holiday={holiday} className="w-[1em] h-[1em] text-bolt" />
          ) : (
            <EmuIcon className="w-[1em] h-[1em] text-bolt" />
          )}
          DeMu<span className="text-bolt">.</span>
        </h1>
        <p data-demu-subtitle className="pb-1 text-sm leading-relaxed text-bone/80">
          Decentralized Music.
        </p>
      </div>
      {/* The little explainer (Chad, 2026-12-02): what the list is, in his words
          "without it sounding like we're just banning people", the total he asked
          for, and a button to the breakdown. FEEDS, not albums: a feed may be one
          single or ten tracks. The numbers appear once the list has loaded. */}
      <p data-demu-intro className="mt-3 max-w-xl text-sm leading-relaxed text-bone/80">
        Self-hosted by the artist. Their music, their feed, their site, their wallet.
        {totals ? (
          <>
            {' '}
            <span data-demu-total className="text-bolt whitespace-nowrap">
              {totals.feeds.toLocaleString('en-US')} feeds from {totals.sites.toLocaleString('en-US')} sites.
            </span>
          </>
        ) : null}
      </p>
      <Link href="/demu/about" data-demu-about className="btn-ghost btn-compact mt-3 inline-flex items-center">
        HOW THIS LIST IS MADE →
      </Link>

      {/* Below `sm:` the label is `sr-only` and the count sits on the first
          week line, as on New music (UI review, 2026-12-08, finding 2). The
          explainer and HOW THIS LIST IS MADE above stay: Chad asked for both. */}
      {/* A div, not a <label> round the box: the × (`<SearchClear>`) is a
          button, and a label may hold only the one control it names. */}
      <div className="mt-3 sm:mt-6 max-w-xl">
        <label htmlFor="demu-search" className="sr-only sm:not-sr-only sm:block text-[11px] uppercase tracking-[0.18em] text-muted sm:mb-1.5">Search DeMu</label>
        <div className="relative">
          <input
            id="demu-search"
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
        <p className="text-[11px] uppercase tracking-widest text-muted mt-4 px-1">loading DeMu…</p>
      )}

      {load.status === 'failed' && (
        <p className="text-sm mt-4 px-1 flex flex-wrap items-center gap-3">
          <span className="text-muted">Could not load the DeMu list.</span>
          <button type="button" onClick={() => void fetchList()} className="btn-ghost btn-compact">
            try again
          </button>
        </p>
      )}

      {load.status === 'loaded' && (
        <>
          <div className={`${q ? '' : 'hidden sm:block '}text-[11px] uppercase tracking-widest text-muted mt-4 mb-2 px-1`}>
            {q ? `${count(sorted.length)} match “${q}”` : count(sorted.length)}
          </div>
          {sorted.length === 0 ? (
            <p className="text-muted text-sm py-4 px-1">No DeMu albums match “{q}”.</p>
          ) : (
            // `list-panel`: from `lg:` the rows sit on a solid panel, off the
            // photo (globals.css, UI review finding 9).
            <div className="list-panel">
              {groups.map((g, i) => (
                <section key={g.key} className="mt-3 sm:mt-4">
                  <DateGroupHeading label={g.label} count={i === 0 && !q ? count(sorted.length) : null} />
                  <PodcastResults feeds={g.albums} selected={null} onSelect={openAlbum} meta={meta} detail={detail} stamp={stamp} coverBadge={coverBadge} coverPlay={coverPlay} />
                </section>
              ))}
              <ShowMore remaining={remaining} onClick={more} noun="DeMu albums" innerRef={sentinel} />
            </div>
          )}
        </>
      )}
    </>
  );
}
