// Pins how the slashes come off the end of an address: `/(^|[^/])\/+$/` → `$1`, never `/\/+$/`.
//
// WHY. Both give the same text, always. The short one tries each slash of a row that does not end
// the text, and runs to the end of the row each time: 1,300 ms for 60,000 slashes. The long one starts
// at a row's first slash alone. Most of these addresses are a stranger's (a feed, a Nostr event).
//
// The six places have no shared helper: each is a leaf that a check loads under plain Node, so none
// of them imports another file (scripts/import-free.mjs). The scan below is what keeps them alike.
// `bare` (lib/nostr/boost-relay.ts) does it with a loop: `check:boostrelay`.
//
// THE KEYS STAY. `feedUrlKey` and `communityFeedGuid` make keys that are saved and published, so each
// vector runs beside the short pattern and must agree with it.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { feedUrlKey } from '../lib/util.ts';
import { COMMUNITY_PLAYLIST_URLS } from '../lib/curated-playlists.ts';
import { streamKey } from '../lib/live-stations.ts';
import { blossomServersFromTags } from '../lib/community/rules.ts';
import { communityFeedGuid } from '../lib/community/feed-doc.ts';
import { parseNpubInput } from '../lib/nostr/npub-input.ts';
import { relayRefusal } from '../lib/nostr/clip-event.ts';

let failed = 0;
const check = (good, label, detail = '') => {
  if (good) return console.log(`  ok    ${label}`);
  failed++;
  console.error(`  FAIL  ${label}${detail ? `\n          ${detail}` : ''}`);
};
const short = (s) => s.replace(/\/+$/, '');
const long = (s) => s.replace(/(^|[^/])\/+$/, '$1');

console.log('\nThe two patterns give the same text');
const ODD = ['', '/', '//', 'a', 'a/', 'a//', '/a/', 'a/b//c///', 'a/\n', '\n/', 'a\n//', '$1/', '\ud83d/', '\u00e9//', ' /', 'https://a.example', 'https://a.example//'];
const TEXTS = [...ODD, ...COMMUNITY_PLAYLIST_URLS.flatMap((u) => [u, `${u}/`, `${u}//`, u.replace(/^https?:\/\//, '')])];
const unlike = TEXTS.filter((s) => short(s) !== long(s));
check(TEXTS.length > 60 && !unlike.length, `${TEXTS.length} texts`, JSON.stringify(unlike.slice(0, 3)));
const ends = TEXTS.filter((s) => long(s) !== s).length;
check(ends > 30, `...and ${ends} of them lose a slash`);

console.log('\nEach place: what it answers, and how long it takes on 60,000 slashes');
const NPUB = 'npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m';
const ROW = '/'.repeat(60_000);
/** `ends`: a text with slashes at its end, and the same without them. `row`: a long row that ends nothing. */
const PLACES = [
  { name: 'feedUrlKey', run: feedUrlKey, ends: ['https://A.example/Feed.xml//?q=1/', 'http://a.example/Feed.xml?q=1/'], want: 'a.example/Feed.xml?q=1/', row: `https://a.example${ROW}x` },
  { name: 'streamKey', run: streamKey, ends: ['https://A.example/live//', 'http://a.example/live'], want: 'a.example/live', row: `https://a.example${ROW}x` },
  { name: 'blossomServersFromTags', run: (u) => blossomServersFromTags([['server', u]]).join(), ends: ['https://A.example/up//', 'https://a.example/up'], want: 'https://a.example/up', row: `https://a.example${ROW}x` },
  { name: 'communityFeedGuid', run: communityFeedGuid, ends: ['https://mp3s.nashownotes.com/pc20rss.xml//', 'mp3s.nashownotes.com/pc20rss.xml'], want: '917393e3-1b1e-5cef-ace4-edaa54e1f810', row: `https://a.example${ROW}x` },
  { name: 'parseNpubInput', run: (u) => parseNpubInput(u)?.npub ?? null, ends: [`https://njump.me/${NPUB}//`, NPUB], want: NPUB, row: `https://njump.me${ROW}x` },
  { name: 'relayRefusal', run: (u) => relayRefusal(u, 'timed out'), ends: ['wss://a.example//', 'wss://a.example'], want: 'a.example: no answer', row: `wss://a.example${ROW}x` },
];
for (const { name, run, ends: texts, want, row } of PLACES) {
  const got = texts.map(run);
  check(got.every((g) => g === want), `${name}: the slashes at the end go, and no others`, `want ${want}\n          got  ${got.join(' | ')}`);
  const from = performance.now();
  run(row);
  const ms = performance.now() - from;
  check(ms < 100, `...and a long row takes no time`, `${Math.round(ms)} ms`);
}

console.log('\nNo file of the app has the short one');
const SHORT = /(?<!`)\/(?:\\\/|\[\/\])[+*]\$\//; // `/\/+$/`, `/\/*$/` and `/[/]+$/`, but not one that a comment quotes
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.ts', '*.tsx', '*.js', '*.mjs'], { encoding: 'utf8' }).split('\n').filter((f) => f && !f.startsWith('scripts/'));
const hits = files.filter((f) => { try { return SHORT.test(readFileSync(f, 'utf8')); } catch { return false; } });
check(files.length > 200 && !hits.length, `${files.length} files`, hits.join(', '));
const LONG = "(/(^|[^/])\\/+$/, '$1')";
const util = readFileSync('lib/util.ts', 'utf8');
check(util.includes(LONG) && ["(/\\/+$/, '')", "(/[/]+$/, '')", "(ENDS, ''); const ENDS = /\\/*$/;"].every((m) => SHORT.test(util.replace(LONG, () => m))), 'mutants: three ways to write it in lib/util.ts are caught');

if (failed) {
  console.error(`\ncheck:slashes FAILED (${failed})\nFix the code, never the vector.`);
  process.exit(1);
}
console.log('\ncheck:slashes OK');
