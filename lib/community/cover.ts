import sharp from 'sharp';
import { batchEpisodes, episodeKey } from '../pi-batch';
import { closedService } from '../moved-feeds';
import { MAX_ART_PIXELS } from '../util';
import { fetchImageBytes } from './checks';
import { COVER_BG, COVER_JPEG, COVER_SIZE, composeCover, tilePrint } from './cover-compose';
import { COVER_TILES, coverSpots, pickCoverTiles, type LoadedTile } from './cover-pick';
import type { PlaylistSong } from './rules';

// SERVER-ONLY. The 1400 x 1400 JPEG cover of a community playlist.

export interface CoverResult {
  jpg: Buffer;
  /** `art` the listener's link; `grid` the songs' first four different pictures; `song` one song's art; `note` the plain canvas. */
  source: 'art' | 'grid' | 'song' | 'note';
  /** True when a failure (a fetch or Podcast Index) caused a fallback: do not cache it long. */
  failed: boolean;
}

/** A cover link re-encoded as 1400 x 1400 JPEG, or null when it cannot be read. */
async function coverFromArtUrl(url: string): Promise<Buffer | null> {
  try {
    const buf = await fetchImageBytes(url);
    return await sharp(buf, { limitInputPixels: MAX_ART_PIXELS })
      .resize(COVER_SIZE, COVER_SIZE, { fit: 'cover' })
      .flatten({ background: COVER_BG })
      .jpeg(COVER_JPEG)
      .toBuffer();
  } catch {
    return null;
  }
}

/**
 * A picture fitted to `size` x `size`, or why there is none. `'unusable'` is
 * PERMANENT: the file is gone (404/410) or its bytes will never decode here
 * (over the pixel limit, not an image). `'transient'` is a host's bad minute
 * (timeout, 5xx, network). Only a transient miss marks a cover `failed`, which
 * keeps it 5 minutes instead of a day: a permanent one would otherwise rebuild
 * the same cover all day long. Measured 2026-11-15 on "ChadF's favorite V4V
 * albums": its third song's cover is 8640 x 8283 (71.6 MP, over
 * MAX_ART_PIXELS), and "Christmas" has an RSS Blue song (410), so both
 * covers were held 5 minutes forever.
 */
async function fitImage(url: string, size: number, as: 'png' | 'jpeg'): Promise<Buffer | 'unusable' | 'transient'> {
  let buf: Buffer;
  try {
    buf = await fetchImageBytes(url);
  } catch (e) {
    const status = /image fetch (\d+)/.exec(e instanceof Error ? e.message : '')?.[1];
    return status === '404' || status === '410' ? 'unusable' : 'transient';
  }
  try {
    const img = sharp(buf, { limitInputPixels: MAX_ART_PIXELS })
      .resize(size, size, { fit: 'cover' })
      .flatten({ background: COVER_BG });
    return await (as === 'png' ? img.png() : img.jpeg(COVER_JPEG)).toBuffer();
  } catch {
    // The same bytes fail the same way next time: too many pixels, or not an image.
    return 'unusable';
  }
}

/** One grid tile and its print. */
async function tile(url: string): Promise<LoadedTile<Buffer>> {
  const t = await fitImage(url, COVER_SIZE / 2, 'png');
  if (typeof t === 'string') return t;
  try {
    return { tile: t, print: await tilePrint(t) };
  } catch {
    // One tile is passed over; it never takes the whole cover down.
    return 'unusable';
  }
}

/**
 * Each song's art link, from one Podcast Index batch: null when it has none,
 * undefined when Podcast Index could not be asked (an absent key).
 */
async function songArt(songs: readonly PlaylistSong[]): Promise<(string | null | undefined)[]> {
  const eps = songs.length ? await batchEpisodes([...songs]) : {};
  return songs.map((s) => {
    if (!(episodeKey(s) in eps)) return undefined;
    const e = eps[episodeKey(s)];
    return e?.image ?? e?.feedImage ?? null;
  });
}

/**
 * The 2 x 2 grid of the first four DIFFERENT pictures of the songs, in playlist
 * order (the rule, its caps and their numbers: cover-pick.ts). With fewer than
 * four, `coverSpots` repeats what there is.
 */
async function buildGridCover(songs: PlaylistSong[]): Promise<{ jpg: Buffer; anyTile: boolean; failed: boolean }> {
  const { tiles, failed } = await pickCoverTiles(songs, {
    artOf: songArt,
    // A host that CLOSED is not asked at all (`lib/moved-feeds.ts`): every file
    // there answers 410, and it is no failure of ours.
    closed: (u) => !!closedService(u),
    load: tile,
    now: Date.now,
  });
  const jpg = await composeCover(coverSpots(tiles.length).map((i) => tiles[i]));
  return { jpg, anyTile: tiles.length > 0, failed };
}

/** The listener's art link when it reads, else the grid, else the note. */
export async function buildCover(artUrl: string | null, songs: PlaylistSong[]): Promise<CoverResult> {
  let failed = false;
  if (artUrl) {
    const art = await coverFromArtUrl(artUrl);
    if (art) return { jpg: art, source: 'art', failed: false };
    failed = true;
  }
  const g = await buildGridCover(songs);
  return { jpg: g.jpg, source: g.anyTile ? 'grid' : 'note', failed: failed || g.failed };
}

/**
 * One song's art as the whole cover: the FIRST of the first four songs whose
 * art loads, at 1400 x 1400. The style v4vmusic.com uses for a playlist
 * (`coverStyleFor`). A song on a closed host, or with dead or unusable art, is
 * passed over, the same tile rules as the grid; with none left it is the plain
 * note. `failed` (5-minute cache) only for a transient miss, so a cover that
 * fell back to a LATER song because an earlier one had a bad minute corrects
 * itself.
 */
export async function buildFirstSongCover(songs: PlaylistSong[]): Promise<CoverResult> {
  let failed = false;
  let art: (string | null | undefined)[] = [];
  try {
    // The first four only, whatever the caller passes: the grid's walk is not this style's.
    art = await songArt(songs.slice(0, COVER_TILES));
  } catch {
    failed = true;
  }
  if (art.includes(undefined)) failed = true;
  for (const u of art) {
    if (!u || closedService(u)) continue;
    const img = await fitImage(u, COVER_SIZE, 'jpeg');
    if (img === 'transient') { failed = true; continue; }
    if (img === 'unusable') continue;
    return { jpg: img, source: 'song', failed };
  }
  return { jpg: await composeCover([]), source: 'note', failed };
}
