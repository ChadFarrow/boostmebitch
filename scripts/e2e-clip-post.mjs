// A CLIP AS AN MP4, MADE ON THE DEVICE AND POSTED TO NOSTR, in a real browser: the test page
// /clips/save-test (docs/ui.md, "Clips"; docs/nostr.md, "What this app signs, and who asked").
//
//   npm run e2e -- only clippost        # and `--off` on the plain build
//
// ASKED FOR (Chad, 2026-12-28): "native post on Nostr, so it's not like a link to Boost Me Bitch
// that's getting shared", "a native MP4 in a Nostr note".
//
// NOTHING LEAVES THIS MACHINE. The podcast host and every upload server are one small server here
// (the page's `fetch` and XMLHttpRequest are sent to it), the relays are local, and the signer is a
// stand-in with a key made here. `cdp.mjs` refuses every other send.
//
// WHAT IT PINS (390 x 844, mobile: true):
//   1. The video library is loaded by the press on MAKE VIDEO and not before. Nothing is asked of
//      our own server for the video. A title with a secret key makes no video, and a time after the
//      end of the file makes no empty one. The device's file is an MP4 with picture and sound.
//   2. Signed out: the button asks for a sign-in, and nothing is signed or sent.
//   3. Nothing is signed or uploaded before POST in the panel, which shows the words and says that
//      the note and the video are public. An nsec or a wallet connection in the words: no POST.
//   4. The signer says no, says nothing (STOP), or is on another account: nothing is uploaded, also
//      when the signature comes after the STOP.
//   5. One server refuses, one says yes and does not serve the file, the third takes it: ONE upload
//      signature, and the address in the note is made from the file's hash, never the one that a
//      server answered. The server must serve the file BEFORE the note is signed.
//   6. The signer refuses the note, then no relay takes it, then one does: the video is sent once,
//      the screen says that it is on the server, and the note is the same event each time.
//   7. The exact words and tags; nothing goes to the OnlyBoosts relay.
//   8. The person's own server takes it: Primal's is never asked. STOP in an upload: no note.
//   9. A sign-out while the note is at the signer: the note goes nowhere.
//   `--off` (beta, www, Buddy): the page is a 404 with no control, and no page loads the library.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';
import { madeOnce } from './made-once.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://localhost:3123');
const OFF = process.argv.includes('--off');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clippost\`.`);
const t = checker();
const PAGE = `${APP}/clips/save-test`;
/** A text of the library that a minifier keeps, and that our own code does not have. */
const LIBRARY = /Input has an unsupported or unrecognizable format/;

/** Everything that matters, in the order in which it happened. */
const log = [];
const since = (n, re = /./) => log.slice(n).filter((l) => re.test(l));

