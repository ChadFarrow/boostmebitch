// e2e for SEND TO NOSTR on a listener's own clips (docs/feeds.md, "Clips on Nostr"; PC20-Nostr
// pc20-clips.md): the saved clip, kind 35333, and the note under the episode, kind 1 (Chad,
// 2026-12-27). Only by a press. The card of such a note is `npm run e2e:clipcard`.
//
// Needs a server with the clips switch, the events switch and a LOCAL Postgres with
// scripts/community-schema.sql applied (it saves clips and deletes them):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres NEXT_PUBLIC_CLIPS=on \
//   NEXT_PUBLIC_CLIP_EVENTS=on npm run e2e:server -- dev -p 3147
//   APP_URL=http://localhost:3147 npm run e2e:clipnostr
// `--off` against the same server WITHOUT NEXT_PUBLIC_CLIP_EVENTS: no control, no read, no event.
// It refuses a non-local APP_URL. It needs the network for Podcast Index and the episode's audio.
//
// NOTHING REACHES A PUBLIC RELAY OR UPLOAD SERVER: every relay socket of the page goes to a relay on
// this machine, and so do its uploads. The page's own read of an episode's MP3 gets a tape made here;
// while `host` is 'closed' it gets no answer that the page may read, so the post is a link.
// All keys are made here and thrown away.
//
// WHAT IT PINS (390 x 844, mobile: true; the shots also at 1280 x 800):
//   1. Nothing by itself: opening My clips reads relays, and signs and sends no clip.
//   2. SEND TO NOSTR: the clip's video is made and uploaded first. Then the saved clip and ONE note
//      with the link AND the file (Chad, 2026-12-29), with the exact tags and the ALPHA link, under
//      the maker's key; a relay that refused and one that was not there get a line each; the
//      OnlyBoosts relay, which takes no clips, is sent nothing although the maker lists it (in
//      capitals, with a port).
//   2b. Only the link, and the reason in words: a host that refuses the browser, an upload server that
//      refuses, a clip over 2 minutes. NOTHING goes out after a STOP in the making or in the upload,
//      or when the signer does not sign the upload; the link alone is then a press of its own. A
//      second try after a refused note uploads nothing again.
//   3. The state comes from the relays: it survives a reload and a cleared storage. A clip that
//      changed on the site reads as changed, and SEND AGAIN replaces the event at its address and
//      posts NO second note.
//   4. A relay that does not answer reads as "could not be checked", never as "not on Nostr". A
//      send then posts no note (it could be out already), says so, and POST IT sends only that.
//   4b. The signer signs only the first of the two: said in words, and the next press sends only
//      the missing one. A note deleted in another app reads as not posted.
//   5. HIDE NAME after a send: a tombstone, then ONE kind 5 for the clip and its note. For a clip that was never sent, NOTHING
//      is signed (a delete would name the maker's key beside the clip's id). A clip hidden in
//      another tab is not sent by a press in this one, also when it is hidden while the signer is
//      open; a DELETE meanwhile waits for that send and then removes its own clip.
//      Hidden while the signer has the NOTE: the clip that is out goes away again.
//   9. "Nostr settings" has a Clips switch: the same value as the sheet's box, both ways. A yes
//      from before the video (`bmb:nostr_send:clipposts:*`) or before the note
//      (`bmb:nostr_send:clips:*`, `bmb:clip_nostr:*`) is NOT a yes to it: both show off, and SAVE
//      sends nothing.
//   6. DELETE: the same two events. A signer that says no leaves the clip under "Deleted here,
//      still on Nostr", also after a reload, and REMOVE FROM NOSTR there finishes it.
//   7. No relay takes it: "Not sent", a line per relay, and the press is there again. Relays that
//      refuse the saved clip and take the note: said in words, and SEND AGAIN sends only the clip.
//   8. The clip sheet's "Post to Nostr": off at first, and then the clip is saved and not
//      sent; once checked it stays checked after a reload, until unchecked; off and
//      disabled with "Hide my name". A guest has no checkbox and no Nostr line.
import { checker, exit, launchChrome, requireApp, wait, MINI_BAR } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { madeOnce } from './made-once.mjs';

const APP = localAppUrl('http://localhost:3147');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start the server (see the top of this file).`);
const OFF = process.argv.includes('--off');
const KIND = 35333;
/** Chad and Reed (candr) 017. */
const FEED = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const ITEM = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';

const A = generateSecretKey(); const aHex = getPublicKey(A); const aNpub = nip19.npubEncode(aHex);
const t = checker();
const SHOTS = process.env.SHOTS_DIR;
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let ipn = 0;
const nextIp = () => `10.${IP_RUN}.95.${++ipn}`;
async function call(sk, method, path, body) {
  const h = { 'x-real-ip': nextIp() };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (sk) h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, sk), true, body);
  const res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const made = [];
async function makeClip(title, o = {}) {
  const r = await call(A, 'POST', '/api/clips', { draft: {
    feedGuid: FEED, itemGuid: ITEM, enclosureUrl: 'https://example.invalid/x.mp3', durationSec: 3600, startSec: 60.5, endSec: 90,
    visibility: 'public', snapshot: { episodeTitle: 'x', showTitle: 'x' }, title, ownerName: 'E2E Maker', ...o } });
  if (r.status !== 201) { console.error(`could not save a clip: ${r.status} ${JSON.stringify(r.json)}`); await exit(2); }
  made.push(r.json.id);
  return r.json.id;
}

// ---- the podcast host and the upload server ---------------------------------------------
const { 'tape.mp3': TAPE } = OFF ? {} : await madeOnce('clipnostr', (dir) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=900', '-c:a', 'libmp3lame', '-b:a', '64k', join(dir, 'tape.mp3')]));
/** 'open' gives the tape, 'closed' answers with no CORS header, 'hang' never answers, 'held' answers at `hostNow()`. */
let host = 'closed';
const held = [];
const hostNow = () => { host = 'open'; for (const go of held.splice(0)) go(); };
/** 'ok' takes the file and serves it, 'refuse' says 403, 'cut' breaks the line, 'hang' never answers, 'late' takes it and
 *  answers "do you serve it?" only at `serveNow()`. */
let blossom = 'ok';
const asking = [];
const serveNow = () => { blossom = 'ok'; for (const go of asking.splice(0)) go(); };
const uploads = [];
const files = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, x-sha-256, range', 'access-control-allow-methods': '*, PUT, HEAD', 'access-control-expose-headers': '*' };
  const say = (status, body, more = {}) => { res.writeHead(status, { ...cors, ...more }); res.end(body); };
  if (req.url.startsWith('/host/')) {
    if (host === 'hang') return;
    if (host === 'held') { held.push(() => files.emit('request', req, res)); return; }
    if (host === 'closed') { res.writeHead(200); res.end('no'); return; }
    if (req.method === 'OPTIONS') { say(204); return; }
    const [, a, b] = (/bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '') ?? [0, 0, '']).map((x, i) => (i && x !== '' ? Number(x) : x));
    if (a >= TAPE.length) { say(416); return; }
    const end = Math.min(b === '' ? TAPE.length - 1 : b, TAPE.length - 1);
    say(req.headers.range ? 206 : 200, TAPE.subarray(a, end + 1), { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', ...(req.headers.range ? { 'content-range': `bytes ${a}-${end}/${TAPE.length}` } : {}) });
    return;
  }
  if (req.method === 'OPTIONS') { say(204); return; }
  if (req.method === 'PUT') {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const hash = createHash('sha256').update(body).digest('hex');
      uploads.push({ hash, size: body.length, answer: blossom });
      if (blossom === 'ok' || blossom === 'late') say(200, '{}', { 'content-type': 'application/json' });
      else if (blossom === 'refuse') say(403, 'no');
      else if (blossom === 'cut') req.socket.destroy();
    });
    return;
  }
  const serve = () => say(uploads.some((u) => /ok|late/.test(u.answer) && req.url.endsWith(`/${u.hash}.mp4`)) ? 200 : 404);
  if (blossom === 'late') asking.push(serve); else serve();
});
await new Promise((r) => { files.listen(0, '127.0.0.1', r); });
files.unref();
const FILES = `http://127.0.0.1:${files.address().port}`;

