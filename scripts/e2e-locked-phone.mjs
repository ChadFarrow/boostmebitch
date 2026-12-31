// A SESSION ENDS ONLY WHEN THE PERSON PRESSES SIGN OUT, or when it is proven that
// it can never work again (issue #1077, 2026-12-26).
//
// Usage:
//   npm run e2e:server -- dev -p 4042                    # in another terminal
//   APP_URL=http://127.0.0.1:4042 npm run e2e:lockedphone
//   … -- 1 3                                              # these sections only
//   SHOTS=<dir> also saves the review-gate pictures of sections 6, 11 and 12.
//
// THE BUG. iOS loads an installed web app in the background, also while the phone
// is locked. WebKit keeps the key that opens a stored CryptoKey in the Keychain, and
// a locked phone does not open the Keychain: IndexedDB then gives `null` for the key,
// with no error. The app read that as "the signer key is gone", deleted the session
// and the wallet connection, and the person found a blank sign-in hours later.
//
// WHAT IS REAL AND WHAT IS NOT. The app, its IndexedDB store, the NIP-46 handshake
// and the NIP-47 round trip are real, over a relay on this machine. The PHONE is a
// script in the page: `locked` gives `null` for a stored CryptoKey and refuses to
// store one (what WebKit's source does with no master key), and `hidden` is
// `document.visibilityState`. A real locked iPhone cannot be driven from here.
//
//   1. Bunker and wallet, loaded hidden and locked: nothing is lost, and both work
//      again when the person opens the app, with no press.
//   2. The same for a key this app holds.
//   3. A session that is proven dead ends with one sentence, the account's name and
//      one log line, for each way it can be dead. The wallet goes with it.
//   4. The same dead session on a hidden page: it ends only when the page is seen.
//   5. An error thrown in the restore signs nobody out, and the app tries again.
//   6. A full localStorage signs nobody out, and a sign-in made while it is full says
//      in the account menu that it will not last.
//   7. A key that did not open, on a page with another signer: that one is asked for
//      nothing, and the app signs again when the key opens. A message sent just before
//      that waits for the key and goes out once.
//   8. A key that opens while the first profile load still runs: the profile loads again.
//   9. The sentence of an old end goes with a sign-in that comes back by navigation.
//  10. A signer that answers after the person signed out and in as somebody else.
//  11. A session that ends while a boost window is open (at SEND, and between SEND and
//      RETRY NOTE): another signer in the page signs no note. The show, its answers and
//      the wallet are invented here: the wallet pays nobody.
//  12. A key that did not open: the wallet card says so, and not that the signer is
//      too old or that the person must sign in again.
//
// A new sign-in while an old restore still reads is `check:sealedstore`, section 11.
//
// NOTHING LEAVES THE MACHINE: throwaway keys, and Chrome resolves no host but this
// one. No payment is made.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, verifyEvent } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- dev\` in another terminal.`);
const only = process.argv.slice(2).filter((a) => /^\d+$/.test(a));
const hex = (b) => Buffer.from(b).toString('hex');
// The profile of an account in `slow` comes late; `asked` counts the profile loads.
const slow = new Set(); const asked = new Map();
const relay = createRelay({
  port: 0, log: null,
  reqDelay: (filters) => {
    for (const f of filters) if (f.kinds?.includes(10002)) for (const a of f.authors ?? []) asked.set(a, (asked.get(a) ?? 0) + 1);
    return filters.some((f) => f.kinds?.includes(0) && f.authors?.some((a) => slow.has(a))) ? 6000 : 0;
  },
});
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

