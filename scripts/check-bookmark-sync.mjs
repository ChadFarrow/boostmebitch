// "Sync my bookmarks" (alpha only): how two devices' lists of clip bookmarks become one, and what
// the private note says. `lib/community/bookmark-rules.ts` holds those rules, and this runs that file.
//
// Usage:
//   npm run check:bookmarksync
//
// WHAT IT GUARDS. Two devices write over one event, and nobody sees it happen:
//   - a merge that prefers one LIST over the other drops what the other device added;
//   - a removal that is not told comes back from the other device, again and again;
//   - a text that differs between two devices with the same bookmarks makes them send to each
//     other without end, and a remote signer is asked each time;
//   - an address of a file or a picture in the note can be the key of a private feed.
// The wiring (reads, the signer, the switch, the accounts) is `npm run e2e:bookmarksync`.
import {
  BOOKMARK_CAP, SYNC_GONE_CAP, SYNC_GONE_MS, SYNC_MAX_BYTES, SYNC_READ_CAP, bookmarkNoteText, mergeBookmarks, putBackBookmark,
  readBookmarkNote, readBookmarks, removeBookmark,
} from '../lib/community/bookmark-rules.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let failures = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok   ' : 'FAIL '} ${label}${ok ? '' : `: got ${JSON.stringify(got)?.slice(0, 400)}, want ${JSON.stringify(want)?.slice(0, 400)}`}`);
};
const NOW = 1_790_000_000_000;
const mark = (id, at, x = {}) => ({ id, at, t: 200, feedGuid: 'feed-1', itemGuid: `item-${id}`, episodeTitle: `Episode ${id}`, showTitle: 'Show', ...x });
const list = (marks, gone = []) => ({ marks, gone });
const ids = (s) => s.marks.map((b) => b.id).join();
const all = () => true;
const text = (s, goes = all, now = NOW) => bookmarkNoteText(s, goes, now, 'App');
/** What the other device has after it read the note of this one. */
const over = (from, to) => mergeBookmarks(to, readBookmarkNote(text(from)));

console.log('\n1. Two lists become one');
const A = list([mark('b', 20), mark('a', 10)]), B = list([mark('c', 15), mark('a', 10)]);
eq('both keep what each added, newest first', ids(mergeBookmarks(A, B)), 'b,c,a');
eq('the other way round gives the same', text(mergeBookmarks(A, B)), text(mergeBookmarks(B, A)));
eq('a merge with itself changes nothing', mergeBookmarks(mergeBookmarks(A, B), B), mergeBookmarks(A, B));
eq('one added here and one removed there: both changes are kept', ids(mergeBookmarks(list([mark('b', 20), mark('a', 10)]), list([], [{ id: 'a', gone: 12 }]))), 'b');
eq('a removal goes on to a third device', mergeBookmarks(list([mark('a', 10)]), mergeBookmarks(list([]), list([], [{ id: 'a', gone: 12 }]))).marks, []);
eq('put back after the removal: it is there', ids(mergeBookmarks(list([], [{ id: 'a', gone: 12 }]), list([mark('a', 10, { back: 13 })]))), 'a');
eq('...and its old removal is forgotten', mergeBookmarks(list([], [{ id: 'a', gone: 12 }]), list([mark('a', 10, { back: 13 })])).gone, []);
eq('removed again after that: it is gone', mergeBookmarks(list([mark('a', 10, { back: 13 })]), list([], [{ id: 'a', gone: 14 }])).marks, []);
eq('at the same moment it is gone', mergeBookmarks(list([mark('a', 10)]), list([], [{ id: 'a', gone: 10 }])).marks, []);

console.log('\n2. Clocks');
const ahead = mark('a', NOW + 86_400_000);
eq('a removal beats a bookmark from a clock that is a day ahead', mergeBookmarks(list([ahead]), removeBookmark(list([ahead]), 'a', NOW)).marks, []);
const gone = removeBookmark(list([ahead]), 'a', NOW);
eq('...and so does an UNDO beat that removal', ids(mergeBookmarks(gone, putBackBookmark(gone, ahead, NOW))), 'a');
eq('a bookmark from such a clock is not dropped, or two devices send for ever', ids(over(list([ahead]), list([]))), 'a');

console.log('\n3. What the note says');
const full = mark('a', 10, { feedId: 5, itemId: 6, enclosureUrl: 'https://private.example/a.mp3?key=1', durationSec: 3600.4, image: 'https://private.example/i.jpg', showImage: 'https://private.example/s.jpg', video: { file: 'alternate', url: 'https://private.example/v.mp4', type: 'video/mp4' } });
eq('no address is in it', /https?:|private\.example/.test(text(list([full]))), false);
eq('these fields and no others', Object.keys(JSON.parse(text(list([full]))).marks[0]), ['id', 'at', 't', 'feed', 'item', 'd', 'v', 'title', 'show']);
eq('one that may not go is not in it', JSON.parse(text(list([full, mark('b', 5)]), (b) => b.id !== 'a')).marks.map((m) => m.id), ['b']);
const there = over(list([full]), list([]));
eq('the other device knows the place and the kind of file', [there.marks[0].t, there.marks[0].video, there.marks[0].durationSec], [200, { file: 'alternate' }, 3600]);
eq('...and keeps it on its disk', readBookmarks(JSON.parse(JSON.stringify(there))), there);
eq('what this device knows of its own file stays', over(there, list([full])).marks[0].enclosureUrl, full.enclosureUrl);

console.log('\n4. The same bookmarks, the same text');
eq('after one trip', text(over(list([full, mark('b', 5)]), list([]))), text(list([full, mark('b', 5)])));
const odd = list([mark('a', 10, { itemGuid: 'g'.repeat(2001) }), mark('b', 9, { feedGuid: 'f'.repeat(201) }), mark('c', 8, { durationSec: 0.4 }), mark('d', 7, { episodeTitle: '😀'.repeat(90) })]);
eq('one that the reader would drop is not sent, again and again', text(over(odd, list([]))), text(odd));
eq('...and the others are', JSON.parse(text(odd)).marks.map((m) => m.id), ['c', 'd']);
const long = (n, x = {}) => list([...Array(n).keys()].map((i) => mark(`${i}-${'x'.repeat(30)}`, NOW - i, { feedGuid: 'f'.repeat(36), itemGuid: `https://show.example/${'g'.repeat(80)}/${i}`, episodeTitle: `Ep ${i} ${'é'.repeat(150)}`, showTitle: 'S'.repeat(150), ...x })));
const big = text(long(BOOKMARK_CAP));
eq('a full list fits', !!big && new TextEncoder().encode(big).length <= SYNC_MAX_BYTES, true);
eq('...with every bookmark, and the titles of the newest', [JSON.parse(big).marks.length, JSON.parse(big).marks[0].title.length > 100, JSON.parse(big).marks.at(-1).title], [BOOKMARK_CAP, true, '']);
eq('...and the same text on the other device', text(over(long(BOOKMARK_CAP), list([]))), big);
eq('a list that cannot fit is not sent', text(long(BOOKMARK_CAP, { itemGuid: 'g'.repeat(900) })), null);
const goneMany = list([], [...Array(500).keys()].map((i) => ({ id: `g${i}`, gone: NOW - i })));
eq('the newest removals are told', JSON.parse(text(goneMany)).gone.length, SYNC_GONE_CAP);
eq('...with the same text on the other device', text(over(goneMany, list([]))), text(goneMany));
eq('an old removal is not told any more', JSON.parse(text(list([], [{ id: 'a', gone: NOW - SYNC_GONE_MS }]))).gone, []);
eq('an old title from one device fills an empty one', mergeBookmarks(list([mark('a', 10, { episodeTitle: '' })]), list([mark('a', 10)])).marks[0].episodeTitle, 'Episode a');

