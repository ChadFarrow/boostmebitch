'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { favoritesShowsResolved } from '@/lib/nostr';
import { resolvePodcastByFeedUrl, resolvePodcastByGuid, piMaybeUp, warmPodcastCache } from '@/lib/podcast-meta';
import {
  isFeedGuid, mergePodrolls, recommendationRefs, sortRecommendations, staleSources,
  type PodrollCache, type RecommendationRef,
} from '@/lib/podroll-recs';
import { storage } from '@/lib/storage';
import { clearShowSelection, useApp } from '@/lib/store';
import { savedSide } from '@/lib/tabs';
import type { Podcast } from '@/lib/types';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { authorLine, mapLimit, PI_FANOUT } from '@/lib/util';
import { PodcastCover } from './podcast-cover';

/**
 * Podcasts › Recommended (bob, for Chad, 2026-12-08): every show that the
 * `<podcast:podroll>` of a saved podcast lists, one row per feed, A to Z. A show
 * already saved is left out, so the list is only what is new to the reader.
 *
 * The podrolls come from `/api/podrolls` (each saved show's channel head) and are
 * kept on this device per account (`bmb:podrecs`), one entry per saved show,
 * read again after a day. The LIST is derived from that copy and the current
 * favorites on every render, so saving or removing a show changes it at once.
 *
 * READ-ONLY. A row opens the show, like Most favorited; it has no heart, so this
 * page writes no favorite.
 *
 * Reads only while the favorites are KNOWN: signed out, or a sync that is 'ok'
 * (or 'off', local only) with its shows resolved (`favoritesShowsResolved`). A
 * half-read list would drop the entries of the shows it is missing. The account
 * is captured before each read and checked after every await, so a switch mid-
 * read writes nothing under either account (#857's lesson).
 */
const ORIGIN: ShowOrigin = { path: '/podcasts/recommended', label: 'recommended' };
/** Shows per request: `MAX_PODROLL_GUIDS` in lib/podroll-server.ts. */
const CHUNK = 20;

type Phase = 'waiting' | 'reading' | 'done' | 'partial';

async function resolveRef(ref: RecommendationRef): Promise<Podcast | null> {
  const byGuid = await resolvePodcastByGuid(ref.feedGuid);
  if (byGuid) return byGuid;
  return ref.feedUrl ? resolvePodcastByFeedUrl(ref.feedUrl) : null;
}

