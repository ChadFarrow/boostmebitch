// `npm run check:demunew` — when an album on /demu last had something NEW
// (lib/demu-new.ts): what moves an album to the top, and above all what must not. The
// REAL module, so it must stay import-free.
//
// Chad, 2026-12-03: "if an album adds a track it should be at the top. anything new needs
// to be at the top." The facts in the vectors are Podcast Index's, read that day: a track's
// row id never changes and only grows, `dateCrawled` is the last READ of the feed, and an
// old row stays when a track is uploaded again.
import {
  DEMU_CLOCK_FEEDS, DEMU_NEW_SPAN, demuClock, demuDatesInHand, demuKnownIn, demuKnownKey, demuKnownOut, demuNewness, demuOlderRecords, demuRowTime,
} from '../lib/demu-new.ts';
import { looseName } from '../lib/demu.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg, got) => {
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
const check = (msg, cond, got) => (cond ? ok(msg) : fail(msg, got));
const is = (msg, got, want) => check(msg, JSON.stringify(got) === JSON.stringify(want), got);

const problems = importFreeProblems('lib/demu-new.ts');
if (problems.length) fail(explainImportFree('lib/demu-new.ts', problems));
else ok('lib/demu-new.ts is import-free');

const H = 3600;
const D = 24 * H;
const NOW = Date.UTC(2026, 11, 3, 20, 0, 0) / 1000;
// Two million ids an hour, as on 2026-12-03, so id and time convert both ways.
const ID0 = 64_117_000_000;
const idAt = (sec) => ID0 + Math.round(((sec - NOW) / H) * 2_000_000);
const clockRow = (sec, extra = {}) => ({ id: idAt(sec), feedId: DEMU_CLOCK_FEEDS[0], datePublished: sec - 600, dateCrawled: sec, ...extra });
const CLOCK_ROWS = Array.from({ length: 250 }, (_, i) => clockRow(NOW - i * D - 10 * H));
// The table in the module is on the real ids; these vectors use their own, so only live points near NOW matter.
const CLOCK = demuClock(CLOCK_ROWS, NOW);
const near = (a, b, tol = 6 * H) => Math.abs(a - b) <= tol;

// ── The clock ────────────────────────────────────────────────────────────────
check('the clock reads', CLOCK.length > 200, CLOCK.length);
check('a row between two points gets the time between them', near(demuRowTime(CLOCK, { id: idAt(NOW - 3 * D), feedId: 1 }, NOW), NOW - 3 * D, H));
check('it rises with the id', CLOCK.every((p, i) => !i || (p[0] > CLOCK[i - 1][0] && p[1] >= CLOCK[i - 1][1])));
is('no rows: no clock', demuClock([], NOW), []);
is('a clock that stopped eight days ago is no clock', demuClock([clockRow(NOW - 8 * D)], NOW), []);
check('one that stopped six days ago is', demuClock([clockRow(NOW - 6 * D)], NOW).length > 0);
is('rows PI stored long after their release tell no time', demuClock([clockRow(NOW - D, { datePublished: NOW - 30 * D })], NOW), []);
is('nor do rows with no dates', demuClock([{ id: 1, feedId: 2 }], NOW), []);
is('nor a row from the future', demuClock([clockRow(NOW + 5 * D)], NOW), []);
{
  // An episode stored again: a late id with an early time would pull every later row back.
  const bad = { id: idAt(NOW - 5 * D) + 1, feedId: 1, datePublished: NOW - 90 * D - 60, dateCrawled: NOW - 90 * D };
  const c = demuClock([...CLOCK_ROWS, bad], NOW);
  check('one wrong row does not bend the clock', near(demuRowTime(c, { id: idAt(NOW - 2 * D), feedId: 1 }, NOW), NOW - 2 * D, H) && c.every((p, i) => !i || p[1] >= c[i - 1][1]));
}
check('after the last point, the last read: the row is a few hours old', demuRowTime(CLOCK, { id: idAt(NOW - H), feedId: 1, dateCrawled: NOW - H }, NOW) === NOW - H);
check('never later than now', demuRowTime(CLOCK, { id: idAt(NOW), feedId: 1, dateCrawled: NOW + 9 * D }, NOW) === NOW);
check('before the first point: that point, never 1970 and never now', demuRowTime(CLOCK, { id: 5, feedId: 1, dateCrawled: NOW }, NOW) === CLOCK[0][1]);

