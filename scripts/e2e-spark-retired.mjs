// End-to-end for THE SPARK BACKUP'S "RETIRED" TAG AT SIGN-IN (issue #736).
//
//   npm run e2e:sparkretired
//   BMB_APP=http://localhost:3001 npm run e2e:sparkretired
//
// OnlyBoosts opens the same Spark wallet as this app and tags its kind:30078
// backup `["status","retired"]` when the user replaces or disconnects it there.
// `check:sparkretired` pins the RULE (which word wins). This drives the WIRING in
// a real page, which the rule cannot see:
//
//   1. A NIP-07 sign-in with a RETIRED backup and no mark on this device: the
//      wallet does not come back, the signer is never asked to decrypt the seed,
//      the backup's word is adopted into `bmb:spark:opted_out` / `mark_at`, and
//      the Spark form says so (desktop and a 390 x 844 phone).
//   2. "Restore from Nostr" still opens it, and a reload keeps it open: the press
//      is newer than the tag.
//   3. A TIMED opt-out older than an UNTAGGED backup (the wallet reopened in the
//      other app): the wallet comes back by itself, and the newer word is adopted.
//   4. The same, with an NWC wallet connected here: it stays down, and the seed
//      is never decrypted (two live wallets is how an unchosen one pays).
//   5. A LOCAL signer with a retired backup of a DIFFERENT seed: the derived
//      wallet comes up before the read (the fast path) and is taken DOWN after it.
//
// After every phase the backup on the relay is the very event that was put
// there — same id, same tags. This app writes nothing to the backup in #736's
// first half, and that is the proof that a "no" never fell through to the login
// backfill, whose publish would REPLACE the retired backup.
//
// NOTHING IS PUBLISHED TO A PUBLIC RELAY, and nothing is paid. Every key is a
// throwaway made here, the backups hold throwaway seeds, `bmb:relays` points the
// publish set at a local relay, and an EVENT to any socket that is not on this
// machine fails the run. Phases 2, 3 and 5 start a Spark wallet against Spark's
// MAINNET operators (as `e2e:spark` does): a fresh wallet has no sats, and
// nothing is sent. No seed or key is printed.
//
// Needs the app running (`npm run dev`, or `npm run build && npm start`) and
// network access to Spark's operators.
//
// `E2E_SHOTS=<folder>` saves the phase-1 Spark form with its note as
// `spark-form-desktop.png` (1280 x 800) and `spark-form-phone.png` (390 x 844,
// CDP emulation): the review gate's screenshots, which need a signed-in page
// and a retired backup, so `scripts/review-screens.mjs` cannot take them.
// `E2E_LIGHT=1` runs in the light theme and adds `-light` to the names.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

const APP = process.env.BMB_APP ?? 'http://localhost:3000';
if (APP.startsWith('https:')) {
  console.error(`e2e:sparkretired needs an http:// app: an https page cannot reach the local ws:// relay. Got ${APP}`);
  process.exit(2);
}
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.
(and \`rm -rf .next\` first if you have just run a production build)`);

const BACKUP_D = 'boostmebitch:wallet:spark';
const CONNECT_MS = 60000;
// The sign-in's backup read: ~4 s of profile phase, then up to 8 s for the read.
const VERDICT_MS = 25000;

const { page } = await launchChrome({ name: 'sparkretired', args: ['--disable-gpu'] });
const { send } = page;
const js = page.jsOrThrow;
const t = checker();

// --- Throwaway accounts -------------------------------------------------------
function account() {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk), convo: nip44.v2.utils.getConversationKey(sk, pk) };
}
let who = account(); // the account the NIP-07 stub signs for

const received = []; // every EVENT the local relay was sent
const relay = createRelay({ port: 0, log: null, refuse: (e) => { received.push(e); return null; } });
const PORT = await relay.ready;

// Put a backup on the relay as OnlyBoosts' `backupTemplate` writes one: the `d`
// tag, then the retired tag when retired. Signed, because the page verifies.
function putBackup(acct, { createdAt, retired }) {
  const seed = generateMnemonic(wordlist);
  const e = finalizeEvent({
    kind: 30078,
    created_at: createdAt,
    tags: [['d', BACKUP_D], ...(retired ? [['status', 'retired']] : [])],
    content: nip44.v2.encrypt(seed, acct.convo),
  }, acct.sk);
  relay.events.set(e.id, e);
  return e;
}
const backupOnRelay = (pk) => [...relay.events.values()]
  .filter((e) => e.kind === 30078 && e.pubkey === pk && e.tags.some((tg) => tg[0] === 'd' && tg[1] === BACKUP_D))
  .sort((a, b) => b.created_at - a.created_at)[0] ?? null;
