'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { favoritesShowsResolved } from '@/lib/nostr';
import { lookupFeedGuids, lookupFeedUrls } from '@/lib/podcast-meta';
import {
  finalRecommendations, isFeedGuid, mergePodrolls, recommendationRefs, staleSources,
  type PodrollCache,
} from '@/lib/podroll-recs';
import { storage } from '@/lib/storage';
import { clearShowSelection, useApp } from '@/lib/store';
import { savedSide } from '@/lib/tabs';
import type { Podcast } from '@/lib/types';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { authorLine } from '@/lib/util';
import { FavoritesSyncNotice } from './favorites-sync-notice';
import { PhoneShort } from './phone-short';
import { PodcastCover } from './podcast-cover';

/**
 * Podcasts › Recommended (bob, for Chad, 2026-12-08): every show that the
 * `<podcast:podroll>` of a saved podcast lists, one row per show, A to Z. A show
 * already saved is left out, so the list is only what is new to the reader.
 *
 * The podrolls come from `/api/podrolls` (each saved show's channel head) and are
 * kept on this device per account (`bmb:podrecs`), one entry per saved show,
 * read again after a day. The LIST is derived from that copy and the current
 * favorites on every render, so saving or removing a show changes it at once.
 *
 * The LIST is read-only. A row opens the show, like Most favorited; it has no
 * heart, so nothing on the list writes a favorite. (The shared
 * `<FavoritesSyncNotice>` it shows on a degraded read keeps its own retry and
 * unlock buttons, as on every page that shows it.)
 *
 * Reads only while the favorites are KNOWN: signed out, or a sync that is 'ok'
 * (or 'off', local only) with its shows resolved (`favoritesShowsResolved`). A
 * half-read list would drop the entries of the shows it is missing. The account
 * is captured before each read and checked after every await, so a switch mid-
 * read writes nothing under either account (#857's lesson). A DEGRADED read is
 * not "waiting": `<FavoritesSyncNotice>` says why and carries the retry, and the
 * page says the list waits for it, so it never shows "Waiting…" with no way out.
 *
 * UNKNOWN IS NOT EMPTY, twice: a feed that could not be read is counted as
 * unread (never "no podroll"), and a show Podcast Index could not be ASKED about
 * is counted as unnamed (never "no such show"). "No recommendations" is said
 * only when every feed was read and every row was answered.
 */
const ORIGIN: ShowOrigin = { path: '/podcasts/recommended', label: 'recommended' };
/** Shows per request: `MAX_PODROLL_GUIDS` in lib/podroll-server.ts. */
const CHUNK = 20;

type Phase = 'waiting' | 'reading' | 'done';

