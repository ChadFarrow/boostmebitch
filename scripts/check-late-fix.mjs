// Pins the rules of a LATE CORRECTION (lib/util.ts; docs/feeds.md, "A late correction").
//
// WHERE THE CASES COME FROM. Into The Doerfel-Verse, ep. 84 (Podcast Index feed 6590182):
// the episode came out on 2026-12-25 at 18:23 EST with no song windows, and the podcaster
// added 8 of them and the chapters at 22:35. The next morning: "i podpinged but bmb still
// shows wrong vts for me". `/api/value-splits` said that windows never change, so the CDN
// kept an answer for an hour and could give it out for a day more. The windows below are of
// that feed's kind; the guids are short here.
//
// Each vector also runs against `naive`, the code that looks right: the key that counts the
// windows, the list that keeps an old window whole, the rule that asks about everything.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement, useState } from 'react';
import { renderToString } from 'react-dom/server';
import {
  LATE_FIX_CACHE, LATE_FIX_DAYS, LATE_FIX_EVERY_MS, knownWindows, mayGetLateFix, readWindowsKey, splitsCache, splitsOfAnswer, windowsKey,
} from '../lib/util.ts';
import { replayVectors } from './replay-vectors.mjs';
import { HOST_BUCKET, createLedger, songGone } from '../lib/v4v/stream-ledger.ts';

// `useAsPlaying` is the shipping hook, in the real React. Only its two neighbours that need a
// browser are stand-ins: the store is an object with the item in the player, and nothing asks a feed.
const STORE = `data:text/javascript,${encodeURIComponent('export const app = { current: null }; export const useApp = (pick) => pick(app);')}`;
const STAND_INS = { './util': new URL('../lib/util.ts', import.meta.url).href, './store': STORE, './podcast-meta': 'data:text/javascript,export const loadItemValue = null;' };
registerHooks({ resolve: (name, ctx, next) => next((ctx.parentURL?.endsWith('/lib/late-fix.ts') && STAND_INS[name]) || name, ctx) });
const { useAsPlaying } = await import('../lib/late-fix.ts');
const { app } = await import(STORE);

let fails = 0;
let count = 0;
const fail = (m) => { fails++; console.error(`  FAIL ${m}`); };
const eq = (label, got, want) => {
  count++;
  const [g, x] = [JSON.stringify(got), JSON.stringify(want)];
  if (g === x) console.log(`  ok   ${label}`);
  else fail(`${label}\n         expected ${x}\n         actual   ${g}`);
};

const payee = (name) => ({ type: 'lightning', method: 'keysend', recipients: [{ name, type: 'node', address: `02${name}`, split: 100 }] });
/** A window as the feed's parser gives it. */
const raw = (song, startTime, duration, more = {}) => ({ startTime, duration, remotePercentage: 90, remoteStartTime: undefined, remoteItem: { feedGuid: `album-${song}`, itemGuid: `song-${song}` }, value: null, ...more });
/** The same window as `/api/value-splits` answers it. */
const paid = (song, startTime, duration, more = {}) => ({ ...raw(song, startTime, duration), value: payee(song), title: `Song ${song}`, image: `${song}.png`, trackDuration: 281, ...more });
const inline = (name, startTime, duration) => ({ startTime, duration, remotePercentage: 50, value: payee(name) });
const wire = (x) => JSON.parse(JSON.stringify(x));

