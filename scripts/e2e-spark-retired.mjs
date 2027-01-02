// End-to-end for THE SPARK BACKUP'S "RETIRED" TAG (issue #736): read at
// sign-in, written by a press.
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
//   2. "Restore from Nostr" still opens it, CLEARS the tag (the same content,
//      republished without it, one signature), and a reload keeps it open.
//   3. A TIMED opt-out older than an UNTAGGED backup (the wallet reopened in the
//      other app): the wallet comes back by itself, and the newer word is adopted.
//   4. The same, with an NWC wallet connected here: it stays down, and the seed
//      is never decrypted (two live wallets is how an unchosen one pays).
//   5. A LOCAL signer with a retired backup of a DIFFERENT seed: the derived
//      wallet comes up before the read (the fast path) and is taken DOWN after it.
//
// In phases 1, 3, 4 and 5 the backup on the relay stays the very event that was
// put there — same id, same tags — and the signer signs no backup: nothing at
// sign-in writes the tag, and a "no" never fell through to the login backfill,
// whose publish would REPLACE the retired backup.
//
// The write half — a press republishes the backup's own content with the tag set
// or cleared, and only when it can prove the backup is this wallet's:
//
//   6. Disconnect: the relay gets the same content with OnlyBoosts' retired
//      template, newer, from one signature; a reload leaves the wallet down.
//   7. A connected Spark REPLACED with WebLN (a stub): the same retire.
//   8. The backup was replaced by ANOTHER wallet since this one opened: Disconnect
//      writes nothing (`not-ours`), so the wallet the user now uses stays up
//      everywhere.
//   9. A SLOW relay holds that newer foreign backup, and a fast one this
//      wallet's: the sign-in's grace read opens this wallet (it never saw the
//      slow answer), and Disconnect still writes nothing, because the restamp
//      reads with no grace exit. A one-relay test cannot tell those reads apart.
//  10. A relay that never answers: the read is incomplete (`unread`), nothing is
//      written, and the wallet window says Spark is off on this device only.
//  11. The same on Restore of a retired backup: it opens, nothing is written, and
//      the Spark card says the backup still reads as turned off elsewhere.
//  12. The signer answers for ANOTHER account while the restamp reads (the slow
//      relay holds the read open): the signature is refused, and nothing is
//      written under either account — one account's ciphertext never lands at
//      another's coordinate.
//  13. This device's mark changes while the restamp reads (a later press): the
//      restamp stops before it asks the signer (`stale`).
//  14. The signer signs something other than what it was asked (the status tag
//      dropped): the restamp refuses it, as Amber's own check would, so a
//      NIP-07, bunker or local signer gets the same guard.
//
// The public relays the backup read always adds (DEFAULT_RELAYS) are blocked for
// the whole run, and the run proves the block held: a public relay that answered
// would make every read's outcome depend on the internet.
//
// NOTHING IS PUBLISHED TO A PUBLIC RELAY, and nothing is paid. Every key is a
// throwaway made here, the backups hold throwaway seeds, `bmb:relays` points the
// publish set at local relays, the app's own public relay hosts resolve to
// nothing, and an EVENT to any socket that is not on this machine fails the run. Phases 2, 3, 5 and 6-11
// start a Spark wallet against Spark's MAINNET operators (as `e2e:spark` does):
// a fresh wallet has no sats, and nothing is sent. No seed or key is printed.
//
// Needs the app running (`npm run dev`, or `npm run build && npm start`) and
// network access to Spark's operators. `SPARK_STAND_IN=1`, on a production build only, opens
// a stand-in wallet instead (scripts/spark-stand-in.mjs): no request leaves for Spark.
//
// `E2E_SHOTS=<folder>` saves the review gate's screenshots, at 1280 x 800 and
// at 390 x 844 (CDP emulation): `spark-form-*` (phase 1, the retired note),
// `wallet-retire-note-*` (phase 10) and `spark-card-reopen-note-*` (phase 11).
// Each needs a signed-in page and a backup in a set state, so
// `scripts/review-screens.mjs` cannot take them. `E2E_LIGHT=1` runs in the
// light theme and adds `-light` to the names.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, pageRefusals, requireApp, wait } from './cdp.mjs';
import { SPARK_STAND_IN } from './spark-stand-in.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';
import { readFile, writeFile } from 'node:fs/promises';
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

