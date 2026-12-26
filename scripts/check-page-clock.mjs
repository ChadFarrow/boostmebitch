// Pins scripts/page-clock.mjs, the clock that a browser test makes faster while the app
// waits in silence. What must hold, or a test on it says less than it did in real time:
// - EVERY tick comes, in order. A clock that jumps runs a 1 s interval once for 45 s, and
//   a loop that asks our server at each tick looks clean.
// - Nothing comes early on the page's own clock, also when the machine's timer does (Node
//   and Chrome round to 1 ms, which is 10 ms of the page at rate 10).
// - The clock never goes back, also when it is real again and on the next page.
//
// The page code runs as it is, in a `window` whose machine clock this script moves, so a
// busy computer changes no result. No browser, no wait.
import vm from 'node:vm';
import { clockSource } from './page-clock.mjs';

let fails = 0;
let count = 0;
const ok = (label, cond, detail = '') => { count++; if (!cond) fails++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : `\n         ${detail}`}`); };

/** A machine that stands still until `run`. Each timer comes `early` ms before its time. */
function machine(early = 0) {
  let t = 0; let ids = 0; const q = new Map();
  return {
    now: () => t,
    set: (f, ms) => { q.set(++ids, { f, at: t + Math.max(0.1, ms - early) }); return ids; },
    clear: (id) => q.delete(id),
    run(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...q].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        q.delete(next[0]); t = next[1].at; next[1].f();
      }
      t = end;
    },
  };
}
function page(m, lead = 0) {
  const w = {
    setTimeout: m.set, clearTimeout: m.clear, requestAnimationFrame: (f) => m.set(() => f(m.now()), 16),
    performance: { now: m.now }, AbortController, DOMException, AbortSignal: {},
  };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(clockSource(lead), w);
  return w;
}

for (const early of [0, 0.9]) {
  console.log(`\nFast: each tick comes, in order${early ? `, also when the machine's timers come ${early} ms early` : ''}`);
  const m = machine(early); const w = page(m);
  const ticks = []; const order = [];
  const every = w.setInterval(() => ticks.push(w.performance.now()), 1000);
  w.setTimeout(() => order.push(3), 9000); w.setTimeout(() => order.push(1), 2000); w.setTimeout(() => order.push(2), 5000);
  w.__bmbClock.rate(10);
  m.run(4550);
  ok('45 s of the page in 4.5 s of ours: 45 ticks of 1 s', ticks.length === 45, `${ticks.length}`);
  ok('...none before its second, and none more than 0.1 s after it', ticks.every((t, i) => t >= (i + 1) * 1000 && t < (i + 1) * 1000 + 100), JSON.stringify(ticks.map(Math.round)));
  ok('timers fire in the order of their time', order.join() === '1,2,3', order.join());
  w.clearInterval(every); m.run(1000);
  ok('a cleared interval stays silent', ticks.length === 45);
}

console.log('\nBack to real time');
{
  const m = machine(); const w = page(m);
  w.__bmbClock.rate(10); m.run(100);
  let fired = 0; w.setTimeout(() => { fired = m.now(); }, 400);
  const lead = w.__bmbClock.rate(1);
  ok('the clock stays ahead by what the fast part gave', Math.abs(lead - 900) < 1e-6, `${lead}`);
  m.run(399);
  ok('a timer that was set on the fast clock now takes its real time', fired === 0, `${fired}`);
  m.run(2);
  ok('...and fires', fired === 500, `${fired}`);
  m.run(1000);
  ok('real time runs at rate 1', Math.abs(w.performance.now() - m.now() - 900) < 1e-6);
  const next = page(m, lead);
  ok('the next page starts where this one is', next.performance.now() === w.performance.now());
  let raf = 0; next.requestAnimationFrame((t) => { raf = t; }); m.run(20);
  ok('requestAnimationFrame hands over the same clock', Math.abs(raf - next.performance.now()) <= 20, `${raf} ${next.performance.now()}`);
}

console.log('\nThe page sees ordinary things');
{
  const m = machine(); const w = page(m, 60_000);
  const run = (code) => vm.runInContext(code, w);
  const lead = run('Date.now()') - Date.now();
  ok('Date.now() is ahead with the clock', lead > 59_000 && lead < 61_000, `${lead}`);
  ok('new Date() is a Date, and as far ahead', run('new Date() instanceof Date && Math.abs(new Date().getTime() - Date.now()) < 1000'));
  ok('new Date(value) is that value', run('new Date(5).getTime() === 5 && new Date(2020, 0, 2).getDate() === 2'));
  ok('Date.parse and Date.UTC are there', run("Date.parse('2026-01-01T00:00:00Z') === Date.UTC(2026, 0, 1)"));
  ok('Date() is a text', run("typeof Date() === 'string'"));
  ok('a class of its own on Date works', run('class X extends Date { two() { return 2; } }; new X(7).two() === 2 && new X(7).getTime() === 7'));
  const got = []; w.setTimeout((a, b) => got.push(a, b), 1, 'x', 'y'); m.run(5);
  ok('the arguments of a timer arrive', got.join() === 'x,y');
  w.clearTimeout(undefined); w.clearInterval(null); w.clearTimeout(999);
  w.__bmbClock.rate(10);
  const s = w.AbortSignal.timeout(6000); m.run(590); const before = s.aborted; m.run(15);
  ok('AbortSignal.timeout runs on it, with the name that the app looks for', !before && s.aborted && s.reason.name === 'TimeoutError', `${before} ${s.aborted}`);
}

console.log(fails ? `\n${fails} of ${count} FAILED` : `\nAll ${count} page clock checks passed.`);
process.exit(fails ? 1 : 0);
