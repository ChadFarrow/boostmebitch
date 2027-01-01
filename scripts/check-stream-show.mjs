// Pins what ONE SHOW streams, out of what is stored: its own ON or OFF, its pick (per minute or per track) and its two
// numbers, each over the default of the same kind (`storage.streaming`, `resolveStreamPlan`).
//
// Usage:
//   npm run check:streamshow
//
// WHAT IT GUARDS. Streaming pays on a timer with nobody watching, so a wrong answer here is money:
//   1. An update must not change what anybody pays. The rule of the builds before 2027-01-02 stands here as `before`, and
//      every mix of stored values gives the same plan: nobody starts to pay, pays more, or stops. One of them is a trap:
//      a number with no ON or OFF beside it, which builds from before 2026-12-16 wrote and no build ever paid.
//   2. On/off, pick and numbers are kept apart (Chad, 2027-01-01): a number or a pick of a show never pins it ON past
//      a later OFF in Settings, and a show that is OFF by itself stays OFF.
//   3. "Use default amounts" takes the two numbers away and nothing else, and what equals the default is the default.
//   4. Settings can say "nothing streams" only when no show streams (`showsExplicitlyOn`).
//
// The real modules run here; only the disk is a stand-in. The window is `npm run e2e:streamfollow`.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
/** The disk. `full`: nothing that makes it larger fits, as in a browser that is over its quota. */
const disk = new Map();
let full = false;
const api = {
  getItem: (k) => disk.get(k) ?? null,
  setItem: (k, v) => {
    if (full && String(v).length > (disk.get(k)?.length ?? -1)) throw new DOMException('full', 'QuotaExceededError');
    disk.set(k, String(v));
  },
  removeItem: (k) => { disk.delete(k); }, key: (i) => [...disk.keys()][i] ?? null, clear: () => disk.clear(),
};
const store = new Proxy(api, {
  get: (t, k) => (k === 'length' ? disk.size : t[k]),
  ownKeys: () => [...disk.keys()],
  getOwnPropertyDescriptor: (_, k) => (disk.has(k) ? { value: disk.get(k), enumerable: true, configurable: true } : undefined),
});
Object.assign(globalThis, { localStorage: store, sessionStorage: store, window: globalThis, addEventListener: () => {}, removeEventListener: () => {} });

registerHooks({ resolve(name, ctx, go) {
  const base = name.startsWith('@/') ? new URL(name.slice(2), ROOT) : /^\.\.?\//.test(name) && ctx.parentURL?.startsWith('file:') ? new URL(name, ctx.parentURL) : null;
  if (base && !base.pathname.includes('/node_modules/')) {
    for (const end of ['', '.ts', '/index.ts', '.tsx']) {
      const url = base.href + end;
      if (/\.[mc]?[jt]sx?$/.test(url) && existsSync(fileURLToPath(url))) return go(url, ctx);
    }
  }
  return go(name, ctx);
} });
const { storage } = await import(new URL('lib/storage.ts', ROOT).href);
const { resolveStreamPlan, streamShowKey } = await import(new URL('lib/v4v/streaming.ts', ROOT).href);
const s = storage.streaming;

let fails = 0;
let count = 0;
const eq = (label, got, want) => {
  count++;
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g === w) { console.log(`  ok    ${label}`); return; }
  fails++;
  console.log(`  FAIL  ${label}\n          got  ${g}\n          want ${w}`);
};

const SHOW = { id: 7, podcastGuid: 'show-7', title: 'Show' };
const OTHER = { id: 8, podcastGuid: 'show-8', title: 'Other' };
const KEY = streamShowKey(SHOW);
const plan = (p = SHOW) => { const r = resolveStreamPlan(p); return [r.ratePerMin, r.mode, r.amountPerTrack]; };
/** What goes out, in words: 0 and `none` are both "nothing". */
const pays = (p) => { const [rate, mode, amount] = plan(p); return !rate ? 'nothing' : mode === 'track' ? `${amount} a track` : `${rate} a minute`; };
const put = (o) => { disk.clear(); for (const [k, v] of Object.entries(o)) if (v !== null) disk.set(`bmb:stream_${k}`, v); };

