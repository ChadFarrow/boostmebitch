/**
 * The dock's five tabs and the routes each one lights: Home · Music · Podcasts ·
 * Live · Up Next. Layout B (Chad, 2026-12-08: "I like b") had a sixth, Library;
 * the same day it went (mockup B "no Library tab": "Maybe we move favorites into
 * music and podcast and remove the library tab?"), and each of Music and Podcasts
 * gained a Saved page. Layout B replaced layout E (2026-12-05), whose New tab
 * split in two: its Music half is Music › For you, its Episodes half Podcasts.
 *
 * IMPORT-FREE, and it must stay so: `npm run check:tabs` loads this file under
 * plain Node to run the shipping rule rather than a copy.
 *
 * A ROUTE BELONGS TO A TAB WHEN IT IS THE TAB'S ROOT OR ONE SEGMENT UNDER IT,
 * never on a bare prefix: `startsWith('/music')` would light Music on
 * `/musical`. Three tabs own more than one root. Music is New music, For you and
 * Saved (`/music`), DeMu and Playlists, each of which carries the Music switch
 * (`components/music-nav.tsx`). Podcasts is For you and Saved (`/podcasts`,
 * `components/podcasts-nav.tsx`) and also owns `/new`, which redirects to it,
 * so an old link lights the tab it lands on. Up Next keeps the `/listen` URL
 * (and `/queue`, which redirects there). `/favorites` and `/downloads` stay as
 * pages, reached from the Saved pages (and the account menu), and light no tab.
 */

export type TabId = 'home' | 'music' | 'podcasts' | 'live' | 'upnext';

const ROOTS: readonly (readonly [string, TabId])[] = [
  ['/music', 'music'],
  ['/demu', 'music'],
  ['/playlists', 'music'],
  ['/podcasts', 'podcasts'],
  ['/new', 'podcasts'],
  ['/live', 'live'],
  ['/listen', 'upnext'],
  ['/queue', 'upnext'],
];

/** Which tab `pathname` lights, or null for a route no tab owns (`/npub/…`, `/stream/…`). */
export function tabForPath(pathname: string): TabId | null {
  if (pathname === '/') return 'home';
  for (const [root, id] of ROOTS) {
    if (pathname === root || pathname.startsWith(`${root}/`)) return id;
  }
  return null;
}

/** A tab's New badge (Music, Podcasts): nothing at zero (or for a count that is not a number), capped at `99+`. */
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

/** The two halves of the New record: Podcasts shows the episodes, Music › For you the music. */
export type NewSection = 'episodes' | 'music';

/**
 * The whole seen record to write while ONE tab's New list is open, or `null` to
 * write nothing: `nextNewSeen` for that half, the other half as it is. Opening
 * Podcasts must not clear the Music number, and back (layout B, 2026-12-08):
 * a write of both halves would clear a badge from a page that never showed it.
 */
export function nextSeenRecord(
  seen: { episodes: readonly string[]; music: readonly string[] },
  section: NewSection,
  painted: readonly string[],
  stored: readonly string[],
): { episodes: string[]; music: string[] } | null {
  const next = nextNewSeen(seen[section], painted, stored);
  if (!next) return null;
  return { episodes: [...seen.episodes], music: [...seen.music], [section]: next };
}

/**
 * Where a dock tab points. Offline, Music and Podcasts open their Saved page
 * (Chad, 2026-12-08: "Offline: Music and Podcasts open Saved with Downloaded
 * first"): the downloads are there, and the service worker keeps both documents
 * (app/sw.js/route.ts). `navigator.onLine` is a weak signal (it says `true` on a
 * captive portal), which is why `/music` and `/podcasts` are precached too: from
 * either, Saved is one more tap.
 */
export function tabHref(id: TabId, online: boolean): string {
  switch (id) {
    case 'home': return '/';
    case 'music': return online ? '/music' : '/music/saved';
    case 'podcasts': return online ? '/podcasts' : '/podcasts/saved';
    case 'live': return '/live';
    case 'upnext': return '/listen';
  }
}

/**
 * Which Saved page lists a favorite of this medium. ONE rule, so each medium
 * lands on exactly one page: music, playlists (`musicL`) and artists
 * (`publisher`) are Music; every other declared medium is Podcasts; no medium
 * is `unknown`, which neither page lists and both name in one line, because
 * nobody declared what those entries are (the reason `/favorites` keeps them in
 * their own bucket). Downloads keep their own rule (`downloadSection`, which
 * files a record with no medium under Music), so a Saved page's DOWNLOADED count
 * is the matching section of `/downloads`.
 */
export function savedSide(medium?: string): 'music' | 'podcasts' | 'unknown' {
  const m = (medium ?? '').trim().toLowerCase();
  if (!m) return 'unknown';
  return m === 'music' || m === 'musicl' || m === 'publisher' ? 'music' : 'podcasts';
}
