// The rules of a clip BOOKMARK: "if you hear something that you might want to clip later, you
// just hit a button in the app and then come back and make the clip when you have time" (Chad,
// 2026-12-29). docs/ui.md, "Bookmarks for a clip". Alpha only, and on this device only while the
// person has not turned "Sync my bookmarks" on (the end of this file).
//
// Import-free: `check:clips` and `check:bookmarksync` load it, and `lib/storage.ts` takes a value import from it.

/** At this many a new one is refused, never an old one dropped: each is a person's own choice. */
export const BOOKMARK_CAP = 200;
/** Removed ones that are remembered (their id and the time), so a sync removes them elsewhere. */
export const BOOKMARK_GONE_CAP = 500;
/** A second tap this close to a bookmark of the episode is the same tap. */
export const BOOKMARK_SAME_SEC = 2;
/** People tap AFTER they heard it, so a clip opens with this much before the bookmark. */
export const BOOKMARK_BEFORE_SEC = 60;

export interface ClipBookmark {
  /** Made once, never reused. */
  id: string;
  /** Unix ms: when it was made. */
  at: number;
  /** Unix ms: when a removal of it was taken back. */
  back?: number;
  /** Seconds into the file that played. */
  t: number;
  feedGuid: string;
  itemGuid: string;
  feedId?: number;
  itemId?: number;
  /** The file. Not there on a bookmark that came from another device: the feed says it. */
  enclosureUrl?: string;
  /** The length of the file as the player had it: another length later means another file. */
  durationSec?: number;
  episodeTitle: string;
  showTitle: string;
  image?: string;
  showImage?: string;
  /** The picture was on: the file that the time belongs to (`ClipVideo`, ./clip-rules). No
   *  address on one from another device. */
  video?: { file: 'main' | 'alternate'; url?: string; type?: string };
}
/** What is left of a removed one. */
export interface GoneBookmark { id: string; gone: number }
export interface BookmarkStore { marks: ClipBookmark[]; gone: GoneBookmark[] }

export const noBookmarks = (): BookmarkStore => ({ marks: [], gone: [] });

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const id = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined);
const web = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  try { return /^https?:$/.test(new URL(v).protocol) ? v : undefined; } catch { return undefined; }
};

/** One bookmark as it may be kept, or null. The disk is not to be trusted with an address. */
export function readBookmark(v: unknown): ClipBookmark | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const enclosureUrl = web(o.enclosureUrl);
  const guids = [o.id, o.feedGuid, o.itemGuid].every((g) => typeof g === 'string' && g);
  // No address is one from another device. A bad one is a broken row.
  if (!guids || !time(o.t) || !time(o.at) || (o.enclosureUrl !== undefined && !enclosureUrl)) return null;
  const out: ClipBookmark = {
    id: o.id as string, at: Math.floor(o.at), t: Math.floor(o.t), feedGuid: o.feedGuid as string, itemGuid: o.itemGuid as string,
    episodeTitle: text(o.episodeTitle, 300), showTitle: text(o.showTitle, 300),
  };
  const feedId = id(o.feedId), itemId = id(o.itemId), image = web(o.image), showImage = web(o.showImage);
  if (enclosureUrl) out.enclosureUrl = enclosureUrl;
  if (feedId) out.feedId = feedId;
  if (itemId) out.itemId = itemId;
  if (image) out.image = image;
  if (showImage) out.showImage = showImage;
  if (time(o.back)) out.back = Math.floor(o.back);
  if (time(o.durationSec) && o.durationSec > 0) out.durationSec = o.durationSec;
  const video = o.video as Record<string, unknown> | undefined;
  const url = web(video?.url);
  if (video && (url || video.url === undefined) && (video.file === 'main' || video.file === 'alternate')) {
    out.video = { file: video.file, ...(url ? { url } : {}), ...(typeof video.type === 'string' ? { type: video.type } : {}) };
  }
  return out;
}

