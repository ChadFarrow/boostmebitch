import { resolveFeedUrls, withFeedListMedium, type ResolvedFeeds } from '../feed-resolve';
import { getFeedFromRss } from '../pi';
import { FEED_FANOUT, mapLimit } from '../util';
import type { Podcast } from '../types';
import { collectedPlaylists, type CollectedPlaylist } from './collect';
import { siteLabel } from './collect-rules';
import { noteFoundFeeds } from './found-feeds';

// SERVER-ONLY. The collected playlists as a PUBLIC surface shows them. ONE FUNCTION for
// every public reader: /playlists (through /api/collected-playlists), and List B, the
// file for other apps (`/feeds/directory.opml`, #943), which must read `publicCollection`
// and nothing else, so the page and the file never differ (Chad, 2026-12-18).
//
// `collectedPlaylists()` reads the admin words from the community database on every call,
// and its run goes stale after 10 minutes. So this keeps ONE answer per instance for
// `FRESH_MS`, and the route adds a CDN copy of the same age: a public reader never starts
// a scan, or wakes the database, per visit (docs/ops.md, "count WAKES, not queries").
// The price: a HIDE reaches the page and the file within about half an hour (this copy, then
// the CDN's). /admin says so.

/** As the clips' lists (`LIST_CACHE`): longer than the 5 minutes the database needs to sleep. */
export const FRESH_MS = 15 * 60_000;
/** A short answer is kept for less time, and still for longer than those 5 minutes. */
export const DEGRADED_MS = 6 * 60_000;

/** One collected playlist, with the app or the site it comes from. */
export interface PublicCollected extends CollectedPlaylist {
  /** The app whose list names it, or the site of its feed. Never a name that a signer wrote. */
  from: string;
}

export interface PublicCollection {
  playlists: PublicCollected[];
  /** A source or a read did not answer: what is missing may exist. */
  degraded: boolean;
}

/** The rows of /playlists: the same playlists, each with its feed's record. */
export interface PublicCollectionRows {
  rows: { feed: Podcast; from: string }[];
  /** How many playlists the collection holds; more than `rows` when a feed did not resolve. */
  listed: number;
  degraded: boolean;
  couldNotAskPi: boolean;
}

interface Kept<T> { until: number; value: T }

/**
 * One answer, kept; callers that arrive together share one read. `drop` forgets it. `until`
 * is the end of the answer it was made from: it is never kept past that.
 */
function kept<T>(read: () => Promise<{ value: T; short: boolean; until?: number }>) {
  let have: Kept<T> | null = null;
  let run: Promise<T> | null = null;
  let version = 0;
  return {
    get(): Promise<T> {
      if (have && Date.now() < have.until) return Promise.resolve(have.value);
      if (!run) {
        const mine = version;
        const p: Promise<T> = read().then((r) => {
          // A word saved while this read ran: its answer is old, so it is not kept.
          if (mine === version) have = { value: r.value, until: Math.min(Date.now() + (r.short ? DEGRADED_MS : FRESH_MS), r.until ?? Infinity) };
          return r.value;
        }).finally(() => { if (run === p) run = null; });
        run = p;
      }
      return run;
    },
    /** When the answer that is kept now ends. */
    until: () => have?.until,
    drop() { have = null; run = null; version++; },
  };
}

const collection = kept<PublicCollection>(async () => {
  const { playlists, degraded } = await collectedPlaylists();
  // Before anyone gets an address: from here on its site is asked at most once an hour.
  await noteFoundFeeds(playlists.filter((p) => p.source === 'list').map((p) => p.feedUrl));
  return {
    value: {
      playlists: playlists.map((p) => ({ ...p, from: p.source === 'list' ? p.sourceApp : siteLabel(p.feedUrl) })),
      degraded,
    },
    short: degraded,
  };
});

/** Every collected playlist that shows. Empty, with no request, while every switch is off. Never throws. */
export const publicCollection = (): Promise<PublicCollection> => collection.get();

const rows = kept<PublicCollectionRows>(async () => {
  const { playlists, degraded } = await publicCollection();
  // The file for other apps reads the collection too, so it can be old already: two ages must not add up.
  const until = collection.until();
  const urls = playlists.map((p) => p.feedUrl);
  let resolved: ResolvedFeeds;
  try {
    resolved = await resolveFeedUrls(urls);
  } catch {
    // Podcast Index failed: the feeds' own RSS, as /api/curated-playlists does.
    resolved = { feeds: await mapLimit(urls, FEED_FANOUT, (u) => getFeedFromRss(u).then((r) => r?.podcast ?? null).catch(() => null)), couldNotAskPi: true };
  }
  const feeds = await withFeedListMedium(resolved.feeds);
  const out = feeds.flatMap((feed, i) => (feed ? [{ feed, from: playlists[i].from }] : []));
  const value = { rows: out, listed: playlists.length, degraded, couldNotAskPi: resolved.couldNotAskPi };
  return { value, short: degraded || value.couldNotAskPi || out.length < playlists.length, until };
});

/** `publicCollection`, resolved to the rows that /playlists draws. */
export const publicCollectionRows = (): Promise<PublicCollectionRows> => rows.get();

/** After a word or an allowed site is saved: this instance reads again. Others follow within `FRESH_MS`. */
export function dropPublicCollection(): void {
  collection.drop();
  rows.drop();
}
