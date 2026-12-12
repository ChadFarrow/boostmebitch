// The DeMu section of /admin: every generator tag found on the /demu albums,
// grouped, each album under its tag, and Chad's red X's (Chad, 2026-12-01: "list
// all the generators that you find and then I click a box, puts a red X in the
// box to hide. ... I'll pick what to hide versus what to show", and "when
// something new [comes up that] doesn't count, I can go into the admin dashboard
// and remove it"). DEFAULT IS SHOW: a tag or an album nobody X'd stays on /demu,
// so a new tool is listed until Chad X's it.
//
// Two kinds of X, saved in the community database (lib/demu-hides-store.ts):
//
//   tag    every album whose generator falls in that GROUP (below) — a new version
//          of an X'd tool is hidden too
//   album  one album, by its podcast:guid (lower case), else `id:<PI id>` — the
//          click version of lib/demu-hide-list.ts
//
// The X's apply when `/api/demu` ANSWERS (`applyDemuHides`), never inside the
// six-hour roster: an X'd album stays in the roster, so this list still shows it
// and Chad can take the X off. The generator text never goes into the public,
// CDN-cached `/api/demu`.
//
// Pure and IMPORT-FREE: `check:demuadmin` loads this file under plain Node
// (scripts/import-free.mjs). So the code lists and their matcher come in as
// parameters (`DEMU_TOOL_GENERATORS`, `DEMU_PLATFORM_GENERATORS`,
// `generatorMatches` from lib/demu-generators.ts).

/** One X: what it hides and its key. */
export type DemuHideKind = 'tag' | 'album';

/** The saved X's, as `applyDemuHides` and `demuAdminList` read them. */
export interface DemuHides {
  /** Tag group keys (`demuTagGroup(...).key`). */
  tags: ReadonlySet<string>;
  /** Album keys (`demuAlbumKey`). */
  albums: ReadonlySet<string>;
}

/** A line of a code list, as far as the grouping reads it. */
export interface DemuLineLike {
  words: string;
  where: 'start' | 'anywhere';
}

/** The longest generator text, key or label this list keeps; feed authors write the text. */
export const DEMU_TEXT_MAX = 200;

// Bidi marks, overrides and isolates (U+061C, U+200E/F, U+202A-E, U+2066-9),
// invisible characters (U+200B, U+2060-4, U+FEFF), line and paragraph separators
// (U+2028/9) and every control character: a feed author's text is plain text
// here, so nothing in it may turn the line around, hide a letter or break it.
// U+200C/U+200D stay: scripts and emoji sequences need them.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

// A surrogate pair, or half of one. No lookbehind: this file also runs in old
// Safari, where a lookbehind is a syntax error that breaks the whole chunk.
const SURROGATES = /[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g;

/**
 * `s` with each lone surrogate made U+FFFD. Postgres stores U+FFFD in place of
 * one, so a key that kept it would never match its own saved copy: that album
 * could not be hidden with a click.
 */
function wellFormed(s: string): string {
  return s.replace(SURROGATES, (m) => (m.length === 2 ? m : '\ufffd'));
}

/** `s` cut to at most `max` UTF-16 units, never between the halves of a pair (same reason). */
function cut(s: string, max: number): string {
  const t = s.slice(0, max);
  return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t;
}

/** A feed-written text made safe to show and to key on: no control, bidi or invisible characters, one space, at most `DEMU_TEXT_MAX`. */
export function demuPlainText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return cut(wellFormed(raw).replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim(), DEMU_TEXT_MAX).trim();
}

