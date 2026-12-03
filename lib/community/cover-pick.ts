// Which pictures a playlist's 2 x 2 cover shows.
//
// IMPORT-FREE, not even `import type`: `npm run check:coverpick` loads this file
// under plain Node, and the playlist maker's preview (browser) and the cover
// builder (server, lib/community/cover.ts) share it. The fetching and decoding
// are passed in.
//
// THE RULE (Chad, 2026-12-02: "if like two of the four pictures were the same.
// Can we move to the next one, maybe?"). The songs are tried in playlist order.
// A song whose picture is already in the grid, is dead, or is on a closed host
// is passed over and the next song is tried, until the grid has four different
// pictures. "Same" is the same PICTURE: the links are compared first, then the
// decoded tiles, because one picture is often behind two links (the song's own
// file and the album's, another size, a `?skv=` on the end).

/** How many different pictures the grid wants. */
export const COVER_TILES = 4;

/**
 * How many songs are asked about, round by round: one Podcast Index batch each,
 * and the next round only when the grid is still short. The first round is the
 * four songs the cover always asked for, so a normal playlist costs what it did.
 *
 * Measured 2026-12-02: the first 100 songs of 26 real playlists (the six live
 * BMB ones, ChadF's, OnlyBoosts', Local Bitcoiners'), started at every song:
 * 77% of 1,659 starts need 4 songs, the rest need 5 to 10. The last round is for
 * a playlist made of whole albums (four albums of twelve need 37 songs).
 */
export const COVER_ROUNDS: readonly number[] = [4, 12, 24];

/**
 * The most songs one cover asks Podcast Index about: 40, whatever the playlist's
 * length (a playlist can have 500 songs from one album). At
 * `/api/playlist-cover`'s 60 requests a minute that is 2,400 songs a minute,
 * on top of the 3,000 that `/api/playlist` (30 a minute, 100 songs) allows.
 * `/feeds/playlists/<id>.jpg` (240 a minute) builds only at the exact current
 * `?v=` of a stored playlist, and the CDN keeps that answer 5 minutes or more.
 */
export const COVER_MAX_SONGS = COVER_ROUNDS.reduce((a, b) => a + b, 0);

/** The most images one cover fetches (12 MB and 10 s each, one after another). */
export const COVER_MAX_IMAGES = 12;

/**
 * No image fetch and no round starts later than this. With the 10 s of the last
 * fetch, the images end by the 40 s that four slow ones always could take. A song
 * lookup already running is not cut short: if Podcast Index is slow too, a last
 * round of 24 songs started just before this can add about 46 s.
 */
export const COVER_BUDGET_MS = 30_000;

/** Two links that make the same request: `a b.jpg` and `a%20b.jpg`, or a `#fragment` more. */
export function coverLinkKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    // The query stays: on many hosts it NAMES the picture (`?id=2`).
    return u.href;
  } catch {
    return url;
  }
}

/**
 * Whether a song's picture link is worth a fetch: it has one, its host is open,
 * and no song before it had the same link. Remembers the link in `tried`, so a
 * dead link is fetched once however many songs carry it.
 */
function isNewLink(url: string | null | undefined, tried: Set<string>, closed: (url: string) => boolean): url is string {
  if (!url || closed(url)) return false;
  const key = coverLinkKey(url);
  if (tried.has(key)) return false;
  tried.add(key);
  return true;
}

/**
 * The pictures the grid shows, as far as the LINKS alone can say: the maker's
 * preview. The server also drops a dead picture and one picture behind two
 * links, which a browser cannot see without reading the bytes.
 */
export function pickCoverLinks(urls: readonly (string | null | undefined)[], closed: (url: string) => boolean): string[] {
  const tried = new Set<string>();
  const out: string[] = [];
  for (const url of urls.slice(0, COVER_MAX_SONGS)) {
    if (out.length >= COVER_TILES) break;
    if (isNewLink(url, tried, closed)) out.push(url);
  }
  return out;
}

