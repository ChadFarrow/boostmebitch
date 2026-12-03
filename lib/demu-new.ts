// When an album on /demu last had something NEW: the album itself, or a track.
//
// Chad, 2026-12-03: "if an album adds a track it should be at the top. anything new
// needs to be at the top." The date an artist writes on a song cannot say that: Right
// Said Fred's "Singles" came on 2 December with a song dated 10 April.
//
// Podcast Index gives no "added" date either. An item's `dateCrawled` is the last time
// its feed was READ: Strange Love's seven tracks all carry the minute of one edit. But
// an item's `id` is handed out once, when PI first stores the track, it only ever
// grows, and an edit keeps it. So the id is a clock. Three daily podcasts, whose
// episodes PI stores within minutes of their release, say which id was handed out when
// (`demuClock`). Measured 2026-12-03 against 11 other feeds: typical error 5 minutes,
// worst 2.7 hours, never out of order since February 2024.
//
// **A new row is not a new track.** PI keeps the old row when an artist changes a
// track's guid or uploads it again, so "Live at Rockpile" has 15 rows for 8 tracks. Rows
// of one album that share a guid, the audio address or the title are ONE track, dated by
// its first row (`tracksOf`).
//
// **The dates come from Podcast Index on every rebuild**, so an empty or lost store
// moves nothing. What PI cannot say is remembered (`DemuKnown`, in the saved copy): a
// track whose rows PI deleted and that came back, and an album PI knew before it
// qualified for the list. The memory only ever makes a date EARLIER, with one exception
// (`listed`). Lost memory costs that one protection and no more.
//
// **Not read is not "nothing new":** an album whose tracks could not be read keeps the
// date it has.
//
// IMPORT-FREE, not even `import type`: `npm run check:demunew` loads this file under
// plain Node (`scripts/import-free.mjs`).

/** One row of PI's `/episodes/byfeedid`: the fields this file reads. */
export interface DemuTrackRow {
  id: number;
  feedId: number;
  guid?: string;
  title?: string;
  enclosureUrl?: string;
  datePublished?: number;
  dateCrawled?: number;
}

/** An item id and the second PI handed it out. */
export type DemuClockPoint = readonly [id: number, sec: number];

/** The Daily, The Intelligence, Today, Explained: daily, and PI stores them at once. */
export const DEMU_CLOCK_FEEDS: readonly number[] = [743229, 743611, 7290804];
/** Rows read for the clock: about seven months. Older ids fall on the table. */
export const DEMU_CLOCK_ROWS = 600;

/** One point a week, read from The Daily on 2026-12-03, for when the live rows no longer reach back here. */
const CLOCK_TABLE: readonly DemuClockPoint[] = [
  [61332012055, 1791280080], [61667039106, 1791884820], [62005400139, 1792489620],
  [62341111223, 1793094960], [62679349346, 1793702820], [63008935680, 1794308220],
  [63340165233, 1794912900], [63664978332, 1795517220], [63998120133, 1796125020],
];

const HOUR = 3600;
const DAY = 24 * HOUR;
/** A row stored this soon after its release tells the time; a later one may be a re-upload. */
const CLOCK_ROW_MAX_LAG = 6 * HOUR;
/** A clock whose newest point is older than this has stopped. */
const CLOCK_MAX_AGE = 7 * DAY;
/** Tracks this close to the newest one count with it ("2 new tracks"); an album this young is "new" as a whole. */
export const DEMU_NEW_SPAN = 7 * DAY;
/** More newcomers than this in one rebuild is a rule that changed or a memory that was lost, not music. */
const MAX_LISTED_AT_ONCE = 5;
/** An album with more tracks than this is dated, but its tracks are not remembered (Crem Road, 578 and more). */
const MAX_REMEMBERED_TRACKS = 400;
/** Names kept per album (three a track), and in all: the saved copy must stay under Runtime Cache's 2 MB. */
const MAX_NAMES = 3 * MAX_REMEMBERED_TRACKS;
const MAX_NAMES_IN_ALL = 40_000;
const MAX_REMEMBERED_ALBUMS = 1500;
/** An album that left the list is remembered this long, in case it comes back. */
const REMEMBER_FOR = 400 * DAY;

/** What is remembered of one album. */
export interface DemuKnown {
  /** When it joined the list, for an album PI knew before; 0 for every other album. */
  listed: number;
  /** When it was last on the list. */
  seen: number;
  /** Track key -> when that track was first seen. */
  tracks: ReadonlyMap<string, number>;
}

/**
 * Clock rows -> points, or `[]` when the clock cannot be trusted: no rows, or the
 * newest point is a week old. The caller then keeps every date it has.
 */
