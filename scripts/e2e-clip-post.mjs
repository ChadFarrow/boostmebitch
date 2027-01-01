// A CLIP AS AN MP4, MADE ON THE DEVICE AND POSTED TO NOSTR, in a real browser: SAVE VIDEO on the
// clip page (docs/ui.md, "Clips"; docs/nostr.md, "What this app signs, and who
// asked"). The show is invented (scripts/fixed-feeds.mjs, SAVE_SHOW); its clips go straight into a
// LOCAL Postgres, and the script deletes them.
//
//   npm run e2e -- only clippost        # and `--off` on the plain build
//
// ASKED FOR (Chad, 2026-12-28): "a native MP4 in a Nostr note"; and of the link beside it, 2026-12-29:
// "I think it just being embedded is better or maybe both".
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
//      the video goes to a public server, and how big it is. An nsec or a wallet connection in the words: no POST.
//   4. The signer says no, says nothing (STOP), or is on another account: nothing is uploaded, also
//      when the signature comes after the STOP.
//   5. One server refuses, one says yes and does not serve the file, the third takes it: ONE upload
//      signature, and the address in the note is made from the file's hash, never the one that a
//      server answered. The server must serve the file BEFORE the note is signed.
//   6. The signer refuses the note, then no relay takes it, then one does: the video is sent once,
//      the screen says that it is on the server, and the note is the same event each time.
//   7. The exact words and tags, with the link and the file; nothing goes to the OnlyBoosts relay.
//      The same clip again, on a page that knows nothing of it: no second note.
//   7b. The maker's own clip: the same panel in its row on My clips makes the video and posts it, and POST on
//      the clip page then posts no second note. The other way round: a clip posted on its page, in the look
//      that was picked, reads as posted on My clips. A note of the form before 2026-12-29 (the video
//      alone, no link and no tag that names the clip) does not stop a post. A note that is a link
//      with no video does, and the screen says what to do.
//   8. The person's own server takes it: Primal's is never asked. STOP in an upload: no note.
//   9. A sign-out while the note is at the signer: the note goes nowhere.
//  10. A sound clip at minute 10 of an MP3: one look, the RIGHT ten seconds, and under 1 MB read.
//      Each look has its size. A clip over 2 minutes says that the video has the first 2.
//      The words of the transcript are on the video, or not ("Show the words"). A key in them: no video.
//  11. A host that refuses the browser: said, and our own server is not asked for the file. A stream
//      list: said, and no address in it is read. STOP. A closed panel keeps the video.
//  12. The line of a phone: a break of 6 seconds in the read is said and does not end the video. One that stays
//      says so, and NOTHING is posted by itself. A post with no video is a choice whose buttons say it. STOP
//      in each step (reading, making, preparing, the upload, the signer, for each event): no kind 1, no kind
//      35333, and no link offered beside POST. (Chad, 2026-12-29: his post went out with no video.)
//   `--off` (beta, www, Buddy): the page is a 404 with no control, and no page loads the library.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { SAVE_SHOW, itemOf } from './fixed-feeds.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { madeOnce } from './made-once.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://localhost:3123');
const OFF = process.argv.includes('--off');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clippost\`.`);
const t = checker();
const PAGE = `${APP}/clip/e2epost001`;
/** A text of the library that a minifier keeps, and that our own code does not have. */
const LIBRARY = /Input has an unsupported or unrecognizable format/;

/** Everything that matters, in the order in which it happened. */
const log = [];
const since = (n, re = /./) => log.slice(n).filter((l) => re.test(l));

