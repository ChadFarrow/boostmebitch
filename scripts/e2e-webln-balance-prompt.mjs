// End-to-end for WHEN THE PAGE MAY ASK A WEBLN EXTENSION FOR ITS BALANCE.
//
// THE BUG (reported 2026-12-17 in #candr IRC, boostmebuddy.com, signed out):
// "the boost buddy keeps prompting for my wallet balance when i'm not logged
// in", with Alby's box "Allow this website to execute: getBalance". Two faults
// in `lib/v4v/webln.ts` and the WebLN half of `useWalletBalance`
// (components/wallet-balance.tsx):
//
//   1. ANY WebLN payment turned the balance reads on. `ensureWebln()` sets the
//      page's "enabled" flag, and every balance surface read the balance as soon
//      as that flag was up. A visitor with only the extension pays through it
//      without ever picking it (`railWhenUnnamed`'s last line takes the
//      extension on presence), so one BOOST, one note zap or one streaming
//      settle was enough.
//   2. The reads ran again on every `focus` and `visibilitychange`. Alby's box
//      opens as a window of its own, so closing it can give focus back to the
//      page, which scheduled the next read, which opened the next box. A refusal
//      did not stop it, and neither did "allow" without "remember". (The focus
//      return is MODELLED here, by the stand-in below; it was not measured with
//      the real extension. The fix does not depend on it: no WebLN read follows
//      focus at all now.)
//
// The belief behind both: "once `enable()` has answered, the extension's other
// methods are silent". They are not; Alby asks per method (getBalance has its
// own permission), and a box the page did not ask for is the bug.
//
// THE RULE NOW (docs/wallets.md, "Wallet balance display"): the balance is read
// only after the person PICKED WebLN (the wallet modal's WebLN row, also under
// "Switch wallet", or "Enable for this site", or WebLN in a boost modal's "Pay
// via"), never on focus or
// visibility, one read at a time however many surfaces ask, and never again
// after the extension refuses one, until the person picks WebLN again.
//
// WHAT IT DRIVES (signed out unless the section says so; Two For Tunestr's
// "Open Range", every payee a node, 100 sats, nothing playing). The WebLN
// stand-in counts every call, and models the box: after each call it fires
// `focus` and `visibilitychange` on the page, as a closing box window does.
// `cycles()` then fires the same two events five more times, 1.6 s apart (the
// hook debounces at 1.2 s), as a person switching tabs does.
//   1. Nothing pressed: no call to the extension at all.
//   2. Only the extension, never picked, BOOST + SEND: it pays (the fallback),
//      and the balance is never asked for — with an extension that allows, and
//      with one that refuses.
//   3. WebLN picked in the wallet modal, an extension that allows each time:
//      the chip shows the balance, and the box does not come back by itself.
//   4. The same, an extension that REFUSES: one ask, then none (not on focus,
//      not after a payment), until the person picks WebLN again: one more ask.
//   5. Signed in (a throwaway key, a local relay), WebLN picked: the balance
//      shows, tab hide/show asks nothing, a payment reads it once more.
//   6. Only the extension, enabled by a fallback BOOST (no balance), then the
//      person picks WebLN under "Switch wallet" (the row of an already enabled
//      rail): that press is a pick, so the balance shows, once.
//
// NOT DRIVEN: the real extension (headless Chrome runs none), streaming settles
// (they pay through the same `ensureWebln` and read no balance unless the person
// picked WebLN), and a slow multi-leg boost: the stand-in answers a leg in 40 ms,
// so the hook's 1.2 s debounce folds the legs into one read.
//
// NOTHING LEAVES THE MACHINE. Chrome resolves no host but the app's and
// loopback (`--host-resolver-rules`), the WebLN stand-in moves nothing, "Don't
// post" is set, and every `/api/nostr/*`, `/api/keysend`, `/api/lnurl` and
// `/api/lightning/boostbox` request is refused here and counted. The signed-in
// section's relay is in this process. The SERVER still reads Podcast Index and
// the feed, so it needs `.env.local`.
//
//   npm run build && npx next start -p 3433 -H 127.0.0.1     # another terminal
//   APP_URL=http://127.0.0.1:3433 npm run e2e:weblnprompt
//   Run it against both brands: start the second with NEXT_PUBLIC_BRAND=buddy.
//   add --headed to watch, --keep to leave it open; `ONLY=2,4` runs those sections