// Every relay host the app names (DEFAULT_RELAYS, which the backup read always
// adds, and the profile relays) resolves to nothing for this run. CDP's
// `Network.setBlockedURLs` does not stop a WebSocket (measured 2026-11-30: the
// page opened eleven public relays under it), so the block is in Chrome's own
// resolver. A public relay that answered would make each read's outcome depend
// on the internet. The guard at the end proves the block held.
const RELAY_HOSTS = [...new Set([...(await Promise.all(['nostr/relays', 'beta'].map((f) => readFile(new URL(`../lib/${f}.ts`, import.meta.url), 'utf8')))).join()
  .matchAll(/'wss:\/\/([a-z0-9.-]+)'/g)].map((m) => m[1]))];
const { page } = await launchChrome({
  name: 'sparkretired',
  args: ['--disable-gpu', `--host-resolver-rules=${RELAY_HOSTS.map((h) => `MAP ${h} ~NOTFOUND`).join(', ')}`],
});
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
let tamper = null; // when set, the stub signs tamper(template) instead of what it was asked (phase 14)

const received = []; // every EVENT a local relay was sent, with the relay's port
const relayAt = (opts) => {
  const r = createRelay({ port: 0, log: null, ...opts, refuse: (e) => { received.push({ e, port: r.port }); return null; } });
  return r;
};
const relay = relayAt({});
const PORT = relay.port = await relay.ready;
// Phase 9's slow relay answers a REQ after the sign-in read's 1500 ms grace and
// inside the 8 s window; phase 10's silent relay never answers one.
const slow = relayAt({ reqDelay: 4000 });
const SLOW = slow.port = await slow.ready;
const silent = relayAt({ reqDelay: Infinity });
const SILENT = silent.port = await silent.ready;

// Put a backup on the relay as OnlyBoosts' `backupTemplate` writes one: the `d`
// tag, then the retired tag when retired. Signed, because the page verifies.
function putBackup(acct, { createdAt, retired, on = [relay] }) {
  const seed = generateMnemonic(wordlist);
  const e = finalizeEvent({
    kind: 30078,
    created_at: createdAt,
    tags: [['d', BACKUP_D], ...(retired ? [['status', 'retired']] : [])],
    content: nip44.v2.encrypt(seed, acct.convo),
  }, acct.sk);
  for (const r of on) r.events.set(e.id, e);
  return e;
}
const backupOnRelay = (pk, r = relay) => [...r.events.values()]
  .filter((e) => e.kind === 30078 && e.pubkey === pk && e.tags.some((tg) => tg[0] === 'd' && tg[1] === BACKUP_D))
  .sort((a, b) => b.created_at - a.created_at)[0] ?? null;
const sameEvent = (a, b) => !!a && !!b && a.id === b.id && JSON.stringify(a.tags) === JSON.stringify(b.tags);
const isBackupOf = (pk) => (e) => e.kind === 30078 && e.pubkey === pk && e.tags.some((tg) => tg[0] === 'd' && tg[1] === BACKUP_D);
const backupEventsSent = (pk) => received.filter(({ e }) => isBackupOf(pk)(e)).length;
// Poll a condition on this side (the relays, the logs), not in the page.
async function untilHere(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(250); }
  return !!fn();
}

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');

// --- The publish guard --------------------------------------------------------
const LOOPBACK = /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;
const sockets = new Map();
const leaks = [];
const isAppRelay = (url) => { try { return RELAY_HOSTS.includes(new URL(url).hostname); } catch { return false; } };
page.on((m) => {
  if (m.method === 'Network.webSocketCreated') {
    sockets.set(m.params.requestId, m.params.url);
  }
  if (m.method === 'Network.webSocketFrameSent') {
    const url = sockets.get(m.params.requestId) ?? '?';
    if (!LOOPBACK.test(url) && (m.params.response?.payloadData ?? '').startsWith('["EVENT"')) leaks.push(url);
  }
});