// ---- relays ---------------------------------------------------------------------------
let silent = false;
let refuseKinds = [];
const no = (e) => (refuseKinds.includes(e.kind) ? 'blocked: no more clips today' : null);
const good = createRelay({ port: 0, log: null, reqDelay: (f) => (silent && f.some((x) => x.kinds?.includes(KIND)) ? Infinity : 0),
  refuse: no });
const picky = createRelay({ port: 0, log: null, refuse: (e) => (e.kind === KIND ? 'blocked: kinds not supported' : no(e)) });
const GOOD = `ws://127.0.0.1:${await good.ready}`;
const PICKY = `ws://127.0.0.1:${await picky.ready}`;
const DEAD = 'ws://127.0.0.1:9';
const ONLYBOOSTS = 'wss://Relay.OnlyBoosts.social:443/';
const stored = (d) => [...good.events.values()].filter((e) => e.kind === KIND && e.tags.some((x) => x[0] === 'd' && x[1] === d));
const deletes = (d) => [...good.events.values()].filter((e) => e.kind === 5 && e.tags.some((x) => x[0] === 'a' && x[1] === `${KIND}:${aHex}:${d}`));
/** The clip notes of one clip that no kind 5 of the maker names, on both relays. */
const notes = (d) => {
  const all = [...new Map([...good.events, ...picky.events]).values()];
  const gone = new Set(all.filter((e) => e.kind === 5 && e.pubkey === aHex).flatMap((e) => e.tags.filter((x) => x[0] === 'e').map((x) => x[1])));
  return all.filter((e) => e.kind === 1 && !gone.has(e.id) && e.tags.some((x) => x[0] === 'q' && x[1] === `${KIND}:${aHex}:${d}`));
};
const tag = (e, n) => e?.tags.find((x) => x[0] === n)?.[1];