import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';
import { existsSync, readFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';

const APP = process.env.APP_URL ?? process.env.BMB_APP ?? 'http://127.0.0.1:3000';
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range — every payee a node
const EPISODE = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;
const WEBLN_SATS = 123_456;
const WEBLN_CHIP = `${WEBLN_SATS.toLocaleString('en-US')} sats (WebLN)`;
// The newest "What's new" entry, marked seen, or its dialog opens over the page.
const WHATS_NEW = new URL('../lib/whats-new.ts', import.meta.url);
const WHATS_NEW_ID = existsSync(WHATS_NEW) ? (/id: '([^']+)'/.exec(readFileSync(WHATS_NEW, 'utf8'))?.[1] ?? '') : '';

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run build && npx next start -p <port>\` and pass APP_URL.`);

const t = checker();
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const section = (n, s) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${s}`);
  return on;
};

// --- A local relay and a throwaway signer, for section 5 only ------------------------
const relay = createRelay({ port: 0, log: null });
const relayPort = await relay.ready;
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);

// --- The browser --------------------------------------------------------------------
const { page } = await launchChrome({
  name: 'webln-prompt',
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ${new URL(APP).hostname}`],
});
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
  if (process.env.DEBUG && m.method === 'Runtime.consoleAPICalled') {
    console.log('  [console]', m.params.type, (m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.setBypassServiceWorker', { bypass: true });

// Every request that could reach a third party on the page's behalf is refused.
const refused = [];
const json = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/nostr/*', requestStage: 'Request' },
  { urlPattern: '*/api/keysend*', requestStage: 'Request' },
  { urlPattern: '*/api/lnurl*', requestStage: 'Request' },
  { urlPattern: '*/api/lightning/boostbox*', requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  refused.push(new URL(request.url).pathname);
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: 503, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: json({ error: 'e2e: refused' }),
  }).catch(() => {});
});

// The signer a signed-in section uses: window.nostr answered from this process
// (the shim e2e:favorites and e2e:boostdefault use). Installed on every page,
// used only where `bmb:npub` + `bmb:signer` say someone is signed in.
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
});

// The WebLN stand-in. `localStorage['e2e:webln']` sets its answer to getBalance:
// 'allow' (every time, as Alby without "remember"), 'deny' (a refusal), or
// 'quiet' (allowed and remembered: no box, so no focus comes back). Every call is
// counted per page load, and every call that would show a box gives focus back
// to the page 150 ms later, as the box's window closing does.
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
  (() => {
    let mode = 'allow';
    try { mode = localStorage.getItem('e2e:webln') || 'allow'; } catch {}
    const rec = window.__webln = { enable: 0, getBalance: 0, keysend: 0, sendPayment: 0, mode };
    const boxCloses = () => setTimeout(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    }, 150);
    const box = mode !== 'quiet';
    window.webln = {
      enable: async () => { rec.enable += 1; if (box && rec.enable === 1) boxCloses(); },
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
      getBalance: async () => {
        rec.getBalance += 1;
        await new Promise((r) => setTimeout(r, 80));
        if (box) boxCloses();
        if (mode === 'deny') throw new Error('User rejected');
        return { balance: ${WEBLN_SATS} };
      },
      keysend: async () => {
        rec.keysend += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { preimage: '00'.repeat(32) };
      },
      sendPayment: async () => { rec.sendPayment += 1; throw new Error('e2e: keysend only'); },
      makeInvoice: async () => { throw new Error('e2e: keysend only'); },
    };
  })();
