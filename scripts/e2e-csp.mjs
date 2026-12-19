// End-to-end for THE SCRIPT-SRC CSP (middleware.ts, #877 item 2): injected
// markup runs no script, and the app's own scripts all still run.
//
// Usage (a PRODUCTION build: `next dev` adds 'unsafe-eval' on purpose):
//   npm run build && npx next start -p 3420 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:3420 npm run e2e:csp
//
// What it proves:
//   1. The headers, read raw (Node's fetch would join two headers into one):
//      every HTML page carries exactly ONE Content-Security-Policy, with a
//      nonce that is new on each request, 'strict-dynamic' and
//      'wasm-unsafe-eval', and no 'unsafe-inline' or 'unsafe-eval'; every
//      <script> tag in the HTML carries that nonce. A path that is not a page
//      (/sw.js, /manifest.json, /.well-known/nostr.json) keeps one policy,
//      next.config.mjs's, with script-src 'none'; so does a 404 the middleware
//      skips (/index.html, /x.png, /api/nope, /feeds/nope, /.well-known/nope).
//   2. Injection through a DOM sink, the way a hostile show note or note body
//      would arrive — NOT through CDP, whose own evaluation ignores the page's
//      CSP: an `<img onerror=…>` written with insertAdjacentHTML does not run,
//      and a clicked `javascript:` link does not run. On `main` both run.
//   3. What the app needs, measured from a script that carries the page's
//      nonce, so the page's policy applies to it: WebAssembly compiles (the
//      Spark SDK), a blob: worker starts (canvas-confetti, hls.js), Google
//      Identity Services loads from a script-created <script> (what
//      lib/nostr/google-auth.ts does), and eval() and new Function() are
//      refused.
//   4. The FOUC blocker, the one inline script of ours, still runs before
//      <body> is parsed (light theme); the service worker registers; opening
//      the sign-in menu loads Google Identity Services with no violation.
//   5. A sweep of every page of the app: no `securitypolicyviolation` event,
//      and the page hydrates (React's marker is on its controls).
//   5b. A 404 the middleware skips renders the app shell but never hydrates,
//      an injected handler there does not run, and its home link is a full
//      navigation onto a page that has a nonce. On the first version of this
//      branch it hydrated, ran the handler and stayed in the same document.
//   6. A browser extension: a test extension written to a temp folder and
//      loaded by CDP `Extensions.loadUnpacked` (branded Chrome ignores
//      --load-extension, and that CDP call needs --remote-debugging-pipe). Its
//      provider, injected as `<script src="chrome-extension://…">` the way
//      NIP-07 and WebLN extensions inject `window.nostr` and `window.webln`,
//      runs. A provider injected as an INLINE script does not run either way:
//      Chrome holds an inline script that an MV3 content script inserts to the
//      extension's own isolated-world policy, whatever the page's policy is
//      (measured on main: the same refusal, logged against that policy). So
//      this check pins Chrome, not us. Chrome only: Firefox and Safari
//      extensions were not measured.
//
// The page reads public relays and Podcast Index through the app, as a
// signed-out visitor does; nothing is signed or published, and Google's
// script is fetched once (a GET).

import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { PAGE_FENCE } from './no-public-relays.mjs';
import { localAppUrl } from './local-target.mjs';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:3420'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npx next start -p 3420 -H 127.0.0.1\` after \`npm run build\`.`);
const t = checker();

const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr
const PAGES = [
  '/', `/?podcast=${SHOW}`, '/favorites', '/listen', '/live', '/playlists', '/playlists/make',
  '/queue', '/downloads', '/demu', '/demu/about', '/privacy', '/admin', '/amber-callback',
  `/npub/${nip19.npubEncode(getPublicKey(generateSecretKey()))}`, '/no-such-page', // a throwaway npub
];
const NOT_PAGES = ['/sw.js', '/manifest.json', '/.well-known/nostr.json'];
// Missing paths the middleware skips. Each still renders app/not-found.tsx in
// the root layout (the whole app shell), so each must run no script at all.
const SKIPPED_404 = ['/index.html', '/x.png', '/api/nope', '/feeds/nope', '/.well-known/nope'];

