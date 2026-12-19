import type { Pool } from 'pg';
import { safeFetch } from '../safe-fetch';
import { readCappedJson, readCappedText } from '../capped-body';
import { channelSlice, decodeXmlEntities, extractText, findTags, playlistFeedFacts, readAttr } from '../feed-xml';
import { serverUserAgent } from '../user-agent';
import { mapLimit } from '../util';
import { PLAYLIST_FEED_MAX_BYTES, PLAYLIST_FEED_TIMEOUT_MS, readableFeedUrl, type FeedHop } from '../playlist-trust';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_PLAYLIST_URLS, MUSICL_PUBLISHER_URL } from '../curated-playlists';
import { communityPool } from './store';
import { ensureCollectSchema, isMissingTable } from './collect-decisions';
import { collectableUrl, isOwnFeedUrl, plainTitle } from './collect-rules';
import {
  COLLECT_LISTS_SCHEMA, alreadyHave, feedReadDue, keepRead, listAddressKey, listReadAt, mergeListed, parseJsonList, withListedGuids,
  type FeedRead, type KnownPlaylists, type ListPage, type ListedPlaylist, type SavedFind, type SiteList,
} from './collect-list-rules';

// SERVER-ONLY. The playlists that other SITES list, read and KEPT (docs/feeds.md,
// "Collected playlists"). The rules are in the leaf `collect-list-rules.ts`.
//
// `checkLists` IS THE ONLY CODE THAT ASKS A SITE, and only a signed admin request calls it
// (the route of /admin). The collector's scan, which a visitor can start, reads the table
// (`readSavedLists`) and nothing else (Chad, 2026-12-19: "I'd like to check their sites for
// updates without hammering them").
//
// Easy on each site: the daily look or a press, each with its least wait (`listReadAt`); the
// claim is in the database, so many server instances read once; ONE request at a time per
// host, for the lists and for the feeds they name; `If-None-Match` and `If-Modified-Since`
// where the site gives a value.

/** One try, lists and feeds. The admin route's `maxDuration` is 60 s, and it answers after this. */
const RUN_BUDGET_MS = 38_000;
/** One page of a list. v4vmusic sends every song of every playlist: 0.75 MB for 20 of them. */
const LIST_PAGE_MS = 15_000;
const LIST_PAGE_BYTES = 8 * 1024 * 1024;
const LIST_MAX_PAGES = 10;
const LIST_MAX_ENTRIES = 300;
/** Hosts asked at the same time, one request each. */
const HOSTS_AT_ONCE = 6;

/** One site's row. */
export interface SavedList {
  app: string;
  triedAt: string | null;
  okAt: string | null;
  fails: number;
  etag: string | null;
  lastModified: string | null;
  listed: number | null;
  noFeed: number;
  finds: SavedFind[];
}

interface Row { app: string; tried_at: Date | null; ok_at: Date | null; fails: number; etag: string | null; last_modified: string | null; listed: number | null; no_feed: number; finds: unknown }

