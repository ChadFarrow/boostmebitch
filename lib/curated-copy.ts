// The saved copy of the curated playlist roster (lib/curated-roster.ts): what a stored
// value must prove before a search uses it. Import-free, so `check:musicl` loads it.

/** Bump when the rows change shape or meaning: a new deploy must not read the old ones. */
const CURATED_COPY_VERSION = 1;

/** One copy per environment AND branch, as the DeMu list has (`demuCopyKey`): branches differ in their rules. */
export function curatedCopyKey(env: string | undefined, branch: string | undefined): string {
  return `curated-playlists:${CURATED_COPY_VERSION}:${env || 'local'}:${branch || 'none'}`;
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
    const r = f as { id?: unknown; title?: unknown; url?: unknown } | null;
    return !!r && typeof r === 'object' && Number.isInteger(r.id) && typeof r.title === 'string'
      && typeof r.url === 'string' && /^https?:\/\//i.test(r.url);
  };
  return c.feeds.every(isFeed) ? { builtAt: c.builtAt, feeds: c.feeds as T[] } : null;
}
