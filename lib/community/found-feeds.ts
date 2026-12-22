import type { Pool } from 'pg';
import { safeFetch } from '../safe-fetch';
import { readCappedText } from '../capped-body';
import { playlistFeedFacts } from '../feed-xml';
import { serverUserAgent } from '../user-agent';
import { runAfter, vercelRuntime } from '../vercel-runtime';
import { PLAYLIST_FEED_MAX_BYTES, PLAYLIST_FEED_TIMEOUT_MS, readableFeedUrl, type FeedHop } from '../playlist-trust';
import { communityPool } from './store';
import { ensureCollectSchema, isMissingTable } from './collect-decisions';
import { collectSwitches } from './collect-rules';
import { FOUND_FEEDS_SCHEMA, askIfChanged, foundWaitMs, listAddressKey, type Validators } from './collect-list-rules';

// SERVER-ONLY. The feeds of the found playlists that show, read from their sites at most
// ONCE AN HOUR over every server instance, and kept (Chad, 2026-12-19: "I'd like to check
// their sites for updates without hammering them"; docs/feeds.md, "The lists of other sites").
//
// `readFoundFeed` is the only way to such a feed: `fetchFeedXml` (lib/pi.ts), which every
// reader of a feed goes through, and the list for other apps ask it first. Its answer is the
// saved copy; a copy that is due is read again after the visitor has the answer.
//
// The hour is held by the DATABASE (one `update` claims a read, by its clock), so it is exact.
// That query wakes it, as an opened playlist of our own does. WHICH addresses are found ones is
// asked for every feed the app reads, so that is kept in Vercel's store and wakes nothing.

/** One GET to another site: https on every hop, a time limit, and "only if it changed". Null: no answer. */
export async function siteGet(url: string, accept: string, since: Validators, ms: number, hops: FeedHop[] = []): Promise<Response | null> {
  if (!readableFeedUrl(url)) return null;
  try {
    const res = await safeFetch(url, {
      headers: { 'User-Agent': serverUserAgent(), Accept: accept, ...askIfChanged(since) },
      signal: AbortSignal.timeout(ms),
    }, hops);
    if (hops.every((h) => readableFeedUrl(h.to))) return res;
    await res.body?.cancel().catch(() => {});
    return null;
  } catch {
    return null;
  }
}

export const FEED_ACCEPT = 'application/rss+xml, application/xml, text/xml';

export const siteTag = (res: Response, name: string) => res.headers.get(name)?.slice(0, 300) ?? null;

const lines = new Map<string, Promise<unknown>>();

/** Runs `work` when every earlier one for this host is done: one request at a time to a site. */
export function oneAtATime<T>(host: string, work: () => Promise<T>): Promise<T> {
  const p = (lines.get(host) ?? Promise.resolve()).then(work);
  const tail = p.catch(() => {}).then(() => { if (lines.get(host) === tail) lines.delete(host); });
  lines.set(host, tail);
  return p;
}

// ---- which addresses -------------------------------------------------------------------

const URLS_FRESH_MS = 60_000;
const URLS_KEEP_SECONDS = 24 * 60 * 60;
/** Per environment and branch: each has its own switches. */
const urlsKey = () => `found-feeds:1:${process.env.VERCEL_ENV || 'local'}:${process.env.VERCEL_GIT_COMMIT_REF || 'none'}`;
let known: { at: number; urls: Set<string> } | null = null;