// ── Albums ───────────────────────────────────────────────────────────────────
let n = 0;
const track = (feedId, stored, extra = {}) => {
  n += 1;
  return { id: idAt(stored) + n, feedId, guid: `guid-${n}`, title: `Song ${n}`, enclosureUrl: `https://a.example/${n}.mp3`, datePublished: stored, dateCrawled: stored, ...extra };
};
const album = (id, extra = {}) => ({ id, podcastGuid: `G-${id}`, title: `Album ${id}`, ...extra });
const run = (albums, rows, { clock = CLOCK, known = new Map(), before = new Map(), now = NOW } = {}) => {
  const r = demuNewness({ albums, rows: new Map(Object.entries(rows).map(([k, v]) => [Number(k), v])), clock, known, before, nowSec: now, titleKey: looseName });
  return { ...r, by: new Map(r.albums.map((a) => [a.id, a])), hand: new Map(r.albums.map((a) => [demuKnownKey(a), a])) };
};

console.log('What goes to the top');
const OLD = [1, 2, 3].map(() => track(10, NOW - 200 * D));
{
  const r = run([album(10)], { 10: [...OLD, track(10, NOW - 4 * H, { datePublished: NOW - 290 * D })] });
  check('a track added today with a song date of ten months ago (Strange Love)', near(r.by.get(10).seenAt, NOW - 4 * H), r.by.get(10));
  is('it says so: 1 new track', r.by.get(10).newTracks, 1);
  for (const [why, datePublished] of [['no date', undefined], ['a date of 0', 0], ['a date next year', NOW + 365 * D]]) {
    const x = run([album(10)], { 10: [...OLD, track(10, NOW - 4 * H, { datePublished })] });
    check(`and with ${why}`, near(x.by.get(10).seenAt, NOW - 4 * H) && x.by.get(10).newTracks === 1, x.by.get(10));
  }
  const two = run([album(10)], { 10: [...OLD, track(10, NOW - 5 * D), track(10, NOW - 4 * H)] });
  is('two in one week: 2 new tracks', two.by.get(10).newTracks, 2);
  const far = run([album(10)], { 10: [...OLD, track(10, NOW - 30 * D), track(10, NOW - 4 * H)] });
  is('one last month does not count with it', far.by.get(10).newTracks, 1);
  const fresh = run([album(11)], { 11: [track(11, NOW - 27 * H, { datePublished: NOW - 235 * D })] });
  check('a new album with an old song date (Right Said Fred)', near(fresh.by.get(11).seenAt, NOW - 27 * H) && !('newTracks' in fresh.by.get(11)), fresh.by.get(11));
  const growing = run([album(11)], { 11: [track(11, NOW - 3 * D), track(11, NOW - H)] });
  check('a three-day-old album that gets a track is still a new album, at the new track\'s time', near(growing.by.get(11).seenAt, NOW - H) && !('newTracks' in growing.by.get(11)), growing.by.get(11));
}

