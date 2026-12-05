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
