import type { Episode } from '../types';
import { loadPlaylistPage } from '../podcast-meta';
import { downloadManager } from './download-manager';

/**
 * Every page of a `musicL` playlist, read for DOWNLOAD PLAYLIST.
 *
 * A playlist is paged (`/api/playlist`, 50 rows a page), so the list on screen
 * is often only the first page. The question before the press must state the
 * count and the size of the WHOLE playlist, so the press first reads the pages
 * the list has not loaded. → docs/downloads.md, "Downloading a playlist"
 *
 * **Module level, like the download engine.** Leaving the page is not a request
 * to stop, and the control that mounts again must find the list it showed (its
 * STOP and its progress count read it).
 *
 * **One page every `PLAYLIST_READ_GAP_MS`.** `/api/playlist` allows 30 requests
 * a minute per IP, and the page spends some of them itself (its own next page,
 * the counts on /playlists). It is the shuffle's gap, for the shuffle's reason.
 */
export const PLAYLIST_READ_GAP_MS = 3_000;

/**
 * A read list is used again for this long. After it, a new press reads the
 * playlist again, because its curator may have changed it.
 */
export const PLAYLIST_READ_FRESH_MS = 10 * 60_000;

/**
 * At most this many playlists are held; the oldest finished one goes first. A
 * list whose downloads still run is never dropped: the control reads it for
 * its progress and its STOP.
 */
const MAX_ENTRIES = 4;

export type PlaylistRead =
  | { status: 'reading'; tracks: Episode[]; total: number }
  | { status: 'ready'; tracks: Episode[]; total: number; readAt: number }
  | { status: 'failed'; tracks: Episode[]; total: number };

interface Entry {
  read: PlaylistRead;
  /** The server's next page, used verbatim; null when every page is read. */
  nextOffset: number | null;
  /** Bumped by a stop, so a loop from an earlier press stops writing. */
  run: number;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;

function bump(): void {
  version += 1;
  for (const fn of listeners) fn();
}

export function subscribePlaylistReads(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function playlistReadsVersion(): number {
  return version;
}

/** What has been read of this playlist, or null when nothing is held. */
export function playlistRead(feedUrl: string): PlaylistRead | null {
  return entries.get(feedUrl)?.read ?? null;
}

/**
 * Read the rest of a playlist, from the rows the list already holds.
 *
 * A read already running is left alone. A failed read goes on from the page
 * that failed, with the rows it had. Otherwise it starts from `seed`.
 */
export function readWholePlaylist(
  feedUrl: string,
  seed: { episodes: Episode[]; nextOffset: number | null; total: number },
): void {
  const had = entries.get(feedUrl);
  if (had?.read.status === 'reading') return;
  const entry: Entry = had?.read.status === 'failed'
    ? { read: { status: 'reading', tracks: had.read.tracks, total: had.read.total }, nextOffset: had.nextOffset, run: had.run + 1 }
    : { read: { status: 'reading', tracks: [...seed.episodes], total: seed.total }, nextOffset: seed.nextOffset, run: (had?.run ?? 0) + 1 };
  entries.delete(feedUrl);
  entries.set(feedUrl, entry);
  trim();
  bump();
  void walk(feedUrl, entry, entry.run);
}

/** Stop a read and forget what it held. Downloads it started are not touched. */
export function forgetPlaylistRead(feedUrl: string): void {
  if (!entries.has(feedUrl)) return;
  entries.delete(feedUrl);
  bump();
}

async function walk(feedUrl: string, entry: Entry, run: number): Promise<void> {
  const live = () => entries.get(feedUrl) === entry && entry.run === run;
  let first = true;
  while (entry.nextOffset != null) {
    if (!first) await new Promise((r) => setTimeout(r, PLAYLIST_READ_GAP_MS));
    first = false;
    if (!live()) return;
    let page;
    try {
      page = await loadPlaylistPage({ feedUrl, offset: entry.nextOffset });
    } catch {
      page = null;
    }
    if (!live()) return;
    // No `podcast` is how a refused page (a 429, a 5xx) arrives: the route
    // answers `{ error }`.
    if (!page?.podcast || !Array.isArray(page.episodes)) {
      entry.read = { status: 'failed', tracks: entry.read.tracks, total: entry.read.total };
      bump();
      return;
    }
    entry.nextOffset = page.nextOffset ?? null;
    entry.read = {
      status: 'reading',
      tracks: [...entry.read.tracks, ...page.episodes],
      total: page.total ?? entry.read.total,
    };
    bump();
  }
  if (!live()) return;
  entry.read = { status: 'ready', tracks: entry.read.tracks, total: entry.read.total, readAt: Date.now() };
  bump();
}

function trim(): void {
  while (entries.size > MAX_ENTRIES) {
    const oldest = [...entries.entries()].find(([, e]) => e.read.status !== 'reading'
      && downloadManager.planPlaylist(e.read.tracks).active === 0);
    if (!oldest) return;
    entries.delete(oldest[0]);
  }
}
