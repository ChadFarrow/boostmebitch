// `npm run check:pageclock`: the page clock that `page.skip(ms)` moves in an `e2e:*` script
// (scripts/page-clock.mjs). A clock that is wrong makes no noise: a skip that runs past an
// answer on its way turns a working relay into a dead one, and the test then passes or
// fails on that. No browser: the shipped source runs in a bare context with the few
// globals it reads.
import vm from 'node:vm';
import { HOLD_MAX_MS, PAGE_CLOCK, installPageClock } from './page-clock.mjs';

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
  const w = { setTimeout, clearTimeout, AbortController, DOMException, document: { readyState: 'complete' }, fetch };
  w.performance = { now: () => performance.now() };
  w.AbortSignal = { timeout: (ms) => AbortSignal.timeout(ms) };
  w.WebSocket = class extends EventTarget { constructor(url) { super(); this.url = url; this.sent = []; } send(d) { this.sent.push(d); } };
  w.window = w;
  vm.createContext(w);
  vm.runInContext('window.Date = Date;', w);
  vm.runInContext(source, w);
  return w;
}
const skip = (w, ms) => w.__bmbClock.skip(ms, 250, 2);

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
  near('Date.now moved by the skip', w.Date.now() - t0, 25_000);
  near('new Date() agrees with Date.now()', +new w.Date() - t0, 25_000);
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
  near('base moves a new page on', w.Date.now() - t0, 30_000);
  w.__bmbClock.base(10_000);
  near('…and never back', w.Date.now() - t0, 30_000);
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