/** Every site's saved finds. THROWS on a failure other than "no table", as the words do. */
export async function readSavedLists(): Promise<SavedList[]> {
  const pool = communityPool();
  if (!pool) return [];
  try {
    const r = await pool.query<Row>('select * from playlist_collect_lists order by app');
    return r.rows.map((x) => ({
      app: x.app, triedAt: x.tried_at?.toISOString() ?? null, okAt: x.ok_at?.toISOString() ?? null, fails: x.fails,
      etag: x.etag, lastModified: x.last_modified, listed: x.listed, noFeed: x.no_feed,
      finds: Array.isArray(x.finds) ? (x.finds as SavedFind[]) : [],
    }));
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

/** Takes the right to read one site now. False: another request took it first. */
async function claim(pool: Pool, app: string, prev: string | null, at: string): Promise<boolean> {
  const run = () => pool.query(
    `insert into playlist_collect_lists (app, tried_at, fails) values ($1, $3, 1)
     on conflict (app) do update set tried_at = $3, fails = playlist_collect_lists.fails + 1
       where playlist_collect_lists.tried_at is not distinct from $2::timestamptz`,
    [app, prev, at],
  );
  try {
    return ((await run()).rowCount ?? 0) > 0;
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    await ensureCollectSchema(pool, COLLECT_LISTS_SCHEMA);
    return ((await run()).rowCount ?? 0) > 0;
  }
}

/** Writes what a run learned. Only the run that holds the claim (`at`) writes. `list` null: the list itself was not read. */
async function save(pool: Pool, app: string, at: string, finds: readonly SavedFind[], list: ReadList | null): Promise<void> {
  if (!list) {
    await pool.query('update playlist_collect_lists set finds = $3 where app = $1 and tried_at = $2', [app, at, JSON.stringify(finds)]);
    return;
  }
  await pool.query(
    `update playlist_collect_lists set ok_at = $2, fails = 0, finds = $3, etag = $4, last_modified = $5,
       listed = coalesce($6, listed), no_feed = coalesce($7, no_feed)
     where app = $1 and tried_at = $2`,
    [app, at, JSON.stringify(finds), list.etag, list.lastModified, list.total, list.whole ? list.entries.filter((e) => !e.url).length : null],
  );
}

// ---- the reads ------------------------------------------------------------------------

interface ReadList { entries: ListedPlaylist[]; total: number | null; whole: boolean; unchanged: boolean; etag: string | null; lastModified: string | null }

const tag = (res: Response, name: string) => res.headers.get(name)?.slice(0, 300) ?? null;

/** One guarded GET: https on every hop, a time limit. Null: no answer. */
async function get(url: string, accept: string, since: { etag?: string | null; lastModified?: string | null }, ms: number, hops: FeedHop[] = []): Promise<Response | null> {
  if (!readableFeedUrl(url)) return null;
  try {
    const res = await safeFetch(url, {
      headers: {
        'User-Agent': serverUserAgent(), Accept: accept,
        ...(since.etag ? { 'If-None-Match': since.etag } : {}),
        ...(since.lastModified ? { 'If-Modified-Since': since.lastModified } : {}),
      },
      signal: AbortSignal.timeout(ms),
    }, hops);
    if (hops.every((h) => readableFeedUrl(h.to))) return res;
    await res.body?.cancel().catch(() => {});
    return null;
  } catch {
    return null;
  }
}

/** The playlists of an OPML file or a publisher feed. */
function parseFeedList(xml: string): ListPage | null {
  if (!/<(?:rss|opml)[\s>]/.test(xml)) return null;
  const entries: ListedPlaylist[] = [];
  const add = (url: string | undefined, title: string | undefined, guid: string | undefined) => {
    if (url) entries.push({ url: decodeXmlEntities(url).trim(), title: title ? decodeXmlEntities(title) : null, guid: guid?.trim() || null, songs: null });
  };
  // `readAttr`, never a bare regex (check:feedxml).
  for (const { attrs } of findTags(xml, 'outline', { max: LIST_MAX_ENTRIES })) {
    add(readAttr(attrs, 'xmlUrl'), readAttr(attrs, 'text') ?? readAttr(attrs, 'title'), undefined);
  }
  for (const { attrs } of findTags(xml, 'podcast:remoteItem', { max: LIST_MAX_ENTRIES })) {
    if (readAttr(attrs, 'medium') === 'musicL') add(readAttr(attrs, 'feedUrl'), readAttr(attrs, 'title'), readAttr(attrs, 'feedGuid'));
  }
  return { entries, total: entries.length, next: null };
}

/**
 * One site's list, page after page, or null when it did not answer in full. v4vmusic is
 * newest first and big, so after the first good read only its newest page is asked for.
 */
async function readList(list: SiteList, was: SavedList | undefined, deadline: number): Promise<ReadList | null> {
  const newestOnly = list.form === 'v4vmusic' && !!was?.okAt;
  const entries: ListedPlaylist[] = [];
  let url: string | null = list.url;
  let total: number | null = null;
  let head: { etag: string | null; lastModified: string | null } | null = null;
  for (let page = 0; url && page < (newestOnly ? 1 : LIST_MAX_PAGES); page++) {
    const left = deadline - Date.now();
    if (left < 2_000) return null;
    const accept = list.form === 'feed' ? 'application/rss+xml, text/x-opml, application/xml, text/xml' : 'application/json';
    const res: Response | null = await get(url, accept, page === 0 && was?.okAt ? was : {}, Math.min(LIST_PAGE_MS, left));
    if (!res) return null;
    if (page === 0 && res.status === 304 && was) {
      await res.body?.cancel().catch(() => {});
      return { entries: [], total: was.listed, whole: false, unchanged: true, etag: was.etag, lastModified: was.lastModified };
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    head ??= { etag: tag(res, 'etag'), lastModified: tag(res, 'last-modified') };
    let got: ListPage | null;
    try {
      got = list.form === 'feed' ? parseFeedList(await readCappedText(res, LIST_PAGE_BYTES)) : parseJsonList(list.form, await readCappedJson(res, LIST_PAGE_BYTES), url);
    } catch {
      got = null;
    }
    if (!got) return null;
    entries.push(...got.entries.map((e) => ({ ...e, title: plainTitle(e.title) })));
    total = got.total ?? total;
    url = entries.length >= LIST_MAX_ENTRIES ? null : got.next;
  }
  return { entries: entries.slice(0, LIST_MAX_ENTRIES), total, whole: !newestOnly && url === null && entries.length < LIST_MAX_ENTRIES, unchanged: false, ...head! };
}

/** One playlist's own feed. */
async function readFeed(f: SavedFind): Promise<FeedRead> {
  const at = new Date().toISOString();
  const none: FeedRead = { at, status: null, finalUrl: null, guid: null, medium: null, songs: null, title: null, etag: null, lastModified: null, misses: 0 };
  const hops: FeedHop[] = [];
  const res = await get(f.url, 'application/rss+xml, application/xml, text/xml', f.read?.status === 200 ? f.read : {}, PLAYLIST_FEED_TIMEOUT_MS, hops);
  if (!res) return none;
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return { ...none, status: res.status };
  }
  try {
    const xml = await readCappedText(res, PLAYLIST_FEED_MAX_BYTES);
    const facts = playlistFeedFacts(xml);
    if (!facts) return none;
    return {
      at, status: 200, finalUrl: hops.at(-1)?.to ?? f.url, guid: facts.guid, medium: facts.medium,
      // One is enough: the question is only whether it holds a song.
      songs: findTags(xml, 'podcast:remoteItem', { max: 1 }).length,
      title: plainTitle(extractText(channelSlice(xml), 'title')), etag: tag(res, 'etag'), lastModified: tag(res, 'last-modified'), misses: 0,
    };
  } catch {
    return none;
  }
}

/**
 * What this app lists already: the addresses in the code and ChadF's publisher feed, which
 * names each address and GUID. Null when that feed could not be read: then no find is
 * settled, because his own playlists would wait for his yes.
 */
async function knownPlaylists(): Promise<KnownPlaylists | null> {
  const res = await get(MUSICL_PUBLISHER_URL, 'application/rss+xml, application/xml, text/xml', {}, PLAYLIST_FEED_TIMEOUT_MS);
  if (!res || res.status !== 200) {
    await res?.body?.cancel().catch(() => {});
    return null;
  }
  const page = await readCappedText(res, PLAYLIST_FEED_MAX_BYTES).then(parseFeedList).catch(() => null);
  if (!page?.entries.length) return null;
  const urls = [...COMMUNITY_PLAYLIST_URLS, ...page.entries.map((e) => e.url)].map(listAddressKey);
  return {
    urls: new Set(urls.filter((u): u is string => !!u)),
    guids: new Set(page.entries.flatMap((e) => (e.guid ? [e.guid.toLowerCase()] : []))),
  };
}

/** Reads every site of `lists` that may be read now. True when it asked one. Never throws. */
export async function checkLists(lists: readonly SiteList[], o: { pressed: boolean; approved: ReadonlySet<string> }): Promise<boolean> {
  const pool = communityPool();
  if (!pool || !lists.length) return false;
  try {
    const deadline = Date.now() + RUN_BUDGET_MS;
    const at = new Date().toISOString();
    const rows = new Map((await readSavedLists()).map((r) => [r.app, r]));
    const mine: SiteList[] = [];
    for (const l of lists) {
      const row = rows.get(l.app);
      if (listReadAt(row, o.pressed) <= Date.now() && await claim(pool, l.app, row?.triedAt ?? null, at)) mine.push(l);
    }
    if (!mine.length) return false;
    const [known, reads] = await Promise.all([knownPlaylists(), Promise.all(mine.map((l) => readList(l, rows.get(l.app), deadline - 12_000)))]);
    const runs = mine.map((l, i) => {
      const list = reads[i];
      const had = rows.get(l.app)?.finds ?? [];
      const finds = list && !list.unchanged
        ? mergeListed(had, list.entries, at, list.whole, collectableUrl, (u) => o.approved.has(u)) : [...had];
      return { app: l.app, list, finds };
    });
    if (known) await readFeeds(runs.map((r) => r.finds), known, o.approved, deadline);
    const failed = runs.filter((r) => !r.list).map((r) => r.app);
    if (failed.length) console.warn(`[collect] no list from ${failed.join(', ')}; the next try waits longer`);
    if (!known) console.warn('[collect] our own list did not answer, so no found playlist was checked');
    await Promise.all(runs.map((r) => save(pool, r.app, at, r.finds, r.list)));
    return true;
  } catch (e) {
    console.warn('[collect] the sites could not be checked:', e instanceof Error ? e.message : e);
    return false;
  }
}

/** Reads the feeds that are due, in place, one at a time per host, and marks what we have. */
async function readFeeds(sites: SavedFind[][], listed: KnownPlaylists, approved: ReadonlySet<string>, deadline: number): Promise<void> {
  const known = withListedGuids(listed, sites.flat());
  const settle = (f: SavedFind) => { f.have = alreadyHave(f, known) || isOwnFeedUrl(f.url, COMMUNITY_FEED_ORIGIN) || isOwnFeedUrl(f.read?.finalUrl ?? '', COMMUNITY_FEED_ORIGIN); };
  const hosts = new Map<string, Map<string, SavedFind[]>>();
  for (const finds of sites) {
    for (const [i, kept] of finds.entries()) {
      // A copy: the rows read from the table are not changed under another reader.
      const f = { ...kept };
      finds[i] = f;
      settle(f);
      if (!feedReadDue(f, approved.has(f.url), Date.now())) continue;
      const host = new URL(f.url).hostname;
      const byUrl = hosts.get(host) ?? new Map<string, SavedFind[]>();
      byUrl.set(f.url, [...(byUrl.get(f.url) ?? []), f]);
      hosts.set(host, byUrl);
    }
  }
  await mapLimit([...hosts.values()], HOSTS_AT_ONCE, async (byUrl) => {
    for (const same of byUrl.values()) {
      if (deadline - Date.now() < PLAYLIST_FEED_TIMEOUT_MS + 500) return;
      const got = await readFeed(same[0]);
      for (const f of same) {
        f.read = keepRead(f.read, got);
        settle(f);
      }
    }
  });
}
