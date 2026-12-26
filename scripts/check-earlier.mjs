// Pins the pure half of EARLIER, the second list on Podcasts › Following
// (lib/util.ts: `packEarlierRow`, `mergeEarlierRows`, `paintedEarlierRows`,
// `gatherEarlier`).
//
// Usage:
//   npm run check:earlier
//
// Each fails silently on a screen: a daily show that hides every monthly one, an
// episode in both lists, a cleared episode that vanishes, a show that did not
// answer counted as "nothing", or one Podcast Index call per show.
//
// Every vector is replayed against the `naive*` versions at the foot.

import {
  EARLIER_CAP, EARLIER_MAX_FEEDS, EARLIER_PER_SHOW, EARLIER_PI_CALLS, EARLIER_PI_FEEDS, EARLIER_PI_MAX,
  epKey, gatherEarlier, mergeEarlierRows, packEarlierRow, paintedEarlierRows,
} from '../lib/util.ts';
import { replayVectors } from './replay-vectors.mjs';

const NOW = Date.UTC(2026, 11, 25);
const DAY = 86_400;
const nowSec = NOW / 1000;
let failures = 0;
const vectors = [];
const section = (s) => console.log(`\n${s}`);
function compare(label, actual, expected) {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${label}`); return; }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}
const ep = (feedId, days, more = {}) => ({
  id: feedId * 1000 + days, guid: `g-${feedId}-${days}`, feedId, title: `${feedId}/${days}`,
  datePublished: nowSec - days * DAY, enclosureUrl: `https://m.example.invalid/${feedId}-${days}.mp3`, ...more,
});
const titles = (rows) => rows.map((r) => r.title);
const perShow = (rows) => { const n = {}; for (const r of rows) n[r.feedId] = (n[r.feedId] ?? 0) + 1; return n; };
const range = (n, f = (i) => i) => Array.from({ length: n }, (_, i) => f(i));

const KINDS = {
  pack: [(e, own) => packEarlierRow(e, own), (e) => e],
  merge: [(p, f) => titles(mergeEarlierRows(p, f, NOW)), (p, f) => titles(naiveMerge(p, f))],
  count: [(p, f) => perShow(mergeEarlierRows(p, f, NOW)), (p, f) => perShow(naiveMerge(p, f))],
  paint: [(rows, inNew, gone, marks, followed) => titles(paintedEarlierRows(rows, new Set(inNew), new Set(gone), marks, new Map(followed), NOW)),
    (rows) => titles(rows)],
};
function check(kind, label, args, expected, { alsoNaive = false } = {}) {
  compare(label, KINDS[kind][0](...args), expected);
  vectors.push({ label, kind, args, alsoNaive });
}

section('packEarlierRow — what one row keeps');
check('pack', 'no notes, no value block, no chapters',
  [ep(1, 2, { description: 'long', value: { destinations: [{ address: 'x' }] }, chaptersUrl: 'https://c', duration: 60, image: 'https://i' })],
  { id: 1002, guid: 'g-1-2', feedId: 1, title: '1/2', datePublished: nowSec - 2 * DAY, duration: 60, image: 'https://i', enclosureUrl: 'https://m.example.invalid/1-2.mp3' });
check('pack', 'an undated row is not a row', [ep(1, 2, { datePublished: undefined })], null);
check('pack', 'a row with no file is left out', [ep(1, 2, { enclosureUrl: '' })], null);
check('pack', 'a live item is left out', [ep(1, 2, { liveStatus: 'live' })], null);
check('pack', 'a row from NEW EPISODES is kept without a file', [ep(1, 2, { enclosureUrl: '' }), true],
  { id: 1002, guid: 'g-1-2', feedId: 1, title: '1/2', datePublished: nowSec - 2 * DAY, enclosureUrl: '', own: true });
check('pack', 'an endless address is not stored', [ep(1, 2, { enclosureUrl: `https://m/${'x'.repeat(3000)}` })], null);