console.log('What must not move an album');
{
  const reread = OLD.map((t) => ({ ...t, dateCrawled: NOW - 60 }));
  const a = run([album(10)], { 10: OLD }).by.get(10);
  is('a feed edit, a podping, a re-crawl: every row read again, no new row (Demolition)', run([album(10)], { 10: reread }).by.get(10), a);
  is('new song dates on the same rows', run([album(10)], { 10: OLD.map((t) => ({ ...t, datePublished: NOW })) }).by.get(10), a);
  is('new titles on the same rows', run([album(10)], { 10: OLD.map((t) => ({ ...t, title: `${t.title} (Remastered)` })) }).by.get(10), a);
  const again = (change) => run([album(10)], { 10: [...OLD, ...OLD.map((t) => ({ ...t, id: idAt(NOW - 2 * H) + t.id % 1000, dateCrawled: NOW - 60, ...change(t) }))] }).by.get(10);
  is('every guid changed: PI stores the tracks again under new ids (Rise Again)', again((t) => ({ guid: `new-${t.guid}` })).seenAt, a.seenAt);
  is('every file moved, guids kept', again((t) => ({ enclosureUrl: `https://b.example/${t.title}.mp3` })).seenAt, a.seenAt);
  is('files and titles changed, guids kept', again((t) => ({ enclosureUrl: `https://d.example/${t.title}`, title: `Take two of ${t.title}` })).seenAt, a.seenAt);
  is('guids and files changed, titles kept (The Middle, Live at Rockpile)', again((t) => ({ guid: `new-${t.guid}`, enclosureUrl: `https://b.example/${t.title}` })).seenAt, a.seenAt);
  check('case and punctuation of a title are not a new title', again((t) => ({ guid: `x${t.guid}`, enclosureUrl: `https://c.example/${t.title}`, title: t.title.toUpperCase() + '!' })).seenAt === a.seenAt);
  is('a row with no guid, file or title is its own track and never joins another', run([album(10)], { 10: [...OLD, { id: idAt(NOW - 100 * D), feedId: 10 }, { id: idAt(NOW - 90 * D), feedId: 10 }] }).by.get(10).newTracks !== undefined, true);
  const moved = run([album(12)], { 12: [track(12, NOW - 21 * D, { guid: 'tea', title: 'Tea Song' }), track(99, NOW - 350 * D, { guid: 'tea', title: 'Tea Song' })] });
  check('the same album at a new address: the older record\'s rows date it (Tea Song)', moved.by.get(12).seenAt < NOW - 200 * D, moved.by.get(12));
}

console.log('Not read is not "nothing new", and never "new"');
{
  const hand = new Map([['g-10', { seenAt: NOW - 3 * D, newTracks: 2 }]]);
  is('tracks not read: the date in hand', run([album(10)], {}, { before: hand }).by.get(10), { ...album(10), seenAt: NOW - 3 * D, newTracks: 2 });
  is('clock not read: the date in hand, though the tracks were', run([album(10)], { 10: OLD }, { clock: [], before: hand }).by.get(10).seenAt, NOW - 3 * D);
  is('nothing in hand either: no date, never today', run([album(10)], {}).by.get(10), album(10));
  const first = run([album(10)], {});
  const later = run([album(10)], { 10: OLD }, { known: first.known, before: first.hand });
  check('an album that could not be read the first time is not "new to the list" the next', later.by.get(10).seenAt < NOW - 100 * D, later.by.get(10));
  const other = run([album(20)], { 20: [track(20, NOW - 50 * D)] });
  const inHand = new Map([...other.hand, ['g-13', { seenAt: NOW - 600 }]]);
  is('also with a memory of the other albums, and its tracks not read: it is not new a second time',
    run([album(20), album(13)], { 20: [track(20, NOW - 50 * D)] }, { known: other.known, before: inHand }).by.get(13).seenAt, NOW - 600);
  is('an old answer\'s date is not carried over a read one', run([album(10, { seenAt: 5, newTracks: 9 })], { 10: OLD }).by.get(10).newTracks, undefined);
  const added = run([album(13)], {}, { before: new Map([['g-13', { seenAt: NOW - 600 }]]) });
  is('an album the new-feed check added keeps the second PI added it', added.by.get(13).seenAt, NOW - 600);
  const empty = run([album(13)], { 13: [] }, { before: new Map([['g-13', { seenAt: NOW - 600 }]]) });
  is('also with no track yet', empty.by.get(13).seenAt, NOW - 600);
}