// ---- the podcast host and the upload servers ------------------------------------------------
const HOST = new URL(SAVE_SHOW.items[0].enclosure).hostname;
const PRIMAL = 'blossom.primal.net';
const ONE = 'one.blossom.example';
const TWO = 'two.blossom.example';
const FILES = OFF ? {} : await madeOnce('clippost', (dir) => {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart', join(dir, 'episode.mp4')]);
  // 20 minutes of one tone, and a higher one for the ten seconds of the clip.
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*(440+440*between(t,600,610))*t)':s=44100:d=1200", '-c:a', 'libmp3lame', '-b:a', '128k', join(dir, 'tape.mp3')]);
});
/** `ok` takes the file and serves it, `refuse` says 500, `lies` says 200 and serves nothing, `hang` never answers. */
const mode = { [PRIMAL]: 'ok', [ONE]: 'refuse', [TWO]: 'lies' };
const held = new Set(); // `host/hash.mp4` that a server serves
const uploads = [];
let given = 0; // bytes that the podcast host sent
/** A phone's line that breaks: the next answer of the host ends after `after` bytes, and then it is away for `ms`. */
let breaks = null;
let awayUntil = 0;
let dam = null; // a promise: the host answers no GET before it
const servers = createServer((req, res) => {
  const [, host, ...rest] = req.url.split('?')[0].split('/');
  const path = rest.join('/');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, x-sha-256, range', 'access-control-allow-methods': '*, PUT, HEAD', 'access-control-expose-headers': '*' };
  const say = (status, body, more = {}) => { res.writeHead(status, { ...cors, ...more }); res.end(body); };
  if (req.method === 'OPTIONS') { say(204); return; }
  if (host === HOST) {
    const file = path === 'list.m3u8' ? Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://${HOST}/named-by-the-list.ts\n#EXT-X-ENDLIST\n`) : FILES[path];
    log.push(`host ${path}`);
    // `closed.mp3`: a host with no CORS header. The browser gets the file and does not give it to the page.
    if (!file) { res.writeHead(path === 'closed.mp3' ? 200 : 404); res.end('no'); return; }
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const a = r ? Number(r[1]) : 0;
    const b = Math.min(r?.[2] ? Number(r[2]) : file.length - 1, file.length - 1);
    if (a >= file.length) { say(416); return; }
    if (Date.now() < awayUntil) { log.push('host is away'); req.socket.destroy(); return; }
    if (dam && req.method === 'GET') { const d = dam; void d.then(() => servers.emit('request', req, res)); return; }
    if (breaks && req.method === 'GET') {
      res.writeHead(206, { ...cors, 'content-type': 'video/mp4', 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${file.length}` });
      res.write(file.subarray(a, Math.min(a + breaks.after, b)), () => setTimeout(() => req.socket.destroy(), 100));
      awayUntil = Date.now() + 100 + breaks.ms;
      breaks = null;
      return;
    }
    if (req.method === 'GET') { res.on('finish', () => { given += b - a + 1; }); }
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
  new MutationObserver(() => { const s = document.querySelector('[data-clip-send-step] span')?.innerText.replace(/\\d+/, 'N'); if (s && window.__steps.at(-1)?.[0] !== s) window.__steps.push([s, !document.querySelector('[data-save-make]')?.disabled]); }).observe(document, { subtree: true, childList: true, characterData: true });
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
    await js(`(${q('[data-save-busy], [data-post-panel], [data-post-done]')} ?? ${q('[data-save-result]')} ?? document.body).scrollIntoView({ block: ${q('[data-save-result]')} ? 'center' : 'start' }), 1`);
    await wait(400);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/${name}-${w}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  }
};
/** Does a script that the page has loaded hold the video library? */
const scripts = () => js(`[...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\\/_next\\/.*\\.js/.test(n)))]`);
const libraryIn = async (urls) => (await Promise.all(urls.map(async (u) => LIBRARY.test(await (await fetch(u)).text())))).some(Boolean);

// ---- the clips -----------------------------------------------------------------------------------
const owner = randomBytes(32).toString('hex');
const TITLE = 'Ten seconds on camera';
const CLIPS = { mine: 'e2epost008', picked: 'e2epost009', video: 'e2epost001', secret: 'e2epost002', late: 'e2epost003', said: 'e2epost010', long: 'e2epost004', sound: 'e2epost005', closed: 'e2epost006', list: 'e2epost007', stops: 'e2epost011', alone: 'e2epost012', titled: 'e2epost013' };
let db;
if (!OFF) {
  const DB_URL = localDbUrl();
  if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); await exit(2); }
  db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const row = (id, item, title, start, end, tagged, by = owner, episodeTitle = null) => {
    const it = itemOf(SAVE_SHOW, item);
    return db.query(`insert into community_clips (id, owner_pubkey, owner_name, feed_guid, item_guid, enclosure_url, duration_sec, start_sec, end_sec, title, snapshot) values ($1,$2,'e2e',$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, by, SAVE_SHOW.guid, it.guid, it.enclosure, it.duration, start, end, title, { episodeTitle: episodeTitle ?? it.title, showTitle: SAVE_SHOW.title, showArt: SAVE_SHOW.image, ...(tagged ? { video: { file: 'main', url: it.enclosure, type: 'video/mp4' } } : {}) }]);
  };
  await db.query('delete from community_clips where id = any($1)', [Object.values(CLIPS)]);
  await row(CLIPS.video, 'On Camera', TITLE, 2, 12, true);
  await row(CLIPS.mine, 'On Camera', 'My own clip', 3, 8, true, aHex);
  await row(CLIPS.picked, 'On Camera', 'My picked look', 5, 9, true, aHex);
  await row(CLIPS.stops, 'On Camera', 'Stopped at each step', 3, 8, true, aHex);
  await row(CLIPS.alone, 'On Camera', 'The link alone', 3, 8, true, aHex);
  await row(CLIPS.secret, 'On Camera', `my key ${nip19.nsecEncode(B)}`, 2, 12, true);
  await row(CLIPS.titled, 'On Camera', 'A key in the episode', 2, 12, true, owner, `my key ${nip19.nsecEncode(B)}`);
  await row(CLIPS.said, 'On Camera', 'A key in the words', 14, 18, true);
  await row(CLIPS.late, 'On Camera', 'Not there any more', 100, 110, true);
  await row(CLIPS.long, 'On Tape', 'Three minutes', 0, 186);
  await row(CLIPS.sound, 'On Tape', 'The high tone', 600, 610);
  await row(CLIPS.closed, 'Behind A Door', 'Closed', 10, 20);
  await row(CLIPS.list, 'A List Of Addresses', 'A list', 10, 20);
}

async function done() {
  if (db) { await db.query('delete from community_clips where owner_pubkey = any($1)', [[owner, aHex]]); await db.end(); }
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
    t.equal(`off: no trace on ${new URL(url).pathname}`, await js(`[document.querySelectorAll('[data-save-video], [data-clip-save-video], [data-post-open]').length, /POST TO NOSTR|save video/i.test(document.body.innerText)]`), [0, false]);
  }
  t.ok(`off: none of the ${seen.size} scripts of these pages holds the video library`, seen.size > 5 && !(await libraryIn([...seen])));
  await done();
}

const visit = async (signedIn, id = CLIPS.video) => {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until(`location.pathname === '/privacy' && document.readyState === 'complete'`, 20000);
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:whats_new', 'x'); ${signedIn ? `
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([GOOD, ONLYBOOSTS]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(aNpub)}); localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(aNpub)}, 'public'); localStorage.setItem('bmb:share_nostr', '0');` : ''} return 1; })()`);
  await send('Page.navigate', { url: `${APP}/clip/${id}` });
  // React has the button: a press before that does nothing.
  const ready = (sel) => until(`location.pathname === '/clip/${id}' && Object.keys(${q(sel)} ?? {}).some((k) => k.startsWith('__reactProps'))`, 30000);
  return await ready('[data-clip-save-video]') && await press('[data-clip-save-video]') && await ready('[data-save-make]');
};
const made = () => js(`!!${q('[data-save-result]')}`);
const make = async (look = 'original') => {
  await press(`input[name=look][value=${look}]`);
  await wait(200);
  if (!(await press('[data-save-make]'))) return false;
  await wait(200);
  return until(`!!${q('[data-save-make]')} && (!!${q('[data-save-result]')} || !!${q('[data-save-message]')}?.innerText)`, 60000);
};
const STOP = `(() => { const b = ${q('[data-clip-send-stop]')}; b?.focus(); b?.click(); return !!b; })()`;
const RESULT = '[data-post-panel] [data-clip-nostr-result]';
const stepIs = (re, ms) => until(`${re}.test(${q('[data-clip-send-step] span')}?.innerText ?? '')`, ms);
const focusIn = (sel) => js(`!!${q(sel)}?.contains(document.activeElement)`);
const idle = (ms = 30000) => until(`!!${q('[data-post-send]')} && !!${q(RESULT)}?.innerText`, ms);
/** The press takes the last answer off the screen at once. */
const postAndWait = async () => { if (!(await press('[data-post-send]'))) return false; await wait(50); return idle(); };
const message = () => text(RESULT);

