// Podcasts › Most favorited and Music › Most favorited: the pure half. The server
// (lib/most-favorited-server.ts) reads the events and asks Podcast Index for names; this
// file decides what counts, whose, where each feed is listed, the cut, and whether a new
// count may replace the last one.
//
// Chad's rules (relayed by bob, Telegram 403/408/418, 2026-12-08):
//   - count the public kind:10333 `i` tags, `podcast:guid:` only;
//   - count only accounts whose kind:0 has a name (display_name or name), at each count;
//   - Podcasts: start at a minimum of 2 people, raise it until 10 or fewer remain (every
//     tie at the cut drops), sort by count, high to low;
//   - Music: every album or single with 2 or more people, highest count first.
//
// IMPORT-FREE, not even `import type`: `npm run check:mostfav` loads this file under
// plain Node (`scripts/import-free.mjs`).

/** A count older than this is recounted behind the next answer ("hourly"). */
export const MOST_FAVORITED_FRESH_MS = 60 * 60_000;
/** A last count older than this gives way even to a degraded one. */
export const MOST_FAVORITED_STALE_MS = 7 * 24 * 60 * 60_000;
/** Podcasts lists at most this many shows (Chad: "10 or fewer"). */
export const PODCASTS_MOST_FAVORITED_MAX = 10;
/** The fewest people that put a feed on either list. */
export const MOST_FAVORITED_MIN_PEOPLE = 2;
/** A guid longer than this is not a podcast:guid (a UUID is 36). */
const GUID_MAX = 100;
/** A kind:0 content longer than this is not parsed: a name never needs it. */
const PROFILE_MAX_CHARS = 256 * 1024;
const PREFIX = 'podcast:guid:';

/**
 * Each author's newest event: a later `created_at` wins, and on the same second the
 * lower id (NIP-01, replaceable events). Only this one counts: an older list is one the
 * author already replaced.
 */
export function newestPerAuthor<E extends { id: string; pubkey: string; created_at: number }>(events: Iterable<E>): Map<string, E> {
  const out = new Map<string, E>();
  for (const e of events) {
    const cur = out.get(e.pubkey);
    if (!cur || e.created_at > cur.created_at || (e.created_at === cur.created_at && e.id < cur.id)) out.set(e.pubkey, e);
  }
  return out;
}

/**
 * The shows and albums one favorites event names in PUBLIC: each `i` tag of EXACTLY two
 * elements whose value starts `podcast:guid:`. An entry is told apart by its LENGTH, as
 * `entryKind` (lib/nostr/favorites-list.ts) reads it: `['i','podcast:guid:F',
 * 'podcast:item:guid:X']` is item X of feed F, and its position 1 is byte for byte a feed
 * favorite's, so a test of position 1 alone made one saved track a vote for its album.
 * Not an item in any layout, and not the private half, which is ciphertext. Lower-cased,
 * so one author counts a guid once.
 */
export function favoriteGuids(event: { tags: unknown }): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(event.tags)) return out;
  for (const t of event.tags) {
    if (!Array.isArray(t) || t.length !== 2 || t[0] !== 'i' || typeof t[1] !== 'string' || !t[1].startsWith(PREFIX)) continue;
    const g = t[1].slice(PREFIX.length).trim().toLowerCase();
    if (g && g.length <= GUID_MAX && !/\s/.test(g)) out.add(g);
  }
  return out;
}

/** Whether a kind:0 `content` names its account: a non-blank `display_name` or `name`. */
export function profileHasName(content: unknown): boolean {
  if (typeof content !== 'string' || content.length > PROFILE_MAX_CHARS) return false;
  let p: unknown;
  try {
    p = JSON.parse(content);
  } catch {
    return false;
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  const named = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  const o = p as { display_name?: unknown; name?: unknown };
  return named(o.display_name) || named(o.name);
}

/** guid -> how many NAMED authors favorite it. Pass each author's newest event only. */
export function countFavorites(
  favorites: Iterable<{ pubkey: string; tags: unknown }>,
  named: ReadonlySet<string>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of favorites) {
    if (!named.has(e.pubkey)) continue;
    for (const g of favoriteGuids(e)) out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/**
 * Which list a feed is on, by its Podcast Index medium. Music lists albums and singles,
 * which are `music`. A musicL playlist and an artist feed (`publisher`) are neither an
 * album nor a show. Every other medium, and none, is Podcasts — where a feed with no
 * medium is listed in the rest of the app too.
 */
export function mostFavoritedSide(medium: unknown): 'podcasts' | 'music' | null {
  const m = typeof medium === 'string' ? medium.trim().toLowerCase() : '';
  if (m === 'music') return 'music';
  if (m === 'musicl' || m === 'publisher') return null;
  return 'podcasts';
}

const byCount = <R extends { count: number; title: string }>(a: R, b: R) =>
  b.count - a.count || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });

