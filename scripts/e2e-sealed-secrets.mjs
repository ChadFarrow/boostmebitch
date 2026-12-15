// THE WALLET STRING AND THE SIGNER KEYS ARE SEALED AT REST (security review
// 2026-12-15, M1 + M2 + L1 + L7).
//
// Usage:
//   npm run dev                                       # in another terminal
//   APP_URL=http://127.0.0.1:5123 npm run e2e:sealedsecrets
//   … -- --mobile                                     # the same run at 390×844, mobile
//
// Fountain leaked NWC strings that sat in plain storage. Here the string, and
// the NIP-46 client keys of a bunker session and of a pending nostrconnect
// pairing, are sealed in the IndexedDB store `bmb-keys` beside the nsec, under
// one non-extractable AES-GCM key. localStorage keeps only a SHA-256 of the
// connection (`bmb:nwc_id`), so `hasNwc()` still answers on the first render.
// Measured here on the real app, the real store and a real NIP-47 round trip:
//
//   1. A connection made in the wallet window leaves no copy of the string or
//      its secret in localStorage, sessionStorage or a cookie, in hex, base64
//      or as the string; the id is its SHA-256; and the sealed record, opened
//      with the stored key, is exactly the string.
//   2. A reload keeps the wallet connected: the stub wallet answers a request
//      the reloaded page sends, with no re-paste.
//   3. A plain `bmb:nwc_uri` and an old `{ uri, methods }` record, as every
//      user has them today, move into the seal on load and are deleted — and
//      a plain value an older-build tab writes beats the sealed one.
//   4. A plain `bmb:bunker { uri, clientSk }` and `bmb:nc_pending { …, clientSk }`
//      move the same way: the records keep their URIs and lose their keys.
//   5. Disconnect shows where to stop the connection for good (L1), clears the
//      id and deletes the sealed record and, with nothing else sealed, the key.
//   6. A malformed string is refused in fixed words that do not repeat it (L7).
//
// The restore of a migrated bunker session through a real NIP-46 round trip is
// `e2e:bunkerrestore`, which seeds the plain record.
//
// NOTHING LEAVES THE MACHINE: throwaway keys, a stub wallet on a relay on this
// machine, and Chrome resolves no host but this one. No payment is made.

import { createHash } from 'node:crypto';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
const MOBILE = process.argv.includes('--mobile');
const t = checker();
const hex = (b) => Buffer.from(b).toString('hex');
const sha = (s) => createHash('sha256').update(s).digest('hex');

const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;
const RELAY = `ws://127.0.0.1:${PORT}`;

// ---- a stub NIP-47 wallet that answers any client key ---------------------
const walletSk = generateSecretKey();
const walletPub = getPublicKey(walletSk);
const METHODS = ['get_info', 'get_balance', 'pay_invoice', 'pay_keysend'];
const asked = []; // [clientPubkey, method]
const walletWs = new WebSocket(RELAY);
const sendSigned = (tmpl) => walletWs.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, walletSk)]));
walletWs.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'wallet') return;
  const e = msg[2];
  const key = nip44.getConversationKey(walletSk, e.pubkey);
  const { method } = JSON.parse(nip44.decrypt(e.content, key));
  asked.push([e.pubkey, method]);
  const result = method === 'get_info'
    ? { methods: METHODS, alias: 'stub', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' }
    : method === 'get_balance' ? { balance: 4321000 } : null;
  // A payment is recorded (the last check fails on it) and refused, never paid.
  const body = result
    ? { result_type: method, result }
    : { result_type: method, result: null, error: { code: 'NOT_IMPLEMENTED', message: `${method} is not stubbed` } };
  sendSigned({ kind: 23195, tags: [['p', e.pubkey], ['e', e.id]], content: nip44.encrypt(JSON.stringify(body), key) });
};
await new Promise((resolve, reject) => { walletWs.onopen = resolve; walletWs.onerror = reject; });
walletWs.send(JSON.stringify(['REQ', 'wallet', { kinds: [23194], '#p': [walletPub] }]));
sendSigned({ kind: 13194, tags: [['encryption', 'nip44_v2']], content: METHODS.join(' ') });