console.log('\n1. What is stored from before: the same plan as the build that stored it');
// The rule of every build up to 2027-01-01, as it stood in lib/storage.ts and lib/v4v/streaming.ts.
function before(d) {
  const rate = (raw) => { if (raw === null) return null; const n = Number(raw); return Number.isFinite(n) && n >= 1 && n <= 10_000 ? Math.floor(n) : null; };
  const amount = (raw) => { if (raw === null) return null; const n = Number(raw); return Number.isFinite(n) && n >= 1 && n <= 100_000 ? Math.max(100, Math.floor(n)) : null; };
  const mode = (raw) => (raw === 'track' || raw === 'none' || raw === 'rate' ? raw : raw === 'both' ? 'rate' : null);
  const m = mode(d.showMode) ?? mode(d.mode) ?? 'rate';
  const own = d.showOn === '1' ? rate(d.showRate) ?? rate(d.rate) ?? 10 : d.showOn === '0' ? 0 : null;
  return [m === 'none' ? 0 : own ?? (d.on === '1' ? rate(d.rate) ?? 0 : 0), m, amount(d.showAmount) ?? amount(d.amount) ?? 100];
}
const CHOICES = {
  on: [null, '1', '0'], rate: [null, '30', '0'], mode: [null, 'rate', 'track', 'none', 'both'], amount: [null, '300'],
  showOn: [null, '1', '0', 'x'], showRate: [null, '25', '0', 'junk', '20000'], showMode: [null, 'rate', 'track', 'none', 'both'], showAmount: [null, '500', '40'],
};
const keyOf = (k) => (k.startsWith('show') ? `${k.slice(4).toLowerCase()}:${KEY}` : k);
let mixes = [{}];
for (const [k, values] of Object.entries(CHOICES)) mixes = mixes.flatMap((m) => values.map((v) => ({ ...m, [k]: v })));
const other = [];
for (const m of mixes) {
  put(Object.fromEntries(Object.entries(m).map(([k, v]) => [keyOf(k), v])));
  const was = JSON.stringify([...disk]);
  const [now, then] = [JSON.stringify(plan()), JSON.stringify(before(m))];
  if (now !== then) other.push(`${JSON.stringify(m)}: now ${now}, before ${then}`);
  if (JSON.stringify([...disk]) !== was) other.push(`${JSON.stringify(m)}: reading it wrote to the disk`);
}
eq(`${mixes.length} mixes of stored values`, other.slice(0, 5), []);
// The same by name, so that a red line says who pays something else.
for (const [what, o, want] of [
  ['nothing of its own, streaming off', { rate: '30' }, 'nothing'],
  ['nothing of its own, streaming on', { on: '1', rate: '30' }, '30 a minute'],
  ['its own ON with its number, streaming off', { rate: '30', [`on:${KEY}`]: '1', [`rate:${KEY}`]: '25' }, '25 a minute'],
  ['its own ON with no number', { rate: '30', [`on:${KEY}`]: '1' }, '30 a minute'],
  ['its own OFF with its number, streaming on', { on: '1', rate: '30', [`on:${KEY}`]: '0', [`rate:${KEY}`]: '25' }, 'nothing'],
  ['its own ON, per track with its own amount', { rate: '30', amount: '300', [`on:${KEY}`]: '1', [`rate:${KEY}`]: '30', [`mode:${KEY}`]: 'track', [`amount:${KEY}`]: '500' }, '500 a track'],
  ['its own ON, both amounts off', { on: '1', [`on:${KEY}`]: '1', [`rate:${KEY}`]: '30', [`mode:${KEY}`]: 'none' }, 'nothing'],
  ['its own pick alone (from before 2026-12-16), streaming on', { on: '1', rate: '30', amount: '300', [`mode:${KEY}`]: 'track' }, '300 a track'],
  ['...and streaming off', { rate: '30', amount: '300', [`mode:${KEY}`]: 'track' }, 'nothing'],
  ['a number alone (from before 2026-12-16): no build paid it', { on: '1', rate: '30', [`rate:${KEY}`]: '9000' }, '30 a minute'],
  ['...and streaming off', { rate: '30', [`rate:${KEY}`]: '9000' }, 'nothing'],
]) { put(o); eq(what, pays(), want); }

