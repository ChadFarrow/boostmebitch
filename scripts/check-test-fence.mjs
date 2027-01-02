// `npm run check:testfence`: no test may reach a public Nostr relay, BoostBox, podping or
// a webhook (Chad, 2026-12-19, for every project: test notes were counted as real ones).
//
// scripts/no-public-relays.mjs is the one fence, for the page, the script and the test
// server. `npm run e2e:fence` proves it in a browser. This file pins, with no browser:
//   1. its rules, on the addresses the app really uses;
//   2. the page's side, run in a fake window, and the server's side, in a real process;
//   3. that no script goes around it: a new one that starts a browser or an app server
//      without it, or an e2e that never loads it, fails here by name.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FENCE_BINDING, LIVE_READERS, PAGE_FENCE, sendRefused, socketRefused } from './no-public-relays.mjs';
import { SENDING_ENV, testServerEnv } from './test-server.mjs';

let fails = 0;
let count = 0;
const ok = (label, cond, detail = '') => {
  count++;
  if (cond) return;
  fails++;
  console.log(`FAIL  ${label}${detail ? `\n      ${detail}` : ''}`);
};
const same = (label, a, b) => ok(label, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ── 1. The rules ─────────────────────────────────────────────────────────────
for (const u of ['wss://relay.damus.io', 'wss://relay.primal.net/', 'ws://192.168.0.243:3355', 'wss://127.0.0.1.nip.io', 'wss://localhost.evil.com', 'ws://user@relay.example.com', 'not a url']) {
  ok(`socket refused: ${u}`, socketRefused(u));
}
for (const u of ['ws://127.0.0.1:7777', 'ws://localhost:3000/_next/webpack-hmr', 'ws://[::1]:9', 'wss://localhost/']) ok(`socket passes: ${u}`, !socketRefused(u));

const INDEX = 'https://index.example.com';
for (const [m, u] of [
  ['POST', 'https://tardbox.com/boost'],
  ['post', 'https://tardbox.com/boost'],
  ['POST', 'https://api.github.com/repos/ChadFarrow/boostmebitch/issues'],
  ['PUT', 'https://blossom.primal.net/upload'],
  ['DELETE', 'https://www.boostmebuddy.com/api/clips/1'],
  ['POST', 'https://beta.boostmebitch.com/api/community-playlists'],
  ['POST', 'https://beta.boostmebitch.com/api/nostr/site-sign'],
  // The two writes that go out as GETs, and are permanent.
  ['GET', 'https://api.podcastindex.org/api/1.0/hub/pubnotify?url=https%3A%2F%2Fa.com%2Ff.xml'],
  ['GET', 'https://pusher.example.com/podping?url=https%3A%2F%2Fa.com%2Ff.xml&reason=update&medium=musicL&detailed_response=true'],
  ['GET', 'https://api.podcastindex.org/api/1.0/add/byfeedurl?url=https%3A%2F%2Fa.com%2Ff.xml'],
  ['POST', 'https://api.podcastindex.org/api/1.0/add/byfeedurl?url=x'],
  ['PUT', `${INDEX}/pi/podcasts`],
  ['POST', 'https://other.example.com/pi/podcasts'],
  ['POST', 'https://spark.lightspark.com.evil.com/x'],
]) ok(`send refused: ${m} ${u}`, sendRefused(m, u, INDEX));
for (const [m, u] of [
  ['GET', 'https://feeds.example.com/show.xml'],
  ['GET', 'https://api.podcastindex.org/api/1.0/podcasts/byfeedid?id=1'],
  [undefined, 'https://api.podcastindex.org/api/1.0/podcasts/byfeedurl?url=https%3A%2F%2Fa.com%2Ff.xml'],
  ['POST', 'https://api.podcastindex.org/api/1.0/podcasts/batch/byguid'],
  ['POST', `${INDEX}/pi/episodes`],
  ['GET', 'https://podping-viewer.example.com/api/live'],
  ['POST', 'http://127.0.0.1:3000/api/lightning/boostbox'],
  ['GET', 'http://127.0.0.1:48555/podping?url=x&reason=update'],
  ['POST', 'https://lnurl.e2e.invalid/cb'],
  ['POST', 'https://beta.boostmebitch.com/api/by-guid/batch'],
  ['POST', 'https://0.spark.lightspark.com/spark.SparkService/x'],
  ['POST', 'blob:http://127.0.0.1/1'],
]) ok(`send passes: ${m} ${u}`, !sendRefused(m, u, INDEX));

// ── 2. The two sides that run elsewhere ──────────────────────────────────────
{
  const opened = []; const fetched = []; const told = [];
  class FakeSocket { constructor(u) { opened.push(u); } }
  class XHR { open(m, u) { fetched.push(`${m} ${u}`); } }
  const window = { WebSocket: FakeSocket, fetch: async (u) => { fetched.push(String(u)); return 'ok'; }, [FENCE_BINDING]: (l) => told.push(l) };
  const ctx = vm.createContext({ window, document: { baseURI: 'http://127.0.0.1:3000/x' }, navigator: { sendBeacon: (u) => { fetched.push(`beacon ${u}`); return true; } }, XMLHttpRequest: XHR, Request: class {}, URL, Promise, TypeError, String, Object });
  vm.runInContext(PAGE_FENCE, ctx);
  vm.runInContext(PAGE_FENCE, ctx); // a second install changes nothing
  const outcome = await vm.runInContext(`(async () => {
    new window.WebSocket('wss://relay.damus.io/?k=secret'); new window.WebSocket('ws://127.0.0.1:7777');
    const a = await window.fetch('https://tardbox.com/boost', { method: 'POST' }).then(() => 'sent', () => 'refused');
    const b = await window.fetch('/api/lightning/boostbox', { method: 'POST' });
    new XMLHttpRequest().open('POST', 'https://hook.example.com/x');
    // A test's stand-in extends the fence's socket: the fence turns it, and its own \`send\` stays (e2e:communitynote).
    class StandIn extends window.WebSocket { send() { return 'its own'; } }
    const own = new StandIn('wss://relay.primal.net').send?.();
    return [a, b, navigator.sendBeacon('https://hook.example.com/y', ''), navigator.sendBeacon('/z', ''), own];
  })()`, ctx);
  same('page: outside refused, local passes, a stand-in keeps its own send', [...outcome], ['refused', 'ok', false, true, 'its own']);
  same('page: an outside socket goes to the dead local port', opened, ['ws://127.0.0.1:9/', 'ws://127.0.0.1:7777', 'ws://127.0.0.1:9/']);
  same('page: only local requests went out', fetched, ['/api/lightning/boostbox', 'POST http://127.0.0.1:9/', 'beacon /z']);
  same('page: each refusal is told once, with no query', told, ['socket wss://relay.damus.io/', 'POST https://tardbox.com/boost', 'POST https://hook.example.com/x', 'socket wss://relay.primal.net/', 'POST https://hook.example.com/y']);
}
{
  const env = testServerEnv({ PATH: process.env.PATH, SITE_NOSTR_SK: 'given', NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --no-warnings` });
  same('server: a value the test gives stays, the rest is empty (Next keeps empty over .env.local)',
    SENDING_ENV.map((k) => env[k]), SENDING_ENV.map((k) => (k === 'SITE_NOSTR_SK' ? 'given' : '')));
  // A public address that is never asked: if the fence were gone, `.invalid` as the socket
  // host and the dead DNS of checks.sh still send nothing.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import http from 'node:http'; import https, { request } from 'node:https'; import WS from 'ws';
    const out = [];
    try { new WebSocket('wss://relay.fence.invalid'); out.push('open'); } catch { out.push('refused'); }
    out.push(await fetch('https://tardbox.com.fence.example.com/boost', { method: 'POST', body: '{}' }).then(() => 'sent', (e) => /fence/.test(e.message) ? 'refused' : 'tried'));
    try { request({ method: 'POST', hostname: 'hook.fence.example.com', path: '/x?token=secret' }).on('error', () => {}); out.push('tried'); } catch { out.push('refused'); }
    try { new WS('wss://ws.fence.invalid/r?k=secret').on('error', () => {}); out.push('tried'); } catch { out.push('refused'); }
    try { https.get('https://pusher.fence.example.com/podping?url=x&reason=update').on('error', () => {}); out.push('tried'); } catch { out.push('refused'); }
    const s = http.createServer((q, a) => a.end('<script src="/_next/x.js">')).listen(0, '127.0.0.1', async () => {
      const base = 'http://127.0.0.1:' + s.address().port;
      out.push(await (await fetch(base + '/__bmb-test-fence')).json(), (await (await fetch(base + '/')).text()).length);
      console.log(JSON.stringify(out)); process.exit(0);
    });`], { env, encoding: 'utf8', timeout: 20000 });
  same('server: a preloaded process refuses, stays up, and says what it refused', JSON.parse(r.stdout.trim().split('\n').pop() || 'null'),
    ['refused', 'refused', 'refused', 'refused', 'refused', {
      fence: true, sockets: ['wss://relay.fence.invalid', 'https://ws.fence.invalid:443/r'],
      sends: ['POST https://tardbox.com.fence.example.com/boost', 'POST https://hook.fence.example.com/x', 'GET https://pusher.fence.example.com/podping'],
    }, 26]);

  /** What `requireFence` does with a server that answers `body`, as its exit code. */
  const ask = (url, body) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import http from 'node:http'; import { requireFence } from ${JSON.stringify(new URL('./no-public-relays.mjs', import.meta.url).href)};
    const s = http.createServer((q, a) => { a.statusCode = 404; a.end(${JSON.stringify(body)}); }).listen(0, '127.0.0.1', async () => {
      await requireFence(${JSON.stringify(url)} || 'http://127.0.0.1:' + s.address().port + '/x'); process.exit(0); });`], { encoding: 'utf8', timeout: 20000 }).status;
  same('an app server with no fence is refused', ask('', '<script src="/_next/static/a.js"></script>'), 2);
  same('a script\'s own stub server is not', ask('', 'not here'), 0);
  same('a live site is refused for a script that is not named', ask('https://beta.boostmebitch.com/', ''), 2);
}

// With no arguments its list is the public relays. `.invalid` would be just as dead if the refusal were gone.
same('probe:kinds writes to no relay outside', spawnSync(process.execPath, [new URL('./probe-relay-kinds.mjs', import.meta.url).pathname, '--relay', 'wss://relay.fence.invalid'], { encoding: 'utf8', timeout: 20000 }).status, 2);

// ── 3. No script goes around it ──────────────────────────────────────────────
/** Starts no browser of its own: it watches the app that is open on a phone in Chad's hand, and presses play and the lock key. */
const PHONE_WATCHER = 'android-advance.mjs';
/** A Node loader hook, not a test. */
const NOT_A_TEST = 'e2e-resolve-hook.mjs';
/** Scripts that sign or send an event without the fence, each with its reason. */
const SIGNS_WITHOUT_FENCE = {
  'local-relay.mjs': 'is the relay on this machine',
  'seed-local-relay.mjs': 'reads public relays, writes to the one on this machine',
  'probe-relay-kinds.mjs': 'its write half refuses a relay that is not on this machine',
  'publish-site-profile.mjs': 'no test: Chad publishes the profile of the site key with it',
  'check-community.mjs': 'signs, opens no socket',
  'check-favbackup.mjs': 'signs, opens no socket',
  'check-nip46-errors.mjs': 'signs, opens no socket',
  'check-relay-req.mjs': 'sockets to its own server on 127.0.0.1',
  'check-relay-socket.mjs': 'a stand-in socket class',
};

const code = (src) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
/** What is wrong with one script, as a list of sentences. */
function faults(name, src) {
  const c = code(src);
  const out = [];
  if (/remote-debugging-(port|pipe)|devtools_remote|loadPlaywright\(|import\(['"]playwright|from ['"](playwright|puppeteer)|\.launch(PersistentContext)?\(/.test(c)
    && !/(addInitScript\(PAGE_FENCE\)|source: PAGE_FENCE)/.test(c)) {
    out.push('starts a browser without PAGE_FENCE: use launchChrome (scripts/cdp.mjs), or put PAGE_FENCE in every page before it navigates');
  }
  if (/['"]simctl['"]/.test(c) && !/source: \[pageFence\(\),/.test(c)) {
    out.push('starts a simulated phone without pageFence() in front of every page (scripts/ios-sim.mjs)');
  }
  if (/next\/dist\/bin\/next|\.bin\/next|spawn\w*\(\s*['"](npx|next)['"]/.test(c) && !/testServerEnv\(/.test(c)) {
    out.push('starts an app server without testServerEnv (scripts/test-server.mjs)');
  }
  if (/finalizeEvent\(|['"]EVENT['"]|\.publish\(/.test(c) && !/^e2e-/.test(name) && !Object.hasOwn(SIGNS_WITHOUT_FENCE, name)
    && !/['"]\.\/(cdp|no-public-relays)\.mjs['"]/.test(c)) {
    out.push('signs or sends an event without the fence: import ./no-public-relays.mjs first, or name it in SIGNS_WITHOUT_FENCE with its reason');
  }
  if (/^e2e-/.test(name)) {
    const browser = /\blaunchChrome\(/.test(c);
    if (!/from '\.\/(cdp|no-public-relays)\.mjs'/.test(c)) out.push('loads no fence: import ./cdp.mjs or ./no-public-relays.mjs');
    if (!browser && /\bAPP_URL\b|\blocalAppUrl\(/.test(c) && !/\b(requireFence|requireApp)\(/.test(c)) {
      out.push('calls an app server without requireFence(APP)');
    }
    // nostr-tools keeps the socket class it finds when it loads.
    if (/\bSimplePool\b/.test(c) && !/^\s*import [^\n]*'\.\/no-public-relays\.mjs'/.test(c)) {
      out.push('uses SimplePool, so ./no-public-relays.mjs must be its FIRST import');
    }
  }
  return out;
}

// The scan must see a fault before its silence means something.
for (const [label, name, src, n] of [
  ['an own Chrome', 'e2e-x.mjs', "import { exit } from './cdp.mjs';\nspawn(process.env.CHROME_PATH, ['--remote-debugging-port=0']);", 1],
  ['an own Playwright', 'shoot-x.mjs', 'const b = await chromium.launch({ executablePath: process.env.CHROME_PATH });', 1],
  ['a fence only in a comment', 'shoot-x.mjs', 'const b = await chromium.launch({ executablePath: process.env.CHROME_PATH });\n// addInitScript(PAGE_FENCE)', 1],
  ['a bare next start', 'e2e-x.mjs', "import { checker } from './cdp.mjs';\nspawn('node_modules/.bin/next', ['start']);", 1],
  ['no fence at all, and an app server', 'e2e-x.mjs', "const APP = process.env.APP_URL;\nawait fetch(APP);", 2],
  ['a probe that signs', 'probe-x.mjs', "const e = finalizeEvent(t, sk);\nws.send(JSON.stringify(['EVENT', e]));", 1],
  ['a pool before the fence', 'e2e-x.mjs', "import { SimplePool } from 'nostr-tools';\nimport { wait } from './cdp.mjs';", 1],
  ['a simulated phone', 'ios-x.mjs', "import { MINI_BAR } from './cdp.mjs';\nawait run('xcrun', ['simctl', 'launch', udid]);", 1],
  ['the usual script', 'e2e-x.mjs', "import { launchChrome } from './cdp.mjs';\nconst APP = process.env.APP_URL;\nawait launchChrome({});", 0],
]) same(`the scan on ${label}`, faults(name, src).length, n);

const dir = new URL('./', import.meta.url);
const scripts = readdirSync(dir).filter((f) => f.endsWith('.mjs'));
const exempt = new Set(['cdp.mjs', 'playwright-global.mjs', 'test-server.mjs', 'check-test-fence.mjs', PHONE_WATCHER, NOT_A_TEST]);
let scanned = 0;
for (const f of scripts) {
  if (exempt.has(f)) continue;
  scanned++;
  for (const why of faults(f, readFileSync(new URL(f, dir), 'utf8'))) ok(`${f}: ${why}`, false);
}
ok('the scan read the scripts', scanned > 150, String(scanned));
for (const f of [...exempt, ...Object.keys(LIVE_READERS)]) ok(`the exception ${f} still exists`, existsSync(new URL(f, dir)));

// The harness itself: the fence is the FIRST thing in a tab, and every way in asks.
{
  const cdp = code(readFileSync(new URL('cdp.mjs', dir), 'utf8'));
  const first = /^\s*import [^\n]*'\.\/no-public-relays\.mjs'/.test(cdp);
  ok('cdp.mjs imports the fence first', first);
  const at = (s) => cdp.indexOf(s);
  ok('cdp.mjs installs the binding, then pageFence, then the bug-report guard', at("'Runtime.addBinding', { name: FENCE_BINDING }") > 0
    && at("'Runtime.addBinding', { name: FENCE_BINDING }") < at('source: pageFence(') && at('source: pageFence(') < at('source: BUG_REPORT_DRY_RUN'));
  ok('cdp.mjs asks requireFence before a navigation', /if \(method === 'Page\.navigate'\) await requireFence\(params\.url\);/.test(cdp));
  ok('requireApp asks it too', /await requireFence\(url\);/.test(cdp));
}

console.log(fails ? `\n${fails} of ${count} FAILED` : `ok: the test fence holds (${count} assertions, ${scanned} scripts)`);
process.exit(fails ? 1 : 0);
