'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { mostFavoritedRows, type MostFavoritedRow } from '@/lib/most-favorited';
import { clearShowSelection } from '@/lib/store';
import type { Podcast } from '@/lib/types';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { PhoneShort } from './phone-short';
import { PodcastCover } from './podcast-cover';

/**
 * Podcasts › Most favorited and Music › Most favorited (Chad, Telegram 403/408/418,
 * 2026-12-08): the shows and albums the most people favorited on Nostr. The server
 * counts (lib/most-favorited-server.ts) and sends totals only: a feed and how many
 * named people favorite it, never who. A row opens the show or album; it has no heart,
 * so this page writes no favorite.
 */
type Side = 'podcasts' | 'music';

// Module-level, so the handoff gets the same object on every render.
const ORIGINS: Record<Side, ShowOrigin> = {
  podcasts: { path: '/podcasts/most-favorited', label: 'most favorited' },
  music: { path: '/music/most-favorited', label: 'most favorited' },
};

// `phone`: the intro on a phone, one line at 320px (`<PhoneShort>`).
const WORDS: Record<Side, { intro: string; phone: string; empty: string }> = {
  podcasts: {
    phone: 'Shows most favorited on Nostr.',
    intro: 'The shows that the most people favorited on Nostr: 10 at most, each with 2 people or more. Counted about once an hour from public favorites.',
    empty: 'No show has enough favorites to list yet.',
  },
  music: {
    phone: 'Albums most favorited on Nostr.',
    intro: 'The albums and singles that 2 or more people favorited on Nostr. Counted about once an hour from public favorites.',
    empty: 'No album or single has 2 favorites yet.',
  },
};

type State =
  | { phase: 'loading' }
  | { phase: 'failed' }
  | { phase: 'ready'; rows: MostFavoritedRow[]; countedAt: number };

const asPodcast = (r: MostFavoritedRow): Podcast => ({
  id: r.id, podcastGuid: r.guid, title: r.title, author: r.author, image: r.image, artwork: r.artwork, medium: r.medium,
});

/**
 * `embedded`: the list under another page's empty card, not a page of its own
 * (UI review, 2026-12-08, finding 7: Podcasts › For you landed every new or
 * signed-out listener on "Nothing to check yet."). It gets a smaller `h2`, the
 * host page's `origin` (so a row's ← back returns there), no empty card (the
 * host already has one, with the way home; a failed count shows nothing either)
 * and its own data attribute, so the Top page's e2e selectors never count it.
 */
export function MostFavoritedPage({ side, embedded }: { side: Side; embedded?: { origin: ShowOrigin } }) {
  const { openFeed } = useListHandoff(embedded?.origin ?? ORIGINS[side]);
  const [state, setState] = useState<State>({ phase: 'loading' });

  const load = useCallback(async (signal?: AbortSignal) => {
    setState({ phase: 'loading' });
    try {
      const res = await fetch('/api/most-favorited', { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = (await res.json()) as Record<string, unknown>;
      if (!Number.isFinite(d.countedAt) || !Array.isArray(d[side])) throw new Error('not a count');
      setState({ phase: 'ready', rows: mostFavoritedRows(d[side]), countedAt: d.countedAt as number });
    } catch {
      if (!signal?.aborted) setState({ phase: 'failed' });
    }
  }, [side]);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  const words = WORDS[side];
  // Embedded, a failed or empty count says nothing: the host page's own card
  // already says what goes there and offers the way home.
  if (embedded && (state.phase === 'failed' || (state.phase === 'ready' && state.rows.length === 0))) return null;
  return (
    <div
      className={embedded ? 'mt-10' : 'max-w-3xl lg:max-w-none'}
      data-most-favorited={embedded ? undefined : side}
      data-top-embedded={embedded ? side : undefined}
    >
      {embedded ? (
        <>
          <h2 className="headline text-2xl sm:text-3xl">top {side}<span className="text-bolt">.</span></h2>
          <p className="text-muted text-sm mt-2">The {side === 'podcasts' ? 'shows' : 'albums'} the most people favorited on Nostr. Start with one of these.</p>
        </>
      ) : (
        <>
          {/* The switch's own word, Top (UI review, 2026-12-08: a title names the
              control that opened it). The intro says "most favorited". */}
          <h1 className="headline text-3xl sm:text-5xl">top<span className="text-bolt">.</span></h1>
          <p className="text-muted text-sm mt-2"><PhoneShort phone={words.phone}>{words.intro}</PhoneShort></p>
        </>
      )}
      {state.phase === 'loading' ? (
        <p className="text-muted text-sm py-8" data-most-favorited-state="loading">counting favorites…</p>
      ) : state.phase === 'failed' ? (
        <div className="card p-6 mt-6" data-most-favorited-state="failed">
          <p className="font-display text-xl">Could not load the counts.</p>
          <p className="text-muted text-sm mt-2">Nothing was counted, or the app is offline. Try again in a minute.</p>
          <button type="button" onClick={() => void load()} className="btn-ghost btn-compact mt-4">RETRY</button>
        </div>
      ) : state.rows.length === 0 ? (
        <div className="card p-6 mt-6" data-most-favorited-state="empty">
          <p className="font-display text-xl">{words.empty}</p>
          <p className="text-muted text-sm mt-2">The list grows as more people favorite the same feeds.</p>
          {/* `clearShowSelection`, like every other page's home link: the store
              outlives the route change, so without it this lands on `/` re-opened
              to the last show. */}
          <Link href="/" onClick={clearShowSelection} className="btn-ghost btn-compact mt-4 inline-flex">
            FIND SOMETHING TO PLAY →
          </Link>
        </div>
      ) : (
        <div className="mt-6">
          <ul className="list-panel space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2">
            {state.rows.map((r) => (
              <li key={r.guid} className="card p-3 lg:p-4">
                {/* The cover, the text and the count are ONE control to one place. */}
                <button
                  type="button"
                  onClick={() => openFeed(asPodcast(r))}
                  aria-label={`${r.title}, ${r.count} people`}
                  className="w-full min-w-0 flex items-center gap-3 text-left"
                >
                  <PodcastCover
                    image={r.image}
                    artwork={r.artwork}
                    title={r.title}
                    seed={r.guid}
                    repairGuid={r.guid}
                    className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
                  />
                  <span className="min-w-0 flex-1 block">
                    <span data-most-favorited-title className="text-sm sm:text-base font-display leading-tight line-clamp-2 break-words">{r.title}</span>
                    {r.author && <span className="text-[11px] sm:text-xs text-muted line-clamp-1 break-words sm:mt-0.5">{r.author}</span>}
                  </span>
                  <span className="flex-shrink-0 flex flex-col items-end leading-none" aria-hidden>
                    <span data-most-favorited-count className="font-mono text-lg text-bolt">{r.count}</span>
                    <span className="text-[11px] uppercase tracking-wider text-muted mt-1">people</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="text-muted text-xs mt-4">
            Counted {new Date(state.countedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.
          </p>
        </div>
      )}
    </div>
  );
}