{
  // It joined ten days ago, and got a track three hours ago.
  const joined = new Map([['g-10', { listed: NOW - 10 * D, seen: NOW, tracks: new Map() }]]);
  const hand = new Map([['g-10', { seenAt: NOW - 3 * H, newTracks: 1 }]]);
  const want = { ...album(10), seenAt: NOW - 3 * H, newTracks: 1 };
  is('an album that joined late keeps its newer date: tracks not read', run([album(10)], {}, { known: joined, before: hand }).by.get(10), want);
  is('clock not read', run([album(10)], { 10: OLD }, { known: joined, before: hand, clock: [] }).by.get(10), want);
  is('and with nothing newer in hand, the day it joined', run([album(10)], {}, { known: joined, before: new Map([['g-10', { seenAt: NOW - 90 * D, newTracks: 4 }]]) }).by.get(10), { ...album(10), seenAt: NOW - 10 * D });
  is('a refresh that could not date anything keeps what is in hand', demuDatesInHand([album(10, { seenAt: 5 }), album(11)], hand), [want, album(11)]);
}

console.log('A second rebuild, and a lost store');
{
  const albums = [album(10), album(11), album(12)];
  const rows = { 10: [...OLD, track(10, NOW - 4 * H)], 11: [track(11, NOW - 27 * H)], 12: [track(12, NOW - 60 * D), track(12, NOW - 9 * D)] };
  const a = run(albums, rows);
  const b = run(albums, rows, { known: a.known, before: a.hand, now: NOW + 6 * H });
  is('six hours later nothing moved', b.albums, a.albums);
  is('with the store empty nothing moved either', run(albums, rows, { now: NOW + 6 * H }).albums, a.albums);
  const stored = demuKnownIn(JSON.parse(JSON.stringify(demuKnownOut(a.known))));
  is('and nothing from a stored memory', run(albums, rows, { known: stored, before: a.hand }).albums, a.albums);
  // An edit an hour after the newest row: its clock has no later point yet, so only the memory holds it.
  const edit = { ...rows, 10: rows[10].map((t) => ({ ...t, dateCrawled: NOW + 5 * H })) };
  is('an edit right after a new track does not push the album up again', run(albums, edit, { known: a.known, before: a.hand, now: NOW + 6 * H }).by.get(10).seenAt, a.by.get(10).seenAt);
}

console.log('A track that goes and comes back');
{
  const song = track(10, NOW - 20 * D);
  const a = run([album(10)], { 10: [...OLD, song] });
  const gone = run([album(10)], { 10: OLD }, { known: a.known, before: a.hand });
  check('gone: the album is dated by what it has', gone.by.get(10).seenAt < a.by.get(10).seenAt);
  const back = run([album(10)], { 10: [...OLD, { ...song, id: idAt(NOW - H), dateCrawled: NOW - H }] }, { known: gone.known, before: gone.hand });
  is('back under a new row: where it was, not at the top', back.by.get(10).seenAt, a.by.get(10).seenAt);
  const renamed = run([album(10)], { 10: [...OLD, { ...song, id: idAt(NOW - H), guid: 'other', title: 'Other name' }] }, { known: gone.known, before: gone.hand });
  is('back with another guid and title but the same file: the same', renamed.by.get(10).seenAt, a.by.get(10).seenAt);
  const whole = run([album(10)], { 10: OLD.map((t) => ({ ...t, id: idAt(NOW - H) + t.id % 1000 })) }, { known: a.known, before: a.hand });
  check('every row deleted and stored again: the same', whole.by.get(10).seenAt < NOW - 100 * D, whole.by.get(10));
}

