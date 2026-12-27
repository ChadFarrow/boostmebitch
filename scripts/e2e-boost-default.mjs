// Drives the SET AS DEFAULT control on every surface that has one, in a real
// browser, and asserts what each surface opens with afterwards.
//
// THE REQUEST. Chad, with a screenshot of the single boost modal: *"leave this
// blank but maybe add a 'set as default' button below it and add a set default
// boost in the other sections that have to do with sat amounts"* — and, asked
// whether one number should serve them all, *"one for each section"*. So there
// are three keys, and the assertion that matters most is that they stay apart:
// boost-all MULTIPLIES its number by the track count, so a single-boost default
// read there is an album spend N times larger than the one the listener chose.
//
// WHAT IT PINS:
//
//   1. Single boost: opens blank with no default; the control saves, shows
//      ✓ default, clears; a cleared field never leaves the old amount on the
//      Send button; garbage or a sub-minimum stored value opens blank.
//   2. Boost-all opens at 100 beside a single-boost default, and saves and
//      clears its OWN key without touching the single boost's.
//   3. The zap dialog on a note card: the same, with its own key.
//   4. At 390 and 320 wide, no surface overflows sideways and the control
//      clears 24×24 (WCAG 2.5.8).
//   5. The wallet modal's Default amounts screen sets and clears all three,
//      refuses a number under the minimum, and an open boost modal under it
//      hears the change. Its connected view needs a wallet: a WebLN stand-in
//      whose every payment method rejects.
//
// NOTHING IS PAID OR PUBLISHED. No wallet is connected, so Send stays disabled,
// and this script never presses it. The control writes one localStorage key.
// Section 3 signs in with a THROWAWAY key (a NIP-07 shim, as e2e:favorites
// does) and points the app at an in-memory relay on port 0, and asserts that
// the zap control sent that relay nothing.
//
//   npm run build && npm start          # in another terminal
//   npm run e2e:boostdefault            # add --headed to watch it
//
// It needs the network: the episode comes from Podcast Index through the app's
// routes.
import { WEBLN_PRESENT, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';
import { existsSync, readFileSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
// The newest "What's new" entry, marked seen, or its dialog (ui-batch) opens
// over the page and takes the presses. main has none.
const WHATS_NEW = new URL('../lib/whats-new.ts', import.meta.url);
const WHATS_NEW_ID = existsSync(WHATS_NEW) ? (/id: '([^']+)'/.exec(readFileSync(WHATS_NEW, 'utf8'))?.[1] ?? '') : '';
const SEEN = `if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});`;
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr — value block AND track splits
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm start\` (after \`npm run build\`) in another terminal.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'boostdefault', args: ['--disable-gpu'] });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
// A wallet is present from the first page on, so BOOST and ZAP open their own
// dialog alone: with none, the wallet modal opens over it (WEBLN_PRESENT,
// scripts/cdp.mjs), and DIALOG, the first dialog, would close under a wallet
// that stays. It survives each localStorage.clear(): it lives in the page, not
// in storage. Section 5 installs its own WebLN, which runs after this one.
await send('Page.addScriptToEvaluateOnNewDocument', { source: WEBLN_PRESENT });

// ---- helpers ----------------------------------------------------------------
const DIALOG = `document.querySelector('[role="dialog"]')`;
const FIELD = `${DIALOG}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
const buttonIn = (re) =>
  `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const SET = buttonIn(/^set as default$/i);
const CLEAR = buttonIn(/^clear$/i);
const SEND = buttonIn(/^send [\d,]+ sats?$/i);
const fieldValue = () => js(`${FIELD}?.value ?? null`);
const stored = (key) => js(`localStorage.getItem(${JSON.stringify(key)})`);
const dialogText = () => js(`${DIALOG}?.innerText ?? ''`);
const setState = () => js(`(() => { const b = ${SET}; return b ? (b.disabled ? 'disabled' : 'enabled') : 'absent'; })()`);
const marked = async () => /✓\s*default/i.test(await dialogText());

/** Select the field's whole text, as a fresh tap does. `focus()` on a field
 *  that already has focus fires no focus event, so nothing would be selected
 *  and the next keystroke would edit the old number instead of replacing it. */
const selectAll = () => js(`(() => { const f = ${FIELD}; if (!f) return false; f.blur(); f.focus(); f.select(); return true; })()`);
/** Type over the field's whole text. */
async function type(text) {
  await selectAll();
  await wait(50);
  await send('Input.insertText', { text });
  await wait(150);
}
/** Backspace over the field's whole text: an emptied field. */
async function empty() {
  await selectAll();
  await wait(50);
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  }
  await wait(150);
}
/** A real key press on whatever has focus. Enter carries its text, or a
 *  native <button> is not activated by it. */
async function key(name) {
  const keys = {
    Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...keys[name] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...keys[name], text: undefined });
  await wait(200);
}
async function press(expr) {
  const found = await js(`(() => { const b = ${expr}; if (!b) return false; b.click(); return true; })()`);
  await wait(200);
  return found;
}

/** A fresh store, the episode page, and nothing open. `extra` runs before load. */
async function openEpisode(extra = '') {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`localStorage.clear(); ${SEEN} ${extra}`);
  await send('Page.navigate', { url: EPISODE_URL });
  await until('document.readyState === "complete"');
  return until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 60000);
}
async function openBoost() {
  await js(`document.querySelector('button[aria-label="Boost this episode"]')?.click()`);
  return until(`!!(${FIELD})`, 15000);
}
async function closeDialog() {
  // The two modals have a Cancel; the zap dialog has only the shell's ×.
  if (!(await press(buttonIn(/^(cancel|close)$/i)))) {
    await press(`${DIALOG}?.querySelector('button[aria-label="Close"]')`);
  }
  return until(`!${DIALOG}`, 5000);
}

// ---------------------------------------------------------------------------
section('1. Single boost');
t.ok('the episode offers BOOST', await openEpisode());
t.ok('the modal opens', await openBoost());
t.equal('with no default, the field is blank', await fieldValue(), '');
t.equal('the control is there, and disabled on a blank field', await setState(), 'disabled');

// The field used to report only a NON-empty value upward, so emptying it left
// `sats` at its last number: a blank field beside "Send 1000 sat". A default
// pre-fills the field, so emptying it is now the common way to type a new one.
await type('1000');
await empty();
const sentBlank = await js(`${SEND}?.textContent.trim() ?? ''`);
t.ok('an emptied field leaves no amount on Send', /send 0 sat/i.test(sentBlank), sentBlank);

await type('1000');
t.equal('1000 enables it', await setState(), 'enabled');
await press(SET);
t.equal('pressing it saves bmb:boost_default', await stored('bmb:boost_default'), '1000');
t.ok('the control now reads ✓ default', await marked());
t.ok('with a clear button', await js(`!!${CLEAR}`));
t.equal('and set-as-default is gone', await setState(), 'absent');

t.ok('the modal closes', await closeDialog());
await openBoost();
t.equal('reopened, the field holds the default', await fieldValue(), '1000');
t.ok('and the control reads ✓ default', await marked());

await empty();
t.equal('an emptied field is blank', await fieldValue(), '');
const sendText = await js(`${SEND}?.textContent.trim() ?? ''`);
t.ok('and Send no longer names the old amount', !/1,?000/.test(sendText), sendText);
t.ok('a blank field is not marked ✓ default', !(await marked()));

await type('1000');
await press(CLEAR);
t.equal('clear removes bmb:boost_default', await stored('bmb:boost_default'), null);
t.equal('and set-as-default is back, enabled', await setState(), 'enabled');
await closeDialog();
await openBoost();
t.equal('reopened after clear, the field is blank', await fieldValue(), '');

// The keyboard path. A script's `b.click()` moves no focus, so the clicks above
// could not see the control swap its <button> for a <span>: focus fell to
// <body>, and Escape stopped closing the modal, because the shell listens on
// its overlay. A real click in Chrome focuses the button too, so this is a
// mouse user's problem as much as a keyboard user's.
const focused = () => js(`(() => { const a = document.activeElement;
  return a && a !== document.body && ${DIALOG}?.contains(a) ? a.textContent.trim().toLowerCase() : null; })()`);
await type('1000');
await js(`${SET}?.focus()`);
await key('Enter');
t.equal('Enter on set-as-default saves it', await stored('bmb:boost_default'), '1000');
t.equal('focus stays on the control, which now reads clear', await focused(), 'clear');
await key('Enter');
t.equal('Enter on clear removes it', await stored('bmb:boost_default'), null);
t.equal('focus stays on the control, which reads set as default again', await focused(), 'set as default');
await key('Escape');
t.ok('Escape still closes the modal', await until(`!${DIALOG}`, 3000));
await openBoost();

await type('50');
t.equal('below 100, the control is disabled', await setState(), 'disabled');
await closeDialog();

for (const bad of ['abc', '50', '-5', '1e3', '100.5', '']) {
  await js(`localStorage.setItem('bmb:boost_default', ${JSON.stringify(bad)})`);
  await openBoost();
  t.equal(`a stored ${JSON.stringify(bad)} opens blank`, await fieldValue(), '');
  await closeDialog();
}

// ---------------------------------------------------------------------------
section('2. Boost-all, per track — its own key, never the single boost\'s');
async function openBoostAll() {
  await js(`document.querySelector('button[aria-label="More actions"]')?.click()`);
  await until(`[...document.querySelectorAll('[role="menuitem"]')].some((b) => /boost all \\d+ tracks/i.test(b.textContent))`, 10000);
  await js(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ tracks/i.test(b.textContent))?.click()`);
  return until(`!!(${FIELD})`, 15000);
}
t.ok('the episode offers BOOST again', await openEpisode(`localStorage.setItem('bmb:boost_default', '1000');`));
t.ok('boost-all opens from the ⋯ menu', await openBoostAll());
t.ok('it is the per-track field', /amount per track/i.test(await dialogText()));
t.equal('a single-boost default of 1000 does NOT fill it: it opens at 100', await fieldValue(), '100');
t.equal('its control is there, enabled at 100', await setState(), 'enabled');