// ---- the stubs: one signer (NIP-46) or one wallet (NIP-47) per call -----------
function stub({ kind, answerKind, tagRequest, reply, gate, sk = generateSecretKey() }) {
  const pk = getPublicKey(sk);
  const seen = [];
  const ws = new WebSocket(RELAY);
  const put = (tmpl) => ws.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, sk)]));
  const ready = new Promise((r) => { ws.onopen = () => { ws.send(JSON.stringify(['REQ', 's', { kinds: [kind], '#p': [pk] }])); r(); }; });
  ws.onmessage = async (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 's') return;
    const e = msg[2];
    const key = nip44.getConversationKey(sk, e.pubkey);
    let req;
    try { req = JSON.parse(nip44.decrypt(e.content, key)); } catch { return; }
    seen.push(req.method);
    await gate;
    put({
      kind: answerKind, tags: [['p', e.pubkey], ...(tagRequest ? [['e', e.id]] : [])],
      content: nip44.encrypt(JSON.stringify(reply(req)), key),
    });
  };
  return { pk, seen, ready, put };
}
function signerStub(userSk, gate) {
  const s = stub({
    kind: 24133, answerKind: 24133, tagRequest: false, gate,
    reply: (req) => ({
      id: req.id,
      ...(req.method === 'connect' ? { result: 'ack' }
        : req.method === 'ping' ? { result: 'pong' }
          : req.method === 'get_public_key' ? { result: getPublicKey(userSk) }
            : req.method === 'sign_event' ? { result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), userSk)) }
              : { error: `unsupported: ${req.method}` }),
    }),
  });
  return { ...s, uri: `bunker://${s.pk}?relay=${encodeURIComponent(RELAY)}` };
}
const METHODS = ['get_info', 'get_balance'];
function walletStub() {
  const s = stub({
    kind: 23194, answerKind: 23195, tagRequest: true,
    reply: ({ method }) => (method === 'get_balance' ? { result_type: method, result: { balance: 4321000 } }
      : method === 'get_info' ? { result_type: method, result: { methods: METHODS, alias: 'stub', network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' } }
        : { result_type: method, result: null, error: { code: 'NOT_IMPLEMENTED', message: 'not stubbed' } }),
  });
  void s.ready.then(() => s.put({ kind: 13194, tags: [['encryption', 'nip44_v2']], content: METHODS.join(' ') }));
  return { ...s, uri: `nostr+walletconnect://${s.pk}?relay=${encodeURIComponent(RELAY)}&secret=${hex(generateSecretKey())}` };
}

/** Another signer in the page, as a browser extension puts it there. It notes each call. */
const extensionScript = (pk) => `(() => { const asked = window.__extAsked = [];
  const no = (what) => async () => { asked.push(what); throw new Error('no'); };
  window.nostr = { getPublicKey: async () => { asked.push('getPublicKey'); return ${JSON.stringify(pk)}; }, signEvent: no('signEvent'),
    nip04: { encrypt: no('nip04.encrypt'), decrypt: no('nip04.decrypt') }, nip44: { encrypt: no('nip44.encrypt'), decrypt: no('nip44.decrypt') } }; })()`;

// ---- the phone ----------------------------------------------------------------
const phoneScript = ({ locked, hidden }) => `(() => {
  const P = window.__phone = { locked: ${!!locked}, hidden: ${!!hidden} };
  const result = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'result');
  Object.defineProperty(IDBRequest.prototype, 'result', { ...result, get() {
    const v = result.get.call(this); return P.locked && v instanceof CryptoKey ? null : v; } });
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (v, ...rest) {
    if (P.locked && v instanceof CryptoKey) throw new DOMException('locked', 'DataCloneError');
    return put.call(this, v, ...rest); };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (P.hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => P.hidden });
  // What the person does: unlock the phone and open the app.
  window.__open = () => { P.locked = false; P.hidden = false; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); };
})();`;

const browser = await launchChrome({
  name: 'locked-phone',
  outsideRelay: `${RELAY}/`,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
let fails = 0; let count = 0;

// Three sections at a time, each in a browser space of its own: with all of them at
// once the dev server and the pages were so slow that the app never came up.
let free = 3; const queue = [];
const turn = () => (free > 0 ? (free -= 1, Promise.resolve()) : new Promise((r) => queue.push(r)));
const done = () => { const next = queue.shift(); if (next) next(); else free += 1; };

async function section(id, title, body) {
  if (only.length && !only.includes(String(parseInt(id, 10)))) return;
  await turn();
  const lines = [`\n${id}. ${title}`];
  const t = checker((l) => lines.push(l));
  const space = await browser.openSpace();
  const page = await space.openTab();
  const { send, until } = page;
  const js = page.jsOrThrow;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  let phoneId = null;
  const phone = async (state) => {
    if (phoneId) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: phoneId });
    phoneId = (await send('Page.addScriptToEvaluateOnNewDocument', { source: phoneScript(state) })).result.identifier;
  };
  const load = async (path = '/') => {
    await send('Page.navigate', { url: `${APP}${path}` });
    await until('document.readyState === "complete"', 60000);
  };
  /** Fill the origin with `ls` and, sealed as the app seals them, `secrets`. */
  const seed = async (ls, secrets = {}) => {
    await load('/manifest.json');
    await js(`(async () => {
      localStorage.clear(); sessionStorage.clear(); ${SEEN_WHATS_NEW}
      const s = ${JSON.stringify({ 'bmb:relays': JSON.stringify([RELAY]), 'bmb:share_nostr': '0', ...ls })};
      for (const k in s) localStorage.setItem(k, s[k]);
      const secrets = ${JSON.stringify(secrets)};
      await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
      if (!Object.keys(secrets).length) return 1;
      const wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const recs = { wrap };
      for (const id in secrets) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aad = id === 'nsec' ? {} : { additionalData: new TextEncoder().encode('bmb-keys:' + id + ':v1') };
        recs[id] = { iv, ct: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...aad }, wrap, new TextEncoder().encode(secrets[id])) };
      }
      await new Promise((res, rej) => {
        const q = indexedDB.open('bmb-keys', 1);
        q.onupgradeneeded = () => q.result.createObjectStore('keys');
        q.onerror = () => rej(q.error);
        q.onsuccess = () => { const tx = q.result.transaction('keys', 'readwrite');
          for (const id in recs) tx.objectStore('keys').put(recs[id], id);
          tx.oncomplete = () => { q.result.close(); res(); }; tx.onerror = () => rej(tx.error); };
      });
      return 1;
    })()`);
  };
  const h = {
    t, send, js, until, phone, load, seed, on: page.on,
    /** The page as it is now, on a phone and on a desktop. */
    shot: async (name) => {
      if (!process.env.SHOTS) return;
      for (const [size, width, height, mobile] of [['desktop', 1280, 800, false], ['phone', 390, 844, true]]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
        await wait(500);
        const { result } = await send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(`${process.env.SHOTS}/${name}-${size}.png`, Buffer.from(result.data, 'base64'));
      }
    },
    open: () => js('window.__open(), 1'),
    ls: (k) => js(`localStorage.getItem(${JSON.stringify(k)})`),
    log: () => js(`localStorage.getItem('bmb:plog:device') ?? ''`),
    records: () => js(`new Promise((res) => { const q = indexedDB.open('bmb-keys', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('keys');
      q.onsuccess = () => { const r = q.result.transaction('keys', 'readonly').objectStore('keys').getAllKeys();
        r.onsuccess = () => { q.result.close(); res(r.result.sort().join(',')); }; }; q.onerror = () => res('(no store)'); })`),
    account: (ms = 30000) => until(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].some((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`, ms),
    notice: () => js(`document.querySelector('[data-signed-out-notice]')?.innerText ?? null`),
    press: (re) => until(`(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.offsetParent).find((x) => ${re}.test(x.innerText.trim())); if (!b) return false; b.click(); return true; })()`, 8000),
    /** Sign in with the extension of `extensionScript`, from the signed-out home page. */
    signInWithExtension: async () => { for (const re of ['/^sign in/i', '/^◆?\\s*sign in with nostr/i', '/browser extension/i']) await h.press(re); },
    signs: () => js(`(async () => { try { return JSON.stringify(await window.nostr.signEvent({ kind: 1, created_at: 1, tags: [], content: 'e2e' })); } catch (e) { return 'no: ' + e.message; } })()`),
  };
  try { await body(h); } catch (e) { t.fail('the section ran to its end', String(e?.message ?? e)); }
  if (t.fails && process.env.SHOT) {
    const { result } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${process.env.SHOT}-${id}.png`, Buffer.from(result.data, 'base64'));
  }
  console.log(lines.join('\n'));
  fails += t.fails; count += t.count;
  await space.close();
  done();
}

const person = (name) => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk), name, profile: { [`bmb:profile4:${pk}`]: JSON.stringify({ t: Date.now(), v: { name } }) } };
};
const bunkerSession = (who, signer) => ({
  'bmb:npub': who.npub, 'bmb:signer': 'bunker', 'bmb:bunker': JSON.stringify({ uri: signer.uri, pubkey: who.pk }), ...who.profile,
});
const nwcId = (uri) => createHash('sha256').update(uri).digest('hex');