// A version at the END of a tag: "v1.00", "0.1.0-rc.32", "/11.9.2", "(2.1)".
// A plain number with no dot and no "v" is NOT a version ("Studio 2" stays).
const TRAILING_VERSION = /(?:^|[\s/,:(-])\(?v?\d+(?:\.\d+)+(?:[-+][0-9a-z]+(?:\.[0-9a-z]+)*)?\)?\s*$|(?:^|[\s/,:(-])\(?v\d+\)?\s*$/i;

/** The tag with its trailing version numbers removed, or the tag itself when nothing else is left. */
export function withoutTrailingVersion(text: string): string {
  let t = text.trim();
  for (let i = 0; i < 3; i++) {
    const cut = t.replace(TRAILING_VERSION, '');
    if (cut === t) break;
    // Only after a version went: "Castopod - https://castopod.org/" keeps its "/".
    const next = cut.replace(/[\s/,:-]+$/, '').trim();
    if (!next) break;
    t = next;
  }
  return t;
}

const keyOf = (s: string) => cut(s.toLowerCase().replace(/\s+/g, ' ').trim(), DEMU_TEXT_MAX);

/**
 * The group a generator text belongs to — the key a tag X is saved under, and
 * the words the list shows. Blank text: key `''` (no box: not a generator).
 *
 * 1. **A code line names it** (`lines`, first match): the group is that line's
 *    words. So the 10 spellings of "Handcrafted by <maker> from Demu Open Source
 *    Template v0.1.1" are ONE group, and "Music Side Project Studio" with "MSP 2.0
 *    - Music Side Project Studio" another.
 * 2. **Otherwise the text without its trailing version**, any case, one space:
 *    "Bobcat Feeder v1.00" and a later "Bobcat Feeder v2.0" are one group, so an
 *    X on it hides the new version too. "sovereign-music-feed-generator" is not
 *    "Sovereign Feeds": no line names it, and the words differ.
 */
export function demuTagGroup<L extends DemuLineLike>(
  generator: string,
  lines: readonly L[],
  matches: (generator: string, line: L) => boolean,
): { key: string; label: string } {
  const text = demuPlainText(generator);
  if (!text) return { key: '', label: '' };
  const line = lines.find((l) => matches(text, l));
  if (line) return { key: keyOf(line.words), label: line.words.trim() };
  const base = withoutTrailingVersion(text);
  return { key: keyOf(base), label: base };
}

/**
 * The key an album X is saved under: its podcast:guid in lower case, else
 * `id:<PI id>`. A guid that itself starts with `id:` is not used: a feed could
 * write `id:<another album's id>`, and one X would then hide both.
 */
export function demuAlbumKey(a: { id: number; podcastGuid?: string }): string {
  const guid = typeof a.podcastGuid === 'string' ? wellFormed(a.podcastGuid).trim().toLowerCase() : '';
  return guid && !guid.startsWith('id:') ? cut(guid, DEMU_TEXT_MAX) : `id:${a.id}`;
}

/**
 * What `/api/demu` serves: the roster without the albums Chad X'd — by the album,
 * or by its tag group. `tagKeyOf` gives an album's group key (`''` or
 * `undefined` when its text is blank or not read: no tag X can hide it).
 * With no X at all the input comes back as it is.
 */
export function applyDemuHides<A extends { id: number; podcastGuid?: string }>(
  albums: readonly A[],
  hides: DemuHides,
  tagKeyOf: (id: number) => string | undefined,
): A[] {
  if (!hides.tags.size && !hides.albums.size) return albums as A[];
  return albums.filter((a) => {
    if (hides.albums.has(demuAlbumKey(a))) return false;
    const tag = tagKeyOf(a.id);
    return !(tag && hides.tags.has(tag));
  });
}

/** One album row of the admin list. */
export interface DemuAdminAlbum {
  id: number;
  title: string;
  author?: string;
  /** Its album X key (`demuAlbumKey`). */
  key: string;
  /** Its own generator text, made plain; '' for none. */
  text: string;
  /** Chad X'd this album. */
  hidden: boolean;
}

/** One tag group of the admin list. */
export interface DemuAdminGroup {
  /** The tag X key; '' is the blank group, which gets no box. */
  key: string;
  label: string;
  /** Each exact text in the group with its album count, most albums first. */
  texts: { text: string; count: number }[];
  albums: DemuAdminAlbum[];
  /** Chad X'd this tag group. */
  hidden: boolean;
  /** Every album of the group is on a hosting platform (`demuPlatformGroups`): no tag box. */
  platform?: true;
}

/** A saved X that names no album on the list now (Chad can still take it off). */
export interface DemuAdminOrphan {
  kind: DemuHideKind;
  key: string;
  label: string;
}

export interface DemuAdminList {
  groups: DemuAdminGroup[];
  /** Albums /demu shows: on the roster and under no X. */
  shown: number;
  /** Albums on the roster that an X hides. */
  hidden: number;
  orphans: DemuAdminOrphan[];
}

/**
 * The whole admin list: every roster album in its tag group (`groupOf`), with
 * each X's state. An album the text read does not name is in the blank group.
 *
 * - Groups: most albums first, then by label; the blank group is ordered like
 *   any other. Albums: by title, then by id. Texts: most albums first.
 * - `shown` + `hidden` = the albums listed; `shown` equals what `applyDemuHides`
 *   keeps from the same input.
 * - `saved` (the stored rows, for their labels) gives the orphans: an X whose key
 *   no group or album here carries.
 */
export function demuAdminList(
  albums: readonly { id: number; title: string; author?: string; podcastGuid?: string }[],
  generatorOf: ReadonlyMap<number, string>,
  hides: DemuHides,
  groupOf: (generator: string) => { key: string; label: string },
  saved: readonly DemuAdminOrphan[] = [],
): DemuAdminList {
  const groups = new Map<string, { label: string; texts: Map<string, number>; albums: DemuAdminAlbum[] }>();
  const seen = new Set<number>();
  let hidden = 0;
  for (const a of albums) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const text = demuPlainText(generatorOf.get(a.id) ?? '');
    const { key, label } = groupOf(text);
    const albumKey = demuAlbumKey(a);
    const row: DemuAdminAlbum = { id: a.id, title: demuPlainText(a.title), key: albumKey, text, hidden: hides.albums.has(albumKey) };
    const author = demuPlainText(a.author ?? '');
    if (author) row.author = author;
    if (row.hidden || (key && hides.tags.has(key))) hidden++;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { label, texts: new Map(), albums: [] }));
    g.texts.set(text, (g.texts.get(text) ?? 0) + 1);
    g.albums.push(row);
  }
  const byTitle = (x: DemuAdminAlbum, y: DemuAdminAlbum) =>
    x.title.localeCompare(y.title, 'en', { sensitivity: 'base' }) || x.id - y.id;
  const list: DemuAdminGroup[] = [...groups].map(([key, g]) => {
    const texts = [...g.texts]
      .map(([text, count]) => ({ text, count }))
      .sort((x, y) => y.count - x.count || x.text.localeCompare(y.text, 'en'));
    // The words of the most used text, so the label does not depend on which
    // album came first.
    return {
      key,
      label: key ? groupOf(texts[0].text).label : '',
      texts,
      albums: g.albums.sort(byTitle),
      hidden: key !== '' && hides.tags.has(key),
    };
  });
  list.sort((x, y) => y.albums.length - x.albums.length || x.label.localeCompare(y.label, 'en'));
  const tagKeys = new Set(list.map((g) => g.key));
  const albumKeys = new Set(list.flatMap((g) => g.albums.map((a) => a.key)));
  const orphans = saved.filter((s) => (s.kind === 'tag' ? !tagKeys.has(s.key) : !albumKeys.has(s.key)));
  return { groups: list, shown: seen.size - hidden, hidden, orphans };
}