console.log('A feed that changes its address, guid or id');
{
  const a = run([album(10), album(20)], { 10: OLD, 20: [track(20, NOW - 50 * D)] });
  const movedRows = OLD.map((t) => ({ ...t, id: idAt(NOW - H) + t.id % 1000, feedId: 77, guid: `moved-${t.guid}` }));
  const r = run([album(77, { podcastGuid: 'another-guid' }), album(20)], { 77: movedRows, 20: [track(20, NOW - 50 * D)] }, { known: a.known, before: a.hand });
  check('a new guid and a new id with the same files, the old one gone: not new', r.by.get(77).seenAt < NOW - 100 * D, r.by.get(77));
  check('the memory is copied to the new name, not taken from the old one', r.known.get('g-10').tracks.size === 9 && r.known.get('another-guid').tracks.size > 9, [...r.known.keys()]);
  const single = run([album(10), album(20), album(78)], { 10: OLD, 20: [track(20, NOW - 50 * D)], 78: [{ ...OLD[0], id: idAt(NOW - H), feedId: 78, dateCrawled: NOW - H }] }, { known: a.known, before: a.hand });
  check('a single of a song on an album that is still listed is a release of its own', near(single.by.get(78).seenAt, NOW - H), single.by.get(78));
  is('the name is the guid in lower case, else the id', [demuKnownKey({ id: 5, podcastGuid: ' ABC ' }), demuKnownKey({ id: 5 })], ['abc', 'id:5']);
}

{
  const a = run([album(10), album(20)], { 10: OLD, 20: [track(20, NOW - 50 * D)] });
  const movedRows = OLD.map((t) => ({ ...t, id: idAt(NOW - H) + t.id % 1000, feedId: 77, guid: `moved-${t.guid}`, dateCrawled: NOW - H }));
  // The new-feed check put it on the list first, dated by the second PI added it.
  const hand = new Map([...a.hand, ['another-guid', { seenAt: NOW - H }]]);
  const r = run([album(77, { podcastGuid: 'another-guid' }), album(20)], { 77: movedRows, 20: [track(20, NOW - 50 * D)] }, { known: a.known, before: hand });
  check('the same after the new-feed check added it: the rebuild puts it back', r.by.get(77).seenAt < NOW - 100 * D, r.by.get(77));
  const unread = run([album(77, { podcastGuid: 'another-guid' }), album(20)], { 20: [track(20, NOW - 50 * D)] }, { known: a.known, before: a.hand });
  check('its tracks not read: not called new', !unread.by.get(77).seenAt, unread.by.get(77));
}
{
  const copycat = [track(99, NOW - H, { title: 'Not theirs' })];
  const r = run([album(10)], { 10: [...OLD, ...copycat] });
  const a = run([album(10)], { 10: OLD });
  is('a track that only another record with this guid has adds nothing', r.by.get(10), a.by.get(10));
  check('nor is it remembered', JSON.stringify(demuKnownOut(r.known)) === JSON.stringify(demuKnownOut(a.known)));
}

{
  const a = run([album(10)], { 10: OLD });
  const mine = track(10, NOW - H);
  // A row of another record that has the new track's guid and an old track's title.
  const r = run([album(10)], { 10: [...OLD, mine, { ...OLD[0], id: idAt(NOW - 2 * H), feedId: 99, guid: mine.guid, dateCrawled: NOW - 2 * H }] });
  check('another record cannot join a new track to an old one', near(r.by.get(10).seenAt, NOW - 2 * H) && r.by.get(10).newTracks === 1, [r.by.get(10), a.by.get(10)]);
  // A feed's author can chain rows: each shares its guid with one and its file with the next.
  const N = 20_000;
  const chain = [
    ...Array.from({ length: N }, (_, i) => ({ id: idAt(NOW - 100 * D) + i, feedId: 70, guid: `c${i}`, enclosureUrl: `https://c.example/${i}` })),
    ...Array.from({ length: N - 1 }, (_, i) => ({ id: idAt(NOW - 90 * D) + i, feedId: 70, guid: `c${i}`, enclosureUrl: `https://c.example/${i + 1}` })),
  ];
  const began = Date.now();
  const long = run([album(70)], { 70: chain });
  check('a chain of 20,000 rows is one track, quickly, with no stack overflow', long.known.get('g-70').tracks.size === 1200 && near(long.by.get(70).seenAt, NOW - 100 * D) && !('newTracks' in long.by.get(70)) && Date.now() - began < 2000, [long.by.get(70), Date.now() - began]);
}

