// The saved copy of the /demu roster: what it must prove before it is served, and
// when the roster needs a refresh. lib/pi.ts does the reads and the writes
// (`rosterWithCopy`; lib/vercel-runtime.ts holds the store); this is the pure half.
// The New music list keeps its copy with the same code (Chad, 2026-12-22), under a key
// of its own (`NEW_MUSIC_COPY`) and with no new-feed memory (`rosterWithoutMemory`).
//
// Why there is a copy (Chad, 2026-12-02: "when i click browse demu that page take a
// little bit to load"): a deploy empties the CDN AND every server instance, so the
// first visitor after one waited for a whole rebuild. Measured that day: 4.4 to 5.4 s
// on all three sites, against 0.2 s from the CDN. The copy outlives the deploy, so that
// visitor gets the last known list at once and the refresh runs after the answer.
//
// IMPORT-FREE, not even `import type`: `npm run check:democopy` loads this file under
// plain Node (`scripts/import-free.mjs`).

/** Raise it when the shape below changes: an older copy is then not read. */
const DEMU_COPY_VERSION = 1;

/**
 * How old a copy may be and still be shown. Seven days, the time #755 already lets the
 * CDN show a stale list. Past it a visitor waits for a rebuild, as before the copy.
 */
export const DEMU_COPY_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** The largest item the Vercel Runtime Cache keeps (vercel.com/docs/runtime-cache, 2026-12-22). */
export const RUNTIME_CACHE_ITEM_MAX = 2_000_000;

/** A roster: the albums, what each one's generator says, and how fresh it is. */
export interface DemuRosterState<A extends { id: number }> {
  albums: A[];
  /** PI id -> the feed's generator text, for EVERY album. Chad's tag X's read it. */
  texts: ReadonlyMap<number, string>;
  /** When the whole list was last rebuilt. */
  builtAt: number;
  /** When Podcast Index was last asked what is new (a rebuild asks too). */
  checkedAt: number;
  /** The deploy that built it. Another deploy may carry other rules. */
  build: string;
  /**
   * The new-feed check's memory: which feeds it settled (id -> when), and how often it
   * tried the rest. It belongs to THIS list: memory that travels without its list says
   * "settled" about an album the list does not have, and nothing looks for it again.
   */
  done: ReadonlyMap<number, number>;
  tries: ReadonlyMap<number, number>;
  /**
   * What was already seen of each album (`demuNewness`, lib/demu-new.ts). Facts about the
   * music and not about the rules, so it outlives a deploy, unlike `done` and `tries`.
   */
  known: DemuKnownMap;
}

/** The shape of lib/demu-new.ts's memory; written out, because this file may not import. */
type DemuKnownMap = ReadonlyMap<string, { listed: number; seen: number; tracks: ReadonlyMap<string, number> }>;

/**
 * Where the copy lives. One per environment AND branch: every preview of a branch
 * shares one store with every other branch, and a branch may change Chad's rules, so
 * a shared key would show one branch's list on another (beta included). `list` keeps
 * the two lists apart.
 */
export function demuCopyKey(env: string | undefined, branch: string | undefined, list = 'demu-roster'): string {
  return `${list}:${DEMU_COPY_VERSION}:${env || 'local'}:${branch || 'none'}`;
}

/** The New music list's name in `demuCopyKey`. */
export const NEW_MUSIC_COPY = 'new-music';

/** A list with no new-feed check (New music), as a roster: the check's memory is empty. */
export function rosterWithoutMemory<A extends { id: number }>(
  list: Pick<DemuRosterState<A>, 'albums' | 'texts' | 'builtAt' | 'build'>,
): DemuRosterState<A> {
  return { ...list, checkedAt: list.builtAt, done: new Map(), tries: new Map(), known: new Map() };
}

/**
 * Whether this request may save the copy and drop the CDN's entry. Every production deploy
 * shares one copy, and a replaced one still answers, but only at its own address
 * (`VERCEL_URL`), where nobody visits the live site. So a request there changes nothing:
 * its rules are old. A deploy that is rolled back to answers at the domain again, and saves.
 */
export function demuMaySave(env: string | undefined, ownHost: string | undefined, host: string | null): boolean {
  if (env !== 'production') return true;
  return !!host && host.toLowerCase() !== ownHost?.toLowerCase();
}

