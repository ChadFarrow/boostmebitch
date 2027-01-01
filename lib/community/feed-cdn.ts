import { BRAND } from '../brand';
import { COMMUNITY_FEED_ORIGIN } from '../curated-playlists';

// SERVER-ONLY. The CDN copy of the community feeds (/feeds/playlists/<uuid>.xml and
// /feeds/publishers/<npub>.xml), and the drop that every write runs BEFORE it announces
// itself (docs/feeds.md, "The CDN copy of a feed").
//
// WHY THERE IS A COPY. Every feed read used to be a database read, and the database was a
// Neon compute that slept 5 minutes after its last query (until December 2026; now it is on
// Railway, where the copy keeps feeds fast, and up while the database is not). Two podcast-app pollers read
// one playlist feed every 15 minutes, about 3 minutes apart, so the compute almost never
// slept: 2026-12-16, 83% awake, and the free month's 100 CU-hours 81% used by the 16th.
// With this copy a feed read reaches the function (and the database) only after a write,
// after a deploy, or once a day per CDN region.
//
// WHY THE DROP MAKES THE COPY SAFE. A SAVE or a delete announces itself at once (the
// Podcast Index ping, the podping, the GitHub copy request), and the readers it wakes must
// get the feed it wrote. A Vercel cache tag can be dropped only from inside the project
// that cached it: the production `boostmebuddy` project, the feed origin. A write runs on
// any of the four deploys, so it asks the feed origin to drop its own copy
// (`/api/community-feeds/drop`), and it waits for that answer before any announcement.
//
// ONE TAG FOR EVERY FEED. Writes are a few a day, and one tag cannot miss a feed a write
// changed: the owner's publisher feed, a ban that deleted several playlists. The cost of a
// drop is one cold read per feed that is read again.

/** The `Vercel-Cache-Tag` on every community feed answer. */
export const COMMUNITY_FEEDS_CDN_TAG = 'community-feeds';

/**
 * The headers of a feed's 200. Readers get `max-age=0, must-revalidate` (they revalidate every
 * time, as before). Not `no-cache`: Vercel's docs do not say that a CDN copy survives
 * `no-cache` beside `Vercel-CDN-Cache-Control`, and a copy that is never kept saves no
 * wake. Only Vercel's CDN keeps a copy (`Vercel-CDN-Cache-Control` is read by Vercel
 * alone and never sent on), for a day at most, so a lost drop costs a day, not forever.
 */
export const COMMUNITY_FEED_HEADERS = {
  'content-type': 'application/rss+xml; charset=utf-8',
  'cache-control': 'max-age=0, must-revalidate',
  'Vercel-CDN-Cache-Control': 'max-age=86400',
  'Vercel-Cache-Tag': COMMUNITY_FEEDS_CDN_TAG,
} as const;

/**
 * The headers of an OPML list's 200 (`/feeds/playlists.opml`): the feed headers with the
 * OPML content type. The SAME tag, so the drop that every write already runs removes the
 * list too: a new or deleted playlist changes it, and no write route has to know it exists.
 */
export const COMMUNITY_OPML_HEADERS = {
  ...COMMUNITY_FEED_HEADERS,
  'content-type': 'text/x-opml; charset=utf-8',
} as const;

/**
 * The headers of list B's 200 (`/feeds/directory.opml`). The store half changes on a
 * write, so it carries the same tag and the same drop. The outside half (other apps' and
 * the curated playlists) changes with no write here, so the CDN keeps it an hour, not a
 * day; and a file built while a read failed (`degraded`) only a minute, so one bad minute
 * of a host is not an hour without its title. With found playlists in it (`foundSeconds`)
 * it is kept no longer than `/playlists` keeps them, or a HIDE would reach the page first.
 */
export function communityDirectoryHeaders(degraded: boolean, foundSeconds: number | null = null): Record<string, string> {
  return {
    ...COMMUNITY_OPML_HEADERS,
    'Vercel-CDN-Cache-Control': degraded ? 'max-age=60' : 'max-age=3600',
    ...(foundSeconds !== null && !degraded ? { 'Vercel-CDN-Cache-Control': `max-age=${foundSeconds}` } : {}),
  };
}

/** The path of the drop route, on the feed origin. */
export const COMMUNITY_FEEDS_DROP_PATH = '/api/community-feeds/drop';

/** How long one drop request may take before the write goes on without it. */
const DROP_WAIT_MS = 4_000;

/**
 * Ask the feed origin to drop its CDN copy of every community feed. Call it AFTER the
 * database write and BEFORE `notifyPodcastIndexAfter` / `requestPlaylistArchiveAfter`.
 * One retry; never throws. `false` means the copy may be stale for up to a day, and the
 * log says so.
 */
export async function dropCommunityFeedCopies(): Promise<boolean> {
  const r = await askDrop(`${COMMUNITY_FEED_ORIGIN}${COMMUNITY_FEEDS_DROP_PATH}`);
  if (r.ok) return true;
  console.warn(`[community-feed] CDN drop failed (${r.last}): a feed may read as before this write for up to a day`);
  return false;
}

/** One `POST` to a drop route, with one retry; never throws. The clips ask the same way
 *  (lib/community/clip-cdn.ts). `status` is the last answer's, 0 when none came. */
export async function askDrop(url: string): Promise<{ ok: boolean; status: number; last: string }> {
  let last = '';
  let status = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': BRAND.userAgent },
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(DROP_WAIT_MS),
      });
      status = res.status;
      if (status === 204) return { ok: true, status, last: '' };
      last = `answered ${res.status}`;
      await res.body?.cancel().catch(() => {}); // the answer is not read; free its socket
      if (status === 429 || status === 404) break; // a retry at once would get the same answer
    } catch (e) {
      last = e instanceof Error ? e.message : 'error';
    }
  }
  return { ok: false, status, last };
}