` });

// --- helpers ------------------------------------------------------------------------
const TOP = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
const FIELD = `${TOP}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
const SEND = `[...(${TOP}?.querySelectorAll('button') ?? [])].find((b) => /^send \\d+ sats?$/i.test(b.textContent.trim()))`;
const BOOST_EPISODE = `document.querySelector('button[aria-label="Boost this episode"]')`;
const rec = async () => JSON.parse(await js('JSON.stringify(window.__webln)'));
const chipShown = () => js(`!!document.querySelector('[title="${WEBLN_CHIP}"]')`);
const dialogs = () => js(`document.querySelectorAll('[role="dialog"]').length`);
const why = async () => `dialog: ${String(await js(`${TOP}?.innerText ?? 'closed'`)).replace(/\s+/g, ' ').slice(-300)}`;
const clickButton = (re) => js(`(() => {
  const b = [...(${TOP}?.querySelectorAll('button') ?? [])].find((x) => ${re}.test(x.textContent ?? ''));
  if (!b) return false; b.click(); return true;
})()`);

/** A fresh store, then the episode page. `store` is what localStorage holds at load. */
async function open(store) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"', 30000);
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:share_nostr', '0');
    if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});
    for (const [k, v] of Object.entries(${JSON.stringify(store)})) localStorage.setItem(k, v);
    return 1; })()`);
  await send('Page.navigate', { url: EPISODE });
  await until('document.readyState === "complete"', 30000);
  const ok = await until(`!!${BOOST_EPISODE}`, 60000);
  await wait(1500);
  return !!ok && (await js('!!window.webln && !!window.__webln')) === true;
}
/** What a person switching tabs and windows does, five times, each wait past the
 *  hook's 1.2 s debounce. Returns how many balance asks it caused. */
async function cycles() {
  const before = (await rec()).getBalance;
  for (let i = 0; i < 5; i++) {
    await js(`(() => { window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); return 1; })()`);
    await wait(1600);
  }
  return (await rec()).getBalance - before;
}
/** Waits until the balance asks stop moving (a box in flight answers within 1 s). */
async function settle() {
  let last = -1;
  for (let i = 0; i < 12; i++) {
    const now = (await rec()).getBalance;
    if (now === last) return now;
    last = now;
    await wait(1600);
  }
  return last;
}
/** The header's ⚡ while a wallet is connected; with none, "Connect Lightning
 *  wallet" signed in, or "Connect wallet" in the Sign in menu signed out. */
async function openWallet() {
  const direct = await js(`(() => {
    const b = document.querySelector('button[aria-label="Manage Lightning wallet"], button[aria-label="Connect Lightning wallet"]');
    if (!b) return false; b.click(); return true; })()`);
  if (!direct) {
    await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /sign in/i.test(b.textContent ?? ''))?.click()`);
    await until(`[...document.querySelectorAll('[role="menuitem"]')].some((b) => /connect wallet/i.test(b.textContent ?? ''))`, 5000);
    await js(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => /connect wallet/i.test(b.textContent ?? ''))?.click()`);
  }
  return !!(await until(`${TOP} !== undefined`, 10000));
}
/** The wallet modal's picker → its WebLN row (it enables inline and closes). */
async function pickWebln() {
  if (!(await openWallet())) return false;
  if (!(await until(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent ?? ''))`, 10000))) return false;
  await clickButton('/webln/i');
  return !!(await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 10000));
}
async function closeDialogs() {
  for (let i = 0; i < 3 && (await dialogs()) > 0; i++) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(400);
  }
}
/** BOOST → 100 → SEND, and waits for the modal to close on its own (it does
 *  1.5 s after every leg paid). Returns whether it closed. */
