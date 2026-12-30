// IMPORT-FREE LEAF: the rules of the lists that other sites publish
// (lib/community/collect-lists.ts; docs/feeds.md, "Collected playlists"). What one list
// names, when a site may be read again, which finds drop out with no word from Chad, and
// when a feed is read again. Pinned by `check:collect`.

/** How a site's list is written. */
export type ListForm =
  /** An OPML file or a publisher feed. */
  | 'feed'
  /** `{ playlists: [{ feedUrl, feedGuid, title, playlistSongs }], total, hasMore }`, newest first, `page=N`. */
  | 'v4vmusic'
  /** `{ playlists: [{ feed, guid, title, songs }], total, next_offset }`, by chart place, `offset=N`. */
  | 'onlyboosts';

export interface SiteList { app: string; url: string; form: ListForm }

/**
 * The sites whose lists are read (Chad, 2026-12-19: "let's see if we can read playlists from
 * those sites"). podtunes.app publishes a publisher feed of its own playlists (the
 * playlists under its Community tab are other people's feeds, and it publishes no list of
 * them). v4vmusic.com and onlyboosts.social have a JSON list that their own pages read:
 * before that day this app read no app's internal API. A list only NAMES feeds: each one is
 * read at its own address, and a playlist with no published feed is never built from it.
 * An entry is a code change.
 */
export const COLLECT_APP_LISTS: readonly SiteList[] = [
  { app: 'podtunes.app', url: 'https://podtunes.app/api/public/playlists/publisher.xml', form: 'feed' },
  { app: 'v4vmusic.com', url: 'https://v4vmusic.com/api/playlists?public=true', form: 'v4vmusic' },
  { app: 'onlyboosts.social', url: 'https://onlyboosts.social/api/v1/playlists', form: 'onlyboosts' },
];

/** One playlist as a list names it, before any read of its feed. */
export interface ListedPlaylist {
  /** The published feed, or null: its maker did not publish it, and this app never builds one. */
  url: string | null;
  guid: string | null;
  title: string | null;
  /** How many songs the list says it holds, or null when the list does not say. */
  songs: number | null;
}

/** One page of a list: what it names, how many the site has, and what to ask for next (null: the end). */
export interface ListPage { entries: ListedPlaylist[]; total: number | null; next: string | null }

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

/** A page of a JSON list, or null when it is not one: an answer of another shape is an error, never "no playlists". */
export function parseJsonList(form: Exclude<ListForm, 'feed'>, body: unknown, pageUrl: string): ListPage | null {
  const b = body as { playlists?: unknown; total?: unknown; hasMore?: unknown; page?: unknown; next_offset?: unknown } | null;
  if (!b || typeof b !== 'object' || !Array.isArray(b.playlists)) return null;
  const rows = b.playlists.filter((p): p is Record<string, unknown> => !!p && typeof p === 'object');
  const next = (key: string, value: number) => {
    const u = new URL(pageUrl);
    u.searchParams.set(key, String(value));
    return u.href;
  };
  if (form === 'v4vmusic') {
    const page = count(b.page) ?? 1;
    return {
      entries: rows.map((p) => ({
        url: text(p.feedUrl), guid: text(p.feedGuid), title: text(p.title),
        songs: Array.isArray(p.playlistSongs) ? p.playlistSongs.length : null,
      })),
      total: count(b.total),
      next: b.hasMore === true ? next('page', page + 1) : null,
    };
  }
  const off = count(b.next_offset);
  return {
    entries: rows.map((p) => ({ url: text(p.feed), guid: text(p.guid), title: text(p.title), songs: count(p.songs) })),
    total: count(b.total),
    next: off ? next('offset', off) : null,
  };
}

// ---- when a site may be read ----------------------------------------------------------

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The look for new playlists (Chad, 2026-12-19: "check their sites for updates without hammering them"). */
export const LIST_EVERY_MS = DAY;
/** CHECK NOW in /admin. */
export const LIST_PRESS_MS = 10 * MINUTE;

/** What the table keeps of one site's reads. `fails` counts the tries since the last good one. */
export interface ListTries { triedAt: string | null; fails: number }

/**
 * When a site may be read again (epoch ms; 0: now). Each try that failed doubles the wait,
 * up to a week for the daily look and a day for a press.
 */
