// End-to-end for A RELAY THAT IS DOWN during a remote-signer sign-in, both
// ways round, against nothing but this machine.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4040      # in another terminal
//   APP_URL=http://127.0.0.1:4040 npm run e2e:bunkerrelays
//   SHOT_DIR=<folder> … writes a picture of the message at 390x844
//
// WHY (#1042, Chad, 2026-12-24). He scanned his Bunker46's code on an iPhone and
// the sheet said "bunker connect failed". The link's one relay, offchain.pub, was
// down. The same relay is one of the two that this app's own pairing code names,
// and Clave connects to EVERY relay in that code before it answers.
//
// The page dials the real addresses; a script in it opens each one on a stand-in
// here instead: a relay that works, a server that takes the connection and never
// answers (a hung host), a host that resets each connection, or a relay that refuses each event.
//
// What it pins, side by side in ONE browser, each part with storage of its own (seven
// browsers started at once: one came up with no page, and the run hung for good):
//   A. A pasted link. No relay answers → the message names them, soon, with no
//      secret in it, and the log has a line. One of two is down → signed in, with
//      no wait. `Promise.any` rejects with an empty message here, as in WebKit.
//   B. The iPhone's Clave row. The other relay is down → the code names Clave's
//      relay alone, and a signer that waits for every relay, as Clave does, signs
//      in at once. Both up → both names. Clave's own relay is never left out.
//   C. Never two sockets to one host at a time (WebKit 302561), also when the
//      person goes on to paste a link before the pairing is ready; and closing
//      the sheet closes the pairing's sockets.
//
// NOTHING REACHES A PUBLIC RELAY: the fence of cdp.mjs, and each key is made for
// the run.

import { connect, createServer } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://localhost:3000';
const SHOTS = process.env.SHOT_DIR;
await requireApp(APP, `Nothing is serving ${APP}. Build, then: npm run e2e:server -- start -p 4040`);

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const OTHER = 'wss://offchain.pub';
const CLAVE = 'wss://relay.powr.build';