/**
 * Where each of `n` different pictures goes, for the four places (top left, top
 * right, bottom left, bottom right). Two are A B / B A and three are A B / C A,
 * so no picture is beside or above itself; one fills all four.
 */
export function coverSpots(n: number): number[] {
  if (n <= 0) return [];
  return [[0, 0, 0, 0], [0, 1, 1, 0], [0, 1, 2, 0], [0, 1, 2, 3]][Math.min(n, COVER_TILES) - 1];
}

/** The largest average difference, of 255, between two prints of one picture. */
const SAME_MEAN = 5;
/** The largest difference, of 255, in any ONE cell between two prints of one picture. */
const SAME_CELL = 32;

/**
 * Whether two prints (`tilePrint`, lib/community/cover-compose.ts: 32 x 32 RGB, so
 * one cell is 22 px of a tile) are one picture. BOTH limits must hold. The average alone
 * calls two mostly black covers with different words the same; the largest cell
 * sees the words. Measured 2026-12-02 on 490 real covers: one picture behind two
 * links had an average of at most 0.86 and a largest cell of at most 5; the
 * nearest two DIFFERENT pictures had a largest cell of 75. One file re-encoded
 * at 300 px or more had at most 4.98 and 24. In doubt they are different: a
 * repeat nobody caught is what the cover did before, a picture left out is not.
 */
export function samePicture(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (!a.length || a.length !== b.length) return false;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > SAME_CELL) return false;
    sum += d;
  }
  return sum / a.length <= SAME_MEAN;
}

/** A tile and its print, or why there is none (`fitImage`, lib/community/cover.ts). */
export type LoadedTile<T> = { tile: T; print: ArrayLike<number> } | 'unusable' | 'transient';

/**
 * Up to four different tiles, in playlist order, and whether the cover must not
 * be kept long. Tiles are loaded one after another (memory).
 *
 * `failed` only for what a better minute would change: a song nobody could be
 * asked about, a transient miss, or the clock. All of them only up to the fourth
 * picture: a miss after it changed nothing. A dead tile, and the song and image
 * caps, give the same cover next time, so they do not mark it.
 */
export async function pickCoverTiles<S, T>(songs: readonly S[], io: {
  /** Each song's picture link: null = it has none, undefined = Podcast Index could not be asked. */
  artOf: (songs: readonly S[]) => Promise<readonly (string | null | undefined)[]>;
  /** A host that closed is not asked at all. */
  closed: (url: string) => boolean;
  load: (url: string) => Promise<LoadedTile<T>>;
  now: () => number;
}): Promise<{ tiles: T[]; failed: boolean }> {
  const started = io.now();
  const tried = new Set<string>();
  const kept: { tile: T; print: ArrayLike<number> }[] = [];
  let failed = false;
  let images = 0;
  let asked = 0;

  rounds: for (const size of COVER_ROUNDS) {
    const round = songs.slice(asked, asked + size);
    if (!round.length) break;
    if (io.now() - started >= COVER_BUDGET_MS) { failed = true; break; }
    asked += round.length;
    let art: readonly (string | null | undefined)[];
    try {
      art = await io.artOf(round);
    } catch {
      failed = true;
      break;
    }
    for (const url of art) {
      if (url === undefined) { failed = true; continue; }
      if (!isNewLink(url, tried, io.closed)) continue;
      if (images >= COVER_MAX_IMAGES) break rounds;
      if (io.now() - started >= COVER_BUDGET_MS) { failed = true; break rounds; }
      images++;
      const got = await io.load(url);
      if (got === 'transient') { failed = true; continue; }
      if (got === 'unusable') continue;
      if (kept.some((k) => samePicture(k.print, got.print))) continue;
      kept.push(got);
      if (kept.length === COVER_TILES) break rounds;
    }
    // Nobody could be asked about the whole round: Podcast Index is down, and
    // the next round would say the same.
    if (art.every((u) => u === undefined)) break;
  }
  return { tiles: kept.map((k) => k.tile), failed };
}
