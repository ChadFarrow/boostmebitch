// A SESSION ENDS ONLY WHEN THE PERSON PRESSES SIGN OUT, or when it is proven that
// it can never work again (issue #1077, 2026-12-26).
//
// Usage:
//   npm run e2e:server -- dev -p 4042                    # in another terminal
//   APP_URL=http://127.0.0.1:4042 npm run e2e:lockedphone
//   … -- 1 3                                              # these sections only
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
//
// A new sign-in while an old restore still reads is `check:sealedstore`, section 11.
//
// NOTHING LEAVES THE MACHINE: throwaway keys, and Chrome resolves no host but this
// one. No payment is made.
import { createHash } from 'node:crypto';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, verifyEvent } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- dev\` in another terminal.`);
const only = process.argv.slice(2).filter((a) => /^\d$/.test(a));
const hex = (b) => Buffer.from(b).toString('hex');
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

// ---- the stubs: one signer (NIP-46) or one wallet (NIP-47) per call -----------
function stub({ kind, answerKind, tagRequest, reply, sk = generateSecretKey() }) {
  const pk = getPublicKey(sk);
  const seen = [];
  const ws = new WebSocket(RELAY);
  const put = (tmpl) => ws.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, sk)]));
  const ready = new Promise((r) => { ws.onopen = () => { ws.send(JSON.stringify(['REQ', 's', { kinds: [kind], '#p': [pk] }])); r(); }; });
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 's') return;
    const e = msg[2];
    const key = nip44.getConversationKey(sk, e.pubkey);
    let req;
    try { req = JSON.parse(nip44.decrypt(e.content, key)); } catch { return; }
    seen.push(req.method);
    put({
      kind: answerKind, tags: [['p', e.pubkey], ...(tagRequest ? [['e', e.id]] : [])],
      content: nip44.encrypt(JSON.stringify(reply(req)), key),
    });
  };
  return { pk, seen, ready, put };
}
function signerStub(userSk) {
  const s = stub({
    kind: 24133, answerKind: 24133, tagRequest: false,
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
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
let fails = 0; let count = 0;

// Three sections at a time, each in a browser space of its own: with all of them at
// once the dev server and the pages were so slow that the app never came up.
let free = 3; const queue = [];
const turn = () => (free > 0 ? (free -= 1, Promise.resolve()) : new Promise((r) => queue.push(r)));
const done = () => { const next = queue.shift(); if (next) next(); else free += 1; };

async function section(id, title, body) {
  if (only.length && !only.includes(id[0])) return;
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
    t, send, js, until, phone, load, seed,
    open: () => js('window.__open(), 1'),
    ls: (k) => js(`localStorage.getItem(${JSON.stringify(k)})`),
    log: () => js(`localStorage.getItem('bmb:plog:device') ?? ''`),
    records: () => js(`new Promise((res) => { const q = indexedDB.open('bmb-keys', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('keys');
      q.onsuccess = () => { const r = q.result.transaction('keys', 'readonly').objectStore('keys').getAllKeys();
        r.onsuccess = () => { q.result.close(); res(r.result.sort().join(',')); }; }; q.onerror = () => res('(no store)'); })`),
    account: (ms = 30000) => until(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].some((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`, ms),
    notice: () => js(`document.querySelector('[data-signed-out-notice]')?.innerText ?? null`),
    signs: () => js(`(async () => { try { return JSON.stringify(await window.nostr.signEvent({ kind: 1, created_at: 1, tags: [], content: 'e2e' })); } catch (e) { return 'no: ' + e.message; } })()`),
  };
  try { await body(h); } catch (e) { t.fail('the section ran to its end', String(e?.message ?? e)); }
  if (t.fails && process.env.SHOT) {
    const { result } = await send('Page.captureScreenshot', { format: 'png' });
    (await import('node:fs')).writeFileSync(`${process.env.SHOT}-${id}.png`, Buffer.from(result.data, 'base64'));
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
    t.ok('...the sealed string too', !(await h.records()).includes('nwc-uri'), await h.records());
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
    const press = (re) => h.until(`(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.offsetParent).find((x) => ${re}.test(x.innerText.trim())); if (!b) return false; b.click(); return true; })()`, 8000);
    await press('/^sign in/i'); await press('/^◆?\\s*sign in with nostr/i'); await press('/browser extension/i');
    t.ok('a new sign-in works', await h.account(10000));
    t.equal('...in memory only: nothing reached the disk', await h.ls('bmb:npub'), null);
    await h.js(`document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]').click(), 1`);
    t.ok('the account menu says that it will not last', await h.until(`/could not save your sign-in[\\s\\S]*signed out when you reload/i.test(document.querySelector('[role="menu"]')?.innerText ?? '')`, 5000));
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