await type('250');
await press(SET);
t.equal('pressing it saves bmb:boost_all_default', await stored('bmb:boost_all_default'), '250');
t.equal('and leaves bmb:boost_default alone', await stored('bmb:boost_default'), '1000');
t.ok('the control reads ✓ default', await marked());
await closeDialog();
await openBoostAll();
t.equal('reopened, boost-all holds its own default', await fieldValue(), '250');
await closeDialog();
await openBoost();
t.equal('and the single boost still holds its own', await fieldValue(), '1000');
await closeDialog();
await openBoostAll();
await press(CLEAR);
t.equal('clear on boost-all removes only its key', await stored('bmb:boost_all_default'), null);
t.equal('bmb:boost_default survives it', await stored('bmb:boost_default'), '1000');
await closeDialog();
await openBoostAll();
t.equal('reopened after clear, boost-all is back at 100', await fieldValue(), '100');
await closeDialog();

// ---------------------------------------------------------------------------
section('3. Zap a note — signed in with a throwaway key, local relay only');
const relayEvents = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => relayEvents.push(e) });
const PORT = await relay.ready;
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);
// A window.nostr indistinguishable from an extension, from the app's side —
// the shim e2e:favorites uses. Installed only now, so sections 1 and 2 ran
// with no signer at all.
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
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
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

