import { safeFetch } from '../safe-fetch';
import { readBytesUpTo, readCappedText } from '../capped-body';
import { serverUserAgent } from '../user-agent';
import { channelSlice, decodeXmlEntities, extractText, findTags, readAttr } from '../feed-xml';
import { mapLimit } from '../util';
import { COMMUNITY_PLAYLIST_APPS, MUSICL_PUBLISHER_URL } from '../curated-playlists';
import { findGoneFeeds } from '../curated-gone-server';
import {
  CURATED_GROUP_TITLE, directoryEntry, dnsMayPass, madeOnGroupTitle,
  type DirectoryGroup, type FeedHeadRead, type HostedPlaylistEntry,
} from '../opml';
import { anyCollectOn, collectSwitches, plainTitle } from './collect-rules';
import { readFoundFeed } from './found-feeds';
import { DEGRADED_MS, FRESH_MS, publicCollection, type PublicCollection } from './collected-public';

// SERVER-ONLY. The outside half of list B (`/feeds/directory.opml`): one group per app in
// COMMUNITY_PLAYLIST_APPS, then each playlist of ChadF's publisher feed under "Curated
// music playlists" (Chad, 2026-12-16), and the found playlists (`foundDirectory`). The store's own playlists are the route's half:
// they change on a write, and the write's CDN drop must reach them at once.
//
// Each feed is read once, from its own host, through `safeFetch`, and only its head
// (`FEED_HEAD_BYTES`): the status decides whether it stays (`directoryEntry`: a 410
// drops out), the channel title names it, and its `<podcast:guid>` goes on the entry. No Podcast Index call: the file needs a title, a GUID and an address, and the
// feed is the authority for both.
//
// An app's playlist that its owner deleted is left out first, by the rule of `/playlists`
// (`lib/curated-gone.ts`: a 404 with a well host counts there, where `directoryEntry` alone
// keeps the address). The publisher feed's children keep `directoryEntry` alone.
//
// THE RESULT IS KEPT PER INSTANCE for 5 minutes (1 minute when a read failed), so the
// CDN's misses do not each read every feed again. Concurrent requests share one build.
//
// ONE BUILD HAS A BUDGET (`BUILD_BUDGET_MS`), under the route's `maxDuration`: hung hosts
// at 8 s each, six at a time, over 300 feeds would take minutes. A read that the budget
// does not reach is not made; its entry stays under its address, and the file is degraded.

/** How many feeds are read at once. */
const DIRECTORY_FANOUT = 6;
/** One feed read: a slow host must not hold the whole file. */
const FEED_READ_MS = 8_000;
/**
 * How much of a playlist feed is read: its channel title sits before the first item, so
 * the head is enough, and a feed of a thousand songs (several MB) is never read whole.
 * A bigger read that failed past a cap would mark the file degraded on every build.
 */
const FEED_HEAD_BYTES = 256 * 1024;
/** The publisher feed is read whole (its remoteItems are the list); this is its cap. */
const PUBLISHER_MAX_BYTES = 4 * 1024 * 1024;
/**
 * The most playlists the publisher feed may add. The feed is ChadF's own, but a fan-out
 * that a feed's length decides must have a bound (docs/claude-reference/read-rules.md).
 */
export const MAX_CURATED_ENTRIES = 300;

/** The whole outside build, all reads included; the route's `maxDuration` is 60 s. */
const BUILD_BUDGET_MS = 40_000;
/** A read with less time than this left is not started. */
const MIN_READ_MS = 1_000;

const MEMO_FRESH_MS = 5 * 60_000;
const MEMO_DEGRADED_MS = 60_000;

/** The outside groups, and whether any read failed in a way that may pass. */
export interface OutsideDirectory {
  groups: DirectoryGroup[];
  degraded: boolean;
}

/** The time a read may take before `deadline`, or null when too little is left to start one. */
function readTimeout(deadline: number): number | null {
  const left = deadline - Date.now();
  return left < MIN_READ_MS ? null : Math.min(FEED_READ_MS, left);
}

/**
 * `safeFetch` refuses an address that can never be read from here with this prefix. A
 * host that did not resolve has it too, but only "no such name" is for good: a DNS server
 * that did not answer (`dnsMayPass`) is one bad minute, and counted as a refusal it kept a
 * file of bare addresses on the CDN for an hour.
 */
const isRefusal = (e: unknown) => e instanceof Error && e.message.startsWith('unsafe fetch url') && !dnsMayPass(e.cause);

/** One feed's status, channel title and GUID; `refused`; or null when the read failed (or was not made). */
async function readFeedHead(url: string, deadline: number): Promise<FeedHeadRead> {
  const named = (xml: string): FeedHeadRead => {
    const channel = channelSlice(xml);
    return { status: 200, title: extractText(channel, 'title'), guid: extractText(channel, 'podcast:guid') };
  };
  // A found playlist's feed: its saved copy, and no request here.
  const found = await readFoundFeed(url);
  if (found) return found.status === 410 ? { status: 410 } : found.xml ? named(found.xml) : null;
  const ms = readTimeout(deadline);
  if (ms === null) return null;
  try {
    const res = await safeFetch(url, {
      headers: { 'User-Agent': serverUserAgent() },
      signal: AbortSignal.timeout(ms),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status };
    }
    const { bytes } = await readBytesUpTo(res, FEED_HEAD_BYTES);
    return named(new TextDecoder().decode(bytes));
  } catch (e) {
    return isRefusal(e) ? { refused: true } : null;
  }
}