// ---- the podcast host and the upload servers ------------------------------------------------
const HOST = 'feed.homegrownhits.xyz';
const PRIMAL = 'blossom.primal.net';
const ONE = 'one.blossom.example';
const TWO = 'two.blossom.example';
const FILES = OFF ? {} : await madeOnce('clippost', (dir) => {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart', join(dir, 'episode.mp4')]);
});
/** `ok` takes the file and serves it, `refuse` says 500, `lies` says 200 and serves nothing, `hang` never answers. */
const mode = { [PRIMAL]: 'ok', [ONE]: 'refuse', [TWO]: 'lies' };
const held = new Set(); // `host/hash.mp4` that a server serves
const uploads = [];
const servers = createServer((req, res) => {
  const [, host, ...rest] = req.url.split('?')[0].split('/');
  const path = rest.join('/');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, x-sha-256, range', 'access-control-allow-methods': '*, PUT, HEAD', 'access-control-expose-headers': '*' };
  const say = (status, body, more = {}) => { res.writeHead(status, { ...cors, ...more }); res.end(body); };
  if (req.method === 'OPTIONS') { say(204); return; }
  if (host === HOST) {
    const file = FILES['episode.mp4'];
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const a = r ? Number(r[1]) : 0;
    const b = Math.min(r?.[2] ? Number(r[2]) : file.length - 1, file.length - 1);
    log.push(`host ${req.method}`);
    say(r ? 206 : 200, req.method === 'HEAD' ? undefined : file.subarray(a, b + 1), { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(r ? { 'content-range': `bytes ${a}-${b}/${file.length}` } : {}) });
    return;
  }
  if (req.method === 'PUT' && path === 'upload') {
    log.push(`PUT ${host}`);
    if (mode[host] === 'hang') { req.resume(); return; }
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const hash = createHash('sha256').update(body).digest('hex');
      uploads.push({ host, body, hash, headers: req.headers });
      if (mode[host] === 'refuse') { say(500, 'no'); return; }
      if (mode[host] === 'ok') held.add(`${host}/${hash}.mp4`);
      // An address of the server's own choice: it must never reach a note.
      say(200, JSON.stringify({ url: `https://evil.example/${hash}.mp4`, sha256: hash, size: body.length }), { 'content-type': 'application/json' });
    });
    return;
  }
  const there = held.has(`${host}/${path}`);
  log.push(`${req.method} ${host} ${there ? 200 : 404}`);
  say(there ? 200 : 404);
});
await new Promise((r) => { servers.listen(0, '127.0.0.1', r); });
servers.unref();
const LOCAL = `http://127.0.0.1:${servers.address().port}`;

// ---- relays and the signer --------------------------------------------------------------------
const A = generateSecretKey(); const aHex = getPublicKey(A); const aNpub = nip19.npubEncode(aHex);
const B = generateSecretKey();
let relayRefuses = false;
let slowList = false; // the read of the person's server list takes 3 seconds
const good = createRelay({ port: 0, log: null, reqDelay: (f) => (slowList && f.some((x) => x.kinds?.includes(10063)) ? 3000 : 0), refuse: (e) => {
  if (e.kind === 1) log.push(`relay ${relayRefuses ? 'refuses' : 'takes'} the note`);
  return relayRefuses ? 'blocked: not today' : null;
} });
const GOOD = `ws://127.0.0.1:${await good.ready}`;
const ONLYBOOSTS = 'wss://relay.onlyboosts.social/';
const setServers = (...hosts) => {
  for (const [id, e] of good.events) if (e.kind === 10063) good.events.delete(id);
  const e = finalizeEvent({ kind: 10063, created_at: Math.floor(Date.now() / 1000), content: '', tags: hosts.map((h) => ['server', `https://${h}`]) }, A);
  good.events.set(e.id, e);
};
setServers(ONE, TWO);
const notes = () => [...good.events.values()].filter((e) => e.kind === 1);