// One boost note by a SECOND throwaway key, whose profile has a Lightning
// address — the dialog shows its amount field only then. In the feed cache's
// own shape (e2e:feedbuttons), dated an hour ahead so it sorts first.
const authorSk = generateSecretKey();
const authorPk = getPublicKey(authorSk);
const BOWL = '2d418249-453a-5714-8abc-5b657570b641'; // Bowl After Bowl
// The `amount` tag is what makes it a boost: a saved one without it is dropped (`savedStampHolds`, #1032).
const rawNote = finalizeEvent({
  kind: 1, created_at: Math.floor(Date.now() / 1000) + 3600,
  tags: [['i', `podcast:guid:${BOWL}`], ['amount', '21000']], content: 'E2E-ZAP a note to zap',
}, authorSk);
const NOTE = {
  id: rawNote.id, pubkey: authorPk, npub: nip19.npubEncode(authorPk), nevent: nip19.neventEncode({ id: rawNote.id }),
  createdAt: rawNote.created_at, content: rawNote.content, isBoost: true, client: null, podcastGuid: BOWL,
  episodeGuids: [], amountSats: 21, quotesResolved: true, replies: [], rawEvent: rawNote,
  author: { name: 'Zap Test', lud16: 'zaptest@example.invalid' },
};
const ZAP_BUTTON = `[...document.querySelectorAll('article')].find((a) => a.innerText.includes('E2E-ZAP'))?.querySelector('button[aria-label="Zap"]')`;

