// The browser extension's account check (<NostrAuth>'s focus check) acts only
// for the account it started for.
//
// Usage:
//   npm run dev                                         # in another terminal
//   APP_URL=http://127.0.0.1:5123 npm run e2e:extrecheck
//
// WHAT IT GUARDS. Signed in with a NIP-07 extension and no polyfill signer, the
// app asks the extension for its key when the window gets the focus. Another
// key: it asks again and signs in with it; the second answer fails (locked,
// denied): it signs out. Both answers are awaited, and the check stopped only
// on `cancelled`, which turns true when React re-runs the effect for a new
// account. Between a store change and that commit, a refusal signed out the
// account that had just become active (review gate, PR #787, security note).
//
// WHAT THIS DRIVES. The real app with one `window.nostr` in the page, whose key
// answers the test sets (`window.__ext.queue`), a relay on this machine, and
// Chrome started so that no other host resolves.
//   1. The extension reports another account and refuses it: signed out, and the app
//      says so, with the name of the account and one line in the bug report's log.
//   2. The extension reports another account and gives it: the app switches.
//   3. The extension reports another account and holds its second answer. The
//      store's account then becomes B in the same microtask run as the refusal,
//      before React commits, at K = 0..4 microtasks after the app's own
//      reaction to it. B stays signed in at every K. The store is reached
//      through the dev build's webpack runtime; nothing else does that.
// NOTHING reaches a public relay, Podcast Index or a real account.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:3000'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const t = checker();
const account = () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk) };
};
const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;

// ---- the browser and its extension ------------------------------------------
let active = null; // the account the extension answers for when no queued answer is set
let send; let js; let until;
let browser = null;

async function freshBrowser() {
  await browser?.close();
  browser = await launchChrome({
    name: 'extension-recheck',
    args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const { page } = browser;
  ({ send, until } = page);
  js = page.jsOrThrow;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  page.on(async (m) => {
    if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
    const { rid, fn, args } = JSON.parse(m.params.payload);
    const who = active;
    let out = null;
    let err = null;
    try {
      if (fn === 'getPublicKey') out = who.pk;
      else if (fn === 'signEvent') out = finalizeEvent(args[0], who.sk);
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
      else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
  });
  // getPublicKey takes the next queued answer first: { to: <hex> } answers that
  // key, 'refuse' rejects at once, 'hold' returns a promise the test rejects.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.__ext = { queue: [], asked: 0, held: null };
    window.nostr = {
      getPublicKey: () => {
        window.__ext.asked++;
        const step = window.__ext.queue.shift();
        if (!step) return call('getPublicKey');
        if (step === 'refuse') return Promise.reject(new Error('the extension is locked'));
        if (step === 'hold') {
          let reject; const p = new Promise((_, r) => { reject = r; });
          window.__ext.held = { p, reject };
          return p;
        }
        return Promise.resolve(step.to);
      },
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
    };
  })();` });
}

// The store, through the dev build's webpack runtime (test only).
const STORE = `(() => { let req = null; self.webpackChunk_N_E.push([[Symbol('e2e')], {}, (r) => { req = r; }]);
  const k = Object.keys(req.c).find((x) => /lib\\/store\\.ts$/.test(x)); return req.c[k].exports.useApp; })()`;
const TRIGGER = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`;
const storePubkey = () => js(`${STORE}.getState().identity?.pubkey ?? null`);

/** A page load signed in as `who` with the extension (no polyfill signer). */
async function loadAs(who) {
  active = who;
  await freshBrowser();
  await send('Page.navigate', { url: `${APP}/manifest.json` }); // this origin, with no app running on it
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(who.npub)});
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/` });
  t.ok('signed in from the saved account', await until(`!!(${TRIGGER})`, 45000));
  await wait(3000); // whatever the load started has settled
}

/** Give the window the focus, as a return to the tab does. */
const focus = () => js(`window.dispatchEvent(new Event('focus')), 1`);

// ===========================================================================
{
  console.log('\n1. The extension reports another account and refuses it');
  const A = account();
  const C = account();
  await loadAs(A);
  await js(`window.__ext.queue.push({ to: ${JSON.stringify(C.pk)} }, 'refuse'), 1`);
  await focus();
  t.ok('the check asked the extension twice', await until(`window.__ext.asked >= 2 && window.__ext.queue.length === 0`, 5000));
  t.ok('signed out', await until(`!localStorage.getItem('bmb:npub')`, 5000));
  t.equal('...and the store holds nobody', await storePubkey(), null);
  const said = await js(`document.querySelector('[data-signed-out-notice]')?.innerText ?? ''`);
  t.ok('the app says whose account it was, why, and what to do',
    said.includes(nip19.npubEncode(A.pk).slice(0, 6)) && /browser extension uses another account/.test(said) && /Sign in again/.test(said), said);
  const log = await js(`localStorage.getItem('bmb:plog:device') ?? ''`);
  t.equal('one line in the log says which way', (log.match(/signer\.end [^"]*/g) ?? []).join(' | '), 'signer.end via=ext way=otherkey');
}

{
  console.log('\n2. The extension reports another account and gives it');
  const A = account();
  const C = account();
  await loadAs(A);
  active = C;
  await js(`window.__ext.queue.push({ to: ${JSON.stringify(C.pk)} }, { to: ${JSON.stringify(C.pk)} }), 1`);
  await focus();
  t.ok('the app switches to it', await until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(C.npub)}`, 5000));
  t.equal('...in the store too', await storePubkey(), C.pk);
}

for (let K = 0; K <= 4; K++) {
  console.log(`\n3.${K} The store's account becomes B while the refusal is on its way (K = ${K})`);
  const A = account();
  const B = account();
  const C = account();
  await loadAs(A);
  await js(`window.__ext.queue.push({ to: ${JSON.stringify(C.pk)} }, 'hold'), 1`);
  await focus();
  t.ok('the check waits for the second answer', await until(`!!window.__ext.held`, 5000));
  // The app's own reaction to the held promise was registered first; this one
  // runs right after it, K microtasks later sets B, and React has not committed.
  const who = await js(`(async () => {
    const useApp = ${STORE};
    const { p, reject } = window.__ext.held;
    const setB = () => useApp.getState().setIdentity({ pubkey: ${JSON.stringify(B.pk)}, npub: ${JSON.stringify(B.npub)} });
    if (${K} === 0) p.catch(setB);
    else { let c = p.catch(() => {}); for (let i = 1; i < ${K}; i++) c = c.then(() => {}); c.then(setB); }
    reject(new Error('the extension is locked'));
    await new Promise((r) => setTimeout(r, 1500));
    return useApp.getState().identity?.pubkey ?? null;
  })()`);
  t.equal('B is still signed in: the check for A did nothing to B', who, B.pk);
}

await browser?.close();
relay.close?.();
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