section('mergeEarlierRows — 90 days, newest first, fair to every show');
check('merge', 'newest first over both', [[ep(1, 5)], [ep(2, 3), ep(2, 9)]], ['2/3', '1/5', '2/9'], { alsoNaive: true });
check('merge', 'the same episode once', [[ep(1, 5)], [ep(1, 5)]], ['1/5']);
check('merge', 'day 91 is gone, day 89 is not', [[ep(1, 91), ep(1, 89)], []], ['1/89']);
check('merge', 'a date months ahead does not hold the top', [[ep(1, -60), ep(1, 5)], []], ['1/5']);
check('merge', 'two shows that both use the guid "1"', [[ep(1, 5, { guid: '1' })], [ep(2, 6, { guid: '1' })]], ['1/5', '2/6'], { alsoNaive: true });
check('count', 'a show keeps its newest share', [range(60, (i) => ep(1, i + 1)), [ep(2, 80)]], { 1: EARLIER_PER_SHOW, 2: 1 });
check('count', 'a row that stood in NEW EPISODES is past that share', [range(EARLIER_PER_SHOW + 5, (i) => ep(1, i + 1, { own: true })), []], { 1: EARLIER_PER_SHOW + 5 }, { alsoNaive: true });
{
  const daily = range(60, (s) => range(EARLIER_PER_SHOW, (d) => ep(100 + s, d + 1))).flat();
  const monthly = range(3, (m) => ep(9, 25 + 30 * m > 89 ? 89 : 25 + 30 * m));
  const kept = mergeEarlierRows(daily, monthly, NOW);
  compare('60 daily shows: the cap holds', kept.length, EARLIER_CAP);
  compare('and the monthly show keeps all of its rows', perShow(kept)[9], 3);
  const cleared = range(12, (s) => range(80, (d) => ep(200 + s, d + 1, { own: true }))).flat();
  compare('960 cleared rows leave a monthly show its newest two', perShow(mergeEarlierRows(cleared, monthly, NOW))[9] >= 2, true);
  vectors.push({ label: 'monthly over the cap', kind: 'count', args: [daily, monthly], alsoNaive: false });
}
check('merge', '`own` survives a later answer for the same episode',
  [[...range(EARLIER_PER_SHOW, (i) => ep(1, i + 1)), ep(1, 60, { own: true })], [ep(1, 60)]],
  [...range(EARLIER_PER_SHOW, (i) => `1/${i + 1}`), '1/60']);

section('paintedEarlierRows — one list or the other');
const followed = [[1, 'show-1'], [2, 'show-2']];
const at = (d) => nowSec - d * DAY;
check('paint', 'a row NEW EPISODES holds is not here', [[ep(1, 2), ep(1, 9)], [epKey(ep(1, 2))], [], { 'show-1': at(2) }, followed], ['1/9']);
check('paint', 'cleared: it is here', [[ep(1, 2), ep(1, 9)], [], [epKey(ep(1, 2))], { 'show-1': at(2) }, followed], ['1/2', '1/9'], { alsoNaive: true });
check('paint', 'newer than the mark waits for NEW EPISODES', [[ep(1, 1), ep(1, 9)], [], [], { 'show-1': at(2) }, followed], ['1/9']);
check('paint', 'past the 7 days a check asks for, no check will bring it: it is here', [[ep(1, 10), ep(1, 6)], [], [], { 'show-1': at(40) }, followed], ['1/10']);
check('paint', 'but not one the reader removed there', [[ep(1, 1)], [], [epKey(ep(1, 1))], { 'show-1': at(2) }, followed], ['1/1'], { alsoNaive: true });
check('paint', 'nor one that stood there', [[ep(1, 1, { own: true })], [], [], { 'show-1': at(2) }, followed], ['1/1'], { alsoNaive: true });
check('paint', 'a show with no mark hides nothing', [[ep(2, 1)], [], [], { 'show-1': at(2) }, followed], ['2/1'], { alsoNaive: true });
check('paint', 'an unfollowed show is gone', [[ep(3, 1), ep(2, 4)], [], [], {}, followed], ['2/4']);

