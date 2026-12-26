// The Chrome DevTools Protocol harness every `e2e:*` script drives a browser
// with. One copy, because eleven hand-rolled copies had drifted in exactly the
// places that cost something:
//
// - FIXED DEBUG PORTS. Two scripts shared 9224, and a leftover Chrome still
//   holding a fixed port answers `/json/list` for the NEXT run: once, five tabs
//   of an earlier run played a live stream out of the machine's speakers while
//   each later run killed a process that owned nothing. `launchChrome` passes
//   `--remote-debugging-port=0` and reads the port Chrome actually bound from
//   `<profile>/DevToolsActivePort` (what chrome-launcher does), so no two runs
//   can meet on a port and no run can be answered by another's browser.
// - NO `--mute-audio`. `e2e-playlist` turned on autoplay without it and played
//   `public/boost.mp3` aloud. Every browser here is muted, unconditionally.
// - NO CLEANUP ON A THROW. A script that died mid-run left Chrome up and its
//   profile on disk. Every browser is closed on `exit`, SIGINT and SIGTERM, and
//   `close()` then sweeps `ps` for anything still holding the profile.
// - NO EXIT ON SUCCESS. A script holding a relay or a CDP socket open never
//   returns on its own, and only a GREEN run hangs, because the failure path
//   already exited. End every script with `exit(code)`.
// - A REAL BUG REPORT. `e2e:playbacklog` sends "Report a bug" through the real
//   route and assumed the server had no `GITHUB_BUG_TOKEN`; one run against a
//   server that had it filed public issue #527 under the owner's name. Every
//   tab here now marks each `/api/bug-report` request a dry run (see
//   `BUG_REPORT_DRY_RUN`): the route runs every check and files nothing.
// - TEST NOTES ON PUBLIC RELAYS. They were counted as real ones (2026-12-19). Every
//   tab carries `pageFence`, every navigation asks `requireFence` about its server,
//   and `exit` prints what was refused (scripts/no-public-relays.mjs).
//
// Deliberately dependency-free — Node 22's global `fetch` and `WebSocket` —
// for the reason scripts/playwright-global.mjs gives: a browser-automation
// package would put a browser download in every `npm install`.

