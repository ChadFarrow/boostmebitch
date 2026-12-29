// Switching accounts while the first account's mute list is still loading, or
// still waiting to be published (issue #785).
//
// Usage:
//   npm run dev                                         # in another terminal
//   APP_URL=http://127.0.0.1:5123 npm run e2e:accountswitch
//
// WHAT WENT WRONG. `hydrateMutes` waits for relays and for a signer, then wrote
// the answer into the store without asking whether the account it started for
// was still signed in: account B saw account A's mutes. It, and an ordinary
// mute, also start a publish 1.5 s later, and that publish was signed by
// WHATEVER signer was active then. Kind 10000 is replaceable: A's list signed by
// B's key replaces B's list, with no undo.
//
// WHAT THIS DRIVES. The real app, with two throwaway keys behind one
// `window.nostr`, a relay on this machine, and Chrome started so that no other
// host resolves. A decrypt can be HELD here, so the test owns the timing. Every
// sign-out and sign-in goes through the app's own buttons.
//
//   1. A's list finishes loading after B signed in. B's screen keeps B's mutes,
//      and nothing of A's is signed by B.
//      Also: A's read fails (1b), and a load that finds no list must send nothing of
//      A's OLD copy (1c).
//   2. A unmutes someone and switches to B inside the 1.5 s. Nothing of A's is
//      signed by B, A's change stays saved on this device, and it is published
//      under A's key the next time A signs in.
//      The same with a NIP-46 remote signer and with a pasted key (the iOS
//      app's sign-in) as A. Each of them also publishes an ordinary unmute, so
//      a guard that refuses everything does not pass.
//      And the hard shape: A's change falls in the same second as A's previous
//      publish, and B changes its own list before A's publish is due.
//   3. The signer answers with a different key than the account's: an extension
//      that changed accounts by itself, then a remote signer that signs with
//      another key. Nothing is published, and the saved list stays. The same for
//      the profile (3c): the editor stays open, and works once A is back.
//      And between the two prompts of one save (3e): B encrypts, A signs. The
//      signature is right, and the text is one A cannot open. A's good copy stays.
//      The same for the wallet backup, whose old copy may be the only one (3f).

//   4. "Mute list" off for A ("Nostr settings"): B on the same device keeps its own switch,
//      nothing of A's is signed, and A's change goes out when A turns it on again.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:3000'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const t = checker();
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean); // ONLY=2d,3c runs those alone
const runs = (id) => !ONLY.length || ONLY.includes(id);
const account = () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk), convo: nip44.v2.utils.getConversationKey(sk, pk) };
};

const published = []; // every kind:10000 the relay accepted from the app
const relay = createRelay({ port: 0, log: null, onEvent: (e) => { if (e.kind === 10000) published.push(e); } });
const PORT = await relay.ready;

// ---- the extension ---------------------------------------------------------
let active = null; // the account the extension answers for
let holdDecrypt = false;
let holdEncrypt = false;
let holdSignKind = null; // hold the signature of this kind
let held = []; // decrypts waiting for `release()`
let signedBy = []; // { kind, pk } of every signature the app got
let backAtSign = null; // the extension is on this account again when a signature is asked
let encryptedBy = []; // the key behind every encrypt the app asked for
let send; let until; let js;
let browser = null;
/** The page's time in ms: what this script dates must be on the same clock as what the app dates. */
const time = () => Date.now() + (browser?.page.ahead() ?? 0);
/** `ms` of that time, ten times as fast and evenly: the signer and the relay answer in real time. */
const pause = async (ms) => { await browser.page.skip(ms, { rate: 10 }); await wait(REST_MS); };

/**
 * A new Chrome for each case. Chrome delays a page's WebSockets once many have
 * FAILED, and here every public relay fails by design: after three cases the
 * local relay took over 4 s to connect (3 ms in a new one), longer than the app waits.
 */
async function freshBrowser() {
  await browser?.close();
  browser = await launchChrome({
    name: 'account-switch',
    clock: true,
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
    if (fn === 'signEvent' && backAtSign) active = backAtSign;
    const who = active;
    const answer = async (fail = null) => {
      let out = null;
      let err = null;
      try {
        if (fail) err = fail;
        else if (fn === 'getPublicKey') out = who.pk;
        else if (fn === 'signEvent') { signedBy.push({ kind: args[0].kind, pk: who.pk }); out = finalizeEvent(args[0], who.sk); }
        else if (fn === 'nip44.encrypt') { encryptedBy.push(who.pk); out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0])); }
        else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
        else err = `no such method ${fn}`;
      } catch (e) { err = String(e?.message ?? e); }
      await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
    };
    if ((fn === 'nip44.decrypt' && holdDecrypt) || (fn === 'nip44.encrypt' && holdEncrypt) || (fn === 'signEvent' && args[0].kind === holdSignKind)) held.push(answer);
    else await answer();
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    ${SEEN_WHATS_NEW} // the card is a dialog over the page, and 2d waits for no dialog
    if (localStorage.getItem('e2e:one_relay')) { // 3d: the page's feed reads the default relays
      const Real = window.WebSocket;
      window.WebSocket = class extends Real { constructor(u, p) { super(/\\/_next\\//.test(String(u)) ? u : localStorage.getItem('e2e:one_relay'), p); } };
    }
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
    };
  })();` });
}

// ---- the page --------------------------------------------------------------
const TRIGGER = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`;
// The account menu: "Sign out" on its first screen, "← Account" on the others.
const MENU = `[...document.querySelectorAll('[role="menu"]')].find((m) => /sign out/i.test(m.innerText || '') || !!m.querySelector('[data-menu-back]'))`;
const signedInAs = () => js(`localStorage.getItem('bmb:npub')`);