export function readBookmarks(v: unknown): BookmarkStore {
  if (!v || typeof v !== 'object') return noBookmarks();
  const o = v as Record<string, unknown>;
  return {
    marks: (Array.isArray(o.marks) ? o.marks : []).flatMap((m) => readBookmark(m) ?? []),
    gone: (Array.isArray(o.gone) ? o.gone : []).flatMap((g: Partial<GoneBookmark> | null) => (typeof g?.id === 'string' && time(g.gone) ? [{ id: g.id, gone: Math.floor(g.gone) }] : [])),
  };
}

/** Newest first. `same`: the bookmark that this tap repeats. */
export function addBookmark(s: BookmarkStore, b: ClipBookmark): { store: BookmarkStore; mark: ClipBookmark; result: 'added' | 'same' | 'full' } {
  const same = s.marks.find((m) => m.feedGuid === b.feedGuid && m.itemGuid === b.itemGuid
    && m.video?.file === b.video?.file && Math.abs(m.t - b.t) <= BOOKMARK_SAME_SEC);
  if (same) return { store: s, mark: same, result: 'same' };
  if (s.marks.length >= BOOKMARK_CAP) return { store: s, mark: b, result: 'full' };
  return { store: { ...s, marks: [b, ...s.marks] }, mark: b, result: 'added' };
}

export function removeBookmark(s: BookmarkStore, markId: string, now: number): BookmarkStore {
  const was = s.marks.find((m) => m.id === markId);
  if (!was) return s;
  // After the making of it, also when the clock of this device is behind the other one's.
  const gone = Math.max(now, was.at + 1, (was.back ?? 0) + 1);
  return {
    marks: s.marks.filter((m) => m.id !== markId),
    gone: [{ id: markId, gone }, ...s.gone.filter((g) => g.id !== markId)].slice(0, BOOKMARK_GONE_CAP),
  };
}

/** UNDO of a removal: the same bookmark in its old place. */
export function putBackBookmark(s: BookmarkStore, b: ClipBookmark, now: number): BookmarkStore {
  if (s.marks.some((m) => m.id === b.id)) return s;
  return {
    marks: [...s.marks, { ...b, back: Math.max(now, (s.gone.find((g) => g.id === b.id)?.gone ?? 0) + 1) }].sort((x, y) => y.at - x.at),
    gone: s.gone.filter((g) => g.id !== b.id),
  };
}

/** The video file of a bookmark, where its address is known. */
export function bookmarkVideo(b: ClipBookmark): { file: 'main' | 'alternate'; url: string; type?: string } | undefined {
  return b.video?.url ? { ...b.video, url: b.video.url } : undefined;
}

/** START and END of a clip that is made from a bookmark. One at the very start gets the first seconds. */
export function bookmarkRange(t: number): { start: number; end: number } {
  const end = Math.floor(t);
  return end < 1 ? { start: 0, end: 30 } : { start: Math.max(0, end - BOOKMARK_BEFORE_SEC), end };
}

/** The file is not the one that was bookmarked (ads were put in or taken out). */
export const bookmarkMoved = (was: number | undefined, now: number | null): boolean => !!was && !!now && Math.abs(was - now) > 2;

// --- "Sync my bookmarks" (alpha only) ---------------------------------------------------------
// What the private list on Nostr says, and how two devices' lists become one: `npm run
// check:bookmarksync` runs these functions. The relays and the signer: lib/nostr/bookmark-list.ts;
// when: lib/bookmark-sync-run.ts; the design: docs/nostr.md, "Clip bookmarks on your other devices".
//
// ONE RULE DECIDES EACH BOOKMARK: its last act wins, by time. It is there when it was made (or
// put back) after it was removed. So a list is never "newer" as a whole, and two devices that
// changed it at the same time both keep their change. A wrong clock needs no rule: each act gets
// a time after the one that it undoes (`removeBookmark`, `putBackBookmark`).
//
// THE SAME BOOKMARKS MUST COMPARE AS THE SAME ON EACH DEVICE (`sameBookmarks`), or two devices
// send to each other without end.
/** The most that a remote signer can sign (`PRIVATE_PLAINTEXT_WARN`, lib/nostr/favorites-list.ts
 *  says why): one byte more, and NIP-44 pads it past what one NIP-46 request holds. Counted as
 *  `escapeJsonForAmber` sends it. */