// First, before anything that could load nostr-tools.
import { FENCE_BINDING, fencedOrigins, pageFence, relayGuard, requireFence, serverRefusals, socketRefused } from './no-public-relays.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { PAGE_CLOCK, clockDriver, newClock } from './page-clock.mjs';

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The mini-player bar (`components/player.tsx`). One copy for the reason this
 *  file exists: five scripts each spelled it `[aria-label="Open fullscreen
 *  player"]`, the bar lost that label with its `role="button"` (#443), and all
 *  five went red at once with nothing pointing at the cause. */
export const MINI_BAR = '[data-mini-player]';

/** Init-script code that stores the person's WebLN pick (`bmb:webln_picked`)
 *  before the page's own code runs, so it survives a test's `localStorage.clear()`
 *  and each reload. Since 2026-12-17 a present extension is NO wallet until a
 *  press picks it (Chad: "they should just pick what wallet they want. And then
 *  we honor that."), so a script whose WebLN stand-in is meant to be the wallet
 *  puts this beside it. A script that tests the pick itself does not. */
export const PICK_WEBLN = `try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}`;

/** The unsent streamed sats on the disk, as page code: the newest record of
 *  `bmb:stream_pending:<id>` (one per item and page), or null. */
export const STREAM_PENDING = `(Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).map((k) => JSON.parse(localStorage.getItem(k))).sort((a, b) => b.savedMs - a.savedMs)[0] ?? null)`;

/** Init-script code that marks the newest "What's new" card (`lib/whats-new.ts`)
 *  as seen. Unmarked, the card opens 1.5 s after a load, over the page, and IS
 *  the first `[role="dialog"]`: two boost scripts looked for the boost sheet,
 *  found the card, and were red with nothing pointing at the cause (2026-12-18).
 *  Every tab gets it, unless the script asks for the card: `launchChrome({ whatsNew: true })`. */
const WHATS_NEW_ID = /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? '';
export const SEEN_WHATS_NEW = `try { localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)}); } catch {}`;

/** An init script (`Page.addScriptToEvaluateOnNewDocument`) that makes a
 *  WebLN extension PRESENT and PICKED, and refuses every call. For a script whose
 *  subject is NOT the wallet but which opens a boost modal: with no wallet at all,
 *  the wallet modal opens over the boost modal (`useWalletFirst`, docs/wallets.md),
 *  and focus, history and dialog counts change under the script. A picked
 *  extension is a wallet `pickRail()` pays with, so the boost modal opens alone,
 *  and nothing can be paid: `enable` rejects before any payment, and
 *  nothing in the app calls it without a press or a payment (no call on page
 *  load; its balance is read only once a payment or press enabled it in this
 *  page load: `npm run e2e:weblnprompt`). */
export const WEBLN_PRESENT = `(() => {
  ${PICK_WEBLN}
  const no = () => Promise.reject(new Error('e2e: this WebLN stub pays nothing'));
  window.webln = { enable: no, getInfo: no, getBalance: no, sendPayment: no, keysend: no, makeInvoice: no };
})();`;

/** The header `app/api/bug-report/route.ts` answers with a parse and no issue. */
export const BUG_REPORT_DRY_RUN_HEADER = 'X-Bug-Report-Dry-Run';

/**
 * Installed in every tab before any page script runs (`attach`). It wraps
 * `window.fetch` for `/api/bug-report` ONLY and adds the dry-run header, so a
 * script can drive "Report a bug" end to end against any server — a dev server
 * whose `.env.local` holds the token, or production — and never file an issue.
 *
 * Not CDP `Fetch`: five scripts call `Fetch.enable` with their own patterns,
 * which REPLACES any earlier list, and some continue every paused request.
 * Not `Network.setExtraHTTPHeaders`: a custom header on every request turns
 * each cross-origin feed fetch into a CORS preflight. A script that stubs the
 * route (e2e-beta) or records it (e2e-playback-log) wraps this one, and a
 * wrapper must call through to it rather than to a `fetch` it saved earlier.
 */
const BUG_REPORT_DRY_RUN = `(() => {
  const real = window.fetch;
  if (typeof real !== 'function' || real.__bmbDryRun) return;
  const wrapped = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url ?? '';
    if (!String(url).includes('/api/bug-report')) return real(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set(${JSON.stringify(BUG_REPORT_DRY_RUN_HEADER)}, '1');
    return real(input, { ...init, headers });
  };
  wrapped.__bmbDryRun = true;
  window.fetch = wrapped;
})();`;

/** `CHROME_PATH`, else the first of the usual install paths that exists. */
export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

/** Exit 1 with `message` unless `url` answers 2xx. */
export async function requireApp(url, message) {
  const up = await fetch(url).then((r) => r.ok).catch(() => false);
  if (!up) {
    console.error(message);
    console.error('(A test needs the fenced server: `npm run e2e:server -- dev|start -p <port>`, docs/testing.md.)');
    process.exit(1);
  }
  await requireFence(url);
}

/** What the pages' fence refused in this run, as `socket <url>` or `POST <url>`. */
export const pageRefusals = [];

/** Every browser this process launched and has not closed. */
const live = new Set();
/** The empty relay on this machine that takes the place of every public one. */
let fenceRelay = null;
let hooksInstalled = false;

/**
 * Start a muted Chrome on a free debug port and attach to its first tab.
 *
 * `args` carries the script's own flags (window size, `--disable-gpu`, host
 * resolver rules …) and is appended as given. `autoplay` adds
 * `--autoplay-policy=no-user-gesture-required`; the tab is muted either way.
 * `whatsNew: true` leaves the "What's new" card as a listener gets it.
 *
 * `outsideRelay` is a relay on this machine that takes the page's outside sockets in
 * place of the empty one.
 * `clock` gives every tab a clock the script can move: `page.skip(ms)` in place of
 * `wait(ms)`, and `page.skipUntil(expr, ms)` (scripts/page-clock.mjs).
 * `--headed` and `--keep` are read from argv by default, as every script
 * already did. `--no-sandbox` only when actually running as root: an
 * unconditional one is the kind of flag that gets copied.
 *
 * Returns `{ page, openTab(url), openSpace(), port, profile, close() }`.
 */
export async function launchChrome(options = {}) {
  for (let n = 1; ; n++) {
    // At the limit of processes and threads (a test space has one, and each Chrome takes about
    // 170) Chrome opens its port and offers a tab, but the tab never answers, and a script
    // waited for it until its time limit (2026-12-26). So the tab answers here first.
    const start = { browser: null, noRoom: false };
    const full = new Promise((r) => { start.full = r; });
    const up = startChrome(options, start).then(async (b) => ((await b.page.js('1')) === 1 ? b : null));
    up.catch(() => {});
    let error = null;
    const b = await Promise.race([up, full, wait(30_000)]).catch((e) => { error = e; });
    if (b && !start.noRoom) return b;
    if (start.browser) await closeBrowser(start.browser, { force: true });
    if (error && !start.noRoom) throw error;
    if (n === 5) throw error ?? new Error(`Chrome started five times and its tab never answered${start.noRoom ? `: ${NO_ROOM}` : ''}.`);
    console.log(`cdp: ${start.noRoom ? NO_ROOM : 'the tab of a new Chrome does not answer'}; it starts again`);
    await wait(2000 * n + Math.random() * 3000); // not all of them in the same moment again
  }
}

/** `scripts/browser-tests.mjs` looks for "no more processes or threads". */
const NO_ROOM = 'Chrome got no more processes or threads on this machine';

async function startChrome({
  name,
  args = [],
  autoplay = false,
  clock = false,
  outsideRelay = undefined,
  whatsNew = false,
  headed = process.argv.includes('--headed'),
  keep = process.argv.includes('--keep'),
}, start) {
  installHooks();
  if (outsideRelay && socketRefused(outsideRelay)) throw new Error(`launchChrome: outsideRelay must be on this machine, got ${outsideRelay}`);
  if (!fenceRelay) { fenceRelay = createRelay({ port: 0, log: null }); fenceRelay.url = `ws://127.0.0.1:${await fenceRelay.ready}/`; }
  const profile = mkdtempSync(join(tmpdir(), `bmb-e2e-${name}-`));
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const bin = chromePath();
  const child = spawn(bin, [
    ...(headed ? [] : ['--headless=new']),
    ...(asRoot ? ['--no-sandbox'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--mute-audio',
    // No 1.4 GB code-sign copy of Chrome under $TMPDIR/../X/ on macOS. Chrome makes one
    // per start and only CDP Browser.close removes it; the SIGTERM/SIGKILL in
    // closeBrowser leave it (measured 2026-11-11). Other platforms ignore the name.
    // Chrome keeps only the LAST --disable-features, so a feature passed in `args`
    // would replace this one: add it to this list instead.
    // HardwareMediaKeyHandling: without it a test that plays does not enter "Now Playing" of macOS,
    // whose widgets then took 2 to 4 cores (2026-12-26), and Chad's media keys stay his own.
    // `navigator.mediaSession` in the page works as before.
    '--disable-features=MacAppCodeSignClone,HardwareMediaKeyHandling',
    // A Linux space has no mouse device, so Chrome says `hover: none` at a desktop size, and a
    // test of a hover was red there alone. This is the mouse; touch emulation still turns it off.
    ...(process.platform === 'linux' ? ['--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'] : []),
    ...(autoplay ? ['--autoplay-policy=no-user-gesture-required'] : []),
    ...args,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const b = { name, child, profile, keep, outsideRelay, whatsNew, clock: clock ? newClock() : null, port: 0, tabs: new Set(), closed: false };
  live.add(b);
  start.browser = b;

  // Chrome writes to stderr for its whole life, so the pipe has to be drained
  // or it fills and Chrome blocks. The tail is kept for the error message.
  let stderrTail = '';
  child.stderr.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000);
    const line = !start.noRoom && /^.*(Zygote could not fork|Resource temporarily unavail).*$/m.exec(stderrTail)?.[0];
    if (!line) return;
    start.noRoom = true;
    start.full();
    if (b.page) console.log(`cdp: ${NO_ROOM}: a red check after this line may not be the app's fault. Chrome said: ${line.slice(0, 200)}`);
  });
  let startError = null;
  child.on('error', (e) => { startError = e; });

  for (let i = 0; i < 200 && !b.port; i++) {
    if (startError) break;
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      if (port > 0) b.port = port;
    } catch { /* not written yet */ }
    if (!b.port) {
      const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(stderrTail);
      if (m) b.port = Number(m[1]);
    }
    if (!b.port) await wait(100);
  }
  if (!b.port) {
    await closeBrowser(b, { force: true });
    const why = startError?.code === 'ENOENT'
      ? `Chrome was not found at ${bin}. Set CHROME_PATH.`
      : `Chrome never opened a debug port (${bin}).${stderrTail ? `\n${stderrTail.trim()}` : ''}`;
    throw new Error(why);
  }

  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${b.port}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
    } catch { /* still coming up */ }
    if (!target) await wait(100);
  }
  if (!target) {
    await closeBrowser(b, { force: true });
    throw new Error(`Chrome on port ${b.port} never offered a page target.`);
  }

  b.page = await attach(b, target);
  // Opened blank and navigated AFTER `attach`: `/json/new?<url>` loads the page
  // before the bug-report guard exists in the tab.
  b.openTab = async (url = 'about:blank') => {
    const t = await (await fetch(`http://127.0.0.1:${b.port}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json();
    const tab = await attach(b, t);
    if (url !== 'about:blank') await tab.send('Page.navigate', { url });
    return tab;
  };
  // Storage of its own (localStorage, cookies, workers), as a private window has, so a
  // script can run sections side by side in ONE browser. `openTab` opens a tab in it. `clock`:
  // a `newClock()` that some spaces share, two devices of one person (scripts/two-devices.mjs).
  b.openSpace = async ({ clock = b.clock } = {}) => {
    const { browserContextId } = await browserCall(b, 'Target.createBrowserContext', { disposeOnDetach: false });
    return {
      openTab: async () => {
        const { targetId } = await browserCall(b, 'Target.createTarget', { url: 'about:blank', browserContextId });
        const list = await (await fetch(`http://127.0.0.1:${b.port}/json/list`)).json();
        return attach(b, list.find((t) => t.id === targetId), clock);
      },
      close: () => browserCall(b, 'Target.disposeBrowserContext', { browserContextId }),
    };
  };
  b.close = () => closeBrowser(b);
  return b;
}