/**
 * The `app` values of a hosting platform (`DemuApp` in lib/demu.ts): Wavlake,
 * Fountain, Podhome and Epoch Radio. /demu drops their feeds; the New music list
 * keeps them (Chad, 2026-12-08: "every host").
 */
export const DEMU_PLATFORM_APPS: ReadonlySet<string> = new Set(['wavlake', 'fountain', 'podhome', 'epoch']);

/**
 * The tag groups that get NO tag box: every album in the group is on a hosting
 * platform. On the New music list the Wavlake group held 808 of 1,000 albums and
 * Fountain 98 (measured 2026-12-08), so one tag click there would hide most of
 * /music, and on /demu as well for any tool its X shares. Chad's rule is "red X
 * removes spam only", and a whole host is not spam: its albums still take album
 * X's one by one. The route refuses such a tag X too, so the box is not the only
 * guard. A group with no albums, or one album off a platform, keeps its box.
 */
export function demuPlatformGroups(
  groups: readonly { key: string; albums: readonly { id: number }[] }[],
  appOf: ReadonlyMap<number, string | undefined>,
): Set<string> {
  const out = new Set<string>();
  for (const g of groups) {
    if (!g.key || g.albums.length === 0) continue;
    if (g.albums.every((a) => DEMU_PLATFORM_APPS.has(appOf.get(a.id) ?? ''))) out.add(g.key);
  }
  return out;
}
