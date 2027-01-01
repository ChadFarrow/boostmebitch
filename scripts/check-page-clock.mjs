// `npm run check:pageclock`: the page clock that `page.skip(ms)` moves in an `e2e:*` script
// (scripts/page-clock.mjs). A clock that is wrong makes no noise: a skip that runs past an
// answer on its way turns a working relay into a dead one, and the test then passes or
// fails on that. No browser: the shipped source runs in a bare context with the few
// globals it reads.
import vm from 'node:vm';
import { HOLD_MAX_MS, PAGE_CLOCK, clockDriver, installPageClock, newClock } from './page-clock.mjs';

let fails = 0;
let count = 0;
const ok = (label, cond, detail = '') => {
  count++;
  if (cond) return;
  fails++;
  console.log(`FAIL  ${label}${detail ? `\n      ${detail}` : ''}`);
};
const near = (label, got, want, slack = 60) => ok(label, got >= want && got <= want + slack, `got ${got}, want ${want} to ${want + slack}`);
const same = (label, a, b) => ok(label, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

function page({ fetch, source = PAGE_CLOCK } = {}) {
  const w = { requestAnimationFrame: (f) => setTimeout(() => f(performance.now()), 5), setTimeout, clearTimeout, AbortController, DOMException, document: { readyState: 'complete' }, fetch };
  w.performance = { now: () => performance.now() };
  w.AbortSignal = { timeout: (ms) => AbortSignal.timeout(ms) };
  w.WebSocket = class extends EventTarget { constructor(url) { super(); this.url = url; this.sent = []; } send(d) { this.sent.push(d); } };
  w.Event = class { at = performance.now(); get timeStamp() { return this.at; } };
  w.window = w;
  vm.createContext(w);
  vm.runInContext('window.Date = Date;', w);
  vm.runInContext(source, w);
  return w;
}
const skip = (w, ms) => w.__bmbClock.skip(ms, 250, 2);
/** What `page.skip(ms, { rate: 10 })` sends. */
const even = (w, ms) => w.__bmbClock.skip(ms, 100, 10);

{ // Order, the time each timer sees, and the real time it costs.
  const w = page();
  const t0 = w.Date.now();
  const real = performance.now();
  const log = [];
  const at = (name) => () => log.push([name, w.Date.now() - t0]);
  w.setTimeout(at('late'), 20_000);
  w.setTimeout(() => { at('first')(); w.setTimeout(at('chained'), 5000); }, 1000);
  w.setTimeout(at('never'), 60_000);
  w.clearTimeout(w.setTimeout(at('cleared'), 500));
  await skip(w, 25_000);
  same('timers fire once, in order; a cleared or a later one does not', log.map((l) => l[0]), ['first', 'chained', 'late']);
  near('a timer sees its own time', log[0][1], 999);
  near('…a timer set by a timer too', log[1][1], 5999);
  near('…and the last one', log[2][1], 19_999);
  near('Date.now moved by the skip', w.Date.now() - t0, 24_999); // a whole ms can be lost: Date.now() rounds down
  near('new Date() agrees with Date.now()', +new w.Date() - t0, 24_999);
  same('a date with arguments is not moved', new w.Date(5).getTime(), 5);
  ok('new Date() is a Date', new w.Date() instanceof w.Date);
  ok('25 s took under 3 real seconds', performance.now() - real < 3000, `${performance.now() - real} ms`);
}
{ // Intervals.
  const w = page();
  let n = 0;
  const id = w.setInterval(() => { n++; if (n === 7) w.clearInterval(id); }, 1000);
  await skip(w, 5500);
  same('an interval fires once per period', n, 5);
  await skip(w, 5000);
  same('…and stops when it is cleared from inside', n, 7);
}
{ // EVERY tick, not one for the whole skip: a loop that asks our server at each tick must show.
  for (const [name, go, secs, least] of [['a skip', skip, 45, 0], ['an even skip at rate 10', even, 10, 900]]) {
    const w = page();
    const t0 = w.performance.now();
    const ticks = [];
    w.setInterval(() => ticks.push(w.performance.now() - t0), 1000);
    const real = performance.now();
    await go(w, secs * 1000 + 500);
    const took = performance.now() - real;
    same(`${name}: ${secs} s of the page are ${secs} ticks of 1 s`, ticks.length, secs);
    ok(`${name}: none before its second, none 0.2 s late`, ticks.every((t, i) => t >= (i + 1) * 1000 - 1 && t < (i + 1) * 1000 + 200), JSON.stringify(ticks.map(Math.round)));
    ok(`${name}: it takes the real time that it says`, took >= least && took < 6000, `${took} ms`);
  }
}
{ // The page sees ordinary things.
  const w = page();
  w.__bmbClock.base(60_000);
  const run = (code) => vm.runInContext(code, w);
  ok('Date.parse, Date.UTC and Date() are there', run("Date.parse('2026-01-01T00:00:00Z') === Date.UTC(2026, 0, 1) && typeof Date() === 'string'"));
  ok('a class of its own on Date works', run('class X extends Date { two() { return 2; } }; new X(7).two() === 2 && new X(7).getTime() === 7'));
  ok('new d.constructor() is on this clock too', run('Math.abs(new (new Date(5).constructor)().getTime() - Date.now()) < 1000'));
  const got = [];
  w.setTimeout((a, b) => got.push(a, b), 1, 'x', 'y');
  w.clearTimeout(undefined); w.clearInterval(null); w.clearTimeout(999);
  await skip(w, 50);
  same('the arguments of a timer arrive', got, ['x', 'y']);
  const frame = await new Promise((r) => { w.requestAnimationFrame(r); });
  near('requestAnimationFrame hands over the same clock', w.performance.now() - frame, 0);
  const tap = new w.Event();
  near('an event is dated on the same clock: a tap after a skip is not older than its button', w.performance.now() - tap.timeStamp, 0);
}
{ // At the real speed when nobody skips.
  const w = page();
  let ran = false;
  w.setTimeout(() => { ran = true; }, 40);
  await new Promise((r) => setTimeout(r, 15));
  same('a timer does not fire early', ran, false);
  await new Promise((r) => setTimeout(r, 80));
  same('…and fires by itself', ran, true);
}
{ // THE HOLD: an answer 80 real ms away beats the app's 4 s timeout.
  const w = page({ fetch: () => new Promise((r) => { setTimeout(() => r('answer'), 80); }) });
  let won = null;
  w.setTimeout(() => { won ??= 'timeout'; }, 4000);
  w.fetch('/x').then((v) => { won ??= v; });
  await skip(w, 20_000);
  same('a request on its way holds the skip', won, 'answer');
}
{ // …but one that never answers does not hold it for good.
  const w = page({ fetch: () => new Promise(() => {}) });
  let timedOut = false;
  const s = w.AbortSignal.timeout(4000);
  s.addEventListener('abort', () => { timedOut = s.reason.name; });
  void w.fetch('/x');
  const real = performance.now();
  await skip(w, 5000);
  same('a request that hangs still meets AbortSignal.timeout', timedOut, 'TimeoutError');
  ok('…after the hold', performance.now() - real >= HOLD_MAX_MS - 50);
}
{ // A socket: opening holds, and a send still reaches it.
  const w = page();
  let won = null;
  const ws = new w.WebSocket('ws://127.0.0.1:1');
  w.setTimeout(() => { won ??= 'timeout'; }, 3000);
  ws.addEventListener('open', () => { won ??= 'open'; });
  setTimeout(() => ws.dispatchEvent(new Event('open')), 80);
  await skip(w, 5000);
  same('an opening socket holds the skip', won, 'open');
  ws.send('hello');
  same('a send goes through', ws.sent, ['hello']);
}
{ // A new document starts where the last one was.
  const w = page();
  const t0 = Date.now();
  w.__bmbClock.base(30_000);
  near('base moves a new page on', w.Date.now() - t0, 29_999);
  w.__bmbClock.base(10_000);
  near('…and never back', w.Date.now() - t0, 29_999);
}
{ // The script's side: how far ahead it says that the page is, and where the next page starts.
  const tab = (w, store) => {
    const scripts = new Map(); let ids = 0;
    const send = async (method, p) => {
      if (method.startsWith('Page.add')) { scripts.set(++ids, p.source); return { result: { identifier: ids } }; }
      scripts.delete(p.identifier); return { result: {} };
    };
    return { ...clockDriver({ send, js: async (code) => vm.runInContext(code, w), store }), next: () => { const n = page(); for (const s of scripts.values()) vm.runInContext(s, n); return n; } };
  };
  const lead = (w) => w.Date.now() - Date.now();
  const store = newClock();
  const w = page(); const one = tab(w, store);
  await one.skip(3000);
  ok('ahead() is what the page is ahead, not more', Math.abs(one.ahead() - lead(w)) <= 3, `${one.ahead()} against ${lead(w)}`);
  ok('the next page starts there', Math.abs(lead(one.next()) - lead(w)) <= 3, `${lead(one.next())} against ${lead(w)}`);
  let looks = 0;
  const took = await one.skipUntil(() => { looks += 1; return looks > 4; }, 5000);
  near('skipUntil gives the page ms that a function took', took, 990, 200);
  same('…and null when it never comes', await one.skipUntil('false', 600), null);
  { // An answer that the script holds back comes at its place among the app's timers.
    const order = [];
    for (const s of [2, 4, 6, 8]) w.setTimeout(() => order.push(s), s * 1000);
    const real = performance.now();
    const held = one.hold(5000).then(() => order.push('answer'));
    await one.skip(9000, { rate: 10 });
    await held;
    same('hold(5000): the answer comes between the timers of 4 and 6 s', order, [2, 4, 'answer', 6, 8]);
    ok('…in the time of the skip', performance.now() - real < 4000, `${performance.now() - real} ms`);
    const alone = performance.now();
    await one.hold(120);
    near('…and with no skip it takes its real time', performance.now() - alone, 119, 100);
  }
  const v = page(); const two = tab(v, store);
  await Promise.all([one.skip(500), two.skip(2500)]);
  ok('two tabs that skip together: the lead is not below either', store.ms >= Math.max(lead(w), lead(v)) - 3, `${store.ms} against ${lead(w)} and ${lead(v)}`);
}
{ // The hold cases above must be able to fail.
  const noHold = `(${installPageClock.toString().replace(/const busy = \(settle\) => \{/, '$& return false;')})(${HOLD_MAX_MS});`;
  ok('the mutant differs', noHold !== PAGE_CLOCK);
  const w = page({ source: noHold, fetch: () => new Promise((r) => { setTimeout(() => r('answer'), 1500); }) });
  let won = null;
  w.setTimeout(() => { won ??= 'timeout'; }, 4000);
  w.fetch('/x').then((v) => { won ??= v; });
  await skip(w, 5000);
  same('without the hold the timeout wins: the cases above bite', won, 'timeout');
}

console.log(fails ? `\n${fails} of ${count} FAILED` : `all ${count} page-clock checks passed`);
process.exit(fails ? 1 : 0);