async function boost() {
  await js(`${BOOST_EPISODE}?.click()`);
  if (!(await until(`!!(${FIELD})`, 20000))) return false;
  await js(`(() => { const f = ${FIELD}; f.blur(); f.focus(); f.select(); return 1; })()`);
  await wait(50);
  await send('Input.insertText', { text: '100' });
  await wait(200);
  if (!(await until(`!!(${SEND}) && !(${SEND}).disabled`, 30000))) return false;
  await js(`(${SEND}).click()`);
  return !!(await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 60000));
}

// ------------------------------------------------------------------------------------
if (section(1, 'Signed out, the extension present, nothing pressed: the page asks it nothing')) {
  t.ok('the episode page opens with the stand-in', await open({}));
  t.equal('tab and window switches ask for no balance', await cycles(), 0);
  const r = await rec();
  t.equal('the extension was never asked anything', { enable: r.enable, getBalance: r.getBalance }, { enable: 0, getBalance: 0 });
}

// ------------------------------------------------------------------------------------
if (section(2, 'Only the extension, never picked: a BOOST pays through it and never asks for the balance')) {
  for (const mode of ['allow', 'deny']) {
    t.ok(`${mode}: the episode page opens with the stand-in`, await open({ 'e2e:webln': mode }));
    t.ok(`${mode}: the boost completes and the modal closes`, await boost(), await why());
    const r = await rec();
    t.ok(`${mode}: the extension paid the legs (the fallback: it is the only wallet)`, r.keysend > 0 && r.enable > 0, JSON.stringify(r));
    t.equal(`${mode}: the balance was never asked for after the payment`, await settle(), 0);
    t.equal(`${mode}: tab and window switches ask for no balance`, await cycles(), 0);
  }
}

// ------------------------------------------------------------------------------------
if (section(3, 'WebLN picked in the wallet modal, an extension that asks every time: the box does not come back by itself')) {
  t.ok('the episode page opens with the stand-in', await open({ 'e2e:webln': 'allow' }));
  t.ok('the wallet modal picks WebLN', await pickWebln(), await why());
  t.ok('the chip shows the WebLN balance', await until(`!!document.querySelector('[title="${WEBLN_CHIP}"]')`, 15000),
    await js(`[...document.querySelectorAll('[title*=" sats ("]')].map((e) => e.title).join(' | ')`));
  const asked = await settle();
  t.ok('the pick asked for the balance (one read per surface at most)', asked >= 1 && asked <= 2, `asked ${asked}`);
  t.equal('the box closing, and tab and window switches, ask nothing more', await cycles(), 0);
  t.ok('the chip still shows the balance', await chipShown());
}