/** GET with the raw header list, so two CSP headers count as two. */
function rawGet(path) {
  const url = new URL(path, APP);
  return new Promise((resolve, reject) => {
    http.get({ host: url.hostname, port: url.port, path: url.pathname + url.search }, (res) => {
      const csp = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        if (res.rawHeaders[i].toLowerCase() === 'content-security-policy') csp.push(res.rawHeaders[i + 1]);
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, csp, body }));
    }).on('error', reject);
  });
}
const scriptSrc = (policy) => (policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? '').split(/\s+/).slice(1);
const nonceOf = (policy) => (scriptSrc(policy).find((s) => /^'nonce-/.test(s)) ?? '').slice(7, -1);

// ---- 1. the headers -------------------------------------------------------------
console.log('--- 1. the headers ---');
const seenNonces = new Set();
for (const path of PAGES) {
  const r = await rawGet(path);
  const policy = r.csp[0] ?? '';
  const src = scriptSrc(policy);
  const nonce = nonceOf(policy);
  const tags = [...r.body.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  const bare = tags.filter((tag) => !tag.includes(`nonce="${nonce}"`));
  const ok = r.csp.length === 1 && nonce.length >= 16 && src.includes("'strict-dynamic'") && src.includes("'wasm-unsafe-eval'")
    && !src.includes("'unsafe-inline'") && !src.includes("'unsafe-eval'") && tags.length > 0 && bare.length === 0;
  t.ok(`${path}: one policy, a nonce, 'strict-dynamic', no unsafe-*, and all ${tags.length} <script> tags carry the nonce`, ok,
    JSON.stringify({ status: r.status, headers: r.csp.length, src: src.map((s) => (s.startsWith("'nonce-") ? "'nonce-…'" : s)), bare: bare.slice(0, 2) }));
  seenNonces.add(nonce);
}
t.equal('a new nonce on every request', seenNonces.size, PAGES.length);
for (const path of NOT_PAGES) {
  const r = await rawGet(path);
  t.ok(`${path}: one policy, next.config.mjs's, with script-src 'none'`, r.csp.length === 1 && scriptSrc(r.csp[0] ?? '').join(' ') === "'none'" && /form-action 'self'/.test(r.csp[0] ?? ''),
    JSON.stringify(r.csp));
}
for (const path of SKIPPED_404) {
  const r = await rawGet(path);
  t.ok(`${path}: a 404 the middleware skips carries one policy with script-src 'none'`, r.status === 404 && r.csp.length === 1 && scriptSrc(r.csp[0] ?? '').join(' ') === "'none'",
    JSON.stringify({ status: r.status, csp: r.csp }));
}

// ---- the browser ------------------------------------------------------------------
const browser = await launchChrome({ name: 'csp', args: ['--disable-gpu'] });
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
const errors = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails?.text);
});
// Installed by CDP, so it is not itself subject to the page's policy. It
// records every violation, and when the light theme first lands on <html>:
// before <body> exists means the inline FOUC blocker set it, not React.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  window.__cspv = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    window.__cspv.push({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: (e.sample || '').slice(0, 60) });
  }, true);
  new MutationObserver((list, obs) => {
    if (document.documentElement.dataset.theme === 'light' && window.__themeAt === undefined) {
      window.__themeAt = document.body ? 'after-body' : 'before-body';
      obs.disconnect();
    }
  // documentElement does not exist yet when this runs: watch the document.
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'] });
})();` });

async function open(path) {
  await send('Page.navigate', { url: new URL(path, APP).href });
  await until('document.readyState === "complete"', 30000);
  await wait(2500); // hydration, the first effects, lazy chunks
}
const violations = () => js('JSON.stringify(window.__cspv ?? null)').then((s) => JSON.parse(s));

// ---- 2. injection through a DOM sink ----------------------------------------------
console.log('--- 2. injected markup runs no script ---');
await open('/privacy');
await js(`(() => {
  window.__pwned = 0;
  document.body.insertAdjacentHTML('beforeend', '<img id="csp-probe-img" alt="" src="/__csp_probe_missing.png" onerror="window.__pwned = 1">');
  return 1;
})()`);
await until('!!document.getElementById("csp-probe-img")?.complete', 5000);
await wait(500);
t.equal('an injected <img onerror=…> does not run', await js('window.__pwned'), 0);
await js(`(() => {
  window.__pwned2 = 0;
  const a = document.createElement('a');
  a.href = 'javascript:window.__pwned2 = 1';
  a.textContent = 'x';
  document.body.appendChild(a);
  a.click();
  return 1;
})()`);
await wait(800);
t.equal('a clicked javascript: link does not run', await js('window.__pwned2'), 0);
const injected = await violations();
t.ok('...and the browser reports both as script-src violations', (injected ?? []).filter((v) => /^script-src/.test(v.directive)).length >= 2, JSON.stringify(injected));

// ---- 3. what the app needs, under the page's own policy -----------------------------
console.log('--- 3. WebAssembly, a blob worker and GIS run; eval does not ---');
await open('/privacy');
await js(`(() => {
  const nonce = document.querySelector('script[nonce]')?.nonce ?? '';
  const s = document.createElement('script');
  s.nonce = nonce;
  s.textContent = ${JSON.stringify(`(() => {
    const p = (window.__probe = {});
    try { eval('1'); p.eval = 'ran'; } catch { p.eval = 'refused'; }
    try { new Function('return 1')(); p.fn = 'ran'; } catch { p.fn = 'refused'; }
    WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => { p.wasm = 'compiled'; }, (e) => { p.wasm = 'refused: ' + e.message; });
    try {
      const w = new Worker(URL.createObjectURL(new Blob(['postMessage(7)'], { type: 'text/javascript' })));
      w.onmessage = (m) => { p.worker = m.data === 7 ? 'ran' : 'odd'; w.terminate(); };
      w.onerror = () => { p.worker = 'error'; };
    } catch (e) { p.worker = 'refused: ' + e.message; }
    const g = document.createElement('script');
    g.src = 'https://accounts.google.com/gsi/client';
    g.onload = () => { p.gis = window.google && window.google.accounts ? 'loaded' : 'loaded, no google.accounts'; };
    g.onerror = () => { p.gis = 'error'; };
    document.head.appendChild(g);
  })();`)};
  // In a later task, never inside this evaluate: CDP's Runtime.evaluate lets
  // eval() run for everything that runs synchronously inside the call
  // (allowUnsafeEvalBlockedByCSP defaults to true), and an inline <script>
  // runs the moment it is appended.
  setTimeout(() => document.head.appendChild(s), 0);
  return nonce.length;
})()`);
await until('!!window.__probe && !!window.__probe.wasm && !!window.__probe.worker && !!window.__probe.gis', 15000);
const probe = await js('JSON.stringify(window.__probe ?? null)').then((s) => JSON.parse(s));
t.equal('eval() is refused', probe?.eval, 'refused');
t.equal('new Function() is refused', probe?.fn, 'refused');
t.equal('WebAssembly compiles (the Spark SDK)', probe?.wasm, 'compiled');
t.equal('a blob: worker runs (canvas-confetti, hls.js)', probe?.worker, 'ran');
t.equal('a script-created <script> loads Google Identity Services', probe?.gis, 'loaded');

// ---- 4. the FOUC blocker, the service worker, the sign-in menu -----------------------
console.log('--- 4. the FOUC blocker, the service worker, GIS from the sign-in menu ---');
await open('/privacy');
await js(`(() => { localStorage.setItem('bmb:theme', 'light'); return 1; })()`);
await open('/privacy');
t.equal('the FOUC blocker set the light theme before <body> was parsed', await js('window.__themeAt ?? null'), 'before-body');
await js(`(() => { localStorage.removeItem('bmb:theme'); return 1; })()`);

await open('/');
const sw = await js(`Promise.race([
  navigator.serviceWorker.ready.then((r) => (r.active || r.waiting || r.installing)?.scriptURL ?? 'none'),
  new Promise((res) => setTimeout(() => res('timeout'), 15000)),
])`);
t.ok('the service worker registers (/sw.js)', typeof sw === 'string' && sw.endsWith('/sw.js'), String(sw));

const signInMenu = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
await until(`!!${signInMenu}`, 30000);
await js(`(${signInMenu})?.click(), 1`);
const gisTag = await until(`!!document.querySelector('script[src*="accounts.google.com/gsi/client"]')`, 10000);
const gisReady = gisTag && (await until('!!window.google?.accounts', 15000));
t.ok('opening the sign-in menu loads Google Identity Services', gisReady, gisTag ? 'the tag is there, google.accounts never appeared' : 'no GIS tag (is NEXT_PUBLIC_GOOGLE_CLIENT_ID set in this build?)');
t.equal('...with no violation on the page', await violations(), []);

// ---- 5. every page ------------------------------------------------------------------
console.log('--- 5. every page: no violation, and it hydrates ---');
for (const path of PAGES) {
  await open(path);
  const v = await violations();
  // Any <button> React rendered answers focus(); the static HTML has them too,
  // so hydration is read from React's own marker on a DOM node.
  const hydrated = await js(`[...document.querySelectorAll('button, a')].some((el) => Object.keys(el).some((k) => k.startsWith('__reactFiber$')))`);
  t.ok(`${path}: no violation, and React hydrated`, Array.isArray(v) && v.length === 0 && hydrated === true, JSON.stringify({ violations: v, hydrated }));
}
t.ok('no uncaught exception that names the policy', !errors.some((e) => /Content Security Policy|unsafe-eval|unsafe-inline/i.test(String(e))), JSON.stringify(errors.slice(0, 5)));

// ---- 5b. a 404 the middleware skips --------------------------------------------------
// The attack the fallback closes: a crafted link to a skipped path loads the
// whole app shell, and its links are client transitions, so with no script
// policy the user stayed in that document for the session. Under
// `script-src 'none'` it never hydrates, injected markup runs nothing, and its
// home link is a plain navigation onto a page that has a nonce.
console.log("--- 5b. a 404 the middleware skips runs no script ---");
for (const path of ['/index.html', '/api/nope']) {
  await open(path);
  const hydrated = await js(`[...document.querySelectorAll('button, a')].some((el) => Object.keys(el).some((k) => k.startsWith('__reactFiber$')))`);
  await js(`(() => {
    window.__pwned404 = 0;
    document.body.insertAdjacentHTML('beforeend', '<img alt="" src="/__csp_probe_missing.png" onerror="window.__pwned404 = 1">');
    return 1;
  })()`);
  await wait(1500);
  const pwned = await js('window.__pwned404');
  t.ok(`${path}: the app shell renders but never hydrates, and an injected handler does not run`, hydrated === false && pwned === 0, JSON.stringify({ hydrated, pwned }));
}
{
  // Still on /api/nope: its home link must leave this document.
  await js('window.__sameDocument = 1');
  const clicked = await js(`(() => { const a = [...document.querySelectorAll('a')].find((x) => /back to home/i.test(x.textContent)); if (!a) return false; a.click(); return true; })()`);
  await until(`location.pathname === '/' && document.readyState === 'complete'`, 30000);
  await wait(2500);
  const after = JSON.parse(await js(`JSON.stringify({
    same: window.__sameDocument ?? 0,
    hydrated: [...document.querySelectorAll('button, a')].some((el) => Object.keys(el).some((k) => k.startsWith('__reactFiber$'))),
  })`));
  t.ok("its home link is a full navigation onto a page with a nonce, where React hydrates", clicked && after.same === 0 && after.hydrated === true, JSON.stringify({ clicked, ...after }));
}

await browser.close();

// ---- 6. a browser extension's provider ---------------------------------------------
console.log('--- 6. an extension provider (Chrome) ---');
{
  const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-csp-ext-'));
  const ext = join(dir, 'ext');
  mkdirSync(ext);
  const origin = new URL(APP).origin;
  writeFileSync(join(ext, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'bmb-csp-probe', version: '1.0',
    content_scripts: [{ matches: [`${origin}/*`], js: ['content.js'], run_at: 'document_start' }],
    web_accessible_resources: [{ resources: ['inpage.js'], matches: [`${origin}/*`] }],
  }));
  writeFileSync(join(ext, 'content.js'), `
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('inpage.js');
    (document.head || document.documentElement).appendChild(s);
    const i = document.createElement('script');
    i.textContent = 'window.__extInline = 1;';
    (document.head || document.documentElement).appendChild(i);`);
  writeFileSync(join(ext, 'inpage.js'), `window.__extSrc = 1; window.nostr = { getPublicKey: async () => '00'.repeat(32) };`);
  const profile = join(dir, 'profile');
  const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--mute-audio',
    '--disable-features=MacAppCodeSignClone', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const toChrome = chrome.stdio[3];
  let n = 0; let buf = '';
  const pending = new Map();
  chrome.stdio[4].on('data', (d) => {
    buf += d.toString();
    for (let k = buf.indexOf('\0'); k !== -1; k = buf.indexOf('\0')) {
      const msg = JSON.parse(buf.slice(0, k)); buf = buf.slice(k + 1);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve) => {
    const id = ++n; pending.set(id, resolve);
    toChrome.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  try {
    const loaded = await call('Extensions.loadUnpacked', { path: ext });
    t.ok('the test extension loads', !loaded.error, loaded.error?.message);
    const { result: { targetId } } = await call('Target.createTarget', { url: 'about:blank' });
    const { result: { sessionId } } = await call('Target.attachToTarget', { targetId, flatten: true });
    await call('Page.enable', {}, sessionId);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_FENCE }, sessionId);
    await call('Page.navigate', { url: new URL('/privacy', APP).href }, sessionId);
    await wait(6000);
    const r = await call('Runtime.evaluate', { expression: 'JSON.stringify({ src: window.__extSrc ?? 0, inline: window.__extInline ?? 0, nostr: typeof window.nostr })', returnByValue: true }, sessionId);
    const seen = JSON.parse(r.result?.result?.value ?? '{}');
    t.ok('a provider injected as <script src="chrome-extension://…"> runs, and window.nostr is there', seen.src === 1 && seen.nostr === 'object', JSON.stringify(seen));
    // Not a test of this policy: Chrome refuses it on main too (see the header).
    t.equal("a provider injected as an inline script does not run (Chrome's own MV3 policy, on main too)", seen.inline, 0);
    await call('Browser.close');
  } finally {
    await new Promise((resolve) => { if (chrome.exitCode !== null) resolve(); else chrome.on('exit', resolve); setTimeout(resolve, 5000); });
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${t.fails ? `${t.fails} of ${t.count} check(s) FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);
