// Chad's list of feed `<generator>` tags: which tool or platform made a DeMu feed.
//
// IMPORT-FREE, not even `import type`: `npm run check:demu` loads this file
// under plain Node (`scripts/import-free.mjs`). `demuGenMark` returns the union
// that `DemuGenMark` in lib/demu.ts names; lib/pi.ts passes one to the other,
// so a drift between them fails `npm run typecheck`.
//
// **What the mark is (Chad, 2026-12-01):** "the gen tag is also used as proof
// its self hosted and ill add to that list as we go". Each /demu album carries
// `genMark` (`DemuAlbum.genMark`):
//
//   tool      its generator is on DEMU_TOOL_GENERATORS — proof the feed is self-made
//   platform  its generator is on DEMU_PLATFORM_GENERATORS — a hosting platform
//   check     no generator, or one on neither list yet — look at it
//
// A MARK ONLY. It never hides a feed and never shows one: a `check` feed stays
// on the list (Sunami, henrikflyman.com, img.artificial-ryan.us and 170 more
// feeds with no tag on 2026-12-01). What removes a feed is in lib/demu.ts
// (`demuPlatformOf`, the value rule) and lib/demu-hide-list.ts.
//
// **How to add a tool or a platform:** add ONE line to the list —
//
//   { words: 'Exact Words From The Tag', where: 'start', note: 'who made it, and when it was added' },
//
// - `words`: the words as the tag writes them. Capital letters do not matter.
//   They match whole words only: 'MSP' matches "MSP 2.0", never "MSPodcaster".
// - `where`: 'start' when the tag BEGINS with the words (a version number may
//   follow: 'Music Index Studio' matches "Music Index Studio 0.1.0-rc.32");
//   'anywhere' when they can sit in the middle (every DeMu template tag names its
//   maker first: "Handcrafted by Tjunta from Demu Open Source Template v0.1.1").
// - `check:demu` refuses an empty line, a repeated one, and a line on both lists.
//
// The tag is the one Podcast Index holds (the app reads PI, not each feed): on
// 2026-12-01 it equalled the live feed's tag on 653 of 665 DeMu feeds. Every
// count below is from that day's read, `agent-dispatcher/handoffs/2026-12-01-demu-generators.csv`.

export interface DemuGeneratorLine {
  words: string;
  where: 'start' | 'anywhere';
  note: string;
}

/** Tools that prove a feed is self-made. Chad's list: he adds to it. */
export const DEMU_TOOL_GENERATORS: readonly DemuGeneratorLine[] = [
  { words: 'Sovereign Feeds', where: 'start', note: 'Sovereign Feeds — 92 feeds. Not "sovereign-music-feed-generator", another tool (13 feeds on one site).' },
  // The MSP badge's own test (`isMspGenerator` in lib/demu.ts): "MSP" as a word, or
  // "Music Side Project" — Chad, 2026-11-16: "MSP or MSP 2.0 or MSP Studio would be in
  // the generator tag". On the wire: "Music Side Project Studio" (202) and
  // "MSP 2.0 - Music Side Project Studio" (98).
  { words: 'Music Side Project', where: 'anywhere', note: 'MSP (Music Side Project Studio)' },
  { words: 'MSP', where: 'anywhere', note: 'MSP 2.0' },
  { words: 'Music Index Studio', where: 'start', note: 'Music Index Studio writes "Music Index Studio <version>" since 2026-11-25 — 2 feeds' },
  { words: 'Demu Open Source Template', where: 'anywhere', note: "Sir Spencer's DeMu feed template — 36 feeds in 10 spellings" },
];

/** Hosting platforms: a company's service, not the artist's own site. */
export const DEMU_PLATFORM_GENERATORS: readonly DemuGeneratorLine[] = [
  // Blubrry's HOSTING writes "Blubrry Account Management: https://www.blubrry.com/".
  // Not "Blubrry PowerPress/11.9.2": that is Blubrry's WordPress plugin, on the
  // artist's own site (haciendoelsueco.com), so it stays "check".
  { words: 'Blubrry Account Management', where: 'start', note: 'Blubrry hosting — 1 feed on feeds.blubrry.com' },
  { words: 'Podhome', where: 'start', note: 'Podhome — 21 feeds; never on /demu since 2026-12-01 (demuPlatformOf)' },
];

const WORD = /[\p{L}\p{N}]/u;

/** Whether `line` names this generator: whole words, any case, at the start or anywhere. */
export function generatorMatches(generator: string, line: DemuGeneratorLine): boolean {
  const g = generator.trim().toLowerCase();
  const w = line.words.trim().toLowerCase();
  if (!w) return false;
  for (let at = g.indexOf(w); at !== -1; at = g.indexOf(w, at + 1)) {
    if (line.where === 'start' && at !== 0) return false;
    const before = at > 0 ? g[at - 1] : '';
    const after = g.slice(at + w.length, at + w.length + 1);
    if (!WORD.test(before) && !WORD.test(after)) return true;
    if (line.where === 'start') return false;
  }
  return false;
}

/** The mark one generator earns: a tool line first, then a platform line, else `check`. */
export function demuGenMark(generator: string | undefined): 'tool' | 'platform' | 'check' {
  const g = generator ?? '';
  if (DEMU_TOOL_GENERATORS.some((line) => generatorMatches(g, line))) return 'tool';
  if (DEMU_PLATFORM_GENERATORS.some((line) => generatorMatches(g, line))) return 'platform';
  return 'check';
}