export const SYNC_MAX_BYTES = 40_960;
/** The most rows that are read from a note: it can be older or odder than this app. */
export const SYNC_READ_CAP = 400;
/** A removal is told this long, and again to a device that was away for longer and still has it. */
export const SYNC_GONE_MS = 180 * 86_400_000;
export const SYNC_GONE_CAP = 150;
/** A full list lets the oldest removals go, down to this many. */
const SYNC_GONE_MIN = 50;
const TITLE = 120;

/** A `?` goes out as `\u003f`. */
const bytes = (s: string) => new TextEncoder().encode(s).length + 5 * (s.split('?').length - 1);
/** What a reader takes (`readBookmarkNote`). A row that it would drop does not go out, or it would
 *  go out for ever. */
const MAX = { id: 64, feed: 200, item: 2000 };
const when = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const fits = (b: ClipBookmark) => when(b.at) && (b.back === undefined || when(b.back)) && b.id.length <= MAX.id && b.feedGuid.length <= MAX.feed && b.itemGuid.length <= MAX.item;
const last = (b: ClipBookmark) => Math.max(b.at, b.back ?? 0);

/** Both lists as one. `mine` keeps what only this device knows of a row (its file, its cover).
 *  `now`, for a list from Nostr: an old removal of a row that is in it happens again now. The
 *  device that sent the row was away for so long that nobody told it any more, and with its old
 *  date the next device that writes would leave it out again, before the first one has read it. */
export function mergeBookmarks(mine: BookmarkStore, theirs: BookmarkStore, now = 0): BookmarkStore {
  const gone = new Map<string, number>();
  for (const g of [...mine.gone, ...theirs.gone]) gone.set(g.id, Math.max(gone.get(g.id) ?? 0, g.gone));
  const marks = new Map<string, ClipBookmark>();
  for (const b of [...mine.marks, ...theirs.marks]) {
    const had = marks.get(b.id);
    const back = Math.max(had?.back ?? 0, b.back ?? 0);
    marks.set(b.id, had ? {
      ...had, ...(back ? { back } : {}), episodeTitle: had.episodeTitle || b.episodeTitle, showTitle: had.showTitle || b.showTitle,
    } : b);
  }
  const alive = (b: ClipBookmark) => last(b) > (gone.get(b.id) ?? 0);
  for (const b of theirs.marks) if (!alive(marks.get(b.id)!) && now - gone.get(b.id)! > 86_400_000) gone.set(b.id, now);
  const there = [...marks.values()].filter(alive).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  const ids = new Set(there.map((b) => b.id));
  return { marks: there, gone: [...gone].filter(([id]) => !ids.has(id)).map(([id, at]) => ({ id, gone: at })).sort(byGone).slice(0, SYNC_READ_CAP * 2) };
}
const byGone = (a: GoneBookmark, b: GoneBookmark) => b.gone - a.gone || (a.id < b.id ? -1 : 1);

/** The note's rows with no title in them, for the bookmarks that may leave (`goes`). They depend
 *  on the bookmarks alone, so two devices with the same ones have the same rows. */
function noteRows(s: BookmarkStore, goes: (b: ClipBookmark) => boolean) {
  const rows = s.marks.filter((b) => fits(b) && goes(b)).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)).slice(0, SYNC_READ_CAP);
  const feeds = [...new Set(rows.map((b) => b.feedGuid))];
  const shows = feeds.map((g) => [g, '']);
  const marks = rows.map((b) => [
    b.id, b.at, b.back ?? 0, Math.floor(b.t), feeds.indexOf(b.feedGuid), b.itemGuid, Math.round(b.durationSec ?? 0), b.video?.file ?? '', '',
  ]);
  return { rows, shows, marks };
}

/**
 * The text of the note. NO ADDRESS IS IN IT, of a file or of a picture: a private feed's address
 * opens the feed. The ids are what every device finds the episode by. `goes`: may this one leave
 * the device? Titles go in while there is room, the newest first: another device can ask for the
 * rest by the ids. `theirs`: the list that this one replaces. The removal of a row in it is always
 * told, however old: the device that sent the row does not know of it, and would send it again.
 * Null: too big, also without titles.
 */
