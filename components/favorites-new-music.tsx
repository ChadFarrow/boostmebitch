'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { fmtDate } from '@/lib/format';
import { fnvHash } from '@/lib/util';
import {
  askableArtistGuids, favoriteArtists, newMusicArtists, rowKey,
  type NewMusicAlbum, type NewMusicRecord, type NewMusicRow,
} from '@/lib/new-music';
import {
  CHECK_MIN_MS, runNewMusicCheck, SETTLE_MS, watchNewMusicCheck, type NewMusicPhase,
} from '@/lib/new-music-check';
import { setArtistFollow, useArtistFollows } from '@/lib/use-artist-follows';
import { PodcastCover } from './podcast-cover';
import { CollapsibleHeading, useCollapsedGroups } from './lists/grouping';
import type { Podcast } from '@/lib/types';

/**
 * "New music" — new albums from the ARTISTS the reader favorited.
 *
 * **An artist is a favorited PUBLISHER FEED** (`medium: 'publisher'`): the feed
 * a music host publishes per artist, listing the artist's albums as
 * `<podcast:remoteItem>`s. A search hit for one carries the `▸ ALBUMS` stamp and
 * the ordinary ♡, which saves it as a feed favorite like any show. A new album
 * is a NEW FEED, so `<FavoritesNewEpisodes>` — which asks Podcast Index what
 * came out on feeds already in the library — can never see one. The publisher
 * feed is the only document that names it. The decisions are in
 * `lib/new-music.ts` (pinned by `check:newmusic`); this file is the wiring.
 *
 * **A SECTION BESIDE NEW EPISODES, NOT INSIDE IT.** The two answer different
 * questions from different documents, on different clocks: an episode check
 * costs one Podcast Index call per hundred shows, a publisher read costs one
 * RSS fetch plus a PI call per album it lists. Folding them together would make
 * one throttle wrong for one of them.
 *
 * **EACH ARTIST IS ONE `/api/publisher` REQUEST, IN SERIES.** That route is the
 * one the playlists page and the publisher view already use, so a read here
 * resolves the albums exactly as those surfaces show them, and its five-minute
 * shared cache serves every reader who follows the same artist. It allows 30
 * requests a minute per IP, a phone and a desktop share one household IP, and
 * each request already fans out to Podcast Index, so the pass never bursts:
 * `MAX_ARTISTS` per pass, one at a time, stalest first, the rest `deferred` to
 * the next pass.
 *
 * **A FIRST LOOK AT AN ARTIST SHOWS ITS LATEST ALBUM, once, if it is under 90
 * days old** — the rule `<FavoritesNewEpisodes>` follows for a show's first
 * check (the owner's choice there, 2026-10-01). Every album listed is marked
 * seen on that look, so the next pass announces only what the artist adds.
 * The "how old" comes from `/api/new-episodes?latest=1`, which already answers
 * an album's newest track per PI feed id.
 *
 * Every state is named, the NEW EPISODES way: a read that failed is "could not
 * check", never "nothing new", and an artist the pass did not reach is
 * "not checked yet", never a failure.
 *
 * **A PLAYLIST MAKER'S PUBLISHER FEED IS NOT AN ARTIST** (the owner's choice,
 * 2026-11-17). It looks like one until it is read: the medium is `publisher`
 * either way, and only the children say `musicL`. So the pass finds it out
 * (`splitListing`), keeps it in the record's `makers`, and from then on it
 * makes no row and is not counted. It is still read each pass, so a feed that
 * starts to list albums becomes an artist again, with a first look.
 */

type Phase = NewMusicPhase;

/**
 * The album as the show page needs it. An album Podcast Index does not hold
 * yet is stored with id 0 and opens by its feed URL, which `<HomePage>` does
 * only for a record marked `isPreview`, and `<EpisodeList>` only with a
 * non-zero id — so it gets the id the RSS reader gives a preview feed,
 * `-fnvHash(url)` (`previewPodcastFromChannel` in `lib/pi.ts`). null when
 * there is neither, because a row that cannot open must not look like it can.
 */
function albumAsPodcast(a: NewMusicAlbum): Podcast | null {
  if (a.id > 0) return { ...a };
  if (a.url) return { ...a, id: -fnvHash(a.url), isPreview: true };
  return null;
}

