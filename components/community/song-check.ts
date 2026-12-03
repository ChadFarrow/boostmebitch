'use client';

// Can a song play? One copy for the two places that ask: the Add songs sheet
// (before a song goes in) and the maker's EDIT view (which songs already in a
// playlist died since). Browser-only: it asks our own routes.

import { useApp } from '@/lib/store';
import { isHlsUrl, mapLimit } from '@/lib/util';
import { closedService } from '@/lib/moved-feeds';
import type { Episode } from '@/lib/types';

/** What the caller already knows about a song, so nothing is asked twice. */
export type SongKnown = {
  enclosureUrl?: string;
  feedUrl?: string;
  /** Podcast Index answered "not found" for it (`/api/playlist`'s `unresolved: 'not-found'`). */
  notFound?: boolean;
  /** Ask nothing over the network after this time; 0 asks nothing, so only the host list is checked (`checkAlbum`). */
  askUntil?: number;
};

/**
 * Can this song play? Asked when + ADD is pressed, before the song goes in
 * (Chad, 2026-11-15: "if it's not findable, don't let them add it"), and by the
 * EDIT view for every song already in the playlist, so one that died since is
 * marked ("make it obvious which ones are dead").
 *
 * 1. AUDIO on a host that CLOSED (`lib/moved-feeds.ts`): Podcast Index still
 *    lists those as healthy, and every RSS Blue file answers 410. The audio
 *    only, never the cover: an album that moved off RSS Blue can still name its
 *    old RSS Blue cover while its songs play, and "Track not found" over a song
 *    that plays is the one wrong answer here. The feed URL stands in only while
 *    no file is known, as the server's `verifySongs` judges by the file too.
 * 2. No known file: ask `/api/episode-by-guid`. A 404 is "Podcast Index does not
 *    have it"; any other failure is "could not ask", which lets the song in —
 *    the server checks again at PUBLISH (`verifySongs`).
 * 3. The file itself, through `/api/audio-probe`: 404 or 410 is gone, the same
 *    narrow set the player uses. A 403, a 5xx or a timeout is a host's bad
 *    minute, not a deletion, so it lets the song in.
 * Returns the reason to show, or null when the song may go in.
 */
export async function whyNotPlayable(
  feedGuid: string,
  itemGuid: string,
  known: SongKnown,
): Promise<string | null> {
  if (known.notFound) return 'Podcast Index does not have this song.';
  const closed = (u?: string) => closedService(u);
  const host = known.enclosureUrl ? closed(known.enclosureUrl) : closed(known.feedUrl);
  if (host) return `Its host (${host}) closed.`;
  // How long the next question may take: 10 s, or what the caller's time leaves.
  const left = () => Math.min(10_000, (known.askUntil ?? Infinity) - Date.now());
  let file = known.enclosureUrl;
  if (!file && left() > 0) {
    try {
      const r = await fetch(`/api/episode-by-guid?feedGuid=${encodeURIComponent(feedGuid)}&itemGuid=${encodeURIComponent(itemGuid)}`, { signal: AbortSignal.timeout(Math.max(1, left())) });
      if (r.status === 404) return 'Podcast Index does not have this song.';
      if (r.ok) {
        const ep = ((await r.json()) as { episode?: Episode }).episode;
        const h = closed(ep?.enclosureUrl);
        if (h) return `Its host (${h}) closed.`;
        file = ep?.enclosureUrl;
      }
    } catch { /* could not ask: let it in, PUBLISH checks again */ }
  }
  if (!file || isHlsUrl(file) || left() <= 0) return null;
  try {
    const r = await fetch(`/api/audio-probe?url=${encodeURIComponent(file)}`, { signal: AbortSignal.timeout(Math.max(1, left())) });
    const status = r.ok ? ((await r.json()) as { status?: number }).status : undefined;
    if (status === 404 || status === 410) {
      useApp.getState().markFileGone(file);
      return `Its audio file is gone (${status}).`;
    }
  } catch { /* could not ask: let it in */ }
  return null;
}


/**
 * How many songs are asked about in a minute, over every album added on this page, and
 * how long one album's check may take. `/api/audio-probe` allows 120 a minute per address
 * and the player needs some of them; a slow host answers each in up to 10 s. A song past
 * either limit is judged by the host list alone and may go in, the same answer a refused
 * probe gets.
 */
const MAX_ALBUM_ASKS = 100;
const ALBUM_CHECK_MS = 20_000;
let asks: number[] = [];

function mayAsk(): boolean {
  const now = Date.now();
  asks = asks.filter((t) => now - t < 60_000);
  if (asks.length >= MAX_ALBUM_ASKS) return false;
  asks.push(now);
  return true;
}

/** A song that cannot go in, and why, as the person reads it. */
export interface CannotAdd { title: string; why: string }

/** The `whyNotPlayable` check over a whole album, three songs at a time, in order. */
export async function checkAlbum<T extends { feedGuid: string; itemGuid: string; label: { title: string } }>(
  songs: T[],
  knownOf: (song: T) => SongKnown,
  onProgress: (done: number) => void,
): Promise<{ ok: T[]; refused: CannotAdd[] }> {
  const until = Date.now() + ALBUM_CHECK_MS;
  let done = 0;
  const whys = await mapLimit(songs, 3, async (s) => {
    const why = await whyNotPlayable(s.feedGuid, s.itemGuid, { ...knownOf(s), askUntil: mayAsk() ? until : 0 });
    done += 1;
    onProgress(done);
    return why;
  });
  return {
    ok: songs.filter((_, i) => !whys[i]),
    refused: songs.flatMap((s, i) => (whys[i] ? [{ title: s.label.title, why: whys[i]! }] : [])),
  };
}