section('gatherEarlier — few calls, and only whole answers count');
/** Podcast Index: newest first over all the ids, cut at `max`. */
const index = (all, log = []) => async (ids) => {
  log.push(ids.length);
  const rows = all.filter((e) => ids.includes(e.feedId)).sort((a, b) => b.datePublished - a.datePublished);
  return { episodes: rows.slice(0, EARLIER_PI_MAX), truncated: rows.length >= EARLIER_PI_MAX };
};
compare('a full answer always holds one whole show', EARLIER_PI_MAX / EARLIER_PI_FEEDS >= EARLIER_PER_SHOW, true);
compare('one request has calls left for a second look', EARLIER_MAX_FEEDS / EARLIER_PI_FEEDS < EARLIER_PI_CALLS, true);
{
  const all = range(5, (s) => range(12, (w) => ep(s + 1, w * 7 + 1))).flat();
  const log = [];
  const r = await gatherEarlier([1, 2, 3, 4, 5], index(all, log));
  compare('5 weekly shows: one call', [r.calls, log, r.covered], [1, [5], [1, 2, 3, 4, 5]]);
  compare('with every row', [...r.byFeed.values()].flat().length, 60);
}
{
  const daily = range(12, (s) => range(89, (d) => ep(s + 1, d))).flat();
  const all = [...daily, ep(50, 70), ep(50, 80), ep(51, 85)];
  const ids = [...range(12, (s) => s + 1), 50, 51, 52];
  const r = await gatherEarlier(ids, index(all));
  compare('12 daily and 2 monthly: two calls', r.calls, 2);
  compare('the monthly rows are there', [r.byFeed.get(50).length, r.byFeed.get(51).length], [2, 1]);
  compare('a daily show brings its share and no more', r.byFeed.get(1).length, EARLIER_PER_SHOW);
  compare('a show with nothing is an ANSWER', [r.covered.includes(52), r.byFeed.get(52)], [true, []]);
  const naive = await index(all)(ids);
  compare('(one plain call would lose the monthly shows)', naive.episodes.some((e) => e.feedId >= 50), false);
}
{
  const all = range(40, (s) => range(300, (d) => ep(s + 1, d % 90, { id: s * 1000 + d }))).flat();
  const r = await gatherEarlier(range(40, (s) => s + 1), index(all));
  compare('40 flooding shows: never past the call limit', r.calls <= EARLIER_PI_CALLS, true);
  compare('and what is not whole is not covered', r.covered.every((id) => r.byFeed.get(id).length === EARLIER_PER_SHOW), true);
}
{
  let n = 0;
  const all = range(12, (s) => range(89, (d) => ep(s + 1, d))).flat();
  const ask = index(all);
  const r = await gatherEarlier([...range(12, (s) => s + 1), 50], async (ids) => { n += 1; if (n > 1) throw new Error('down'); return ask(ids); });
  compare('a later call that fails leaves its show out', r.covered.includes(50), false);
  const first = await gatherEarlier([1], async () => { throw new Error('down'); }).then(() => 'answered', () => 'threw');
  compare('the first call that fails is the caller\'s', first, 'threw');
  // 40 busy shows in ONE call took longer than the 8 s we wait (2026-12-25, live).
  const weekly = range(40, (s) => range(12, (w) => ep(s + 1, w * 7 + 1))).flat(), log = [];
  let now = 0, most = 0;
  const slow = async (ids) => { most = Math.max(most, now += 1); await new Promise((g) => setTimeout(g, 5)); now -= 1; if (ids.includes(1)) throw new Error('slow'); return index(weekly, log)(ids); };
  const part = await gatherEarlier(range(40, (s) => s + 1), slow);
  compare('40 shows: two calls of 20, side by side', [part.calls, most, log], [2, 2, [20]]);
  compare('a slow half does not lose the other half', part.covered, range(20, (s) => s + 21));
  compare('no show, no call', (await gatherEarlier([], ask)).calls, 0);
}

/** By date alone, with the cap on the end: the shape everybody writes. */
function naiveMerge(prev, found) {
  return [...prev, ...found].sort((a, b) => b.datePublished - a.datePublished).slice(0, EARLIER_CAP);
}
section('the naive versions');
replayVectors({
  vectors,
  invoke: (which, v) => {
    try { return JSON.stringify(KINDS[v.kind][which === 'real' ? 0 : 1](...v.args)); } catch (e) { return `threw ${e.message}`; }
  },
  fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); },
});

if (failures) { console.error(`\n${failures} earlier check(s) FAILED.`); process.exit(1); }
console.log('\nAll earlier checks passed.');
