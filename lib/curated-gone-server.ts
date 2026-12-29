import { createBoundedCache } from '@/lib/bounded-cache';
import { safeFetch } from '@/lib/safe-fetch';
import { serverUserAgent } from '@/lib/user-agent';
import { mapLimit, FEED_FANOUT } from '@/lib/util';
import { askFeedStatus, goneFeeds, hostOf, GONE_ASK_MS, type FeedStatus } from '@/lib/curated-gone';
import { COMMUNITY_PLAYLIST_URLS } from '@/lib/curated-playlists';

// SERVER-ONLY. The requests of `lib/curated-gone.ts`: which of these feeds did their owner
// delete. `findGoneFeeds` keeps nothing: its callers keep their own answer for minutes (the
// memo and the CDN of `/api/curated-playlists`, the search roster, the directory file).
// `isGoneFeed` keeps its answer for a minute, because each visitor of a dead link asks it.

async function statusOf(url: string, method: 'HEAD' | 'GET', signal: AbortSignal): Promise<FeedStatus> {
  const hops: { status: number; to: string }[] = [];
  const res = await safeFetch(url, { method, headers: { 'User-Agent': serverUserAgent() }, signal }, hops);
  // Only the status is wanted: no body is read, whatever its size.
  await res.body?.cancel().catch(() => {});
  // Behind a redirect it is ANOTHER address that is not there; the feed's own said "go on".
  return hops.length && !res.ok ? null : res.status;
}

/** The addresses of `urls` whose playlist is deleted. Never throws, and answers within `GONE_ASK_MS`. */
export async function findGoneFeeds(urls: readonly string[]): Promise<Set<string>> {
  const signal = AbortSignal.timeout(GONE_ASK_MS);
  // The name lookup in `safeFetch` takes no signal, so the time limit is held here too.
  const late = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }));
  const statuses = await mapLimit([...urls], FEED_FANOUT, (url) =>
    Promise.race([askFeedStatus(url, (u, method) => statusOf(u, method, signal)), late]));
  return goneFeeds(urls, statuses);
}

const asked = createBoundedCache<boolean>({ maxAgeMs: 60_000, maxEntries: 200 });

/**
 * Is the playlist at this ONE address deleted? For an opened link or a saved favorite.
 * Up to three listed playlists of the same host are asked beside it, so that a host that lost
 * all its feeds is not read as an owner who deleted one.
 */
export async function isGoneFeed(url: string): Promise<boolean> {
  const kept = asked.get(url, Date.now());
  if (kept) return kept.value;
  const beside = COMMUNITY_PLAYLIST_URLS.filter((u) => u !== url && hostOf(u) === hostOf(url)).slice(0, 3);
  const gone = (await findGoneFeeds([url, ...beside])).has(url);
  asked.set(url, gone, Date.now());
  return gone;
}
