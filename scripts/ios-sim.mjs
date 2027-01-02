// THE SIMULATED iPHONE, with the controls of a tab of scripts/cdp.mjs, so that a script can run the
// same steps in the real WebKit of iOS. Why: a pass in Chrome, or in WebKit on a computer, proves
// nothing about how sound STARTS on an iPhone (docs/testing.md, "Sound on the simulated iPhone").
//
// It needs a Mac with Xcode and an iOS runtime (`DEVELOPER_DIR` names an Xcode that is not the
// selected one). No window opens, and nothing stays: `close()` deletes the phone that it made.
// A new phone starts a hundred programs of its own for some minutes, and a time measured then is
// wrong, so nothing runs before the computer is calm. `PHONE=<udid>` takes a phone that runs
// already, and leaves it: one start for more than one run.
// The page reaches this machine only, as every page of cdp.mjs does.
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { pageFence } from './no-public-relays.mjs';

const run = promisify(execFile);
const ID = 'local.bmb.iossim';
const CALM_LOAD = 12; const CALM_MS = 8 * 60_000;
const AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1';
const PLIST = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${ID}</string><key>CFBundleExecutable</key><string>App</string><key>CFBundleName</key><string>App</string>
<key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string><key>UILaunchScreen</key><dict/>
<key>UIBackgroundModes</key><array><string>audio</string></array>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>`;

/** Runs on each page after the fence of every test: no read from outside either, and `/api/*`
 *  is asked of the script. */
const FENCE = (control) => `(() => {
  const here = (u) => { try { const x = new URL(u, location.href); return ['127.0.0.1', 'localhost'].includes(x.hostname) || ['blob:', 'data:'].includes(x.protocol); } catch { return true; } };
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const r = new Request(input, init); const u = new URL(r.url);
    if (!here(r.url)) throw new TypeError('not on this machine: ' + u.host);
    if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return real(input, init);
    const a = await (await real('${control}/api', { method: 'POST', body: JSON.stringify({ url: r.url, method: r.method, postData: r.method === 'GET' ? undefined : await r.text() }) })).json();
    return new Response(a.body, { status: a.status, headers: { 'content-type': 'application/json' } });
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...x) { if (!here(u)) throw new TypeError('not on this machine'); return open.call(this, m, u, ...x); };
  const WS = window.WebSocket;
  window.WebSocket = new Proxy(WS, { construct: (T, [u, p]) => new T(here(u.replace(/^ws/, 'http')) ? u : 'ws://127.0.0.1:9/', p ?? []) });
  navigator.sendBeacon = () => true;
})();`;