export function PodcastsRecommendedPage() {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const favorites = useApp((s) => s.favorites);
  const { openFeed } = useListHandoff(ORIGIN);

  const [cache, setCache] = useState<PodrollCache | null>(null);
  const [phase, setPhase] = useState<Phase>('waiting');
  const [retry, setRetry] = useState(0);
  const [podcasts, setPodcasts] = useState<Record<string, Podcast | null>>({});

  // The saved podcasts (Music's albums and artists are Music's), lower case.
  const sources = useMemo(
    () => Object.values(favorites)
      .filter((f) => savedSide(f.medium) === 'podcasts' && isFeedGuid(f.podcastGuid))
      .map((f) => f.podcastGuid.toLowerCase()),
    [favorites],
  );
  const sourcesKey = sources.join(',');
  const saved = useMemo(() => new Set(Object.keys(favorites).map((g) => g.toLowerCase())), [favorites]);
  const titleOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of Object.values(favorites)) if (f.title) m.set(f.podcastGuid.toLowerCase(), f.title);
    return m;
  }, [favorites]);

  // The stored copy of this account, shown before any read.
  useEffect(() => {
    setCache(storage.podrollRecs.get(npub));
    setPodcasts({});
  }, [npub]);

  // The store hydrates from storage at module scope: `{}` on the server, full on
  // the client. Nothing from it renders before mount (see <SavedPage>), or the
  // server's "No saved podcasts" fails hydration against the client's list.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const known = mounted && (!npub || favoritesSync === 'ok' || favoritesSync === 'off');

  useEffect(() => {
    if (!known) {
      setPhase('waiting');
      return;
    }
    const owner = npub;
    const ac = new AbortController();
    const stillOwner = () => !ac.signal.aborted && (useApp.getState().identity?.npub ?? null) === owner;
    const list = sourcesKey ? sourcesKey.split(',') : [];
    // One tick late, so a mount that is undone at once (React's dev double
    // mount, a favorites update in the same task) sends no request at all.
    const timer = setTimeout(() => void (async () => {
      const shows = owner ? favoritesShowsResolved(owner) : null;
      if (shows) await shows;
      if (!stillOwner()) return;
      let next = storage.podrollRecs.get(owner);
      const stale = staleSources(list, next, Date.now());
      if (!stale.length) {
        // Nothing to read, but a show no longer saved still leaves the copy.
        const pruned = mergePodrolls(next, {}, list, Date.now());
        if (next && Object.keys(pruned.sources).length !== Object.keys(next.sources).length) storage.podrollRecs.set(owner, pruned);
        setCache(pruned);
        setPhase('done');
        return;
      }
      setPhase('reading');
      let failed = false;
      for (let i = 0; i < stale.length; i += CHUNK) {
        const chunk = stale.slice(i, i + CHUNK);
        let answers: Record<string, unknown> | null = null;
        try {
          // `no-cache`: the device copy IS this page's cache, so a read that is
          // due must not be answered from the browser's HTTP cache.
          const res = await fetch(`/api/podrolls?guids=${chunk.join(',')}`, { signal: ac.signal, cache: 'no-cache' });
          // A 429 or a 5xx is "could not ask": nothing is written for it.
          if (res.ok) {
            const d = (await res.json()) as { podrolls?: unknown };
            if (d.podrolls && typeof d.podrolls === 'object') answers = d.podrolls as Record<string, unknown>;
          }
        } catch {
          // aborted or offline: the same "could not ask"
        }
        if (!stillOwner()) return;
        if (!answers) {
          failed = true;
          break;
        }
        // Only the shows this request asked about.
        const asked: Record<string, unknown> = {};
        for (const g of chunk) if (g in answers) asked[g] = answers[g];
        next = mergePodrolls(next, asked, list, Date.now());
        storage.podrollRecs.set(owner, next);
        setCache(next);
      }
      if (!stillOwner()) return;
      const unread = list.some((g) => !next?.sources[g]);
      setPhase(failed || unread ? 'partial' : 'done');
    })(), 0);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [known, npub, sourcesKey, retry]);

  const refs = useMemo(() => recommendationRefs(sources, cache, saved), [sources, cache, saved]);

  // Names and covers from Podcast Index: the batch first, then one by one for
  // what it did not answer, a feed address as the last try (as `<Podroll>`).
  const gen = useRef(0);
  useEffect(() => {
    const todo = refs.filter((r) => !(r.feedGuid in podcasts));
    if (!todo.length || !piMaybeUp()) return;
    const g = ++gen.current;
    void (async () => {
      await warmPodcastCache(todo.map((r) => r.feedGuid));
      if (g !== gen.current) return;
      const got = await mapLimit(todo, PI_FANOUT, resolveRef);
      if (g !== gen.current) return;
      setPodcasts((prev) => {
        const out = { ...prev };
        todo.forEach((r, i) => { out[r.feedGuid] = got[i] ?? null; });
        return out;
      });
    })();
    // `podcasts` is read for the filter only; a resolve that lands re-runs this
    // with nothing to do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refs]);

  const rows = useMemo(() => {
    const out: { guid: string; title: string; podcast: Podcast; from: string[] }[] = [];
    for (const r of refs) {
      const p = podcasts[r.feedGuid];
      if (p) out.push({ guid: r.feedGuid, title: p.title, podcast: p, from: r.from });
    }
    return sortRecommendations(out);
  }, [refs, podcasts]);
  const naming = refs.some((r) => !(r.feedGuid in podcasts));
  const unreadCount = known ? sources.filter((g) => !cache?.sources[g]).length : 0;
  // Unread is not empty: a read that failed says so, never "no recommendations".
  const unreadNote = phase === 'partial' && unreadCount > 0;
  const retryButton = (className: string) => (
    <button type="button" data-recommended-retry onClick={() => setRetry((n) => n + 1)} className={className}>TRY AGAIN</button>
  );

  const fromLine = (from: string[]) => {
    const names = from.map((g) => titleOf.get(g)).filter((t): t is string => !!t);
    if (!names.length) return null;
    return names.length === 1 ? `Recommended by ${names[0]}` : `Recommended by ${names[0]} and ${names.length - 1} more`;
  };

  return (
    <div className="max-w-3xl lg:max-w-none" data-recommended-page>
      <h1 className="headline text-3xl sm:text-5xl">recommended<span className="text-bolt">.</span></h1>
      <p className="text-muted text-sm mt-2">
        The shows that your saved podcasts recommend in the podroll of their feeds. Shows you saved are not listed. Read again once a day, on this device.
      </p>
      {known && !sources.length ? (
        <div className="card p-6 mt-6" data-recommended-state="none">
          <p className="font-display text-xl">No saved podcasts yet.</p>
          <p className="text-muted text-sm mt-2">Save a show, and the shows that it recommends come here.</p>
          <Link href="/" onClick={clearShowSelection} className="btn-ghost btn-compact mt-4 inline-flex">
            ← FIND SOMETHING TO PLAY
          </Link>
        </div>
      ) : rows.length === 0 && (phase === 'waiting' || phase === 'reading' || naming) ? (
        <p className="text-muted text-sm py-8" data-recommended-state={phase === 'waiting' ? 'waiting' : 'reading'}>
          {phase === 'waiting'
            ? 'Waiting for your saved shows…'
            : phase === 'reading'
              ? `Reading the podrolls of ${sources.length} ${sources.length === 1 ? 'show' : 'shows'}…`
              : 'Finding the recommended shows…'}
        </p>
      ) : rows.length === 0 && unreadNote ? (
        <div className="card p-6 mt-6" data-recommended-state="failed">
          <p className="font-display text-xl">Could not read the podrolls.</p>
          <p className="text-muted text-sm mt-2">
            <span data-recommended-unread={unreadCount}>
              {unreadCount} of {sources.length} {sources.length === 1 ? 'feed' : 'feeds'} could not be read.
            </span>{' '}
            A feed or the app may be offline. Try again in a minute.
          </p>
          {retryButton('btn-ghost btn-compact mt-4')}
        </div>
      ) : rows.length === 0 ? (
        <div className="card p-6 mt-6" data-recommended-state="empty">
          <p className="font-display text-xl">No recommendations yet.</p>
          <p className="text-muted text-sm mt-2">
            A show lists the shows it recommends in a podroll in its feed. None of your saved podcasts has one, or each show it lists is already saved.
          </p>
        </div>
      ) : (
        <div className="mt-6">
          <ul className="space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2" data-recommended-list>
            {rows.map((r) => {
              const by = fromLine(r.from);
              const author = authorLine(r.podcast.title, r.podcast.author);
              return (
                <li key={r.guid} className="card p-3 lg:p-4" data-recommended-row={r.guid}>
                  <button
                    type="button"
                    onClick={() => openFeed(r.podcast)}
                    className="w-full min-w-0 flex items-center gap-3 text-left"
                  >
                    <PodcastCover
                      image={r.podcast.image}
                      artwork={r.podcast.artwork}
                      title={r.podcast.title}
                      seed={r.guid}
                      className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
                    />
                    <span className="min-w-0 flex-1 block">
                      <span data-recommended-title className="text-sm sm:text-base font-display leading-tight line-clamp-2 break-words">{r.podcast.title}</span>
                      {author && <span className="text-[11px] sm:text-xs text-muted line-clamp-1 break-words sm:mt-0.5">{author}</span>}
                      {by && <span data-recommended-from className="text-[11px] sm:text-xs text-bolt/80 line-clamp-1 break-words sm:mt-0.5">{by}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {known && sources.length > 0 && (
        <p className="text-muted text-xs mt-4" data-recommended-footer>
          From the podrolls of {sources.length} saved {sources.length === 1 ? 'podcast' : 'podcasts'}.
          {phase === 'reading' && rows.length > 0 && ' Reading…'}
          {unreadNote && rows.length > 0 && (
            <>
              {' '}
              <span data-recommended-unread={unreadCount}>
                {unreadCount} {unreadCount === 1 ? 'feed' : 'feeds'} could not be read.
              </span>{' '}
              {retryButton('btn-inline')}
            </>
          )}
        </p>
      )}
    </div>
  );
}
