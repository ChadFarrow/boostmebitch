import { BRAND, BRANDS } from '../brand';
import { CLIPS_ON } from '../clips-flag';
import { runAfter, vercelRuntime } from '../vercel-runtime';
import { askDrop, COMMUNITY_FEED_HEADERS } from './feed-cdn';

// SERVER-ONLY. The CDN copies of the public clip lists (`GET /api/clips`) and of the clips feed
// (`/feeds/clips.xml`), and the drop that every write runs, so a deleted or banned clip, a
// hidden name or a new clip reaches every reader at the next request (docs/feeds.md, "Clips").
//
// WHY A COPY: these lists open with every episode page, show page, Home and `/clips`, and an
// uncached reader per request takes a connection of the community database, which has a limit
// (docs/ops.md, "Where the database is").
//
// NOT THE PLAYLISTS' DROP. A cache tag can be dropped only from inside the project that cached
// it, and these lists are kept by EVERY deploy that serves them, not by the feed origin alone.
// So a write drops its own deploy's copies in place and asks both production sites for theirs.
// A tag of its own, so a saved clip does not make every playlist feed read cold.

/** The `Vercel-Cache-Tag` on every cached clip list and on the clips feed. */
export const CLIPS_CDN_TAG = 'community-clips';

/**
 * A public clip list's 200. The CDN keeps it 15 minutes, plus at most 1 of
 * `stale-while-revalidate`. Every write drops it, so that time is only what a LOST drop costs,
 * or a write made on a deploy that cannot reach this one (www does not drop alpha's). Keep the
 * tail SHORT: a long one let a quiet show page serve a deleted clip's title and maker for over
 * an hour (PR #950 review). The browser keeps no copy (`max-age=0`).
 */
export const CLIP_LIST_HEADERS = {
  'Cache-Control': 'public, max-age=0, s-maxage=900, stale-while-revalidate=60',
  'Vercel-Cache-Tag': CLIPS_CDN_TAG,
} as const;

/** The clips feed's 200: the playlist feeds' headers with the clips' own tag, and an HOUR on the
 *  CDN, not their day. Podcast apps poll around the clock, so it must outlast the database's
 *  sleep; but this feed carries a maker's name and key, and the time is how long a lost drop
 *  keeps a hidden or banned one public (PR #971 security review). */
export const CLIPS_FEED_HEADERS = {
  ...COMMUNITY_FEED_HEADERS,
  'Vercel-CDN-Cache-Control': 'max-age=3600',
  'Vercel-Cache-Tag': CLIPS_CDN_TAG,
} as const;

/** The path of the drop route, on each production site. */
export const CLIPS_DROP_PATH = '/api/clips/drop';

/** The second drop, after any read that began before the write has finished
 *  (app/api/community-feeds/drop/route.ts, "TWICE"). */
const SECOND_DROP_MS = 5_000;

/** Drop THIS deploy's copies, now and once more in 5 s. Call it inside a request. `'off'`: not on
 *  Vercel, so there is no copy (on Vercel that is a fault, and the log says so). */
export async function dropClipCopiesHere(): Promise<'dropped' | 'off' | 'failed'> {
  const rt = vercelRuntime(true);
  const first = await rt.dropCdn(CLIPS_CDN_TAG);
  if (first === 'off') {
    if (process.env.VERCEL_ENV) console.warn('[clips] no CDN purge on this deploy: the clip lists keep their copies');
  } else {
    runAfter(async () => {
      await new Promise((resolve) => setTimeout(resolve, SECOND_DROP_MS));
      await rt.dropCdn(CLIPS_CDN_TAG);
    });
  }
  return first;
}

/**
 * Drop every deploy's copies of the clip lists and the feed. Call it AFTER the database write,
 * in every route that changes what a public list shows: a save, an edit, "hide my name", a
 * delete, a ban and an unban (`check:feeddrop` scans for it). Never throws.
 *
 * A production site drops its own in place and asks the other one. Any other Vercel deploy
 * (alpha writes the same database) asks both. A 404 there means the clips switch is off, so
 * there is no copy. OFF VERCEL IT ASKS NOBODY: a test server must never reach a public site.
 * With the switch off here there is nothing to drop either: the playlists' ban calls this too.
 */
export async function dropClipCopies(): Promise<void> {
  if (!CLIPS_ON) return;
  const env = process.env.VERCEL_ENV;
  const sites = env !== 'production' && env !== 'preview' ? [] : [BRANDS.bmb.origin, BRANDS.buddy.origin]
    .filter((origin) => env !== 'production' || origin !== BRAND.origin);
  const [here, ...others] = await Promise.all([
    dropClipCopiesHere(),
    ...sites.map(async (origin) => ({ origin, ...(await askDrop(`${origin}${CLIPS_DROP_PATH}`)) })),
  ]);
  if (here === 'failed') console.warn('[clips] CDN drop failed here: a list may read as before this write for 16 minutes, the feed for an hour');
  for (const o of others) {
    if (!o.ok && o.status !== 404) console.warn(`[clips] CDN drop failed on ${o.origin} (${o.last}): a list there may read as before this write for 16 minutes, the feed for an hour`);
  }
}