console.log('windowsKey: the same windows have one name, a correction has another');
const OLD = [raw('A', 10, 290), raw('B', 310, 290)];
const SAME = { real: (a, b) => windowsKey(a) === windowsKey(b), naive: (a, b) => (a?.length ?? 0) === (b?.length ?? 0) };
const KEYS = [
  { label: 'none and undefined', args: [[], undefined], want: true, alsoNaive: true },
  { label: 'the feed\'s windows and the resolved ones', args: [OLD, [paid('A', 10, 290), paid('B', 310, 290)]], want: true, alsoNaive: true },
  { label: 'the server\'s and the page\'s copy, after JSON', args: [OLD, wire(OLD)], want: true, alsoNaive: true },
  { label: 'a duration that is no number: NaN there, null here', args: [[raw('A', 10, NaN)], wire([raw('A', 10, NaN)])], want: true, alsoNaive: true },
  { label: 'windows with their own receivers, after JSON', args: [[inline('x', 0, 60)], wire([inline('x', 0, 60)])], want: true, alsoNaive: true },
  { label: 'an episode that had none gets some', args: [undefined, OLD], want: false, alsoNaive: true },
  { label: 'another song at the same time', args: [OLD, [raw('C', 10, 290), OLD[1]]], want: false },
  { label: 'the same song from another album feed', args: [OLD, [{ ...OLD[0], remoteItem: { feedGuid: 'album-X', itemGuid: 'song-A' } }, OLD[1]]], want: false },
  { label: 'a song that starts 20 s later', args: [OLD, [OLD[0], raw('B', 330, 290)]], want: false },
  { label: 'a song that ends sooner', args: [OLD, [OLD[0], raw('B', 310, 200)]], want: false },
  { label: 'another share', args: [OLD, [{ ...OLD[0], remotePercentage: 50 }, OLD[1]]], want: false },
  { label: 'a share that was not written', args: [OLD, [{ ...OLD[0], remotePercentage: undefined }, OLD[1]]], want: false },
  { label: 'two windows in the other order: the first one wins an overlap', args: [OLD, [OLD[1], OLD[0]]], want: false },
  { label: 'another receiver, where a window lists its own', args: [[inline('x', 0, 60)], [inline('y', 0, 60)]], want: false },
];
for (const v of KEYS) eq(`${v.label}: ${v.want ? 'the same' : 'another'} key`, SAME.real(...v.args), v.want);
replayVectors({ vectors: KEYS, invoke: (which, v) => SAME[which](...v.args), fail });

console.log('\nreadWindowsKey: what the server takes from an address');
for (const list of [undefined, OLD, [inline('x', 0, 60)]]) eq(`its own key ${windowsKey(list)}`, readWindowsKey(windowsKey(list)), windowsKey(list));
eq('no parameter: a page of an older build', readWindowsKey(null), null);
for (const junk of ['', '1', '0.abc', '01.abc', '3.', '3.ABC', '3.abcdefgh', '3.abc&x', 'fresh', '9'.repeat(400)]) eq(`${junk.slice(0, 12) || '(empty)'} is no key`, readWindowsKey(junk), null);

console.log('\nknownWindows: a new window never keeps the time, the share or the payee of an old one');
const who = (list) => list.map((w) => [w.startTime, w.duration, w.remotePercentage, w.title ?? null, w.value?.recipients[0].name ?? null]);
const KNOWN = {
  real: (now, older) => who(knownWindows(now, older)),
  naive: (now, older) => who((now ?? []).map((w, i) => older[i] ?? w)),
};
const RESOLVED = [paid('A', 10, 290), paid('B', 310, 290)];
const LISTS = [
  { label: 'nothing changed', args: [OLD, RESOLVED], want: [[10, 290, 90, 'Song A', 'A'], [310, 290, 90, 'Song B', 'B']], alsoNaive: true },
  { label: 'a song that moved keeps its payee, at the new time', args: [[raw('B', 330, 280)], RESOLVED], want: [[330, 280, 90, 'Song B', 'B']] },
  { label: 'a new song has no payee yet, and never the one of the song before it', args: [[raw('C', 10, 290), OLD[1]], RESOLVED], want: [[10, 290, 90, null, null], [310, 290, 90, 'Song B', 'B']] },
  { label: 'the windows of today decide the share', args: [[{ ...OLD[0], remotePercentage: 50 }], RESOLVED], want: [[10, 290, 50, 'Song A', 'A']] },
  { label: 'all windows taken away', args: [[], RESOLVED], want: [], alsoNaive: true },
  { label: 'undefined windows', args: [undefined, RESOLVED], want: [], alsoNaive: true },
  { label: 'two windows with their own receivers never swap them', args: [[inline('x', 0, 60), inline('y', 60, 60)], [inline('y', 0, 60), inline('x', 60, 60)]], want: [[0, 60, 50, null, 'x'], [60, 60, 50, null, 'y']] },
];
for (const v of LISTS) eq(v.label, KNOWN.real(...v.args), v.want);
replayVectors({ vectors: LISTS, invoke: (which, v) => JSON.stringify(KNOWN[which](...v.args)), fail });

console.log('\nsplitsOfAnswer: when the page takes the windows of an answer');
eq('a correction: the answer\'s own', who(splitsOfAnswer({ splits: [paid('C', 10, 290)] }, OLD)), [[10, 290, 90, 'Song C', 'C']]);
eq('all taken away', splitsOfAnswer({ splits: [] }, OLD), []);
eq('nobody could ask the host: the page\'s windows, with the payees that are known',
  who(splitsOfAnswer({ splits: [paid('A', 40, 100), paid('D', 700, 9)], unproven: true }, OLD)), [[10, 290, 90, 'Song A', 'A'], [310, 290, 90, null, null]]);
