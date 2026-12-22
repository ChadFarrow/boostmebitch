// The account menu (avatar ▾ in the header): rows, and a screen per row.
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:accountmenu                       # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:accountmenu -- --headed --keep
//
// ASKED FOR (Chad, 2026-12-05, on the design canvas "BMB menu cleanup"): the
// menu as rows, not buttons; one new screen, "Nostr settings", that lists
// everything this app posts in the user's name; muted accounts and the keys one
// level down; "no option goes away".
//
// WHAT IT PINS:
//   1. The first screen: the header, then a row per thing — Nostr settings
//      (with its value), the three switches (spam, New count, theme) in place,
//      Report a bug, Sign out. No Muted accounts row with no mutes, and no
//      Keys row when neither of its two applies. Every row is at least 44px
//      tall, the screen rows 52px.
//   2. Nostr settings: the three-way boost choice writes the SAME keys the
//      boost modals read (`bmb:share_nostr`, `bmb:share_nostr_as`); the
//      receipts switch is here; its "Nothing is published while …" notice
//      follows the choice on the SAME screen at once (`recheck`); the totals
//      switch shows only with receipts on. "← Account" has the focus on entry,
//      and back puts it on the row, whose value now says what changed.
//   3. The Favorites row names the mode in the control's words and goes to
//      /favorites; the NWC backup row opens the wallet; Spark wallet backup is a switch.
//   4. Muted accounts: the row counts them; its screen lists them; an unmute
//      changes the count; the row goes when the list is empty.
//   5. Keys & private lists: the row shows when the lists open by themselves;
//      "ask me again instead" leaves the screen saying there is nothing to set.
//   6. The wallet's Streaming screen keeps the SAME receipts switch, signed in
//      and signed out: a change in one place is the state the other shows.
//      And the Posting row's value never says "receipts on" alone while the
//      screen says nothing is published (Anonymous).
//   7. The keyboard: Enter on a row opens its screen, Escape closes the menu.
//   8. 320×568 and 390: no horizontal overflow, every control inside the menu.
//   9. YOUR FAVORITES (PR 4, mockup B): All favorites goes to /favorites with
//      the page's own count, never 0; "Who can see them" names the mode and,
//      like "Backup, restore, OPML", opens the "Your favorites" window
//      (components/favorites-settings.tsx) above the page with the menu
//      closed. While the mode dialog is up its backdrop covers the window's ×
//      and Escape reaches the dialog only; once it closes, Escape closes the
//      window.
//
// ONE ROW STYLE (Chad, 2026-12-06: "the style needs to be a little more
// consistent"; the wallet menu is the model): every row of the first screen
// has its label at the same x, a filled glyph cell in the Nostr colour, at
// least 52px, and an ON/OFF box in the Nostr colour where it has one; the
// header carries the "NOSTR ACCOUNT" stamp; a row's hover colour shows only
// where the device can hover (iOS keeps :hover on the last tapped element);
// the receipts switches are magenta on "Nostr settings" and yellow in the
// wallet, and each is named by its own title.
//
// PARKED RECEIPTS (Chad, 2026-12-06: "just remove it from the UI and stuff, but
// definitely keep the code"): the receipts and totals switches show only in an app
// built with NEXT_PUBLIC_STREAM_RECEIPTS=1. By default sections 2 and 6 check that
// they are gone and that an opt-in stored before the park is KEPT, unread (Chad,
// 2026-12-12: "keep the stored choices"). RECEIPTS=1
// runs the receipts checks of 2 and 6 against a dev server started with that variable.
//
// A throwaway key behind `window.nostr` and an in-memory relay, as e2e:npmenu
// does it, and a WebLN stand-in that can pay nothing. NOTHING reaches a public
// relay or Podcast Index.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait, SEEN_WHATS_NEW } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

// Streaming receipts are PARKED unless the app was built with
// NEXT_PUBLIC_STREAM_RECEIPTS=1 (Chad, 2026-12-06). RECEIPTS=1 runs the receipts checks
// against such a server; the default checks the parked app.
const RECEIPTS = process.env.RECEIPTS === '1';
const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);
const relay = createRelay({ port: 0, log: null, onEvent: () => {} });
const { events } = relay;
const PORT = await relay.ready;

const MUTE_A = 'a'.repeat(64);
const MUTE_B = 'b'.repeat(64);
// In the past: the app's own republish (an unmute) must be the NEWER event.
const T0 = Math.floor(Date.now() / 1000) - 3600;
function seedMutes(pubkeys) {
  for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
  if (!pubkeys.length) return;
  const ev = finalizeEvent({ kind: 10000, created_at: T0, tags: pubkeys.map((p) => ['p', p]), content: '' }, sk);
  events.set(ev.id, ev);
}

const { page } = await launchChrome({ name: 'accountmenu', args: ['--disable-gpu'] });
const { send, js, until } = page;
const t = checker();
const pageErrors = [];