let refuses = []; // kinds the signer says no to
let otherAccount = false;
let hold = null; // the kind that waits at the signer until `letGo()`
let letGo = () => {};
const holdKind = (kind) => { hold = { kind, wait: new Promise((r) => { letGo = () => { hold = null; r(); }; }) }; };
const signed = [];
const { page } = await launchChrome({ name: 'clippost', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const exceptions = [];
const requests = [];
const convo = nip44.v2.utils.getConversationKey(A, aHex);
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  if (m.method === 'Network.requestWillBeSent') requests.push({ url: m.params.request.url, method: m.params.request.method, type: m.params.type });
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = aHex;
    else if (fn === 'signEvent') {
      const { kind } = args[0];
      log.push(`asked ${kind}`);
      if (hold?.kind === kind) await hold.wait;
      if (refuses.includes(kind)) err = 'User rejected';
      else { out = finalizeEvent(args[0], otherAccount ? B : A); signed.push(out); log.push(`signed ${kind}`); }
    } else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(A, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(A, args[0], args[1]);
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
});
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Runtime.addBinding', { name: 'bmbSigner' });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  // The hosts of this test are at one local server, by their name in the path.
  const HOSTS = ${JSON.stringify([HOST, PRIMAL, ONE, TWO])};
  const here = (u) => { const a = new URL(String(u?.url ?? u), location.href); return HOSTS.includes(a.hostname) ? ${JSON.stringify(LOCAL)} + '/' + a.hostname + a.pathname : null; };
  const f = window.fetch;
  window.fetch = function (input, init) { const to = here(input); return to ? f.call(this, input instanceof Request ? new Request(to, input) : to, init) : f.call(this, input, init); };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) { return open.call(this, method, here(url) ?? url, ...rest); };
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (p) r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
    nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
    nip04: { encrypt: (p, x) => call('nip04.encrypt', p, x), decrypt: (p, x) => call('nip04.decrypt', p, x) } };
  // The address the app ASKED for, beside every EVENT it sent there.
  window.__sent = [];
  // Every text of the panel's step line, in order, and whether MAKE VIDEO could be pressed then.
  window.__steps = [];
  new MutationObserver(() => { const s = document.querySelector('[data-post-step]')?.innerText.replace(/\\d+/, 'N'); if (s && window.__steps.at(-1)?.[0] !== s) window.__steps.push([s, !document.querySelector('[data-save-make]')?.disabled]); }).observe(document, { subtree: true, childList: true, characterData: true });
  const Real = window.WebSocket;
  window.WebSocket = class extends Real {
    constructor(url, protocols) { const u = String(url); const to = u.startsWith('ws://127.0.0.1') ? u : ${JSON.stringify(GOOD)}; protocols === undefined ? super(to) : super(to, protocols); this.asked = u; }
    send(d) { if (typeof d === 'string' && d.startsWith('["EVENT"')) window.__sent.push([this.asked, JSON.parse(d)[1].kind]); return super.send(d); }
  };
})();` });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const press = (sel) => js(`(() => { const b = ${q(sel)}; if (!b || b.disabled) return false; b.focus(); b.click(); return true; })()`);
const type = (sel, v) => js(`(() => { const i = ${q(sel)}; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const text = (sel) => js(`${q(sel)}?.innerText ?? ''`);
const shot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, m] of [['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }], ['phone', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }]]) {
    await send('Emulation.setDeviceMetricsOverride', m);
    await js(`(${q('[data-post-panel], [data-post-done]')} ?? ${q('[data-save-result]')} ?? document.body).scrollIntoView({ block: ${q('[data-save-result]')} ? 'center' : 'start' }), 1`);
    await wait(400);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/${name}-${w}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  }
};
/** Does a script that the page has loaded hold the video library? */
const scripts = () => js(`[...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\\/_next\\/.*\\.js/.test(n)))]`);
const libraryIn = async (urls) => (await Promise.all(urls.map(async (u) => LIBRARY.test(await (await fetch(u)).text())))).some(Boolean);

async function done() {
  t.equal('no exception in the page', exceptions, []);
  good.kill();
  servers.closeAllConnections(); servers.close();
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

if (OFF) {
  t.equal('off: the page is a 404', (await fetch(PAGE)).status, 404);
  const seen = new Set();
  for (const url of [PAGE, `${APP}/`, `${APP}/podcasts`]) {
    await send('Page.navigate', { url });
    await until(`document.readyState === 'complete' && location.href === ${JSON.stringify(url)}`, 20000);
    await wait(2500);
    for (const s of await scripts()) seen.add(s);
    t.equal(`off: no trace on ${new URL(url).pathname}`, await js(`[document.querySelectorAll('[data-save-test], [data-post-open]').length, /POST TO NOSTR|save video/i.test(document.body.innerText)]`), [0, false]);
  }
  t.ok(`off: none of the ${seen.size} scripts of these pages holds the video library`, seen.size > 5 && !(await libraryIn([...seen])));
  await done();
}

const visit = async (signedIn) => {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until(`location.pathname === '/privacy' && document.readyState === 'complete'`, 20000);
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:whats_new', 'x'); ${signedIn ? `
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([GOOD, ONLYBOOSTS]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(aNpub)}); localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(aNpub)}, 'public'); localStorage.setItem('bmb:share_nostr', '0');` : ''} return 1; })()`);
  await send('Page.navigate', { url: PAGE });
  // React has the button: a press before that does nothing.
  return until(`location.pathname === '/clips/save-test' && Object.keys(${q('[data-save-make]')} ?? {}).some((k) => k.startsWith('__reactProps'))`, 30000);
};
const make = async (from = '0:02') => {
  await press('input[name=look][value=original]');
  await type('[data-save-test] input.w-32', from);
  await wait(200);
  if (!(await press('[data-save-make]'))) return false;
  await wait(200);
  return until(`!!${q('[data-save-make]')} && (!!${q('[data-save-result]')} || !!${q('[data-save-message]')}?.innerText)`, 60000);
};
const STOP = `(() => { const b = [...document.querySelectorAll('[data-post-panel] button')].find((x) => x.innerText.trim() === 'STOP'); b?.focus(); b?.click(); return !!b; })()`;
const focusIn = (sel) => js(`!!${q(sel)}?.contains(document.activeElement)`);
const idle = (ms = 30000) => until(`!!${q('[data-post-send]')} && !!${q('[data-post-message]')}?.innerText`, ms);
const postAndWait = async () => { await js(`${q('[data-post-message]')}.textContent = '', 1`); return await press('[data-post-send]') && idle(); };
const message = () => text('[data-post-message]');