export async function launchPhone() {
  const dir = mkdtempSync(join(tmpdir(), 'bmb-ios-'));
  const xcrun = async (...a) => (await run('xcrun', a, { maxBuffer: 1 << 26 })).stdout;
  const simctl = (...a) => xcrun('simctl', ...a);
  const app = join(dir, 'App.app'); mkdirSync(app); writeFileSync(join(app, 'Info.plist'), PLIST);
  const given = process.env.PHONE; let udid = null;
  const gone = () => { if (udid && !given) spawnSync('xcrun', ['simctl', 'delete', udid]); udid = null; rmSync(dir, { recursive: true, force: true }); };
  process.once('exit', gone);
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => process.exit(1));

  const runtime = JSON.parse(await simctl('list', 'runtimes', '-j')).runtimes.filter((r) => r.isAvailable && /iOS/.test(r.name)).at(-1);
  if (!runtime) throw new Error('No iOS runtime is installed: docs/testing.md, "Sound on the simulated iPhone".');
  const type = runtime.supportedDeviceTypes.filter((d) => /^iPhone \d+$/.test(d.name)).at(-1);
  await xcrun('--sdk', 'iphonesimulator', 'swiftc', '-suppress-warnings', '-parse-as-library', '-target', 'arm64-apple-ios17.0-simulator', fileURLToPath(new URL('./ios-sim/App.swift', import.meta.url)), '-o', join(app, 'App'));
  await run('codesign', ['-s', '-', '-f', app]);
  udid = given || (await simctl('create', `bmb-${process.pid}`, type.identifier, runtime.identifier)).trim();
  await simctl('bootstatus', udid, '-b');
  for (const end = Date.now() + CALM_MS; loadavg()[0] > CALM_LOAD; await new Promise((r) => setTimeout(r, 5000))) {
    if (Date.now() > end) throw new Error(`The load of this computer stays at ${loadavg()[0].toFixed(0)}: no time measured now would be right.`);
  }
  await simctl('install', udid, app);

  // --- the script's side of the line -----------------------------------------------------------
  const handlers = new Set(); const answers = new Map(); const asked = new Map(); const queue = [];
  let free = null; let ids = 0; const sources = [];
  const key = `/${randomUUID()}`; // no other page of this computer can answer for the phone
  const server = createServer(async (req, res) => {
    if (!req.url.startsWith(key)) { res.statusCode = 404; res.end(); return; }
    const path = req.url.slice(key.length);
    res.setHeader('access-control-allow-origin', '*');
    let b = ''; for await (const c of req) b += c;
    const say = (v) => res.end(JSON.stringify(v));
    if (path === '/next') {
      const m = JSON.parse(b || '{}'); if (m.id && answers.get(m.id)?.step) { answers.get(m.id).done(); answers.delete(m.id); }
      const give = (x) => say(x); if (queue.length) give(queue.shift()); else free = give;
    } else if (path === '/answer') { const m = JSON.parse(b); answers.get(m.id)?.done(m); answers.delete(m.id); say({}); }
    else if (path === '/api') {
      const id = `r${++ids}`; asked.set(id, say);
      for (const h of handlers) h({ method: 'Fetch.requestPaused', params: { requestId: id, request: JSON.parse(b) } });
    } else say({});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const control = `http://127.0.0.1:${server.address().port}${key}`;
  const push = (m, step) => new Promise((done) => { m.id = ++ids; answers.set(m.id, { done, step }); if (free) { free(m); free = null; } else queue.push(m); });
  const script = () => push({ source: [pageFence(), FENCE(control), ...sources].join('\n;') }, true);
  const launch = async () => { free = null; await promisify(execFile)('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, ID], { env: { ...process.env, SIMCTL_CHILD_CONTROL: control, SIMCTL_CHILD_AGENT: AGENT } }); await script(); };
  await launch();

  /** Undefined when the page throws, or is gone in the middle of it, as `js` of cdp.mjs. */
  const js = async (expr) => { const a = await Promise.race([push({ js: expr }), new Promise((r) => setTimeout(r, 15000))]); return a?.value == null ? undefined : JSON.parse(a.value); };
  const until = async (expr, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  const page = {
    js, until, on: (f) => { handlers.add(f); return () => handlers.delete(f); },
    tap: (el) => js(`(() => { const x = ${el}; x.scrollIntoView({ block: 'center' }); x.click(); return true; })()`),
    async send(method, p = {}) {
      if (method === 'Page.navigate') { await js('window.__left = true'); await push({ url: p.url }, true); await until('!window.__left', 20000); }
      if (method === 'Page.addScriptToEvaluateOnNewDocument') { sources.push(p.source); await script(); }
      if (method === 'Fetch.fulfillRequest') { asked.get(p.requestId)?.({ status: p.responseCode, body: Buffer.from(p.body, 'base64').toString() }); asked.delete(p.requestId); }
      if (method === 'Page.captureScreenshot') { const f = join(dir, 's.png'); await simctl('io', udid, 'screenshot', f); return { result: { data: (await import('node:fs')).readFileSync(f).toString('base64') } }; }
      return { result: {} };
    },
  };
  return {
    runtime: runtime.name, openSpace: async () => ({ openTab: async () => page, close: async () => {} }),
    /** The app is closed by the listener and opened again: a new process, the same storage. */
    reopen: launch,
    /** Another app comes to the front, and ours is hidden; `front` brings it back. */
    hide: () => simctl('launch', udid, 'com.apple.Preferences'),
    front: () => simctl('launch', udid, ID),
    close: async () => { server.closeAllConnections(); server.close(); gone(); },
  };
}