export function bookmarkNoteText(s: BookmarkStore, goes: (b: ClipBookmark) => boolean, now: number, app: string, theirs: BookmarkStore | null): string | null {
  const { rows, shows, marks } = noteRows(s, goes);
  const there = new Set(theirs?.marks.map((b) => b.id));
  const all = [...s.gone].sort(byGone);
  const must = all.filter((g) => there.has(g.id));
  const more = all.filter((g) => !there.has(g.id) && now - g.gone < SYNC_GONE_MS);
  const gone = [...must, ...more.slice(0, Math.max(0, SYNC_GONE_CAP - must.length))].map((g) => [g.id, g.gone]);
  // 200 is room for the frame around them and the name of the app.
  const bare = () => bytes(JSON.stringify([shows, marks, gone])) + 200;
  while (bare() > SYNC_MAX_BYTES && gone.length > Math.max(SYNC_GONE_MIN, must.length)) gone.pop();
  let size = bare();
  if (size > SYNC_MAX_BYTES) return null;
  const add = (row: unknown[], at: number, title: string) => {
    const t = title.slice(0, TITLE);
    const cost = row[at] ? 0 : bytes(JSON.stringify(t));
    if (cost && size + cost <= SYNC_MAX_BYTES) { row[at] = t; size += cost; }
  };
  rows.forEach((b, i) => { add(marks[i], 8, b.episodeTitle); add(shows[marks[i][4] as number], 1, b.showTitle); });
  return JSON.stringify({ v: 1, app, shows, marks, gone });
}

/** Do both lists have the same bookmarks? The titles and the removals do not count: how many of
 *  them fit differs between devices, and they would send to each other without end. A removal that
 *  matters took a row out, and that shows here. */
export function sameBookmarks(a: BookmarkStore, b: BookmarkStore, goes: (b: ClipBookmark) => boolean): boolean {
  const facts = (s: BookmarkStore, f: typeof goes) => { const { shows, marks } = noteRows(s, f); return JSON.stringify([shows, marks]); };
  return facts(a, goes) === facts(b, () => true);
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** What a note says. Null: this app cannot read it (a later version wrote it, or it is no list),
 *  so nothing may go over it. */
export function readBookmarkNote(text: string): BookmarkStore | null {
  let v: Record<string, unknown> | null;
  try { v = JSON.parse(text) as Record<string, unknown> | null; } catch { return null; }
  if (!v || typeof v !== 'object' || v.v !== 1 || !Array.isArray(v.shows) || !Array.isArray(v.marks) || !Array.isArray(v.gone)) return null;
  const shows = v.shows as unknown[];
  const marks = v.marks.slice(0, SYNC_READ_CAP).flatMap((m: unknown): ClipBookmark[] => {
    if (!Array.isArray(m)) return [];
    const [id0, at0, back0, t0, show0, item0, d0, file, title] = m as unknown[];
    const show = typeof show0 === 'number' && Array.isArray(shows[show0]) ? shows[show0] as unknown[] : [];
    const id = str(id0, MAX.id), feedGuid = str(show[0], MAX.feed), itemGuid = str(item0, MAX.item), at = when(at0) ? at0 : null, t = time(t0) ? t0 : null;
    if (!id || !feedGuid || !itemGuid || at === null || t === null) return [];
    const back = when(back0) ? back0 : 0, d = time(d0) ? d0 : 0;
    return [{
      id, at, t: Math.floor(t), feedGuid, itemGuid, episodeTitle: str(title, 300) ?? '', showTitle: str(show[1], 300) ?? '',
      ...(back ? { back } : {}), ...(d ? { durationSec: d } : {}), ...(file === 'main' || file === 'alternate' ? { video: { file } } : {}),
    }];
  });
  const gone = v.gone.slice(0, SYNC_READ_CAP * 2).flatMap((g: unknown): GoneBookmark[] => {
    const id = Array.isArray(g) ? str(g[0], MAX.id) : null, at = Array.isArray(g) && when(g[1]) ? g[1] : null;
    return id && at ? [{ id, gone: at }] : [];
  });
  return { marks, gone };
}