// --- Requests to Spark (a wallet started) --------------------------------------
const SPARK_HOST = /(^|\.)(lightspark\.com|breez\.technology|flashnet\.xyz)$/;
let sparkRequests = 0;
const standIn = !!process.env.SPARK_STAND_IN;
page.on((m) => {
  if (standIn && m.method === 'Runtime.consoleAPICalled' && m.params.args?.[0]?.value === '[e2e] spark opened') sparkRequests++;
  if (m.method !== 'Network.requestWillBeSent') return;
  try { if (SPARK_HOST.test(new URL(m.params.request.url).hostname)) sparkRequests++; } catch { /* not a URL */ }
});

// The restamp's outcome word, which `markSparkBackup` logs (never more than it).
const tagLog = [];
page.on((m) => {
  if (m.method !== 'Runtime.consoleAPICalled') return;
  const text = String(m.params.args?.[0]?.value ?? '');
  const hit = /^\[spark\] backup (retired|reopened) tag: ([a-z-]+)$/.exec(text);
  if (hit) tagLog.push({ retired: hit[1] === 'retired', outcome: hit[2] });
});
async function nextOutcome(from, ms = 30000) {
  await untilHere(() => tagLog.length > from, ms);
  return tagLog[from] ? `${tagLog[from].retired ? 'retired' : 'reopened'}: ${tagLog[from].outcome}` : 'none';
}

const pageErrors = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push((m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? '').slice(0, 200));
});