console.log('\n5. A note is not trusted');
for (const [label, v] of [['no JSON', 'x'], ['no object', '3'], ['nothing', 'null'], ['a later version', '{"v":2,"marks":[],"gone":[]}'], ['no lists', '{"v":1}']]) eq(`${label}: it cannot be read, so nothing goes over it`, readBookmarkNote(v), null);
const bad = [null, 3, {}, { id: 'a' }, { id: 'a', at: 1, t: -1, feed: 'f', item: 'i' }, { id: 'a', at: 1.5, t: 1, feed: 'f', item: 'i' }, { id: 'x'.repeat(65), at: 1, t: 1, feed: 'f', item: 'i' }, { id: 'a', at: 1, t: 1, feed: 'f'.repeat(201), item: 'i' }];
eq('bad rows are left out, a good one stays', readBookmarkNote(JSON.stringify({ v: 1, marks: [...bad, { id: 'ok', at: 1, t: 1, feed: 'f', item: 'i' }], gone: [null, ['a'], ['a', 'b'], ['a', 5]] })), { marks: [{ id: 'ok', at: 1, t: 1, feedGuid: 'f', itemGuid: 'i', episodeTitle: '', showTitle: '' }], gone: [{ id: 'a', gone: 5 }] });
eq('an address in a note is not taken', /evil/.test(JSON.stringify(readBookmarkNote('{"v":1,"marks":[{"id":"a","at":1,"t":1,"feed":"f","item":"i","v":"main","enclosureUrl":"https://evil.example/a","image":"https://evil.example/b"}],"gone":[]}'))), false);
eq('not more rows than the cap', readBookmarkNote(JSON.stringify({ v: 1, gone: [], marks: [...Array(900).keys()].map((i) => ({ id: `${i}`, at: 1, t: 1, feed: 'f', item: 'i' })) })).marks.length, SYNC_READ_CAP);

const FILE = 'lib/community/bookmark-rules.ts';
const problems = importFreeProblems(FILE);
if (problems.length) { failures += 1; console.error(explainImportFree(FILE, problems)); } else console.log(`  ok    ${FILE} imports nothing`);
console.log(failures ? `\n${failures} bookmark-sync check(s) FAILED.` : '\nAll bookmark-sync checks passed.');
process.exit(failures ? 1 : 0);