/** Signed in, the seeded note on the home feed. `extra` runs before load. */
async function openFeed(extra = '') {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`localStorage.clear(); ${SEEN}
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:feed:global', ${JSON.stringify(JSON.stringify([NOTE]))});
    ${extra}`);
  await send('Page.navigate', { url: `${APP}/` });
  await until('document.readyState === "complete"');
  return until(`!!(${ZAP_BUTTON})`, 40000);
}
async function openZap() {
  await js(`${ZAP_BUTTON}?.click()`);
  return until(`!!(${FIELD})`, 10000);
}

t.ok('signed in, the note offers ⚡ zap',
  await openFeed(`localStorage.setItem('bmb:boost_default', '1000'); localStorage.setItem('bmb:boost_all_default', '250');`));
t.ok('the zap dialog opens with its amount field', await openZap());
t.equal('the other two defaults do NOT fill it: it opens at 100', await fieldValue(), '100');
t.equal('its control is there, enabled at 100', await setState(), 'enabled');
const before = relayEvents.length;
await type('2100');
await press(SET);
t.equal('pressing it saves bmb:zap_default', await stored('bmb:zap_default'), '2100');
t.equal('bmb:boost_default is untouched', await stored('bmb:boost_default'), '1000');
t.equal('bmb:boost_all_default is untouched', await stored('bmb:boost_all_default'), '250');
t.ok('the control reads ✓ default', await marked());
await wait(1000);
t.equal('the relay received nothing from the control', relayEvents.length - before, 0);
t.ok('the zap dialog closes', await closeDialog());
await openZap();
t.equal('reopened, the zap dialog holds its own default', await fieldValue(), '2100');
await press(CLEAR);
t.equal('clear removes bmb:zap_default', await stored('bmb:zap_default'), null);
await closeDialog();
await openZap();
t.equal('reopened after clear, it is back at 100', await fieldValue(), '100');
await closeDialog();