/**
 * Podcasts › Most favorited: start at 2 people and raise the minimum until 10 or fewer
 * remain. Every tie at the cut drops, so eleven shows tied at 2 list none.
 */
export function podcastsMostFavorited<R extends { count: number; title: string }>(rows: readonly R[]): R[] {
  let min = MOST_FAVORITED_MIN_PEOPLE;
  let kept = rows.filter((r) => r.count >= min);
  while (kept.length > PODCASTS_MOST_FAVORITED_MAX) {
    min += 1;
    kept = kept.filter((r) => r.count >= min);
  }
  return [...kept].sort(byCount);
}

/** Music › Most favorited: every album or single with 2 or more people, highest first. */
export function musicMostFavorited<R extends { count: number; title: string }>(rows: readonly R[]): R[] {
  return rows.filter((r) => r.count >= MOST_FAVORITED_MIN_PEOPLE).sort(byCount);
}

/** What a count heard: how many relays answered, and how many authors and names it found. */
export interface MostFavoritedHealth {
  countedAt: number;
  authors: number;
  named: number;
  /** Favorites relays that reached EOSE. */
  eventRelays: number;
  /** Profile relays that reached EOSE. */
  profileRelays: number;
}

/**
 * Whether a new count may replace the last one. A relay that did not answer is not a
 * removal (docs/claude-reference/relay-publishing.md): a count that heard no favorites
 * relay or no profile relay is never kept, and one that heard fewer relays AND found
 * fewer authors (or names) keeps the last count. With the same relays, fewer authors are
 * real, and kept. A last count older than 7 days gives way to anything that heard a relay.
 */
export function mostFavoritedMayReplace(prev: MostFavoritedHealth | null, next: MostFavoritedHealth, now: number): boolean {
  if (next.eventRelays < 1 || next.profileRelays < 1) return false;
  if (!prev || now - prev.countedAt > MOST_FAVORITED_STALE_MS) return true;
  if (next.eventRelays < prev.eventRelays && next.authors < prev.authors) return false;
  if (next.profileRelays < prev.profileRelays && next.named < prev.named) return false;
  return true;
}

/** Raise it when the copy's shape changes: an older copy is then not read. */
export const MOST_FAVORITED_COPY_VERSION = 1;

/** One listed show or album. TOTALS only: no pubkey and no per-person list, anywhere. */
export interface MostFavoritedRow {
  guid: string;
  id: number;
  title: string;
  author?: string;
  image?: string;
  artwork?: string;
  medium?: string;
  /** Albums only: the feed, for the rule that lists one copy of an album (lib/one-copy.ts). Not served. */
  url?: string;
  /** How many named people favorite it. */
  count: number;
}

/** One count, as served and as stored. */
export interface MostFavoritedCopy {
  v: number;
  countedAt: number;
  health: MostFavoritedHealth;
  /** The cut list, before any red X. An older deploy serves this one. */
  podcasts: MostFavoritedRow[];
  music: MostFavoritedRow[];
  /**
   * Every show with 2 or more people, UNCUT, highest first: Chad's red X's take rows out
   * of it and the cut runs after them (`mostFavoritedListed`), so the next show moves up.
   * An ADDED field, so version 1 still means `podcasts` is the cut list and a rollback
   * serves no uncut list. A copy from before it has none.
   */
  podcastCandidates?: MostFavoritedRow[];
}

/** The lists Top serves. */
export interface MostFavoritedLists {
  podcasts: MostFavoritedRow[];
  music: MostFavoritedRow[];
}

type ListsOfCopy = Pick<MostFavoritedCopy, 'podcasts' | 'music' | 'podcastCandidates'>;

/**
 * What Top lists after Chad's red X's (the DeMu album X's, `demu_hides`). Podcasts: the
 * X's leave the candidates first, then the cut runs, so an X on a listed show lets the
 * next one up — and every tie at the cut still drops. A copy with no candidates (counted
 * before them) has only the cut list: an X takes its row out of that. Music: an X takes
 * its album out. `hidden` gets each row; the caller keys it.
 */
export function mostFavoritedListed(copy: ListsOfCopy, hidden: (r: MostFavoritedRow) => boolean): MostFavoritedLists {
  return {
    podcasts: podcastsMostFavorited((copy.podcastCandidates ?? copy.podcasts).filter((r) => !hidden(r))),
    music: copy.music.filter((r) => !hidden(r)),
  };
}