export function demuCopyOf<A extends { id: number }>(s: DemuRosterState<A>, knownOut: (known: DemuKnownMap) => unknown): Record<string, unknown> {
  return {
    v: DEMU_COPY_VERSION,
    build: s.build,
    builtAt: s.builtAt,
    checkedAt: s.checkedAt,
    albums: s.albums,
    texts: [...s.texts],
    done: [...s.done],
    tries: [...s.tries],
    known: knownOut(s.known),
  };
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const isTime = (v: unknown, now: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now + 60_000;

function pairs<V>(raw: unknown, okValue: (v: unknown) => v is V): Map<number, V> | null {
  if (!Array.isArray(raw)) return null;
  const out = new Map<number, V>();
  for (const p of raw) {
    if (!Array.isArray(p) || p.length !== 2 || !isId(p[0]) || !okValue(p[1])) return null;
    out.set(p[0], p[1]);
  }
  return out;
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isTextOrNone = (v: unknown) => v === undefined || v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCountOrNone = (v: unknown) => v === undefined || (isCount(v) && v > 0);

/**
 * A stored value -> a roster, or `null` for anything this code did not write whole:
 * another version, too old, a date in the future, NO albums, or one row that is not an
 * album with a text. `null` is never "there is no music": the caller rebuilds. A
 * part of a list is refused as a whole, because a short list reads as a true one.
 */
export function parseDemuCopy<A extends { id: number }>(
  raw: unknown,
  now: number,
  knownIn: (raw: unknown) => DemuKnownMap | null,
): DemuRosterState<A> | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || c.v !== DEMU_COPY_VERSION) return null;
  if (typeof c.build !== 'string' || !isTime(c.builtAt, now) || !isTime(c.checkedAt, now)) return null;
  if (now - c.builtAt >= DEMU_COPY_MAX_AGE_MS) return null;
  if (!Array.isArray(c.albums) || c.albums.length === 0) return null;
  const texts = pairs(c.texts, isText);
  const done = pairs(c.done, isCount);
  const tries = pairs(c.tries, isCount);
  const known = knownIn(c.known);
  if (!texts || !done || !tries || !known) return null;
  for (const a of c.albums as Record<string, unknown>[]) {
    // `medium` is checked because a ♥ publishes it, with no undo (`DemuAlbum.medium`).
    if (!a || !isId(a.id) || typeof a.title !== 'string' || a.medium !== 'music' || !texts.has(a.id)) return null;
    // The hide list reads these three; a value that is not text would throw there.
    if (!isTextOrNone(a.podcastGuid) || !isTextOrNone(a.author) || !isTextOrNone(a.url)) return null;
    // The page sorts by the first and prints the second.
    if (!isCountOrNone(a.seenAt) || !isCountOrNone(a.newTracks)) return null;
  }
  return { albums: c.albums as unknown as A[], texts, builtAt: c.builtAt, checkedAt: c.checkedAt, build: c.build, done, tries, known };
}

/**
 * What a roster needs now. `rebuild`: it is `freshMs` old, or another deploy built it
 * (a deploy is when Chad's rules change). `check`: look for new feeds. A rebuild comes
 * first, because it settles what the check leaves to it.
 */
export function demuRefreshDue(
  s: { builtAt: number; checkedAt: number; build: string },
  now: number,
  build: string,
  freshMs: number,
  everyMs: number,
): 'rebuild' | 'check' | null {
  if (s.build !== build || now - s.builtAt >= freshMs) return 'rebuild';
  return now - s.checkedAt >= everyMs ? 'check' : null;
}

/**
 * Whether a copy another server instance saved should replace the roster in hand: it
 * is from this deploy, and it knows more. A copy from another deploy never replaces a
 * roster this deploy built.
 */
export function demuCopyIsBetter(
  copy: { builtAt: number; checkedAt: number; build: string },
  mine: { builtAt: number; checkedAt: number; build: string } | null,
  build: string,
): boolean {
  if (!mine) return true;
  if (copy.build !== build) return false;
  if (mine.build !== build) return true;
  return copy.builtAt > mine.builtAt || (copy.builtAt === mine.builtAt && copy.checkedAt > mine.checkedAt);
}

/**
 * The memory a rebuilt list starts with. `seen`: every id in the music list the rebuild
 * read. An album the check added that the music list does not have yet is off the new list,
 * so it must not stay "settled". Another deploy starts with none: its rules may differ.
 */
export function demuMemoryAfterRebuild(
  prev: { albums: readonly { id: number }[]; build: string; done: ReadonlyMap<number, number>; tries: ReadonlyMap<number, number> } | null,
  seen: ReadonlySet<number>,
  build: string,
): { done: Map<number, number>; tries: Map<number, number> } {
  if (!prev || prev.build !== build) return { done: new Map(), tries: new Map() };
  const done = new Map(prev.done);
  for (const a of prev.albums) if (!seen.has(a.id)) done.delete(a.id);
  return { done, tries: new Map(prev.tries) };
}

/** A date that moved less than this is the clock getting finer, not something new. */
const DATE_MOVED_SEC = 3600;

/** Whether an album came or went, or something new came to one. Order and the other fields do not count. */
export function demuListChanged(before: readonly { id: number; seenAt?: number }[], after: readonly { id: number; seenAt?: number }[]): boolean {
  const was = new Map(before.map((a) => [a.id, a.seenAt ?? 0]));
  return before.length !== after.length
    || after.some((a) => !was.has(a.id) || (a.seenAt ?? 0) - was.get(a.id)! > DATE_MOVED_SEC);
}