// ---- the stand-ins ---------------------------------------------------------------
const up = async (opts = {}) => `ws://127.0.0.1:${await createRelay({ port: 0, log: null, ...opts }).ready}`;
/** Takes the connection and never says a word: a host that hangs. */
async function hung() {
  const server = createServer((socket) => { socket.on('error', () => {}); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `ws://127.0.0.1:${server.address().port}`;
}
/** A relay that works, `ms` late on each connection. */
async function slow(ms) {
  const port = Number(new URL(await up()).port);
  const server = createServer((socket) => {
    socket.on('error', () => {});
    setTimeout(() => {
      const to = connect(port, '127.0.0.1');
      to.on('error', () => socket.destroy());
      socket.on('close', () => to.destroy());
      socket.pipe(to).pipe(socket);
    }, ms);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `ws://127.0.0.1:${server.address().port}`;
}
/** A host that refuses. It keeps its port: a port freed here went to the next stand-in. */
async function gone() {
  const server = createServer((socket) => { socket.on('error', () => {}); socket.resetAndDestroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `ws://127.0.0.1:${server.address().port}`;
}

/** Dial a stand-in as a signer app does; null when it gave no answer in 10 s. */
const dial = (url) => new Promise((done) => {
  const ws = new WebSocket(url);
  const timer = setTimeout(() => { try { ws.close(); } catch { /* gone */ } done(null); }, 10_000);
  ws.addEventListener('open', () => { clearTimeout(timer); done(ws); });
  ws.addEventListener('error', () => { clearTimeout(timer); done(null); });
});

/** A signer on the sockets it is given. `me.seen` lists each request's method. */
function signer(sockets) {
  const [userSk, sk] = [generateSecretKey(), generateSecretKey()];
  const pk = getPublicKey(sk);
  const me = { pk, userPk: getPublicKey(userSk), seen: [], ids: new Set() };
  const say = (to, obj) => {
    const content = nip44.v2.encrypt(JSON.stringify(obj), nip44.v2.utils.getConversationKey(sk, to));
    const event = finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', to]], content }, sk);
    for (const ws of sockets) ws.send(JSON.stringify(['EVENT', event]));
  };
  for (const ws of sockets) {
    ws.addEventListener('message', (m) => {
      const [verb, , ev] = JSON.parse(m.data);
      if (verb !== 'EVENT' || me.ids.has(ev.id)) return;
      me.ids.add(ev.id);
      let req;
      try { req = JSON.parse(nip44.v2.decrypt(ev.content, nip44.v2.utils.getConversationKey(sk, ev.pubkey))); } catch { return; }
      if (!req.method) return;
      me.seen.push(req.method);
      const result = { connect: 'ack', get_public_key: me.userPk, ping: 'pong' }[req.method];
      say(ev.pubkey, { id: req.id, ...(result ? { result } : { error: `unsupported: ${req.method}` }) });
    });
    ws.send(JSON.stringify(['REQ', 'signer', { kinds: [24133], '#p': [pk] }]));
  }
  me.ack = (client, secret) => say(client, { id: 'ack', result: secret });
  return me;
}

/** What Clave does with a pairing code: every relay first, then the ack. */
async function claveApproves(uri, routes) {
  const u = new URL(uri);
  const sockets = (await Promise.all(u.searchParams.getAll('relay').map((r) => dial(routes[r])))).filter(Boolean);
  const me = signer(sockets);
  await wait(200);
  me.ack(u.hostname || u.pathname.replace(/^\/+/, ''), u.searchParams.get('secret'));
  return me;
}

// ---- a phone ---------------------------------------------------------------------
const CARD = `document.querySelector('[role="dialog"]')`;
const button = (re) => `[...(${CARD}?.querySelectorAll('button, a') ?? [])].find((b) => b.offsetParent !== null && ${re}.test((b.innerText || b.getAttribute('aria-label') || '').trim()))`;
const TEXT = `(${CARD}?.innerText ?? '')`;
const ROW = `[...(${CARD}?.querySelectorAll('a[href*="nostrconnect"]') ?? [])][0]`;
const LOG = `(JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').filter((l) => l.includes('signer.pair')).map((l) => l.replace(/^\\S+ /, '')))`;

const browser = await launchChrome({ name: 'bunker-relays', args: ['--disable-gpu'] });
async function phone(routes) {
  const page = await (await browser.openSpace()).openTab();
  const { send, js, until, tap } = page;
  for (const domain of ['Page', 'Runtime', 'Network']) await send(`${domain}.enable`);
  await send('Network.setUserAgentOverride', { userAgent: IPHONE, platform: 'iPhone' });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const local = await up();
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    ${SEEN_WHATS_NEW}
    const any = Promise.any.bind(Promise);
    Promise.any = (list) => any(list).catch((e) => { throw new AggregateError(e.errors); });
    const to = ${JSON.stringify(routes)};
    const Real = window.WebSocket;
    window.__sockets = []; window.__twice = [];
    function Routed(url, protocols) {
      const host = String(url).replace(/\\/+$/, '');
      const ws = protocols === undefined ? new Real(to[host] ?? url) : new Real(to[host] ?? url, protocols);
      if (to[host]) {
        if (window.__sockets.some((s) => s.host === host && s.ws.readyState < 2)) window.__twice.push(host);
        window.__sockets.push({ host, ws });
      }
      return ws;
    }
    Routed.prototype = Real.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Routed[k] = Real[k];
    window.WebSocket = Routed;
  })();` });
  /** A fresh, signed-out page with the sign-in sheet's list open. */
  async function sheet() {
    await send('Page.navigate', { url: `${APP}/privacy` });
    await until('document.readyState === "complete"', 30000);
    await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([local]))}); 1`);
    await send('Page.navigate', { url: `${APP}/listen` });
    const trigger = `document.querySelector('header button[aria-haspopup="menu"]')`;
    await until(`document.readyState === "complete" && !!${trigger}`, 30000, 100);
    const item = `[...document.querySelectorAll('[role="menu"] button, [role="menu"] a')].find((b) => /Sign in with Nostr/i.test(b.innerText))`;
    for (let i = 0; i < 20 && !(await js(`!!${item}`)); i++) { await tap(trigger); await wait(250); } // until React has the page
    await tap(item);
    return until(`!!${button('/^Bunker URI/i')}`, 8000, 50);
  }
  async function paste(link) {
    await tap(button('/^Bunker URI/i'));
    await until(`!!${CARD}?.querySelector('input[aria-label="bunker:// URI"]')`, 5000, 50);
    await js(`(() => { const i = ${CARD}.querySelector('input[aria-label="bunker:// URI"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(link)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await until(`!${button('/^connect$/i')}?.disabled`, 3000, 50);
    const t0 = Date.now();
    await tap(button('/^connect$/i'));
    return t0;
  }
  const signedIn = async (pk, ms = 20000) => (await until(`localStorage.getItem('bmb:signer') === 'bunker' && !!window.nostr && !${CARD}`, ms, 50)) && (await js('window.nostr.getPublicKey()')) === pk;
  return { ...page, sheet, paste, signedIn, live: () => js(`window.__sockets.filter((s) => s.ws.readyState < 2).map((s) => s.host)`) };
}
const linkOf = (pk, secret, relays) => `bunker://${pk}?${relays.map((r) => `relay=${encodeURIComponent(r)}`).join('&')}&secret=${secret}`;

// ---- A. a pasted link ----------------------------------------------------------------
async function pastedLink(t, print) {
  print('\nA. A pasted link whose relays are down');
  const [NOS, WINE] = ['wss://nos.lol', 'wss://nostr.wine'];
  const routes = { [OTHER]: await hung(), [CLAVE]: await up(), [NOS]: await gone(), [WINE]: await up({ refuse: () => 'blocked: s3cr3t words of a relay' }) };
  const p = await phone(routes);
  const secret = 'e2esecret1042';
  const pk = getPublicKey(generateSecretKey());
  /** Paste a link that must fail; the message on the form and how long it took. */
  async function fails(relays) {
    await p.sheet();
    const t0 = await p.paste(linkOf(pk, secret, relays));
    await p.until(`!!${button('/^connect$/i')} && /relay|failed|rejected|dropped/i.test(${TEXT}.split(/connect\\b/i).slice(1).join(''))`, 30000, 100);
    const ms = Date.now() - t0;
    return { ms, text: await p.js(TEXT), log: await p.js(LOG) };
  }
  const one = await fails([OTHER]);
  t.ok('#1042, one relay and it hangs: the message names it', /No answer from the relay offchain\.pub\. Your signer’s link has no other relay\./.test(one.text), one.text);
  t.ok('it says what to do', /choose another relay in your signer and make a new link/.test(one.text));
  t.ok('"bunker connect failed" is gone', !/bunker connect failed|All promises were rejected/i.test(one.text));
  t.ok(`in a few seconds (${one.ms} ms)`, one.ms < 8000);
  t.ok('the log has one line about it, with numbers and no name', one.log.length === 1 && /^signer\.pair via=link res=norelay rel=1 up=0 ms=\d+$/.test(one.log[0]), one.log);
  if (SHOTS) writeFileSync(join(SHOTS, 'relay-down-390x844.png'), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  t.equal('the message fits the phone', await p.js(`[document.documentElement.scrollWidth > document.documentElement.clientWidth, ${CARD}.scrollWidth > ${CARD}.clientWidth]`), [false, false]);

  const three = await fails([OTHER, NOS, WINE]);
  t.ok('three relays: the silent ones and the one that refused are named apart', /No answer from the relays offchain\.pub and nos\.lol\. The relay nostr\.wine refused the request\./.test(three.text), three.text);
  t.ok('neither the secret nor the relay’s words are in the text or the log', !/s3cr3t/.test(three.text) && !JSON.stringify([one, three].map((r) => [r.text, r.log])).includes(secret));

  const good = signer([await dial(routes[CLAVE])]);
  await p.sheet();
  const t0 = await p.paste(linkOf(good.pk, secret, [OTHER, NOS, CLAVE]));
  t.ok('two of three are down: signed in', await p.signedIn(good.userPk), await p.js(TEXT));
  const ms = Date.now() - t0;
  t.ok(`and the dead ones cost no wait (${ms} ms)`, ms < 4000);
  t.equal('the signer got one connect', good.seen.filter((m) => m === 'connect').length, 1);
  const log = await p.js(LOG);
  t.ok('the log says that it worked, and that one relay of three was up', log.length === 1 && /^signer\.pair via=link res=ok rel=3 up=1 ms=\d+$/.test(log[0]), log);
}

// ---- B. the app's own code -----------------------------------------------------------
async function claveRow(t, print, title, routes, { relays, readyIn, signIn = true }) {
  print(`\nB. The iPhone's Clave row: ${title}`);
  const p = await phone(routes);
  await p.sheet();
  const t0 = Date.now();
  t.ok('the row has its link', await p.until(`!!${ROW}`, 10000, 50));
  const ready = Date.now() - t0;
  const uri = await p.js(`(() => { const h = ${ROW}?.getAttribute('href') ?? ''; const i = h.indexOf('nostrconnect'); return h.startsWith('nostrconnect:') ? h : decodeURIComponent(h.slice(i)); })()`);
  t.equal('the code names', new URL(uri).searchParams.getAll('relay'), relays);
  t.ok(`the row was ready soon enough (${ready} ms)`, ready < readyIn);
  if (!signIn) return;
  await p.js(`${ROW}.addEventListener('click', (e) => e.preventDefault()); 1`);
  await p.tap(ROW);
  const t1 = Date.now();
  const clave = await claveApproves(uri, routes);
  t.ok('Clave approves: signed in', await p.signedIn(clave.userPk), await p.js(TEXT));
  const ms = Date.now() - t1;
  t.ok(`with no wait for a dead relay (${ms} ms)`, ms < 5000);
  t.equal('never two sockets to one host', await p.js('window.__twice'), []);
  const log = await p.js(LOG);
  t.ok('the log has one line', log.length === 1 && new RegExp(`^signer\\.pair via=code res=ok rel=${relays.length} up=${relays.length} ms=\\d+$`).test(log[0]), log);
}
const otherHangs = async (t, print) => claveRow(t, print, 'the other relay hangs', { [OTHER]: await hung(), [CLAVE]: await up() }, { relays: [CLAVE], readyIn: 3500 });
const otherGone = async (t, print) => claveRow(t, print, 'the other relay refuses', { [OTHER]: await gone(), [CLAVE]: await up() }, { relays: [CLAVE], readyIn: 2000 });
// What relay.powr.build itself did on 2026-12-24: 1.3 to 2.5 s to its first byte.
const slowHangs = async (t, print) => claveRow(t, print, 'the other relay hangs, and Clave’s own is slow', { [OTHER]: await hung(), [CLAVE]: await slow(2300) }, { relays: [CLAVE], readyIn: 4000 });
const bothUp = async (t, print) => claveRow(t, print, 'both are up', { [OTHER]: await up(), [CLAVE]: await up() }, { relays: [OTHER, CLAVE], readyIn: 2000 });
const claveDown = async (t, print) => claveRow(t, print, 'Clave’s own relay hangs', { [OTHER]: await up(), [CLAVE]: await hung() }, { relays: [OTHER, CLAVE], readyIn: 2000, signIn: false });
const noneUp = async (t, print) => claveRow(t, print, 'both hang, as with no network', { [OTHER]: await hung(), [CLAVE]: await hung() }, { relays: [OTHER, CLAVE], readyIn: 5000, signIn: false });

// ---- C. the sockets --------------------------------------------------------------------
async function sockets(t, print) {
  print('\nC. The sockets of the pairing');
  const routes = { [OTHER]: await hung(), [CLAVE]: await up() };
  const p = await phone(routes);
  await p.sheet();
  t.ok('the open sheet connects to the pairing relays', await p.until(`window.__sockets.length >= 2`, 5000, 20));
  const good = signer([await dial(routes[CLAVE])]);
  await p.paste(linkOf(good.pk, 'e2esecretC', [CLAVE]));
  t.ok('a link on the same relay, pasted at once, signs in', await p.signedIn(good.userPk), await p.js(TEXT));
  t.equal('never two sockets to one host', await p.js('window.__twice'), []);
  t.equal('only the session’s socket is left', await p.live(), [CLAVE]);

  await p.sheet();
  await p.until(`window.__sockets.length >= 2`, 5000, 20);
  await p.tap(`${CARD}.querySelector('[data-modal-close]')`);
  await p.until(`!${CARD}`, 3000, 50);
  await wait(300);
  t.equal('× before the pairing is ready: no socket is left', await p.live(), []);
  await wait(3500);
  t.equal('and none opens later', await p.live(), []);
}

const parts = await Promise.all([pastedLink, otherHangs, otherGone, slowHangs, bothUp, claveDown, noneUp, sockets].map(async (run) => {
  const lines = [];
  const print = (l) => lines.push(l);
  const t = checker(print);
  const late = new Promise((_, no) => { setTimeout(() => no(new Error('not done after 90 s')), 90_000).unref(); });
  try { await Promise.race([run(t, print), late]); } catch (e) { t.fail(`${run.name} ran to its end`, e?.stack ?? String(e)); }
  return { lines, fails: t.fails, count: t.count };
}));
for (const { lines } of parts) console.log(lines.join('\n'));
const [count, fails] = ['count', 'fails'].map((k) => parts.reduce((n, p) => n + p[k], 0));
console.log(`\n${count - fails} of ${count} passed`);
await exit(fails ? 1 : 0);