// ------------------------------------------------------------------------------------
if (section(4, 'WebLN picked, the extension REFUSES the balance: one ask, then none until the next pick')) {
  t.ok('the episode page opens with the stand-in', await open({ 'e2e:webln': 'deny' }));
  t.ok('the wallet modal picks WebLN', await pickWebln(), await why());
  t.equal('the pick asked once, and was refused', await settle(), 1);
  t.equal('the box closing, and tab and window switches, ask nothing more', await cycles(), 0);
  t.ok('a boost still pays through WebLN', await boost(), await why());
  t.ok('the extension paid the legs', (await rec()).keysend > 0, JSON.stringify(await rec()));
  t.equal('the payment asked for no balance after the refusal', await settle(), 1);
  t.equal('tab and window switches after it ask nothing', await cycles(), 0);
  // The person acts again: Disconnect, then the WebLN row once more.
  t.ok('the wallet modal opens on WebLN', await openWallet());
  t.ok('Disconnect is offered', await clickButton('/^\\s*disconnect\\s*$/i'));
  t.ok('the picker lists WebLN again', await until(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent ?? ''))`, 10000));
  await clickButton('/webln/i');
  await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 10000);
  await closeDialogs();
  t.equal('picking WebLN again asks once more', await settle(), 2);
  t.equal('and then nothing more', await cycles(), 0);
}

// ------------------------------------------------------------------------------------
if (section(5, 'Signed in (a throwaway key, a local relay), WebLN picked: the balance shows and stays quiet')) {
  t.ok('the episode page opens signed in, with the stand-in', await open({
    'e2e:webln': 'quiet',
    'bmb:relays': JSON.stringify([`ws://127.0.0.1:${relayPort}`]),
    'bmb:npub': npub,
    'bmb:signer': 'nip07',
  }));
  // "Connect Lightning wallet" is the header's state for signed in with no wallet
  // (components/auth-control.tsx); signed out it is the "Sign in" menu instead.
  t.ok('the header is signed in, with no wallet', await until(`!!document.querySelector('button[aria-label="Connect Lightning wallet"]')`, 20000));
  t.equal('nothing pressed: the extension was asked nothing', await rec().then((r) => ({ enable: r.enable, getBalance: r.getBalance })), { enable: 0, getBalance: 0 });
  t.ok('the wallet modal picks WebLN', await pickWebln(), await why());
  t.ok('the chip shows the WebLN balance', await until(`!!document.querySelector('[title="${WEBLN_CHIP}"]')`, 15000),
    await js(`[...document.querySelectorAll('[title*=" sats ("]')].map((e) => e.title).join(' | ')`));
  const asked = await settle();
  t.ok('the pick read the balance', asked >= 1, `asked ${asked}`);
  t.equal('tab hide/show reads nothing more', await cycles(), 0);
  t.ok('a boost pays through WebLN', await boost(), await why());
  const after = await settle();
  t.ok('a payment reads the balance again', after > asked && after <= asked + 2, `asked ${asked}, then ${after}`);
  t.ok('the chip still shows the balance', await chipShown());
}

// ------------------------------------------------------------------------------------
if (section(6, 'Only the extension, enabled by a fallback BOOST, then WebLN picked under "Switch wallet": the balance shows')) {
  t.ok('the episode page opens with the stand-in', await open({ 'e2e:webln': 'quiet' }));
  t.ok('a boost pays through the extension (the fallback)', await boost(), await why());
  t.equal('the fallback payment read no balance', await settle(), 0);
  t.ok('the wallet modal opens on WebLN', await openWallet());
  t.ok('"Switch wallet" is offered', await clickButton('/switch wallet/i'));
  t.ok('the picker lists WebLN', await until(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent ?? ''))`, 10000));
  await clickButton('/webln/i');
  // The card names itself on one screen (main) or shows its balance there
  // (ui-batch's <RailBalance>, which keeps "enabled for this site" on settings).
  t.ok('the press shows the WebLN card again', await until(`/webln enabled for this site/i.test(${TOP}?.innerText ?? '') || !!${TOP}?.querySelector('[data-card-part="main"]')`, 10000), await why());
  await closeDialogs();
  t.ok('the chip shows the WebLN balance', await until(`!!document.querySelector('[title="${WEBLN_CHIP}"]')`, 15000),
    await js(`[...document.querySelectorAll('[title*=" sats ("]')].map((e) => e.title).join(' | ')`));
  const read = await settle();
  // One read per surface at most, as in section 3: the header chip, and on
  // ui-batch the wallet modal's own balance, which mounts with the card.
  t.ok('the press read the balance (one read per surface at most)', read >= 1 && read <= 2, `asked ${read}`);
  t.equal('tab and window switches ask nothing more', await cycles(), 0);
}

// ------------------------------------------------------------------------------------
console.log('\nthe wire');
const payRoutes = refused.filter((p) => !p.startsWith('/api/nostr/'));
t.ok('no request reached /api/keysend, /api/lnurl or BoostBox', payRoutes.length === 0, payRoutes.join(', '));
t.ok('no uncaught exception in the page', exceptions.length === 0, exceptions.join(' || '));

await relay.close();
console.log(`\n${t.count} checks, ${t.fails} failed`);
if (t.fails === 0) console.log('all end-to-end checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
