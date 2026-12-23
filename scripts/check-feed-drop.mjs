// check:feeddrop — every community-playlist write drops the feeds' CDN copy BEFORE it
// announces itself (lib/community/feed-cdn.ts; docs/feeds.md, "The CDN copy of a feed").
//
// WHY. Since 2026-12-16 Vercel's CDN keeps each community feed for a day, so a feed
// read is no database read (on Neon, until December 2026, those reads kept the compute
// awake 83% of the time). That copy is safe only because each write awaits `dropCommunityFeedCopies()`
// after its database write and before `notifyPodcastIndexAfter` / `requestPlaylistArchiveAfter`:
// those pings wake Podcast Index, podping readers and the GitHub copy, and they must read
// the feed the write made. Before 2026-11-19 the feeds were CDN-cached with no drop, and a
// reader within a minute of a SAVE got the old feed. e2e:communityapi cannot catch a
// missing drop (a local server has no CDN), so this scan does.
//
// THE RULE, per source file under app/ and lib/ (the store itself excepted):
//  1. Every call of a store write (`createPlaylist(`, `updatePlaylist(`, `deletePlaylist(`,
//     `deletePlaylistsByOwner(`) is followed by `await dropCommunityFeedCopies()` before the
//     next exported function starts.
//  2. Every `notifyPodcastIndexAfter(` / `requestPlaylistArchiveAfter(` call has an
//     `await dropCommunityFeedCopies()` between it and the store write before it.
//  3. THE CLIPS (2026-12-19). Every write that changes a public clip list (`createClip(`,
//     `updateClip(`, `setClipHideName(`, `deleteClip(`, `deleteClipsByOwner(`, `banPubkey(`,
//     `unbanPubkey(`) is followed by `await dropClipCopies()` before the next
//     `return NextResponse.json(`, the answer that says it worked. Before this rule a deleted
//     or banned clip stayed in the CDN's lists for up to 16 minutes.
// A source scan, not a parse: it reads the text with comments removed. Proved below on the
// shape the routes had before the drop existed (the fixture fails both rules).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const WRITES = /\b(createPlaylist|updatePlaylist|deletePlaylist|deletePlaylistsByOwner)\(/g;
const PINGS = /\b(notifyPodcastIndexAfter|requestPlaylistArchiveAfter)\(/g;
const DROP = /await dropCommunityFeedCopies\(\)/g;
const FN = /\bexport (async )?function\b/g;

const CLIP_WRITES = /\b(createClip|updateClip|setClipHideName|deleteClip|deleteClipsByOwner|banPubkey|unbanPubkey)\(/g;
const CLIP_DROP = /await dropClipCopies\(\)/g;
const ANSWER = /return NextResponse\.json\(/g;

/** Comments out, so a sentence that names a call is not a call. */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const at = (re, s) => [...s.matchAll(re)].map((m) => m.index);

/** The problems in one file's text; [] = it keeps the rule. */
export function problemsIn(text) {
  const s = stripComments(text);
  // A definition (`function createPlaylist(`) is not a call.
  const calls = (re) => at(re, s).filter((i) => !/function\s+$/.test(s.slice(Math.max(0, i - 20), i)));
  const writes = calls(WRITES);
  const pings = calls(PINGS);
  const drops = at(DROP, s);
  const fns = at(FN, s);
  const out = [];
  for (const w of writes) {
    const end = fns.find((f) => f > w) ?? s.length;
    if (!drops.some((d) => d > w && d < end)) out.push(`a store write at ${w} has no await dropCommunityFeedCopies() after it`);
  }
  for (const p of pings) {
    const lastWrite = Math.max(-1, ...writes.filter((w) => w < p));
    if (!drops.some((d) => d > lastWrite && d < p)) out.push(`a ping at ${p} is not preceded by await dropCommunityFeedCopies()`);
  }
  return out;
}

/** Rule 3's problems in one file's text. */
export function clipProblemsIn(text) {
  const s = stripComments(text);
  const writes = at(CLIP_WRITES, s).filter((i) => !/function\s+$/.test(s.slice(Math.max(0, i - 20), i)));
  const drops = at(CLIP_DROP, s);
  const answers = at(ANSWER, s);
  return writes.flatMap((w) => {
    const end = answers.find((a) => a > w) ?? s.length;
    return drops.some((d) => d > w && d < end) ? [] : [`a clip write at ${w} has no await dropClipCopies() before its answer`];
  });
}

let fails = 0;
const check = (label, cond, detail = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}`);
  if (!cond) { fails++; if (detail) console.log(`         ${detail}`); }
};

// The fixture: the SAVE route's shape before 2026-12-16 — write, then pings, no drop.
const BEFORE = `
export async function PUT(req) {
  const out = await updatePlaylist(id, owner, draft, expected);
  if (makerLn !== undefined) await setMakerLn(id, makerLn);
  notifyPodcastIndexAfter(id, 'publish');
  requestPlaylistArchiveAfter();
  return NextResponse.json({ playlist: out });
}`;
const beforeProblems = problemsIn(BEFORE);
check('the pre-drop SAVE shape fails (a write with no drop, and two pings before any drop)', beforeProblems.length === 3,
  JSON.stringify(beforeProblems));
// A drop AFTER the pings is still wrong: the readers the pings wake would get the old feed.
check('a drop after the pings still fails', problemsIn(BEFORE.replace('return NextResponse', 'await dropCommunityFeedCopies();\n  return NextResponse')).length === 2);
check('the same shape with the drop between write and pings passes',
  problemsIn(BEFORE.replace("  notifyPodcastIndexAfter(id, 'publish');", "  await dropCommunityFeedCopies();\n  notifyPodcastIndexAfter(id, 'publish');")).length === 0);
check('a comment that names a ping is not a ping', problemsIn('// notifyPodcastIndexAfter(id) runs later\n').length === 0);
check('a definition of a ping is not a ping', problemsIn('export function notifyPodcastIndexAfter(id) {}\n').length === 0);

// The clips' shape before 2026-12-19: two writes in one handler, no drop. One drop after the
// second must not cover the first, which has its own answer.
const CLIPS_BEFORE = `
export async function PUT(req) {
  if (only) { const out = await setClipHideName(id, hide); if (!out) return GONE(); return NextResponse.json({ clip: out }); }
  const out = await updateClip(id, patch);
  return NextResponse.json({ clip: out });
}`;
check('clips: the shape with no drop fails twice', clipProblemsIn(CLIPS_BEFORE).length === 2);
check('clips: a drop after the second write alone still fails for the first',
  clipProblemsIn(CLIPS_BEFORE.replace('updateClip(id, patch);', 'updateClip(id, patch);\n  await dropClipCopies();')).length === 1);
check('clips: a drop that is not awaited is no drop', clipProblemsIn('await deleteClip(id);\n dropClipCopies();\n return NextResponse.json({});').length === 1);
check('clips: a ban with its delete and one drop passes',
  clipProblemsIn('await banPubkey(p);\n const n = await deleteClipsByOwner(p);\n await dropClipCopies();\n return NextResponse.json({});').length === 0);

function* sources(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.(ts|tsx)$/.test(name)) yield p;
  }
}
const STORE = join(ROOT, 'lib/community/store.ts');
let writers = 0;
let clipWriters = 0;
for (const dir of ['app', 'lib']) {
  for (const file of sources(join(ROOT, dir))) {
    if (file === STORE) continue;
    const text = readFileSync(file, 'utf8');
    if (at(CLIP_WRITES, stripComments(text)).length && !file.endsWith('lib/community/clip-store.ts')) {
      clipWriters++;
      const p = clipProblemsIn(text);
      check(`${relative(ROOT, file)} drops the clip lists before it answers a write`, p.length === 0, p.join('; '));
    }
    if (!WRITES.test(text) && !PINGS.test(text)) continue;
    WRITES.lastIndex = 0; PINGS.lastIndex = 0;
    const problems = problemsIn(text);
    if (at(WRITES, stripComments(text)).length) writers++;
    check(`${relative(ROOT, file)} drops the feed copy before it announces a write`, problems.length === 0, problems.join('; '));
  }
}
// The scan found the routes at all: a rename of the store writes would pass silently otherwise.
check('the scan found the playlist write routes (at least 3 files)', writers >= 3, `found ${writers}`);
check('the scan found the clip write routes (at least 4 files)', clipWriters >= 4, `found ${clipWriters}`);

if (fails) {
  console.log(`\ncheck:feeddrop: ${fails} FAILED`);
  process.exit(1);
}
console.log('\ncheck:feeddrop: all passed');
