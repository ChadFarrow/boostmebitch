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
 * so an old link lights the tab it lands on, and `/clips`, every listener clip. Up Next keeps the `/listen` URL
 * (and `/queue`, which redirects there). `/favorites` and `/downloads` stay as
 * pages, reached from the Saved pages (and the account menu), and light no tab.
 */

export type TabId = 'home' | 'music' | 'podcasts' | 'live' | 'upnext';

const ROOTS: readonly (readonly [string, TabId])[] = [
  ['/music', 'music'],
  ['/demu', 'music'],
  ['/playlists', 'music'],
  ['/podcasts', 'podcasts'],
  ['/clips', 'podcasts'],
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

/**
 * WHERE A SHOW OPENS: UNDER THE TAB IT CAME FROM (UI review finding 1, Chad,
 * 2026-12-08). A show, album, playlist or episode opened from a Music or a
 * Podcasts page opens on that tab's DETAIL ROUTE, so the tab stays lit in the
 * dock and the home hero and search are not above it: Apple HIG and Material 3,
 * each tab keeps its own stack. Before, every hand-off went to `/`, which lit
 * Home and put the show about 280px down at 390px.
 *
 * The detail route is `<HomePage>` in its tab mode (`components/home-page.tsx`),
 * so the view is the same store state mirrored into the same query params
 * (`?podcast=`, `?album=`, `?playlist=`, `?feed=`, `?episode=`,
 * `?discussion=`; `viewUrl`, lib/view-history.ts) under another path. Query
 * params rather than a path segment: a show with no guid is `?feed=<id>` and
 * a playlist with no guid is `?playlist=<feed url>`, and neither has a segment
 * to put in a path.
 *
 * Every other origin keeps `/`: Home's own search, Live (its card's PLAY keeps
 * the show's `/?podcast=` address, docs/ui.md), `/favorites`, `/downloads` and
 * `/npub/…`, which light no tab. SHARE and the boost notes keep the `/?podcast=`
 * form (`showShareUrl`); a LANDING on such a link moves under its tab
 * (`landingTabFor`, below).
 */
export const DETAIL_PATHS = { music: '/music/view', podcasts: '/podcasts/view' } as const;
export type DetailTab = keyof typeof DETAIL_PATHS;

/**
 * The route a hand-off from `originPath` opens its show on: the detail route of
 * the origin's tab for Music and Podcasts, else `/`. The query and the hash go
 * first: a Saved list's origin is its own address, query and all
 * (`/music/saved?list=albums`).
 */
export function detailPathFor(originPath: string): string {
  const path = originPath.split(/[?#]/)[0] || '/';
  const tab = tabForPath(path);
  return tab === 'music' || tab === 'podcasts' ? DETAIL_PATHS[tab] : '/';
}

/** Which tab's detail route `pathname` is, or null. */
export function detailTabOf(pathname: string): DetailTab | null {
  if (pathname === DETAIL_PATHS.music) return 'music';
  if (pathname === DETAIL_PATHS.podcasts) return 'podcasts';
  return null;
}

/**
 * The tab an old or shared show link belongs under when it LANDS on `/` (Chad,
 * 2026-12-09, the follow-up to finding 1): `?album=` under Music, `?podcast=`
 * and `?feed=` under Podcasts. Null for anything that stays on `/`: no show
 * param, a `?publisher=` (the publisher aside is Home's alone), an old
 * `?stream=` (it has its own redirect), and a `?playlist=`. A playlist link
 * that resolves nothing on a deploy with no community store gets a line on
 * Home that says why (`playlistLinkOff`, #845); a detail route has no hero to
 * hold it and replaces an empty view with its tab's first page, so the link
 * would land on Music › New without a word.
 *
 * `?podcast=` and `?feed=` are a GUESS: an album shared before albums wrote
 * `?album=` (2026-11-20) says `?podcast=`, and a `?feed=` names no medium. So
 * the Podcasts detail route moves a show that resolves as music to Music, one
 * way only (`<HomePage>`'s restore). The caller decides WHETHER it is a landing
 * (a document load of `/` with no entry this app wrote); this only says where.
 */
export function landingTabFor(search: string): DetailTab | null {
  const p = new URLSearchParams(search);
  if (p.has('publisher') || p.has('stream') || p.has('playlist')) return null;
  if (p.get('album')) return 'music';
  if (p.get('podcast') || p.get('feed')) return 'podcasts';
  return null;
}

/** Whether `<HomePage>` draws the show views on `pathname`: `/` and the two detail routes. */
export function isShowRoute(pathname: string): boolean {
  return pathname === '/' || detailTabOf(pathname) !== null;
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

/**
 * The page a New list is on: Podcasts (`/podcasts`) or Music › For you
 * (`/music/for-you`).
 */
export type NewPage = 'podcasts' | 'music';

/**
 * The whole seen record to write while ONE page is open, or `null` to write
 * nothing: `nextNewSeen` for each half, with the keys THIS page paints in that
 * half. Opening Podcasts must not clear the Music number, and back (layout B,
 * 2026-12-08): a write of keys a page never showed would clear a badge from a
 * page that never showed it.
 *
 * TWO HALVES, NOT TWO PAGES. The halves are the two stored records: `episodes`
 * holds the keys of `bmb:newmarks` rows (epKeys) and `music` the keys of
 * `bmb:newmusic` albums. Podcasts paints episode rows only; For you paints its
 * albums AND the new tracks of saved albums (PR 3b), whose keys are epKeys, so
 * their marks sit in the `episodes` half — the half whose stored set holds
 * them, or `nextNewSeen` would prune them as soon as they were written.
 *
 * `stored` is EVERY key on disk for each half, whichever page paints it. A
 * caller that passes only its own page's rows deletes the other page's marks,
 * and its number comes back (`check:tabs` pins that trap).
 */
export function nextSeenRecord(
  seen: { episodes: readonly string[]; music: readonly string[] },
  painted: { episodes: readonly string[]; music: readonly string[] },
  stored: { episodes: readonly string[]; music: readonly string[] },
): { episodes: string[]; music: string[] } | null {
  const episodes = nextNewSeen(seen.episodes, painted.episodes, stored.episodes);
  const music = nextNewSeen(seen.music, painted.music, stored.music);
  if (!episodes && !music) return null;
  return { episodes: episodes ?? [...seen.episodes], music: music ?? [...seen.music] };
}

/**
 * Which page paints a NEW EPISODES row (the one `bmb:newmarks` record, the one
 * check). Music › For you when the favorite with this PI feed id is music, a
 * playlist or an artist (`savedSide`); Podcasts for everything else — another
 * medium, no medium, no favorite with that id, a favorite not resolved yet
 * (`id` 0) — which is where every row was before the split (Chad, Telegram 368,
 * 2026-12-08: the new tracks of favorited music albums move to Music › For you).
 * No row is on neither page.
 */
export function newEpisodeSide(
  feedId: number | undefined,
  favorites: Readonly<Record<string, { id: number; medium?: string }>>,
): NewPage {
  return sideOf(feedId, musicFeedIds(favorites));
}

/** The ids of the favorites on the Music side — the one rule both the row
 *  answer above and the split below read, so they cannot drift apart. */
function musicFeedIds(favorites: Readonly<Record<string, { id: number; medium?: string }>>): Set<number> {
  const ids = new Set<number>();
  for (const f of Object.values(favorites)) if (f.id > 0 && savedSide(f.medium) === 'music') ids.add(f.id);
  return ids;
}

function sideOf(feedId: number | undefined, music: ReadonlySet<number>): NewPage {
  return feedId && feedId > 0 && music.has(feedId) ? 'music' : 'podcasts';
}

/**
 * The rows each page paints, in their stored order. The ONE split: the
 * section, the dock's number and DOWNLOAD + QUEUE ALL all read it, so a page
 * never counts or queues a row it does not show.
 */
export function splitNewEpisodeRows<R extends { feedId?: number }>(
  rows: readonly R[],
  favorites: Readonly<Record<string, { id: number; medium?: string }>>,
): { podcasts: R[]; music: R[] } {
  const music = musicFeedIds(favorites);
  const out: { podcasts: R[]; music: R[] } = { podcasts: [], music: [] };
  for (const r of rows) out[sideOf(r.feedId, music)].push(r);
  return out;
}

/**
 * Whether a page's new-episode list has anything to ask about: a favorite with
 * a Podcast Index id on that page. An artist feed (`publisher`) is on the
 * Music side but has no tracks of its own, so it does not put NEW TRACKS on
 * For you, where its albums already have a section. The per-page form of
 * `newEpisodesAskable` (lib/util.ts): a page whose list hides shows no number.
 */
export function newEpisodesAskableOn(
  favorites: Readonly<Record<string, { id: number; medium?: string }>>,
  page: NewPage,
): boolean {
  return Object.values(favorites).some((f) => {
    if (!(f.id > 0)) return false;
    const side = savedSide(f.medium);
    if (page === 'music') return side === 'music' && (f.medium ?? '').trim().toLowerCase() !== 'publisher';
    return side !== 'music';
  });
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
