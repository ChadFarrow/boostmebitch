/**
 * Podcasts › Recommended (bob, for Chad, 2026-12-08): every `<podcast:podroll>`
 * remoteItem across the shows the reader saved, one row per feed guid, A to Z by
 * title. The podrolls are read by `/api/podrolls` (the channel head of each saved
 * show's RSS, server-side) and kept ON THIS DEVICE ONLY, per account, one entry
 * per saved show with its own date, so a new show or the daily refresh reads only
 * the shows that need it (`bmb:podrecs`, an evictable cache).
 *
 * UNREAD IS NOT EMPTY. A show whose feed could not be read (a timeout, a 5xx, a
 * channel head past the read cap, a page that is not a feed, Podcast Index not
 * answering) comes back `null`, and `null` writes no entry: an old entry stays.
 * It writes a dated MISS instead, so a dead feed is asked again after
 * `PODROLL_MISS_RETRY_MS`, not on every visit (TRY AGAIN asks at once). Only a
 * podroll that was READ, even an empty one, is recorded as an entry.
 *
 * IMPORT-FREE, not even `import type`: `npm run check:podrollrecs` loads this file
 * under plain Node (`scripts/import-free.mjs`).
 */

/** A podroll entry, as `PodrollItem` in lib/types.ts (redeclared: import-free). */
export interface PodrollRef {
  feedGuid: string;
  feedUrl?: string;
}

export interface PodrollEntry {
  /** When this show's podroll was read (ms). */
  at: number;
  items: PodrollRef[];
}

export interface PodrollCache {
  v: 1;
  /** By the saved show's feed guid, lower case. */
  sources: Record<string, PodrollEntry>;
  /** When each show's last read FAILED (ms): "tried, unread", never "empty". */
  misses?: Record<string, number>;
}

/** A row of the list before Podcast Index names it. */
export interface RecommendationRef {
  feedGuid: string;
  feedUrl?: string;
  /** The saved shows whose podroll lists it, in the order of the saved list. */
  from: string[];
}

/** A podroll is read again after a day ("refreshed about daily"). */
export const PODROLL_RECS_FRESH_MS = 24 * 3600 * 1000;
/** A feed that could not be read is asked again after 6 hours, or at TRY AGAIN. */
export const PODROLL_MISS_RETRY_MS = 6 * 3600 * 1000;
/** Rows named on one visit: each is a Podcast Index lookup. */
export const RECOMMENDATIONS_MAX = 500;
/** Podroll length is publisher-chosen; real ones run to a few dozen. */
export const PODROLL_MAX_PER_SHOW = 50;
/** Saved shows asked about on one visit, so one list cannot fan out without end. */
export const PODROLL_MAX_SOURCES = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A `podcast:guid` is a UUID (v5 by the spec); anything else is not asked about. */
export function isFeedGuid(g: unknown): g is string {
  return typeof g === 'string' && UUID.test(g);
}

/**
 * http(s) only. A local twin of `httpUrl` (lib/util.ts), because this file may
 * import nothing; the hint is only ever a lookup key (`url:` on the batch route),
 * never an href, but a `javascript:` value has no business being kept.
 */