export function FavoritesNewMusic({ onOpen }: { onOpen?: (p: Podcast) => void }) {
  const favorites = useApp((s) => s.favorites);
  const identity = useApp((s) => s.identity);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [rows, setRows] = useState<NewMusicRow[]>([]);
  const [record, setRecord] = useState<NewMusicRecord>({ checkedAt: 0, seen: {}, checked: {}, rows: [] });
  /** Artists a request was made for that did not come back, PLUS favorites
   *  with no feed address to ask with. Either way: not checked, never quiet. */
  const [uncovered, setUncovered] = useState(0);
  /** Artists this pass did not reach because of `MAX_ARTISTS`. Not a failure. */
  const [deferred, setDeferred] = useState(0);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [saved, setSaved] = useState(true);
  const [collapsed, toggleCollapsed] = useCollapsedGroups();

  useEffect(() => setMounted(true), []);

  const npub = identity?.npub ?? null;

  // Paint what this device already found, before any request.
  useEffect(() => {
    const stored = storage.newMusic.get(npub);
    setRecord(stored);
    setRows(stored.rows);
    setUncovered(stored.uncovered ?? 0);
  }, [npub]);

  // Watch this account's pass, whoever started it (`lib/new-music-check.ts`);
  // after the paint above, so a running pass paints over the disk.
  useEffect(
    () => watchNewMusicCheck(npub, { setRecord, setPhase, setRows, setUncovered, setDeferred, setProgress, setSaved }),
    [npub],
  );

  /** Artists followed with ♡ ARTIST on this device (never on the shared list). */
  const follows = useArtistFollows(npub);
  /** Every artist this section asks about: publisher favorites, then device
   *  follows (`newMusicArtists`). */
  const publishers = useMemo(
    () => newMusicArtists(favoriteArtists(favorites), follows),
    [favorites, follows],
  );
  /** A stable key over the ASK SET — `favorites` is replaced wholesale on every
   *  heart, and only the artists and their addresses can change the answer. */
  const askKey = useMemo(
    () => publishers.map((f) => `${f.podcastGuid}|${f.url ?? ''}`).sort().join(','),
    [publishers],
  );

  const check = useCallback((force: boolean) => runNewMusicCheck(npub, force), [npub]);

  /** CLEAR: the rows go and `seen` stays, so the next pass does not bring them back. */
  const clearRows = useCallback(() => {
    const stored = storage.newMusic.get(npub);
    const next: NewMusicRecord = {
      ...stored,
      rows: [],
      dismissed: [...(stored.dismissed ?? []), ...stored.rows.map(rowKey)],
    };
    setSaved(storage.newMusic.set(npub, next));
    setRecord(next);
    setRows([]);
  }, [npub]);

  /** ✕ on one row — CLEAR's rule for that row alone, filtered on DISK. */
  const dismissRow = useCallback((row: NewMusicRow) => {
    const k = rowKey(row);
    const stored = storage.newMusic.get(npub);
    const next: NewMusicRecord = {
      ...stored,
      rows: stored.rows.filter((r) => rowKey(r) !== k),
      dismissed: [...(stored.dismissed ?? []), k],
    };
    setSaved(storage.newMusic.set(npub, next));
    setRecord(next);
    setRows((list) => list.filter((r) => rowKey(r) !== k));
  }, [npub]);

  /**
   * The rows of artists STILL favorited. The pass prunes the record, but it
   * waits out `SETTLE_MS` and the throttle may stop it from writing, so the
   * stored list can still hold an artist the reader just unfavorited. Hidden
   * at render, never deleted here: an unhydrated store is not a removal.
   */
  // `askableArtistGuids` is the one rule: the New badge and /new read it too
  // (lib/use-new-counts.ts), so the dock never counts a row this list hides.
  const askable = useMemo(() => askableArtistGuids(publishers, record.makers), [publishers, record.makers]);
  const visible = useMemo(() => rows.filter((r) => askable.has(r.publisherGuid)), [rows, askable]);
  /** The artists the heading counts: every publisher not found to be a
   *  playlist maker. Before its first read, a maker still counts. */
  const artistCount = askable.size;

  // Signed in, the library is not settled until the relay read lands — the
  // `<FavoritesNewEpisodes>` rule: a pass over the cached subset stamps
  // `checkedAt` and the throttle then refuses the pass the full list needed.
  const hydrating = !!npub && (favoritesSync === 'idle' || favoritesSync === 'loading');

  useEffect(() => {
    if (!mounted || !askKey || hydrating) return;
    const t = setTimeout(() => void check(false), SETTLE_MS);
    return () => clearTimeout(t);
  }, [mounted, askKey, check, hydrating]);

  // Hidden with no favorited artist: a heading over an empty list would be a
  // claim about artists nobody follows. A playlist maker is not one.
  if (!mounted || !artistCount) return null;

  const key = 'favpage:newmusic';
  const isCollapsed = collapsed.has(key);
  const stale = Date.now() - record.checkedAt >= CHECK_MIN_MS;
  const when = record.checkedAt ? fmtDate(Math.floor(record.checkedAt / 1000)) : null;
  const artists = `${artistCount} ${artistCount === 1 ? 'artist' : 'artists'}`;
  const followList = Object.values(follows).sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''));

  return (
    <section className="mb-4" data-new-music>
      <CollapsibleHeading
        label={
          <span className="flex items-center gap-2">
            <span>NEW MUSIC</span>
            {visible.length > 0 && <span className="text-bolt">{visible.length}</span>}
            {phase === 'checking' && (
              <span className="text-muted normal-case">
                {progress.total > 1 ? `checking ${progress.done}/${progress.total}…` : 'checking…'}
              </span>
            )}
          </span>
        }
        collapsed={isCollapsed}
        onToggle={() => toggleCollapsed(key)}
        controls="fav-new-music-list"
        className="mb-2"
      />

      {/* The wrapper always renders, so `aria-controls` never dangles. */}
      <div id="fav-new-music-list" hidden={isCollapsed}>
        {!isCollapsed && (
          <>
            {/* WHERE THESE COME FROM, said once: following an artist is a ♡ on
                its publisher feed, which nothing else on the page explains. */}
            <p className="text-muted text-[11px] pb-2">New albums from the {artists} you follow.</p>

            {/* The artists followed with ♡ ARTIST, each with a way to stop.
                Device-only follows appear nowhere else on this page — the
                library lists the shared favorites — so without this a follow
                could only be undone from one of the artist's album pages. */}
            {followList.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pb-2" data-artist-follows>
                <span className="text-muted text-[11px]">Followed on this device:</span>
                {followList.map((f) => (
                  <span key={f.feedGuid} className="inline-flex items-center gap-1 border border-bone/20 pl-2 text-[11px]">
                    {f.title || 'Artist'}
                    <button
                      type="button"
                      onClick={() => setArtistFollow(npub, f, false)}
                      className="btn-ghost w-7 h-7 p-0 inline-flex items-center justify-center"
                      title="Stop following"
                      aria-label={`Stop following ${f.title || 'this artist'}`}
                    >
                      <span aria-hidden>✕</span>
                    </button>
                  </span>
                ))}
              </div>
            )}

            {phase === 'checking' && visible.length === 0 && (
              <p className="text-muted text-sm py-3">checking your artists for new albums…</p>
            )}

            {phase === 'done' && uncovered > 0 && (
              <p className="text-muted text-sm py-3">
                Could not check {uncovered} of your artists.{' '}
                <button type="button" onClick={() => void check(true)} className="btn-inline">
                  try again
                </button>
              </p>
            )}

            {phase === 'done' && visible.length === 0 && uncovered === 0 && (
              <p className="text-muted text-sm py-3">
                {deferred > 0
                  ? 'Nothing new from the artists checked.'
                  : `Nothing new${when ? ` since ${when}` : ''}.`}{' '}
                {deferred === 0 && stale && (
                  <button type="button" onClick={() => void check(true)} className="btn-inline">
                    check again
                  </button>
                )}
              </p>
            )}

            {phase === 'done' && deferred > 0 && (
              <p className="text-muted text-sm py-3">
                {deferred} more {deferred === 1 ? 'artist has' : 'artists have'} not been checked yet.{' '}
                <button type="button" onClick={() => void check(true)} className="btn-inline">
                  check the rest
                </button>
              </p>
            )}

            {!saved && (
              <p className="text-muted text-[11px] pb-2">
                This device could not remember what it showed you — these may come back.
              </p>
            )}

            {visible.length > 0 && (
              <ul className="space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2">
                {/* Every row (Chad, 2026-12-05: "load the whole list since that's
                    on one page now"); was 12 behind SHOW MORE. Covers are
                    `loading="lazy"`, and the list is capped at `NEW_MUSIC_CAP`. */}
                {visible.map((row) => {
                  const target = onOpen ? albumAsPodcast(row.album) : null;
                  const line = [
                    row.publisherTitle,
                    row.date ? fmtDate(row.date) : `found ${fmtDate(Math.floor(row.foundAt / 1000))}`,
                  ].filter(Boolean).join(' · ');
                  const body = (
                    <>
                      <PodcastCover
                        image={row.album.image}
                        artwork={row.album.artwork}
                        title={row.album.title}
                        seed={row.album.podcastGuid ?? String(row.album.id)}
                        className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
                      />
                      <span className="min-w-0 flex-1 block">
                        <span data-new-music-title className="text-sm sm:text-base font-display leading-tight line-clamp-2 break-words">{row.album.title}</span>
                        <span className="text-[11px] sm:text-xs text-muted line-clamp-2 break-words sm:mt-0.5">{line}</span>
                      </span>
                    </>
                  );
                  return (
                    <li key={rowKey(row)} className="card flex items-center gap-2 p-3 lg:p-4">
                      {/* The cover and the text are ONE control to one
                          destination, as in NEW EPISODES. The handoff is the
                          page's (`openFeed`), so it stays in one place. */}
                      {target ? (
                        <button
                          type="button"
                          onClick={() => onOpen!(target)}
                          className="min-w-0 flex-1 flex items-center gap-3 text-left"
                        >
                          {body}
                        </button>
                      ) : (
                        <div className="min-w-0 flex-1 flex items-center gap-3">{body}</div>
                      )}
                      <button
                        type="button"
                        onClick={() => dismissRow(row)}
                        className="btn-ghost w-9 h-9 p-0 flex-shrink-0 inline-flex items-center justify-center"
                        title="Remove from new music"
                        aria-label={`Remove ${row.album.title} from new music`}
                      >
                        <span aria-hidden>✕</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {visible.length > 0 && (
              <div className="flex gap-2 mt-2">
                <button
                  type="button"
                  onClick={clearRows}
                  className="btn-ghost text-xs w-full md:w-auto md:px-8"
                >
                  CLEAR
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