/** Press the app's buttons one after another, as fast as they render. */
const press = (steps, ms = 12000) => js(`(async () => {
  const end = Date.now() + ${ms};
  const started = Date.now();
  for (const find of [${steps.join(',')}]) {
    let el = null;
    while (!(el = find()) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    if (!el) return 'missing: ' + find.toString().slice(0, 120);
    el.click();
  }
  return Date.now() - started;
})()`);
const openMenu = `() => ${MENU} ? document.createElement('i') : ${TRIGGER}`;
// "Sign out" is on the menu's first screen. After an unmute the menu is on its
// "Muted accounts" screen, so this step presses "← Account" first and waits.
const signOutBtn = `() => { const back = ${MENU}?.querySelector('[data-menu-back]'); if (back) { back.click(); return null; }
  return [...(${MENU}?.querySelectorAll('button') ?? [])].find((b) => /^sign out$/i.test(b.textContent.trim())); }`;
const signInMenu = `() => [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
const nostrRow = `() => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`;
const extensionRow = `() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Browser Extension'))`;
// A sign-out while a save is still on its way asks first ("Still saving",
// components/nostr-auth/saving-dialog.tsx). These cases test the switch itself,
// inside the wait, so they answer "Sign out anyway"; with no question (nothing
// pending, the app already signed out, or the pasted key's erase confirm is up)
// the step passes at once. e2e:signoutsaving tests the question.
const anyway = `() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Sign out anyway')
  ?? (!localStorage.getItem('bmb:npub') || [...document.querySelectorAll('[role="dialog"] button')].some((b) => b.textContent.trim() === 'Sign out and erase') ? document.createElement('i') : null)`;
const SIGN_OUT = [openMenu, signOutBtn, anyway];
const SIGN_IN = [signInMenu, nostrRow, extensionRow];
const until2 = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(100); }
  return false;
};
async function switchTo(b) {
  await press(SIGN_OUT);
  active = b;
  await press(SIGN_IN);
  return until2(async () => (await signedInAs()) === b.npub);
}

/** The "your private mute list ..." line, on the page or in the account menu. */
async function muteMessage() {
  await press([openMenu]);
  await wait(300);
  return js(`([...document.querySelectorAll('[role="status"]')].map((n) => n.innerText).find((x) => /mute list/i.test(x)) ?? null)`);
}

/** Pubkeys in the open menu's "Muted accounts" screen (a row of the first screen). */
async function mutedOnScreen() {
  await press([openMenu]);
  await wait(300);
  return js(`(async () => {
    if (!${MENU}?.querySelector('[data-muted-list]')) {
      const b = ${MENU}?.querySelector('[data-menu-row="muted"]');
      if (!b) return [];
      b.click();
    }
    await new Promise((r) => setTimeout(r, 300));
    return [...${MENU}.querySelectorAll('li span[title^="npub"]')].map((s) => s.title).sort();
  })()`);
}

const seed = (who, tags, content, at) => {
  const ev = finalizeEvent({ kind: 10000, created_at: at, tags, content }, who.sk);
  relay.events.set(ev.id, ev);
};
const onRelay = (who) => [...relay.events.values()].filter((e) => e.kind === 10000 && e.pubkey === who.pk).sort((a, b) => b.created_at - a.created_at)[0];
const pTags = (e) => (e?.tags ?? []).filter((x) => x[0] === 'p').map((x) => x[1]);
const T0 = Math.floor(Date.now() / 1000) - 3600;
const hex = (c) => c.repeat(64);
/** `who`'s list as this device keeps it, [public, private]: the saved copy with the changes no relay has. */
const savedHere = (who) => js(`(() => { const get = (k) => JSON.parse(localStorage.getItem(k + '${who.npub}') || 'null');
  const s = get('bmb:muted:'); const e = get('bmb:mutes_edits:') ?? { add: [], remove: [] };
  return [s.publicPubkeys, [...s.privatePubkeys, ...e.add]].map((l) => l.filter((p) => !e.remove.includes(p))); })()`);
const npubOf = (pk) => nip19.npubEncode(pk);