const sameEvent = (a, b) => !!a && !!b && a.id === b.id && JSON.stringify(a.tags) === JSON.stringify(b.tags);
const backupEventsSent = (pk) => received.filter((e) => e.kind === 30078 && e.pubkey === pk
  && e.tags.some((tg) => tg[0] === 'd' && tg[1] === BACKUP_D)).length;

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');

// --- The publish guard --------------------------------------------------------
const LOOPBACK = /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;
const sockets = new Map();
const leaks = [];
page.on((m) => {
  if (m.method === 'Network.webSocketCreated') sockets.set(m.params.requestId, m.params.url);
  if (m.method === 'Network.webSocketFrameSent') {
    const url = sockets.get(m.params.requestId) ?? '?';
    if (!LOOPBACK.test(url) && (m.params.response?.payloadData ?? '').startsWith('["EVENT"')) leaks.push(url);
  }
});

// --- Requests to Spark (a wallet started) --------------------------------------
const SPARK_HOST = /(^|\.)(lightspark\.com|breez\.technology|flashnet\.xyz)$/;
let sparkRequests = 0;
page.on((m) => {
  if (m.method !== 'Network.requestWillBeSent') return;
  try { if (SPARK_HOST.test(new URL(m.params.request.url).hostname)) sparkRequests++; } catch { /* not a URL */ }
});

const pageErrors = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push((m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? '').slice(0, 200));
});

// --- The NIP-07 stub, which records every decrypt it is asked for -------------
const decrypted = []; // ciphertexts the page asked the signer to decrypt
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = who.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], who.sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], who.convo);
    else if (fn === 'nip44.decrypt') { decrypted.push(args[1]); out = nip44.v2.decrypt(args[1], who.convo); }
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(who.sk, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(who.sk, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await page.js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
    };
  })();
` });

// --- Page helpers -------------------------------------------------------------
async function load(path = '/') {
  await send('Page.navigate', { url: APP + path });
  await page.until(`document.readyState === 'complete' && !!document.querySelector('header')`, 30000);
  await wait(1500);
}
const WALLET_BUTTON = 'button[aria-label="Connect Lightning wallet"], button[aria-label="Wallet connecting"], button[aria-label="Manage Lightning wallet"]';
const walletLabel = () => js(`document.querySelector(${JSON.stringify(WALLET_BUTTON)})?.getAttribute('aria-label') ?? null`);
async function openWallet() {
  await page.until(`!!document.querySelector(${JSON.stringify(WALLET_BUTTON)})`, 20000);
  await js(`(() => { document.querySelector(${JSON.stringify(WALLET_BUTTON)}).click(); return 1; })()`);
  await page.until(`!!document.querySelector('[role="dialog"]')`, 5000);
  await wait(500);
}
async function closeWallet() {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.until(`!document.querySelector('[role="dialog"]')`, 3000);
}
const BUTTON = (text) => `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
async function click(text, ms = 10000) {
  if (!(await page.until(`!!(${BUTTON(text)}) && !(${BUTTON(text)}).disabled`, ms))) return false;
  await js(`(() => { (${BUTTON(text)}).click(); return 1; })()`);
  return true;
}
async function pickSpark() {
  const ok = await page.until(`[...document.querySelectorAll('[role="dialog"] button.card')].some((b) => /Spark/.test(b.textContent))`, 5000);
  if (ok) await js(`(() => { [...document.querySelectorAll('[role="dialog"] button.card')].find((b) => /Spark/.test(b.textContent)).click(); return 1; })()`);
  return ok;
}
const SHOTS = process.env.E2E_SHOTS;
const LIGHT = !!process.env.E2E_LIGHT;
async function shoot(name) {
  if (!SHOTS) return;
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(SHOTS, `${name}${LIGHT ? '-light' : ''}.png`), Buffer.from(shot.result?.data ?? shot.data, 'base64'));
}
const RETIRED_NOTE = 'Your saved Spark wallet was turned off';
const noteShown = () => js(`(document.querySelector('[role="dialog"]')?.innerText ?? '').includes(${JSON.stringify(RETIRED_NOTE)})`);
// End the previous page — and the Spark wallet it may still run — before a
// phase counts requests to Spark, so a late request of that page is not counted.
async function endPage() {
  await send('Page.navigate', { url: 'about:blank' });
  await wait(2000);
}
const overflowPx = () => js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
const ls = (key) => js(`localStorage.getItem(${JSON.stringify(key)})`);
const mark = async (acct) => ({ out: await ls(`bmb:spark:opted_out:${acct.npub}`), at: await ls(`bmb:spark:mark_at:${acct.npub}`) });