console.log('The older records of an album');
{
  const rec = (id, podcastGuid = 'G-500') => ({ id, podcastGuid });
  const of = (rows, albums = [album(500)]) => [...demuOlderRecords(albums, rows)];
  is('the same guid in any case, at a lower id', of([rec(400, 'g-500'), rec(500), rec(410, 'other')]), [[500, [400]]]);
  is('never one Podcast Index got later: anybody can publish that', of([rec(501), rec(900_000)]), []);
  is('the oldest three of many', of([rec(403), rec(401), rec(404), rec(402), rec(402)]), [[500, [401, 402, 403]]]);
  const albums = Array.from({ length: 100 }, (_, i) => album(1000 + i));
  is('60 in all', of(albums.map((a) => rec(a.id - 900, a.podcastGuid)), albums).length, 60);
  is('nothing for an album with no guid, or a row with none', of([{ id: 400 }, { id: 'x', podcastGuid: 'G-500' }, null], [{ id: 500 }, album(500)]), []);
}

console.log('An album PI knew, and the list did not');
{
  const base = run([album(10)], { 10: OLD });
  const late = (id) => [track(id, NOW - 300 * D)];
  const one = run([album(10), album(30)], { 10: OLD, 30: late(30) }, { known: base.known, before: base.hand });
  check('it joins (it added a value block, say): new now, and no track count', one.by.get(30).seenAt === NOW && !('newTracks' in one.by.get(30)), one.by.get(30));
  const next = run([album(10), album(30)], { 10: OLD, 30: late(30) }, { known: one.known, before: one.hand, now: NOW + 6 * H });
  is('and six hours later it still says when it joined', next.by.get(30).seenAt, NOW);
  const ids = [31, 32, 33, 34, 35, 36];
  const flood = run([album(10), ...ids.map((i) => album(i))], { 10: OLD, ...Object.fromEntries(ids.map((i) => [i, late(i)])) }, { known: base.known, before: base.hand });
  check('six at once is a rule that changed: their tracks date them', ids.every((i) => flood.by.get(i).seenAt < NOW - 200 * D), flood.albums.map((a) => a.seenAt));
  const lost = run([album(10), album(30)], { 10: OLD, 30: late(30) });
  check('with no memory nothing is "new to the list"', lost.by.get(30).seenAt < NOW - 200 * D, lost.by.get(30));
  const away = run([album(10)], { 10: OLD }, { known: one.known, before: one.hand });
  const back = run([album(10), album(30)], { 10: OLD, 30: late(30) }, { known: away.known, before: away.hand, now: NOW + 9 * D });
  is('one that leaves and comes back (a feed PI called dead for a day) does not jump', back.by.get(30).seenAt, NOW);
  const shownBefore = run([album(10), album(30)], { 10: OLD, 30: late(30) }, { known: base.known, before: new Map([...base.hand, ['g-30', {}]]) });
  check('one that was on the last list is not new to it, also when the memory has no line for it', shownBefore.by.get(30).seenAt < NOW - 200 * D, shownBefore.by.get(30));
  const five = [31, 32, 33, 34, 35];
  const mixed = run([album(10), ...five.map((i) => album(i)), album(40)], { 10: OLD, ...Object.fromEntries(five.map((i) => [i, late(i)])), 40: [track(40, NOW - 2 * H)] }, { known: base.known, before: base.hand });
  check('an album PI just stored does not count toward the limit', mixed.by.get(31).seenAt === NOW && near(mixed.by.get(40).seenAt, NOW - 2 * H), mixed.albums);
}

