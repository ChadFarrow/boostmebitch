// A clock of the page that a test can make faster while the APP WAITS for one of its own
// time limits (the 45 s of a lost signal, the pauses between tries), and only then.
//
//   const clock = await pageClock(page);          // before the first navigation
//   await clock.fast();                           // 1 s of the app = 0.1 s of ours
//   const s = await clock.seconds(fn, 60_000);    // seconds of the APP's clock until fn()
//   await clock.real();                           // before anything that must sound again
//   await clock.wait(8000);                       // 8 s of the app's clock, then real again
//
// WHY FASTER AND NOT A JUMP. A jump of 45 s runs the tick after it once and leaves out the
// 44 before it, so a loop that asks our server at each tick would look clean. Here every
// timer of the page still fires, in its order and as often as before; the pause between
// two of them is shorter. So a count of requests or tries keeps its meaning.
//
// WHAT RUNS ON IT: `Date`, `performance.now()`, `setTimeout`, `setInterval`,
// `AbortSignal.timeout()` and the time that `requestAnimationFrame` hands over.
// WHAT DOES NOT, so a test must not measure it on the fast clock: sound and video, the
// network and Chrome's own retries, CSS motion, IndexedDB, a service worker or another
// worker, `Event.timeStamp`, and the server. An answer that takes 50 ms takes 0.5 s of the
// app's time at rate 10: a time limit of the app gets SHORTER for the network, never longer.
//
// RULES FOR A TEST. (1) Each limit keeps one check in real time; the others that only need
// it to be over may use this. (2) Never while sound must play. (3) Not in a test of a
// payment, a key or a sign-in. `npm run check:pageclock` pins the clock itself.
//
// The page's clock never goes back: after a fast part it stays ahead, also after a
// navigation (`real()` hands the lead to the next page), because the app keeps times in
// localStorage.

/** Page code. `lead` is how many ms the clock is ahead when the page starts. */
export function clockSource(lead = 0) {
  return `(() => {
  if (window.__bmbClock) return;
  const D = Date, dateNow = D.now.bind(D), P = performance, perfNow = P.now.bind(P);
  const set = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window);
  let rate = 1, lead = ${Number(lead)}, from = perfNow();
  // How far the page is ahead of the machine. It grows only while the clock is fast.
  const ahead = () => lead + (perfNow() - from) * (rate - 1);
  const now = () => perfNow() + ahead();
  const timers = new Map();
  let ids = 0;
  const arm = (id, t) => {
    t.real = set(() => {
      if (timers.get(id) !== t) return;
      if (now() < t.due) { arm(id, t); return; } // a machine timer may come a part of a ms early
      if (t.every === null) timers.delete(id);
      else { t.due = Math.max(t.due + t.every, now()); arm(id, t); }
      t.fn.apply(window, t.args);
    }, Math.max(0, Math.ceil((t.due - now()) / rate)));
  };
  const add = (fn, ms, args, repeat) => {
    const f = typeof fn === 'function' ? fn : new Function(String(fn));
    const d = Math.max(0, Number(ms) || 0);
    const id = ++ids;
    const t = { fn: f, args, due: now() + d, every: repeat ? Math.max(d, 1) : null };
    timers.set(id, t); arm(id, t);
    return id;
  };
  const drop = (id) => { const t = timers.get(Number(id)); if (t) { clear(t.real); timers.delete(Number(id)); } };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  window.clearTimeout = drop; window.clearInterval = drop;
  const wall = () => Math.round(dateNow() + ahead());
  window.Date = new Proxy(D, {
    construct: (T, a, N) => Reflect.construct(T, a.length ? a : [wall()], N === window.Date ? T : N),
    apply: () => new D(wall()).toString(),
    get: (T, k) => (k === 'now' ? wall : Reflect.get(T, k)),
  });
  D.prototype.constructor = window.Date;
  Object.defineProperty(P, 'now', { configurable: true, value: now });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (fn) => raf((t) => fn(t + ahead()));
  AbortSignal.timeout = (ms) => {
    const c = new AbortController();
    window.setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
    return c.signal;
  };
  window.__bmbClock = {
    now, ahead,
    rate: (r) => {
      lead = ahead(); from = perfNow(); rate = r;
      for (const [id, t] of timers) { clear(t.real); arm(id, t); }
      return lead;
    },
  };
})();`;
}

/** How much faster: the app's 1 s tick still gets 100 ms, so its answers come in between two ticks. */
export const FAST = 10;

/** Puts the clock in every page that this tab opens from now on. */
export async function pageClock(page) {
  let script = null; let lead = 0; let begun = 0;
  const install = async () => {
    if (script) await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
    const r = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: clockSource(lead) });
    if (r.error) throw new Error(`page clock: ${r.error.message}`);
    script = r.result.identifier;
  };
  await install();
  const now = () => page.jsOrThrow('window.__bmbClock.now()');
  const real = async () => {
    if (!begun) return;
    const next = await page.jsOrThrow('window.__bmbClock.rate(1)');
    lead = next; begun = 0;
    await install();
  };
  const fast = async (rate = FAST) => { await page.jsOrThrow(`window.__bmbClock.rate(${Number(rate)})`); begun = Date.now(); };
  /** Seconds of the page's clock until `fn` is true, or null after `max` ms of that clock. */
  const seconds = async (fn, max) => {
    const t0 = await now();
    for (;;) {
      if (await fn()) return ((await now()) - t0) / 1000;
      if ((await now()) - t0 >= max) return null;
      await new Promise((r) => setTimeout(r, begun ? 50 : 200));
    }
  };
  return {
    now, fast, real, seconds,
    /** `ms` of the page's clock, fast; then real time again. */
    wait: async (ms) => { await fast(); try { await seconds(() => false, ms); } finally { await real(); } },
    /** Milliseconds that the fast parts did not take. */
    get saved() { return lead; },
  };
}