export function demuClock(rows: readonly DemuTrackRow[], nowSec: number): DemuClockPoint[] {
  const live: DemuClockPoint[] = [];
  for (const r of rows) {
    const at = Number(r?.dateCrawled);
    const lag = at - Number(r?.datePublished);
    if (Number.isFinite(r?.id) && lag >= 0 && lag <= CLOCK_ROW_MAX_LAG && at <= nowSec + HOUR) live.push([r.id, at]);
  }
  const all = [...CLOCK_TABLE, ...live].sort((a, b) => a[0] - b[0]);
  // A row PI stored again has a late id and an early date, or the reverse. Walking down
  // from the newest, a point later than one above it is dropped.
  const out: DemuClockPoint[] = [];
  let min = Infinity;
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i][1] > min) continue;
    min = all[i][1];
    out.push(all[i]);
  }
  out.reverse();
  // The live rows only: a point of the table says nothing about whether the clock still runs.
  if (!live.some((p) => nowSec - p[1] <= CLOCK_MAX_AGE)) return [];
  return out;
}

/**
 * When PI first stored this row. Before the first point: that point's time (it is then
 * older than anything the page dates this way). After the last one, a few days at most:
 * the time of the last read, which for a row that new is when it came.
 */
export function demuRowTime(clock: readonly DemuClockPoint[], row: DemuTrackRow, nowSec: number): number {
  const first = clock[0];
  const last = clock[clock.length - 1];
  if (row.id <= first[0]) return first[1];
  if (row.id >= last[0]) {
    const at = Number(row.dateCrawled);
    return Math.min(nowSec, Number.isFinite(at) ? Math.max(last[1], at) : last[1]);
  }
  let lo = 0;
  let hi = clock.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (clock[mid][0] <= row.id) lo = mid;
    else hi = mid;
  }
  const [idA, atA] = clock[lo];
  const [idB, atB] = clock[hi];
  return Math.round(atA + ((row.id - idA) * (atB - atA)) / (idB - idA));
}