export function PodcastsRecommendedPage() {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const favorites = useApp((s) => s.favorites);
  const { openFeed } = useListHandoff(ORIGIN);

  const [cache, setCache] = useState<PodrollCache | null>(null);
  const [phase, setPhase] = useState<Phase>('waiting');
  const [retry, setRetry] = useState(0);
  // TRY AGAIN asks a recent miss too; a visit does not (`staleSources`).
  const forceRef = useRef(false);
  // Podcast Index's answers by feed guid: a record, `null` (no such show), or
  // ABSENT (not asked, or asking failed).
  const [named, setNamed] = useState<Record<string, Podcast | null>>({});
  const [naming, setNaming] = useState(false);

  // The saved podcasts (Music's albums and artists are Music's), lower case.
  const sources = useMemo(
    () => Object.values(favorites)
      .filter((f) => savedSide(f.medium) === 'podcasts' && isFeedGuid(f.podcastGuid))
      .map((f) => f.podcastGuid.toLowerCase()),
    [favorites],
  );
  const sourcesKey = sources.join(',');
  const saved = useMemo(() => new Set(Object.keys(favorites).map((g) => g.toLowerCase())), [favorites]);
  const savedIds = useMemo(() => new Set(Object.values(favorites).map((f) => f.id).filter((id) => id > 0)), [favorites]);
  const titleOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of Object.values(favorites)) if (f.title) m.set(f.podcastGuid.toLowerCase(), f.title);
    return m;
  }, [favorites]);

  // The stored copy of this account, shown before any read.
  useEffect(() => {
    setCache(storage.podrollRecs.get(npub));
    setNamed({});
  }, [npub]);

  // The store hydrates from storage at module scope: `{}` on the server, full on
  // the client. Nothing from it renders before mount (see <SavedPage>), or the
  // server's "No saved podcasts" fails hydration against the client's list.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const known = mounted && (!npub || favoritesSync === 'ok' || favoritesSync === 'off');
  const degraded = mounted && !!npub && favoritesSync === 'degraded';

  // ── The podrolls ────────────────────────────────────────────────────────────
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
      const force = forceRef.current;
      forceRef.current = false;
      let next = storage.podrollRecs.get(owner);
      const stale = staleSources(list, next, Date.now(), force);
      if (!stale.length) {
        // Nothing to read, but a show no longer saved still leaves the copy.
        const pruned = mergePodrolls(next, {}, list, Date.now());
        if (next && JSON.stringify(pruned) !== JSON.stringify(next)) storage.podrollRecs.set(owner, pruned);
        setCache(pruned);
        setPhase('done');
        return;
      }
      setPhase('reading');
      for (let i = 0; i < stale.length; i += CHUNK) {
        const chunk = stale.slice(i, i + CHUNK);
        let answers: Record<string, unknown> | null = null;
        try {
          // `no-cache`: the device copy IS this page's cache, so a read that is
          // due must not be answered from the browser's HTTP cache.
          const res = await fetch(`/api/podrolls?guids=${chunk.join(',')}`, { signal: ac.signal, cache: 'no-cache' });
          // A 429 or a 5xx is "could not ask": nothing at all is written for it,
          // not even a miss (the feed was never tried).
          if (res.ok) {
            const d = (await res.json()) as { podrolls?: unknown };
            if (d.podrolls && typeof d.podrolls === 'object') answers = d.podrolls as Record<string, unknown>;
          }
        } catch {
          // aborted or offline: the same "could not ask"
        }
        if (!stillOwner()) return;
        if (!answers) break;
        // Only the shows this request asked about.
        const asked: Record<string, unknown> = {};
        for (const g of chunk) if (g in answers) asked[g] = answers[g];
        next = mergePodrolls(next, asked, list, Date.now());
        storage.podrollRecs.set(owner, next);
        setCache(next);
      }
      if (!stillOwner()) return;
      setPhase('done');
    })(), 0);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [known, npub, sourcesKey, retry]);

  const refs = useMemo(() => recommendationRefs(sources, cache, saved), [sources, cache, saved]);
  // The names are asked by this KEY, not by `refs`: every read and every prune
  // makes a new `refs` array, and keyed on that, one reload asked Podcast Index
  // for the same names three times (measured with 200 saved shows).
  const refsKey = refs.map((r) => r.feedGuid).join(',');
  const refsRef = useRef(refs);
  refsRef.current = refs;

  // ── The names ───────────────────────────────────────────────────────────────
  // Batched, with the three states kept apart (`lookupFeedGuids`): the guid
  // first, then the podroll's feed address for a guid Podcast Index does not
  // hold (`lookupFeedUrls`, also batched). A lookup that could not ask leaves
  // the ref ABSENT, so TRY AGAIN asks it again.
  const gen = useRef(0);
  useEffect(() => {
    const todo = refsRef.current.filter((r) => !(r.feedGuid in named));
    const g = ++gen.current;
    // Nothing left to ask: also ends a run this one superseded, whose refs are gone.
    if (!todo.length) {
      setNaming(false);
      return;
    }
    setNaming(true);
    void (async () => {
      const out: Record<string, Podcast | null> = {};
      const byGuid = await lookupFeedGuids(todo.map((r) => r.feedGuid));
      for (const r of todo) if (r.feedGuid in byGuid.answers) out[r.feedGuid] = byGuid.answers[r.feedGuid];
      const byAddress = todo.filter((r) => out[r.feedGuid] === null && r.feedUrl);
      if (byAddress.length && !byGuid.stopped) {
        const u = await lookupFeedUrls(byAddress.map((r) => r.feedUrl!));
        for (const r of byAddress) {
          if (!(r.feedUrl! in u.answers)) delete out[r.feedGuid]; // could not ask: unknown, not missing
          else if (u.answers[r.feedUrl!]) out[r.feedGuid] = u.answers[r.feedUrl!];
        }
      }
      if (g !== gen.current) return;
      setNamed((prev) => ({ ...prev, ...out }));
      setNaming(false);
    })();
    // `named` is read for the filter only; an answer that lands re-runs this
    // with nothing left to do (an unasked ref waits for TRY AGAIN).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refsKey, retry]);

  const final = useMemo(() => finalRecommendations(refs, named, saved, savedIds), [refs, named, saved, savedIds]);
  const rows = final.rows;
  const unreadCount = known ? sources.filter((g) => !cache?.sources[g]).length : 0;
  const busy = phase !== 'done' || naming;
  const tryAgain = () => {
    forceRef.current = true;
    setRetry((n) => n + 1);
  };
  const retryButton = (className: string) => (
    <button type="button" data-recommended-retry onClick={tryAgain} className={className}>TRY AGAIN</button>
  );

  const fromLine = (from: string[]) => {
    const names = from.map((g) => titleOf.get(g)).filter((t): t is string => !!t);
    if (!names.length) return null;
    return (
      <>
        <span className="text-muted">Recommended by </span>
        <span className="text-bone/90">{names[0]}</span>
        {names.length > 1 && <span className="text-muted"> and {names.length - 1} more</span>}
      </>
    );
  };

  return (
    <div className="max-w-3xl lg:max-w-none" data-recommended-page>
      <h1 className="headline text-3xl sm:text-5xl">recommended<span className="text-bolt">.</span></h1>
      <p className="text-muted text-sm mt-2">
        <PhoneShort phone="Shows your saved shows recommend.">
          The shows that your saved podcasts recommend in the podroll of their feeds. Shows you saved are not listed. Read again once a day, on this device.
        </PhoneShort>
      </p>
      {/* Self-hiding unless signed in AND degraded: the reason, and its retry.
          `empty:hidden` drops the gap when it renders nothing. */}
      <div className="mt-3 empty:hidden">
        <FavoritesSyncNotice />
      </div>
      {known && !sources.length ? (
        <div className="card p-6 mt-6" data-recommended-state="none">
          <p className="font-display text-xl">No saved podcasts yet.</p>
          <p className="text-muted text-sm mt-2">Save a show, and the shows that it recommends come here.</p>
          <Link href="/" onClick={clearShowSelection} className="btn-ghost btn-compact mt-4 inline-flex">
            FIND SOMETHING TO PLAY →
          </Link>
        </div>
      ) : rows.length === 0 && busy ? (
        <p className="text-muted text-sm py-8" data-recommended-state={phase === 'waiting' ? (degraded ? 'degraded' : 'waiting') : 'reading'}>
          {phase === 'waiting'
            ? degraded
              ? 'This list waits until your saved shows are confirmed.'
              : 'Waiting for your saved shows…'
            : phase === 'reading'
              ? `Reading the podrolls of ${sources.length} ${sources.length === 1 ? 'show' : 'shows'}…`
              : 'Finding the recommended shows…'}
        </p>
      ) : rows.length === 0 && unreadCount > 0 ? (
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
      ) : rows.length === 0 && final.unknown > 0 ? (
        <div className="card p-6 mt-6" data-recommended-state="unnamed">
          <p className="font-display text-xl">Could not find the recommended shows.</p>
          <p className="text-muted text-sm mt-2">
            <span data-recommended-unknown={final.unknown}>
              Podcast Index did not answer for {final.unknown} {final.unknown === 1 ? 'show' : 'shows'}.
            </span>{' '}
            Try again in a minute.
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
          <ul className="list-panel space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2" data-recommended-list>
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
                      // The record's own guid: a row found by its feed ADDRESS
                      // holds one PI does not know under the podroll's guid.
                      repairGuid={r.podcast.podcastGuid || r.guid}
                      className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
                    />
                    <span className="min-w-0 flex-1 block">
                      <span data-recommended-title className="text-sm sm:text-base font-display leading-tight line-clamp-2 break-words">{r.podcast.title}</span>
                      {author && <span className="text-[11px] sm:text-xs text-muted line-clamp-1 break-words sm:mt-0.5">{author}</span>}
                      {by && <span data-recommended-from className="text-[11px] sm:text-xs line-clamp-1 break-words sm:mt-0.5">{by}</span>}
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
          {rows.length > 0 && !busy && (unreadCount > 0 || final.unknown > 0) && (
            <>
              {unreadCount > 0 && (
                <>
                  {' '}
                  <span data-recommended-unread={unreadCount}>
                    {unreadCount} {unreadCount === 1 ? 'feed' : 'feeds'} could not be read.
                  </span>
                </>
              )}
              {final.unknown > 0 && (
                <>
                  {' '}
                  <span data-recommended-unknown={final.unknown}>
                    {final.unknown} {final.unknown === 1 ? 'show' : 'shows'} could not be looked up.
                  </span>
                </>
              )}{' '}
              {retryButton('btn-inline')}
            </>
          )}
        </p>
      )}
    </div>
  );
}