/** One command to the browser itself (a page's own socket may not make a context). */
async function browserCall(b, method, params) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${b.port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      ws.addEventListener('error', () => reject(new Error('the browser socket did not open')), { once: true });
      ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data);
        if (m.id !== 1) return;
        if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result);
      });
      ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method, params })), { once: true });
    });
  } finally { ws.close(); }
}

/**
 * One tab: `send` resolves the raw CDP reply (`{ id, result?, error? }`) and
 * REJECTS once the socket closes, so a dead browser fails the run instead of
 * hanging it. `js` returns `undefined` when the page throws — right for a
 * poll whose expression throws until the element exists; `jsOrThrow` throws
 * the page's own error. `on(fn)` sees every CDP event and returns its remover.
 * Every tab carries `pageFence` and `BUG_REPORT_DRY_RUN`; no script may remove them.
 */
async function attach(b, target, clock = b.clock) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('the CDP socket did not open')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  const handlers = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id).resolve(m);
      pending.delete(m.id);
    } else if (m.method === 'Runtime.bindingCalled' && m.params.name === FENCE_BINDING) {
      pageRefusals.push(m.params.payload); // no script's own binding handler may see it
    } else if (m.method) {
      for (const h of handlers) h(m);
    }
  });
  ws.addEventListener('close', () => {
    for (const p of pending.values()) p.reject(new Error('the CDP socket closed'));
    pending.clear();
  });

  const rawSend = (method, params = {}) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) {
      reject(new Error(`the CDP socket is closed (${method})`));
      return;
    }
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const send = async (method, params = {}) => {
    if (method === 'Page.navigate') await requireFence(params.url);
    return rawSend(method, params);
  };
  const evaluate = (expression) =>
    send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const js = async (expression) => (await evaluate(expression)).result?.result?.value;
  const jsOrThrow = async (expression) => {
    const r = await evaluate(expression);
    const d = r.result?.exceptionDetails;
    if (d) throw new Error(d.exception?.description ?? d.text ?? 'eval failed');
    return r.result?.result?.value;
  };
  /**
   * Click the element `expr` names WITH a user gesture, as a real tap. Use it
   * for any click whose test then reads or walks the tab's history. Chrome
   * keeps 50 entries per tab and, when full, drops the oldest entry the page
   * pushed over with NO user activation — which a plain `js('….click()')` is —
   * so a page under a modal's entry vanishes and a correct `go(-1)` lands a
   * page too far (docs/testing.md, the 50-entry cap). False if no element.
   */
  const tap = async (expr) => (await send('Runtime.evaluate', {
    expression: `(() => { const el = ${expr}; if (!el) return false; el.click(); return true; })()`,
    returnByValue: true,
    userGesture: true,
  })).result?.result?.value === true;
  /**
   * One finger: down, sideways by `dx`, up; with no `dx` it is a tap, and Chrome makes the click.
   * Never `Input.synthesizeTapGesture` or `synthesizeScrollGesture`: Chrome on Linux answers
   * both with success and does nothing (2026-12-26).
   */
  const finger = async (x, y, dx = 0) => {
    const at = (px) => [{ x: Math.round(px), y: Math.round(y) }];
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(x) });
    if (!dx) await wait(50);
    for (let i = 1; dx && i <= 10; i++) { await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x + (dx * i) / 10) }); await wait(16); }
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  /** How many entries the tab can still add before Chrome's 50-entry cap. */
  const historyRoom = async () => 50 - ((await send('Page.getNavigationHistory')).result?.entries?.length ?? 0);
  const until = async (expression, ms = 20000, step = 250) => {
    for (let t = 0; t < ms; t += step) {
      if (await js(expression)) return true;
      await wait(step);
    }
    return false;
  };
  // Before the tab is handed out, so no page this tab loads runs without it.
  // A failure throws: a run without the guard can file a public issue.
  for (const [what, method, params] of [
    ['test fence\'s binding', 'Runtime.addBinding', { name: FENCE_BINDING }],
    ['test fence', 'Page.addScriptToEvaluateOnNewDocument', { source: pageFence(b.outsideRelay ?? fenceRelay.url) }],
    ['bug-report dry-run guard', 'Page.addScriptToEvaluateOnNewDocument', { source: BUG_REPORT_DRY_RUN }],
    ...(b.whatsNew ? [] : [['"What\'s new" note', 'Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW }]]),
  ]) {
    const set = await send(method, params);
    if (set.error) throw new Error(`could not install the ${what}: ${set.error.message}`);
  }

  // After the fence, so the clock watches the fence's sockets, and before every script's own.
  let time = null;
  if (clock) {
    const set = await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_CLOCK });
    if (set.error) throw new Error(`could not install the page clock: ${set.error.message}`);
    time = clockDriver({ send, js, store: clock });
    if (clock.ms) await time.skip(0); // a later tab starts where the first one is
  }
  const noClock = () => { throw new Error('this browser has no page clock: launchChrome({ clock: true })'); };

  const tab = {
    targetId: target.id,
    ws,
    send,
    on: (fn) => { handlers.add(fn); return () => handlers.delete(fn); },
    js,
    jsOrThrow,
    tap,
    finger,
    historyRoom,
    until,
    skip: time?.skip ?? noClock,
    skipUntil: time?.skipUntil ?? noClock,
    hold: time?.hold ?? wait,
    ahead: time?.ahead ?? (() => 0),
    close: async () => {
      b.tabs.delete(tab);
      await fetch(`http://127.0.0.1:${b.port}/json/close/${target.id}`).catch(() => {});
      try { ws.close(); } catch { /* already closed */ }
    },
  };
  b.tabs.add(tab);
  return tab;
}

