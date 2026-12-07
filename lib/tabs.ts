/**
 * The dock's five tabs and the routes each one lights — layout E (Chad,
 * 2026-12-05): Home · Live · New · Up Next · Library.
 *
 * IMPORT-FREE, and it must stay so: `npm run check:tabs` loads this file under
 * plain Node to run the shipping rule rather than a copy.
 *
 * A ROUTE BELONGS TO A TAB WHEN IT IS THE TAB'S ROOT OR ONE SEGMENT UNDER IT,
 * never on a bare prefix: `startsWith('/new')` would light New on
 * `/newsletter`. Two tabs own more than one root. Up Next keeps the `/listen`
 * URL (and `/queue`, which redirects there), so old links still land on it.
 * Library is one tab over three pages — favorites, downloads and playlists —
 * each of which carries the Library switch (`components/library-nav.tsx`).
 */

export type TabId = 'home' | 'live' | 'new' | 'upnext' | 'library';

const ROOTS: readonly (readonly [string, TabId])[] = [
  ['/live', 'live'],
  ['/new', 'new'],
  ['/listen', 'upnext'],
  ['/queue', 'upnext'],
  ['/favorites', 'library'],
  ['/downloads', 'library'],
  ['/playlists', 'library'],
];

/** Which tab `pathname` lights, or null for a route no tab owns (`/demu`, `/npub/…`). */
export function tabForPath(pathname: string): TabId | null {
  if (pathname === '/') return 'home';
  for (const [root, id] of ROOTS) {
    if (pathname === root || pathname.startsWith(`${root}/`)) return id;
  }
  return null;
}

/** The New tab's badge: nothing at zero (or for a count that is not a number), capped at `99+`. */
export function newBadgeText(n: number): string | null {
  if (!Number.isFinite(n) || n < 1) return null;
  return n > 99 ? '99+' : String(Math.floor(n));
}

/**
 * How many of the rows a New list PAINTS this device has not shown yet: the
 * number on the New tab (Chad, 2026-12-07: "When I click the new tab can the
 * notification clear?"). `painted` is the list's keys (`paintedNewEpisodeKeys`,
 * `paintedNewMusicKeys`), `seen` what New painted when it was last open
 * (`storage.newSeen`). A row stays on New until the reader acts on it; the
 * number counts only the ones that came after the last look.
 */
export function unseenNewCount(painted: readonly string[], seen: readonly string[]): number {
  if (!painted.length) return 0;
  const was = new Set(seen);
  return painted.filter((k) => !was.has(k)).length;
}

/**
 * What to write as `seen` while New is open, or `null` to write nothing.
 *
 * `null` when every painted key is already seen: the setter notifies, so a
 * write on every render would loop (write, notify, read, write). Otherwise the
 * old marks plus every painted key, KEPT ONLY WHERE A STORED ROW STILL HAS THE
 * KEY (`stored`, the rows on disk, painted or hidden): a row the reader cleared
 * or a pass pruned takes its mark with it, so the row caps bound this list and
 * it needs no cap of its own. A hidden row keeps an old mark (a section that
 * hides it may show it again) but never gets a new one.
 */
export function nextNewSeen(
  seen: readonly string[],
  painted: readonly string[],
  stored: readonly string[],
): string[] | null {
  const was = new Set(seen);
  if (painted.every((k) => was.has(k))) return null;
  const keep = new Set(stored);
  return [...new Set([...seen, ...painted])].filter((k) => keep.has(k));
}

/**
 * Where the Library tab points. Offline it opens Downloaded — the one Library
 * page that works with no connection, and one of the documents the service
 * worker keeps (app/sw.js/route.ts) — so airplane mode reaches the downloads in
 * one tap, as the old Downloads tab did. `navigator.onLine` is a weak signal (it
 * says `true` on a captive portal), which is why /favorites is precached too:
 * from there, Downloaded is one more tap.
 */
export function libraryHref(online: boolean): '/favorites' | '/downloads' {
  return online ? '/favorites' : '/downloads';
}