console.log('The memory');
{
  const big = Array.from({ length: 401 }, () => track(50, NOW - 40 * D));
  const r = run([album(50)], { 50: big });
  check('an album with over 400 tracks is dated, not remembered track by track', near(r.by.get(50).seenAt, NOW - 40 * D) && r.known.get('g-50').tracks.size === 0);
  const old = new Map([['gone', { listed: 0, seen: NOW - 401 * D, tracks: new Map() }], ['near', { listed: 0, seen: NOW - 399 * D, tracks: new Map() }]]);
  const p = run([album(10)], { 10: OLD }, { known: old, before: new Map([['g-10', {}]]) });
  is('an album off the list for over 400 days is forgotten', [p.known.has('gone'), p.known.has('near')], [false, true]);
  const many = new Map(Array.from({ length: 1600 }, (_, i) => [`k${i}`, { listed: 0, seen: NOW - i, tracks: new Map() }]));
  const cap = run([album(10)], { 10: OLD }, { known: many, before: new Map([['g-10', {}]]) });
  check('it is bounded, and the longest gone go first', cap.known.size === 1500 && cap.known.has('k0') && !cap.known.has('k1599') && cap.known.has('g-10'), cap.known.size);
  // A feed that renames and moves its tracks before every rebuild.
  let mem = new Map([['g-10', { listed: 0, seen: NOW, tracks: new Map([['gkeep', 7]]) }]]);
  const stays = track(60, NOW - 41 * D);
  for (let i = 0; i < 12; i++) {
    const rows = [stays, ...Array.from({ length: 100 }, (_, k) => track(60, NOW - 40 * D, { title: `v${i} ${k}` }))];
    mem = run([album(60)], { 60: rows }, { known: mem, before: new Map([['g-60', {}]]) }).known;
  }
  is('a feed that renames its tracks over and over stays bounded, and its newest names stay',
    [mem.get('g-60').tracks.size, mem.get('g-10').tracks.size], [1200, 1]);
  const back = run([album(60)], { 60: [{ ...stays, id: idAt(NOW - H), dateCrawled: NOW - H }] }, { known: mem, before: new Map([['g-60', {}]]) });
  check('a track it never renamed is still known', back.by.get(60).seenAt < NOW - 40 * D, back.by.get(60));
  const full = new Map(Array.from({ length: 60 }, (_, i) => [`f${i}`, { listed: 0, seen: NOW, tracks: new Map(Array.from({ length: i < 50 ? 900 : 10 }, (_, k) => [`g${k}`, 7])) }]));
  const trimmed = run([album(10)], { 10: OLD }, { known: full, before: new Map([['g-10', {}]]) }).known;
  const total = [...trimmed.values()].reduce((m, v) => m + v.tracks.size, 0);
  check('and all of them together: the largest lose theirs first', total <= 40_000 && total > 35_000 && trimmed.get('f55').tracks.size === 10 && trimmed.get('g-10').tracks.size === 9 && trimmed.size === 61, total);
  is('no memory in an older copy is an empty one', demuKnownIn(undefined), new Map());
  for (const [why, raw] of [
    ['null', null], ['text', 'x'], ['a short row', [['k', 0, 1]]], ['a key that is not text', [[1, 0, 1, []]]],
    ['a time that is not a number', [['k', 0, 'x', []]]], ['a negative time', [['k', -1, 1, []]]], ['an odd list', [['k', 0, 1, ['g1']]]],
    ['a track time that is not a number', [['k', 0, 1, ['g1', 'x']]]], ['a track key that is not text', [['k', 0, 1, [1, 2]]]],
  ]) check(`refused: ${why}`, demuKnownIn(raw) === null);
  is('the input memory is not changed', (() => { const m = new Map(); run([album(10)], { 10: OLD }, { known: m }); return m.size; })(), 0);
  is('a week is the span of one batch of tracks', DEMU_NEW_SPAN, 7 * D);
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall DeMu newness checks passed');