async function signIn(acct, extra = {}) {
  who = acct;
  await js(`(() => {
    localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(acct.npub)});
    localStorage.setItem('bmb:signer', ${JSON.stringify(extra.signer ?? 'nip07')});
    if (${LIGHT}) localStorage.setItem('bmb:theme', 'light');
    for (const [k, v] of ${JSON.stringify(Object.entries(extra.items ?? {}))}) localStorage.setItem(k, v);
    return 1;
  })()`);
}

const now = Math.floor(Date.now() / 1000);
const T = now - 3600; // every backup was written an hour ago

console.log(`\n  relay ws://127.0.0.1:${PORT}  app ${APP}\n`);
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await load();

// --- 1 ------------------------------------------------------------------------
console.log('1. NIP-07, a RETIRED backup, no mark here: the wallet stays down and says so');
const a1 = account();
const b1 = putBackup(a1, { createdAt: T, retired: true });
await signIn(a1);
let sparkBefore = sparkRequests;
await load();
const adopted1 = await page.until(`localStorage.getItem(${JSON.stringify(`bmb:spark:opted_out:${a1.npub}`)}) === '1'`, VERDICT_MS);
t.ok('the backup\'s word is adopted on this device (opted_out = 1)', adopted1);
t.equal('...at the backup\'s own time (mark_at = created_at in ms)', (await mark(a1)).at, String(T * 1000));
await wait(3000);
t.equal('the header offers to connect a wallet (none came back)', await walletLabel(), 'Connect Lightning wallet');
t.ok('the signer was never asked to decrypt the seed', !decrypted.includes(b1.content));
t.equal('no Spark wallet was started', sparkRequests - sparkBefore, 0);
await openWallet();
t.ok('the picker offers Spark', await pickSpark());
t.ok('the Spark form says the saved wallet was turned off', await page.until(`(document.querySelector('[role="dialog"]')?.innerText ?? '').includes(${JSON.stringify(RETIRED_NOTE)})`, 5000));
await shoot('spark-form-desktop');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await wait(500);
t.ok('phone: the note is on screen', await noteShown());
t.ok('phone: the form with the note does not scroll sideways', (await overflowPx()) <= 0, `overflow ${await overflowPx()}px`);
await shoot('spark-form-phone');
if (SHOTS) {
  // For the review gate's notes: the note's box and every small control.
  console.log('         phone: ' + await js(`(() => {
    const d = document.querySelector('[role="dialog"]');
    const n = [...d.querySelectorAll('div')].filter((x) => x.textContent.startsWith(${JSON.stringify(RETIRED_NOTE)})).pop();
    const r = n.getBoundingClientRect();
    const small = [...d.querySelectorAll('button, input, textarea')].map((el) => { const b = el.getBoundingClientRect(); return { name: (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24), w: Math.round(b.width), h: Math.round(b.height) }; }).filter((x) => x.w > 0 && (x.w < 24 || x.h < 24));
    return JSON.stringify({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, note: { w: Math.round(r.width), h: Math.round(r.height) }, small });
  })()`));
}
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await wait(500);
t.ok('the backup on the relay is untouched (same id, still retired)', sameEvent(backupOnRelay(a1.pk), b1));

// --- 2 ------------------------------------------------------------------------
console.log('\n2. "Restore from Nostr" still opens it, and a reload keeps it open');
t.ok('Restore from Nostr is pressed', await click('Restore from Nostr'));
const restored2 = await page.until(`!document.querySelector('[role="dialog"]')`, CONNECT_MS);
t.ok('the wallet connects (the window closes itself)', restored2);
t.ok('the signer decrypted the seed on the press', decrypted.includes(b1.content));
const m2 = await mark(a1);
t.ok('the press is recorded as newer than the tag (opted_out = 0, later time)', m2.out === '0' && Number(m2.at) > T * 1000, JSON.stringify(m2));
await load();
t.ok('after a reload the wallet comes back by itself', await page.until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, CONNECT_MS));
t.ok('the backup on the relay is untouched (this app does not clear the tag yet)', sameEvent(backupOnRelay(a1.pk), b1));
t.equal('no backup event was sent for this account', backupEventsSent(a1.pk), 0);