console.log('--- 1. the video is made here, by a press ---');
t.ok('the page opens', await visit(false));
await wait(2000);
await shot('page');
t.ok('no script of the page holds the video library', !(await libraryIn(await scripts())));
await type('[data-save-test] label input:not([type=radio])', `my key ${nip19.nsecEncode(B)}`);
await wait(200);
t.equal('a title with a secret key: MAKE VIDEO is off, and why', [await press('[data-save-make]'), /The title holds a secret key/.test(await text('[data-save-test] [role=alert]'))], [false, true]);
await type('[data-save-test] label input:not([type=radio])', 'E2E video');
t.equal('a start after the end of the file: said, and no empty video', [await make('1:00:00'), await text('[data-save-message]'), await js(`!!${q('[data-save-result]')}`)],
  [true, 'The episode ends before this time. Type an earlier start time.', false]);
await js(`(() => { const s = ${q('[data-save-test] select')}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '120'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await type('[data-save-test] input.w-32', '2:41:30');
await wait(200);
t.ok('a start that leaves less than the length: the last one that works', /For 120 seconds, type a start time from 0:00 to 2:41:06\./.test(await text('[data-save-test] fieldset')));
await js(`(() => { const s = ${q('[data-save-test] select')}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '10'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
requests.length = 0;
t.ok('MAKE VIDEO makes one', await make() && await js(`!!${q('[data-save-result]')}`), await text('[data-save-message]'));
t.ok('...with the library, loaded by the press', await libraryIn(await scripts()));
t.ok('...the focus is on the result', await focusIn('[data-save-result]'));
const ownAac = await js(`(async () => (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 1, bitrate: 160000 })).supported)()`);
t.ok(`...the report names the encoder that ran (${ownAac ? "the browser's" : 'ours'}), also for a second video`, (await text('[data-save-report]')).includes(ownAac ? 'made by the browser' : 'made by our own encoder'), await text('[data-save-report]'));
t.ok('...from the podcast host', since(0, /^host GET/).length > 0);
t.equal('...and our own server was asked for no sound, picture or upload', requests.filter((r) => r.url.startsWith(APP) && (r.method !== 'GET' || /\/api\/(audio|art|feed|community)/.test(r.url))).map((r) => `${r.method} ${r.url}`), []);
const file = await js(`(async () => { const v = document.querySelector('[data-save-result] video'); const b = new Uint8Array(await (await fetch(v.src)).arrayBuffer()); return { box: String.fromCharCode(...b.slice(4, 8)), w: v.videoWidth, h: v.videoHeight, sec: Math.round(v.duration) }; })()`);
t.equal('...an MP4 of 10 seconds in the size of the episode', file, { box: 'ftyp', w: 320, h: 180, sec: 10 });

console.log('--- 2. signed out ---');
let mark = log.length;
t.ok('the button asks for a sign-in', /^SIGN IN TO POST TO NOSTR$/.test((await text('[data-post-open]')).trim()));
await press('[data-post-open]');
t.ok('...and opens it', await until(`!!${q('[role=dialog]')}`, 8000));
t.equal('...nothing signed, nothing sent', since(mark), []);

console.log('--- 3. the panel, before any press on POST ---');
t.ok('signed in: a new video', await visit(true) && await make() && await js(`!!${q('[data-save-result]')}`), await text('[data-save-message]'));
mark = log.length;
signed.length = 0;
t.ok('POST TO NOSTR opens the panel', await press('[data-post-open]') && await until(`!!${q('[data-post-panel]')}`, 5000));
t.equal('...with the words of the note', await js(`${q('[data-post-panel] textarea')}.value`), 'Ho Ho Homegrown Hits\n\nClip from Homegrown Hits: Episode 164');
t.ok('...which says that both are public, where the video goes, and how often the signer asks', /The note and the video are public/.test(await text('[data-post-panel]')) && /or if yours does not take it/.test(await text('[data-post-panel]')) && /two times/.test(await text('[data-post-panel]')), await text('[data-post-panel]'));
t.ok('...and has the focus', await js(`${q('[data-post-panel]')}.contains(document.activeElement)`));
await shot('panel');
await press('[data-post-panel] .btn-ghost');
t.ok('CANCEL closes it, with the focus on the button', await until(`!${q('[data-post-panel]')} && !!${q('[data-post-open]')}`, 5000) && await focusIn('[data-post-open]'));
await press('[data-post-open]');
await until(`!!${q('[data-post-panel]')}`, 5000);
const WORDS = 'E2E clip words';
for (const [what, bad] of [['an nsec', `look x:${nip19.nsecEncode(B)}`], ['a wallet connection', 'nostr+walletconnect://abc?secret=1']]) {
  await type('[data-post-panel] textarea', `${WORDS} ${bad}`);
  await wait(200);
  t.equal(`${what} in the words: POST is off, and why`, [await press('[data-post-send]'), /secret key or a wallet connection/.test(await text('[data-post-panel] [role=alert]'))], [false, true]);
}
await type('[data-post-panel] textarea', WORDS);
await wait(200);
t.equal('nothing was signed or uploaded so far', since(mark), []);

console.log('--- 4. a signer that does not sign the upload ---');
refuses = [24242];
t.ok('it says no', await postAndWait() && /did not sign\. No note was posted\.$/.test(await message()), await message());
refuses = [];
otherAccount = true;
t.ok('it is on another account', await postAndWait() && /another account/.test(await message()), await message());
otherAccount = false;
holdKind(24242);
await press('[data-post-send]');
t.ok('it says nothing: the panel says what it waits for', await until(`/Approve the upload in your signer/.test(${q('[data-post-step]')}?.innerText ?? '')`, 8000));
await wait(500);
t.ok('...STOP ends the wait', await js(STOP) && await idle(5000) && /^Stopped\. No note was posted\.$/.test(await message()), await message());
letGo();
slowList = true;
const asked = since(mark, /asked/).length;
await press('[data-post-send]');
t.ok('STOP while the server list is read, before the signer is asked', await until(`/^Preparing the video/.test(${q('[data-post-step]')}?.innerText ?? '')`, 5000) && await js(STOP) && await idle(1500) && /^Stopped\. No note was posted\.$/.test(await message()), await message());
await wait(4500);
slowList = false;
t.equal('...the signer is not asked after it', since(mark, /asked/).length, asked);
t.equal('...and nothing was uploaded, also not by the signature that came later', since(mark, /PUT|HEAD|relay|signed 1$/), []);

console.log('--- 5. three servers, one file ---');
mark = log.length;
refuses = [1];
t.ok('the signer refuses the note: said, with the video on the server', await postAndWait() && /did not sign\. No note was posted\. The video is on the upload server already/.test(await message()), await message());
t.equal('the order: one upload signature, each server in turn, the file served, and only then the note', since(mark), [
  'asked 24242', 'signed 24242', `PUT ${ONE}`, `HEAD ${ONE} 404`, `PUT ${TWO}`, `HEAD ${TWO} 404`, `PUT ${PRIMAL}`, `HEAD ${PRIMAL} 200`, 'asked 1']);
const up = uploads.at(-1);
const auth = signed.findLast((e) => e.kind === 24242);
t.equal('the upload signature is for this file only, and ends', [auth.tags.slice(0, 2), Number(auth.tags[2][1]) - auth.created_at], [[['t', 'upload'], ['x', up.hash]], 3600]);
t.equal('...and is what the server got', JSON.parse(Buffer.from(up.headers.authorization.replace(/^Nostr /, ''), 'base64').toString()).id, auth.id);
t.equal('the file is an MP4 with its own hash', [up.body.subarray(4, 8).toString(), up.headers['x-sha-256'], up.headers['content-type']], ['ftyp', up.hash, 'video/mp4']);

const dir = mkdtempSync(join(tmpdir(), 'bmb-clippost-'));
writeFileSync(join(dir, 'up.mp4'), up.body);
const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', join(dir, 'up.mp4')]));
rmSync(dir, { recursive: true, force: true });
t.equal('...with picture and sound of 10 seconds', [streams.streams.map((s) => s.codec_name).sort(), Math.round(Number(streams.format.duration))], [['aac', 'h264'], 10]);

console.log('--- 6. no relay takes the note, then one does ---');
mark = log.length;
refuses = [];
relayRefuses = true;
t.ok('no relay takes it: said', await postAndWait() && /No relay took the note\. Try again\. The video is on the upload server/.test(await message()), await message());
await shot('no-relay');
await wait(1100); // a new note would have a later second
relayRefuses = false;
await press('[data-post-send]');
t.ok('the next try is posted', await until(`!!${q('[data-post-done]')}`, 30000));
const tries = signed.filter((e) => e.kind === 1);
t.equal('...the SAME event, and no new upload', [tries.length, new Set(tries.map((e) => e.id)).size, since(mark, /PUT|24242/)], [2, 1, []]);
t.ok('...and the screen has the note and the file, with the focus', /Posted to Nostr/.test(await text('[data-post-done]')) && await js(`${q('[data-post-done]')}.contains(document.activeElement)`));
await shot('posted');

console.log('--- 7. the note ---');
const [note, ...more] = notes();
const URL_ = `https://${PRIMAL}/${up.hash}.mp4`;
t.equal('one note, by the person', [more.length, note?.pubkey], [0, aHex]);
t.equal('the words, then the address of the file alone on the last line', note?.content, `${WORDS}\n\n${URL_}`);
t.equal('its tags', note?.tags, [
  ['imeta', `url ${URL_}`, 'm video/mp4', `x ${up.hash}`, `size ${up.body.length}`, 'dim 320x180', 'duration 10'],
  ['i', 'podcast:guid:ac746d09-7c3b-5bcd-b28a-f12d6456ca8f'], ['k', 'podcast:guid'],
  ['i', 'podcast:item:guid:b9f7f045-8d74-40d9-9a01-6816fa78067c'], ['k', 'podcast:item:guid'], ['client', 'BoostMeBitch']]);
t.equal('SEE THE FILE goes there', await js(`[...document.querySelectorAll('[data-post-done] a')].at(-1).href`), URL_);
t.equal('no note went to the OnlyBoosts relay', await js(`window.__sent.filter(([u, k]) => k === 1 && u.includes('onlyboosts')).length`), 0);

const steps = await js(`window.__steps.slice(window.__steps.findLastIndex(([s]) => s.startsWith('Preparing')))`);
t.ok('the last try said each step', JSON.stringify(steps.map(([s]) => s)) === JSON.stringify(['Preparing the video…', 'Approve the note in your signer…', 'Sending the note to your relays…']), JSON.stringify(steps));
t.ok('...and MAKE VIDEO was off in every step of every try', (await js(`window.__steps.length`)) > 8 && await js(`window.__steps.every(([, on]) => !on)`));

console.log("--- 8. the person's own server ---");
setServers(ONE);
mode[ONE] = 'hang';
t.ok('a new video', await visit(true) && await make() && await press('[data-post-open]') && await until(`!!${q('[data-post-panel]')}`, 5000));
mark = log.length;
await press('[data-post-send]');
t.ok('an upload that hangs', await until(`/The server is saving|Uploading/.test(${q('[data-post-step]')}?.innerText ?? '')`, 20000));
await wait(500);
await shot('uploading');
await js(STOP);
t.ok('STOP: no note, and the file may be there', await idle(5000) && /^Stopped\. No note was posted\. The video may be on the upload server already\.$/.test(await message()), await message());
t.equal('...and no second server was asked', since(mark, /PUT|asked 1$/), [`PUT ${ONE}`]);
mode[ONE] = 'ok';
mark = log.length;
await press('[data-post-send]');
t.ok('it takes the file: posted', await until(`!!${q('[data-post-done]')}`, 30000), await message().catch(() => ''));
t.equal("...and Primal's was not asked", since(mark, /PUT|HEAD/), [`PUT ${ONE}`, `HEAD ${ONE} 200`]);
t.ok('...the note names their server', notes().some((e) => e.content.endsWith(`https://${ONE}/${uploads.at(-1).hash}.mp4`)));

console.log('--- 9. a sign-out while the note is at the signer ---');
t.ok('a new video', await visit(true) && await make() && await press('[data-post-open]') && await until(`!!${q('[data-post-panel]')}`, 5000));
const before = notes().length;
mark = log.length;
holdKind(1);
await press('[data-post-send]');
t.ok('the note waits at the signer', await until(`/Approve the note in your signer/.test(${q('[data-post-step]')}?.innerText ?? '')`, 20000));
await press('header button[aria-haspopup="menu"][aria-label^="Account:"]');
await until(`!!${q('[data-menu-row="signout"]')}`, 5000);
await js(`(() => { const r = ${q('[data-menu-row="signout"]')}; (r.matches('button') ? r : r.querySelector('button')).click(); })()`);
const ANYWAY = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Sign out anyway')`;
t.ok('the sign-out asks first', await until(`!!${ANYWAY}`, 5000));
await js(`${ANYWAY}.click(), 1`);
t.ok('...then the account is gone', await until(`!localStorage.getItem('bmb:npub')`, 10000));
letGo();
t.ok('...the button asks for a sign-in', await until(`/^SIGN IN TO POST/.test(${q('[data-post-open]')}?.innerText.trim() ?? '')`, 10000));
await wait(1500);
t.equal('...and the note that is signed after it goes nowhere', [notes().length - before, since(mark, /relay|signed 1$/)], [0, ['signed 1']]);
t.equal('390: no sideways scroll, every control 44 high', await js(`[document.documentElement.scrollWidth - document.documentElement.clientWidth, [...document.querySelectorAll('[data-save-result] button, [data-save-result] a')].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.innerText)]`), [0, []]);
await done();
