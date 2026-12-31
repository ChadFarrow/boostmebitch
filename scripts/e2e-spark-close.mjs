// The wallet of an account closes at once when the account leaves, in the real app.
//
// Usage, on a PRODUCTION build (scripts/spark-stand-in.mjs finds the SDK only there):
//   npm run e2e -- only sparkclose
//   APP_URL=http://127.0.0.1:4040 npm run e2e:sparkclose
//
// `check:sparkclose` pins the modules under Node. This drives what it cannot: the app's own
// sign-out and sign-in buttons, the restore of a wallet from its backup, the header and the wallet
// window. Two throwaway accounts stand behind one `window.nostr`: A has a Spark and an NWC backup
// on the local relay, B has nothing.
//
//   1. The cleanup of the Spark SDK never ends. A signs out, B signs in: no wallet. A signs in
//      again: the wallet is back.
//   2. A signs out while its wallet is still opening, and it opens after B signed in: no wallet.
//   3. A signs out while the extension still decrypts its two backups, and the answers come after B
//      signed in: neither wallet opens.
//
// Spark is a stand-in, no wallet is real and nothing is paid. No host but this machine resolves.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { SPARK_STAND_IN } from './spark-stand-in.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

const APP = localAppUrl('http://127.0.0.1:3000'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. See the top of this file.`);
const t = checker();
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

const account = () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk), convo: nip44.v2.utils.getConversationKey(sk, pk) };
};
const backup = (who, d, text) => {
  const ev = finalizeEvent({ kind: 30078, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['d', d]], content: nip44.v2.encrypt(text, who.convo) }, who.sk);
  relay.events.set(ev.id, ev);
};

let active = null; // the account that the extension answers for
let holdDecrypt = false;
let held = [];
const browser = await launchChrome({ name: 'spark-close', args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  const who = active;
  const answer = async () => {
    let out = null; let err = null;
    try {
      if (fn === 'getPublicKey') out = who.pk;
      else if (fn === 'signEvent') out = finalizeEvent(args[0], who.sk);
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
      else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
  };
  if (fn === 'nip44.decrypt' && holdDecrypt) held.push(answer); else await answer();
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${SEEN_WHATS_NEW}
  { ${SPARK_STAND_IN} }
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = {
    getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
    nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
  };
})();` });

const TRIGGER = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`;
const MENU = `[...document.querySelectorAll('[role="menu"]')].find((m) => /sign out/i.test(m.innerText || ''))`;
/** Press the app's buttons one after another, as fast as they render. */
const press = (steps, ms = 12000) => js(`(async () => {
  const end = Date.now() + ${ms};
  for (const find of [${steps.join(',')}]) {
    let el = null;
    while (!(el = find()) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    if (!el) return 'missing: ' + find.toString().slice(0, 120);
    el.click();
  }
  return 'ok';
})()`);
const signOut = async () => {
  const pressed = await press([
    `() => ${MENU} ? document.createElement('i') : ${TRIGGER}`,
    `() => [...(${MENU}?.querySelectorAll('button') ?? [])].find((b) => /^sign out$/i.test(b.textContent.trim()))`,
    // "Still saving" comes only when something is on its way.
    `() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Sign out anyway') ?? (!localStorage.getItem('bmb:npub') ? document.createElement('i') : null)`,
  ]);
  return pressed === 'ok' && until(`!localStorage.getItem('bmb:npub')`, 5000);
};
const signIn = async (who) => {
  active = who;
  await press([
    `() => [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`,
    `() => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`,
    `() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Browser Extension'))`,
  ]);
  return until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(who.npub)} && !!${TRIGGER}`, 15000);
};
const CONNECT = 'button[aria-label="Connect Lightning wallet"]';
const MANAGE = 'button[aria-label="Manage Lightning wallet"]';
const shows = (button, ms = 20000) => until(`!!document.querySelector(${JSON.stringify(button)})`, ms);
/** What the wallet window opens with: 'picker', or the wallet that it says is connected. */
async function walletWindow() {
  await js(`(document.querySelector(${JSON.stringify(`${CONNECT}, ${MANAGE}`)}).click(), 1)`);
  await until(`!!document.querySelector('[role="dialog"]')`, 5000);
  await wait(500);
  const seen = await js(`[...document.querySelectorAll('[role="dialog"] button.card')].some((b) => /Spark/.test(b.textContent)) ? 'picker' : 'wallet'`);
  await js(`(document.querySelector('[role="dialog"] [aria-label="Close"]')?.click(), 1)`);
  await until(`!document.querySelector('[role="dialog"]')`, 3000);
  return seen;
}
const count = (name) => js(`window[${JSON.stringify(name)}] ?? 0`);

/** A new page of the app with `A` signed in, and `flags` for the stand-in. */
async function start(flags = []) {
  const A = account(); const B = account();
  backup(A, 'boostmebitch:wallet:spark', generateMnemonic(wordlist));
  held = [];
  active = A;
  await send('Page.navigate', { url: `${APP}/robots.txt` }); // this origin, with no app running on it
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([RELAY]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(A.npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    for (const f of ${JSON.stringify(flags)}) localStorage.setItem(f, '1');
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/` });
  await until(`!!${TRIGGER}`, 45000);
  return { A, B };
}