async function urlsInTable(pool: Pool): Promise<string[]> {
  try {
    return (await pool.query<{ url: string }>('select url from playlist_feed_copies')).rows.map((r) => r.url);
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

async function foundUrls(pool: Pool): Promise<Set<string>> {
  if (known && Date.now() - known.at < URLS_FRESH_MS) return known.urls;
  const rt = vercelRuntime(true);
  const stored = await rt.read(urlsKey());
  let urls: string[];
  if (Array.isArray(stored) && stored.every((u) => typeof u === 'string')) urls = stored;
  else {
    try {
      urls = await urlsInTable(pool);
      await rt.write(urlsKey(), urls, URLS_KEEP_SECONDS);
    } catch {
      // Not an answer: what this instance knew, asked again in a minute.
      urls = [...(known?.urls ?? [])];
    }
  }
  known = { at: Date.now(), urls: new Set(urls) };
  return known.urls;
}

/**
 * The list finds that show, named by the collection each time it is built (the database is
 * awake then). The first one makes the table: nothing shows without Chad's word. Never throws.
 */
export async function noteFoundFeeds(feedUrls: readonly string[]): Promise<void> {
  const pool = communityPool();
  const urls = [...new Set(feedUrls.map(listAddressKey).filter((u): u is string => !!u))];
  if (!pool || !urls.length) return;
  try {
    const have = await foundUrls(pool);
    if (urls.every((u) => have.has(u))) return;
    const add = () => pool.query('insert into playlist_feed_copies (url) select unnest($1::text[]) on conflict (url) do nothing', [urls]);
    try {
      await add();
    } catch (e) {
      if (!isMissingTable(e)) throw e;
      await ensureCollectSchema(pool, FOUND_FEEDS_SCHEMA);
      await add();
    }
    const all = await urlsInTable(pool);
    known = { at: Date.now(), urls: new Set(all) };
    await vercelRuntime(true).write(urlsKey(), all, URLS_KEEP_SECONDS);
  } catch (e) {
    // This instance still treats them as found: with no row, they are not read at all.
    known = { at: Date.now(), urls: new Set([...(known?.urls ?? []), ...urls]) };
    console.warn('[collect] the found feeds could not be noted:', e instanceof Error ? e.message : e);
  }
}

// ---- the copy --------------------------------------------------------------------------

/** What is known of a found playlist's feed. `xml` null: no copy yet, or the site said 410. */
export interface FoundFeed extends Validators {
  /** The last answer (a 304 counts as 200); null when the site did not answer. */
  status: number | null;
  finalUrl: string | null;
  xml: string | null;
}

interface Row { age_ms: number | null; fails: number; status: number | null; final_url: string | null; etag: string | null; last_modified: string | null; body: string | null }

const NOT_READ: FoundFeed = { status: null, finalUrl: null, xml: null, etag: null, lastModified: null };
const out = (r: Row | null): FoundFeed => (r
  ? { status: r.status, finalUrl: r.final_url, xml: r.body, etag: r.etag, lastModified: r.last_modified } : NOT_READ);

async function readRow(pool: Pool, url: string): Promise<Row | null> {
  const r = await pool.query<Row>(
    `select (extract(epoch from now() - tried_at) * 1000)::float8 as age_ms, fails, status, final_url, etag, last_modified, body
       from playlist_feed_copies where url = $1`, [url]);
  return r.rows[0] ?? null;
}

/** How long an answer waits for a feed that has no copy yet. */
const FIRST_READ_MS = 6_000;
const failed = (e: unknown) => console.warn('[collect] a found feed could not be read:', e instanceof Error ? e.message : e);

/** Asks the site, when no other request did since `row` was read. Gives the row as it is after that. */
async function readSite(pool: Pool, url: string, row: Row): Promise<Row | null> {
  // The claim is written before the request and counts as a failure until the answer is saved:
  // a function that dies in between leaves a longer wait, not a second read.
  const claim = await pool.query(
    `update playlist_feed_copies set tried_at = now(), fails = fails + 1
      where url = $1 and fails = $2 and (tried_at is null or tried_at <= now() - $3 * interval '1 millisecond')`,
    [url, row.fails, foundWaitMs(row.fails)]);
  if (!claim.rowCount) return readRow(pool, url);
  const hops: FeedHop[] = [];
  // "Only if it changed" needs the copy in hand: a 304 brings no body.
  const res = await siteGet(url, FEED_ACCEPT, row.body === null ? {} : { etag: row.etag, lastModified: row.last_modified }, PLAYLIST_FEED_TIMEOUT_MS, hops);
  let xml: string | null = null;
  if (res?.status === 200) {
    xml = await readCappedText(res, PLAYLIST_FEED_MAX_BYTES).catch(() => null);
    // An error page with a 200 never takes the place of a feed. Postgres text holds no NUL.
    if (xml !== null) xml = playlistFeedFacts(xml) ? xml.replaceAll('\0', '') : null;
  } else await res?.body?.cancel().catch(() => {});
  if (res && xml !== null) {
    await pool.query(
      `update playlist_feed_copies set ok_at = now(), fails = 0, status = 200, final_url = $2, etag = $3, last_modified = $4, body = $5 where url = $1`,
      [url, hops.at(-1)?.to ?? url, siteTag(res, 'etag'), siteTag(res, 'last-modified'), xml]);
  } else if (res?.status === 304 && row.body !== null) {
    await pool.query('update playlist_feed_copies set ok_at = now(), fails = 0, status = 200 where url = $1', [url]);
  } else if (res?.status === 410) {
    // Its site took it away for good: the copy goes too.
    await pool.query('update playlist_feed_copies set ok_at = now(), fails = 0, status = 410, body = null, etag = null, last_modified = null where url = $1', [url]);
  } else {
    await pool.query('update playlist_feed_copies set status = $2 where url = $1', [url, res && res.status !== 200 ? res.status : null]);
  }
  return readRow(pool, url);
}

/**
 * The feed at `feedUrl` when it is a found playlist's, else undefined: read it as any other.
 * With the switch off it is always undefined, and nothing is asked. `wait`: a copy that is
 * due is read before the answer (the daily check), not after it. Never throws.
 */
export async function readFoundFeed(feedUrl: string, o: { wait?: boolean } = {}): Promise<FoundFeed | undefined> {
  if (!collectSwitches(process.env).lists) return undefined;
  const pool = communityPool();
  const url = listAddressKey(feedUrl);
  if (!pool || !url || !(await foundUrls(pool)).has(url)) return undefined;
  try {
    const row = await readRow(pool, url);
    if (!row || (row.age_ms !== null && row.age_ms < foundWaitMs(row.fails))) return out(row);
    const read = () => oneAtATime(new URL(url).hostname, () => readSite(pool, url, row));
    if (o.wait) return out(await read());
    if (row.body !== null) {
      runAfter(() => read().then(() => {}, failed));
      return out(row);
    }
    // No copy yet: this answer waits for the first read, but not for a slow site and its whole line.
    const first = read().catch((e) => { failed(e); return row; });
    runAfter(() => first.then(() => {}));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<Row>((r) => { timer = setTimeout(() => r(row), FIRST_READ_MS); });
    return out(await Promise.race([first, slow]).finally(() => clearTimeout(timer)));
  } catch (e) {
    failed(e);
    return NOT_READ;
  }
}