/** A page load, signed in as `who` with the extension. */
async function loadAs(who, cache, storageJs = '') {
  active = who;
  await freshBrowser();
  await send('Page.navigate', { url: `${APP}/robots.txt` }); // this origin, with no app running on it
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(who.npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    ${storageJs}
    ${cache ? `localStorage.setItem('bmb:muted:${who.npub}', ${JSON.stringify(JSON.stringify(cache))});` : ''}
    return 1; })()`);
  published.length = 0;
  signedBy = [];
  encryptedBy = [];
  backAtSign = null;
  held = [];
  await send('Page.navigate', { url: `${APP}/` });
  await until(`!!${TRIGGER}`, 45000);
}

const X = hex('1'); // muted by A in public
const Y = hex('2'); // muted by A in private
const Z = hex('3'); // muted by B in public
const muteCache = (over) => ({ publicPubkeys: [], publicOtherTags: [], privatePubkeys: [], privateOtherTags: [], updatedAt: T0, ...over });

// ===========================================================================
console.log('\n1. A\'s list finishes loading after B signed in');
// ===========================================================================
if (runs('1')) {
  const A = account();
  const B = account();
  seed(A, [['p', X]], nip44.v2.encrypt(JSON.stringify([['p', Y]]), A.convo), T0);
  seed(B, [['p', Z]], '', T0);
  // A's copy on this device has a block the relay's has not, so the load also schedules a publish.
  const NEW = hex('6');
  const cache = muteCache({ publicPubkeys: [X], privatePubkeys: [Y, NEW], privateCipher: 'nip44', updatedAt: T0 + 100 });
  holdDecrypt = true;
  await loadAs(A, cache);
  t.ok('A\'s private half is being decrypted', await until2(async () => held.length > 0, 20000));
  t.ok('the app switched to B through its own buttons', await switchTo(B), String(await signedInAs()));
  t.ok('B\'s own mute list is on screen', await until2(async () => JSON.stringify(await mutedOnScreen()) === JSON.stringify([npubOf(Z)]), 9000), JSON.stringify(await mutedOnScreen()));
  t.ok('A\'s decrypt is still waiting', held.length > 0);
  holdDecrypt = false;
  for (const answer of held.splice(0)) await answer();
  await pause(1000);
  t.equal('the screen still shows B\'s mutes alone', await mutedOnScreen(), [npubOf(Z)]);
  await pause(4000); // past the 1.5 s publish delay
  t.equal('nothing was signed with B\'s key', signedBy.filter((s) => s.kind === 10000 && s.pk === B.pk).length, 0);
  t.equal('...or encrypted with it', encryptedBy.filter((k) => k === B.pk).length, 0);
  t.equal('B\'s list on the relay is B\'s own', pTags(onRelay(B)), [Z]);
  t.equal('A\'s saved list is whole', await savedHere(A), [[X], [Y, NEW]]);

  // Nothing of A's is lost by that: A signs in again and the newer copy goes out.
  t.ok('A signs in again', await switchTo(A));
  t.ok('...and A\'s list is published', await until2(async () => published.some((e) => e.pubkey === A.pk), 20000));
  t.ok('...signed by A, with everybody in it', pTags(onRelay(A)).includes(X) && [Y, NEW].every((p) => nip44.v2.decrypt(onRelay(A)?.content || '', A.convo).includes(p)));
  t.equal('...and on screen', await mutedOnScreen(), [npubOf(X), npubOf(Y), npubOf(NEW)].sort());
}

// ===========================================================================
console.log('\n1b. The same, and A\'s private half does not open');
// ===========================================================================
if (runs('1b')) {
  const A = account();
  const B = account();
  seed(A, [['p', X]], nip44.v2.encrypt(JSON.stringify([['p', Y]]), A.convo), T0);
  seed(B, [['p', Z]], '', T0);
  holdDecrypt = true;
  await loadAs(A, null);
  t.ok('A\'s private half is being decrypted', await until2(async () => held.length > 0, 20000));
  t.ok('the app switched to B', await switchTo(B));
  t.ok('B\'s own mute list is on screen', await until2(async () => JSON.stringify(await mutedOnScreen()) === JSON.stringify([npubOf(Z)]), 9000));
  holdDecrypt = false;
  for (const answer of held.splice(0)) await answer('refused');
  await pause(1500);
  t.equal('B is not told that a private mute list did not open', await muteMessage(), null);
  t.equal('B\'s mutes are still on screen', await mutedOnScreen(), [npubOf(Z)]);
  // The control: A, alone, does get that line.
  holdDecrypt = true;
  await loadAs(A, null);
  await until2(async () => held.length > 0, 20000);
  holdDecrypt = false;
  for (const answer of held.splice(0)) await answer('refused');
  t.ok('...and A, with nobody switching, is told', await until2(async () => (await muteMessage()) !== null, 10000));
}

const unmute = (pk) => `() => [...(${MENU}?.querySelectorAll('li') ?? [])].find((li) => li.querySelector('span[title="${npubOf(pk)}"]'))?.querySelector('button')`;
const KEEP = hex('4');
const W = hex('5');

/**
 * Scenario 2's body. `A` is signed in with three public mutes on screen.
 * `signOutSteps` are the presses between the unmute and the sign-in window.
 */
async function muteThenSwitch(A, B, signOutSteps, signature) {
  t.ok('A\'s three mutes are on screen', await until2(async () => (await mutedOnScreen()).length === 3, 25000), JSON.stringify(await mutedOnScreen()));
  await pause(1500);
  // The control: with no switch, the unmute is published under A's key.
  await press([unmute(W)]);
  t.ok('an ordinary unmute is published under A\'s key', await until2(async () => JSON.stringify(pTags(onRelay(A))) === JSON.stringify([X, KEEP]), 15000), JSON.stringify(pTags(onRelay(A))));
  signature.reset();
  await mutedOnScreen();
  // One run of presses: unmute, sign out, sign in as B. The extension answers for
  // B from the moment the app has signed out.
  const first = await press([unmute(X), ...signOutSteps]);
  active = B;
  const second = await press(SIGN_IN);
  t.ok('the switch was faster than the publish delay', typeof first === 'number' && typeof second === 'number' && first + second < 1400, `${first} + ${second} ms`);
  t.ok('the app is signed in as B', await until2(async () => (await signedInAs()) === B.npub));
  await pause(5000);
  t.equal('no mute list was signed, with either key', signature.count(), 0);
  t.equal('B\'s list on the relay is B\'s own', pTags(onRelay(B)), [Z]);
  t.equal('A\'s unmute stays saved on this device', (await savedHere(A))[0], [KEEP]);
  t.equal('...and B\'s mutes are on screen', await mutedOnScreen(), [npubOf(Z)]);
  t.ok('A signs in again', await switchTo(A));
  t.ok('A\'s unmute is published then, under A\'s key', await until2(async () => JSON.stringify(pTags(onRelay(A))) === JSON.stringify([KEEP]), 20000), JSON.stringify(pTags(onRelay(A))));
}
const seedPair = () => {
  const A = account();
  const B = account();
  seed(A, [['p', X], ['p', KEEP], ['p', W]], '', T0);
  seed(B, [['p', Z]], '', T0);
  holdDecrypt = false;
  return [A, B];
};
const lists = () => signedBy.filter((s) => s.kind === 10000);
const bySignature = { reset: () => { signedBy = []; }, count: () => lists().length };

/** A minimal NIP-46 signer on the local relay. `keys.sk` is the key it signs with. */
async function remoteSigner(who) {
  const bunkerSk = generateSecretKey();
  const bunkerPk = getPublicKey(bunkerSk);
  const clientSk = generateSecretKey();
  const clientPk = getPublicKey(clientSk);
  const rpc = nip44.v2.utils.getConversationKey(bunkerSk, clientPk);
  const keys = { sk: who.sk };
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT') return;
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(msg[2].content, rpc)); } catch { return; }
    const reply = { id: req.id };
    if (req.method === 'connect') reply.result = 'ack';
    else if (req.method === 'get_public_key') reply.result = who.pk;
    else if (req.method === 'ping') reply.result = 'pong';
    else if (req.method === 'sign_event') {
      const tpl = JSON.parse(req.params[0]);
      signedBy.push({ kind: tpl.kind, pk: getPublicKey(keys.sk) });
      reply.result = JSON.stringify(finalizeEvent(tpl, keys.sk));
    } else reply.error = `unsupported: ${req.method}`;
    ws.send(JSON.stringify(['EVENT', finalizeEvent({
      kind: 24133, created_at: Math.floor(time() / 1000), tags: [['p', clientPk]], content: nip44.v2.encrypt(JSON.stringify(reply), rpc),
    }, bunkerSk)]));
  });
  const hexOf = (u8) => Buffer.from(u8).toString('hex');
  return {
    keys,
    close: () => ws.close(),
    storageJs: `localStorage.setItem('bmb:signer', 'bunker');
      localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hexOf(clientSk) }))});`,
  };
}

// ===========================================================================
console.log('\n1c. A page load that finds no list sends nothing of A\'s OLD copy');
// ===========================================================================
if (runs('1c')) {
  const A = account();
  seed(A, [['p', X], ['p', Y]], '', T0 + 500); // A's other device published this
  const oldCopy = muteCache({ publicPubkeys: [X], updatedAt: T0 });
  // A relay that answers, and does not hold A's list. Until 2026-12-21 the app sent the old copy there, dated now.
  const sent = [];
  const other = createRelay({ port: 0, log: null, onEvent: (e) => { if (e.kind === 10000) sent.push(e); } });
  const otherPort = await other.ready;
  await loadAs(A, oldCopy, `localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${otherPort}`]))});`);
  t.ok('A\'s old copy is on screen', await until2(async () => (await mutedOnScreen()).length === 1, 20000));
  await pause(6000);
  t.equal('nobody was asked to sign it, and nothing was sent', [lists().length, sent.length], [0, 0]);
  await js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))})`);
  t.ok('A signs out and in again, and the relay answers', await switchTo(A));
  t.ok('A\'s newer list is on screen', await until2(async () => (await mutedOnScreen()).length === 2, 20000), JSON.stringify(await mutedOnScreen()));
  await pause(4000);
  t.equal('...and it is still the newest one on the relay', pTags(onRelay(A)), [X, Y]);
  other.close?.();
}

// ===========================================================================
console.log('\n2. A unmutes someone and switches to B inside the 1.5 s');
// ===========================================================================
if (runs('2a')) {
  console.log('  2a. A signed in with an extension (NIP-07)');
  const [A, B] = seedPair();
  await loadAs(A, null);
  await muteThenSwitch(A, B, [signOutBtn, anyway], bySignature);
}
if (runs('2b')) {
  console.log('  2b. A signed in with a remote signer (NIP-46)');
  const [A, B] = seedPair();
  const bunker = await remoteSigner(A);
  await loadAs(A, null, bunker.storageJs);
  await muteThenSwitch(A, B, [signOutBtn, anyway], bySignature);
  bunker.close();
}
if (runs('2c')) {
  console.log('  2c. A signed in with a pasted key');
  const [A, B] = seedPair();
  // Only the iOS app offers the pasted key.
  await freshBrowser();
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true };` });
  active = A;
  await send('Page.navigate', { url: `${APP}/robots.txt` }); // this origin, with no app running on it
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))}); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/` });
  await until(`!!${signInMenu.slice(6)}`, 45000);
  const row = `() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes('Paste your nsec'))`;
  await until(`Object.keys(${signInMenu.slice(6)}).some((k) => k.startsWith('__reactProps'))`, 15000); // a press before React is ready goes nowhere
  await press([signInMenu, nostrRow, row]);
  await until(`!!document.querySelector('input[aria-label="nsec"]')`, 8000);
  await js(`(() => { const el = document.querySelector('input[aria-label="nsec"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(nip19.nsecEncode(A.sk))});
    el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await press([`() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Sign in')`]);
  t.ok('signed in with the pasted key', await until2(async () => (await js(`localStorage.getItem('bmb:signer')`)) === 'local'));
  await until(`!!${TRIGGER}`, 15000);
  const erase = `() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign out and erase')`;
  // The pasted key signs inside the page, so its signatures are counted on the relay.
  const onWire = { reset: () => { published.length = 0; signedBy = []; }, count: () => published.length + lists().length };
  await muteThenSwitch(A, B, [signOutBtn, anyway, erase], onWire);
}

if (runs('2d')) {
  console.log('  2d. the change falls in the same second as A\'s last publish, and B changes its own list at once');
  const A = account();
  const B = account();
  seed(A, [['p', X], ['p', KEEP]], '', T0);
  seed(B, [['p', Z], ['p', W]], '', T0);
  holdDecrypt = false;
  // B's copy is on this device, so B's mutes are there at once.
  await loadAs(A, null, `localStorage.setItem('bmb:muted:${B.npub}', ${JSON.stringify(JSON.stringify(muteCache({ publicPubkeys: [Z, W], updatedAt: T0 })))});`);
  t.ok('A\'s two mutes are on screen', await until2(async () => (await mutedOnScreen()).length === 2, 25000));
  await pause(1500);
  while (time() % 1000 > 100) await wait(20);
  seed(A, [['p', X], ['p', KEEP]], '', Math.floor(time() / 1000)); // what A last published
  const first = await press([unmute(X), signOutBtn, anyway]);
  active = B;
  const listBtn = `() => ${MENU}?.querySelector('[data-muted-list]') ? document.createElement('i') : ${MENU}?.querySelector('[data-menu-row="muted"]')`;
  const second = await press([...SIGN_IN, `() => !document.querySelector('[role="dialog"]') && (${TRIGGER})`, listBtn, unmute(Z)]);
  t.ok('B\'s change was made before A\'s publish was due', typeof first === 'number' && typeof second === 'number' && first + second < 1400, `${first} + ${second} ms`);
  t.ok('B\'s change is published under B\'s key', await until2(async () => JSON.stringify(pTags(onRelay(B))) === JSON.stringify([W]), 15000), JSON.stringify(pTags(onRelay(B))));
  t.ok('A signs in again', await switchTo(A));
  t.ok('A\'s unmute is published then, under A\'s key', await until2(async () => JSON.stringify(pTags(onRelay(A))) === JSON.stringify([KEEP]), 20000), JSON.stringify(pTags(onRelay(A))));
  t.equal('...and B\'s list is still B\'s own', pTags(onRelay(B)), [W]);
}

if (runs('2e')) {
  console.log('  2e. the switch happens while A\'s signer still encrypts');
  const A = account();
  const B = account();
  seed(A, [['p', X], ['p', KEEP]], nip44.v2.encrypt(JSON.stringify([['p', Y]]), A.convo), T0);
  seed(B, [['p', Z]], '', T0);
  await loadAs(A, null);
  t.ok('A\'s three mutes are on screen', await until2(async () => (await mutedOnScreen()).length === 3, 25000));
  await pause(1500);
  holdEncrypt = true;
  await press([unmute(X)]);
  t.ok('the publish waits for the encrypt', await until2(async () => held.length > 0, 10000));
  t.ok('the app switched to B', await switchTo(B));
  holdEncrypt = false;
  for (const answer of held.splice(0)) await answer();
  await pause(3000);
  t.equal('no mute list was signed, with either key', lists().length, 0);
  t.equal('B\'s list on the relay is B\'s own', pTags(onRelay(B)), [Z]);
  t.ok('A signs in again', await switchTo(A));
  t.ok('A\'s unmute is published then, under A\'s key', await until2(async () => JSON.stringify(pTags(onRelay(A))) === JSON.stringify([KEEP]), 20000), JSON.stringify(pTags(onRelay(A))));
}

// ===========================================================================
console.log('\n3. The extension changed accounts by itself: the app is A, the signature is B\'s');
// ===========================================================================
if (runs('3')) {
  const A = account();
  const B = account();
  seed(A, [['p', X]], '', T0);
  seed(B, [['p', Z]], '', T0);
  await loadAs(A, null);
  t.ok('A\'s mute is on screen', await until2(async () => (await mutedOnScreen()).length === 1, 20000));
  await pause(1500);
  active = B; // no sign-out in the app
  await press([`() => ${MENU}.querySelector('li button')`]);
  t.ok('the signer was asked', await until2(async () => signedBy.some((s) => s.kind === 10000), 15000));
  await pause(3000);
  t.equal('nothing was published with B\'s key', published.filter((e) => e.pubkey === B.pk).length, 0);
  t.equal('B\'s list on the relay is B\'s own', pTags(onRelay(B)), [Z]);
  t.equal('A\'s unmute stays saved on this device', (await savedHere(A))[0], []);
}
if (runs('3e')) {
  console.log('  3e. the extension is on B for the encrypt, and on A again for the signature');
  const A = account();
  const B = account();
  const toSelf = (who, text) => nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(who.sk, who.pk));
  const opens = (who, e) => { try { return JSON.parse(nip44.v2.decrypt(e.content, nip44.v2.utils.getConversationKey(who.sk, who.pk))); } catch { return 'cannot open it'; } };
  seed(A, [['p', X]], toSelf(A, JSON.stringify([['p', Y]])), T0);
  await loadAs(A, null);
  t.ok('A\'s two mutes are on screen', await until2(async () => (await mutedOnScreen()).length === 2, 20000), JSON.stringify(await mutedOnScreen()));
  await pause(1500);
  active = B;
  backAtSign = A;
  await press([unmute(X)]);
  t.ok('B was asked to encrypt', await until2(async () => encryptedBy.includes(B.pk), 15000));
  await pause(3000);
  t.equal('A can still open the private half of the list on the relay', opens(A, onRelay(A)), [['p', Y]]);
  t.equal('nobody was asked to sign a list', lists().length, 0);
  t.equal('A\'s unmute stays saved on this device', (await savedHere(A))[0], []);
}
if (runs('3f')) {
  console.log('  3f. the same for the Spark wallet backup: "Create new", then "Back up to Nostr"');
  const A = account();
  const B = account();
  const D = 'boostmebitch:wallet:spark';
  const key = nip44.v2.utils.getConversationKey(A.sk, A.pk);
  const old = finalizeEvent({ kind: 30078, created_at: T0, tags: [['d', D]], content: nip44.v2.encrypt('the seed of the old wallet', key) }, A.sk);
  relay.events.set(old.id, old);
  const newest = () => [...relay.events.values()].filter((e) => e.kind === 30078 && e.pubkey === A.pk && e.tags.some((x) => x[0] === 'd' && x[1] === D)).sort((x, y) => y.created_at - x.created_at)[0];
  const opened = () => { try { return nip44.v2.decrypt(newest().content, key); } catch { return 'A cannot open it'; } };
  const button = (text) => `() => { const b = [...document.querySelectorAll('[role="dialog"] button')].find((x) => x.textContent.trim() === '${text}'); return b && !b.disabled ? b : null; }`;
  // The relay's old backup is opted out of on this device, so the page restores no wallet.
  await loadAs(A, null, `localStorage.setItem('bmb:spark:opted_out:${A.npub}', '1');`);
  await pause(1500);
  await press([`() => document.querySelector('button[aria-label="Connect Lightning wallet"]')`, `() => [...document.querySelectorAll('[role="dialog"] button.card')].find((b) => /Spark/.test(b.textContent))`, button('Create new'), button('Overwrite backup')], 30000);
  t.ok('a new seed is on screen', await until(`!!document.querySelector('[role="dialog"] input[type="checkbox"]')`, 20000), await js(`document.querySelector('[role="dialog"]')?.innerText ?? 'no dialog'`));
  active = B;
  backAtSign = A;
  encryptedBy = [];
  await press([`() => document.querySelector('[role="dialog"] input[type="checkbox"]')`, button('Back up to Nostr')]);
  t.ok('B was asked to encrypt the seed', await until2(async () => encryptedBy.includes(B.pk), 15000));
  await pause(3000);
  t.equal('A can still open the backup on the relay: the old wallet\'s', opened(), 'the seed of the old wallet');
  const said = await js(`document.querySelector('[role="dialog"]')?.innerText ?? ''`);
  t.ok('the window stays open on the new seed and says why', /another account/i.test(said) && /Back up to Nostr/i.test(said), said.slice(0, 400));
  active = A;
  await press([button('Back up to Nostr')]);
  t.ok('with A back, the same press backs up the new seed, and A can open it', await until2(async () => opened().split(' ').length === 12, 15000), opened());
}
if (runs('3b')) {
  console.log('  3b. a remote signer (NIP-46) that signs with another key');
  const A = account();
  const B = account();
  seed(A, [['p', X]], '', T0);
  seed(B, [['p', Z]], '', T0);
  const bunker = await remoteSigner(A);
  await loadAs(A, null, bunker.storageJs);
  t.ok('A\'s mute is on screen', await until2(async () => (await mutedOnScreen()).length === 1, 25000));
  await pause(1500);
  bunker.keys.sk = B.sk;
  await press([`() => ${MENU}.querySelector('li button')`]);
  t.ok('the signer was asked', await until2(async () => lists().length > 0, 15000));
  await pause(3000);
  t.equal('nothing was published with B\'s key', published.filter((e) => e.pubkey === B.pk).length, 0);
  t.equal('B\'s list on the relay is B\'s own', pTags(onRelay(B)), [Z]);
  t.equal('A\'s unmute stays saved on this device', (await savedHere(A))[0], []);
  bunker.close();
}

if (runs('3c')) {
  console.log('  3c. the same for the profile: "edit profile", then Publish');
  const A = account();
  const B = account();
  const profileOf = (who, name) => {
    const ev = finalizeEvent({ kind: 0, created_at: T0, tags: [], content: JSON.stringify({ name, display_name: name }) }, who.sk);
    relay.events.set(ev.id, ev);
  };
  profileOf(A, 'account a');
  profileOf(B, 'account b');
  const names = (who) => [...relay.events.values()].filter((e) => e.kind === 0 && e.pubkey === who.pk).sort((x, y) => y.created_at - x.created_at).map((e) => JSON.parse(e.content).name)[0];
  const DIALOG = `document.querySelector('[role="dialog"]')`;
  const publish = `() => { const b = [...(${DIALOG}?.querySelectorAll('button') ?? [])].find((x) => x.textContent.trim() === 'Publish'); return b && !b.disabled ? b : null; }`;
  const typeName = async (name) => {
    await until(`(${DIALOG}?.querySelector('input')?.value ?? '') !== ''`, 20000);
    return js(`(() => { const el = ${DIALOG}.querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(name)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
  };
  await loadAs(A, null);
  await pause(1500);
  await press([openMenu, `() => [...(${MENU}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'edit profile')`]);
  t.equal('the editor holds the new name', await typeName('from the app'), 'from the app');
  active = B; // no sign-out in the app
  await press([publish]);
  t.ok('the signer was asked', await until2(async () => signedBy.some((s) => s.kind === 0 && s.pk === B.pk), 15000));
  await pause(3000);
  t.equal('B\'s profile on the relay is B\'s own', names(B), 'account b');
  t.ok('the editor stays open and says why', /signer|account/i.test(await js(`${DIALOG}?.innerText ?? ''`)), await js(`${DIALOG}?.innerText ?? 'closed'`));
  active = A;
  await press([publish]);
  t.ok('with A back, the same press publishes it under A\'s key', await until2(async () => names(A) === 'from the app', 15000), names(A));
}

if (runs('3d')) {
  console.log('  3d. a follow whose signature arrives after B signed in');
  const A = account();
  const B = account();
  const S = account(); // wrote the boost note on the page
  const put = (who, kind, tags, content = '') => { const ev = finalizeEvent({ kind, created_at: T0, tags, content }, who.sk); relay.events.set(ev.id, ev); };
  put(A, 3, [['p', X]]);
  put(B, 3, [['p', Z]]);
  put(S, 1, [['t', 'boostagram'], ['amount', '21000']], 'e2e boost note');
  const follows = (who) => pTags([...relay.events.values()].filter((e) => e.kind === 3 && e.pubkey === who.pk).sort((x, y) => y.created_at - x.created_at)[0]);
  const BTN = `document.querySelector('article[data-note-id] button.npub-follow-btn')`;
  const ready = `() => { const b = ${BTN}; return b && !b.disabled && /Follow/.test(b.textContent) ? b : null; }`;
  await loadAs(A, null, `localStorage.setItem('e2e:one_relay', 'ws://127.0.0.1:${PORT}');`);
  await send('Page.navigate', { url: `${APP}/npub/${S.npub}` });
  t.ok('A sees a follow button', await until(`!!(${ready})()`, 40000));
  holdSignKind = 3;
  await press([ready]);
  t.ok('the follow waits for the signature', await until2(async () => held.length > 0, 15000));
  // This page has no sign-in control: back to the home page and here again, with no reload.
  await press([`() => [...document.querySelectorAll('main a')].find((x) => x.textContent.includes('back to'))`]);
  await until(`location.pathname === '/' && !!${TRIGGER}`, 30000);
  t.ok('the app switched to B', await switchTo(B));
  await js('history.back(); 1');
  t.ok('B sees the button, with B\'s own list loaded', await until(`!!(${ready})()`, 40000));
  // A's signer has not answered yet, and it must not hold B's presses (`resetFollows` starts a new chain).
  holdSignKind = null;
  const byB = () => signedBy.filter((s) => s.kind === 3 && s.pk === B.pk).length;
  await press([ready]);
  t.ok('B\'s press is signed by B while A\'s signature is still held', await until2(async () => byB() === 1, 15000) && held.length > 0, `signed by B: ${byB()}, held: ${held.length}`);
  t.ok('B\'s list is B\'s own, plus the new follow', await until2(async () => follows(B).length === 2, 10000) && follows(B).includes(Z) && follows(B).includes(S.pk), JSON.stringify(follows(B)));
  await until(`${BTN}?.textContent.trim() === '✓ Following'`, 10000);
  await press([ready]);
  t.ok('B unfollows again', await until2(async () => byB() === 2 && follows(B).length === 1, 15000), JSON.stringify(follows(B)));
  for (const answer of held.splice(0)) await answer();
  t.ok('A\'s follow is published under A\'s key', await until2(async () => follows(A).length === 2, 15000), JSON.stringify(follows(A)));
  await pause(1500);
  t.equal('the button shows B\'s own list', await js(`${BTN}?.textContent.trim()`), '+ Follow');
  t.equal('...and so does the relay', follows(B), [Z]);
}

if (runs('4')) {
  console.log('\n4. "Mute list" is off for A on this device, and on for B');
  const [A, B] = seedPair();
  const SWITCH = `${MENU}?.querySelector('[data-nostr-sync="mutes"]')`;
  const settings = `() => ${SWITCH} ? document.createElement('i') : (${MENU}?.querySelector('[data-menu-back]')?.click(), ${MENU}?.querySelector('[data-menu-row="posting"]'))`;
  const isOn = async () => { await press([openMenu, settings]); await until(`!!${SWITCH}`, 5000); return js(`${SWITCH}.getAttribute('aria-checked')`); };
  /** The muted accounts, also from the settings screen. */
  const onList = async () => { await press([openMenu, `() => { const b = ${MENU}?.querySelector('[data-menu-screen="posting"]') && ${MENU}.querySelector('[data-menu-back]'); if (b) { b.click(); return null; } return document.createElement('i'); }`]); return mutedOnScreen(); };
  await loadAs(A, null);
  t.ok('A\'s three mutes are on screen', await until2(async () => (await onList()).length === 3, 25000));
  await pause(1500);
  t.equal('it is on for A at first', await isOn(), 'true');
  await press([`() => ${SWITCH}`]);
  t.equal('...and goes off', await isOn(), 'false');
  await onList();
  await press([unmute(X)]);
  t.equal('an unmute works here', await until2(async () => (await onList()).length === 2), true);
  t.ok('the app switched to B', await switchTo(B));
  t.equal('it is on for B', await isOn(), 'true');
  t.ok('B\'s own mutes are on screen', await until2(async () => JSON.stringify(await onList()) === JSON.stringify([npubOf(Z)]), 20000));
  t.ok('A signs in again', await switchTo(A));
  await pause(5000);
  t.equal('still off for A, with the unmute kept', [await isOn(), (await onList()).length], ['false', 2]);
  t.equal('no mute list was signed, with either key', lists().length, 0);
  t.equal('...and both lists on the relay are as they were', [pTags(onRelay(A)), pTags(onRelay(B))], [[X, KEEP, W], [Z]]);
  await isOn();
  await press([`() => ${SWITCH}`]);
  t.ok('on again: A\'s unmute is published under A\'s key', await until2(async () => JSON.stringify(pTags(onRelay(A))) === JSON.stringify([KEEP, W]), 20000), JSON.stringify(pTags(onRelay(A))));
  await pause(2500);
  t.equal('...with one signature, A\'s', lists().map((s) => s.pk), [A.pk]);
}

console.log(`\n${t.count - t.fails} of ${t.count} passed`);
relay.close?.();
await exit(t.fails ? 1 : 0);
