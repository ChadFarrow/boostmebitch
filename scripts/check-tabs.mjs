// Pins which dock tab a route lights, and the New tab's badge text.
//
// Usage:
//   npm run check:tabs
//
// The dock has five tabs since layout E (Chad, 2026-12-05): Home · Live · New ·
// Up Next · Library. Two of them own more than one route — Up Next keeps the
// `/listen` URL and its `/queue` redirect, and Library is ONE tab over
// `/favorites`, `/downloads` and `/playlists` — so "which tab is lit" is no
// longer `pathname.startsWith(href)`.
//
// THE NAIVE PREFIX IS THE BUG THIS PINS. A bare `startsWith('/new')` lights New
// on `/newsletter`, and `startsWith('/live')` lights Live on `/livestream`. A
// route belongs to a tab only when it IS the tab's root or sits one segment
// under it. `naive()` below is that wrong version, replayed against the same
// vectors: it must FAIL the segment vectors, or the vectors stopped testing the
// rule.
//
// It imports lib/tabs.ts directly via --experimental-strip-types, so this runs
// the shipping function rather than a copy, and lib/tabs.ts must stay
// import-free (asserted at the bottom).
import { tabForPath, newBadgeText, libraryHref } from '../lib/tabs.ts';
import { countNewEpisodeRows } from '../lib/util.ts';
import { countNewMusicRows } from '../lib/new-music.ts';
import { importFreeProblems } from './import-free.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) { console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  failures++;
};

// [path, expected tab id or null, is this a segment-boundary vector?]
const PATHS = [
  ['/', 'home', false],
  ['/live', 'live', false],
  ['/live/npub1abc', 'live', false],
  ['/livestream', null, true],
  ['/new', 'new', false],
  ['/new/', 'new', false],
  ['/newsletter', null, true],
  ['/listen', 'upnext', false],
  ['/queue', 'upnext', false],
  ['/favorites', 'library', false],
  ['/downloads', 'library', false],
  ['/playlists', 'library', false],
  ['/playlists/make', 'library', false],
  ['/demu', null, false],
  ['/npub/npub1abc', null, false],
  ['/stream/naddr1x', null, false],
];

console.log('tabForPath — which tab a route lights');
for (const [path, want] of PATHS) {
  const got = tabForPath(path);
  check(`${JSON.stringify(path)} -> ${want}`, got === want, `got ${got}`);
}

// The wrong rule: a bare prefix per root. Kept here so the segment vectors
// keep proving that they test the boundary, not only the happy routes.
function naive(p) {
  if (p === '/') return 'home';
  const roots = [['/live', 'live'], ['/new', 'new'], ['/listen', 'upnext'], ['/queue', 'upnext'],
    ['/favorites', 'library'], ['/downloads', 'library'], ['/playlists', 'library']];
  for (const [root, id] of roots) if (p.startsWith(root)) return id;
  return null;
}
console.log('naive prefix — must fail every segment vector');
for (const [path, want, segment] of PATHS) {
  if (!segment) continue;
  check(`naive(${JSON.stringify(path)}) is wrong`, naive(path) !== want, `naive gave ${naive(path)}`);
}

console.log('newBadgeText — the New tab badge');
const BADGE = [[0, null], [-1, null], [NaN, null], [1, '1'], [99, '99'], [100, '99+']];
for (const [n, want] of BADGE) {
  const got = newBadgeText(n);
  check(`${n} -> ${JSON.stringify(want)}`, got === want, `got ${JSON.stringify(got)}`);
}

// The badge counts what each New list would paint: the stored rows, less any
// the reader dismissed. ✕ and CLEAR remove a row from `rows` AND add its key to
// `dismissed`; a pass that started before the press can write the row back, and
// the section's `keep` filter hides it — so the count must hide it too, or the
// badge says 1 over an empty list.
console.log('countNewEpisodeRows / countNewMusicRows — the badge counts what the list paints');
const ep = (guid) => ({ guid, feedId: 7, id: 1 });
const EP_COUNTS = [
  ['empty record', { checkedAt: 0, marks: {} }, 0],
  ['3 rows, 1 dismissed', { checkedAt: 1, marks: {}, rows: [ep('a'), ep('b'), ep('c')], dismissed: ['b'] }, 2],
  ['rows absent, dismissed present', { checkedAt: 1, marks: {}, dismissed: ['a'] }, 0],
  ['guid-less row keys on feedId:id', { checkedAt: 1, marks: {}, rows: [{ guid: '', feedId: 7, id: 9 }], dismissed: ['7:9'] }, 0],
];
for (const [label, record, want] of EP_COUNTS) {
  const got = countNewEpisodeRows(record);
  check(`episodes: ${label} -> ${want}`, got === want, `got ${got}`);
}
const album = (podcastGuid) => ({ album: { podcastGuid, url: `https://x.test/${podcastGuid}.xml`, title: podcastGuid } });
const MUSIC_COUNTS = [
  ['empty record', { checkedAt: 0, seen: {}, checked: {}, rows: [] }, 0],
  ['3 rows, 1 dismissed', { checkedAt: 1, seen: {}, checked: {}, rows: [album('a'), album('b'), album('c')], dismissed: ['guid:b'] }, 2],
  ['rows absent', { checkedAt: 1, seen: {}, checked: {} }, 0],
];
for (const [label, record, want] of MUSIC_COUNTS) {
  const got = countNewMusicRows(record);
  check(`music: ${label} -> ${want}`, got === want, `got ${got}`);
}

// Offline, the Library tab opens Downloaded: the one Library page whose whole
// purpose is to work with no connection, and the one the service worker keeps
// beside '/'. Online it opens Favorites, the first page of the switch.
console.log('libraryHref — offline opens Downloaded');
check('online -> /favorites', libraryHref(true) === '/favorites', `got ${libraryHref(true)}`);
check('offline -> /downloads', libraryHref(false) === '/downloads', `got ${libraryHref(false)}`);

console.log('lib/tabs.ts stays import-free');
const problems = importFreeProblems('lib/tabs.ts');
check('no imports plain Node cannot load', problems.length === 0, problems.join('; '));

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall tab checks pass');
