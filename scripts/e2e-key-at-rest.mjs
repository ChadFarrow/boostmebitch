// WHAT THE LOCAL KEY STORE DOES AND DOES NOT STOP (#877, item 1).
//
// Usage:
//   npm run dev                                       # in another terminal
//   APP_URL=http://127.0.0.1:5123 npm run e2e:keyatrest
//
// `lib/nostr/local-key-store.ts` keeps a pasted or derived nsec in IndexedDB,
// encrypted under a non-extractable AES-GCM key. Its header once said that this
// limits a script running on the origin to USING the key while the tab is open.
// That was wrong, and a text fix has no honest fail-old test, so this measures
// the corrected claim on the real store, written by the real sign-in:
//
//   1. A pasted nsec (the sign-in the iOS app offers) signs the app in with the
//      local signer, and no copy of the key is in localStorage, sessionStorage
//      or a cookie, in any encoding (what the store DOES stop: a scrape).
//   2. `exportKey` and `wrapKey` on the stored AES key are refused (what the
//      non-extractable flag DOES stop).
//   3. A script on this origin that knows the store's layout opens `bmb-keys`,
//      calls `decrypt()` with the stored handle, and holds the nsec — no tab
//      focus, no prompt, no user action (what it does NOT stop). That is why
//      the docs send a real balance to a NIP-07 extension or a NIP-46 bunker,
//      and why a `script-src` CSP is the defence that matters.
//
// NOTHING LEAVES THE MACHINE: a throwaway key, a relay on this machine, and
// Chrome resolves no host but this one.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:3000'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const t = checker();
const sk = generateSecretKey();
const skHex = Buffer.from(sk).toString('hex');
const nsec = nip19.nsecEncode(sk);
const npub = nip19.npubEncode(getPublicKey(sk));

const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;

const browser = await launchChrome({
  name: 'key-at-rest',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
// Only the iOS app offers the pasted key (e2e:accountswitch does the same).
await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true };` });

await send('Page.navigate', { url: `${APP}/manifest.json` }); // this origin, with no app running on it
await until('document.readyState === "complete"');
await js(`(async () => {
  localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
  return 1;
})()`);

// ---- 1. the real sign-in writes the store -----------------------------------
console.log('--- 1. a pasted nsec signs in, and no copy is in plain storage ---');
await send('Page.navigate', { url: `${APP}/` });
const signInMenu = `() => [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
const nostrRow = `() => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`;
const pasteRow = `() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes('Paste your nsec'))`;
const signInBtn = `() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Sign in')`;
const press = (steps, ms = 12000) => js(`(async () => {
  const end = Date.now() + ${ms};
  for (const find of [${steps.join(',')}]) {
    let el = null;
    while (!(el = find()) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    if (!el) return 'missing: ' + find.toString().slice(0, 120);
    el.click();
  }
  return 'ok';
})()`);
await until(`!!(${signInMenu})()`, 45000);
await wait(2500); // a press before React is ready goes nowhere
t.equal('the sign-in menu reaches the nsec field', await press([signInMenu, nostrRow, pasteRow]), 'ok');
await until(`!!document.querySelector('input[aria-label="nsec"]')`, 8000);
await js(`(() => { const el = document.querySelector('input[aria-label="nsec"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(nsec)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
t.equal('...and Sign in is pressed', await press([signInBtn]), 'ok');
t.ok('signed in with the local signer', await until(`localStorage.getItem('bmb:signer') === 'local'`, 15000));
t.equal('...as the throwaway account', await js(`localStorage.getItem('bmb:npub')`), npub);
// putKey runs after the signer is set; wait for its record rather than a fixed time.
const stored = await until(`new Promise((resolve) => {
  const open = indexedDB.open('bmb-keys', 1);
  open.onupgradeneeded = () => { open.transaction.abort(); resolve(false); };
  open.onerror = () => resolve(false);
  open.onsuccess = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains('keys')) { db.close(); resolve(false); return; }
    const q = db.transaction('keys', 'readonly').objectStore('keys').get('nsec');
    q.onsuccess = () => { db.close(); resolve(!!q.result); };
    q.onerror = () => { db.close(); resolve(false); };
  };
})`, 10000);
t.ok('the key store holds an encrypted record', stored === true);

const plain = await js(`JSON.stringify({
  local: Object.entries(localStorage), session: Object.entries(sessionStorage), cookie: document.cookie,
})`);
const b64 = Buffer.from(sk).toString('base64');
const b64url = Buffer.from(sk).toString('base64url');
for (const [label, needle] of [['hex', skHex], ['nsec', nsec], ['base64', b64], ['base64url', b64url]]) {
  t.ok(`no ${label} copy of the key in localStorage, sessionStorage or a cookie`, !plain.includes(needle));
}

// ---- 2 and 3. what the wrap stops, and what it does not ----------------------
console.log('--- 2. the stored AES key cannot be exported; 3. it can be USED ---');
const probe = await js(`new Promise((resolve) => {
  const open = indexedDB.open('bmb-keys', 1);
  open.onsuccess = () => {
    const db = open.result;
    const store = db.transaction('keys', 'readonly').objectStore('keys');
    const wrapQ = store.get('wrap');
    const nsecQ = store.get('nsec');
    nsecQ.onsuccess = async () => {
      const wrap = wrapQ.result; const rec = nsecQ.result; const out = {};
      db.close();
      out.extractable = wrap?.extractable;
      try { await crypto.subtle.exportKey('raw', wrap); out.exported = true; } catch { out.exported = false; }
      try {
        const kek = await crypto.subtle.generateKey({ name: 'AES-KW', length: 256 }, false, ['wrapKey']);
        await crypto.subtle.wrapKey('raw', wrap, kek, 'AES-KW'); out.wrapped = true;
      } catch { out.wrapped = false; }
      try {
        const plainKey = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, wrap, rec.ct);
        out.decrypted = new TextDecoder().decode(plainKey);
      } catch { out.decrypted = null; }
      resolve(out);
    };
    nsecQ.onerror = () => { db.close(); resolve({ error: String(nsecQ.error) }); };
  };
  open.onerror = () => resolve({ error: String(open.error) });
})`);
t.equal('the stored AES key is marked non-extractable', probe.extractable, false);
t.equal('exportKey on it is refused', probe.exported, false);
t.equal('wrapKey on it is refused', probe.wrapped, false);
t.ok('a script ON THIS ORIGIN decrypts the record with the stored handle and holds the nsec (what the wrap does NOT stop)',
  probe.decrypted === skHex, probe.decrypted === null ? 'decrypt failed' : 'decrypted something else');

// ---- clean up ------------------------------------------------------------------
await js(`(async () => {
  localStorage.clear(); sessionStorage.clear();
  await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
  return 1;
})()`).catch(() => {});
relay.close();
await browser.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} check(s) FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);
