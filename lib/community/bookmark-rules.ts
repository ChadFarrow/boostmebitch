// The rules of a clip BOOKMARK: "if you hear something that you might want to clip later, you
// just hit a button in the app and then come back and make the clip when you have time" (Chad,
// 2026-12-29). docs/ui.md, "Bookmarks for a clip". On this device only, alpha only.
//
// Import-free: `check:clips` loads it, and `lib/storage.ts` takes a value import from it.

/** At this many a new one is refused, never an old one dropped: each is a person's own choice. */
export const BOOKMARK_CAP = 200;
/** Removed ones that are remembered (their id and the time), for a sync that may come. */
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
  enclosureUrl: string;
  /** The length of the file as the player had it: another length later means another file. */
  durationSec?: number;
  episodeTitle: string;
  showTitle: string;
  image?: string;
  showImage?: string;
  /** The picture was on: the file that the time belongs to (`ClipVideo`, ./clip-rules). */
  video?: { file: 'main' | 'alternate'; url: string; type?: string };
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
  if (!guids || !enclosureUrl || !time(o.t) || !time(o.at)) return null;
  const out: ClipBookmark = {
    id: o.id as string, at: o.at, t: Math.floor(o.t), feedGuid: o.feedGuid as string, itemGuid: o.itemGuid as string,
    enclosureUrl, episodeTitle: text(o.episodeTitle, 300), showTitle: text(o.showTitle, 300),
  };
  const feedId = id(o.feedId), itemId = id(o.itemId), image = web(o.image), showImage = web(o.showImage);
  if (feedId) out.feedId = feedId;
  if (itemId) out.itemId = itemId;
  if (image) out.image = image;
  if (showImage) out.showImage = showImage;
  if (time(o.back)) out.back = o.back;
  if (time(o.durationSec) && o.durationSec > 0) out.durationSec = o.durationSec;
  const video = o.video as Record<string, unknown> | undefined;
  const url = web(video?.url);
  if (video && url && (video.file === 'main' || video.file === 'alternate')) {
    out.video = { file: video.file, url, ...(typeof video.type === 'string' ? { type: video.type } : {}) };
  }
  return out;
}

export function readBookmarks(v: unknown): BookmarkStore {
  if (!v || typeof v !== 'object') return noBookmarks();
  const o = v as Record<string, unknown>;
  return {
    marks: (Array.isArray(o.marks) ? o.marks : []).flatMap((m) => readBookmark(m) ?? []),
    gone: (Array.isArray(o.gone) ? o.gone : []).flatMap((g: Partial<GoneBookmark> | null) => (typeof g?.id === 'string' && time(g.gone) ? [{ id: g.id, gone: g.gone }] : [])),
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
  if (!s.marks.some((m) => m.id === markId)) return s;
  return {
    marks: s.marks.filter((m) => m.id !== markId),
    gone: [{ id: markId, gone: now }, ...s.gone.filter((g) => g.id !== markId)].slice(0, BOOKMARK_GONE_CAP),
  };
}

/** UNDO of a removal: the same bookmark in its old place. */
export function putBackBookmark(s: BookmarkStore, b: ClipBookmark, now: number): BookmarkStore {
  if (s.marks.some((m) => m.id === b.id)) return s;
  return {
    marks: [...s.marks, { ...b, back: now }].sort((x, y) => y.at - x.at),
    gone: s.gone.filter((g) => g.id !== b.id),
  };
}

/** START and END of a clip that is made from a bookmark. One at the very start gets the first seconds. */
export function bookmarkRange(t: number): { start: number; end: number } {
  const end = Math.floor(t);
  return end < 1 ? { start: 0, end: 30 } : { start: Math.max(0, end - BOOKMARK_BEFORE_SEC), end };
}

/** The file is not the one that was bookmarked (ads were put in or taken out). */
export const bookmarkMoved = (was: number | undefined, now: number | null): boolean => !!was && !!now && Math.abs(was - now) > 2;