eq('an error body is no list', splitsOfAnswer({ error: 'rate limited' }, OLD), null);
eq('no body', splitsOfAnswer(null, OLD), null);

console.log('\nsplitsCache: a long copy only at an address that changes with the windows');
const seconds = (cc, name) => Number(new RegExp(`(?:^|[ ,])${name}=(\\d+)`).exec(cc)?.[1] ?? 0);
/** How long after a correction this header can still hand out the old answer at the CDN, in minutes. */
const oldFor = (cc) => (/no-store/.test(cc) ? 0 : (seconds(cc, 's-maxage') + seconds(cc, 'stale-while-revalidate')) / 60);
eq('the page and the answer agree: an hour and a day are safe', oldFor(splitsCache('2.abc', '2.abc', true)) > 60, true);
eq('they differ: never kept', splitsCache('2.abc', '3.def', true), 'no-store');
eq('they differ, and a payee is missing: never kept', splitsCache('2.abc', '3.def', false), 'no-store');
eq('a page of an older build, whose address stays the same: 4 minutes', oldFor(splitsCache(null, '3.def', true)), 4);
eq('a payee is missing: 1 minute', [oldFor(splitsCache('2.abc', '2.abc', false)), oldFor(splitsCache(null, '2.abc', false))], [1, 1]);
eq('LATE_FIX_CACHE: 4 minutes at the CDN and 1 in the browser', [oldFor(LATE_FIX_CACHE), seconds(LATE_FIX_CACHE, 'max-age')], [4, 60]);