function httpHint(u: unknown): string | undefined {
  if (typeof u !== 'string' || u.length > 2048) return undefined;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:' ? u : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A podroll as a feed wrote it, made safe to keep: UUID guids only, lower case,
 * the first of each guid, at most `PODROLL_MAX_PER_SHOW`.
 */
export function cleanPodroll(raw: unknown): PodrollRef[] {
  if (!Array.isArray(raw)) return [];
  const out: PodrollRef[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (out.length >= PODROLL_MAX_PER_SHOW) break;
    if (!x || typeof x !== 'object') continue;
    const g = (x as { feedGuid?: unknown }).feedGuid;
    if (!isFeedGuid(g)) continue;
    const feedGuid = g.toLowerCase();
    if (seen.has(feedGuid)) continue;
    seen.add(feedGuid);
    const feedUrl = httpHint((x as { feedUrl?: unknown }).feedUrl);
    out.push(feedUrl ? { feedGuid, feedUrl } : { feedGuid });
  }
  return out;
}

/**
 * The saved shows to read now: no entry, or an entry older than a day (or dated
 * ahead of the clock), and not a miss younger than `PODROLL_MISS_RETRY_MS` —
 * unless `force` (TRY AGAIN).
 */
export function staleSources(sources: string[], cache: PodrollCache | null, now: number, force = false): string[] {
  const out: string[] = [];
  for (const g of sources) {
    if (out.length >= PODROLL_MAX_SOURCES) break;
    const e = cache?.sources[g];
    if (e && e.at <= now && now - e.at < PODROLL_RECS_FRESH_MS) continue;
    const miss = cache?.misses?.[g];
    if (!force && miss !== undefined && miss <= now && now - miss < PODROLL_MISS_RETRY_MS) continue;
    out.push(g);
  }
  return out;
}

/**
 * The cache after one round of answers. `answers[g]` is the podroll read for `g`
 * (cleaned here), or `null` for a show that could not be read, which keeps its
 * old entry (or none) and gets a dated miss; a read clears the miss. Shows not
 * in `sources` (no longer saved) are dropped, entries and misses alike.
 */
export function mergePodrolls(
  cache: PodrollCache | null,
  answers: Record<string, unknown>,
  sources: string[],
  now: number,
): PodrollCache {
  const keep = new Set(sources);
  const next: Record<string, PodrollEntry> = {};
  const misses: Record<string, number> = {};
  for (const [g, e] of Object.entries(cache?.sources ?? {})) if (keep.has(g)) next[g] = e;
  for (const [g, t] of Object.entries(cache?.misses ?? {})) if (keep.has(g)) misses[g] = t;
  for (const [g, a] of Object.entries(answers)) {
    if (!keep.has(g) || a === undefined) continue;
    if (a === null) {
      misses[g] = now;
      continue;
    }
    next[g] = { at: now, items: cleanPodroll(a) };
    delete misses[g];
  }
  return { v: 1, sources: next, misses };
}

/**
 * One ref per recommended feed, from the podrolls of `sources` only. A feed in
 * `saved` (every saved show, either side) is left out, and so is a show that
 * lists itself. `from` keeps every source that recommends it.
 */
export function recommendationRefs(
  sources: string[],
  cache: PodrollCache | null,
  saved: Set<string>,
): RecommendationRef[] {
  const byGuid = new Map<string, RecommendationRef>();
  for (const src of sources) {
    for (const it of cache?.sources[src]?.items ?? []) {
      if (it.feedGuid === src || saved.has(it.feedGuid)) continue;
      const row = byGuid.get(it.feedGuid);
      if (!row && byGuid.size >= RECOMMENDATIONS_MAX) continue;
      if (row) {
        if (!row.from.includes(src)) row.from.push(src);
        if (!row.feedUrl && it.feedUrl) row.feedUrl = it.feedUrl;
      } else {
        byGuid.set(it.feedGuid, it.feedUrl ? { feedGuid: it.feedGuid, feedUrl: it.feedUrl, from: [src] } : { feedGuid: it.feedGuid, from: [src] });
      }
    }
  }
  return [...byGuid.values()];
}

/**
 * Whether a body's head is an RSS document at all. A parked domain or a login
 * page answers 200 with no `<item`, and without this it would be recorded as
 * "read, no podroll" for a day. A feed with no items still has `<rss`.
 */
export function looksLikeFeedHead(text: string): boolean {
  return /<(?:rss|channel)[\s>]/i.test(text);
}

/** The fields of a Podcast Index record this list reads (lib/types.ts `Podcast`; import-free). */
export interface NamedShow {
  id: number;
  podcastGuid?: string;
  title: string;
}

/**
 * The rows, once Podcast Index named the refs. `named[g]` is the record, `null`
 * when Podcast Index has no such show, ABSENT when it could not be asked (a 429,
 * offline): those two are counted apart, so "no recommendations" is said only
 * when nothing was left unasked. A ref reached through its `feedUrl` can turn
 * out to be a saved show under another guid, or the same show as another row,
 * so the saved test and the dedupe run again here, by guid AND by feed id.
 */
export function finalRecommendations<P extends NamedShow>(
  refs: RecommendationRef[],
  named: Record<string, P | null>,
  savedGuids: Set<string>,
  savedIds: Set<number>,
): { rows: { guid: string; podcast: P; from: string[] }[]; missing: number; unknown: number } {
  let missing = 0;
  let unknown = 0;
  const byShow = new Map<string, { guid: string; podcast: P; from: string[] }>();
  for (const r of refs) {
    if (!(r.feedGuid in named)) { unknown++; continue; }
    const p = named[r.feedGuid];
    if (!p) { missing++; continue; }
    const g = (p.podcastGuid ?? r.feedGuid).toLowerCase();
    if (savedGuids.has(g) || (p.id > 0 && savedIds.has(p.id))) continue;
    const key = p.id > 0 ? `id:${p.id}` : `g:${g}`;
    const row = byShow.get(key);
    if (row) {
      for (const f of r.from) if (!row.from.includes(f)) row.from.push(f);
    } else {
      byShow.set(key, { guid: r.feedGuid, podcast: p, from: [...r.from] });
    }
  }
  const rows = sortRecommendations([...byShow.values()].map((x) => ({ ...x, title: x.podcast.title })))
    .map(({ guid, podcast, from }) => ({ guid, podcast, from }));
  return { rows, missing, unknown };
}

/** "The Daily" files under D, as podcast apps list it. */
function sortKey(title: string | undefined): string {
  return (title ?? '').trim().replace(/^the\s+/i, '');
}

/** A to Z by title: case and accents ignored, a leading "The" ignored, ties by guid, no title last. */
export function sortRecommendations<T extends { guid: string; title?: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ka = sortKey(a.title);
    const kb = sortKey(b.title);
    if (!ka !== !kb) return ka ? -1 : 1;
    return ka.localeCompare(kb, undefined, { sensitivity: 'base' }) || (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0);
  });
}

/** The stored cache, checked as an answer is: a bad entry is dropped, not trusted. */
export function parsePodrollCache(raw: unknown): PodrollCache | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { v?: unknown; sources?: unknown; misses?: unknown };
  if (r.v !== 1 || !r.sources || typeof r.sources !== 'object') return null;
  const sources: Record<string, PodrollEntry> = {};
  for (const [g, e] of Object.entries(r.sources as Record<string, unknown>)) {
    if (!isFeedGuid(g) || !e || typeof e !== 'object') continue;
    const { at, items } = e as { at?: unknown; items?: unknown };
    if (typeof at !== 'number' || !Number.isFinite(at) || !Array.isArray(items)) continue;
    sources[g.toLowerCase()] = { at, items: cleanPodroll(items) };
  }
  const misses: Record<string, number> = {};
  if (r.misses && typeof r.misses === 'object') {
    for (const [g, t] of Object.entries(r.misses as Record<string, unknown>)) {
      if (isFeedGuid(g) && typeof t === 'number' && Number.isFinite(t)) misses[g.toLowerCase()] = t;
    }
  }
  return { v: 1, sources, misses };
}