console.log('--- 1. the video is made here, by a press ---');
t.ok('the page opens', await visit(false));
await wait(2000);
await shot('page');
t.ok('no script of the page holds the video library', !(await libraryIn(await scripts())));
requests.length = 0;
t.ok('MAKE VIDEO makes one', await make() && await js(`!!${q('[data-save-result]')}`), await text('[data-save-message]'));
t.ok('...with the library, loaded by the press', await libraryIn(await scripts()));
t.equal('...the row keeps ⚡ ZAP or COPY LINK where they were: SAVE VIDEO is after the link', await js(`[...${q('[data-clip-play]')}.parentElement.children].findIndex((e) => e.matches('[data-clip-save-video]')) >= 3`), true);
t.ok('...the focus is on the result', await focusIn('[data-save-result]'));
t.ok('...from the podcast host', since(0, /^host episode/).length > 0);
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
t.equal('...with the words of the note', await js(`${q('[data-post-panel] textarea')}.value`), `${TITLE}\n\nClip from ${SAVE_SHOW.title}: On Camera\n0:02 to 0:12`);
t.ok('...which says what is posted, how big it is, that the server is public, and which one', /Under these words come the link to this clip and the video\. It uploads [\d.]+ [KM]B to a public server, in your name: your own \(Blossom\), or Primal's if none is found or yours does not take it\. A delete can leave copies\. Your signer asks for each step\. If the upload fails, nothing is posted\./.test(await text('[data-post-hint]')), await text('[data-post-hint]'));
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
t.ok('it says no', await postAndWait() && /^Not sent\. Your signer did not sign the upload\.$/.test(await message()), await message());
refuses = [];
otherAccount = true;
t.ok('it is on another account', await postAndWait() && /another account/.test(await message()), await message());
otherAccount = false;
holdKind(24242);
await press('[data-post-send]');
t.ok('it says nothing: the panel says what it waits for', await stepIs(/Approve the upload in your signer/, 8000));
await wait(500);
t.ok('...STOP ends the wait', await js(STOP) && await idle(5000) && /^Stopped\. Nothing was posted\.$/.test(await message()), await message());
letGo();
slowList = true;
const asked = since(mark, /asked/).length;
await press('[data-post-send]');
t.ok('STOP while the server list is read, before the signer is asked', await stepIs(/^Preparing the upload/, 5000) && await js(STOP) && await idle(1500) && /^Stopped\. Nothing was posted\.$/.test(await message()), await message());
await wait(4500);
slowList = false;
t.equal('...the signer is not asked after it', since(mark, /asked/).length, asked);
t.equal('...and nothing was uploaded, also not by the signature that came later', since(mark, /PUT|HEAD|relay|signed 1$/), []);

console.log('--- 5. three servers, one file ---');
mark = log.length;
refuses = [1];
t.ok('the signer refuses the note: said, with the video on the server', await postAndWait() && /^Not posted\. Your signer did not sign\. The video is on the upload server already\./.test(await message()), await message());
t.equal('the order: one upload signature, each server in turn, the file served, and only then the note', since(mark), [
  'asked 24242', 'signed 24242', `PUT ${ONE}`, `HEAD ${ONE} 404`, `PUT ${TWO}`, `HEAD ${TWO} 404`, `PUT ${PRIMAL}`, `HEAD ${PRIMAL} 200`, 'asked 1']);
const upsBefore = uploads.length;
t.ok('MAKE IT AGAIN, then POST: the new file goes up (to each of the three), not the one that is there', await make() && await press('[data-post-open]') && await until(`!!${q('[data-post-panel]')}`, 5000) && (await type('[data-post-panel] textarea', WORDS), await postAndWait()) && uploads.length === upsBefore + 3, `${uploads.length - upsBefore} uploads; ${await message()}`);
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
t.ok('no relay takes it: said', await postAndWait() && /^Not posted\. No relay took it\. The video is on the upload server already\./.test(await message()), await message());
await shot('no-relay');
await wait(1100); // a new note would have a later second
relayRefuses = false;
await press('[data-post-send]');
t.ok('the next try is posted', await until(`!!${q('[data-post-done]')}`, 30000));
const tries = signed.filter((e) => e.kind === 1);
t.equal('...the SAME event, and no new upload', [tries.length, new Set(tries.map((e) => e.id)).size, since(mark, /PUT|24242/)], [2, 1, []]);
t.ok('...and the screen has the note and the file, with the focus', /^Posted under the episode\. \d+ relays? took it\. The video is in it\./.test(await text('[data-post-done]')) && await js(`${q('[data-post-done]')}.contains(document.activeElement)`));
await shot('posted');

console.log('--- 7. the note ---');
const [note, ...more] = notes();
const URL_ = `https://${PRIMAL}/${up.hash}.mp4`;
t.equal('one note, by the person', [more.length, note?.pubkey], [0, aHex]);
const LINK = (id) => `https://alpha.boostmebitch.com/clip/${id}`;
t.equal('the words, the link to the clip, then the address of the file alone on the last line', note?.content, `${WORDS}\n${LINK(CLIPS.video)}\n\n${URL_}`);
const ITEM = itemOf(SAVE_SHOW, 'On Camera').guid;
const SHOW_URL = `https://www.boostmebitch.com/?podcast=${SAVE_SHOW.guid}`;
t.equal('its tags', note?.tags, [
  ['i', `podcast:guid:${SAVE_SHOW.guid}`, SHOW_URL], ['k', 'podcast:guid'],
  ['i', `podcast:item:guid:${ITEM}`, `${SHOW_URL}&episode=${ITEM}`], ['k', 'podcast:item:guid'],
  ['clip', '2', '10'], ['r', LINK(CLIPS.video)],
  ['imeta', `url ${URL_}`, 'm video/mp4', `x ${up.hash}`, `size ${up.body.length}`, 'dim 320x180', 'duration 10'], ['client', 'BoostMeBitch']]);
t.equal('SEE THE FILE goes there', await js(`[...document.querySelectorAll('[data-post-done] a')].at(-1).href`), URL_);
t.equal('no note went to the OnlyBoosts relay', await js(`window.__sent.filter(([u, k]) => k === 1 && u.includes('onlyboosts')).length`), 0);

const steps = await js(`window.__steps.slice(window.__steps.findLastIndex(([s]) => s.startsWith('Getting ready')))`);
t.ok('the last try said each step', JSON.stringify(steps.map(([s]) => s)) === JSON.stringify(['Getting ready…', 'Sending to Nostr. Approve it in your signer…']), JSON.stringify(steps));
t.ok('...and MAKE VIDEO was off in every step of every try', (await js(`window.__steps.length`)) > 8 && await js(`window.__steps.every(([, on]) => !on)`));

/** A page that knows nothing of the last one: a made video, and the panel. */
const panelOf = async (id, look) => await visit(true, id) && await make(look) && await press('[data-post-open]') && until(`!!${q('[data-post-panel]')}`, 5000);
/** POST on a clip that has its note: the words that say so, and what was signed and uploaded. */
const postsNothing = async () => {
  signed.length = 0; const ups = uploads.length;
  await press('[data-post-send]');
  return [await until(`!!${q('[data-post-done]')}`, 30000), (await text('[data-post-done]')).trim(), signed.filter((e) => e.kind !== 27235).map((e) => e.kind), uploads.length - ups];
};
const ALREADY = [true, 'It was on Nostr already.', [], 0];
t.ok('the same clip on a new page', await panelOf(CLIPS.video));
t.equal('...POST finds the note: no second one, nothing signed, nothing uploaded', await postsNothing(), ALREADY);

console.log("--- 7b. the maker's own clips ---");
const noteOf = (id) => notes().filter((e) => e.content.includes(LINK(id)));
const savedOf = (id) => [...good.events.values()].filter((e) => e.kind === 35333 && e.tags.some(([k, v]) => k === 'd' && v === id));
const tagOf = (e, name) => e?.tags.find(([k]) => k === name);
const ROW = (id) => q(`[data-my-clip="${id}"]`);
const isPosted = (id) => until(`/On Nostr, posted under the episode/.test(${ROW(id)}?.innerText ?? '')`, 45000);
const openMine = () => send('Page.navigate', { url: `${APP}/podcasts/clips` });
await visit(true);
await openMine();
t.ok('My clips has it', await until(`/Not on Nostr/.test(${ROW(CLIPS.mine)}?.innerText ?? '')`, 45000));
/** A press in the row of a clip. */
const inRow = (id, sel) => js(`(() => { const b = ${ROW(id)}?.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.focus(); b.click(); return true; })()`);
t.ok('POST OR SAVE VIDEO opens the panel in the row', await inRow(CLIPS.mine, '[data-clip-save-video]') && await until(`!!${ROW(CLIPS.mine)}.querySelector('[data-save-make]')`, 15000));
await shot('my-clips-panel');
t.ok('...one press makes the video', await inRow(CLIPS.mine, '[data-save-make]') && await until(`!!${ROW(CLIPS.mine)}.querySelector('[data-save-result] video')`, 60000), await text('[data-save-message]'));
t.equal('...and nothing is posted by that', [savedOf(CLIPS.mine).length, noteOf(CLIPS.mine).length], [0, 0]);
t.ok('POST TO NOSTR, POST: posted', await inRow(CLIPS.mine, '[data-post-open]') && await until(`!!${q('[data-post-send]')}`, 5000) && await press('[data-post-send]') && await isPosted(CLIPS.mine), await js(`${ROW(CLIPS.mine)}?.innerText`));
t.equal('...what came of it is said once', await js(`${ROW(CLIPS.mine)}.innerText.match(/The video is in it/g)?.length`), 1);
await shot('my-clips-posted');
t.equal("...one saved clip and one note, in the square look", [savedOf(CLIPS.mine).length, noteOf(CLIPS.mine).length, tagOf(noteOf(CLIPS.mine)[0], 'imeta')?.slice(-2), tagOf(noteOf(CLIPS.mine)[0], 'q')], [1, 1, ['dim 720x720', 'duration 5'], ['q', `35333:${aHex}:${CLIPS.mine}`]]);
t.ok('its own page', await panelOf(CLIPS.mine));
t.equal('...POST there posts nothing more', await postsNothing(), ALREADY);
const old = finalizeEvent({ kind: 1, created_at: 1798545300, tags: [['imeta', 'url https://media.example/old.mp4', 'm video/mp4'], ...note.tags.filter(([k]) => k === 'i' || k === 'k').map((x) => x.slice(0, 2)), ['client', 'BoostMeBitch']],
  content: 'My picked look\n\nhttps://media.example/old.mp4' }, A);
good.events.set(old.id, old);
t.ok('another clip, with a video note of the old form, posted on its page in the tall look', await panelOf(CLIPS.picked, 'vertical'));
await press('[data-post-send]');
t.ok('...posted', await until(`!!${q('[data-post-done]')}`, 30000), await message());
t.equal('...one saved clip and one note, with the look that was picked', [savedOf(CLIPS.picked).length, noteOf(CLIPS.picked).length, tagOf(noteOf(CLIPS.picked)[0], 'imeta')?.slice(-2), tagOf(noteOf(CLIPS.picked)[0], 'q')], [1, 1, ['dim 720x1280', 'duration 4'], ['q', `35333:${aHex}:${CLIPS.picked}`]]);
await openMine();
t.ok('...and My clips says that it is posted', await isPosted(CLIPS.picked), await js(`${ROW(CLIPS.picked)}?.innerText`));
/** The note of a clip becomes one that is a link with no video. */
const linkOnly = (id) => {
  const e = noteOf(id)[0];
  good.events.delete(e.id);
  const link = finalizeEvent({ kind: 1, created_at: e.created_at, tags: e.tags.filter(([k]) => k !== 'imeta'), content: e.content.split('\n\nhttps://')[0] }, A);
  good.events.set(link.id, link);
};
linkOnly(CLIPS.mine);
t.ok('a clip whose note is a link with no video', await panelOf(CLIPS.mine, 'square'));
t.equal('...no second note, and the screen says how the video gets out', await postsNothing(), [true, 'It was on Nostr already, as a link with no video. To post the video, press Remove at this clip on My clips, then post it again.', [], 0]);
await shot('link-only');
linkOnly(CLIPS.video);
t.ok("the same for somebody else's clip", await panelOf(CLIPS.video));
t.equal('...said', await postsNothing(), [true, 'It was on Nostr already, as a link with no video.', [], 0]);
/** The next sections post the first clip again. */
const forget = () => { for (const [id, e] of good.events) if (e.kind === 1) good.events.delete(id); };

console.log("--- 8. the person's own server ---");
forget();
setServers(ONE);
mode[ONE] = 'hang';
t.ok('a new video', await visit(true) && await make() && await press('[data-post-open]') && await until(`!!${q('[data-post-panel]')}`, 5000));
mark = log.length;
await press('[data-post-send]');
t.ok('an upload that hangs', await stepIs(/The server is saving|Uploading/, 20000));
await wait(500);
await shot('uploading');
await js(STOP);
t.ok('STOP: no note, and the file may be there', await idle(5000) && /^Stopped\. Nothing was posted\. The video can be on the upload server already\.$/.test(await message()), await message());
t.equal('...and no second server was asked', since(mark, /PUT|asked 1$/), [`PUT ${ONE}`]);
mode[ONE] = 'ok';
mark = log.length;
await press('[data-post-send]');
t.ok('it takes the file: posted', await until(`!!${q('[data-post-done]')}`, 30000), await message().catch(() => ''));
t.equal("...and Primal's was not asked", since(mark, /PUT|HEAD/), [`PUT ${ONE}`, `HEAD ${ONE} 200`]);
t.ok('...the note names their server', notes().some((e) => e.content.endsWith(`https://${ONE}/${uploads.at(-1).hash}.mp4`)));

console.log('--- 9. a sign-out while the note is at the signer ---');
forget();
t.ok('a new video', await visit(true) && await make() && await press('[data-post-open]') && await until(`!!${q('[data-post-panel]')}`, 5000));
const before = notes().length;
mark = log.length;
holdKind(1);
await press('[data-post-send]');
t.ok('the note waits at the signer', await stepIs(/^Sending to Nostr/, 20000));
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
console.log('--- 9b. the panel with the player on the screen ---');
// Chad, 2026-12-29: "Save video doesn't seem to work": the panel opened under the player and the dock.
for (const [w, h] of [[390, 664], [375, 553], [1280, 800]]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: w < 600 ? 2 : 1, mobile: w < 600 });
  await visit(false);
  await press('[data-clip-save-video]'); // shut again: the press below is the one to look at
  await press('[data-clip-play]');
  t.ok(`${w} x ${h}: the player is on the screen`, await until(`!!${q(MINI_BAR)}`, 10000));
  await js('scrollTo(0, 0), 1');
  await wait(300);
  t.equal('...the button says that the panel is shut', await js(`${q('[data-clip-save-video]')}.getAttribute('aria-expanded')`), 'false');
  await press('[data-clip-save-video]');
  await wait(1000);
  const at = await js(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const p = r('[data-save-video]'), b = r('[data-save-make]');
    return { top: Math.round(p.top - document.querySelector('header').getBoundingClientRect().bottom), under: Math.round(r(${JSON.stringify(MINI_BAR)}).top - b.bottom), hit: !!document.elementFromPoint(b.x + 9, b.y + 9)?.closest('[data-save-make]') }; })()`);
  t.ok('...a press brings MAKE VIDEO over the player, and the panel starts under the header', at.under >= 0 && at.hit && (h < 600 || at.top >= 0), JSON.stringify(at));
  t.ok('...with the focus in the panel, and the button says that it is open', await focusIn('[data-save-video]') && await js(`${q('[data-clip-save-video]')}.getAttribute('aria-expanded')`) === 'true');
  // The file here is much smaller than its feed's length says. `e2e:clipvideo` has one that fits.
  t.equal('...and no data line, because the size does not fit the length', await text('[data-save-data]'), '');
  t.equal('...no sideways scroll, every control 44 high', await js(`[document.documentElement.scrollWidth - document.documentElement.clientWidth, [...document.querySelectorAll('[data-save-video] label, [data-save-make]')].filter((e) => e.getBoundingClientRect().height < 44).length]`), [0, 0]);
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/panel-player-${w}x${h}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  }
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
console.log('--- 10. looks, a sound clip and a long one ---');
const size = () => js(`(async () => { const v = document.querySelector('[data-save-result] video'); for (let i = 0; i < 50 && !v.videoWidth; i++) await new Promise((r) => setTimeout(r, 100)); return [v.videoWidth, v.videoHeight, Math.round(v.duration)]; })()`);
const bytes = async () => Buffer.from(await js(`(async () => { const b = new Uint8Array(await (await fetch(document.querySelector('[data-save-result] video').src)).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); })()`), 'base64');
/** A part of the picture at one second, as shares of its sides: its mean colour, and the share of it that is far from its first pixel. */
const area = (x0, y0, x1, y1) => js(`(async () => {
  const v = document.querySelector('[data-save-result] video');
  await new Promise((r) => { v.addEventListener('seeked', r, { once: true }); v.currentTime = 1; });
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  const x = c.getContext('2d'); x.drawImage(v, 0, 0);
  const [a, b, w, h] = [${x0} * c.width, ${y0} * c.height, ${x1 - x0} * c.width, ${y1 - y0} * c.height].map(Math.round);
  const d = x.getImageData(a, b, w, h).data; const sum = [0, 0, 0]; let ink = 0;
  for (let i = 0; i < d.length; i += 4) { for (const k of [0, 1, 2]) sum[k] += d[i + k]; if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 150) ink += 1; }
  return { mean: sum.map((n) => Math.round(n / (w * h))), ink: ink / (w * h) };
})()`);
t.ok('the clip page of a video clip', await visit(false));
t.equal('...every look to choose from', await js(`[...document.querySelectorAll('input[name=look]')].map((i) => i.value)`), ['square', 'vertical', 'original', 'sound']);
t.equal('...with the square one chosen', await js(`document.querySelector('input[name=look]:checked').value`), 'square');
await shot('looks');
for (const [look, w, h] of [['vertical', 720, 1280], ['square', 720, 720]]) {
  t.equal(`...${look}`, [await make(look), await size()], [true, [w, h, 10]]);
  // The test picture is the hard case of a real one. 1.2 Mbit/s and the sound are 1.6 MB in 10 s.
  const mb = (await bytes()).length / 1e6;
  t.ok(`...and it is small: 2 minutes of it are under 22 MB`, mb > 0.1 && mb * 12 < 22, `${mb.toFixed(2)} MB in 10 s`);
  await shot(`look-${look}`);
}
// What is said has the whole width under the picture; the site's name is small in the right corner, never in the left one.
const WORDS_AT = [[0.03, 0.81, 0.97, 0.93], [0.62, 0.94, 0.97, 0.985], [0.03, 0.94, 0.5, 0.985]];
const inkOf = async () => { const out = []; for (const a of WORDS_AT) out.push((await area(...a)).ink > 0.02); return out; };
const wordsBox = () => js(`${q('[data-save-words]')} ? ${q('[data-save-words]')}.checked : null`);
t.ok('"Show the words" is there for an episode with a transcript, and on', await until(`${q('[data-save-words]')}?.checked`, 5000));
t.equal('...the words that are said stand under the picture, and the small site name in the right corner', await inkOf(), [true, true, false]);
t.equal('...turned off and made again, only the small name stands there', [await press('[data-save-words]'), await make('square'), await wordsBox(), await inkOf()], [true, true, false, [false, true, false]]);
await shot('look-no-words');
const noWords = () => text('[data-save-no-words]');
const transcriptAnswers = (r) => js(`(() => { window.__fetch ??= window.fetch; window.fetch = (u, ...a) => ${r} && String(u?.url ?? u).includes('/api/transcript') ? Promise.resolve(${r}) : window.__fetch(u, ...a); })()`);
t.equal('...no word about missing words, for a video that was made without them', await noWords(), '');
await transcriptAnswers(`new Response('', { status: 502 })`);
t.equal('...a transcript that does not come: a video with the small name only, and the panel says why', [await press('[data-save-words]'), await make('square'), /The transcript did not come, so this video has no words/.test(await noWords()), await inkOf()], [true, true, true, [false, true, false]]);
await shot('look-late');
await transcriptAnswers(`new Response('A talk with no times.')`);
t.equal('...one with no times too', [await make('square'), /has no times, so this video has no words/.test(await noWords())], [true, true]);
await transcriptAnswers('null');
t.equal('...made again, the words are on it and the line is gone', [await make('square'), await noWords(), await inkOf()], [true, '', [true, true, false]]);
t.equal('...a look with no words does not offer them', [await press('input[name=look][value=original]'), await wait(100), await wordsBox(), await press('input[name=look][value=sound]'), await wait(100), await wordsBox()], [true, undefined, null, true, undefined, null]);
t.ok('a clip with a wallet connection in its words', await visit(false, CLIPS.said) && await until(`${q('[data-save-words]')}?.checked`, 5000));
t.equal('...makes no video with them', [await make('square'), /The words of the transcript hold a secret key.*Turn off “Show the words”/.test(await text('[data-save-message]')), await made()], [true, true, false]);
t.equal('...and one without them', [await press('[data-save-words]'), await make('square'), await made()], [true, true, true]);
t.ok('a sound clip', await visit(false, CLIPS.sound));
t.equal('...a square one and a tall one, with the square one chosen', await js(`[...document.querySelectorAll('input[name=look]')].map((i) => [i.value, i.checked])`), [['sound', true], ['sound-tall', false]]);
given = 0;
requests.length = 0;
t.equal('...makes a video of 10 seconds, as large as the drawing', [await make(), await size()], [true, [1080, 1080, 10]]);
const covers = () => requests.flatMap((r) => (/\/api\/art\?.*\bw=(640|1024)\b/.exec(r.url) ?? []).slice(1));
t.equal('...with the large copy of the cover', covers()[0], '1024');
const soundMb = (await bytes()).length / 1e6;
t.ok('...and it is small: 2 minutes of it are under 13 MB', soundMb > 0.1 && soundMb * 12 < 13, `${soundMb.toFixed(2)} MB in 10 s`);
await wait(300);
t.ok('...and reads less than 1 of its 19 MB', given > 160_000 && given < 1_000_000, String(given));
await shot('sound');
const art = await js(`(async () => { const i = new Image(); i.src = '/api/art?w=640&url=' + encodeURIComponent(${JSON.stringify(SAVE_SHOW.image)}); await i.decode(); const c = document.createElement('canvas'); c.width = c.height = 100; const x = c.getContext('2d'); x.drawImage(i, 0, 0, 100, 100); const d = x.getImageData(0, 0, 100, 25).data; return [0, 1, 2].map((k) => { let n = 0; for (let j = k; j < d.length; j += 4) n += d[j]; return Math.round(n / 2500); }); })()`);
const top = (await area(0, 0, 1, 0.25)).mean;
t.ok('...the cover fills the frame up to its edges', top.every((n, k) => Math.abs(n - art[k]) < 12), JSON.stringify([top, art]));
const largeCover = (how) => js(`(() => { window.__fetch ??= window.fetch; window.fetch = (u, ...a) => /\\/api\\/art\\?.*w=1024/.test(String(u?.url ?? u)) ? ${how} : window.__fetch(u, ...a); })()`);
for (const [name, how] of [['says nothing', 'new Promise(() => {})'], ['is refused', `Promise.resolve(new Response('', { status: 502 }))`]]) {
  await largeCover(how);
  const at = [await make(), (await area(0, 0, 1, 0.25)).mean];
  t.ok(`...a large copy that ${name}: the cover is the small one, and no word about it`, at[0] && at[1].every((n, k) => Math.abs(n - art[k]) < 12) && !/No cover/.test(await text('[data-save-report]')), JSON.stringify([at, art]));
}
await largeCover('window.__fetch(u, ...a)');
await make();
const tones = mkdtempSync(join(tmpdir(), 'bmb-clippost-'));
writeFileSync(join(tones, 's.mp4'), await bytes());
const pcm = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', join(tones, 's.mp4'), '-f', 's16le', '-ac', '1', '-ar', '8000', '-'], { maxBuffer: 1e7 });
rmSync(tones, { recursive: true, force: true });
/** The tone of each second, from how often the wave goes through zero. */
const hz = Array.from({ length: Math.floor(pcm.length / 16000) }, (_, s) => { let n = 0; for (let i = s * 8000 + 1; i < (s + 1) * 8000; i++) if ((pcm.readInt16LE(i * 2) >= 0) !== (pcm.readInt16LE(i * 2 - 2) >= 0)) n++; return Math.round(n / 2 / 44) * 44; });
t.equal('...of the RIGHT ten seconds: the high tone from the first to the last', hz, Array(10).fill(880));
t.equal('...and the tall one', [await make('sound-tall'), await size()], [true, [1080, 1920, 10]]);
await shot('sound-tall');
t.ok('a device that makes no file of 1080', await visit(false, CLIPS.sound));
await js(`(() => { const ask = VideoEncoder.isConfigSupported; VideoEncoder.isConfigSupported = (c) => (c.width >= 1080 ? Promise.resolve({ supported: false, config: c }) : ask.call(VideoEncoder, c)); })()`);
t.equal('...gets one of 720', [await make(), await size()], [true, [720, 720, 10]]);
const small = (await area(0, 0, 1, 0.25)).mean;
t.ok('...with the cover up to its edges', small.every((n, k) => Math.abs(n - art[k]) < 12), JSON.stringify([small, art]));
t.ok('a clip of 3:06', await visit(false, CLIPS.long));
t.ok('...says that the video has its first 2 minutes', /it has the first 2 minutes of this 3:06 clip/.test(await text('[data-save-video]')), await text('[data-save-video]'));
t.equal('...and a post can have the link only, which its buttons say', [await visit(true, CLIPS.long), (await text('[data-post-open]')).trim(), await press('[data-post-open]'), await until(`!!${q('[data-post-hint]')}`, 5000), (await text('[data-post-send]')).trim()],
  [true, 'Post only the link to Nostr, with no video', true, true, 'POST THE LINK, NO VIDEO']);
t.ok('...and its words', /^This post has no video\. Under these words comes the link to this clip, where people can listen to it\. Public, in your name\. A delete can leave copies\.$/.test((await text('[data-post-hint]')).trim()), await text('[data-post-hint]'));
await shot('link-alone');

console.log('--- 11. what does not work ---');
for (const [what, id] of [['a name', CLIPS.secret], ['an episode title', CLIPS.titled]]) {
  t.ok(`${what} with a secret key`, await visit(false, id));
  t.equal('...MAKE VIDEO is off, and why', [await press('[data-save-make]'), /hold a secret key or a wallet connection/.test(await text('[data-save-video] [role=alert]'))], [false, true]);
}
t.ok('a clip after the end of the file', await visit(false, CLIPS.late));
t.equal('...said, and no empty video', [await make(), await text('[data-save-message]'), await made()], [true, 'The episode ends before this clip. Its file changed since the clip was made.', false]);
t.ok('a host that refuses the browser', await visit(false, CLIPS.closed));
requests.length = 0;
t.equal('...said', [await make(), /^The podcast host did not send the file\. Some hosts do not let a browser/.test(await text('[data-save-message]')), await made()], [true, true, false]);
t.equal('...and our own server is not asked for it', requests.filter((r) => r.url.startsWith(APP) && /closed|api\/audio/.test(r.url)).map((r) => r.url), []);
t.ok('a stream list', await visit(false, CLIPS.list));
mark = log.length;
t.equal('...said', [await make(), await text('[data-save-message]')], [true, 'This kind of file cannot be made into a video here.']);
t.equal('...and no address in it is read', since(mark, /named-by/), []);
t.ok('STOP', await visit(false) && await press('[data-save-make]') && await js(`(() => { const b = [...document.querySelectorAll('[data-save-video] button')].find((x) => x.innerText.trim() === 'STOP'); b?.focus(); b?.click(); return !!b; })()`) && await until(`${q('[data-save-message]')}?.innerText === 'Stopped.'`, 1500), await text('[data-save-message]'));
t.ok('...the focus is on MAKE VIDEO', await focusIn('[data-save-make]'));
t.ok('...and a new one works', await make() && await made(), await text('[data-save-message]'));
const VIDEO = q('[data-save-result] video');
t.ok('...it plays', await js(`${VIDEO}.play().then(() => !${VIDEO}.paused, () => false)`));
await press('[data-clip-save-video]');
t.ok('SAVE VIDEO again closes the panel, and the video in it stops', await until(`${VIDEO}.paused`, 3000));
t.equal('...it is shut', await js(`[${q('[data-save-video]')}.checkVisibility(), ${q('[data-clip-save-video]')}.getAttribute('aria-expanded')]`), [false, 'false']);
await press('[data-clip-save-video]');
t.equal('...and the video is still there', await js(`${q('[data-save-result] video')}.checkVisibility()`), true);

console.log('--- 12. the line of a phone, and STOP in each step ---');
forget();
setServers(ONE);
mode[ONE] = 'ok';
/** Nothing of a clip is out, and nothing was uploaded or sent since `mark`. */
const nothingOut = async (id) => { await wait(700); return [savedOf(id).length, noteOf(id).length, since(mark, /relay|PUT/)]; };
const NOTHING = [0, 0, []];
const reading = () => text('[data-save-reading]');
/** Every text of the work on the video. */
const watchWork = () => js(`(() => { window.__work = []; new MutationObserver(() => { const s = document.querySelector('[data-save-busy]')?.innerText.replace(/\\s+/g, ' '); if (s && window.__work.at(-1) !== s) window.__work.push(s); }).observe(document, { subtree: true, childList: true, characterData: true }); return 1; })()`);
t.ok('a clip of the maker', await visit(true, CLIPS.stops));
await watchWork();
let open_;
dam = new Promise((r) => { open_ = r; });
mark = log.length;
await press('[data-save-make]');
t.ok('before the host answers, the words say what is made and what it waits for', await until(`/^Making your square video: 0% STOP Asking the podcast host for the episode… Keep this page open\\.$/.test(${q('[data-save-busy]')}?.innerText.replace(/\\s+/g, ' ') ?? '')`, 12000), await text('[data-save-busy]'));
await shot('making-waits');
t.ok('STOP while it reads', await press('[data-save-stop]') && await until(`${q('[data-save-message]')}?.innerText === 'Stopped.'`, 1500));
open_(); dam = null;
t.equal('...nothing is posted, and no link is offered', [await nothingOut(CLIPS.stops), await js(`!!${q('[data-post-open]')}`)], [NOTHING, false]);
// A short clip is made in a moment, so the press comes from inside: at the 20th picture.
await js(`(() => { const E = VideoEncoder.prototype, real = E.encode; let n = 0; E.encode = function (...a) { if (++n === 20) { E.encode = real; window.__inside = !!document.querySelector('[data-save-stop]'); document.querySelector('[data-save-stop]')?.click(); } return real.apply(this, a); }; return 1; })()`);
await press('[data-save-make]');
t.ok('STOP while it makes', await until(`window.__inside === true && ${q('[data-save-message]')}?.innerText === 'Stopped.'`, 20000), await text('[data-save-video]'));
t.equal('...nothing is posted, and no link is offered', [await nothingOut(CLIPS.stops), await js(`!!${q('[data-post-open]')}`)], [NOTHING, false]);

breaks = { after: 60_000, ms: 6000 };
await js('window.__work.length = 0, 1');
await press('[data-save-make]');
t.ok('the line breaks in the middle: said', await until(`/^The connection was lost\\. Trying again…$/.test(${q('[data-save-reading]')}?.innerText ?? '')`, 8000), await reading());
await shot('making-lost');
t.ok('...6 seconds later the read goes on, and the video is made', await until(`!!${q('[data-save-result] video')}`, 40000), await text('[data-save-message]'));
t.ok('...the words said how much was read', await js(`window.__work.some((s) => /Reading the episode, [\\d.]+ [KM]B so far/.test(s))`), JSON.stringify(await js('window.__work')));
t.equal('...and nothing went out', await nothingOut(CLIPS.stops), NOTHING);

const stopIn = async (what, before, ready, after = () => {}) => {
  mark = log.length;
  await before();
  await press('[data-post-send]');
  const came = await ready();
  const stopped = await js(STOP) && await idle(3000) && /^Stopped\. Nothing was posted\./.test(await message());
  await after();
  t.ok(`STOP ${what}: nothing was posted`, came && stopped, `${came} ${await message()}`);
  await wait(700);
  t.equal('...also not by what is signed after it, and no link is offered beside POST', [savedOf(CLIPS.stops).length, noteOf(CLIPS.stops).length, since(mark, /relay/), await js(`!!${q('[data-post-no-video]')}`)], [0, 0, [], false]);
};
const waits = (n) => async () => { for (let i = 0; i < 150 && !since(mark, new RegExp(`^asked ${n}$`)).length; i++) await wait(100); return since(mark, new RegExp(`^asked ${n}$`)).length === 1; };
await press('[data-post-open]');
await until(`!!${q('[data-post-panel]')}`, 5000);
await stopIn('while the upload is prepared', () => { slowList = true; }, () => stepIs(/^Preparing the upload/, 8000), async () => { await wait(3200); slowList = false; });
await stopIn('while the signer has the upload', () => holdKind(24242), waits(24242), () => letGo());
await stopIn('in the upload', () => { mode[ONE] = 'hang'; }, () => stepIs(/The server is saving|Uploading/, 20000), () => { mode[ONE] = 'ok'; });
await stopIn('while the signer has the saved clip', () => holdKind(35333), waits(35333), () => letGo());
await stopIn('while the signer has the note', () => holdKind(1), waits(1), () => letGo());
await shot('stopped');
mark = log.length;
await press('[data-post-send]');
t.ok('POST after all that posts it', await until(`!!${q('[data-post-done]')}`, 30000) && /The video is in it\./.test(await text('[data-post-done]')), await message().catch(() => ''));
t.equal('...one saved clip and one note, with the video, and no second upload', [savedOf(CLIPS.stops).length, noteOf(CLIPS.stops).length, !!tagOf(noteOf(CLIPS.stops)[0], 'imeta'), since(mark, /PUT/)], [1, 1, true, []]);

t.ok('another clip, on a line that does not come back', await visit(true, CLIPS.alone));
await js(`(() => { const s = window.setTimeout; window.setTimeout = (f, ms, ...a) => s(f, ms >= 1000 && ms <= 8000 ? ms / 40 : ms, ...a); return 1; })()`); // its tries are 45 s
mark = log.length;
breaks = { after: 60_000, ms: 60_000 };
await press('[data-save-make]');
t.ok('...said, and no video', await until(`/^The connection to the podcast host was lost, so no video was made\\./.test(${q('[data-save-message]')}?.innerText ?? '')`, 30000) && !(await made()), await text('[data-save-message]'));
awayUntil = 0;
t.equal('...NOTHING was posted by itself', await nothingOut(CLIPS.alone), NOTHING);
t.equal('...a post with no video is a choice, and its button says so', [(await text('[data-post-open]')).trim(), await press('[data-post-open]'), await until(`!!${q('[data-post-send]')}`, 5000), (await text('[data-post-send]')).trim(), /^This post has no video\./.test((await text('[data-post-hint]')).trim())],
  ['Post only the link to Nostr, with no video', true, true, 'POST THE LINK, NO VIDEO', true]);
await type('[data-post-panel] textarea', 'My own words');
breaks = { after: 60_000, ms: 60_000 };
await press('[data-save-make]');
await until(`!!${q('[data-save-busy]')}`, 5000);
t.ok('MAKE again, and the line breaks again', await until(`!${q('[data-save-busy]')} && /was lost, so no video was made/.test(${q('[data-save-message]')}?.innerText ?? '')`, 30000), await text('[data-save-message]'));
awayUntil = 0;
t.equal('...the words in the note are still there', await js(`${q('[data-post-panel] textarea')}?.value`), 'My own words');
await press('[data-post-send]');
t.ok('...and the press posts it', await until(`!!${q('[data-post-done]')}`, 30000) && /It is a link with no video\./.test(await text('[data-post-done]')), await message().catch(() => ''));
t.equal('...a note that ends with the link', [noteOf(CLIPS.alone).length, noteOf(CLIPS.alone)[0]?.content.split('\n').at(-1), tagOf(noteOf(CLIPS.alone)[0], 'imeta')], [1, LINK(CLIPS.alone), undefined]);
await done();
