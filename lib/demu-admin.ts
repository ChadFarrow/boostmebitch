// The DeMu section of /admin: the albums on /demu whose PI `generator` text no
// line in lib/demu-generators.ts names yet (mark `check`), grouped by that text,
// so Chad can choose the lines to add (Chad, 2026-12-01: a list in /admin, and
// the public page does not change). Data: `/api/demu/admin`, admin only. The
// generator text never goes into `/api/demu`, which is public and CDN-cached.
//
// Pure and IMPORT-FREE: `check:demuadmin` loads this file under plain Node
// (scripts/import-free.mjs). So the mark function comes in as a parameter.

/** One album in a group: what the admin list shows, nothing more. */
export interface DemuCheckAlbum {
  id: number;
  title: string;
  author?: string;
}

/** One generator text and the albums that carry it. `generator` is trimmed; '' is a blank text. */
export interface DemuCheckGroup {
  generator: string;
  albums: DemuCheckAlbum[];
}

/**
 * Groups the roster albums whose generator text `markOf` reads as `check`.
 *
 * - The mark is read again from the text in `generatorOf`, not taken from the
 *   album's stored `genMark`: the list then shows the lines of the code that
 *   answers, even when the roster copy is older than the text read.
 * - An album that `generatorOf` does not list is left out (the PI read no longer
 *   names the feed, so there is no text to show).
 * - A missing or blank text is the group `''`.
 * - Groups: most albums first, then by text. Albums: by title, then by id.
 */
export function demuCheckGroups(
  albums: readonly { id: number; title: string; author?: string }[],
  generatorOf: ReadonlyMap<number, string>,
  markOf: (generator: string) => string,
): DemuCheckGroup[] {
  const groups = new Map<string, DemuCheckAlbum[]>();
  const seen = new Set<number>();
  for (const a of albums) {
    if (seen.has(a.id)) continue;
    const raw = generatorOf.get(a.id);
    if (raw === undefined) continue;
    const text = raw.trim();
    if (markOf(text) !== 'check') continue;
    seen.add(a.id);
    const row: DemuCheckAlbum = { id: a.id, title: a.title };
    if (a.author) row.author = a.author;
    const list = groups.get(text);
    if (list) list.push(row);
    else groups.set(text, [row]);
  }
  const byTitle = (x: DemuCheckAlbum, y: DemuCheckAlbum) =>
    x.title.localeCompare(y.title, 'en', { sensitivity: 'base' }) || x.id - y.id;
  return [...groups]
    .map(([generator, list]) => ({ generator, albums: list.sort(byTitle) }))
    .sort((x, y) => y.albums.length - x.albums.length || x.generator.localeCompare(y.generator, 'en'));
}
