// The saved copy of the curated playlist roster (lib/curated-roster.ts): what a stored
// value must prove before a search uses it. Import-free, so `check:musicl` loads it.

/** Bump when the rows change shape or meaning: a new deploy must not read the old ones.
 *  2: no playlist that its owner deleted (2026-12-29). */
const CURATED_COPY_VERSION = 2;

/**
 * One copy per environment, branch AND list of addresses (`urls`, the ones in the code).
 * Branches differ in their rules, as the DeMu list's key says (`demuCopyKey`). The list is
 * in it because every production deploy shares the store and a replaced one still answers
 * at its own address: without it, an old deploy could put a playlist back that a newer one
 * took off, and a new deploy would serve that playlist from the old copy.
 */
export function curatedCopyKey(env: string | undefined, branch: string | undefined, urls: readonly string[]): string {
  let h = 5381;
  for (const ch of urls.join('\n')) h = (Math.imul(h, 33) ^ ch.charCodeAt(0)) >>> 0;
  return `curated-playlists:${CURATED_COPY_VERSION}:${env || 'local'}:${branch || 'none'}:${urls.length}-${h.toString(36)}`;
}

export interface CuratedCopy<T> { builtAt: number; feeds: T[] }

/**
 * A stored value as a roster, or null. Whole or nothing: one row that is not a
 * feed refuses the copy, because a short roster is a playlist a search says does
 * not exist. An empty one is refused for the same reason.
 */
export function parseCuratedCopy<T extends { id: number; title: string; url?: string }>(
  v: unknown,
  now: number,
  maxAgeMs: number,
): CuratedCopy<T> | null {
  const c = v as { builtAt?: unknown; feeds?: unknown } | null;
  if (!c || typeof c !== 'object' || typeof c.builtAt !== 'number' || !Array.isArray(c.feeds)) return null;
  if (!(now - c.builtAt < maxAgeMs) || c.builtAt > now + 60_000 || !c.feeds.length) return null;
  const isFeed = (f: unknown) => {
    const r = f as { id?: unknown; title?: unknown; url?: unknown; author?: unknown; podcastGuid?: unknown; medium?: unknown } | null;
    const textOrNone = (x: unknown) => x === undefined || x === null || typeof x === 'string';
    return !!r && typeof r === 'object' && Number.isInteger(r.id) && typeof r.title === 'string'
      && typeof r.url === 'string' && /^https?:\/\//i.test(r.url)
      // The matcher reads the author, and a heart publishes the guid and the medium.
      && textOrNone(r.author) && textOrNone(r.podcastGuid) && textOrNone(r.medium);
  };
  return c.feeds.every(isFeed) ? { builtAt: c.builtAt, feeds: c.feeds as T[] } : null;
}