console.log('\n2. That number does not come back by a press either');
const OLD = { on: '1', rate: '30', [`rate:${KEY}`]: '9000' };
for (const [what, press] of [
  ['the switch of the show, off and on', () => { s.setShowOn(KEY, false); s.setShowOn(KEY, true); }],
  ['the switch on, and back to the one in Settings', () => { s.setShowOn(KEY, true); s.setShowOn(KEY, null); }],
  ['a pick', () => s.setShowMode(KEY, 'rate')],
  ['an amount per track', () => s.setShowAmount(KEY, 500)],
  ['"Use default amounts"', () => s.clearShowAmounts(KEY)],
]) { put(OLD); press(); eq(what, [pays(), s.getEffectiveRate(KEY)], ['30 a minute', 30]); }
put(OLD); s.setShowRate(KEY, 50);
eq('a new number counts', pays(), '50 a minute');

console.log('\n3. On/off, pick and numbers are kept apart');
const DEFAULT = { on: '1', mode: 'track', rate: '30', amount: '300' };
put(DEFAULT); s.setShowMode(KEY, 'rate');
eq('the default is per track, and a show picks per minute: that show only', [pays(), pays(OTHER), s.getShowOn(KEY), s.getMode()], ['30 a minute', '300 a track', null, 'track']);
s.setShowRate(KEY, 50);
eq('...then a number of its own, and it still has no ON of its own', [pays(), pays(OTHER), s.getShowOn(KEY)], ['50 a minute', '300 a track', null]);
s.setOn(false);
eq('...streaming goes off in Settings: this show stops too', pays(), 'nothing');
eq('...and no show counts as turned on by itself', s.showsExplicitlyOn(), 0);
s.setShowOn(KEY, true);
eq('its own switch starts it, with its own pick and number', [pays(), s.showsExplicitlyOn()], ['50 a minute', 1]);
s.setShowOn(KEY, null);
eq('back to the switch in Settings, which is off: it stops, and keeps its pick and number', [pays(), s.getEffectiveMode(KEY), s.getEffectiveRate(KEY)], ['nothing', 'rate', 50]);
s.setOn(true);
eq('...on again in Settings', pays(), '50 a minute');
s.setShowOn(KEY, false); s.setOn(false); s.setOn(true); s.setShowMode(KEY, 'track'); s.setShowMode(KEY, 'rate'); s.setShowRate(KEY, 60); s.setShowAmount(KEY, 700); s.clearShowAmounts(KEY);
eq('a show that is OFF by itself stays OFF, whatever else is pressed', [pays(), s.getShowOn(KEY)], ['nothing', false]);
put({ rate: '30', amount: '300' });
s.setShowMode(KEY, 'track'); s.setShowMode(KEY, 'rate'); s.setShowRate(KEY, 50); s.setShowAmount(KEY, 500);
eq('streaming is off: no pick and no number starts it', [pays(), s.getShowOn(KEY)], ['nothing', null]);
put(DEFAULT); s.setShowOn(KEY, true); s.setMode('rate'); s.setRate(40);
eq('its own ON copies no number: it takes the default of today', [pays(), s.getShowRemembered(KEY)], ['40 a minute', null]);

console.log('\n4. "Use default amounts"');
put(DEFAULT); s.setShowMode(KEY, 'rate'); s.setShowRate(KEY, 50); s.setShowAmount(KEY, 500); s.clearShowAmounts(KEY);
eq('both numbers are the defaults; the pick stays, and so does the switch', [plan(), s.getShowOn(KEY)], [[30, 'rate', 300], null]);
eq('...nothing else of the show is stored', [...disk.keys()].filter((k) => k.endsWith(KEY)), [`bmb:stream_mode:${KEY}`]);
s.setShowOn(KEY, true); s.setShowRate(KEY, 50); s.clearShowAmounts(KEY);
eq('a show that is ON by itself stays ON', [pays(), s.getShowOn(KEY)], ['30 a minute', true]);