// ---------------------------------------------------------------------------
section('4. Phone widths: no sideways overflow, and a control big enough to tap');
// The control's whole row (✓ default + clear, or set as default) must be on
// screen, and its button must clear 24×24 — in BOTH states, since the saved
// state is the wider one.
const measure = () => js(`(() => {
  const d = ${DIALOG};
  const b = ${SET} ?? ${CLEAR};
  const r = b ? b.getBoundingClientRect() : null;
  const row = b ? b.parentElement.getBoundingClientRect() : null;
  const de = document.documentElement;
  return JSON.stringify({
    page: de.scrollWidth - de.clientWidth,
    dialog: d ? d.scrollWidth - d.clientWidth : null,
    w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0,
    inside: row ? row.left >= 0 && row.right <= window.innerWidth : false,
  });
})()`).then(JSON.parse);
const surfaces = [
  ['single boost', openEpisode, openBoost, 'bmb:boost_default', '1000'],
  ['boost-all', openEpisode, openBoostAll, 'bmb:boost_all_default', '250'],
  ['zap', openFeed, openZap, 'bmb:zap_default', '2100'],
];
for (const [width, height] of [[390, 844], [320, 640]]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  for (const [name, load, open, storeKey, value] of surfaces) {
    for (const saved of [false, true]) {
      const label = `${width}px, ${name}, ${saved ? '✓ default' : 'no default'}`;
      await load(saved ? `localStorage.setItem(${JSON.stringify(storeKey)}, ${JSON.stringify(value)});` : '');
      await open();
      if (saved) t.ok(`${label}: it opens marked ✓ default`, await marked());
      const m = await measure();
      t.equal(`${label}: the page does not overflow`, m.page <= 0, true);
      t.equal(`${label}: the dialog does not overflow`, m.dialog !== null && m.dialog <= 0, true);
      t.ok(`${label}: the control's row is on screen`, m.inside, JSON.stringify(m));
      t.ok(`${label}: its button is at least 24×24`, m.w >= 24 && m.h >= 24, `${m.w}×${m.h}`);
      await closeDialog();
    }
  }
}
await send('Emulation.clearDeviceMetricsOverride');
await relay.close();

// ---------------------------------------------------------------------------
section('5. Wallet modal: a Default amounts screen for all three');
// The screen opens from a row of the CONNECTED view, so the test
// needs a connected wallet. A WebLN stand-in that can enable and report a
// balance and CAN PAY NOTHING: every payment method rejects.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance'] }),
    getBalance: async () => ({ balance: 0 }),
    keysend: async () => { throw new Error('e2e: this wallet pays nothing'); },
    sendPayment: async () => { throw new Error('e2e: this wallet pays nothing'); },
    makeInvoice: async () => { throw new Error('e2e: this wallet pays nothing'); },
  };
` });
// The wallet modal opens ON TOP of the boost modal, so it is the LAST dialog.
const TOP = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
const dialogs = () => js(`document.querySelectorAll('[role="dialog"]').length`);
const settingsField = (label) =>
  `[...(${TOP}?.querySelectorAll('label') ?? [])].find((l) => l.textContent.trim() === ${JSON.stringify(label)})?.control`;
const settingsValue = (label) => js(`${settingsField(label)}?.value ?? null`);
/** Type into a settings field and commit it with Enter, as a user does. */
async function setSetting(label, text) {
  await js(`(() => { const f = ${settingsField(label)}; if (!f) return false; f.blur(); f.focus(); f.select(); return true; })()`);
  await wait(50);
  if (text) await send('Input.insertText', { text });
  else {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    }
  }
  await key('Enter');
}
/** From an open boost modal: its wallet button. The WebLN stand-in is enabled
 *  in module memory only, so after a page load the picker shows first; picking
 *  WebLN connects it and CLOSES the wallet (wallet-modal.tsx,
 *  handleWeblnPickerClick), and the next open is the connected view. Its first
 *  screen lists rows; the Default amounts row opens the three fields. */
async function openWallet() {
  await press(buttonIn(/wallet/i));
  const connected = `!!${TOP}?.querySelector('[data-wallet-row="amounts"]')`;
  await until(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent)) || ${connected}`, 10000);
  if (!(await js(connected))) {
    await js(`[...${TOP}.querySelectorAll('button')].find((b) => /webln/i.test(b.textContent))?.click()`);
    await until(`document.querySelectorAll('[role="dialog"]').length === 1`, 10000);
    await press(buttonIn(/wallet/i));
    await until(connected, 10000);
  }
  await js(`${TOP}?.querySelector('[data-wallet-row="amounts"]')?.click()`);
  return until(`!!(${settingsField('Boost')})`, 5000);
}
async function closeTop() {
  await js(`${TOP}?.querySelector('button[aria-label="Close"]')?.click()`);
  return until(`document.querySelectorAll('[role="dialog"]').length === 1`, 5000);
}