/** PIDs whose command line names this profile — Chrome and its helpers. */
function holders(profile) {
  try {
    return execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.includes(`--user-data-dir=${profile}`))
      .map((l) => Number(l.trim().split(/\s+/)[0]))
      .filter((pid) => pid > 0 && pid !== process.pid);
  } catch {
    return [];
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function sweep(profile) {
  const left = holders(profile);
  for (const pid of left) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
  if (left.length) console.error(`cdp: killed ${left.length} process(es) still holding ${profile}`);
}

function removeProfile(profile) {
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
}

async function closeBrowser(b, { force = false } = {}) {
  if (b.closed) return;
  b.closed = true;
  live.delete(b);
  if (!live.size) { fenceRelay?.kill(); fenceRelay = null; }
  if (b.keep && !force) {
    console.log(`--keep: Chrome left running on port ${b.port}, profile ${b.profile}`);
    return;
  }
  for (const t of [...b.tabs]) await t.close();
  const exited = () => b.child.exitCode !== null || b.child.signalCode !== null;
  if (!exited()) {
    const gone = new Promise((r) => b.child.once('exit', r));
    b.child.kill('SIGTERM');
    await Promise.race([gone, wait(5000)]);
    if (!exited()) b.child.kill('SIGKILL');
  }
  sweep(b.profile);
  removeProfile(b.profile);
}

/** The `exit` hook runs synchronously, so it cannot await: signal, poll with a
 *  blocking sleep, then sweep. */
function closeSync(b) {
  if (b.closed) return;
  b.closed = true;
  if (b.keep) return;
  const pid = b.child.pid;
  if (pid && alive(pid)) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    const nap = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 30 && alive(pid); i++) Atomics.wait(nap, 0, 0, 100);
  }
  sweep(b.profile);
  removeProfile(b.profile);
}