/** One row of /admin's Top tab: the row, the key its X is saved under, and whether one is. */
export interface MostFavoritedAdminRow extends MostFavoritedRow {
  key: string;
  hidden: boolean;
  /** Top lists it now: not X'd, and inside the cut. */
  listed: boolean;
}

export interface MostFavoritedAdminLists {
  podcasts: MostFavoritedAdminRow[];
  music: MostFavoritedAdminRow[];
  /** Rows Top shows now. */
  shown: { podcasts: number; music: number };
  /** Candidates an X hides. */
  hidden: { podcasts: number; music: number };
}

/**
 * /admin's Top tab: every candidate, highest first, each marked with its X and whether Top
 * lists it now. Not only the listed rows: eleven shows tied at 2 make Top list none, and
 * the spam show in that tie must still have a box (review of #860). An X'd row stays too,
 * so its X can come off. `keyOf` is the DeMu album key (`demuAlbumKey`), passed in so this
 * file stays import-free.
 */
export function mostFavoritedAdminList(
  copy: ListsOfCopy,
  keyOf: (r: MostFavoritedRow) => string,
  hiddenKeys: ReadonlySet<string>,
): MostFavoritedAdminLists {
  const isHidden = (r: MostFavoritedRow) => hiddenKeys.has(keyOf(r));
  const listed = mostFavoritedListed(copy, isHidden);
  const onTop = new Set([...listed.podcasts, ...listed.music].map(keyOf));
  const mark = (r: MostFavoritedRow): MostFavoritedAdminRow => {
    const key = keyOf(r);
    return { ...r, key, hidden: hiddenKeys.has(key), listed: onTop.has(key) };
  };
  const candidates = copy.podcastCandidates ?? copy.podcasts;
  const xPodcasts = candidates.filter(isHidden);
  const podcasts = candidates.map(mark).sort(byCount);
  const music = copy.music.map(mark);
  return {
    podcasts,
    music,
    shown: { podcasts: listed.podcasts.length, music: listed.music.length },
    hidden: { podcasts: xPodcasts.length, music: music.length - listed.music.length },
  };
}

const TEXT_MAX = 2048;

function rowOf(v: unknown): MostFavoritedRow | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.guid !== 'string' || !o.guid || o.guid.length > GUID_MAX) return null;
  if (typeof o.title !== 'string' || o.title.length > TEXT_MAX) return null;
  if (!Number.isInteger(o.id) || (o.id as number) <= 0) return null;
  if (!Number.isInteger(o.count) || (o.count as number) < MOST_FAVORITED_MIN_PEOPLE) return null;
  const row: MostFavoritedRow = { guid: o.guid, id: o.id as number, title: o.title, count: o.count as number };
  for (const k of ['author', 'image', 'artwork', 'medium', 'url'] as const) {
    const x = o[k];
    if (typeof x === 'string' && x.length <= TEXT_MAX) row[k] = x;
  }
  return row;
}

/** The rows of one list as the page receives them: each bad row drops, the rest keep their order. */
export function mostFavoritedRows(list: unknown): MostFavoritedRow[] {
  if (!Array.isArray(list)) return [];
  return list.map(rowOf).filter((r): r is MostFavoritedRow => r !== null);
}

/** A stored copy, or `null` when it is not one this deploy wrote the shape of. */
export function parseMostFavoritedCopy(v: unknown): MostFavoritedCopy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.v !== MOST_FAVORITED_COPY_VERSION || !Number.isFinite(o.countedAt)) return null;
  const h = o.health as Record<string, unknown> | null;
  if (!h || typeof h !== 'object') return null;
  const nums = ['countedAt', 'authors', 'named', 'eventRelays', 'profileRelays'] as const;
  if (!nums.every((k) => Number.isFinite(h[k]) && (h[k] as number) >= 0)) return null;
  if (!Array.isArray(o.podcasts) || !Array.isArray(o.music)) return null;
  const rows = mostFavoritedRows;
  return {
    v: MOST_FAVORITED_COPY_VERSION,
    countedAt: o.countedAt as number,
    health: { countedAt: h.countedAt as number, authors: h.authors as number, named: h.named as number, eventRelays: h.eventRelays as number, profileRelays: h.profileRelays as number },
    podcasts: rows(o.podcasts),
    music: rows(o.music),
    ...(Array.isArray(o.podcastCandidates) ? { podcastCandidates: rows(o.podcastCandidates) } : {}),
  };
}