put({ on: '1', rate: '1000', [`on:${KEY}`]: '1', [`rate:${KEY}`]: '1000' });
eq('a build from before wrote the default into a show that somebody turned on: it is a number of its own', [pays(), s.getShowRemembered(KEY)], ['1000 a minute', 1000]);
s.setRate(10);
eq('...a lower default does not reach it', pays(), '1000 a minute');
s.clearShowAmounts(KEY);
eq('..."Use default amounts" does', [pays(), s.getShowOn(KEY)], ['10 a minute', true]);

console.log('\n5. What equals the default is the default');
put(DEFAULT); s.setShowMode(KEY, 'rate'); s.setShowRate(KEY, 50); s.setShowAmount(KEY, 500);
s.setShowMode(KEY, 'track'); s.setShowRate(KEY, 30); s.setShowAmount(KEY, 300);
eq('a pick and two numbers, each set back to what the default is: nothing of the show is stored', [...disk.keys()].filter((k) => k.endsWith(KEY)), []);
s.setMode('rate'); s.setRate(40);
eq('...so a change in Settings reaches it', pays(), '40 a minute');
put({ ...DEFAULT, mode: 'none' }); s.setShowMode(KEY, 'rate'); s.setShowMode(KEY, 'none'); s.setMode('track');
eq('both amounts OFF for a show stays, also when they were off by default at that press', [pays(), pays(OTHER)], ['nothing', '300 a track']);

console.log('\n6. Settings says "nothing streams" only when it is true');
/** What the screens count, and how many of the two shows really stream while the default's amounts are off. */
const counted = () => [s.showsExplicitlyOn(), [SHOW, OTHER].filter((p) => pays(p) !== 'nothing').length];
put(DEFAULT); s.setShowMode(KEY, 'rate'); s.setMode('none');
eq('streaming on, both amounts off by default: a show with its own pick still streams, and counts', counted(), [1, 1]);
s.setShowOn(KEY, false); eq('...not when it is off by itself', counted(), [0, 0]);
s.setShowOn(KEY, null); s.setOn(false); eq('...not when streaming is off in Settings', counted(), [0, 0]);
eq('......but a line that says what ON starts counts it', s.showsExplicitlyOn(true), 1);
s.setShowOn(KEY, true); eq('...and once when it is on by itself too', counted(), [1, 1]);
s.setOn(true); eq('......also with streaming on', counted(), [1, 1]);
const wrong = [];
for (const m of mixes) {
  if (m.mode !== 'none' && m.on === '1') continue; // an amount is on by default: the line does not say "nothing"
  put(Object.fromEntries(Object.entries(m).map(([k, v]) => [keyOf(k), v])));
  // ON with no number beside it is a broken disk (`setOn` writes one): nothing is paid there, and to count the show is the safe side.
  const broken = m.on === '1' && m.rate !== '30' && pays() === 'nothing';
  if (!broken && s.showsExplicitlyOn() !== (pays() === 'nothing' ? 0 : 1)) wrong.push(`${JSON.stringify(m)}: counts ${s.showsExplicitlyOn()}, and the show pays ${pays()}`);
}
eq('...in each mix of stored values', wrong.slice(0, 5), []);

console.log('\n7. A full disk');
put({ ...DEFAULT, on: '0', [`on:${KEY}`]: '1', [`rate:${KEY}`]: '50', [`mode:${KEY}`]: 'rate' });
full = true; s.setShowOn(KEY, null); full = false;
eq('back to the switch in Settings reaches the disk: a reload does not turn the show on again', [pays(), s.isEphemeral(KEY), disk.get(`bmb:stream_on:${KEY}`) === '1'], ['nothing', false, false]);

console.log(`\n${fails ? `${fails} of ${count} checks FAILED.` : `All ${count} checks passed.`}`);
process.exit(fails ? 1 : 0);