t.ok('the episode offers BOOST', await openEpisode());
t.ok('the boost modal opens', await openBoost());
t.ok('its wallet button opens the wallet, connected, and its Default amounts row opens the three fields', await openWallet());
t.equal('two dialogs are open: the wallet is over the boost modal', await dialogs(), 2);
t.equal('with nothing saved, the Boost field is blank', await settingsValue('Boost'), '');
t.equal('so is Boost all, per track', await settingsValue('Boost all, per track'), '');
t.equal('so is Zap', await settingsValue('Zap'), '');

await setSetting('Boost', '1500');
t.equal('Boost 1500 saves bmb:boost_default', await stored('bmb:boost_default'), '1500');
await setSetting('Boost all, per track', '300');
t.equal('Boost all 300 saves bmb:boost_all_default', await stored('bmb:boost_all_default'), '300');
t.equal('and leaves bmb:boost_default alone', await stored('bmb:boost_default'), '1500');
await setSetting('Zap', '50');
t.equal('Zap 50 is under the minimum: nothing is saved', await stored('bmb:zap_default'), null);
t.equal('and the field goes back to blank', await settingsValue('Zap'), '');
await setSetting('Zap', '2100');
t.equal('Zap 2100 saves bmb:zap_default', await stored('bmb:zap_default'), '2100');
await setSetting('Zap', '');
t.equal('an emptied Zap field clears the default', await stored('bmb:zap_default'), null);

t.ok('the wallet closes, back to the boost modal', await closeTop());
t.equal('the open boost modal keeps what it opened with (blank)', await fieldValue(), '');
await type('1500');
t.ok('typing the new default shows ✓ default at once — the control heard the change', await marked());
await closeDialog();
await openBoost();
t.equal('reopened, the boost modal opens with 1500', await fieldValue(), '1500');

await type('1800');
await press(SET);
t.equal('SET AS DEFAULT in the modal saves 1800', await stored('bmb:boost_default'), '1800');
await openWallet();
t.equal('and the wallet\'s Default amounts screen shows 1800', await settingsValue('Boost'), '1800');
await closeTop();
await closeDialog();

for (const [width, height] of [[390, 844], [320, 640]]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  await openEpisode();
  await openBoost();
  await openWallet();
  const m = JSON.parse(await js(`(() => {
    const d = ${TOP};
    const de = document.documentElement;
    const fields = ['Boost', 'Boost all, per track', 'Zap'].map((label) => {
      const f = [...d.querySelectorAll('label')].find((l) => l.textContent.trim() === label)?.control;
      const r = f ? f.getBoundingClientRect() : null;
      return r ? { w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= 0 && r.right <= window.innerWidth } : null;
    });
    return JSON.stringify({ page: de.scrollWidth - de.clientWidth, dialog: d.scrollWidth - d.clientWidth, fields });
  })()`));
  t.equal(`${width}px wallet: the page does not overflow`, m.page <= 0, true);
  t.equal(`${width}px wallet: the dialog does not overflow`, m.dialog <= 0, true);
  t.ok(`${width}px wallet: all three fields are on screen and at least 24×24`,
    m.fields.every((f) => f && f.inside && f.w >= 24 && f.h >= 24), JSON.stringify(m.fields));
  await closeTop();
  await closeDialog();
}
await send('Emulation.clearDeviceMetricsOverride');

// ---------------------------------------------------------------------------
section('Page health');
t.equal('no page exceptions', exceptions, []);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