const connection = () => {
  const sk = generateSecretKey();
  const secret = hex(sk);
  return { secret, pub: getPublicKey(sk), b64: Buffer.from(sk).toString('base64'), uri: `nostr+walletconnect://${walletPub}?relay=${encodeURIComponent(RELAY)}&secret=${secret}` };
};
const A = connection();
const B = connection();
const askedBy = (c) => asked.filter(([p]) => p === c.pub).length;

// ---- the browser ------------------------------------------------------------
const browser = await launchChrome({
  name: 'sealed-secrets',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
if (MOBILE) await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

const TOP = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
const load = async (path = '/') => {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"', 30000);
};
/** Every value this origin keeps in plain storage, as one string. */
const plainStorage = () => js(`JSON.stringify({
  local: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
  session: Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])),
  cookie: document.cookie,
})`);
const leaks = (dump, c) => {
  const lower = dump.toLowerCase();
  return [
    ['the string', lower.includes('nostr+walletconnect')],
    ['the secret (hex)', lower.includes(c.secret)],
    ['the secret (base64)', dump.includes(c.b64) || dump.includes(c.b64.replace(/=+$/, ''))],
  ].filter(([, hit]) => hit).map(([what]) => what);
};
/** The sealed records, each opened with the stored key, as the review's
 *  attacker would: what is on disk, and that it is exactly what was sealed. */
const sealed = () => js(`(async () => {
  const db = await new Promise((res, rej) => { const q = indexedDB.open('bmb-keys'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  if (!db.objectStoreNames.contains('keys')) { db.close(); return JSON.stringify({}); }
  const st = db.transaction('keys', 'readonly').objectStore('keys');
  const ask = (q) => new Promise((r) => { q.onsuccess = () => r(q.result); q.onerror = () => r(undefined); });
  const keys = await ask(st.getAllKeys());
  const out = {};
  const wrap = keys.includes('wrap') ? await ask(st.get('wrap')) : null;
  for (const k of keys) {
    const v = await ask(db.transaction('keys', 'readonly').objectStore('keys').get(k));
    if (k === 'wrap') { out.wrap = { cryptoKey: v instanceof CryptoKey, extractable: v?.extractable }; continue; }
    let plain = null;
    try {
      const aad = k === 'nsec' ? undefined : new TextEncoder().encode('bmb-keys:' + k + ':v1');
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv, ...(aad ? { additionalData: aad } : {}) }, wrap, v.ct);
      plain = new TextDecoder().decode(pt);
    } catch { plain = '(does not open)'; }
    out[k] = { fields: Object.keys(v ?? {}).sort().join(','), plain };
  }
  db.close();
  return JSON.stringify(out);
})()`).then(JSON.parse);
const resetOrigin = async (seed = {}) => {
  await load('/manifest.json'); // this origin, with no app running on it
  await js(`(async () => {
    localStorage.clear(); sessionStorage.clear();
    await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
    const s = ${JSON.stringify({ 'bmb:relays': JSON.stringify([RELAY]), 'bmb:share_nostr': '0', ...seed })};
    for (const k in s) localStorage.setItem(k, s[k]);
    return 1;
  })()`);
};
const connected = () => until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 30000);
async function press(sel) {
  const at = await js(`(() => {
    const el = ${TOP}?.querySelector(${JSON.stringify(sel)}) ?? document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!at) return false;
  await wait(150);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
const pick = (re) => js(`(() => { const b = [...(${TOP}?.querySelectorAll('button') ?? [])].find((x) => ${re}.test(x.textContent ?? '') && x.getClientRects().length > 0);
  if (!b) return null; b.dataset.e2ePick = String(Math.random()).slice(2); return '[data-e2e-pick="' + b.dataset.e2ePick + '"]'; })()`);
const pressText = async (re) => { const s = await pick(re); return !!s && press(s); };
async function pasteConnection(text) {
  await until(`!!${TOP}?.querySelector('input[aria-label^="NWC connection string"]')`, 8000);
  await js(`${TOP}.querySelector('input[aria-label^="NWC connection string"]').focus(), 1`);
  await send('Input.insertText', { text });
  return pressText('/^\\s*Connect\\s*$/');
}
async function openPickerNwc() {
  // Signed out, the wallet is the Sign in menu's "Connect wallet" row.
  const menu = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /sign in/i.test(b.textContent ?? ''))`;
  const row = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /connect wallet/i.test(b.textContent ?? ''))`;
  await until(`!!${menu}`, 30000);
  await js(`${menu}.click(), 1`);
  await until(`!!${row}`, 5000);
  await js(`${row}.click(), 1`);
  await until(`${TOP} !== undefined`, 10000);
  await until(`[...${TOP}.querySelectorAll('button')].some((b) => /^\\s*⚡ NWC/.test(b.textContent ?? ''))`, 10000);
  await js(`[...${TOP}.querySelectorAll('button')].find((b) => /^\\s*⚡ NWC/.test(b.textContent ?? '')).click(), 1`);
}
/** Layout and touch targets of the top dialog at the current viewport. */
const layout = () => js(`JSON.stringify((() => {
  const d = document.documentElement;
  const small = [...(${TOP}?.querySelectorAll('button, a[href], input, [role="switch"]') ?? [])]
    .filter((el) => el.getClientRects().length > 0)
    // A control inside its <label> is pressed through the whole label.
    .map((el) => ({ el, r: (el.closest('label') ?? el).getBoundingClientRect() }))
    .filter(({ el, r }) => (r.width < 24 || r.height < 24) && !el.closest('p'))
    .map(({ el, r }) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  return { overflow: d.scrollWidth - d.clientWidth, small };
})())`).then(JSON.parse);

console.log(`viewport: ${MOBILE ? '390×844 mobile' : 'desktop'}`);

// ---- 1. connect: nothing in the clear ---------------------------------------
console.log('\n--- 1. a connection made in the wallet window is sealed ---');
await resetOrigin();
await load('/');
await openPickerNwc();
t.ok('Connect is pressed', await pasteConnection(A.uri));
t.ok('the window closes on a connected wallet', await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 20000),
  await js(`${TOP}?.innerText?.slice(0, 300) ?? ''`));
t.ok('the header shows a connected wallet', await connected());
t.equal('localStorage names the connection by its SHA-256', await js(`localStorage.getItem('bmb:nwc_id')`), sha(A.uri));
t.equal('no plain copy of the string, its secret or a base64 of it, anywhere', leaks(await plainStorage(), A), []);
let s = await sealed();
t.equal('the sealed record opens to exactly the string', s['nwc-uri']?.plain, A.uri);
t.equal('…and on disk it is an iv and a ciphertext only', s['nwc-uri']?.fields, 'ct,iv');
t.equal('the key it is sealed under is non-extractable', s.wrap, { cryptoKey: true, extractable: false });

// ---- 2. reload: still connected, and the wallet answers --------------------
console.log('\n--- 2. a reload keeps the wallet ---');
const beforeReload = askedBy(A);
await load('/');
t.ok('the header shows a connected wallet after the reload', await connected());
t.ok('the reloaded page reached the wallet with the sealed string', await (async () => {
  const end = Date.now() + 20000;
  while (Date.now() < end) { if (askedBy(A) > beforeReload) return true; await wait(200); }
  return false;
})(), `requests from this connection: ${beforeReload} → ${askedBy(A)}`);
t.equal('still nothing in the clear after the reload', leaks(await plainStorage(), A), []);
if (MOBILE) {
  await js(`document.querySelector('button[aria-label="Manage Lightning wallet"]').click(), 1`);
  await until(`!!${TOP}?.querySelector('[data-wallet-row="settings"]')`, 10000);
  await press('[data-wallet-row="settings"]');
  await until(`[...${TOP}.querySelectorAll('button')].some((b) => /^\\s*Disconnect\\s*$/.test(b.textContent ?? ''))`, 8000);
  const l = await layout();
  t.equal('mobile: the settings screen does not scroll sideways', l.overflow, 0);
  t.equal('mobile: every control on it is at least 24×24', l.small, []);
  await js(`document.querySelector('button[aria-label="Close"]')?.click(), 1`);
  await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 5000);
}

// ---- 3. a plain value an older build wrote moves into the seal ------------
console.log('\n--- 3. the plain keys every user has today migrate on load ---');
await resetOrigin({
  'bmb:nwc_uri': A.uri,
  'bmb:nwc_methods': JSON.stringify({ uri: A.uri, methods: METHODS }),
});
const beforeMigrate = askedBy(A);
await load('/');
t.ok('the wallet is connected with no re-paste', await connected());
t.ok('the plain copy is deleted once the sealed one is proven', await until(`localStorage.getItem('bmb:nwc_uri') === null`, 10000));
t.equal('the id names the migrated string', await js(`localStorage.getItem('bmb:nwc_id')`), sha(A.uri));
t.equal('the methods record is keyed by the id, not the string', await js(`localStorage.getItem('bmb:nwc_methods')`), JSON.stringify({ id: sha(A.uri), methods: METHODS }));
t.equal('nothing in the clear after the migration', leaks(await plainStorage(), A), []);
s = await sealed();
t.equal('the sealed record is the migrated string', s['nwc-uri']?.plain, A.uri);
t.ok('the wallet answers the migrated connection', await (async () => {
  const end = Date.now() + 20000;
  while (Date.now() < end) { if (askedBy(A) > beforeMigrate) return true; await wait(200); }
  return false;
})());

console.log('\n--- 3b. a plain value an older-build tab writes later wins ---');
await js(`localStorage.setItem('bmb:nwc_uri', ${JSON.stringify(B.uri)}), 1`);
const beforeB = askedBy(B);
await load('/');
t.ok('the wallet is connected', await connected());
t.ok('the newer plain copy moved in and is deleted', await until(`localStorage.getItem('bmb:nwc_uri') === null && localStorage.getItem('bmb:nwc_id') === ${JSON.stringify(sha(B.uri))}`, 10000),
  await js(`localStorage.getItem('bmb:nwc_id')`));
s = await sealed();
t.equal('the sealed record is now that string', s['nwc-uri']?.plain, B.uri);
t.ok('the wallet hears from the new connection', await (async () => {
  const end = Date.now() + 20000;
  while (Date.now() < end) { if (askedBy(B) > beforeB) return true; await wait(200); }
  return false;
})());
t.equal('neither string is in the clear', [...leaks(await plainStorage(), A), ...leaks(await plainStorage(), B)], []);

// ---- 4. the NIP-46 client keys ---------------------------------------------
console.log('\n--- 4. a bunker session and a pending pairing migrate ---');
const bunkerSk = hex(generateSecretKey());
const pendingSk = hex(generateSecretKey());
const bunkerUri = `bunker://${getPublicKey(generateSecretKey())}?relay=${encodeURIComponent(RELAY)}`;
const pendingUri = `nostrconnect://${getPublicKey(Buffer.from(pendingSk, 'hex'))}?relay=${encodeURIComponent(RELAY)}&secret=abc123&name=e2e`;
await resetOrigin({
  'bmb:bunker': JSON.stringify({ uri: bunkerUri, clientSk: bunkerSk }),
  'bmb:nc_pending': JSON.stringify({ uri: pendingUri, ts: Date.now(), clientSk: pendingSk }),
});
await load('/');
t.ok('bmb:bunker keeps its URI and loses its key', await until(`(() => { const v = JSON.parse(localStorage.getItem('bmb:bunker') ?? 'null'); return v && v.uri === ${JSON.stringify(bunkerUri)} && !('clientSk' in v); })()`, 10000),
  await js(`localStorage.getItem('bmb:bunker')`));
t.ok('bmb:nc_pending keeps its URI and loses its key', await until(`(() => { const v = JSON.parse(localStorage.getItem('bmb:nc_pending') ?? 'null'); return v && v.uri === ${JSON.stringify(pendingUri)} && !('clientSk' in v); })()`, 10000),
  await js(`localStorage.getItem('bmb:nc_pending')`));
s = await sealed();
t.equal('the bunker key is sealed', s['bunker-sk']?.plain, bunkerSk);
t.equal('the pairing key is sealed', s['nc-sk']?.plain, pendingSk);
const dump = (await plainStorage()).toLowerCase();
t.ok('neither key is in plain storage', !dump.includes(bunkerSk) && !dump.includes(pendingSk));

// ---- 5. Disconnect ----------------------------------------------------------
console.log('\n--- 5. Disconnect clears this device and says where to stop it for good ---');
await resetOrigin();
await load('/');
await openPickerNwc();
await pasteConnection(A.uri);
await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 20000);
await connected();
await js(`document.querySelector('button[aria-label="Manage Lightning wallet"]').click(), 1`);
await until(`!!${TOP}?.querySelector('[data-wallet-row="settings"]')`, 10000);
await press('[data-wallet-row="settings"]');
await until(`[...${TOP}.querySelectorAll('button')].some((b) => /^\\s*Disconnect\\s*$/.test(b.textContent ?? ''))`, 8000);
t.ok('the line under Disconnect names the wallet as the place to stop it',
  await js(`/To stop this connection everywhere, delete it in your wallet \\(Alby Hub: Connections\\)\\./.test(${TOP}.innerText)`));
t.ok('Disconnect is pressed', await pressText('/^\\s*Disconnect\\s*$/'));
t.ok('the id is gone', await until(`localStorage.getItem('bmb:nwc_id') === null && localStorage.getItem('bmb:nwc_uri') === null`, 8000));
t.ok('the sealed record and, with nothing else sealed, its key are gone', await (async () => {
  const end = Date.now() + 8000;
  while (Date.now() < end) { if (Object.keys(await sealed()).length === 0) return true; await wait(200); }
  return false;
})(), JSON.stringify(await sealed()));
t.ok('the picker is back', await until(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /^\\s*⚡ NWC/.test(b.textContent ?? ''))`, 8000));

// ---- 6. L7: a malformed string is not repeated -----------------------------
console.log('\n--- 6. a malformed string is refused in fixed words ---');
await js(`[...${TOP}.querySelectorAll('button')].find((b) => /^\\s*⚡ NWC/.test(b.textContent ?? '')).click(), 1`);
const BAD_SECRET = 'f'.repeat(64);
await pasteConnection(`nostr+walletconnect://not-a-key?relay=${encodeURIComponent(RELAY)}&secret=${BAD_SECRET}`);
await wait(1500);
const shown = await js(`${TOP}?.innerText ?? ''`);
const errLine = shown.split('\n').find((l) => /couldn.t|could not|not valid|invalid/i.test(l)) ?? '';
console.log(`  (the error reads: ${JSON.stringify(errLine)})`);
t.ok('an error is shown', !!errLine, shown.slice(-300));
t.ok('the error does not repeat the secret or the string', !shown.includes(BAD_SECRET) && !/nostr\+walletconnect:\/\/not-a-key/.test(shown), shown.slice(0, 300));
if (MOBILE) {
  const l = await layout();
  t.equal('mobile: the connect form does not scroll sideways', l.overflow, 0);
  t.equal('mobile: every control on it is at least 24×24', l.small, []);
}
t.equal('nothing was stored for the refused string', await js(`localStorage.getItem('bmb:nwc_id')`), null);

// A string the SDK cannot parse at all: fixed words, whatever the SDK said.
await js(`(() => { const i = ${TOP}.querySelector('input[aria-label^="NWC connection string"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '');
  i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
await pasteConnection(`nostr+walletconnect://${'a'.repeat(64)}?secret=${BAD_SECRET}`);
const fixed = await until(`/That connection string is not valid\./.test(${TOP}?.innerText ?? '')`, 8000);
const shown2 = await js(`${TOP}?.innerText ?? ''`);
t.ok('an unparseable string gets the fixed sentence', fixed, shown2.slice(-300));
t.ok('…which repeats neither the secret nor the string', !shown2.includes(BAD_SECRET) && !shown2.includes('a'.repeat(64)));

t.equal('the stub wallet was asked for no payment', asked.filter(([, m]) => /^pay_/.test(m)), []);

walletWs.close();
await relay.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
