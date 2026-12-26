import { NextResponse } from 'next/server';
import { NO_STORE, withErrorHandling } from '@/lib/api-handler';
import { createBoundedCache } from '@/lib/bounded-cache';
import { rateLimit } from '@/lib/rate-limit';
import { getEpisodesSinceForFeeds } from '@/lib/pi';
import { isPiMiss } from '@/lib/pi-error';
import {
  EARLIER_MAX_FEEDS, EARLIER_PI_MAX, FAV_NEW_SEED_WINDOW_MS, gatherEarlier, packEarlierRow,
} from '@/lib/util';
import type { EarlierRow } from '@/lib/types';

/**
 * The last 90 days of these shows, the newest `EARLIER_PER_SHOW` of each: the
 * one fill behind EARLIER on Podcasts › Following (lib/earlier-episodes.ts).
 *
 * A route of its own, so `/api/new-episodes` keeps its 30-day clamp and its row
 * cap. The caller gives NO `since`: the window is fixed here.
 *
 * COST. `gatherEarlier` makes 1 to `EARLIER_PI_CALLS` calls for up to
 * `EARLIER_MAX_FEEDS` shows, never one per show. A device asks per show once,
 * then again after a week. Computed on 2026-12-25 from the real
 * dates of 150 shows (docs/feeds.md): 1 call for 5 shows, 4 for 40, 15 for 150.
 *
 * The cache is per SHOW, so two listeners of one show share it. Only a whole
 * answer goes in. It holds public feed data and no listener's list.
 */
const FRESH_MS = 30 * 60 * 1000;
const cache = createBoundedCache<EarlierRow[]>({
  maxAgeMs: FRESH_MS,
  maxEntries: 2000,
  maxBytes: 8_000_000,
  sizeOf: (rows) => rows.reduce((n, r) => n + r.title.length + r.enclosureUrl.length + (r.image?.length ?? 0) + (r.guid?.length ?? 0) + 150, 50),
});

export async function GET(req: Request) {
  const limited = rateLimit(req, 'new-episodes-earlier', 20);
  if (limited) return limited;

  // Attacker-controlled length and content: digits only, deduped, capped.
  const feeds = Array.from(new Set(
    (new URL(req.url).searchParams.get('feeds') ?? '')
      .split(',')
      .map((n) => (/^\d{1,15}$/.test(n.trim()) ? Number(n) : 0))
      .filter((n) => n > 0),
  )).slice(0, EARLIER_MAX_FEEDS);
  if (!feeds.length) return NextResponse.json({ error: 'missing feeds' }, { status: 400 });

  return withErrorHandling(async () => {
    const now = Date.now();
    const since = Math.floor((now - FAV_NEW_SEED_WINDOW_MS) / 1000);
    const episodes: EarlierRow[] = [];
    const covered: number[] = [];
    const ask: number[] = [];
    for (const id of feeds) {
      const hit = cache.get(String(id), now);
      if (!hit) { ask.push(id); continue; }
      episodes.push(...hit.value);
      covered.push(id);
    }
    try {
      const got = await gatherEarlier(ask, (ids) => getEpisodesSinceForFeeds(ids, since, EARLIER_PI_MAX));
      const whole = new Set(got.covered);
      for (const [id, rows] of got.byFeed) {
        const packed = rows.map((e) => packEarlierRow(e)).filter((r) => r !== null);
        episodes.push(...packed);
        if (whole.has(id)) cache.set(String(id), packed, now);
      }
      covered.push(...got.covered);
    } catch (e) {
      // An outage is a 5xx (docs in `/api/new-episodes`). A miss is an answer
      // about these ids: they stay out of `covered`.
      if (!isPiMiss(e)) throw e;
    }
    return NextResponse.json(
      { episodes, covered },
      // Private: the id list is somebody's library.
      { headers: covered.length === feeds.length ? { 'Cache-Control': 'private, max-age=300' } : NO_STORE },
    );
  }, 'earlier-episode lookup failed');
}