console.log('\n1. The cleanup of the wallet never ends');
{
  const { A, B } = await start(['e2e:slowclose']);
  t.ok('A\'s wallet comes back from its backup', await shows(MANAGE, 40000) && (await count('__sparkOpened')) === 1);
  t.ok('A signs out', await signOut());
  t.equal('the header shows no wallet', await js(`!!document.querySelector(${JSON.stringify(MANAGE)})`), false);
  t.equal('the SDK was told to clean up, one time', await count('__sparkCleaned'), 1);
  t.ok('B signs in', await signIn(B));
  t.ok('the header offers to connect a wallet', await shows(CONNECT));
  t.equal('...and so does the wallet window', await walletWindow(), 'picker');
  t.ok('B signs out, and A signs in again', await signOut() && await signIn(A));
  t.ok('A\'s wallet is back', await shows(MANAGE, 40000) && (await count('__sparkOpened')) === 2);
  t.equal('...in the wallet window too', await walletWindow(), 'wallet');
}

console.log('\n2. The wallet is still opening at the sign-out');
{
  const { A, B } = await start(['e2e:hold1']);
  t.ok('A\'s wallet starts to open', await until('!!window.__sparkGo', 40000));
  t.ok('A signs out, and B signs in', await signOut() && await signIn(B));
  await js('(window.__sparkHold = false, window.__sparkGo(), 1)');
  t.ok('the SDK answers now, and is cleaned up', await until('window.__sparkOpened === 1 && window.__sparkCleaned === 1', 10000), JSON.stringify([await count('__sparkOpened'), await count('__sparkCleaned')]));
  t.ok('the header offers to connect a wallet', await shows(CONNECT));
  t.equal('...and so does the wallet window', await walletWindow(), 'picker');
  t.ok('B signs out, and A signs in again', await signOut() && await signIn(A));
  t.ok('A\'s wallet opens', await shows(MANAGE, 40000));
}

console.log('\n3. The extension answers for the backups after the sign-out');
{
  holdDecrypt = true;
  const { A, B } = await start();
  // The restore of Spark and of NWC ask in the same load; the NWC one is seen by its own text below.
  backup(A, 'boostmebitch:wallet:nwc', JSON.stringify({ uri: `nostr+walletconnect://${account().pk}?relay=${encodeURIComponent(RELAY)}&secret=${'1'.repeat(64)}` }));
  await send('Page.reload'); held = [];
  await until(`!!${TRIGGER}`, 45000);
  t.ok('the extension is asked for both', await until('1', 100) && await (async () => { for (let i = 0; i < 300 && held.length < 2; i++) await wait(100); return held.length >= 2; })(), String(held.length));
  t.ok('A signs out', await signOut());
  const late = held.splice(0);
  holdDecrypt = false;
  // A's answers are A's: `answer` keeps the account that it was asked for.
  t.ok('B signs in', await signIn(B));
  for (const answer of late) await answer();
  await wait(3000);
  t.equal('no Spark wallet opens', await count('__sparkOpened'), 0);
  t.equal('no NWC wallet is connected', await js(`localStorage.getItem('bmb:nwc_id')`), null);
  t.ok('the header offers to connect a wallet', await shows(CONNECT));
  t.equal('...and so does the wallet window', await walletWindow(), 'picker');
}

console.log(`\n${t.count - t.fails} of ${t.count} passed`);
relay.close?.();
await exit(t.fails ? 1 : 0);