// ---- the browser ------------------------------------------------------------------------
const signed = []; // every kind the fake signer signed
let signerRefuses = []; // kinds the signer says no to
/** While set, a clip event waits at the signer until `release()`: a person who looks at their signer for a while. */
let hold = null;
let waitingAtSigner = 0;
const holdSigner = (kind = KIND) => { let release; const p = new Promise((r) => { release = r; }); hold = { p, release, kind }; };
const atSigner = async () => { const end = Date.now() + 15000; while (Date.now() < end && !waitingAtSigner) await wait(100); return waitingAtSigner === 1; };
const release = () => { const h = hold; hold = null; h?.release(); };
const { page } = await launchChrome({ name: `clipnostr-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, autoplay: true, args: ['--disable-gpu'] });
const exceptions = [];
const convo = nip44.v2.utils.getConversationKey(A, aHex);
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = aHex;
    else if (fn === 'signEvent') {
      if (hold && args[0].kind === hold.kind) { waitingAtSigner++; await hold.p; waitingAtSigner--; }
      if (signerRefuses.includes(args[0].kind)) err = 'User rejected';
      else { signed.push(args[0].kind); out = finalizeEvent(args[0], A); }
    } else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(A, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(A, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await page.js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
});
await page.send('Page.enable'); await page.send('Runtime.enable'); await page.send('Network.enable');
await page.send('Runtime.addBinding', { name: 'bmbSigner' });
await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
    };
    // An upload server, and the page's own read of an MP3, are the local server. The <audio> element is not.
    const here = (u) => { const a = new URL(String(u?.url ?? u), location.href); if (a.origin === location.origin || a.hostname === '127.0.0.1') return null;
      return /blossom/.test(a.hostname) ? ${JSON.stringify(FILES)} + '/up' + a.pathname : /\\.mp3$/i.test(a.pathname) ? ${JSON.stringify(FILES)} + '/host/tape.mp3' : null; };
    const f = window.fetch;
    window.fetch = function (input, init) { const to = here(input); return to ? f.call(this, input instanceof Request ? new Request(to, input) : to, init) : f.call(this, input, init); };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) { return open.call(this, method, here(url) ?? url, ...rest); };
    // The address the app ASKED for, beside every EVENT and REQ it sent there.
    window.__sent = [];
    const Real = window.WebSocket;
    function Redirected(url, protocols) {
      const u = String(url);
      const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?(\\/|$)/.test(u);
      const ws = protocols === undefined ? new Real(local ? u : ${JSON.stringify(GOOD)}) : new Real(local ? u : ${JSON.stringify(GOOD)}, protocols);
      const send = ws.send.bind(ws);
      ws.send = (d) => { if (typeof d === 'string' && /^\\["(EVENT|REQ)"/.test(d)) window.__sent.push([u, d]); return send(d); };
      return ws;
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
  })();
` });
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
await page.send('Emulation.setDeviceMetricsOverride', PHONE);
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await page.js(`!!(${expr})`).catch(() => false)) return true; await wait(200); }
  return false;
};
const shotBoth = async (file) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.js(`document.querySelector('nextjs-portal')?.remove(), 1`);
  for (const [w, m] of [['phone', PHONE], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    await page.send('Emulation.setDeviceMetricsOverride', m);
    await wait(500);
    const r = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/${file}-${w}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  }
  await page.send('Emulation.setDeviceMetricsOverride', PHONE);
  await wait(300);
};
const signIn = async () => {
  await page.send('Page.navigate', { url: `${APP}/privacy` });
  await waitFor(`document.readyState === 'complete'`);
  await page.js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([GOOD, PICKY, DEAD, ONLYBOOSTS]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(aNpub)}); localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(aNpub)}, 'public'); localStorage.setItem('bmb:share_nostr', '0');
    localStorage.setItem('bmb:whats_new', '2026-12-12-new-tabs');
    return 1; })()`);
};
/** A fresh address for the page's next writes: the routes count per address (6 a minute). */
const freshIp = () => page.send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': nextIp() } });
const openMine = async (id) => {
  await freshIp();
  await page.send('Page.navigate', { url: `${APP}/podcasts/clips` });
  return waitFor(id ? `document.querySelector('[data-my-clip="${id}"]')` : `document.querySelector('[data-my-clips] ul, [data-clip-nostr-left]')`, 45000);
};
const row = (id) => `document.querySelector('[data-my-clip="${id}"]')`;
const stateIs = (id, s, ms) => waitFor(`${row(id)}?.querySelector('[data-clip-nostr]')?.dataset.clipNostr === ${JSON.stringify(s)} && !${row(id)}.querySelector('[data-clip-nostr-busy]')`, ms);
const lineOf = (id) => page.js(`${row(id)}?.querySelector('[data-clip-nostr]')?.innerText ?? ''`);
const press = (sel) => page.js(`(() => { const b = ${sel}; if (!b || b.disabled) return false; b.click(); return true; })()`);
const noteIs = (id, s, ms) => waitFor(`${row(id)}?.querySelector('[data-clip-nostr]')?.dataset.clipNote === ${JSON.stringify(s)} && !${row(id)}.querySelector('[data-clip-nostr-busy]')`, ms);
const bothSent = async (id) => await stateIs(id, 'saved', 30000) && noteIs(id, 'there', 5000);
const clipKinds = () => signed.filter((k) => [KIND, 1, 5].includes(k));

if (OFF) {
  const c = await makeClip('E2E off');
  await signIn();
  t.ok('off: My clips opens', await openMine(c));
  await wait(6000);
  t.ok('off: no Nostr line, note or control', await page.js(`!document.querySelector('[data-clip-nostr], [data-clip-nostr-note], [data-clip-nostr-send]')`));
  t.ok('off: no relay is asked for the kind', await page.js(`!window.__sent.some(([, d]) => d.includes('${KIND}'))`));
  t.equal('off: no clip event signed', clipKinds(), []);
  const trigger = `document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`;
  await page.js(`${trigger}?.click(), 1`);
  await waitFor(`document.querySelector('[data-menu-row="posting"]')`, 5000);
  await page.js(`document.querySelector('[data-menu-row="posting"]')?.click(), 1`);
  t.ok('off: "Nostr settings" has no Clips switch', await waitFor(`document.querySelector('[data-menu-screen=posting]')`, 5000) && await page.js(`!document.querySelector('[data-nostr-send="clipvideos"]')`));
  await call(A, 'DELETE', `/api/clips/${c}`);
  good.kill(); picky.kill(); files.closeAllConnections(); files.close();
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

const C1 = await makeClip('E2E one');
const C2 = await makeClip('E2E two');
const C3 = await makeClip('E2E hidden', { hideName: true });
const C4 = await makeClip('E2E four?');

console.log('--- 1. nothing by itself ---');
await signIn();
t.ok('My clips lists the clips', await openMine(C1));
t.ok('a clip that was never sent: "Not on Nostr." and SEND TO NOSTR', await stateIs(C1, 'none') && /Not on Nostr\.[\s\S]*SEND TO NOSTR/.test(await lineOf(C1)), await lineOf(C1));
t.equal('a hidden clip has no send', await page.js(`!!${row(C3)}.querySelector('[data-clip-nostr-send]')`), false);
t.equal('...opening the page signed no clip event', clipKinds(), []);
t.ok('...and the page says what it does before the first press', /posts the clip with your Nostr name\. It is public, and your followers see it\. Your device makes a video of the clip and uploads it to a public server: up to 12 MB for 2 minutes\. A longer clip, or one whose video cannot be made or is refused, is a link with no video/.test(await page.js(`document.querySelector('[data-clip-nostr-note]')?.innerText ?? ''`)));
await page.js(`${row(C1)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-not-sent');

console.log('--- 2. SEND TO NOSTR ---');
host = 'open';
t.ok('press', await press(`${row(C1)}.querySelector('[data-clip-nostr-send]')`));
t.ok('...the row says that the video is made, with a STOP 44 high', await waitFor(`/^Making the video/.test(${row(C1)}.querySelector('[data-clip-send-step=make] span')?.innerText ?? '') && ${row(C1)}.querySelector('[data-clip-send-stop]').getBoundingClientRect().height >= 43.5`, 15000), await lineOf(C1));
await page.js(`${row(C1)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-making');
t.ok('the row says it is on Nostr, posted under the episode', await bothSent(C1) && /posted under the episode/.test(await lineOf(C1)), await lineOf(C1));
const [e1, ...more] = stored(C1);
t.equal('one event, signed by the maker', [more.length, e1?.pubkey], [0, aHex]);
const strip = (e) => e?.tags.filter((x) => !['published_at', 'alt'].includes(x[0]));
t.equal('its tags', strip(e1), [['d', C1], ['title', 'E2E one'], ['i', `podcast:item:guid:${ITEM}`], ['i', `podcast:guid:${FEED}`],
  ['k', 'podcast:item:guid'], ['k', 'podcast:guid'], ['start', '60.5'], ['end', '90'], ['r', `https://alpha.boostmebitch.com/clip/${C1}`], ['client', 'BoostMeBitch']]);
t.ok('...a date and an alt text, and no content', Number(tag(e1, 'published_at')) > 1.7e9 && /^Podcast clip: E2E one, 1:00 to 1:30 of /.test(tag(e1, 'alt')) && e1.content === '', tag(e1, 'alt'));
const n1 = notes(C1);
t.equal('ONE note, signed by the maker', [n1.length, n1[0]?.pubkey], [1, aHex]);
const landing = (more) => `https://www.boostmebitch.com/?podcast=${FEED}${more}`;
const up1 = uploads.at(-1);
const file1 = `https://blossom.primal.net/${up1?.hash}.mp4`;
t.equal('one upload, before the two events', [uploads.length, signed.filter((k) => [24242, KIND, 1].includes(k))], [1, [24242, KIND, 1]]);
t.equal('its tags: the show and the episode as a boost note names them, one `clip`, the saved clip, the video, and no payment mark', n1[0]?.tags, [
  ['i', `podcast:guid:${FEED}`, landing('')], ['k', 'podcast:guid'], ['i', `podcast:item:guid:${ITEM}`, landing(`&episode=${ITEM}`)], ['k', 'podcast:item:guid'],
  ['clip', '60.5', '29.5'], ['q', `${KIND}:${aHex}:${C1}`], ['k', String(KIND)], ['r', `https://alpha.boostmebitch.com/clip/${C1}`],
  ['imeta', `url ${file1}`, 'm video/mp4', `x ${up1?.hash}`, `size ${up1?.size}`, 'dim 720x720', 'duration 29.5'], ['client', 'BoostMeBitch']]);
t.ok('its text: title, show and episode, times, link, and the file alone on the last line', new RegExp(`^E2E one\\n\\nClip from [^\\n]+: [^\\n]+\\n1:00 to 1:30\\nhttps://alpha\\.boostmebitch\\.com/clip/${C1}\\n\\n${file1}$`).test(n1[0]?.content), n1[0]?.content);
const l1 = await lineOf(C1);
t.ok('it says that the video is in it', /The video is in it\./.test(l1), l1);
t.ok('how many took each, and a line for each relay that said no', /2 relays took the post, 1 relay the saved clip/.test(l1) && /kinds not supported \(the saved clip\)/.test(l1) && (l1.match(/could not connect/g) ?? []).length === 1, l1);
t.equal('nothing went to the OnlyBoosts relay', await page.js(`window.__sent.filter(([u, d]) => u.toLowerCase().includes('onlyboosts') && d.includes('${KIND}')).length`), 0);
t.equal('two signatures', clipKinds(), [KIND, 1]);
await page.js(`${row(C1)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-sent');
const fit = await page.js(`(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  small: [...document.querySelectorAll('[data-my-clips] button, [data-my-clips] label')].map((b) => [b.innerText.trim(), b.getBoundingClientRect()]).filter(([n, r]) => n !== 'Check again' && (r.width < 24 || r.height < 43.5)).map(([n, r]) => n + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)) }))()`);
t.equal('390: no sideways scroll, every control 44 high', fit, { over: 0, small: [] });

console.log('--- 2b. the link alone, and nothing at all ---');
const resultOf = (id, re, ms = 40000) => waitFor(`!${row(id)}?.querySelector('[data-clip-nostr-busy]') && ${re}.test(${row(id)}?.querySelector('[data-clip-nostr]')?.innerText ?? '')`, ms);
const stepIs = (id, s, ms = 20000) => waitFor(`${row(id)}?.querySelector('[data-clip-send-step="${s}"]')`, ms);
const sendOf = (id) => press(`${row(id)}.querySelector('[data-clip-nostr-send]')`);
const linkOf = (id) => press(`${row(id)}.querySelector('[data-clip-nostr-link]')`);
const V = {};
for (const n of ['host', 'server', 'stop', 'line', 'signer', 'again', 'away']) V[n] = await makeClip(`E2E ${n}`, { startSec: 60, endSec: 63 });
V.long = await makeClip('E2E long', { startSec: 60, endSec: 181 });
await openMine(V.long);
await stateIs(V.long, 'none');
const ends = (id) => notes(id)[0]?.content.split('\n').at(-1);
const linkFor = (id) => `https://alpha.boostmebitch.com/clip/${id}`;
let ups = uploads.length;
await sendOf(V.long);
t.ok('a clip of 2:01: a link, and why', await resultOf(V.long, '/It is a link with no video: a video can be 2 minutes long at most\\./'), await lineOf(V.long));
t.equal('...one note, with no file and no upload', [notes(V.long).length, ends(V.long), tag(notes(V.long)[0], 'imeta'), uploads.length - ups], [1, linkFor(V.long), undefined, 0]);
host = 'closed';
await sendOf(V.host);
t.ok('a host that refuses the browser: a link, and why', await resultOf(V.host, '/It is a link with no video: the podcast host did not send the file\\. Some hosts do not let a browser/'), await lineOf(V.host));
t.equal('...one note that ends with the link', [notes(V.host).length, ends(V.host)], [1, linkFor(V.host)]);
host = 'open'; blossom = 'refuse';
await sendOf(V.server);
t.ok('an upload server that refuses: a link, and why', await resultOf(V.server, '/It is a link with no video: the upload server refused it\\./'), await lineOf(V.server));
t.equal('...one note that ends with the link', [notes(V.server).length, ends(V.server)], [1, linkFor(V.server)]);
await page.js(`${row(V.server)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-link-only');
host = 'hang'; blossom = 'ok';
signed.length = 0;
await sendOf(V.stop);
await stepIs(V.stop, 'make');
await press(`${row(V.stop)}.querySelector('[data-clip-send-stop]')`);
t.ok('STOP while the video is made: nothing was posted, with both presses', await resultOf(V.stop, '/Stopped\\. Nothing was posted\\./', 5000) && await page.js(`!!${row(V.stop)}.querySelector('[data-clip-nostr-send]') && !!${row(V.stop)}.querySelector('[data-clip-nostr-link]')`), await lineOf(V.stop));
await page.js(`${row(V.stop)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-stopped');
await wait(1500);
t.equal('...nothing signed, nothing on a relay', [signed.filter((k) => [24242, KIND, 1].includes(k)), stored(V.stop).length, notes(V.stop).length], [[], 0, 0]);
await linkOf(V.stop);
t.ok('POST THE LINK ONLY posts it, with no video made', await bothSent(V.stop) && ends(V.stop) === linkFor(V.stop) && !signed.includes(24242), await lineOf(V.stop));
host = 'open'; blossom = 'hang';
signed.length = 0;
await sendOf(V.line);
await stepIs(V.line, 'upload');
await press(`${row(V.line)}.querySelector('[data-clip-send-stop]')`);
t.ok('STOP in the upload: nothing was posted', await resultOf(V.line, '/Stopped\\. Nothing was posted\\./', 5000), await lineOf(V.line));
await wait(1000);
t.equal('...no event', [clipKinds(), stored(V.line).length, notes(V.line).length], [[], 0, 0]);
// A line that breaks can be back in a minute, and a note is for good: nothing goes out by itself.
blossom = 'cut';
await sendOf(V.line);
t.ok('the connection breaks in the upload: nothing was posted, and both presses are there', await resultOf(V.line, '/Not sent\\. The connection was lost\\. Nothing was posted\\. Try again, or post the link only\\./') && await page.js(`!!${row(V.line)}.querySelector('[data-clip-nostr-send]') && !!${row(V.line)}.querySelector('[data-clip-nostr-link]')`), await lineOf(V.line));
t.equal('...no event', [clipKinds(), stored(V.line).length, notes(V.line).length], [[], 0, 0]);
// Hidden in another tab while the video is made: the file must not go to a public server.
host = 'held'; blossom = 'ok';
await sendOf(V.away);
for (let i = 0; i < 100 && !held.length; i++) await wait(100);
await call(A, 'PUT', `/api/clips/${V.away}`, { hideName: true });
ups = uploads.length;
hostNow();
t.ok('a clip that is hidden while its video is made: not sent', await resultOf(V.away, '/Your name is hidden on this clip\\./'), await lineOf(V.away));
t.equal('...no upload, no signature, no event', [uploads.length - ups, clipKinds(), stored(V.away).length, notes(V.away).length], [0, [], 0, 0]);
await call(A, 'PUT', `/api/clips/${V.away}`, { hideName: false });
// The last moment: the server has the file, and is asked whether it shows it.
blossom = 'late';
await sendOf(V.line);
for (let i = 0; i < 200 && !asking.length; i++) await wait(100);
await page.js(`${row(V.line)}.querySelector('[data-clip-send-stop]').focus(), 1`); // as a press or a keyboard gives it
await press(`${row(V.line)}.querySelector('[data-clip-send-stop]')`);
t.ok('STOP while the server is asked for the file: at once, and the file can be there', await resultOf(V.line, '/Stopped\\. Nothing was posted\\. The video can be on the upload server already\\./', 2000), await lineOf(V.line));
t.ok('...the focus stays in the row', await page.js(`${row(V.line)}.contains(document.activeElement)`));
serveNow();
await wait(1500);
t.equal('...and nothing goes out when it answers', [clipKinds(), stored(V.line).length, notes(V.line).length], [[], 0, 0]);
signerRefuses = [24242];
await sendOf(V.signer);
t.ok('the signer does not sign the upload: nothing was posted', await resultOf(V.signer, '/Not sent\\. Your signer did not sign the upload\\./'), await lineOf(V.signer));
t.equal('...no event, and the link is a press of its own', [clipKinds(), stored(V.signer).length, notes(V.signer).length, await page.js(`!!${row(V.signer)}.querySelector('[data-clip-nostr-link]')`)], [[], 0, 0, true]);
signerRefuses = [1];
ups = uploads.length;
await sendOf(V.again);
t.ok('the signer signs all but the note', await resultOf(V.again, '/not posted under the episode\\. Your signer did not sign/'), await lineOf(V.again));
signerRefuses = [];
await press(`${row(V.again)}.querySelector('[data-clip-nostr-post]')`);
t.ok('...POST IT then posts the note with the video', await noteIs(V.again, 'there', 30000) && /\.mp4$/.test(ends(V.again)), await lineOf(V.again));
t.equal('...and the video went up once', uploads.length - ups, 1);
host = 'closed'; // the parts below are about the events: a link is enough, and quick

console.log('--- 3. the state is read from the relays ---');
signed.length = 0;
await signIn();
await openMine(C1);
t.ok('after a reload with an empty storage: still on Nostr, posted', await bothSent(C1), await lineOf(C1));
const put = await call(A, 'PUT', `/api/clips/${C1}`, { patch: { startSec: 61, endSec: 90, title: 'E2E one, new', visibility: 'public', ownerName: 'E2E Maker' } });
t.equal('the clip changes on the site', put.status, 200);
await openMine(C1);
t.ok('...the row says "changed since"', await stateIs(C1, 'changed') && /changed since/.test(await lineOf(C1)), await lineOf(C1));
await page.js(`${row(C1)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-changed');
signed.length = 0;
await press(`${row(C1)}.querySelector('[data-clip-nostr-send]')`);
t.ok('SEND AGAIN: on Nostr', await stateIs(C1, 'saved', 30000), await lineOf(C1));
const e2 = stored(C1);
t.ok('...ONE event at the address, later, with the new times', e2.length === 1 && e2[0].created_at > e1.created_at && tag(e2[0], 'start') === '61' && tag(e2[0], 'title') === 'E2E one, new');
t.equal('...and NO second note: one signature, the first note as it was', [clipKinds(), notes(C1).map((e) => e.id)], [[KIND], [n1[0].id]]);

console.log('--- 4. a relay that does not answer ---');
silent = true;
await openMine(C2);
t.ok('"could not be checked", never "not on Nostr"', await stateIs(C2, 'unknown', 30000) && !/Not on Nostr/.test(await lineOf(C2)), await lineOf(C2));
await page.js(`${row(C2)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-unknown');
const C8 = await makeClip('E2E eight');
await openMine(C8);
await stateIs(C8, 'unknown', 30000);
signed.length = 0;
await press(`${row(C8)}.querySelector('[data-clip-nostr-send]')`);
t.ok('a send then saves the clip and posts no note, and says why', await waitFor(`/saved on Nostr\\. It was not posted this time: a relay did not answer, and the post can be out already/.test(${row(C8)}?.innerText ?? '')`, 40000), await lineOf(C8));
t.equal('...one signature, no note', [clipKinds(), notes(C8).length], [[KIND], 0]);
silent = false;
t.ok('Check again', await waitFor(`document.querySelector('[data-clip-nostr-check]')`, 30000) && await press(`document.querySelector('[data-clip-nostr-check]')`));
t.ok('...when every relay answers: "not posted under the episode", with POST IT', await noteIs(C8, 'none', 30000) && await stateIs(C8, 'saved') && /Saved on Nostr, not posted under the episode/.test(await lineOf(C8)), await lineOf(C8));
t.ok('...and what the earlier press said is gone', !/this time|later/.test(await lineOf(C8)), await lineOf(C8));
await page.js(`${row(C8)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-not-posted');
signed.length = 0;
await press(`${row(C8)}.querySelector('[data-clip-nostr-post]')`);
t.ok('POST IT posts the note only', await noteIs(C8, 'there', 30000) && JSON.stringify(clipKinds()) === '[1]' && notes(C8).length === 1, await lineOf(C8));
t.ok('...and the other clips read as they are', await stateIs(C2, 'none') && await stateIs(C1, 'saved'));

console.log('--- 4b. one of the two ---');
const C9 = await makeClip('E2E nine');
await openMine(C9);
await stateIs(C9, 'none');
signerRefuses = [1];
signed.length = 0;
await press(`${row(C9)}.querySelector('[data-clip-nostr-send]')`);
t.ok('the signer signs the clip and not the note: said in words', await waitFor(`/saved on Nostr, but not posted under the episode\\. Your signer did not sign/.test(${row(C9)}?.innerText ?? '')`, 30000), await lineOf(C9));
signerRefuses = [];
await press(`${row(C9)}.querySelector('[data-clip-nostr-post]')`);
t.ok('...the next press sends only the missing one', await noteIs(C9, 'there', 30000) && JSON.stringify(clipKinds()) === `[${KIND},1]` && notes(C9).length === 1, await lineOf(C9));
const other = finalizeEvent({ kind: 5, created_at: Math.floor(Date.now() / 1000), content: '', tags: [['e', notes(C9)[0].id]] }, A);
good.events.set(other.id, other); picky.events.set(other.id, other);
await openMine(C9);
t.ok('a note that the maker deleted in another app reads as not posted', await stateIs(C9, 'saved') && await noteIs(C9, 'none'), await lineOf(C9));

console.log('--- 5. Hide name ---');
signed.length = 0;
await press(`${row(C2)}.querySelector('[data-my-clip-hide-name]')`);
t.ok('a clip that was never sent hides', await waitFor(`${row(C2)}?.querySelector('[data-my-clip-hidden]')`));
await waitFor(`!document.querySelector('[data-clip-nostr-busy]')`);
await wait(6000);
t.equal('...and NOTHING about it was signed for Nostr', clipKinds(), []);
t.equal('...or sent', [stored(C2).length, deletes(C2).length, notes(C2).length], [0, 0, 0]);
await press(`${row(C1)}.querySelector('[data-my-clip-hide-name]')`);
t.ok('a sent clip hides, and its copy is removed', await waitFor(`/Removed from Nostr/.test(${row(C1)}?.innerText ?? '')`, 30000), await page.js(`${row(C1)}?.innerText ?? ''`));
t.equal('...a tombstone and then a kind 5', clipKinds(), [KIND, 5]);
const tomb = stored(C1)[0];
t.ok('...the tombstone has no episode, times or link', tag(tomb, 'deleted') === '1' && !tomb.tags.some((x) => ['i', 'start', 'end', 'r'].includes(x[0])));
t.ok('...the kind 5 is not older', deletes(C1)[0]?.created_at >= tomb.created_at);
t.equal('...and it names the clip and its note', [deletes(C1)[0]?.tags.slice(0, 4), notes(C1).length], [[['a', `${KIND}:${aHex}:${C1}`], ['e', n1[0].id], ['k', String(KIND)], ['k', '1']], 0]);
await page.js(`${row(C1)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-hidden-removed');
signed.length = 0;
await call(A, 'PUT', `/api/clips/${C4}`, { hideName: true }); // another tab
await press(`${row(C4)}.querySelector('[data-clip-nostr-send]')`);
t.ok('a clip hidden in another tab is not sent by a press here', await waitFor(`/Your name is hidden on this clip/.test(${row(C4)}?.innerText ?? '')`), await lineOf(C4));
t.equal('...and nothing was signed', clipKinds(), []);
await call(A, 'PUT', `/api/clips/${C4}`, { hideName: false });

console.log('--- 6. DELETE ---');
await openMine(C4);
await stateIs(C4, 'none');
await press(`${row(C4)}.querySelector('[data-clip-nostr-send]')`);
t.ok('a title with a "?" goes out too', await stateIs(C4, 'saved', 30000) && tag(stored(C4)[0], 'title') === 'E2E four?');
signerRefuses = [KIND, 1, 5];
await press(`${row(C4)}.querySelector('[data-my-clip-delete]')`);
await waitFor(`[...document.querySelectorAll('[role=dialog] button')].some((b) => /Delete clip/i.test(b.textContent))`);
t.ok('the question says that it goes from Nostr too', /removed from Nostr/.test(await page.js(`document.querySelector('[role=dialog]')?.innerText ?? ''`)));
await page.js(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /Delete clip/i.test(b.textContent)).click(), 1`);
const leftRow = `document.querySelector('[data-clip-nostr-left-id="${C4}"]')`;
t.ok('the signer says no: the clip is under "Deleted here, still on Nostr"', await waitFor(`/did not sign/.test(${leftRow}?.innerText ?? '')`, 30000), await page.js(`${leftRow}?.innerText ?? ''`));
await openMine();
t.ok('...also after a reload', await waitFor(leftRow, 30000) && (await page.js(`${leftRow}.innerText`)).includes('E2E four?'));
await page.js(`${leftRow}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-left');
signerRefuses = [];
await press(`${leftRow}.querySelector('[data-clip-nostr-remove]')`);
t.ok('REMOVE FROM NOSTR there finishes it', await waitFor(`!${leftRow} && /Removed from Nostr/.test(document.querySelector('[data-my-clips]').innerText)`, 30000));
t.ok('...with a tombstone and a kind 5', tag(stored(C4)[0], 'deleted') === '1' && deletes(C4).length === 1 && notes(C4).length === 0);

console.log('--- 6b. while the signer is open ---');
const C6 = await makeClip('E2E six');
const C7 = await makeClip('E2E seven');
await openMine(C7);
await stateIs(C7, 'none');
await press(`${row(C7)}.querySelector('[data-clip-nostr-send]')`);
await stateIs(C7, 'saved', 30000);
holdSigner();
await press(`${row(C6)}.querySelector('[data-clip-nostr-send]')`);
t.ok('the signer has the send of six', await atSigner());
await call(A, 'PUT', `/api/clips/${C6}`, { hideName: true }); // another tab, while the signer is open
await press(`${row(C7)}.querySelector('[data-my-clip-delete]')`);
await waitFor(`[...document.querySelectorAll('[role=dialog] button')].some((b) => /Delete clip/i.test(b.textContent))`);
await page.js(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /Delete clip/i.test(b.textContent)).click(), 1`);
t.ok('seven is deleted on the site at once', await waitFor(`!${row(C7)}`, 15000));
release();
t.ok('six, hidden while the signer was open, is NOT sent', await waitFor(`/Your name is hidden on this clip/.test(${row(C6)}?.innerText ?? '')`, 30000), await page.js(`${row(C6)}?.innerText ?? ''`));
t.equal('...no event of six is on the relay', [stored(C6).length, notes(C6).length], [0, 0]);
t.ok('the removal of seven waited for it, and then ran', await waitFor(`/Removed from Nostr/.test(document.querySelector('[data-my-clips]').innerText)`, 30000));
t.ok('...a tombstone and a kind 5 for seven', tag(stored(C7)[0], 'deleted') === '1' && deletes(C7).length === 1 && notes(C7).length === 0);
await call(A, 'PUT', `/api/clips/${C6}`, { hideName: false });
await openMine(C6);
await stateIs(C6, 'none');
holdSigner(1);
await press(`${row(C6)}.querySelector('[data-clip-nostr-send]')`);
t.ok('the signer has the NOTE of six, and its saved clip is out', await atSigner() && tag(stored(C6)[0], 'title') === 'E2E six');
await call(A, 'PUT', `/api/clips/${C6}`, { hideName: true }); // another tab
release();
t.ok('...hidden in that time: the clip that was out is removed', await waitFor(`/Removed from Nostr/.test(${row(C6)}?.innerText ?? '')`, 30000), await page.js(`${row(C6)}?.innerText ?? ''`));
t.ok('...and no note was posted', tag(stored(C6)[0], 'deleted') === '1' && notes(C6).length === 0);
await call(A, 'PUT', `/api/clips/${C6}`, { hideName: false });

// "Hide name" waits behind a send at the signer, and the person goes to another page.
const C10 = await makeClip('E2E ten');
const C11 = await makeClip('E2E eleven');
await openMine(C10);
await stateIs(C10, 'none');
await press(`${row(C10)}.querySelector('[data-clip-nostr-send]')`);
t.ok('ten is out', await bothSent(C10) && notes(C10).length === 1);
holdSigner();
await press(`${row(C11)}.querySelector('[data-clip-nostr-send]')`);
t.ok('the signer has the send of eleven', await atSigner());
await press(`${row(C10)}.querySelector('input[type=checkbox]')`);
await waitFor(`${row(C10)}.querySelector('input[type=checkbox]').checked && /name hidden/.test(${row(C10)}.innerText)`, 15000);
t.ok('...the page is left with no reload', await page.js(`(() => { window.__stayed = 1; const a = document.querySelector('a[href="/live"]'); a?.click(); return !!a; })()`) && await waitFor(`!document.querySelector('[data-my-clips]') && window.__stayed === 1`, 20000));
release();
for (let i = 0; i < 200 && !(notes(C10).length === 0 && notes(C11).length === 1); i++) await wait(100);
t.equal('...ten is removed all the same, and eleven is out', [tag(stored(C10)[0], 'deleted'), notes(C10).length, stored(C11).length, notes(C11).length], ['1', 0, 1, 1]);

console.log('--- 7. no relay takes it ---');
const C5 = await makeClip('E2E five');
refuseKinds = [KIND, 1];
await openMine(C5);
await stateIs(C5, 'none');
await press(`${row(C5)}.querySelector('[data-clip-nostr-send]')`);
t.ok('"Not sent", with each relay\'s words', await waitFor(`/Not sent\\. No relay took it/.test(${row(C5)}?.innerText ?? '')`, 30000)
  && /no more clips today/.test(await lineOf(C5)) && /kinds not supported/.test(await lineOf(C5)), await lineOf(C5));
t.ok('...and SEND TO NOSTR is there again', await page.js(`!!${row(C5)}.querySelector('[data-clip-nostr-send]:not([disabled])')`));
await page.js(`${row(C5)}.scrollIntoView({ block: 'center' }), 1`);
await shotBoth('my-clips-refused');
refuseKinds = [KIND];
await press(`${row(C5)}.querySelector('[data-clip-nostr-send]')`);
t.ok('relays that take only the note: said in words', await waitFor(`/Posted under the episode, but no relay took the saved clip/.test(${row(C5)}?.innerText ?? '')`, 30000), await lineOf(C5));
refuseKinds = [];
signed.length = 0;
await press(`${row(C5)}.querySelector('[data-clip-nostr-send]')`);
t.ok('...SEND AGAIN sends only the saved clip', await bothSent(C5) && JSON.stringify(clipKinds()) === `[${KIND}]` && notes(C5).length === 1, await lineOf(C5));

console.log('--- 8. the clip sheet ---');
await page.send('Network.setExtraHTTPHeaders', { headers: {} });
const openSheet = async () => {
  await page.send('Page.navigate', { url: `${APP}/?podcast=${FEED}&episode=${ITEM}` });
  const playBtn = `[...document.querySelectorAll('button')].find(b => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
  if (!(await waitFor(playBtn, 45000))) return false;
  await page.js(`(${playBtn}).click(), 1`);
  await waitFor(`(() => { const a = document.querySelector('audio'); return a && a.readyState >= 2; })()`, 30000);
  await page.js(`(() => { document.querySelector('audio').currentTime = 300; return 1; })()`);
  await wait(1200);
  await page.js(`document.querySelector(${JSON.stringify(MINI_BAR)}).click(), 1`);
  const moreBtn = `document.querySelector('button[aria-label="More actions for this episode"]')`;
  if (!(await waitFor(moreBtn, 10000))) return false;
  await page.js(`${moreBtn}.click(), 1`);
  if (!(await waitFor(`document.querySelector('[data-clip-tile]')`, 5000))) return false;
  await page.js(`document.querySelector('[data-clip-tile]').click(), 1`);
  return waitFor(`document.querySelector('[data-clip-sheet]')`, 5000);
};
const box = `document.querySelector('[data-clip-to-nostr]')`;
/** The site takes 6 saves a minute from one address. */
const saves = [];
const saveSheet = async (title) => {
  if (saves.length >= 6) await wait(Math.max(0, saves.at(-6) + 61_000 - Date.now()));
  saves.push(Date.now());
  await page.js(`(() => { const i = document.querySelector('[data-clip-title]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(title)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await page.js(`document.querySelector('[data-clip-save]').click(), 1`);
  const ok = await waitFor(`document.querySelector('[data-clip-saved], [data-clip-error]')`, 30000) && await page.js(`!!document.querySelector('[data-clip-saved]')`);
  if (!ok) console.log(`not saved: ${await page.js(`document.querySelector('[data-clip-error]')?.innerText ?? 'no answer'`)}`);
  const id = (await page.js(`document.querySelector('[data-clip-url]')?.innerText ?? ''`)).split('/clip/')[1]?.trim();
  if (id) made.push(id);
  return ok ? id : null;
};
await signIn();
t.ok('the sheet opens', await openSheet());
t.ok('"Post to Nostr" is there and off, and says what a yes is for', await page.js(`!!${box} && ${box}.checked === false && /Post to Nostr/.test(${box}.closest('label').innerText)
  && /Uploads a ~\\d+ MB video to a public server, in your name\\. A delete can leave copies/.test(document.querySelector('[data-clip-to-nostr-hint]')?.innerText ?? '')`));
await shotBoth('sheet-checkbox-off');
signed.length = 0;
const S1 = await saveSheet('E2E sheet off');
t.ok('SAVE with it off saves the clip', !!S1);
await wait(2000);
t.equal('...and signs and sends no clip event', [clipKinds().length, stored(S1).length, notes(S1).length], [0, 0, 0]);
t.ok('...the saved view offers SEND TO NOSTR', await page.js(`!!document.querySelector('[data-clip-saved] [data-clip-nostr-send]')`));
t.ok('...and says there that a press posts it in public', await page.js(`/Uploads a ~\\d+ MB video to a public server, in your name/.test(document.querySelector('[data-clip-saved]')?.innerText ?? '')`));
await shotBoth('sheet-saved-not-sent');
const SEND = `document.querySelector('[data-clip-saved] [data-clip-nostr-send]')`;
host = 'hang';
await press(`document.querySelector('[data-clip-saved] [data-clip-save-video]')`);
await waitFor(`document.querySelector('[data-clip-saved] [data-save-make]')`, 5000);
await press(`document.querySelector('[data-clip-saved] [data-save-make]')`);
t.ok('...while SAVE VIDEO makes a video, SEND TO NOSTR waits and says so', await waitFor(`${SEND}?.disabled && /SAVE VIDEO makes a video now/.test(document.querySelector('[data-clip-post-hint]')?.innerText)`, 5000));
await shotBoth('sheet-saved-send-waits');
await press(`[...document.querySelectorAll('[data-clip-saved] [data-save-video] button')].find((b) => b.innerText.trim() === 'STOP')`);
t.ok('...and works again after STOP', await waitFor(`${SEND} && !${SEND}.disabled`, 5000));
host = 'open';

await openSheet();
t.equal('the next sheet is still off', await page.js(`${box}.checked`), false);
await page.js(`${box}.click(), 1`);
t.ok('it can be checked', await waitFor(`${box}.checked === true`));
await shotBoth('sheet-checkbox-on');
// This is the tallest form there is. The smallest iPhone in Safari with its bars shows it whole.
await page.send('Emulation.setDeviceMetricsOverride', { ...PHONE, width: 375, height: 550 });
await wait(400);
t.ok('375 x 550: the form with the Nostr words has the whole player with no scroll', await page.js(`(() => { const c = document.querySelector('[data-clip-sheet]'); return c.querySelector('footer').getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 1 && c.scrollHeight <= c.clientHeight; })()`));
await page.send('Emulation.setDeviceMetricsOverride', PHONE);
await wait(300);
host = 'open';
const S2 = await saveSheet('E2E sheet on');
t.ok('SAVE with it on: the saved view shows the work on the video', await waitFor(`document.querySelector('[data-clip-saved] [data-clip-send-step]')`, 10000));
await shotBoth('sheet-saved-making');
t.ok('...then it says that the clip is on Nostr', await waitFor(`document.querySelector('[data-clip-saved] [data-clip-nostr="saved"][data-clip-note="there"]')`, 30000));
t.ok('...and it is, with one note that has the video', tag(stored(S2)[0], 'title') === 'E2E sheet on' && notes(S2).length === 1 && /\.mp4$/.test(notes(S2)[0].content), notes(S2)[0]?.content);
await shotBoth('sheet-saved-sent');
t.ok('...on a line of its own height, with "See all my clips" in view under it', await page.js(`document.querySelector('[data-clip-saved] [data-clip-nostr]').offsetHeight < 200 && document.querySelector('[data-clip-mine]').getBoundingClientRect().bottom < innerHeight`), await page.js(`document.querySelector('[data-clip-saved] [data-clip-nostr]').offsetHeight + ' px'`));
host = 'hang'; // a second making would never end
await press(`document.querySelector('[data-clip-saved] [data-clip-save-video]')`);
await waitFor(`document.querySelector('[data-clip-saved] [data-save-make]:not(:disabled)')`, 5000);
await press(`document.querySelector('[data-clip-saved] [data-save-make]')`);
t.ok('SAVE VIDEO there has the video of the post at once: it is not made twice', await waitFor(`document.querySelector('[data-clip-saved] [data-save-result] video')`, 4000), await page.js(`document.querySelector('[data-clip-saved] [data-save-video]')?.innerText ?? ''`));

// Closed while the video is made: the sheet asks, and a yes leaves nothing on Nostr.
await openSheet();
host = 'hang';
const S6 = await saveSheet('E2E closed too soon');
await waitFor(`document.querySelector('[data-clip-saved] [data-clip-send-step=make]')`, 10000);
await press(`document.querySelector('[data-clip-saved] [data-clip-save-video]')`);
t.ok('...SAVE VIDEO waits for it, and says so', await waitFor(`document.querySelector('[data-clip-saved] [data-save-make]:disabled') && document.querySelector('[data-save-wait]')`, 5000));
const dialogBtn = (label) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim().toLowerCase() === '${label}')`;
await press(`document.querySelector('[data-clip-done]')`);
t.ok('DONE while the video is made asks first', await waitFor(dialogBtn('stop the post'), 5000));
await press(dialogBtn('keep it going'));
t.ok('..."Keep it going" keeps the sheet and the work', await waitFor(`!${dialogBtn('stop the post')} && document.querySelector('[data-clip-saved] [data-clip-send-step=make]')`, 5000));
await press(`document.querySelector('[data-clip-done]')`);
await waitFor(dialogBtn('stop the post'), 5000);
await press(dialogBtn('stop the post'));
t.ok('..."Stop the post" closes it', await waitFor(`!document.querySelector('[data-clip-sheet]')`, 5000));
host = 'closed';
await wait(2500);
t.equal('...and nothing is on Nostr', [stored(S6).length, notes(S6).length], [0, 0]);

// The work goes on behind the question. A yes that comes too late must not say that nothing is out.
const uploadHeld = async (title) => {
  await openSheet();
  host = 'open'; blossom = 'late';
  const id = await saveSheet(title);
  for (let i = 0; i < 300 && !asking.length; i++) await wait(100);
  return id;
};
const S7 = await uploadHeld('E2E asked too late');
await page.js('history.back(), 1');
await wait(600);
t.ok('the phone\'s Back in that time changes nothing', await page.js(`!!document.querySelector('[data-clip-saved] [data-clip-send-stop]') && !${dialogBtn('stop the post')}`));
await press(`document.querySelector('[data-clip-done]')`);
await waitFor(dialogBtn('stop the post'), 5000);
serveNow();
for (let i = 0; i < 150 && !notes(S7).length; i++) await wait(100);
await waitFor(`document.querySelector('[data-clip-saved] [data-clip-nostr-result=ok]')`, 10000);
await press(dialogBtn('stop the post'));
await wait(600);
t.ok('the post went out behind the question: "Stop the post" keeps the sheet, which says so', notes(S7).length === 1 && await page.js(`/Posted\\./.test(document.querySelector('[data-clip-saved] [data-clip-nostr-result]')?.innerText ?? '')`), await page.js(`document.querySelector('[data-clip-saved]')?.innerText ?? 'closed'`));
await press(`document.querySelector('[data-clip-done]')`);
t.ok('...and DONE then closes it', await waitFor(`!document.querySelector('[data-clip-sheet]')`, 5000));

const S8 = await uploadHeld('E2E asked at the signer');
await press(`document.querySelector('[data-clip-done]')`);
await waitFor(dialogBtn('stop the post'), 5000);
holdSigner();
serveNow();
t.ok('the signer has the saved clip behind the question', await atSigner());
await press(dialogBtn('stop the post'));
await wait(600);
t.ok('..."Stop the post" keeps the sheet', await page.js(`!!document.querySelector('[data-clip-saved]')`));
release();
t.ok('...and what the signer signs after it goes nowhere', await waitFor(`/Stopped\\. Nothing was posted\\. The video is on the upload server already\\./.test(document.querySelector('[data-clip-saved] [data-clip-nostr-result]')?.innerText ?? '')`, 10000), await page.js(`document.querySelector('[data-clip-saved]')?.innerText ?? 'closed'`));
t.equal('...no event', [stored(S8).length, notes(S8).length], [0, 0]);
host = 'closed';

// The signer holds the note, and the person goes to My clips and presses there: one note.
await openSheet();
holdSigner(1);
const S5 = await saveSheet('E2E held, then My clips');
for (let i = 0; i < 100 && !waitingAtSigner; i++) await wait(100);
t.ok('the signer holds the note, and My clips opens from the saved view', waitingAtSigner === 1 && await page.js(`(() => { const a = document.querySelector('[data-clip-saved] a[href^="/podcasts/clips"]'); a?.click(); return !!a; })()`)
  && await waitFor(row(S5), 45000));
const again = `[...(${row(S5)}?.querySelectorAll('[data-clip-nostr-post], [data-clip-nostr-send]') ?? [])].find((b) => !b.disabled)`;
t.ok('...a press there is taken', await waitFor(again, 30000) && await press(again));
await wait(1500);
release();
t.ok('...and there is ONE note', await noteIs(S5, 'there', 40000) && notes(S5).length === 1, `${notes(S5).length} notes; ${await lineOf(S5)}`);

await openSheet();
t.equal('after a reload it is still checked', await page.js(`${box}.checked`), true);
await page.js(`document.querySelector('[data-clip-hide-name]').click(), 1`);
t.ok('"Hide my name" turns it off and locks it', await waitFor(`${box}.checked === false && ${box}.disabled`));
await shotBoth('sheet-hidden-name');
signed.length = 0;
const S3 = await saveSheet('E2E sheet hidden');
await wait(2000);
t.equal('...a clip with a hidden name is not sent', [!!S3, clipKinds().length, stored(S3).length, notes(S3).length], [true, 0, 0, 0]);
t.ok('...and its saved view has no Nostr line', await page.js(`!document.querySelector('[data-clip-saved] [data-clip-nostr]')`));
await openSheet();
t.equal('the choice itself stayed', await page.js(`${box}.checked`), true);
await page.js(`${box}.click(), 1`);
await openSheet();
t.equal('unchecked, it stays unchecked', await page.js(`${box}.checked`), false);

console.log('--- 9. "Nostr settings" ---');
const KEY = JSON.stringify(`bmb:nostr_send:clipvideos:${aNpub}`);
const OLD_KEYS = JSON.stringify([`bmb:nostr_send:clipposts:${aNpub}`, `bmb:nostr_send:clips:${aNpub}`, `bmb:clip_nostr:${aNpub}`]);
const SWITCH = `document.querySelector('[data-menu-screen=posting] [data-nostr-send="clipvideos"]')`;
const openPosting = async () => {
  await page.send('Page.navigate', { url: `${APP}/` }); // the home page has the header; /privacy has none
  const trigger = `document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`;
  if (!(await waitFor(trigger, 20000))) return false;
  await page.js(`${trigger}.click(), 1`);
  if (!(await waitFor(`document.querySelector('[data-menu-row="posting"]')`, 5000))) return false;
  await page.js(`document.querySelector('[data-menu-row="posting"]').click(), 1`);
  return waitFor(SWITCH, 5000);
};
// A yes to a link, and one from when the box sent saved data that no follower saw.
await page.js(`(() => { localStorage.removeItem(${KEY}); for (const k of ${OLD_KEYS}) localStorage.setItem(k, '1'); return 1; })()`);
t.ok('the menu has a Clips switch', await openPosting());
t.equal('...off: an old yes was not a yes to a video', await page.js(`${SWITCH}.getAttribute('aria-checked')`), 'false');
t.ok('...and it says what on would do', await page.js(`/posts the clip on Nostr, as a link and a video\\. Your device uploads the video to a public server/.test(${SWITCH}.innerText)`));
t.ok('the sheet has it off too', await openSheet() && await page.js(`${box}.checked === false`));
signed.length = 0;
const S4 = await saveSheet('E2E old yes');
await wait(2000);
t.equal('...and SAVE signs and sends nothing', [!!S4, clipKinds().length, notes(S4).length], [true, 0, 0]);
await openPosting();
await page.js(`${SWITCH}.click(), 1`);
t.ok('the switch turns it on', await waitFor(`${SWITCH}.getAttribute('aria-checked') === 'true'`));
await page.js(`${SWITCH}.click(), 1`);
t.ok('...and off', await waitFor(`${SWITCH}.getAttribute('aria-checked') === 'false'`) && await page.js(`localStorage.getItem(${KEY}) === '0'`));
await openSheet();
t.equal('the sheet shows it off', await page.js(`${box}.checked`), false);
await page.js(`${box}.click(), 1`);
t.ok('checked in the sheet', await waitFor(`${box}.checked === true`));
await openPosting();
await shotBoth('settings-clips');
t.equal('...the menu switch shows it on', await page.js(`${SWITCH}.getAttribute('aria-checked')`), 'true');
t.ok('...and says what it sends', await page.js(`/posts the clip under the episode, with your Nostr name/.test(${SWITCH}.innerText)`));
t.ok('...with the scissors icon, never the ✂ text glyph', await page.js(`!!${SWITCH}.querySelector('svg') && !${SWITCH}.innerText.includes('✂')`));
await shotBoth('posting-clips-on');
await page.js(`${SWITCH}.click(), 1`);
await waitFor(`${SWITCH}.getAttribute('aria-checked') === 'false'`);

await page.send('Page.navigate', { url: `${APP}/privacy` });
await waitFor(`document.readyState === 'complete'`);
await page.js(`(() => { localStorage.clear(); indexedDB.deleteDatabase('bmb-guest'); return 1; })()`);
t.ok('a guest\'s sheet opens', await openSheet());
t.ok('...with no such checkbox', await page.js(`!${box}`));

t.equal('no page exception', exceptions, []);
t.ok('every clip event on the relay is the maker\'s', [...good.events.values()].filter((e) => e.kind === KIND).every((e) => e.pubkey === aHex));
for (const id of made) await call(A, 'DELETE', `/api/clips/${id}`).catch(() => {});
good.kill(); picky.kill(); files.closeAllConnections(); files.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
