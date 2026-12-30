// "Sync my bookmarks" (alpha only): how two devices' lists of clip bookmarks become one, and what
// the private note says. `lib/community/bookmark-rules.ts` holds those rules, and this runs that file.
//
// Usage:
//   npm run check:bookmarksync
//
// WHAT IT GUARDS. Two devices write over one event, and nobody sees it happen:
//   - a merge that prefers one LIST over the other drops what the other device added;
//   - a removal that is not told comes back from the other device, again and again;
//   - a compare that differs between two devices with the same bookmarks makes them send to each
//     other without end, and a remote signer is asked each time;
//   - an address of a file or a picture in the note can be the key of a private feed.
// The wiring (reads, the signer, the switch, the accounts) is `npm run e2e:bookmarksync`.
import {
  BOOKMARK_CAP, SYNC_GONE_CAP, SYNC_GONE_MS, SYNC_MAX_BYTES, SYNC_READ_CAP, bookmarkNoteText, mergeBookmarks, putBackBookmark,
  readBookmarkNote, readBookmarks, removeBookmark, sameBookmarks,
} from '../lib/community/bookmark-rules.ts';
import { nip46RequestFits } from '../lib/nostr/nip46-errors.ts';
import { escapeJsonForAmber } from '../lib/nostr/amber-safe-text.ts';
import { generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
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
const same = (a, b, goes = all) => sameBookmarks(a, b, goes);
/** The rows of a note, by name. */
const rowsOf = (t) => { const v = JSON.parse(t); return v.marks.map((m) => ({ id: m[0], title: m[8], show: v.shows[m[4]] })); };
const text = (s, goes = all, now = NOW, theirs = null) => bookmarkNoteText(s, goes, now, 'App', theirs);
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
eq('this and nothing else', JSON.parse(text(list([full]))), { v: 1, app: 'App', shows: [['feed-1', 'Show']], marks: [['a', 10, 0, 200, 0, 'item-a', 3600, 'alternate', 'Episode a']], gone: [] });
eq('one that may not go is not in it', rowsOf(text(list([full, mark('b', 5)]), (b) => b.id !== 'a')).map((m) => m.id), ['b']);
const there = over(list([full]), list([]));
eq('the other device knows the place and the kind of file', [there.marks[0].t, there.marks[0].video, there.marks[0].durationSec], [200, { file: 'alternate' }, 3600]);
eq('...and keeps it on its disk', readBookmarks(JSON.parse(JSON.stringify(there))), there);
eq('what this device knows of its own file stays', over(there, list([full])).marks[0].enclosureUrl, full.enclosureUrl);

console.log('\n4. The same bookmarks: nothing is sent');
eq('after one trip', same(over(list([full, mark('b', 5)]), list([])), list([full, mark('b', 5)])), true);
eq('one that stays here is no reason to send', same(list([full, mark('b', 5)]), list([mark('b', 5)]), (b) => b.id === 'b'), true);
eq('one more, one less, one put back: each is a reason', [list([full]), list([full, mark('b', 5), mark('c', 4)]), list([full, mark('b', 5, { back: 9 })])].map((s) => same(s, list([full, mark('b', 5)]))), [false, false, false]);
eq('a removal of one that the other list does not have is none', same(list([full], [{ id: 'z', gone: NOW - 5 }]), list([full])), true);
const odd = list([mark('a', 10, { itemGuid: 'g'.repeat(2001) }), mark('b', 9, { feedGuid: 'f'.repeat(201) }), mark('c', 8, { durationSec: 0.4 }), mark('d', 7, { episodeTitle: '😀'.repeat(90) })]);
eq('one that the reader would drop is not sent, again and again', same(odd, over(odd, list([]))), true);
const times = readBookmarks({ marks: [mark('a', 10.5, { back: 11.5 }), mark('b', 2 ** 60), mark('c', 0), mark('d', 7)], gone: [{ id: 'z', gone: 9.5 }] });
eq('a time that is no whole number is one after the disk', [times.marks[0].at, times.marks[0].back, times.gone[0].gone], [10, 11, 9]);
eq('...and an impossible one stays on the device, with no end of sending', [rowsOf(text(times)).map((m) => m.id), same(times, over(times, list([])))], [['a', 'd'], true]);
eq('...and the others are', rowsOf(text(odd)).map((m) => m.id), ['c', 'd']);
// Permalinks as guids, a show for every fourth one, long titles, and as many removals as are told.
const long = (n, x = {}) => list([...Array(n).keys()].map((i) => mark(`${String(i).padStart(4, '0')}${'x'.repeat(14)}`, NOW - i, { feedGuid: `${String(i >> 2).padStart(4, '0')}${'f'.repeat(32)}`, itemGuid: `https://show.example/?p=${String(i).padStart(50, '0')}`, episodeTitle: `Ep ${i}? ${'é'.repeat(150)}`, showTitle: 'S'.repeat(150), ...x })),
  [...Array(500).keys()].map((i) => ({ id: `g${String(i).padStart(17, '0')}`, gone: NOW - i })));
const full200 = long(BOOKMARK_CAP); const big = text(full200);
eq('a full list fits, as it goes to the signer', !!big && new TextEncoder().encode(escapeJsonForAmber(big)).length <= SYNC_MAX_BYTES, true);
{
  const sk = generateSecretKey(); const key = nip44.v2.utils.getConversationKey(sk, getPublicKey(sk));
  const atMost = nip44.v2.encrypt('x'.repeat(SYNC_MAX_BYTES), key);
  eq('...and a remote signer can encrypt, sign and open the biggest one', [nip46RequestFits('nip44_encrypt', [getPublicKey(sk), escapeJsonForAmber(big)]), nip46RequestFits('sign_event', [JSON.stringify({ kind: 30078, created_at: 1790000000, tags: [['d', 'boostmebitch:bookmarks']], content: atMost })]), nip46RequestFits('nip44_decrypt', [getPublicKey(sk), atMost])], [true, true, true]);
}
const rows = rowsOf(big);
eq('...with every bookmark, and the titles of the newest', [rows.length, rows[0].title.length > 100, rows[0].show[1].length > 100, rows.at(-1).title], [BOOKMARK_CAP, true, true, '']);
eq('...and at least 50 removals', JSON.parse(big).gone.length >= 50, true);
eq('the other device has the same', same(over(full200, list([])), readBookmarkNote(big)), true);
{
  // The other device adds an old one: it has no titles for the cut rows, so other titles fit there.
  const theirs = mergeBookmarks(list([mark('mine-is-old', 3)]), readBookmarkNote(big));
  const back = mergeBookmarks(full200, readBookmarkNote(text(theirs)));
  eq('...also when that one has an old one of its own: one note, and no answer to it', [same(theirs, readBookmarkNote(big)), same(back, readBookmarkNote(text(theirs)))], [false, true]);
  const noTitles = list(full200.marks.map((b) => ({ ...b, episodeTitle: '', showTitle: '' })), full200.gone);
  eq('...and titles alone are no reason to send', [text(noTitles) === big, same(noTitles, full200)], [false, true]);
}
eq('a list that cannot fit is not sent', text(long(BOOKMARK_CAP, { itemGuid: 'g'.repeat(900) })), null);
const goneMany = list([], [...Array(500).keys()].map((i) => ({ id: `g${i}`, gone: NOW - i })));
eq('the newest removals are told', JSON.parse(text(goneMany)).gone.length, SYNC_GONE_CAP);
eq('...and the other device has the same', same(goneMany, readBookmarkNote(text(goneMany))), true);
eq('an old removal is not told any more', JSON.parse(text(list([], [{ id: 'a', gone: NOW - SYNC_GONE_MS }]))).gone, []);
{
  const old = list([], [{ id: 'a', gone: NOW - SYNC_GONE_MS * 2 }]);
  eq('...but always to the device that still has the row', JSON.parse(text(old, all, NOW, list([mark('a', 10)]))).gone, [['a', NOW - SYNC_GONE_MS * 2]]);
  const heavy = { ...long(BOOKMARK_CAP, { itemGuid: `https://show.example/${'p'.repeat(105)}` }) };
  const oldest = heavy.gone.at(-1).id;
  const cut = (theirs) => JSON.parse(text(heavy, all, NOW, theirs)).gone.map((g) => g[0]);
  eq('...also when there is no room for all of them', [cut(null).length < SYNC_GONE_CAP, cut(null).includes(oldest), cut(list([mark(oldest, 1)])).includes(oldest)], [true, false, true]);
}
{
  // Three devices, away for up to 400 days, with full lists: in the end nobody has a reason to send.
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  let big3 = 0, loud = 0, apart = 0, trimmed = 0, late = 0;
  for (let round = 0; round < 300; round += 1) {
    const guid = `https://show.example/${'p'.repeat(round % 3 ? 20 : 110)}`;
    const many = round % 3 ? 5 : 185;
    const first = list([...Array(many).keys()].map((i) => mark(`r${i}`, 1000 + i, { itemGuid: `${guid}${i}`, episodeTitle: 'T'.repeat(rnd(200)) })));
    const all3 = [0, 1, 2].map(() => mergeBookmarks(first, list([])));
    let note = null; let now = NOW;
    const made = new Map(first.marks.map((b) => [b.id, b])); const make = (b) => { made.set(b.id, b); return b; };
    // One look of one device, as `cycle` does it. True: it sent.
    const look = (i) => {
      const theirs = note === null ? null : readBookmarkNote(note);
      if (theirs) all3[i] = mergeBookmarks(all3[i], theirs, now);
      if (theirs && same(all3[i], theirs)) return false;
      const next = text(all3[i], all, now, theirs);
      if (next === null) { big3 += 1; return false; }
      note = next;
      return true;
    };
    for (let step = 0; step < 40; step += 1) {
      now += rnd(20) * 86_400_000;
      const i = rnd(3); const s = all3[i]; const what = rnd(5);
      if (what === 0) look(i);
      else if (what === 1 && s.marks.length < BOOKMARK_CAP) all3[i] = { ...s, marks: [make(mark(`n${round}-${step}`, now, { itemGuid: guid })), ...s.marks] };
      else if (what === 2 && s.gone.length) all3[i] = putBackBookmark(s, made.get(s.gone[0].id), now);
      else if (s.marks.length) for (let k = rnd(9); k >= 0 && all3[i].marks.length; k -= 1) all3[i] = removeBookmark(all3[i], all3[i].marks[rnd(all3[i].marks.length)].id, now);
    }
    for (let k = 0; k < 4; k += 1) for (const i of [0, 1, 2]) look(i);
    if ([0, 1, 2].some((i) => look(i))) loud += 1;
    if (new Set(all3.map((s) => s.marks.map((b) => b.id).sort().join())).size !== 1) apart += 1;
    if (JSON.parse(note).gone.length < Math.min(all3[0].gone.length, SYNC_GONE_CAP)) trimmed += 1;
    if (all3.some((s) => s.gone.some((g) => now - g.gone > SYNC_GONE_MS))) late += 1;
  }
  eq('300 rounds of three devices: all are silent and the same in the end', [loud, apart], [0, 0]);
  eq('...with old removals and full lists among them, and none too big', [trimmed > 20, late > 20, big3], [true, true, 0]);
}
{
  const away = list([mark('a', 10)]), old = list([], [{ id: 'a', gone: NOW - SYNC_GONE_MS * 2 }]);
  eq('...and it is a removal of now, so the next device tells it too', mergeBookmarks(old, away, NOW).gone, [{ id: 'a', gone: NOW }]);
  eq('...but one of today keeps its time', mergeBookmarks(list([], [{ id: 'a', gone: NOW - 5000 }]), away, NOW).gone, [{ id: 'a', gone: NOW - 5000 }]);
}
eq('an old title from one device fills an empty one', mergeBookmarks(list([mark('a', 10, { episodeTitle: '' })]), list([mark('a', 10)])).marks[0].episodeTitle, 'Episode a');

console.log('\n5. A note is not trusted');
for (const [label, v] of [['no JSON', 'x'], ['no object', '3'], ['nothing', 'null'], ['a later version', '{"v":2,"shows":[],"marks":[],"gone":[]}'], ['no lists', '{"v":1}']]) eq(`${label}: it cannot be read, so nothing goes over it`, readBookmarkNote(v), null);
const note = (marks, gone = [], shows = [['f', 'S'], ['f'.repeat(201), ''], 7, [null]]) => readBookmarkNote(JSON.stringify({ v: 1, shows, marks, gone }));
const good = ['ok', 1, 0, 1, 0, 'i', 0, '', ''];
const bad = [null, 3, {}, [], ['a'], ['a', 1, 0, -1, 0, 'i'], ['a', 1.5, 0, 1, 0, 'i'], ['x'.repeat(65), 1, 0, 1, 0, 'i'], ['a', 1, 0, 1, 1, 'i'], ['a', 1, 0, 1, 2, 'i'], ['a', 1, 0, 1, 3, 'i'], ['a', 1, 0, 1, 9, 'i'], ['a', 1, 0, 1, '0', 'i'], ['a', 1, 0, 1, '__proto__', 'i']];
eq('bad rows are left out, a good one stays', note([...bad, good], [null, ['a'], ['a', 'b'], ['a', 5]]), { marks: [{ id: 'ok', at: 1, t: 1, feedGuid: 'f', itemGuid: 'i', episodeTitle: '', showTitle: 'S' }], gone: [{ id: 'a', gone: 5 }] });
eq('an address in a note is not taken', /evil/.test(JSON.stringify(note([['a', 1, 0, 1, 0, 'i', 0, 'https://evil.example/a', '', 'https://evil.example/b']]))), false);
eq('not more rows than the cap', note([...Array(900).keys()].map((i) => [`${i}`, 1, 0, 1, 0, 'i', 0, '', ''])).marks.length, SYNC_READ_CAP);

const FILE = 'lib/community/bookmark-rules.ts';
const problems = importFreeProblems(FILE);
if (problems.length) { failures += 1; console.error(explainImportFree(FILE, problems)); } else console.log(`  ok    ${FILE} imports nothing`);
console.log(failures ? `\n${failures} bookmark-sync check(s) FAILED.` : '\nAll bookmark-sync checks passed.');
process.exit(failures ? 1 : 0);