function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.on('exit', () => { for (const b of [...live]) closeSync(b); });
  // Without these a Ctrl-C skips the `exit` hook entirely.
  process.on('SIGINT', () => process.exit(130));
  process.on('SIGTERM', () => process.exit(143));
}

/** One line that says what the fence refused: the pages, the test servers and this process. */
async function printRefusals() {
  const server = (await Promise.all(fencedOrigins().map(serverRefusals))).filter(Boolean);
  const all = [
    ...pageRefusals,
    ...server.flatMap((r) => [...r.sockets.map((u) => `server socket ${u}`), ...r.sends.map((u) => `server ${u}`)]),
    ...relayGuard.refused.map((u) => `script socket ${u}`), ...relayGuard.sends.map((u) => `script ${u}`),
  ];
  const sockets = all.filter((l) => /^(server |script )?socket /.test(l)).length;
  console.log(`  fence: ${sockets} outside socket(s) and ${all.length - sockets} outside send(s) refused${all.length ? ` (${[...new Set(all)].slice(0, 12).join(', ')})` : ''}`);
}

/** Close every browser this process started, then exit with `code`. */
export async function exit(code) {
  await printRefusals();
  for (const b of [...live]) await closeBrowser(b);
  process.exit(code);
}

/**
 * The assertion helpers, in both shapes the scripts already used, so a
 * migrated assertion keeps its exact meaning:
 * - `equal(label, actual, expected)` — JSON equality, prints both on failure;
 * - `ok(label, cond, detail)` — a boolean, with `detail` printed on failure;
 * - `pass(label)` / `fail(label, detail)` — for a script that decides itself.
 * Every line starts `ok` or `FAIL`, which is what a before/after diff reads.
 * `print` takes the lines of a section that runs beside others, to print them together.
 */
export function checker(print = console.log) {
  let fails = 0;
  let count = 0;
  const report = (passed, label, detail) => {
    count++;
    print(`  ${passed ? 'ok  ' : 'FAIL'} ${label}`);
    if (!passed) {
      fails++;
      if (detail) print(`         ${detail}`);
    }
    return passed;
  };
  return {
    equal: (label, actual, expected) => {
      const passed = JSON.stringify(actual) === JSON.stringify(expected);
      return report(passed, label,
        `expected ${JSON.stringify(expected)}\n         actual   ${JSON.stringify(actual)}`);
    },
    ok: (label, cond, detail = '') => report(!!cond, label, detail),
    pass: (label) => report(true, label),
    fail: (label, detail = '') => report(false, label, detail),
    get fails() { return fails; },
    get count() { return count; },
  };
}