// --- The NIP-07 stub, which records every decrypt it is asked for -------------
const decrypted = []; // ciphertexts the page asked the signer to decrypt
const signedBackups = []; // pubkeys of every Spark backup the signer was asked to sign
const backupSignatures = (pk) => signedBackups.filter((x) => x === pk).length;
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = who.pk;
    else if (fn === 'signEvent') {
      if (isBackupOf(who.pk)({ ...args[0], pubkey: who.pk })) signedBackups.push(who.pk);
      out = finalizeEvent(tamper ? tamper(args[0]) : args[0], who.sk);
    }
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
    ${SEEN_WHATS_NEW}
    ${standIn ? `{ ${SPARK_STAND_IN} }` : ''}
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
    // Phase 7's WebLN provider: it enables and pays nothing. about:blank has
    // no localStorage, and reading it there throws.
    let webln = false;
    try { webln = localStorage.getItem('e2e:webln') === '1'; } catch { /* about:blank */ }
    if (webln) {
      window.webln = {
        enable: async () => {},
        getInfo: async () => ({ node: { alias: 'e2e' } }),
        getBalance: async () => ({ balance: 0 }),
        sendPayment: async () => { throw new Error('e2e: this WebLN pays nothing'); },
        keysend: async () => { throw new Error('e2e: this WebLN pays nothing'); },
      };
    }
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
// A button a person can press: one with a box. A JS click reaches a button in a
// `hidden` half of the wallet card too (#806), which no person can.
const BUTTON = (text) => `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.getClientRects().length > 0)`;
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
const RETIRE_NOTE = 'Spark is turned off on this device only.';
const REOPEN_NOTE = 'Spark is open on this device, but its backup on Nostr still says it is turned off';
const dialogText = () => js(`document.querySelector('[role="dialog"]')?.innerText ?? ''`);
const noteShown = (text = RETIRED_NOTE) => js(`(document.querySelector('[role="dialog"]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`);
const MANAGE = `!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`;
// The review gate's numbers for a note: the page's width against the screen's,
// the note's box, and every control under 24 x 24.
const noteBox = (text) => js(`(() => {
  const d = document.querySelector('[role="dialog"]');
  const n = [...d.querySelectorAll('div')].filter((x) => x.textContent.replace(/\\s+/g, ' ').startsWith(${JSON.stringify(text)})).pop();
  const r = n ? n.getBoundingClientRect() : { width: 0, height: 0 };
  const small = [...d.querySelectorAll('button, input, textarea')].map((el) => { const b = el.getBoundingClientRect(); return { name: (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24), w: Math.round(b.width), h: Math.round(b.height) }; }).filter((x) => x.w > 0 && (x.w < 24 || x.h < 24));
  return JSON.stringify({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, note: { w: Math.round(r.width), h: Math.round(r.height) }, small });
})()`);
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
// Shoot the open wallet window at both sizes and check the phone width.
async function shootBoth(name, text) {
  await shoot(`${name}-desktop`);
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await wait(500);
  t.ok(`phone: the note is on screen (${name})`, await noteShown(text));
  t.ok(`phone: the window with the note does not scroll sideways (${name})`, (await overflowPx()) <= 0, `overflow ${await overflowPx()}px`);
  await shoot(`${name}-phone`);
  if (SHOTS) console.log(`         ${name} phone: ${await noteBox(text)}`);
  await send('Emulation.setDeviceMetricsOverride', DESKTOP);
  await wait(500);
}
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
  const relays = (extra.relays ?? [PORT]).map((p) => `ws://127.0.0.1:${p}`);
  await js(`(() => {
    localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(relays))});
    if (${!!extra.webln}) localStorage.setItem('e2e:webln', '1');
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
await send('Emulation.setDeviceMetricsOverride', DESKTOP);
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
await shootBoth('spark-form', RETIRED_NOTE);
t.ok('the backup on the relay is untouched (same id, still retired)', sameEvent(backupOnRelay(a1.pk), b1));
t.equal('the signer signed no backup at sign-in', backupSignatures(a1.pk), 0);

// --- 2 ------------------------------------------------------------------------
console.log('\n2. "Restore from Nostr" still opens it, clears the tag, and a reload keeps it open');
let logAt = tagLog.length;
t.ok('Restore from Nostr is pressed', await click('Restore from Nostr'));
const restored2 = await page.until(`!document.querySelector('[role="dialog"]')`, CONNECT_MS);
t.ok('the wallet connects (the window closes itself)', restored2);
t.ok('the signer decrypted the seed on the press', decrypted.includes(b1.content));
const m2 = await mark(a1);
t.ok('the press is recorded as newer than the tag (opted_out = 0, later time)', m2.out === '0' && Number(m2.at) > T * 1000, JSON.stringify(m2));
t.equal('the tag is cleared on Nostr', await nextOutcome(logAt), 'reopened: stamped');
const e2 = backupOnRelay(a1.pk);
t.ok('the relay holds the SAME content, republished', !!e2 && e2.id !== b1.id && e2.content === b1.content);
t.equal('...with no retired tag', e2?.tags, [['d', BACKUP_D]]);
t.ok('...newer than the retired backup', !!e2 && e2.created_at > b1.created_at);
t.equal('...from one signature', backupSignatures(a1.pk), 1);
t.equal('the device records the restamped event as its backup', (await ls(`bmb:spark:backup:${a1.npub}`))?.split(':')[0], e2?.id);
await load();
t.ok('after a reload the wallet comes back by itself', await page.until(MANAGE, CONNECT_MS));
t.equal('...and the sign-in signed nothing more', backupSignatures(a1.pk), 1);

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
t.equal('the signer signed no backup at sign-in', backupSignatures(a3.pk), 0);
t.equal('the sign-in records the backup it opened as this device\'s', (await ls(`bmb:spark:backup:${a3.npub}`))?.split(':')[0], b3.id);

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
t.equal('the signer signed no backup at sign-in', backupSignatures(a4.pk), 0);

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
t.equal('nothing recorded a backup this device never opened', await ls(`bmb:spark:backup:${a5.npub}`), null);

// The write half. Each phase opens a wallet at sign-in from an untagged backup
// (or leaves a retired one down), then presses.
async function openedAtSignIn(acct, backup, extra) {
  await signIn(acct, extra);
  await load();
  const up = await page.until(MANAGE, CONNECT_MS);
  t.ok('the wallet comes back at sign-in', up);
  t.ok('...from the backup put there', decrypted.includes(backup.content));
  return up;
}
// Disconnect is on the "Backup and disconnect" screen (#806), as a person reaches it:
// the row first, then the button.
const SETTINGS_ROW = `document.querySelector('[role="dialog"] [data-wallet-row="settings"]')`;
async function pressDisconnect() {
  await openWallet();
  if (!(await page.until(`!!${SETTINGS_ROW}`, 10000))) return false;
  await js(`(() => { ${SETTINGS_ROW}.click(); return 1; })()`);
  return click('Disconnect');
}

// --- 6 ------------------------------------------------------------------------
console.log('\n6. Disconnect: the backup is tagged retired, with its own content');
const a6 = account();
const b6 = putBackup(a6, { createdAt: T, retired: false });
await openedAtSignIn(a6, b6);
t.equal('the sign-in records it as this device\'s backup', (await ls(`bmb:spark:backup:${a6.npub}`))?.split(':')[0], b6.id);
logAt = tagLog.length;
t.ok('Disconnect is pressed', await pressDisconnect());
t.equal('the backup is tagged on Nostr', await nextOutcome(logAt), 'retired: stamped');
const e6 = backupOnRelay(a6.pk);
t.ok('the relay holds the SAME content, republished', !!e6 && e6.id !== b6.id && e6.content === b6.content);
t.equal('...with OnlyBoosts\' retired template', e6?.tags, [['d', BACKUP_D], ['status', 'retired']]);
t.ok('...newer than the backup it replaced', !!e6 && e6.created_at > b6.created_at);
t.equal('...from one signature', backupSignatures(a6.pk), 1);
t.equal('this device is opted out', (await mark(a6)).out, '1');
t.ok('the window does not say "this device only"', !(await noteShown(RETIRE_NOTE)));
await closeWallet();
await load();
await wait(VERDICT_MS / 2);
t.equal('after a reload the wallet stays down', await walletLabel(), 'Connect Lightning wallet');
t.equal('...and the sign-in signed nothing more', backupSignatures(a6.pk), 1);

// --- 7 ------------------------------------------------------------------------
console.log('\n7. A connected Spark replaced with WebLN: the same retire');
const a7 = account();
const b7 = putBackup(a7, { createdAt: T, retired: false });
await openedAtSignIn(a7, b7, { webln: true });
logAt = tagLog.length;
await openWallet();
t.ok('Switch wallet is pressed', await click('Switch wallet →'));
const weblnRow = await page.until(`[...document.querySelectorAll('[role="dialog"] button.card')].some((b) => /WebLN/.test(b.textContent))`, 5000);
if (weblnRow) await js(`(() => { [...document.querySelectorAll('[role="dialog"] button.card')].find((b) => /WebLN/.test(b.textContent)).click(); return 1; })()`);
t.ok('WebLN is picked', weblnRow);
t.equal('the replaced Spark\'s backup is tagged on Nostr', await nextOutcome(logAt), 'retired: stamped');
const e7 = backupOnRelay(a7.pk);
t.ok('...the same content, retired', !!e7 && e7.content === b7.content && JSON.stringify(e7.tags) === JSON.stringify([['d', BACKUP_D], ['status', 'retired']]));
t.equal('...from one signature', backupSignatures(a7.pk), 1);
t.equal('this device is opted out', (await mark(a7)).out, '1');

// --- 8 ------------------------------------------------------------------------
console.log('\n8. The backup was replaced by ANOTHER wallet since: Disconnect writes nothing');
const a8 = account();
const b8 = putBackup(a8, { createdAt: T, retired: false });
await openedAtSignIn(a8, b8);
// Replaced on another device or in OnlyBoosts: a newer backup of another seed.
relay.events.delete(b8.id);
const b8x = putBackup(a8, { createdAt: T + 60, retired: false });
logAt = tagLog.length;
t.ok('Disconnect is pressed', await pressDisconnect());
t.equal('the backup is not this wallet\'s, so it is left alone', await nextOutcome(logAt), 'retired: not-ours');
t.ok('the other wallet\'s backup is untouched', sameEvent(backupOnRelay(a8.pk), b8x));
t.equal('the signer signed no backup', backupSignatures(a8.pk), 0);
t.equal('no backup event was sent', backupEventsSent(a8.pk), 0);
// `not-ours` cannot tell another wallet from this seed backed up again (NIP-44
// is random), so the window says the backup was left unmarked: true either way.
t.ok('the window says the backup was not marked (this device only)', await page.until(`(document.querySelector('[role="dialog"]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(RETIRE_NOTE)})`, 5000));
t.equal('this device is still opted out', (await mark(a8)).out, '1');

// --- 9 ------------------------------------------------------------------------
console.log('\n9. A SLOW relay holds a newer foreign backup: the restamp waits for it');
const a9 = account();
const b9 = putBackup(a9, { createdAt: T, retired: false, on: [relay, slow] });
const b9x = putBackup(a9, { createdAt: T + 60, retired: false, on: [slow] });
await openedAtSignIn(a9, b9, { relays: [PORT, SLOW] });
t.ok('the sign-in\'s grace read never saw the slow relay\'s newer backup (the precondition)', !decrypted.includes(b9x.content));
logAt = tagLog.length;
t.ok('Disconnect is pressed', await pressDisconnect());
t.equal('the full read finds the newer foreign backup, so nothing is written', await nextOutcome(logAt), 'retired: not-ours');
t.ok('the fast relay still holds this wallet\'s untagged backup', sameEvent(backupOnRelay(a9.pk), b9));
t.ok('the slow relay still holds the foreign backup', sameEvent(backupOnRelay(a9.pk, slow), b9x));
t.equal('the signer signed no backup', backupSignatures(a9.pk), 0);
t.equal('no backup event was sent to either relay', backupEventsSent(a9.pk), 0);

// --- 10 -----------------------------------------------------------------------
console.log('\n10. A relay that never answers: nothing is written, and the window says so');
const a10 = account();
const b10 = putBackup(a10, { createdAt: T, retired: false });
await openedAtSignIn(a10, b10, { relays: [PORT, SILENT] });
logAt = tagLog.length;
t.ok('Disconnect is pressed', await pressDisconnect());
t.equal('the read is incomplete, so nothing is written', await nextOutcome(logAt), 'retired: unread');
t.ok('the backup is untouched', sameEvent(backupOnRelay(a10.pk), b10));
t.equal('the signer signed no backup', backupSignatures(a10.pk), 0);
t.equal('no backup event was sent', backupEventsSent(a10.pk), 0);
t.ok('the window says Spark is off on this device only', await page.until(`(document.querySelector('[role="dialog"]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(RETIRE_NOTE)})`, 5000), (await dialogText()).slice(0, 160));
await shootBoth('wallet-retire-note', RETIRE_NOTE);
await closeWallet();

// --- 11 -----------------------------------------------------------------------
console.log('\n11. The same on Restore of a retired backup: it opens, and the card says so');
const a11 = account();
const b11 = putBackup(a11, { createdAt: T, retired: true });
await signIn(a11, { relays: [PORT, SILENT] });
await load();
t.ok('the retired backup is left down at sign-in', await page.until(`localStorage.getItem(${JSON.stringify(`bmb:spark:opted_out:${a11.npub}`)}) === '1'`, VERDICT_MS));
await openWallet();
t.ok('the picker offers Spark', await pickSpark());
logAt = tagLog.length;
t.ok('Restore from Nostr is pressed', await click('Restore from Nostr'));
t.ok('the wallet opens (the window closes itself)', await page.until(`!document.querySelector('[role="dialog"]')`, CONNECT_MS));
t.equal('the read is incomplete, so the tag stays', await nextOutcome(logAt), 'reopened: unread');
t.ok('the backup is untouched (still retired)', sameEvent(backupOnRelay(a11.pk), b11));
t.equal('the signer signed no backup', backupSignatures(a11.pk), 0);
await openWallet();
t.ok('the Spark card says the backup still reads as turned off', await noteShown(REOPEN_NOTE), (await dialogText()).slice(0, 160));
await shootBoth('spark-card-reopen-note', REOPEN_NOTE);
await closeWallet();

// --- 12 -----------------------------------------------------------------------
console.log('\n12. The signer answers for ANOTHER account mid-read: nothing is written');
const a12 = account();
const a12b = account();
const b12 = putBackup(a12, { createdAt: T, retired: false, on: [relay, slow] });
const b12b = putBackup(a12b, { createdAt: T, retired: false, on: [relay, slow] });
await openedAtSignIn(a12, b12, { relays: [PORT, SLOW] });
logAt = tagLog.length;
t.ok('Disconnect is pressed', await pressDisconnect());
// The restamp starts once the mark is written; the slow relay then holds its
// read open for 4 s, and the signer switches accounts inside that window.
t.ok('the mark is written (the restamp is reading)', await page.until(`localStorage.getItem(${JSON.stringify(`bmb:spark:opted_out:${a12.npub}`)}) === '1'`, 10000));
who = a12b;
t.equal('the other account\'s signature is refused', await nextOutcome(logAt), 'retired: unsent');
t.ok('...and the window says the mark stayed on this device', await page.until(`(document.querySelector('[role="dialog"]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(RETIRE_NOTE)})`, 5000));
t.equal('nothing was written under this account', backupEventsSent(a12.pk), 0);
t.equal('...nor under the other one', backupEventsSent(a12b.pk), 0);
t.ok('this account\'s backup is untouched', sameEvent(backupOnRelay(a12.pk), b12) && sameEvent(backupOnRelay(a12.pk, slow), b12));
t.ok('the other account\'s backup is untouched', sameEvent(backupOnRelay(a12b.pk), b12b) && sameEvent(backupOnRelay(a12b.pk, slow), b12b));
who = a12;
await closeWallet();

// --- 13 -----------------------------------------------------------------------
console.log('\n13. This device\'s mark changes mid-read: the restamp stops before it signs');
const a13 = account();
const b13 = putBackup(a13, { createdAt: T, retired: false, on: [relay, slow] });
await openedAtSignIn(a13, b13, { relays: [PORT, SLOW] });
logAt = tagLog.length;
t.ok('Disconnect is pressed', await pressDisconnect());
t.ok('the mark is written (the restamp is reading)', await page.until(`localStorage.getItem(${JSON.stringify(`bmb:spark:opted_out:${a13.npub}`)}) === '1'`, 10000));
// What a Restore press writes: a newer '0'.
await js(`(() => {
  localStorage.setItem(${JSON.stringify(`bmb:spark:opted_out:${a13.npub}`)}, '0');
  localStorage.setItem(${JSON.stringify(`bmb:spark:mark_at:${a13.npub}`)}, String(Date.now()));
  return 1;
})()`);
t.equal('the overtaken press writes nothing', await nextOutcome(logAt), 'retired: stale');
t.equal('the signer was not asked to sign a backup', backupSignatures(a13.pk), 0);
t.equal('no backup event was sent', backupEventsSent(a13.pk), 0);
t.ok('the backup is untouched', sameEvent(backupOnRelay(a13.pk), b13) && sameEvent(backupOnRelay(a13.pk, slow), b13));
await closeWallet();

// --- 14 -----------------------------------------------------------------------
console.log('\n14. The signer signs another template: the restamp refuses it');
const a14 = account();
const b14 = putBackup(a14, { createdAt: T, retired: false });
await openedAtSignIn(a14, b14);
logAt = tagLog.length;
tamper = (tpl) => ({ ...tpl, tags: tpl.tags.filter((x) => x[0] !== 'status') });
t.ok('Disconnect is pressed', await pressDisconnect());
t.equal('a signature over another template is refused', await nextOutcome(logAt), 'retired: unsent');
tamper = null;
t.ok('...and the window says the mark stayed on this device', await page.until(`(document.querySelector('[role="dialog"]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(RETIRE_NOTE)})`, 5000));
t.equal('no backup event was sent', backupEventsSent(a14.pk), 0);
t.ok('the backup is untouched', sameEvent(backupOnRelay(a14.pk), b14));
await closeWallet();

// --- The guards -----------------------------------------------------------------
console.log('\nGuards');
// The test fence takes these sockets before Chrome's resolver does, so its list has the tries.
const publicTried = new Set(pageRefusals.filter((x) => x.startsWith('socket ') && isAppRelay(x.slice(7))));
t.ok('no EVENT reached a relay that is not on this machine', leaks.length === 0, JSON.stringify([...new Set(leaks)]));
t.ok(`the page did try the app's public relays (${RELAY_HOSTS.length} hosts blocked), so the block was tested`, publicTried.size > 0, `${publicTried.size} tried`);
t.equal('...and every socket of the page is on this machine', [...sockets.values()].filter((u) => !LOOPBACK.test(u)), []);
t.equal('no restamp reached the relay that never answered', received.filter(({ port, e }) => port === SILENT && e.kind === 30078 && e.tags.some((tg) => tg[0] === 'd' && tg[1] === BACKUP_D)).length, 0);
t.ok('no uncaught exception in the page', pageErrors.length === 0, JSON.stringify(pageErrors));

await js(`(() => { localStorage.clear(); return 1; })()`);
await page.js(`indexedDB.deleteDatabase('bmb-keys'); 1`);
relay.close(); slow.close(); silent.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} check(s) FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);