/** The playlist feeds ChadF's publisher feed lists, or null when it could not be read. */
async function curatedUrls(deadline: number): Promise<string[] | null> {
  const ms = readTimeout(deadline);
  if (ms === null) return null;
  try {
    const res = await safeFetch(MUSICL_PUBLISHER_URL, {
      headers: { 'User-Agent': serverUserAgent() },
      signal: AbortSignal.timeout(ms),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const xml = await readCappedText(res, PUBLISHER_MAX_BYTES);
    const urls: string[] = [];
    // `readAttr`, never a bare regex: an `x-feedUrl` decoy must not win (check:feedxml).
    for (const { attrs } of findTags(xml, 'podcast:remoteItem', { max: MAX_CURATED_ENTRIES })) {
      const raw = readAttr(attrs, 'feedUrl');
      if (raw) urls.push(decodeXmlEntities(raw).trim());
    }
    return urls;
  } catch {
    return null;
  }
}

async function readEntries(urls: readonly string[], deadline: number): Promise<{ entries: HostedPlaylistEntry[]; degraded: boolean }> {
  const reads = await mapLimit([...urls], DIRECTORY_FANOUT, (u) => readFeedHead(u, deadline));
  let degraded = false;
  const entries: HostedPlaylistEntry[] = [];
  urls.forEach((u, i) => {
    const r = directoryEntry(u, reads[i] ?? null);
    if (r.degraded) degraded = true;
    if (r.entry) entries.push(r.entry);
  });
  return { entries, degraded };
}

async function buildOutside(): Promise<OutsideDirectory> {
  const deadline = Date.now() + BUILD_BUDGET_MS;
  const groups: DirectoryGroup[] = [];
  let degraded = false;
  const gone = await findGoneFeeds([...new Set(COMMUNITY_PLAYLIST_APPS.flatMap((app) => app.urls))]);
  for (const app of COMMUNITY_PLAYLIST_APPS) {
    const r = await readEntries(app.urls.filter((u) => !gone.has(u)), deadline);
    degraded ||= r.degraded;
    groups.push({ title: madeOnGroupTitle(app.name), entries: r.entries });
  }
  const curated = await curatedUrls(deadline);
  if (curated === null) {
    // The publisher feed could not be read: the group is written empty, and the file is
    // degraded, so it is kept a minute, not an hour.
    degraded = true;
    groups.push({ title: CURATED_GROUP_TITLE, entries: [] });
  } else {
    const r = await readEntries(curated, deadline);
    degraded ||= r.degraded;
    groups.push({ title: CURATED_GROUP_TITLE, entries: r.entries });
  }
  return { groups, degraded };
}

let memo: { at: number; value: OutsideDirectory } | null = null;
let inFlight: Promise<OutsideDirectory> | null = null;

/** The outside groups of list B, from this instance's copy while it is fresh. Never throws. */
export async function outsideDirectory(): Promise<OutsideDirectory> {
  const now = Date.now();
  if (memo && now - memo.at < (memo.value.degraded ? MEMO_DEGRADED_MS : MEMO_FRESH_MS)) return memo.value;
  if (!inFlight) {
    inFlight = buildOutside()
      .then((value) => {
        memo = { at: Date.now(), value };
        return value;
      })
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

/** The found playlists for list B, each with the app or site it comes from. */
export interface FoundDirectory {
  rows: { entry: HostedPlaylistEntry; from: string }[];
  /** The longest the CDN may keep a file with these rows; null while every source is off. */
  keepSeconds: number | null;
}

let foundMemo: { of: PublicCollection; at: number; short: boolean; run: Promise<FoundDirectory> } | null = null;

/** `p`, or null when it has no answer at `deadline`. */
async function answerBy<T>(p: Promise<T>, deadline: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<null>((r) => { timer = setTimeout(() => r(null), Math.max(0, deadline - Date.now())); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The collected playlists that `/playlists` shows (`publicCollection`, and nothing else),
 * each named by its own feed's head like every other entry here: a 410 drops out, and a feed
 * that did not answer keeps its address. A title is cleaned as in /admin. The GUID is the one the collection was checked for.
 *
 * With every `COMMUNITY_COLLECT_*` switch off it asks nothing and adds nothing, so the file
 * is what it was. The heads are kept as long as the collection's own answer, so a HIDE
 * reaches the file as it reaches the page. Inside the build's budget. Never throws.
 */
export async function foundDirectory(): Promise<FoundDirectory> {
  if (!anyCollectOn(collectSwitches(process.env))) return { rows: [], keepSeconds: null };
  const deadline = Date.now() + BUILD_BUDGET_MS;
  const of = await answerBy(publicCollection(), deadline);
  // Still in its first run: the file goes out without them, for a minute.
  if (!of) return { rows: [], keepSeconds: MEMO_DEGRADED_MS / 1000 };
  if (foundMemo?.of === of && !(foundMemo.short && Date.now() - foundMemo.at >= DEGRADED_MS)) return foundMemo.run;
  const byUrl = new Map(of.playlists.map((p) => [p.feedUrl, p]));
  const run = readEntries([...byUrl.keys()], deadline).then(({ entries, degraded }): FoundDirectory => {
    entry.short = of.degraded || degraded;
    return {
      rows: entries.flatMap((e) => {
        const p = byUrl.get(e.feedUrl);
        return p ? [{ entry: { ...e, title: plainTitle(e.title) ?? e.feedUrl, guid: p.feedGuid }, from: p.from }] : [];
      }),
      keepSeconds: (entry.short ? DEGRADED_MS : FRESH_MS) / 1000,
    };
  });
  const entry = { of, at: Date.now(), short: false, run };
  foundMemo = entry;
  return run;
}