/** FNV-1a, 32 bits: a short name for a text, compared only within one album. */
function short(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** The names of a track: its guid, its audio, its title. Two rows that share one are one track. */
function trackKeys(row: DemuTrackRow, titleKey: (title: string) => string): string[] {
  const guid = typeof row.guid === 'string' ? row.guid.trim() : '';
  const audio = typeof row.enclosureUrl === 'string' ? row.enclosureUrl.trim() : '';
  const title = typeof row.title === 'string' ? titleKey(row.title) : '';
  return [guid && `g${short(guid)}`, audio && `a${short(audio)}`, title && `t${short(title)}`].filter(Boolean);
}

/**
 * An album's own rows as tracks: each a set of names and the time of its first row. The
 * rows of other records (`others`) only make a time EARLIER: they add no track and join no
 * two, because anyone can publish a feed with this album's guid.
 */
function tracksOf(
  own: readonly DemuTrackRow[],
  others: readonly DemuTrackRow[],
  timeOf: (row: DemuTrackRow) => number,
  titleKey: (title: string) => string,
): { keys: string[]; at: number }[] {
  const group = own.map((_, i) => i);
  // A loop, not a recursion: a feed's author chooses how long a chain of rows is.
  const find = (i: number): number => {
    while (group[i] !== i) i = group[i] = group[group[i]];
    return i;
  };
  const byKey = new Map<string, number>();
  const keysOf = own.map((r) => trackKeys(r, titleKey));
  keysOf.forEach((keys, i) => {
    for (const k of keys) {
      const j = byKey.get(k);
      if (j === undefined) byKey.set(k, i);
      else group[find(i)] = find(j);
    }
  });
  const earlier = new Map<string, number>();
  for (const r of others) {
    const at = timeOf(r);
    for (const k of trackKeys(r, titleKey)) earlier.set(k, Math.min(at, earlier.get(k) ?? Infinity));
  }
  const out = new Map<number, { keys: Set<string>; at: number }>();
  own.forEach((r, i) => {
    const g = find(i);
    let held = out.get(g);
    if (!held) out.set(g, (held = { keys: new Set(), at: Infinity }));
    held.at = Math.min(held.at, timeOf(r));
    for (const k of keysOf[i]) {
      held.keys.add(k);
      held.at = Math.min(held.at, earlier.get(k) ?? Infinity);
    }
  });
  return [...out.values()].map((t) => ({ keys: [...t.keys], at: t.at }));
}

/** An album's older records read at most, and all of them: their number is in the hands of feed authors. */
const MAX_OLDER_EACH = 3;
const MAX_OLDER = 60;

/**
 * Album id -> the ids of its OLDER records: the same guid at another address that Podcast
 * Index had BEFORE the listed one (a lower id). So a feed somebody publishes later with a
 * listed album's guid is never one. The oldest first, a few an album; the rest are left
 * out, not the album. 11 in all on 2026-12-03.
 */
export function demuOlderRecords(
  albums: readonly { id: number; podcastGuid?: string }[],
  rows: readonly { id?: unknown; podcastGuid?: unknown }[],
): Map<number, number[]> {
  const byGuid = new Map<string, number>();
  for (const a of albums) if (a.podcastGuid) byGuid.set(a.podcastGuid.toLowerCase(), a.id);
  const out = new Map<number, number[]>();
  let left = MAX_OLDER;
  const sorted = rows
    .filter((r): r is { id: number; podcastGuid: string } => typeof r?.id === 'number' && typeof r.podcastGuid === 'string')
    .sort((a, b) => a.id - b.id);
  for (const r of sorted) {
    const album = byGuid.get(r.podcastGuid.toLowerCase());
    if (album === undefined || r.id >= album || left <= 0) continue;
    const list = out.get(album) ?? [];
    if (list.length >= MAX_OLDER_EACH || list.includes(r.id)) continue;
    out.set(album, [...list, r.id]);
    left -= 1;
  }
  return out;
}

/** The name an album is remembered by: its guid, else its PI id. The same name as a red X's. */
export function demuKnownKey(a: { id: number; podcastGuid?: string }): string {
  return a.podcastGuid?.trim().toLowerCase().slice(0, 100) || `id:${a.id}`;
}

interface Dated {
  id: number;
  podcastGuid?: string;
  /** Unix seconds: when the album, or its newest track, was first seen. */
  seenAt?: number;
  /** How many tracks came then; absent when the whole album is new. */
  newTracks?: number;
}

function undated<A extends Dated>(album: A): A {
  const out = { ...album };
  delete out.seenAt;
  delete out.newTracks;
  return out;
}

/** The album with the date in hand, or the day it joined the list when that is later. */
function inHand<A extends Dated>(album: A, hand: { seenAt?: number; newTracks?: number } | undefined, listed = 0): A {
  const out = undated(album);
  const at = Math.max(listed, hand?.seenAt ?? 0);
  if (at) out.seenAt = at;
  if (hand?.newTracks && at > listed) out.newTracks = hand.newTracks;
  return out;
}

/** Every album with the date it has, for a refresh that could not date them: the list still goes out. */
export function demuDatesInHand<A extends Dated>(
  albums: readonly A[],
  before: ReadonlyMap<string, { seenAt?: number; newTracks?: number }>,
): A[] {
  return albums.map((a) => inHand(a, before.get(demuKnownKey(a))));
}

/**
 * Dates every album, and returns what to remember.
 *
 * `rows`: album id -> the rows of the album, of every older record of the same album (its
 * guid on another address) and of the copies it replaced. No entry: not read.
 * `clock`: `[]` when it could not be read; then nothing is dated and nothing moves.
 * `before`: the dates in hand, by `demuKnownKey`.
 *
 * An album that is NEW TO THE LIST, though PI knew its tracks before (it added a value
 * block, say), is dated now. Only with a memory to compare with, and only for a few at
 * once: a rule that changed lets in many, and those keep the date of their tracks.
 */
export function demuNewness<A extends Dated>(input: {
  albums: readonly A[];
  rows: ReadonlyMap<number, readonly DemuTrackRow[]>;
  clock: readonly DemuClockPoint[];
  known: ReadonlyMap<string, DemuKnown>;
  before: ReadonlyMap<string, { seenAt?: number; newTracks?: number }>;
  nowSec: number;
  titleKey: (title: string) => string;
}): { albums: A[]; known: Map<string, DemuKnown> } {
  const { clock, nowSec, titleKey, before } = input;
  const known = new Map(input.known);
  const listedNow = new Set(input.albums.map(demuKnownKey));
  const timeOf = (r: DemuTrackRow) => demuRowTime(clock, r, nowSec);

  const work = input.albums.map((album) => {
    const key = demuKnownKey(album);
    const rows = clock.length ? input.rows.get(album.id) : undefined;
    const tracks = rows && tracksOf(
      rows.filter((r) => r.feedId === album.id), rows.filter((r) => r.feedId !== album.id), timeOf, titleKey,
    );
    let mine = known.get(key);
    // The same audio under a name that left the list: the feed moved and took a new guid or id.
    // Also for one the new-feed check added since the last rebuild: that check reads no tracks.
    if (!mine && tracks?.length) {
      const audio = tracks.map((t) => t.keys.filter((k) => k[0] === 'a'));
      const old = audio.every((ks) => ks.length)
        ? [...known].find(([k, v]) => !listedNow.has(k) && audio.every((ks) => ks.some((a) => v.tracks.has(a))))
        : undefined;
      // Copied, not taken: somebody else's feed may use the same files.
      if (old) mine = old[1];
    }
    for (const t of tracks ?? []) {
      for (const k of t.keys) t.at = Math.min(t.at, mine?.tracks.get(k) ?? Infinity);
    }
    return { album, key, tracks, mine, newcomer: input.known.size > 0 && !mine && !before.has(key) };
  });

  const newestOf = (tracks: readonly { at: number }[]) => tracks.reduce((m, t) => Math.max(m, t.at), 0);
  // PI just stored it: its tracks say so themselves. The others were known to PI and not to the list.
  // One whose tracks could not be read may be a feed that moved, so it is not called new.
  const late = work.filter((w) => w.newcomer && w.tracks && newestOf(w.tracks) <= nowSec - DAY);
  const datedNow = new Set(late.length <= MAX_LISTED_AT_ONCE ? late.map((w) => w.key) : []);

  const albums = work.map(({ album, key, tracks, mine }) => {
    const listed = datedNow.has(key) ? nowSec : mine?.listed ?? 0;
    const remembered = new Map(mine?.tracks ?? []);
    if (tracks && tracks.length <= MAX_REMEMBERED_TRACKS) {
      for (const t of tracks) {
        for (const k of t.keys) {
          const at = Math.min(t.at, remembered.get(k) ?? Infinity);
          // Written last, so the names dropped below are those the album no longer uses.
          remembered.delete(k);
          remembered.set(k, at);
        }
      }
    }
    for (const k of remembered.keys()) {
      if (remembered.size <= MAX_NAMES) break;
      remembered.delete(k);
    }
    known.set(key, { listed, seen: nowSec, tracks: remembered });

    if (!tracks?.length) return inHand(album, before.get(key), listed);
    const rest = undated(album);
    const newest = newestOf(tracks);
    rest.seenAt = Math.max(newest, listed);
    const oldest = tracks.reduce((m, t) => Math.min(m, t.at), Infinity);
    if (newest >= listed && oldest < newest - DEMU_NEW_SPAN) {
      rest.newTracks = tracks.filter((t) => t.at >= newest - DEMU_NEW_SPAN).length;
    }
    return rest;
  });

  for (const [k, v] of known) if (nowSec - v.seen > REMEMBER_FOR) known.delete(k);
  if (known.size > MAX_REMEMBERED_ALBUMS) {
    const oldestFirst = [...known].sort((a, b) => a[1].seen - b[1].seen);
    for (const [k] of oldestFirst.slice(0, known.size - MAX_REMEMBERED_ALBUMS)) known.delete(k);
  }
  // The album with the most names first, so a feed that keeps renaming its tracks loses its own memory.
  let names = [...known.values()].reduce((n, v) => n + v.tracks.size, 0);
  if (names > MAX_NAMES_IN_ALL) {
    for (const [k, v] of [...known].sort((a, b) => b[1].tracks.size - a[1].tracks.size)) {
      if (names <= MAX_NAMES_IN_ALL) break;
      names -= v.tracks.size;
      known.set(k, { ...v, tracks: new Map() });
    }
  }
  return { albums, known };
}

/** The memory as it is stored: `[key, listed, seen, [trackKey, sec, ...]]`, short because there are ~4,000 tracks. */
export function demuKnownOut(known: ReadonlyMap<string, DemuKnown>): unknown[] {
  return [...known].map(([key, k]) => [key, k.listed, k.seen, [...k.tracks].flat()]);
}

/** A stored memory, or `null` for anything this code did not write whole. No memory at all (`undefined`) is an empty one. */
export function demuKnownIn(raw: unknown): Map<string, DemuKnown> | null {
  if (raw === undefined) return new Map();
  if (!Array.isArray(raw)) return null;
  const isSec = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const out = new Map<string, DemuKnown>();
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== 4) return null;
    const [key, listed, seen, flat] = row as unknown[];
    if (typeof key !== 'string' || !isSec(listed) || !isSec(seen) || !Array.isArray(flat) || flat.length % 2) return null;
    const tracks = new Map<string, number>();
    for (let i = 0; i < flat.length; i += 2) {
      const at = flat[i + 1];
      if (typeof flat[i] !== 'string' || !isSec(at)) return null;
      tracks.set(flat[i] as string, at);
    }
    out.set(key, { listed, seen, tracks });
  }
  return out;
}