await Promise.all([
  section('1', 'a remote signer and a wallet; iOS loads the app hidden, on a locked phone', async (h) => {
    const { t } = h;
    const who = person('Maple');
    const signer = signerStub(who.sk);
    const wallet = walletStub();
    await Promise.all([signer.ready, wallet.ready]);
    const secrets = { 'bunker-sk': hex(generateSecretKey()), 'nwc-uri': wallet.uri };
    await h.seed({ ...bunkerSession(who, signer), 'bmb:nwc_id': nwcId(wallet.uri) }, secrets);
    await h.phone({ locked: true, hidden: true });
    await h.load();
    t.ok('signed in from the saved account', await h.account());
    await wait(4000); // the restore and its second look have run
    t.equal('the account is still on this device', await h.ls('bmb:npub'), who.npub);
    t.equal('...with its signer', await h.ls('bmb:signer'), 'bunker');
    t.ok('...and the address of the signer', !!(await h.ls('bmb:bunker')));
    t.equal('the wallet is still connected', await h.ls('bmb:nwc_id'), nwcId(wallet.uri));
    t.equal('no sealed record is gone', await h.records(), 'bunker-sk,nwc-uri,wrap');
    t.equal('nobody asked the signer: the key did not open', signer.seen.length, 0);
    t.ok('the log says that the key did not open', /signer\.connect via=app res=nokey/.test(await h.log()), (await h.log()).slice(-400));
    await h.open();
    t.ok('the person opens the app: the signer connects by itself', await until(() => signer.seen.includes('connect'), 6000));
    t.ok('...and signs', await until(async () => { try { return verifyEvent(JSON.parse(await h.signs())); } catch { return false; } }, 6000), await h.signs());
    t.ok('the wallet answers again, with no press', await until(() => wallet.seen.includes('get_balance'), 6000), JSON.stringify(wallet.seen));
    t.equal('nothing told the person that they are signed out', await h.notice(), null);
  }),

  section('2', 'a key that this app holds, on the same phone', async (h) => {
    const { t } = h;
    const who = person('Birch');
    await h.seed({ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, { nsec: hex(who.sk) });
    await h.phone({ locked: true, hidden: true });
    await h.load();
    t.ok('signed in from the saved account', await h.account());
    await wait(4000);
    t.equal('the account is still on this device', await h.ls('bmb:npub'), who.npub);
    t.equal('...with its signer', await h.ls('bmb:signer'), 'local');
    t.equal('the key is still sealed on this device', await h.records(), 'nsec,wrap');
    t.ok('the log says that the key did not open', /signer\.local res=nokey/.test(await h.log()), (await h.log()).slice(-400));
    await h.open();
    t.ok('the person opens the app: it signs as the same account', await until(async () => { try { const e = JSON.parse(await h.signs()); return verifyEvent(e) && e.pubkey === who.pk; } catch { return false; } }, 6000), await h.signs());
  }),

  ...[
    ['3a', 'the key of the signer link is gone', 'bunker', 'nokey', (who, s) => [bunkerSession(who, s), {}]],
    ['3b', 'the address of the signer is gone', 'bunker', 'nopointer', (who) => [{ 'bmb:npub': who.npub, 'bmb:signer': 'bunker', ...who.profile }, { 'bunker-sk': hex(generateSecretKey()) }]],
    ['3c', 'the address of the signer is broken', 'bunker', 'badpointer', (who, s) => [{ ...bunkerSession(who, s), 'bmb:bunker': JSON.stringify({ uri: 'bunker://broken' }) }, { 'bunker-sk': hex(generateSecretKey()) }]],
    ['3d', 'the key that this app held is gone', 'local', 'nokey', (who) => [{ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, {}]],
    ['3e', 'the key on this device is of another account', 'local', 'otherkey', (who) => [{ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, { nsec: hex(generateSecretKey()) }]],
  ].map(([id, title, via, way, make]) => section(id, `proven dead: ${title}`, async (h) => {
    const { t } = h;
    const who = person('Rowan');
    const signer = signerStub(who.sk);
    const wallet = walletStub();
    const [ls, secrets] = make(who, signer);
    await h.seed({ ...ls, 'bmb:nwc_id': nwcId(wallet.uri) }, { ...secrets, 'nwc-uri': wallet.uri });
    await h.phone({});
    await h.load();
    t.ok('the session ends', await until(async () => (await h.ls('bmb:npub')) === null, 30000));
    const said = await until(() => h.notice(), 5000);
    t.ok('the app says so, with the name of the account', /signed out/i.test(said ?? '') && /Rowan/.test(said ?? ''), said);
    t.ok('...and what to do', /sign in again/i.test(said ?? ''), said);
    const log = await h.log();
    t.ok('one line in the log says which way', (log.match(/signer\.end /g) ?? []).length === 1 && log.includes(`signer.end via=${via} way=${way}`), log.slice(-400));
    t.ok('...with no key, no address and no account', !/npub1|bunker_|[0-9a-f]{32}/.test((log.match(/signer\.end[^"]*/) ?? [''])[0]));
    t.equal('the wallet of this account is off this device', await h.ls('bmb:nwc_id'), null);
    t.ok('...the sealed string too', await until(async () => !(await h.records()).includes('nwc-uri'), 5000), await h.records());
    await h.load();
    t.ok('a reload still says it', /Rowan/.test((await until(() => h.notice(), 15000)) ?? ''));
    if (id !== '3a') return;
    await h.js(`[...document.querySelectorAll('[data-signed-out-notice] button')].find((b) => /^sign in$/i.test(b.innerText.trim())).click(), 1`);
    t.ok('its button opens the sign-in window, which names the account', await h.until(`/Rowan/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 6000));
    await h.js(`document.querySelector('[role="dialog"] button[aria-label="Close"]').click(), 1`);
    await h.until(`!document.querySelector('[role="dialog"]')`, 5000);
    await h.js(`document.querySelector('[data-signed-out-notice] button[aria-label="Dismiss"]').click(), 1`);
    t.ok('× takes it away', await until(async () => (await h.notice()) === null, 3000));
    await h.load();
    await wait(1500);
    t.equal('...for good', await h.notice(), null);
  })),

  section('4', 'a dead session on a page that nobody sees', async (h) => {
    const { t } = h;
    const who = person('Hazel');
    const signer = signerStub(who.sk);
    await h.seed(bunkerSession(who, signer));
    await h.phone({ hidden: true });
    await h.load();
    t.ok('signed in from the saved account', await h.account());
    await wait(4000);
    t.equal('it is not decided there', await h.ls('bmb:npub'), who.npub);
    t.ok('...and the address of the signer stays', !!(await h.ls('bmb:bunker')));
    await h.open();
    t.ok('the person opens the app: now it ends, and says so', /Hazel/.test((await until(() => h.notice(), 8000)) ?? ''));
    t.ok('...with its line in the log', (await h.log()).includes('signer.end via=bunker way=nokey'));
  }),

  section('5', 'an error thrown in the restore', async (h) => {
    const { t } = h;
    const who = person('Alder');
    const signer = signerStub(who.sk);
    await signer.ready;
    await h.seed(bunkerSession(who, signer), { 'bunker-sk': hex(generateSecretKey()) });
    // The dev build keeps function names, so the fault is put into the restore itself.
    await h.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const now = Date.now; window.__threw = 0;
      Date.now = () => { if (!window.__threw && /runBunkerRestore/.test(new Error().stack)) { window.__threw = 1; throw new Error('e2e: a fault in the restore'); } return now(); }; })()` });
    await h.load();
    t.ok('the restore threw', await h.until('window.__threw === 1', 30000));
    t.ok('the app tries again by itself, and the signer connects', await until(() => signer.seen.includes('connect'), 12000));
    t.equal('nobody is signed out', await h.ls('bmb:npub'), who.npub);
  }),

  section('6', 'a full localStorage', async (h) => {
    const { t } = h;
    const who = person('Cedar');
    // `bmb:e2e_fill` is no cache, so the app may not evict it: the store stays full.
    const fill = `(() => { let n = 1 << 20, s = localStorage.getItem('bmb:e2e_fill') ?? '';
      while (n >= 1) { try { localStorage.setItem('bmb:e2e_fill', s + 'x'.repeat(n)); s += 'x'.repeat(n); } catch { n >>= 1; } } return s.length; })()`;
    await h.seed({ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, { nsec: hex(who.sk) });
    await h.js(fill);
    await h.load();
    t.ok('signed in from the saved account', await h.account());
    const signsAs = async (pk) => { try { return JSON.parse(await h.signs()).pubkey === pk; } catch { return false; } };
    t.ok('...and it signs', await until(() => signsAs(who.pk), 8000));
    await h.load();
    t.ok('a reload keeps the sign-in', await h.account());
    t.equal('...on disk', await h.ls('bmb:npub'), who.npub);

    // A sign-in made while the store is full, with an extension in the page.
    const other = person('Aspen');
    await h.seed({});
    await h.js(fill);
    await h.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.nostr = { getPublicKey: async () => ${JSON.stringify(other.pk)}, signEvent: async () => { throw new Error('no'); } };` });
    await h.load();
    await h.until(`[...document.querySelectorAll('button')].some((b) => /^sign in/i.test(b.innerText.trim()))`, 20000);
    await h.signInWithExtension();
    t.ok('a new sign-in works', await h.account(10000));
    t.equal('...in memory only: nothing reached the disk', await h.ls('bmb:npub'), null);
    await h.js(`document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]').click(), 1`);
    t.ok('the account menu says that it will not last', await h.until(`/could not save your sign-in[\\s\\S]*signed out when you reload[\\s\\S]*storage/i.test(document.querySelector('[role="menu"]')?.innerText ?? '')`, 5000));
    await h.shot('full-storage');
  }),

  section('7', 'a key that did not open, on a page with another signer', async (h) => {
    const { t } = h;
    const who = person('Linden');
    const now = Math.floor(Date.now() / 1000);
    const put = (e) => relay.events.set(e.id, e);
    const own = nip44.getConversationKey(who.sk, who.pk);
    put(finalizeEvent({ kind: 10000, created_at: now - 60, tags: [], content: nip44.encrypt(JSON.stringify([['p', person('x').pk]]), own) }, who.sk));
    const host = person('Host');
    put(finalizeEvent({ kind: 30311, created_at: now - 60, content: '', tags: [['d', 'show'], ['title', 'A live show'], ['status', 'live'], ['streaming', 'https://stream.example.test/live.m3u8'], ['starts', String(now - 600)]] }, host.sk));
    await h.seed({ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, { nsec: hex(who.sk) });
    await h.send('Page.addScriptToEvaluateOnNewDocument', { source: extensionScript(person('Thorn').pk) });
    await h.phone({ locked: true });
    await h.load(`/stream/${nip19.naddrEncode({ kind: 30311, pubkey: host.pk, identifier: 'show' })}`);
    const BOX = `document.querySelector('textarea[placeholder^="Send a message"]')`;
    t.ok('the live chat shows its box: the person is signed in', await h.until(`!!${BOX}`, 30000));
    const say = async (text) => {
      await h.js(`(() => { const x = ${BOX}; x.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(x, ${JSON.stringify(text)}); x.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await h.press('/^send$/i');
    };
    const chat = () => [...relay.events.values()].filter((e) => e.kind === 1311 && e.tags.some((x) => x[1]?.includes(host.pk)));
    await say('hello one');
    const says = `/⚠/.test(${BOX}.closest('.border-t')?.innerText ?? '')`;
    // The app reads the key again for 30 s, and a press waits up to 10 s for it (`lateSigner`).
    t.ok('a message that nothing can sign says so', await h.until(says, 14000));
    await wait(3000); // the lists of the page load are read by now
    t.equal('the other signer of the page is asked for nothing', await h.js('JSON.stringify(window.__extAsked)'), '[]');
    t.equal('...and nothing is published', chat().length, 0);
    await h.js(`document.dispatchEvent(new Event('visibilitychange', { bubbles: true })), 1`); // seen again, still locked: the reads start again
    await say('hello two');
    await wait(1000);
    t.ok('a message sent before the key opens waits', !(await h.js(says)) && chat().length === 0);
    await h.open();
    t.ok('the key opens: the app signs again', await until(async () => { try { return JSON.parse(await h.signs()).pubkey === who.pk; } catch { return false; } }, 6000));
    t.ok('...and the message that waited goes out, by this account', await until(() => chat().some((e) => e.pubkey === who.pk && e.content === 'hello two'), 8000), JSON.stringify(chat().map((e) => e.content)));
    await h.until(`[...document.querySelectorAll('button')].some((b) => /^send$/i.test(b.innerText.trim()))`, 5000); // not '…' any more
    await say('hello three');
    t.ok('...and so does the next one', await until(() => chat().some((e) => e.pubkey === who.pk && e.content === 'hello three'), 8000), JSON.stringify(chat().map((e) => e.content)));
    t.equal('...each of them once', chat().map((e) => e.content).sort(), ['hello three', 'hello two']);
  }),

  section('8', 'a key that opens while the first profile load still runs', async (h) => {
    const { t } = h;
    const who = person('Willow');
    slow.add(who.pk);
    await h.seed({ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, { nsec: hex(who.sk) });
    await h.phone({ locked: true });
    await h.load();
    t.ok('signed in from the saved account', await h.account());
    t.ok('the first profile load asks the relay', await until(() => asked.get(who.pk) > 0, 8000));
    // That one load asks more than once. Its count stands still before the key opens.
    let first = 0;
    while (first !== asked.get(who.pk)) { first = asked.get(who.pk); await wait(500); }
    await h.open();
    t.ok('the key opens, and the app signs', await until(async () => { try { return JSON.parse(await h.signs()).pubkey === who.pk; } catch { return false; } }, 4000));
    t.equal('...while that load still runs', asked.get(who.pk), first);
    t.ok('the profile loads again, now with the key (the wallet comes from it)', await until(() => asked.get(who.pk) > first, 15000));
  }),

  section('9', 'the sentence of an old end, and a sign-in that comes back by navigation', async (h) => {
    const { t } = h;
    const who = person('Aspen');
    await h.seed({
      'bmb:session_ended': JSON.stringify({ npub: person('x').npub, name: 'Rowan', via: 'bunker', at: Date.now() }),
      'bmb:amber_result': JSON.stringify({ rid: 'e2'.repeat(16), type: 'get_public_key', value: who.pk, ts: Date.now() }),
      ...who.profile,
    });
    await h.phone({});
    await h.load();
    t.ok('Amber gave its answer: signed in', await h.account());
    t.equal('...as that account', await h.ls('bmb:npub'), who.npub);
    t.equal('the old sentence is gone', await h.ls('bmb:session_ended'), null);
    await h.js(`document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]').click(), 1`);
    await h.press('/^sign out$/i');
    t.ok('a press on Sign out signs out', await until(async () => (await h.ls('bmb:npub')) === null, 6000));
    await wait(500);
    t.equal('...and nothing says that the app did it', await h.notice(), null);
  }),

  section('10', 'a signer that answers after the person signed out and in as somebody else', async (h) => {
    const { t } = h;
    const who = person('Maple');
    const other = person('Cedar');
    let answer; const gate = new Promise((r) => { answer = r; });
    const signer = signerStub(who.sk, gate);
    await signer.ready;
    await h.seed(bunkerSession(who, signer), { 'bunker-sk': hex(generateSecretKey()) });
    await h.send('Page.addScriptToEvaluateOnNewDocument', { source: extensionScript(other.pk) });
    await h.phone({});
    await h.load();
    t.ok('the restore waits for the signer', await until(() => signer.seen.includes('connect'), 30000));
    await h.js(`document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]').click(), 1`);
    await h.press('/^sign out$/i');
    t.ok('the person signs out', await until(async () => (await h.ls('bmb:npub')) === null, 6000));
    await h.signInWithExtension();
    t.ok('...and in with the extension', await until(async () => (await h.ls('bmb:npub')) === other.npub, 10000));
    answer();
    await wait(2500);
    t.equal('the late answer puts no signer over this session', await h.js('window.nostr.getPublicKey()'), other.pk);
    t.equal('...which stays signed in', await h.ls('bmb:npub'), other.npub);
  }),

  ...[['11a', 'at SEND'], ['11b', 'between SEND and RETRY NOTE']].map(([id, when]) => section(id, `a session that ends while a boost window is open: ${when}`, async (h) => {
    const { t } = h;
    const who = person('Hazel');
    const signer = signerStub(who.sk);
    await signer.ready;
    await h.seed({ ...bunkerSession(who, signer), 'bmb:share_nostr': '1', 'bmb:rail_pref': 'webln', 'bmb:webln_picked': 'balance' }, { 'bunker-sk': hex(generateSecretKey()) });
    const guid = 'c0de5000-0000-4000-8000-0000000c4c11';
    const value = { type: 'lightning', method: 'keysend', suggested: '0.00000005000', recipients: [{ name: 'e2e payee', type: 'node', address: `02${person('x').pk}`, split: 100 }] };
    const show = { id: 900811, podcastGuid: guid, title: 'E2E Ended Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.e2e.invalid/ended.xml', value };
    const episode = { id: 8951, guid: 'ended-1', podcastGuid: guid, feedId: show.id, title: 'One episode', description: 'e2e', enclosureUrl: 'https://img.e2e.invalid/a.mp3', enclosureType: 'audio/mpeg', duration: 600, datePublished: 1763800000, value };
    const answers = { '/api/by-guid': { podcast: show }, '/api/feed': { podcast: show, episodes: [episode] }, '/api/episode-by-guid': { episode }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value, valueTimeSplits: [] }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false } };
    h.on(async (m) => {
      if (m.method !== 'Fetch.requestPaused') return;
      const body = answers[new URL(m.params.request.url).pathname];
      await h.send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: body ? 200 : 404, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body ?? { error: 'e2e: not here' })).toString('base64') });
    });
    await h.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
    await h.send('Page.addScriptToEvaluateOnNewDocument', { source: `${extensionScript(person('Thorn').pk)}
      window.__paid = 0; window.webln = { enable: async () => {}, isEnabled: async () => true, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
        getBalance: async () => ({ balance: 1000000 }), keysend: async () => { window.__paid += 1; return { preimage: '00'.repeat(32) }; },
        sendPayment: async () => { throw new Error('no'); }, makeInvoice: async () => { throw new Error('no'); } };` });
    await h.phone({ locked: true });
    await h.load(`/?podcast=${guid}&episode=ended-1`);
    t.ok('the episode is open', await h.until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 30000));
    t.ok('signed in, and the key did not open', await until(async () => /signer\.connect via=app res=nokey/.test(await h.log()), 15000));
    await h.js(`document.querySelector('button[aria-label="Boost this episode"]').click(), 1`);
    const BOX = `document.querySelector('[role="dialog"]')`;
    const AMOUNT = `${BOX}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
    t.ok('the boost window opens', await h.until(`!!${AMOUNT}`, 15000));
    await h.js(`(() => { const x = ${AMOUNT}; x.focus(); x.select(); })()`);
    await h.send('Input.insertText', { text: '100' });
    const SEND = `[...(${BOX}?.querySelectorAll('button') ?? [])].find((b) => /^send 100 sats$/i.test(b.innerText.trim()) && !b.disabled)`;
    t.ok('...with SEND for 100 sats', await h.until(`!!${SEND}`, 8000)); // it is off for the first 0.7 s (use-pay-arm.ts)
    await h.js('window.__extAsked.length = 0, 1');
    /** The phone opens its keys again, the key of the link is not there, and the page goes on with `then`. */
    const lose = (then) => h.js(`new Promise((res) => { const q = indexedDB.open('bmb-keys', 1); q.onsuccess = () => { const tx = q.result.transaction('keys', 'readwrite');
      tx.objectStore('keys').delete('bunker-sk'); tx.oncomplete = () => { q.result.close(); window.__phone.locked = false; ${then}; res(1); }; }; })`);
    const says = (re) => h.until(`${re}.test(${BOX}?.innerText ?? '')`, 45000);
    const said = () => h.js(`(${BOX}?.innerText ?? '').slice(-300)`);
    if (id === '11a') await lose(`${SEND}.click()`);
    else await h.js(`${SEND}.click(), 1`);
    t.ok('the pretend wallet pays', await h.until('window.__paid > 0', 10000));
    if (id === '11b') {
      t.ok('the note waits: this device did not open the key', await says('/note not posted: this device did not open your key/i'), await said());
      await lose('window.__open()');
      // This page was in view while the key was shut, so the app has just tried by itself, and
      // it skips a return within 30 s of that (BUNKER_REVIVE_MIN_GAP_MS). So come back again.
      t.ok('the person opens the phone: the session ends', await until(async () => {
        if ((await h.ls('bmb:npub')) === null) return true;
        await h.open(); await wait(2000); return false;
      }, 70000));
      t.ok('RETRY NOTE is still there, and pressed', await h.press('/^retry note$/i'));
    }
    t.ok('the window says that the note was not posted, and why', await says('/note not posted: you were signed out/i'), await said());
    t.ok('...with no RETRY NOTE, which could not work', !/retry note/i.test(await said()), await said());
    await h.js(`[...${BOX}.querySelectorAll('[role="status"]')].pop()?.scrollIntoView({ block: 'center' }), 1`);
    if (id === '11a') await h.shot('boost-ended');
    t.equal('the session ended', await h.ls('bmb:npub'), null);
    await wait(1500);
    t.equal('the other signer of the page signs nothing', JSON.parse(await h.js('JSON.stringify(window.__extAsked)')).filter((x) => x === 'signEvent').length, 0);
    t.equal('no note is on the relay', [...relay.events.values()].filter((e) => e.kind === 1 && e.tags.some((x) => x[1]?.includes(guid))).length, 0);
  })),

  section('12', 'the wallet card while the key did not open', async (h) => {
    const { t } = h;
    const who = person('Alder');
    await h.seed({ 'bmb:npub': who.npub, 'bmb:signer': 'local', ...who.profile }, { nsec: hex(who.sk) });
    await h.phone({ locked: true });
    await h.load();
    t.ok('signed in from the saved account', await h.account());
    await h.js(`[...document.querySelectorAll('button')].filter((b) => b.offsetParent).find((b) => /wallet/i.test(b.getAttribute('aria-label') ?? '')).click(), 1`);
    await h.press('/NWC/');
    const card = () => h.js(`document.querySelector('[role="dialog"]')?.innerText ?? ''`);
    t.ok('the backup line says that the key did not open yet', await h.until(`/did not open your key yet/i.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 8000), (await card()).slice(-500));
    await h.shot('wallet-key');
    t.ok('...and nothing about a signer that cannot do it', !/support NIP-44/i.test(await card()));
    await h.open();
    t.ok('the key opens: the line goes', await h.until(`/restores automatically/i.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 8000), (await card()).slice(-500));
  }),
]);

/** A poll on this side (the stubs, or a value that a page call returns). */
async function until(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    let v; try { v = await fn(); } catch { v = undefined; }
    if (v || Date.now() > end) return v;
    await wait(150);
  }
}

console.log(`\n${count - fails} of ${count} passed`);
await exit(fails ? 1 : 0);