console.log('\nThe routes and the pages use it');
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const chapters = src('app/api/chapters/route.ts');
eq('/api/chapters answers with LATE_FIX_CACHE, and writes no s-maxage of its own', [/`\$\{LATE_FIX_CACHE\}, stale-if-error=86400`/.test(chapters), /s-maxage/.test(chapters)], [true, false]);
const splits = src('app/api/value-splits/route.ts');
eq('/api/value-splits asks splitsCache, and writes no s-maxage of its own', [/splitsCache\(asked, windowsKey\(raw\), complete\)/.test(splits), /s-maxage/.test(splits)], [true, false]);
const askers = ['lib/podcast-meta.ts', 'lib/v4v/streaming.ts'].map((f) => src(f).match(/\/api\/value-splits\?[^`]*`/g) ?? []);
eq('no page asks /api/value-splits without the windows that it holds', askers.map((urls) => [urls.length, urls.every((u) => u.includes('&w=${'))]), [[1, true], [1, true]]);

console.log('\nsongGone: sats counted for a song that a correction took away');
const heard = (buckets, anonMsat = {}) => ({ ...createLedger('ep', 0), buckets, anonMsat });
const sats = (l) => [l.buckets[HOST_BUCKET] ?? 0, l.buckets.a ?? 0, l.buckets.b ?? 0, l.anonMsat[HOST_BUCKET] ?? 0, l.anonMsat.a ?? 0];
const MOVED = [
  { label: 'heard now: all of it is the show\'s', args: [heard({ [HOST_BUCKET]: 1000, a: 9000, b: 500 }), 'a', 0], want: [10000, 0, 500, 0, 0] },
  { label: 'saved before the pause: it stays with the song', args: [heard({ a: 9000 }), 'a', 9000], want: [0, 9000, 0, 0, 0] },
  { label: 'a saved rest and sats heard now part', args: [heard({ a: 9000 }), 'a', 4000], want: [5000, 4000, 0, 0, 0] },
  { label: 'more saved than there is left: only what is there', args: [heard({ a: 3000 }), 'a', 9000], want: [0, 3000, 0, 0, 0] },
  { label: 'heard as Anonymous: anonymous on both sides', args: [heard({ a: 9000 }, { a: 9000 }), 'a', 4000], want: [5000, 4000, 0, 5000, 4000] },
  { label: 'the show\'s own bucket is never touched', args: [heard({ [HOST_BUCKET]: 7000 }), HOST_BUCKET, 0], want: [7000, 0, 0, 0, 0] },
];
for (const v of MOVED) {
  const total = (l) => Object.values(l.buckets).reduce((n, m) => n + m, 0);
  const after = songGone(...v.args, 'rate');
  eq(v.label, sats(after), v.want);
  eq('…and the sum is the same', total(after), total(v.args[0]));
}

eq('per track, the amount for a song that never played is nobody\'s, and the show\'s own share stays',
  sats(songGone(heard({ [HOST_BUCKET]: 5000, a: 45000, b: 45000 }, { a: 45000, b: 1000 }), 'a', 0, 'track')), [5000, 0, 45000, 0, 0]);
eq('per track, a saved amount stays with its song', sats(songGone(heard({ a: 90000 }), 'a', 45000, 'track')), [0, 45000, 0, 0, 0]);

console.log('\nmayGetLateFix: which item is asked about again, and how often');
const NOW = Date.UTC(2026, 11, 26, 9, 30);
const item = (episode = {}, podcast = {}) => ({ episode: { guid: 'ep-84', value: payee('show'), datePublished: NOW / 1000 - 10 * 3600, ...episode }, podcast: { medium: 'podcast', ...podcast } });
const DAY = 24 * 3600;
const MAY = [
  { label: 'an episode of last night', args: [item()], want: true, alsoNaive: true },
  { label: 'with no date', args: [item({ datePublished: undefined })], want: true, alsoNaive: true },
  { label: `just under ${LATE_FIX_DAYS} days old`, args: [item({ datePublished: NOW / 1000 - LATE_FIX_DAYS * DAY + 60 })], want: true, alsoNaive: true },
  { label: 'over a week old', args: [item({ datePublished: NOW / 1000 - LATE_FIX_DAYS * DAY - 60 })], want: false },
  { label: 'a show with no value block of its own', args: [item({ value: null })], want: true, alsoNaive: true },
  { label: 'its feed is not read yet: the first read brings the windows', args: [item({ value: undefined })], want: false },
  { label: 'on air: the live watcher reads it', args: [item({ liveStatus: 'live' })], want: false },
  { label: 'no guid: nothing to ask with', args: [item({ guid: undefined })], want: false },
  { label: 'a song on an album', args: [item({}, { medium: 'music' })], want: false },
  { label: 'nothing in the player', args: [null], want: false },
];
const may = { real: (i) => mayGetLateFix(i, NOW), naive: () => true };
for (const v of MAY) eq(v.label, may.real(...v.args), v.want);
replayVectors({ vectors: MAY, invoke: (which, v) => may[which](...v.args), fail });
eq('every 5 minutes at most: 12 looks in an hour of play', (60 * 60_000) / LATE_FIX_EVERY_MS, 12);

console.log('\nuseAsPlaying: a window about no episode, and one that gets an episode while it is open');
// The show's own BOOST opens its window with no episode. The hook threw on that first render,
// and the page was gone for everybody who pressed it (#1067, 2026-12-26).
const MINE = { id: 84, feedId: 6590182, guid: 'ep-84', value: payee('show'), valueTimeSplits: OLD };
const CORRECTED = { ...MINE, valueTimeSplits: [raw('C', 10, 290), OLD[1]] };
/** What one window that stays open gets, render after render: the songs, or the value itself. */
function openWindow(turns) {
  const got = [];
  const Window = () => {
    const [n, setN] = useState(0);
    app.current = turns[n].plays ? { episode: turns[n].plays, podcast: {} } : null;
    const is = useAsPlaying(turns[n].of);
    got.push(is ? is.valueTimeSplits.map((w) => w.remoteItem.itemGuid.slice(-1)).join('') : is === undefined ? 'undefined' : is);
    if (n + 1 < turns.length) setN(n + 1);
    return null;
  };
  try { renderToString(createElement(Window)); } catch (e) { got.push(`threw: ${e.message}`); }
  return got;
}
for (const [label, turns, want] of [
  ['undefined, and nothing plays', [{ of: undefined }], ['undefined']],
  ['undefined, and an episode plays', [{ of: undefined, plays: CORRECTED }], ['undefined']],
  ['null', [{ of: null }], [null]],
  ['undefined, then an episode', [{ of: undefined }, { of: MINE }], ['undefined', 'AB']],
  ['null, then an episode', [{ of: null }, { of: MINE }], [null, 'AB']],
  ['undefined, then the episode that plays: the player\'s windows', [{ of: undefined, plays: CORRECTED }, { of: MINE, plays: CORRECTED }], ['undefined', 'CB']],
  ['an episode, then none', [{ of: MINE, plays: CORRECTED }, { of: undefined, plays: CORRECTED }], ['CB', 'undefined']],
  ['the player moves on: the window keeps the last windows it had there', [{ of: MINE, plays: CORRECTED }, { of: MINE }], ['CB', 'CB']],
]) eq(label, openWindow(turns), want);

console.log(fails ? `\n${fails} late-fix check(s) FAILED.` : `\nAll ${count} late-fix checks passed.`);
process.exit(fails ? 1 : 0);