await send('Page.enable');
await send('Runtime.enable');
await send('Runtime.addBinding', { name: 'bmbSigner' });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const waiting = new Map();
  window.__bmbResolve = (rid, out, err) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); err ? p.reject(new Error(err)) : p.resolve(out); };
  let n = 0;
  const call = (fn, args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = {
    getPublicKey: () => call('getPublicKey', []),
    signEvent: (e) => call('signEvent', [e]),
    nip44: { encrypt: (p, t) => call('nip44.encrypt', [p, t]), decrypt: (p, c) => call('nip44.decrypt', [p, c]) },
    nip04: { encrypt: (p, t) => call('nip04.encrypt', [p, t]), decrypt: (p, c) => call('nip04.decrypt', [p, c]) },
  };
  // A WebLN stand-in that reports a balance and CAN PAY NOTHING.
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance'] }),
    getBalance: async () => ({ balance: 2169 }),
    keysend: async () => { throw new Error('e2e: this wallet pays nothing'); },
    sendPayment: async () => { throw new Error('e2e: this wallet pays nothing'); },
    makeInvoice: async () => { throw new Error('e2e: this wallet pays nothing'); },
  };
})();` });

page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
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
    await send('Runtime.evaluate', { expression: `window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(out ?? null)}, ${JSON.stringify(err)})` });
  }
});

const TRIGGER = `document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`;
const MENU = `${TRIGGER}?.parentElement?.querySelector('[role="menu"]')`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
// #617: a modal steps back off its history entry one task after it closes.
const NO_MODAL = `!document.querySelector('[role="dialog"]') && !(history.state?.bmbModals ?? []).length`;

/** A real mouse press at the middle of the element `expr` evaluates to. */
async function pressAt(expr) {
  const at = await js(`(() => {
    const el = ${expr}; if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!at) return false;
  await wait(120);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
const inMenu = (sel) => `${MENU}?.querySelector(${JSON.stringify(sel)})`;
const menuButton = (re) => `[...(${MENU}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
async function key(k, code, vk) {
  // Enter needs its `text`, or Chrome makes no click from it.
  const text = k === 'Enter' ? { text: '\r' } : {};
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, ...(type === 'keyDown' ? text : {}) });
  }
}
const rowValue = (id) => js(`${inMenu(`[data-menu-row="${id}"] [data-row-value]`)}?.textContent ?? null`);
// "My clips" is there only in a build with NEXT_PUBLIC_CLIPS=on, so the checks leave it out.
const rows = async () => JSON.parse(await js(`JSON.stringify([...(${MENU}?.querySelectorAll('[data-menu-row]') ?? [])].map((b) => b.dataset.menuRow).filter((id) => id !== 'my-clips'))`));
/** The computed colour of a Tailwind colour class, from a probe element. */
const tokenColour = (cls) => js(`(() => { const d = document.createElement('span'); d.className = ${JSON.stringify(cls)};
  document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);

async function signedIn({ mutes = [], extra = {} } = {}) {
  seedMutes(mutes);
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  // Seen again after the clear, or the "What's new" window opens over the menu.
  await js(`(() => { localStorage.clear(); ${SEEN_WHATS_NEW}
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:${npub}', 'off');
    for (const [k, v] of Object.entries(${JSON.stringify(extra)})) localStorage.setItem(k, v);
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/listen` });
  // /listen: a page with the app header (/privacy has none, so no menu).
  await until(`!!${TRIGGER}`, 30000);
}
async function openMenu() {
  if (!(await js(`!!${MENU}`))) await pressAt(TRIGGER);
  return until(`!!${MENU}`, 5000);
}
async function closeMenu() {
  if (await js(`!!${MENU}`)) await pressAt(TRIGGER);
  return until(`!${MENU}`, 5000);
}

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// ---------------------------------------------------------------------------
console.log('\n1. The first screen');
await signedIn();
t.ok('the menu opens', await openMenu());
t.equal('its rows, in order (no mutes, no keys row)', await rows(),
  ['all-favorites', 'fav-privacy', 'fav-tools', 'posting', 'spam', 'new-badge', 'theme', 'bug', 'signout']);
// The row names each switch the build has, so the middle part follows the server's flags.
const posting = async () => (await rowValue('posting') ?? '').replace(/ · (playlists|clips) off/g, '');
t.equal('Nostr settings says where boosts go, and its three switches', await posting(), 'Boosts: my feed · mutes on · settings on · wallet backup on');
const sw = JSON.parse(await js(`JSON.stringify({
  spam: !!${inMenu('[data-spam-setting]')},
  badge: !!${inMenu('[data-new-badge-setting]')},
  theme: [...${MENU}.querySelectorAll('[role="menuitem"]')].some((b) => /light mode|dark mode/i.test(b.textContent)),
  head: /edit profile/i.test(${MENU}.textContent) && /my boosts/i.test(${MENU}.textContent),
})`));
t.equal('the header and the three switches are there', sw, { spam: true, badge: true, theme: true, head: true });
t.ok('"Report a bug" and "Sign out" are each a button with exactly that text',
  await js(`!!${menuButton('/^Report a bug$/')} && !!${menuButton('/^Sign out$/')}`));
const NOSTR = await tokenColour('text-nostr');
const BOLT = await tokenColour('text-bolt');
const look = JSON.parse(await js(`JSON.stringify([...${MENU}.querySelectorAll('[data-menu-row]')].map((b) => {
  const label = b.querySelector('[data-row-label]'); const glyph = b.querySelector('[data-row-glyph]');
  return { id: b.dataset.menuRow, h: Math.round(b.getBoundingClientRect().height),
    x: label ? Math.round(label.getBoundingClientRect().left * 2) / 2 : null,
    glyph: !!glyph && (glyph.textContent.trim() !== '' || !!glyph.querySelector('svg')),
    glyphColour: glyph ? getComputedStyle(glyph).color : null,
    onoff: b.querySelector('[data-row-onoff]') ? getComputedStyle(b.querySelector('[data-row-onoff]')).color : null };
}))`));
t.ok('every row is at least 52px tall', look.every((r) => r.h >= 52), JSON.stringify(look.map((r) => [r.id, r.h])));
t.ok('every row\'s label starts at the same x', look.every((r) => r.x !== null && r.x === look[0].x), JSON.stringify(look.map((r) => [r.id, r.x])));
t.ok('every row has a glyph, in the Nostr colour', look.every((r) => r.glyph && r.glyphColour === NOSTR),
  JSON.stringify(look.map((r) => [r.id, r.glyph, r.glyphColour])) + ' nostr=' + NOSTR);
t.ok('the ON boxes (spam, New count) are in the Nostr colour, not the Lightning one',
  look.filter((r) => r.onoff).length === 2 && look.every((r) => !r.onoff || r.onoff === NOSTR), JSON.stringify(look.map((r) => [r.id, r.onoff])) + ' bolt=' + BOLT);
t.ok('the header carries the NOSTR ACCOUNT stamp, as the wallet carries LIGHTNING WALLET',
  await js(`/NOSTR ACCOUNT/.test(${inMenu('[data-menu-stamp]')}?.textContent ?? '')`));
// iOS keeps :hover on the last element a finger tapped, so an unguarded
// hover colour stuck on one row's label (Chad's photo, 2026-12-06).
// Touch emulation is what makes Chrome report `(hover: none)`: it ignores
// `Emulation.setEmulatedMedia`'s hover feature (measured 2026-12-06). The
// mouse still sets :hover, as a tap does on iOS, so the old unguarded class
// turned the label magenta here, and the guarded one does not.
async function labelColourUnderMouse(hover) {
  await send('Emulation.setTouchEmulationEnabled', { enabled: hover === 'none', maxTouchPoints: 5 });
  if (!(await until(`matchMedia('(hover: ${hover})').matches`, 2000))) return `could not emulate hover: ${hover}`;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  if (!(await js(`!!${inMenu('[data-menu-row="posting"] [data-row-label]')}`))) return 'no label';
  const at = JSON.parse(await js(`JSON.stringify((() => { const r = ${inMenu('[data-menu-row="posting"]')}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })())`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await wait(250);
  const c = await js(`getComputedStyle(${inMenu('[data-menu-row="posting"] [data-row-label]')}).color`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  return c;
}
const noHover = await labelColourUnderMouse('none');
t.ok('no hover (a phone): a row under the pointer keeps its colour', noHover !== NOSTR && /^rgb/.test(noHover), noHover);
t.equal('…and with a mouse it turns magenta', await labelColourUnderMouse('hover'), NOSTR);
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
t.ok('a spam switch press does not close the menu', await pressAt(inMenu('[data-spam-setting]')) && (await wait(300), await js(`!!${MENU}`)));
await pressAt(inMenu('[data-spam-setting]')); // back to on

// ---------------------------------------------------------------------------
console.log('\n2. Nostr settings');
if (!RECEIPTS) {
  // PARKED (Chad, 2026-12-06): a listener who opted in before the park. The
  // stored choice is kept (Chad, 2026-12-12) but not read: the row must not
  // claim a record.
  await closeMenu();
  await signedIn({ extra: { 'bmb:stream_receipts': '1', 'bmb:stream_summaries': '1' } });
  await openMenu();
  t.equal('parked: the row says nothing of a streaming record', await posting(), 'Boosts: my feed · mutes on · settings on · wallet backup on');
  await wait(1000);
  t.ok('parked: the stored opt-in is kept',
    await js(`localStorage.getItem('bmb:stream_receipts') === '1' && localStorage.getItem('bmb:stream_summaries') === '1'`));
}
await pressAt(inMenu('[data-menu-row="posting"]'));
t.ok('the screen opens with its title', await until(`!!${inMenu('[data-menu-screen="posting"]')} && /Nostr settings/.test(${MENU}.querySelector('h4')?.textContent ?? '')`, 3000));
t.ok('"← Account" has the focus', await until(`document.activeElement?.hasAttribute?.('data-menu-back')`, 2000));
const pick = (label) => `[...(${MENU}?.querySelectorAll('button[aria-pressed]') ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
t.equal('the three choices, My feed pressed',
  JSON.parse(await js(`JSON.stringify([...${MENU}.querySelectorAll('button[aria-pressed]')].map((b) => b.textContent.trim() + ':' + b.getAttribute('aria-pressed')))`)),
  ['My feed:true', 'Anonymous:false', "Don't post:false"]);
const receipts = `[...(${MENU}?.querySelectorAll('[role="switch"]') ?? [])]`;
if (RECEIPTS) {
  t.equal('one switch (receipts), no totals switch while receipts are off', await js(`${receipts}.length`), 1);
  t.equal('the receipts switch is named by its own title',
    await js(`${inMenu('[data-receipts-switch]')}?.getAttribute('aria-label') ?? null`), 'Public record of my streaming payments');
  await pressAt(`${receipts}[0]`);
  t.ok('receipts on: bmb:stream_receipts is 1, and the totals switch shows',
    await until(`localStorage.getItem('bmb:stream_receipts') === '1' && ${receipts}.length === 2`, 3000));
  t.equal('…its own name too', await js(`${inMenu('[data-totals-switch]')}?.getAttribute('aria-label') ?? null`), 'Also publish a total per show or album');
  // The two disclosures this screen exists to make (docs/streaming.md, "Its words name
  // both disclosures"). A plainer rewrite dropped the second one once (#827, caught in
  // review): a failure here means the words lost a fact, not that the test needs new words.
  const screenText = `(${MENU}?.textContent ?? '').replace(/\\s+/g, ' ')`;
  t.ok('the receipts text says the events add up to a public list of what you listen to',
    await js(`${screenText}.includes('a public list of what you listen to')`));
  t.ok('the totals text says one lookup lists everyone who streamed to a show',
    await js(`${screenText}.includes('One lookup also lists everyone who streamed to that show')`));
  await wait(400); // the track's colour fades in over 150ms
  t.equal('on "Nostr settings" the switch is magenta, a Nostr setting',
    await js(`getComputedStyle(${inMenu('[data-receipts-switch] [data-switch-track]')}).borderColor`), NOSTR);
  t.ok('…with no "Nothing is published" notice on My feed', !(await js(`/Nothing is published/.test(${MENU}.textContent)`)));
} else {
  t.equal('parked: no receipts or totals switch on Nostr settings', await js(`${receipts}.length`), 0);
  t.ok('parked: no receipts words either', !(await js(`/Public record of my streaming payments|Nothing is published/.test(${MENU}.textContent)`)));
}
await pressAt(pick('Anonymous'));
t.ok('Anonymous writes the keys the boost modals read',
  await until(`localStorage.getItem('bmb:share_nostr') === '1' && localStorage.getItem('bmb:share_nostr_as') === 'site'`, 3000));
if (RECEIPTS) {
  t.ok('…and the receipts notice says Anonymous at once, on the same screen',
    await until(`/Nothing is published while boosts are set to Anonymous/.test(${MENU}.textContent)`, 3000));
}
await pressAt(pick("Don't post"));
t.ok("Don't post writes bmb:share_nostr = 0", await until(`localStorage.getItem('bmb:share_nostr') === '0'`, 3000));
if (RECEIPTS) {
  t.ok('…and the notice follows it', await until(`/Nothing is published while boosts are set to “Don’t post”/.test(${MENU}.textContent)`, 3000));
}
await pressAt(pick('My feed'));
t.ok('My feed: share on, as self, and no notice', await until(`localStorage.getItem('bmb:share_nostr') === '1'
  && localStorage.getItem('bmb:share_nostr_as') === 'self' && !/Nothing is published/.test(${MENU}.textContent)`, 3000));
if (RECEIPTS) {
  await pressAt(`${receipts}[1]`);
  t.ok('the totals switch writes bmb:stream_summaries', await until(`localStorage.getItem('bmb:stream_summaries') === '1'`, 3000));
}
t.equal('the Favorites row names the mode in the control\'s words', await rowValue('favorites'), 'Not on Nostr');
t.equal('the two wallet backup rows say what is true with no wallet here', [await rowValue('spark-backup'), await rowValue('nwc-backup')],
  ['On: a Spark wallet that you open here gets an encrypted backup.', 'No NWC wallet is connected on this device. Opens the wallet.']);
const settingRows = JSON.parse(await js(`JSON.stringify([...${MENU}.querySelectorAll('[data-menu-screen="posting"] [data-menu-row]')].map((b) => [b.dataset.menuRow, b.querySelector('[data-row-note]')?.textContent ?? null]))`));
t.equal('every row names its default', settingRows.filter(([id]) => !id.startsWith('send-')), [
  ['favorites', 'Default: asked at your first favorite'], ['sync-mutes', 'Default: on'], ['sync-settings', 'Default: on'],
  ['spark-backup', 'Default: on'], ['nwc-backup', 'Default: off'], ['list-unlock', 'Default: on for a browser extension']]);
t.ok('...the types this build can send too, off', settingRows.filter(([id]) => id.startsWith('send-')).every(([, n]) => n === 'Default: off'));
t.ok('the screen says the choices are for this device', await js(`/for this account on\\s+this device/.test(${MENU}.textContent)`));
t.ok('it never says Block', !(await js(`/\\bblock/i.test(${MENU}.textContent)`)));
const small = JSON.parse(await js(`JSON.stringify([...${MENU}.querySelectorAll('button')].map((b) => [b.textContent.trim().slice(0, 24), Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]).filter(([, w, h]) => w < 24 || h < 24))`));
t.equal('every control is 24 x 24 or more', small, []);
await pressAt(inMenu('[data-menu-back]'));
t.ok('back: the first screen, focus on the Posting row', await until(`document.activeElement?.dataset?.menuRow === 'posting'`, 2000));
t.equal('…whose value now names what changed', await posting(), `Boosts: my feed${RECEIPTS ? ' · streaming record on' : ''} · mutes on · settings on · wallet backup on`);
if (RECEIPTS) {
  // A row value is a claim: with Anonymous, receipts are on and none publish.
  await pressAt(inMenu('[data-menu-row="posting"]'));
  await until(`!!${inMenu('[data-menu-screen="posting"]')}`, 3000);
  await pressAt(pick('Anonymous'));
  await until(`/Nothing is published while boosts are set to Anonymous/.test(${MENU}.textContent)`, 3000);
  await pressAt(inMenu('[data-menu-back]'));
  t.equal('with Anonymous, the row says the record is on and not published, as the screen does',
    await posting(), 'Boosts: anonymous · streaming record on, not published · mutes on · settings on · wallet backup on');
  await pressAt(inMenu('[data-menu-row="posting"]'));
  await until(`!!${inMenu('[data-menu-screen="posting"]')}`, 3000);
  await pressAt(pick('My feed'));
  await until(`localStorage.getItem('bmb:share_nostr_as') === 'self'`, 3000);
  await pressAt(inMenu('[data-menu-back]'));
}
await closeMenu();
t.ok('a closed and opened menu starts on the first screen', await openMenu() && await js(`!!${inMenu('[data-menu-screen="main"]')}`));

// ---------------------------------------------------------------------------
console.log('\n3. The Favorites and NWC backup rows leave the menu, the Spark one is a switch');
await pressAt(inMenu('[data-menu-row="posting"]'));
await until(`!!${inMenu('[data-menu-screen="posting"]')}`, 3000);
await pressAt(inMenu('[data-menu-row="favorites"]'));
t.ok('Favorites list opens the "Your favorites" window and closes the menu',
  await until(`!!document.querySelector('[data-fav-settings]') && !${MENU}`, 5000));
await js(`${DIALOG}?.querySelector('button[aria-label^="Close"]')?.click()`);
await until(NO_MODAL, 5000);
await openMenu();
await pressAt(inMenu('[data-menu-row="posting"]'));
await until(`!!${inMenu('[data-menu-screen="posting"]')}`, 3000);
const sparkOn = () => js(`${inMenu('[data-menu-row="spark-backup"]')}?.getAttribute('aria-checked')`);
await pressAt(inMenu('[data-menu-row="spark-backup"]'));
t.ok('Spark wallet backup is a switch here: off with no wallet open, and the menu stays', await until(`${inMenu('[data-menu-row="spark-backup"]')}?.getAttribute('aria-checked') === 'false'`, 3000), await sparkOn());
await pressAt(inMenu('[data-menu-row="spark-backup"]'));
t.ok('...and on again', await until(`${inMenu('[data-menu-row="spark-backup"]')}?.getAttribute('aria-checked') === 'true'`, 3000), await sparkOn());
await closeMenu();
for (const id of ['nwc-backup']) {
  await openMenu();
  await pressAt(inMenu('[data-menu-row="posting"]'));
  await until(`!!${inMenu('[data-menu-screen="posting"]')}`, 3000);
  await pressAt(inMenu(`[data-menu-row="${id}"]`));
  t.ok(`${id} opens the wallet and closes the menu`, await until(`!!document.querySelector('[role="dialog"]') && !${MENU}`, 5000));
  await wait(600);
  await js(`${DIALOG}?.querySelector('button[aria-label^="Close"]')?.click()`);
  await until(NO_MODAL, 5000);
}

// ---------------------------------------------------------------------------
console.log('\n4. Muted accounts');
await signedIn({ mutes: [MUTE_A, MUTE_B] });
await openMenu();
t.ok('the row counts the mutes from the relay', await until(`(${inMenu('[data-menu-row="muted"] [data-row-value]')}?.textContent ?? '') === '2 accounts'`, 15000),
  await rowValue('muted'));
t.equal('…between Posting and the switches', (await rows()).slice(3, 5), ['posting', 'muted']);
await pressAt(inMenu('[data-menu-row="muted"]'));
t.ok('its screen lists the two', await until(`${MENU}?.querySelectorAll('[data-muted-list] li').length === 2`, 3000));
await pressAt(`[...${MENU}.querySelectorAll('[data-muted-list] li button')][0]`);
t.ok('an unmute takes one off the list', await until(`${MENU}?.querySelectorAll('[data-muted-list] li').length === 1`, 5000));
await pressAt(inMenu('[data-menu-back]'));
t.equal('back: the row says 1 account', await rowValue('muted'), '1 account');
await pressAt(inMenu('[data-menu-row="muted"]'));
await until(`${MENU}?.querySelectorAll('[data-muted-list] li').length === 1`, 3000);
await pressAt(`${MENU}.querySelector('[data-muted-list] li button')`);
t.ok('the last unmute: the screen says there are none', await until(`!!${inMenu('[data-muted-list="empty"]')}`, 5000));
await pressAt(inMenu('[data-menu-back]'));
t.ok('back: no Muted accounts row', await until(`!${inMenu('[data-menu-row="muted"]')}`, 3000));
await closeMenu();

// ---------------------------------------------------------------------------
console.log('\n5. Keys & private lists');
await signedIn({ extra: { [`bmb:list_unlock:${npub}`]: '1' } });
await openMenu();
t.equal('the row shows, with what applies', await rowValue('keys'), 'Private lists open by themselves');
await pressAt(inMenu('[data-menu-row="keys"]'));
t.ok('its screen has the way back out', await until(`/ask me again instead/i.test(${MENU}?.textContent ?? '')`, 3000));
await pressAt(menuButton('/^ask me again instead$/i'));
t.ok('…which clears the flag and says there is nothing to set', await until(`localStorage.getItem('bmb:list_unlock:${npub}') !== '1'
  && /Nothing to set here/.test(${MENU}?.textContent ?? '')`, 3000));
await pressAt(inMenu('[data-menu-back]'));
t.equal('…and the reading switch on "Nostr settings" is the same value', await js(`localStorage.getItem('bmb:list_unlock:${npub}')`), '0');
t.ok('back: no Keys row', await until(`!!${inMenu('[data-menu-screen="main"]')} && !${inMenu('[data-menu-row="keys"]')}`, 3000));
await closeMenu();

// ---------------------------------------------------------------------------
console.log(RECEIPTS ? '\n6. The wallet keeps the same receipts switch' : '\n6. The wallet has no receipts switch (parked)');
async function connectWebln() {
  // Signed in, the header has its own Connect button; signed out, "Connect
  // wallet" is a row of the "Sign in" dropdown.
  if (await until(`!!document.querySelector('button[aria-label="Connect Lightning wallet"]')`, 8000)) {
    await js(`document.querySelector('button[aria-label="Connect Lightning wallet"]').click()`);
  } else {
    await js(`[...document.querySelectorAll('header button[aria-haspopup="menu"]')].find((b) => /sign in/i.test(b.textContent)).click()`);
    await until(`[...document.querySelectorAll('[role="menu"] button')].some((b) => /connect wallet/i.test(b.textContent))`, 5000);
    await js(`[...document.querySelectorAll('[role="menu"] button')].find((b) => /connect wallet/i.test(b.textContent)).click()`);
  }
  await until(`[...(${DIALOG}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent))`, 10000);
  await js(`[...${DIALOG}.querySelectorAll('button')].find((b) => /webln/i.test(b.textContent)).click()`);
  return until(NO_MODAL, 10000);
}
const walletReceipts = `${DIALOG}?.querySelector('[data-receipts-switch]')`;
async function walletStreaming() {
  await pressAt(`document.querySelector('header button[aria-label="Manage Lightning wallet"]')`);
  await until(`!!${DIALOG}?.querySelector('[data-wallet-row="streaming"]')`, 10000);
  await wait(500);
  await pressAt(`${DIALOG}.querySelector('[data-wallet-row="streaming"]')`);
  return until(`!!(${walletReceipts})`, 5000);
}
/** The Streaming screen open, whatever it holds (the parked app has no receipts switch). */
async function walletStreamingScreen() {
  await pressAt(`document.querySelector('header button[aria-label="Manage Lightning wallet"]')`);
  await until(`!!${DIALOG}?.querySelector('[data-wallet-row="streaming"]')`, 10000);
  await wait(500);
  await pressAt(`${DIALOG}.querySelector('[data-wallet-row="streaming"]')`);
  return until(`!!${DIALOG}?.querySelector('[data-wallet-back]')`, 5000);
}
async function closeWallet() {
  await key('Escape', 'Escape', 27);
  return until(NO_MODAL, 5000);
}
if (RECEIPTS) {
  await signedIn({ extra: { 'bmb:stream_receipts': '1' } });
  t.ok('a WebLN stand-in connects', await connectWebln());
  t.ok('signed in: the Streaming screen has the receipts switch', await walletStreaming());
  t.ok('…on, as the menu set it', await js(`(${walletReceipts}).getAttribute('aria-checked') === 'true'`));
  t.equal('in the wallet the same switch is yellow, a Lightning screen',
    await js(`getComputedStyle((${walletReceipts}).querySelector('[data-switch-track]')).borderColor`), BOLT);
  await pressAt(walletReceipts);
  t.ok('…and a press there turns it off', await until(`localStorage.getItem('bmb:stream_receipts') !== '1' && (${walletReceipts}).getAttribute('aria-checked') === 'false'`, 3000));
  await closeWallet();
  await openMenu();
  t.equal('the Nostr settings row says so', await posting(), 'Boosts: my feed · mutes on · settings on · wallet backup on');
  await pressAt(inMenu('[data-menu-row="posting"]'));
  await until(`!!${inMenu('[data-menu-screen="posting"]')}`, 3000);
  t.ok('…and its screen shows the same switch off', await js(`${receipts}[0]?.getAttribute('aria-checked') === 'false'`));
  await pressAt(`${receipts}[0]`);
  await until(`localStorage.getItem('bmb:stream_receipts') === '1'`, 3000);
  await closeMenu();
  t.ok('turned on in the menu, the wallet shows it on', await walletStreaming() && await js(`(${walletReceipts}).getAttribute('aria-checked') === 'true'`));
  await closeWallet();

  // Signed out: there is no account menu, so the wallet is the one place.
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); ${SEEN_WHATS_NEW} localStorage.setItem('bmb:stream_receipts', '1'); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/listen` });
  await until(`[...document.querySelectorAll('header button[aria-haspopup="menu"]')].some((b) => /sign in/i.test(b.textContent))`, 30000);
  await connectWebln();
  t.ok('signed out: the Streaming screen still has the switch', await walletStreaming());
  t.ok('…with the signed-out notice', await until(`/Nothing is published while you are signed out/i.test(${DIALOG}?.textContent ?? '')`, 3000),
    await js(`(${DIALOG}?.textContent ?? '').replace(/\\s+/g, ' ').match(/Publish receipts.{0,200}/)?.[0] ?? 'no dialog'`));
  await pressAt(walletReceipts);
  t.ok('…and a press turns it off, so a later sign-in publishes nothing', await until(`localStorage.getItem('bmb:stream_receipts') !== '1'`, 3000));
  await closeWallet();
} else {
  // PARKED (Chad, 2026-12-06): the Streaming screen has no receipts switch, and
  // an opt-in stored before the park is kept, unread (Chad, 2026-12-12).
  await signedIn({ extra: { 'bmb:stream_receipts': '1', 'bmb:stream_summaries': '1' } });
  t.ok('a WebLN stand-in connects', await connectWebln());
  t.ok('parked, signed in: the Streaming screen opens', await walletStreamingScreen());
  t.ok('…with no receipts switch', await js(`!(${walletReceipts})`));
  t.ok('…and the stored opt-in is kept', await js(`localStorage.getItem('bmb:stream_receipts') === '1' && localStorage.getItem('bmb:stream_summaries') === '1'`));
  await closeWallet();
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); ${SEEN_WHATS_NEW} localStorage.setItem('bmb:stream_receipts', '1'); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/listen` });
  await until(`[...document.querySelectorAll('header button[aria-haspopup="menu"]')].some((b) => /sign in/i.test(b.textContent))`, 30000);
  await connectWebln();
  t.ok('parked, signed out: the Streaming screen opens', await walletStreamingScreen());
  t.ok('…with no receipts switch', await js(`!(${walletReceipts})`));
  t.ok('…and the stored opt-in is kept', await js(`localStorage.getItem('bmb:stream_receipts') === '1'`));
  await closeWallet();
}

// ---------------------------------------------------------------------------
console.log('\n7. The keyboard');
await signedIn();
await pressAt(TRIGGER);
await until(`!!${MENU}`, 5000);
await js(`${inMenu('[data-menu-row="posting"]')}.focus()`);
await key('Enter', 'Enter', 13);
t.ok('Enter on a row opens its screen, focus on "← Account"', await until(`!!${inMenu('[data-menu-screen="posting"]')} && document.activeElement?.hasAttribute?.('data-menu-back')`, 3000),
  await js(`(document.activeElement?.outerHTML ?? '').slice(0, 120) + ' | screen ' + !!${inMenu('[data-menu-screen="posting"]')}`));
await key('ArrowDown', 'ArrowDown', 40);
t.ok('ArrowDown moves inside the screen', await until(`!!${MENU}?.contains(document.activeElement) && !document.activeElement.hasAttribute('data-menu-back')`, 2000));
await key('Escape', 'Escape', 27);
t.ok('Escape closes the menu', await until(`!${MENU}`, 3000));

// ---------------------------------------------------------------------------
console.log('\n8. Layout');
await signedIn({ mutes: [MUTE_A], extra: { [`bmb:list_unlock:${npub}`]: '1' } });
for (const [w, h] of [[320, 568], [390, 844]]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 3, mobile: true });
  await wait(400);
  await openMenu();
  await until(`!!${inMenu('[data-menu-row="muted"]')}`, 15000);
  for (const screen of ['main', 'posting', 'muted', 'keys']) {
    if (screen !== 'main') {
      await pressAt(inMenu(`[data-menu-row="${screen}"]`));
      await until(`!!${inMenu('[data-menu-back]')}`, 3000);
      await wait(250);
      t.equal(`${w}: ${screen}: opens at its top, also from a scrolled menu`, await js(`${MENU}.scrollTop`), 0);
    }
    const m = JSON.parse(await js(`JSON.stringify((() => { const menu = ${MENU}; const r = menu.getBoundingClientRect();
      const out = [...menu.querySelectorAll('button, [role="switch"]')].filter((b) => { const q = b.getBoundingClientRect();
        return q.width && (q.left < r.left - 0.5 || q.right > r.right + 0.5); }).map((b) => b.textContent.trim().slice(0, 20));
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, left: Math.round(r.left), right: Math.round(r.right), out }; })())`));
    t.ok(`${w}: ${screen}: no horizontal overflow, the menu and its controls inside the screen`,
      m.sw === m.cw && m.left >= 0 && m.right <= w && m.out.length === 0, JSON.stringify(m));
    if (screen === 'main') {
      // The header is sticky and paints under the dock, so a panel taller than
      // the room hid "Sign out" under the tab bar, where no scroll reached it.
      // Again when the menu's own first focus came after the scroll and took it back to the top.
      let reach = {};
      for (let i = 0; i < 4 && !reach.hit; i++) {
        await js(`(() => { const m = ${MENU}; m.scrollTop = m.scrollHeight; return 1; })()`);
        await wait(200);
        reach = JSON.parse(await js(`JSON.stringify((() => {
          const dock = [...document.querySelectorAll('[data-mini-player], nav[aria-label="Main"]')].map((d) => d.getBoundingClientRect())
            .filter((r) => r.height > 0).reduce((min, r) => Math.min(min, r.top), innerHeight);
          const so = ${MENU}.querySelector('[data-menu-row="signout"]'); const r = so.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { menuBottom: Math.round(${MENU}.getBoundingClientRect().bottom), dock: Math.round(dock), soBottom: Math.round(r.bottom), hit: !!hit && so.contains(hit) };
        })())`));
      }
      t.ok(`${w}: the menu ends above the dock, and "Sign out" scrolls into reach`,
        reach.menuBottom <= reach.dock && reach.soBottom <= reach.dock && reach.hit, JSON.stringify(reach));
    }
    if (screen !== 'main') await pressAt(inMenu('[data-menu-back]'));
  }
  await closeMenu();
}

// ---------------------------------------------------------------------------
console.log('\n9. Your favorites');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await signedIn();
await openMenu();
t.equal('nothing saved: All favorites shows no count (never "0")', await rowValue('all-favorites'), null);
t.equal('"Who can see them" names the mode in the control\'s words', await rowValue('fav-privacy'), 'Not on Nostr');
await closeMenu();
// Two shows on this device ("Not on Nostr" publishes nothing): the row counts
// what /favorites counts.
await signedIn({ extra: { [`bmb:favorites:${npub}`]: JSON.stringify({
  'fce40d63-ef30-5c85-af07-d99b3c759807': { id: 0, podcastGuid: 'fce40d63-ef30-5c85-af07-d99b3c759807', title: 'Homegrown Hits', medium: 'music', addedAt: 1 },
  '917393e3-1b1e-5cef-ace4-edaa54e1f810': { id: 0, podcastGuid: '917393e3-1b1e-5cef-ace4-edaa54e1f810', title: 'Podcasting 2.0', medium: 'podcast', addedAt: 2 },
}) } });
await openMenu();
t.ok('All favorites counts them', await until(`(${inMenu('[data-menu-row="all-favorites"] [data-row-value]')}?.textContent ?? '') === '2'`, 15000), await rowValue('all-favorites'));
await pressAt(inMenu('[data-menu-row="all-favorites"]'));
t.ok('…and goes to /favorites, the menu closed', await until(`location.pathname === '/favorites' && !${MENU}`, 15000), await js('location.pathname'));
t.ok('…whose header says the same count', await until(`/^2 saved$/i.test([...document.querySelectorAll('main span')].map((x) => x.textContent.trim()).find((x) => /saved$/i.test(x)) ?? '')`, 15000));
// Signed in, the header button carries its longest label. At 320 it wraps
// under "2 saved" if it must, but never off the screen or under 24px.
await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 3, mobile: true });
await wait(400);
const hdr = JSON.parse(await js(`JSON.stringify((() => { const b = document.querySelector('[data-fav-settings-open]'); const r = b.getBoundingClientRect();
  return { text: b.textContent.trim(), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height), w: Math.round(r.width),
    sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })())`));
t.ok('320: the signed-in header button is on screen, at least 24px tall, no sideways scroll',
  /backup/.test(hdr.text) && hdr.left >= 0 && hdr.right <= 320 && hdr.h >= 24 && hdr.w >= 24 && hdr.sw === hdr.cw, JSON.stringify(hdr));
if (process.env.SHOTS) {
  const { writeFileSync } = await import('node:fs');
  const s = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 320, height: 568, scale: 1 } });
  writeFileSync(`${process.env.SHOTS}/favorites-signed-in-320.png`, Buffer.from((s.result ?? s).data, 'base64'));
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await wait(300);
await openMenu();
await pressAt(inMenu('[data-menu-row="fav-privacy"]'));
t.ok('"Who can see them" opens the window, the menu closed', await until(`!!document.querySelector('[data-fav-settings]') && !${MENU}`, 5000));
t.ok('…with the mode, the backup tools and OPML',
  await until(`['privacy', 'backup', 'opml'].every((k) => !!document.querySelector('[data-fav-settings-section="' + k + '"]'))`, 5000),
  await js(`(document.querySelector('[data-fav-settings]')?.innerText ?? '').slice(0, 300)`));
// <ModalShell> moves the focus into the card once it is up; a press before
// that can be undone by it (the mode menu closes when the focus leaves it).
await until(`!!document.querySelector('[data-fav-settings]')?.closest('[role="dialog"]')?.contains(document.activeElement)`, 3000);
const top = JSON.parse(await js(`JSON.stringify((() => { const d = document.querySelector('[data-fav-settings]').closest('[role="dialog"]');
  const r = d.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 20);
  return { onTop: !!hit && d.contains(hit), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })())`));
t.ok('…on top of the page, no sideways overflow', top.onTop && top.sw === top.cw, JSON.stringify(top));
// The lock. The mode dialog is the window's child: while it is up the window
// shows no ×, and Escape closes the dialog only.
// A press in the first moment after the window opened is lost (a script can make
// one, a finger cannot: 300 ms is enough), so press until the menu shows.
for (let i = 0; i < 3; i++) {
  await js(`(() => { document.querySelector('[data-fav-settings] button[aria-haspopup="menu"][aria-label^="Favorites are"]').click(); return 1; })()`);
  if (await until(`!![...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim() === 'Public')`, 1000)) break;
}
await js(`(() => { [...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim() === 'Public').click(); return 1; })()`);
const SWITCH = `[...document.querySelectorAll('[role="dialog"]')].find((d) => !d.querySelector('[data-fav-settings]'))`;
t.ok('choosing Public opens the switch dialog over the window', await until(`/Switch to Public/.test(${SWITCH}?.textContent ?? '')`, 5000));
t.ok('…and the window reports the lock', await until(`document.querySelector('[data-fav-settings]').hasAttribute('data-busy')`, 3000));
// The window's × stays live (a hung signer must not trap anyone), but while
// the dialog is up a press there lands on the dialog's backdrop, not on it.
t.ok('…and the window\'s × is under the dialog\'s backdrop', await js(`(() => {
  const x = document.querySelector('[data-fav-settings]').closest('[role="dialog"]').querySelector('button[aria-label="Close"]');
  if (!x) return false; const r = x.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!hit && !x.contains(hit); })()`));
await key('Escape', 'Escape', 27);
t.ok('Escape closes the dialog, and the window stays', await until(`!${SWITCH} && !!document.querySelector('[data-fav-settings]')`, 3000));
t.ok('…and the lock is off', await until(`!document.querySelector('[data-fav-settings]').hasAttribute('data-busy')`, 3000));
t.ok('…with its × reachable again', await until(`(() => {
  const x = document.querySelector('[data-fav-settings]').closest('[role="dialog"]').querySelector('button[aria-label="Close"]');
  if (!x) return false; const r = x.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!hit && x.contains(hit); })()`, 3000));
t.equal('…and nothing changed the mode', await js(`localStorage.getItem('bmb:fav_privacy:${npub}')`), 'off');
await js(`document.querySelector('[data-fav-settings]').closest('[role="dialog"]').focus()`);
await key('Escape', 'Escape', 27);
t.ok('a second Escape closes the window', await until(NO_MODAL, 5000));
await openMenu();
await pressAt(inMenu('[data-menu-row="fav-tools"]'));
t.ok('"Backup, restore, OPML" opens the same window', await until(`!!document.querySelector('[data-fav-settings]') && !${MENU}`, 5000));
await js(`document.querySelector('[data-fav-settings]').closest('[role="dialog"]').querySelector('button[aria-label="Close"]').click()`);
await until(NO_MODAL, 5000);

// SHOTS=<dir>: the review gate's screenshots (the reviewers open no browser).
// `review-screens.mjs` seeds localStorage only, and this menu needs a signer
// behind `window.nostr`, so the shots are taken here. The menu is a dropdown
// with its own scroll, so each screen is shot on a tall phone, where the whole
// panel fits, and clipped to the panel. The wallet's first screen is shot too:
// it is the design model the menu follows (Chad, 2026-12-06).
if (process.env.SHOTS) {
  const { writeFileSync } = await import('node:fs');
  async function shotOf(expr, name) {
    await wait(500);
    // `null`: the whole viewport (the wallet is a full-height modal).
    const r = expr === null
      ? JSON.parse(await js('JSON.stringify({ x: 0, y: 0, w: innerWidth, h: innerHeight })'))
      : JSON.parse(await js(`JSON.stringify((() => { const b = (${expr}).getBoundingClientRect();
      const x = Math.max(0, b.left - 8), y = Math.max(0, b.top - 8);
      return { x, y, w: Math.min(innerWidth - x, b.width + 16), h: Math.min(innerHeight - y, b.height + 16) }; })())`));
    const s = await send('Page.captureScreenshot', { format: 'png', clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 } });
    writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from((s.result ?? s).data, 'base64'));
  }
  for (const theme of ['dark', 'light']) {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 2000, deviceScaleFactor: 2, mobile: true });
    await signedIn({ mutes: [MUTE_A], extra: {
      [`bmb:list_unlock:${npub}`]: '1', 'bmb:stream_receipts': '1', ...(theme === 'light' ? { 'bmb:theme': 'light' } : {}),
    } });
    await openMenu();
    await until(`!!${inMenu('[data-menu-row="muted"]')}`, 15000);
    await shotOf(MENU, `menu-${theme}-main`);
    for (const screen of ['posting', 'muted', 'keys']) {
      await pressAt(inMenu(`[data-menu-row="${screen}"]`));
      await until(`!!${inMenu('[data-menu-back]')}`, 3000);
      await shotOf(MENU, `menu-${theme}-${screen}`);
      if (screen === 'posting') {
        // Everything off, then the removal's answer and RESET's: the longest texts of the screen.
        for (const id of ['sync-mutes', 'sync-settings', 'list-unlock']) await pressAt(inMenu(`[data-menu-row="${id}"]`));
        await shotOf(MENU, `menu-${theme}-posting-off`);
        await pressAt(inMenu('[data-settings-remove] button'));
        await until(`!!${inMenu('[data-settings-remove="none"]')}`, 15000);
        await shotOf(inMenu('[data-settings-remove]'), `menu-${theme}-posting-removed`);
        await pressAt(inMenu('[data-nostr-reset]'));
        await wait(300);
        await shotOf(inMenu('[data-nostr-reset]').replace(/$/, '?.parentElement'), `menu-${theme}-posting-reset`);
      }
      await pressAt(inMenu('[data-menu-back]'));
      await until(`!!${inMenu('[data-menu-screen="main"]')}`, 3000);
    }
    await closeMenu();
    // The "Your favorites" window the menu's rows open (PR 4), at phone size.
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(300);
    await openMenu();
    await pressAt(inMenu('[data-menu-row="fav-tools"]'));
    await until(`!!document.querySelector('[data-fav-settings]')`, 5000);
    await shotOf(null, `window-${theme}-390`);
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile: true });
    await shotOf(null, `window-${theme}-320`);
    await js(`document.querySelector('[data-fav-settings]').closest('[role="dialog"]').querySelector('button[aria-label="Close"]').click()`);
    await until(NO_MODAL, 5000);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1600, deviceScaleFactor: 2, mobile: true });
    if (theme === 'dark') {
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await wait(300);
      await connectWebln();
      await pressAt(`document.querySelector('header button[aria-label="Manage Lightning wallet"]')`);
      await until(`!!${DIALOG}?.querySelector('[data-wallet-row="streaming"]')`, 10000);
      await shotOf(null, 'wallet-dark-main');
      await pressAt(`${DIALOG}.querySelector('[data-wallet-row="streaming"]')`);
      await until(`!!${DIALOG}?.querySelector('[data-wallet-back]')`, 3000);
      await shotOf(null, 'wallet-dark-streaming');
      await closeWallet();
    }
  }
  // Desktop: the same dropdown under the header, at 1280.
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await signedIn({ mutes: [MUTE_A], extra: { [`bmb:list_unlock:${npub}`]: '1', 'bmb:stream_receipts': '1' } });
  await openMenu();
  await until(`!!${inMenu('[data-menu-row="muted"]')}`, 15000);
  await shotOf(null, 'menu-dark-main-desktop');
  await pressAt(inMenu('[data-menu-row="posting"]'));
  await until(`!!${inMenu('[data-menu-back]')}`, 3000);
  await shotOf(null, 'menu-dark-posting-desktop');
  await js(`${inMenu('[data-menu-row="list-unlock"]')}.scrollIntoView({ block: 'end' })`);
  await shotOf(null, 'menu-dark-posting-desktop-2');
  await pressAt(inMenu('[data-menu-back]'));
  await pressAt(inMenu('[data-menu-row="fav-privacy"]'));
  await until(`!!document.querySelector('[data-fav-settings]')`, 5000);
  await shotOf(null, 'window-dark-desktop');
  await js(`document.querySelector('[data-fav-settings]').closest('[role="dialog"]').querySelector('button[aria-label="Close"]').click()`);
  await until(NO_MODAL, 5000);
}

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
relay.close?.();
await exit(t.fails ? 1 : 0);