export function listReadAt(s: ListTries | undefined, pressed: boolean): number {
  if (!s?.triedAt) return 0;
  const factor = 2 ** Math.min(Math.max(s.fails, 0), 12);
  const wait = pressed ? Math.min(LIST_PRESS_MS * factor, DAY) : Math.min(LIST_EVERY_MS * factor, 7 * DAY);
  return Date.parse(s.triedAt) + wait;
}

/** What a site gave to ask "only if it changed" with. */
export interface Validators { etag?: string | null; lastModified?: string | null }

/**
 * The headers that ask for a body only if it changed. Apache puts `-gzip` in the ETag of a
 * packed answer and then does not know that ETag: v4vmusic.com sent the whole feed again for
 * `"x-gzip"` and a 304 for `"x"` (measured 2026-12-19). So both are sent.
 */
export function askIfChanged(v: Validators): Record<string, string> {
  const plain = v.etag?.replace(/-gzip"$/, '"');
  return {
    ...(v.etag ? { 'If-None-Match': plain === v.etag ? v.etag : `${v.etag}, ${plain}` } : {}),
    ...(v.lastModified ? { 'If-Modified-Since': v.lastModified } : {}),
  };
}

/** The least time between two reads of a found playlist's own feed: an hour, and double after each failure, to 12 hours. */
export const FOUND_EVERY_MS = 60 * MINUTE;
export const foundWaitMs = (fails: number): number => FOUND_EVERY_MS * Math.min(2 ** Math.min(Math.max(fails, 0), 12), 12);

/** The copies of the found playlists' feeds (lib/community/found-feeds.ts). The same text is in scripts/community-schema.sql. */
export const FOUND_FEEDS_SCHEMA = `create table if not exists playlist_feed_copies (
  url text primary key check (char_length(url) between 1 and 2048),
  tried_at timestamptz,
  ok_at timestamptz,
  fails integer not null default 0,
  status integer,
  final_url text,
  etag text,
  last_modified text,
  body text
);`;

// ---- what is kept ---------------------------------------------------------------------

/** One read of a listed playlist's own feed. */
export interface FeedRead {
  at: string;
  /** The feed's status; null when it did not answer. */
  status: number | null;
  finalUrl: string | null;
  guid: string | null;
  medium: string | null;
  songs: number | null;
  title: string | null;
  etag: string | null;
  lastModified: string | null;
  /** Reads in a row that got no answer since this one was good. */
  misses: number;
}

/** A playlist that a site lists, with the last read of its feed (null: not read yet). */
export interface SavedFind {
  url: string;
  guid: string | null;
  title: string | null;
  songs: number | null;
  foundAt: string;
  read: FeedRead | null;
  /** This app lists it already, by address or GUID. */
  have: boolean;
}

/** The finds kept per site. */
export const MAX_SAVED_FINDS = 400;

/** One address for its spellings (the host's case, the default port, a `#`), or null for no address. */
export function listAddressKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/**
 * The saved finds with a new read of the site's list put in: a new one on top, a known one
 * keeps its feed read and its date. `whole`: the read saw the WHOLE list, so a playlist it
 * names no more goes, unless `keep` holds it (Chad said yes). A read of only the newest
 * page removes nothing.
 */
export function mergeListed(
  saved: readonly SavedFind[],
  listed: readonly ListedPlaylist[],
  now: string,
  whole: boolean,
  usable: (url: string) => boolean,
  keep: (url: string) => boolean,
): SavedFind[] {
  const old = new Map(saved.map((f) => [listAddressKey(f.url), f]));
  const out = new Map<string, SavedFind>();
  for (const e of listed) {
    const key = listAddressKey(e.url);
    if (!key || !e.url || !usable(e.url) || out.has(key)) continue;
    const was = old.get(key);
    out.set(key, {
      url: was?.url ?? e.url, guid: e.guid ?? was?.guid ?? null, title: e.title ?? was?.title ?? null, songs: e.songs,
      foundAt: was?.foundAt ?? now, read: was?.read ?? null, have: was?.have ?? false,
    });
  }
  for (const f of saved) {
    const key = listAddressKey(f.url);
    if (key && !out.has(key) && (!whole || keep(f.url))) out.set(key, f);
  }
  return [...out.values()].slice(0, MAX_SAVED_FINDS);
}

/** What this app lists already: addresses (`listAddressKey`) and GUIDs in lower case. */
export interface KnownPlaylists { urls: ReadonlySet<string>; guids: ReadonlySet<string> }

/**
 * `known` with the GUIDs that the lists give for addresses we have: a list that names one of
 * our playlists under our address tells its GUID, so a copy under another address is known too.
 */
export function withListedGuids(known: KnownPlaylists, finds: readonly SavedFind[]): KnownPlaylists {
  const guids = new Set(known.guids);
  for (const f of finds) {
    const key = listAddressKey(f.url);
    if (f.guid && key && known.urls.has(key)) guids.add(f.guid.toLowerCase());
  }
  return { urls: known.urls, guids };
}

/** True when this app lists the playlist: its address, the one that answered, or either GUID. */
export function alreadyHave(f: SavedFind, known: KnownPlaylists): boolean {
  return [f.url, f.read?.finalUrl].some((u) => known.urls.has(listAddressKey(u) ?? ''))
    || [f.guid, f.read?.guid].some((g) => !!g && known.guids.has(g.toLowerCase()));
}

/** Why a find never waits for Chad; null: it does. `unread`: its feed was not asked yet. */
export type ListDrop = 'have' | 'empty' | 'no-answer' | 'not-playlist' | 'unread';

/** Reads with no answer before a feed that was good counts as gone: one bad day hides nothing. */
export const MAX_MISSES = 3;

export function listDrop(f: SavedFind): ListDrop | null {
  if (f.have) return 'have';
  if (f.songs === 0) return 'empty';
  const r = f.read;
  if (!r) return 'unread';
  if (r.status !== 200 || r.misses >= MAX_MISSES) return 'no-answer';
  if (r.medium !== 'musicL' || !r.guid) return 'not-playlist';
  return r.songs === 0 ? 'empty' : null;
}

/**
 * Whether the feed is read in this run. A new one, and then: one that Chad said yes to and
 * one that did not answer once a day, every other one once a week.
 */
export function feedReadDue(f: SavedFind, approved: boolean, nowMs: number): boolean {
  if (f.have || f.songs === 0) return false;
  if (!f.read) return true;
  const age = nowMs - Date.parse(f.read.at);
  return age >= (approved || f.read.status !== 200 || f.read.misses > 0 ? 20 * 60 * MINUTE : 7 * DAY);
}

/**
 * The read to keep. A 304 is the last good one, read again. No answer, or a status that may
 * pass, keeps the last good facts and counts a miss; a 410 and a good answer replace them.
 */
export function keepRead(was: FeedRead | null, now: FeedRead): FeedRead {
  if (was?.status === 200) {
    if (now.status === 304) return { ...was, at: now.at, misses: 0 };
    if (now.status !== 200 && now.status !== 410) return { ...was, at: now.at, misses: was.misses + 1 };
  }
  return now;
}

/** The counts of one site, as /admin says them. `waiting` is before Chad's words. */
export interface ListCounts { listed: number; noFeed: number; have: number; empty: number; noAnswer: number; notPlaylist: number; unread: number; kept: number }

export function listCounts(finds: readonly SavedFind[], listed: number | null, noFeed: number): ListCounts {
  const n = (d: ListDrop | null) => finds.filter((f) => listDrop(f) === d).length;
  return {
    listed: listed ?? finds.length + noFeed, noFeed, have: n('have'), empty: n('empty'),
    noAnswer: n('no-answer'), notPlaylist: n('not-playlist'), unread: n('unread'), kept: n(null),
  };
}

/** One site's line in /admin. `pressAt`: when CHECK NOW may ask it again (epoch ms). */
export interface CheckedSite { app: string; okAt: string | null; failed: boolean; pressAt: number; counts: ListCounts | null }

/**
 * The reads of each site, made by the first one (a signed admin request), as the words'
 * table is, with the same text in `scripts/community-schema.sql` (`check:collect`).
 * `tried_at` is the claim: it is written BEFORE the request, so two server instances never
 * read one site twice, and `fails` goes up with it and back to 0 after a good read.
 */
export const COLLECT_LISTS_SCHEMA = `
create table if not exists playlist_collect_lists (
  app text primary key check (char_length(app) between 1 and 100),
  tried_at timestamptz,
  ok_at timestamptz,
  fails integer not null default 0,
  etag text,
  last_modified text,
  listed integer,
  no_feed integer not null default 0,
  finds jsonb not null default '[]'
);
`;