// --- 3 ------------------------------------------------------------------------
console.log('\n3. A timed opt-out OLDER than an untagged backup: the wallet comes back');
const a3 = account();
const b3 = putBackup(a3, { createdAt: T, retired: false });
await signIn(a3, { items: {
  [`bmb:spark:opted_out:${a3.npub}`]: '1',
  [`bmb:spark:mark_at:${a3.npub}`]: String((T - 60) * 1000),
} });
await load();
t.ok('the wallet comes back by itself', await page.until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, CONNECT_MS));
t.ok('the signer decrypted the backup', decrypted.includes(b3.content));
t.equal('the newer word is adopted (opted_out = 0 at the backup\'s time)', await mark(a3), { out: '0', at: String(T * 1000) });
t.ok('the backup on the relay is untouched', sameEvent(backupOnRelay(a3.pk), b3));

// --- 4 ------------------------------------------------------------------------
console.log('\n4. The same, with an NWC wallet connected here: it stays down');
const a4 = account();
const b4 = putBackup(a4, { createdAt: T, retired: false });
const walletPub = getPublicKey(generateSecretKey());
const NWC_URI = `nostr+walletconnect://${walletPub}?relay=ws://127.0.0.1:${PORT}&secret=${Buffer.from(generateSecretKey()).toString('hex')}`;
await signIn(a4, { items: {
  [`bmb:spark:opted_out:${a4.npub}`]: '1',
  [`bmb:spark:mark_at:${a4.npub}`]: String((T - 60) * 1000),
  'bmb:nwc_uri': NWC_URI,
} });
await endPage();
sparkBefore = sparkRequests;
await load();
await wait(VERDICT_MS);
t.ok('the signer was never asked to decrypt the seed', !decrypted.includes(b4.content));
t.equal('no Spark wallet was started', sparkRequests - sparkBefore, 0);
t.equal('this device\'s opt-out stands, unchanged', await mark(a4), { out: '1', at: String((T - 60) * 1000) });
t.ok('the backup on the relay is untouched', sameEvent(backupOnRelay(a4.pk), b4));

// --- 5 ------------------------------------------------------------------------
console.log('\n5. A LOCAL signer, a retired backup of another seed: the derived wallet comes down');
const a5 = account();
const b5 = putBackup(a5, { createdAt: T, retired: true });
await signIn(a5, { signer: 'local' });
// The key store, as `putKey` writes it: a non-extractable AES-GCM wrap key and
// the hex key under it. A throwaway key; it never leaves the page or this run.
const skHex = Buffer.from(a5.sk).toString('hex');
const keyStored = await js(`(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('bmb-keys', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('keys')) r.result.createObjectStore('keys'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const put = (k, v) => new Promise((res, rej) => { const q = db.transaction('keys', 'readwrite').objectStore('keys').put(v, k); q.onsuccess = () => res(); q.onerror = () => rej(q.error); });
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(${JSON.stringify(skHex)}));
  await put('wrap', key); await put('nsec', { iv, ct });
  db.close();
  return 1;
})()`);
t.equal('the throwaway key is in the page\'s key store', keyStored, 1);
await endPage();
sparkBefore = sparkRequests;
await load();
const adopted5 = await page.until(`localStorage.getItem(${JSON.stringify(`bmb:spark:opted_out:${a5.npub}`)}) === '1'`, CONNECT_MS);
t.ok('the backup\'s word is adopted on this device', adopted5);
t.ok('the derived wallet was started before the read (the fast path)', sparkRequests - sparkBefore > 0, `${sparkRequests - sparkBefore} request(s)`);
const down5 = await page.until(`!!document.querySelector('button[aria-label="Connect Lightning wallet"]')`, 15000);
t.ok('...and taken down after it (the header offers to connect)', down5, `header: ${await walletLabel()}`);
await wait(3000);
t.equal('...and it stays down', await walletLabel(), 'Connect Lightning wallet');
t.ok('the retired backup is untouched: the backfill did not publish over it', sameEvent(backupOnRelay(a5.pk), b5));
t.equal('no backup event was sent for this account', backupEventsSent(a5.pk), 0);

// --- The guards -----------------------------------------------------------------
console.log('\nGuards');
t.ok('no EVENT reached a relay that is not on this machine', leaks.length === 0, JSON.stringify([...new Set(leaks)]));
t.ok('no uncaught exception in the page', pageErrors.length === 0, JSON.stringify(pageErrors));

await js(`(() => { localStorage.clear(); return 1; })()`);
await page.js(`indexedDB.deleteDatabase('bmb-keys'); 1`);
relay.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} check(s) FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);
