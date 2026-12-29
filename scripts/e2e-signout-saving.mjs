// Sign-out while a save is still on its way asks first: "Still saving".
//
// Usage:
//   npm run dev                                         # in another terminal
//   APP_URL=http://127.0.0.1:5123 npm run e2e:signoutsaving
//   SHOTS=<folder> …                                    # also save the dialog's phone and desktop pictures
//
// ASKED FOR (Chad, 2026-12-04): "make sure nothing's being saved while someone's
// logging out ... you could be in the middle of signing a set of events ... if a
// process is underway and someone tries to log out, maybe give them a warning".
//
// WHAT IT PINS:
//   1. Nothing pending: one press signs out, and no question is drawn.
//   2. A mute waiting out its 1.5 s: the question comes; "Wait" publishes the
//      list under the account's own key at once, then signs out.
//   3. A favorite waiting: "Wait" publishes kind:10333, then signs out.
//   4. A favorite waiting: "Sign out anyway" signs out at once.
//   5. × keeps the account signed in, and the save still goes out by itself.
//   6. A signer that does not answer: "Wait" shows that it waits, says so after
//      10 s and counts down, and at 30 s signs out by itself (Chad: "b"). The
//      signature that never came does not make the next sign-out ask: each
//      sign-out starts a new count (Chad: "c").
//   7. The now-playing screen's account menu asks the same question.
//   8. The account changes while the question is open: it closes, and the old
//      sign-out never runs against the new account (review gate, PR #787: it
//      stashed B's NWC URI under A's npub and revoked B's bunker). Staged with
//      the now-playing menu, which signs A out behind the header's open
//      question; B then signs in.
//   9. The extension reports another account and then will not give it: the
//      focus check signs out at once, with no question, also with a save
//      pending (review gate, PR #787: "Wait" would sign A's list with the
//      extension's new key, × would keep A signed in over it).
//  11. With "Mute list" off on "Nostr settings" an unmute is no save: no question, and it
//      goes out when the switch is on again.
//  10. The now-playing screen's × under "Wait": its history step closes the
//      card first, so the question ends as × does, and no sign-out runs later
//      with no card and no 30 s limit. (The unmount cleanup in
//      saving-dialog.tsx is the backstop when a host goes without that step;
//      no press reaches it, so nothing here stages it.)
//
// Throwaway keys behind `window.nostr`, a relay on this machine, the album and
// its audio answered here, and Chrome started so that no other host resolves.
// NOTHING reaches a public relay, Podcast Index or a real account.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:3000'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
const SHOTS = process.env.SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const t = checker();
const ONLY = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null; // ONLY=2,5 runs those cases
const want = (n) => !ONLY || ONLY.includes(n);
const account = () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk) };
};
const hex = (c) => c.repeat(64);
const X = hex('a');
const W = hex('b');
const T0 = Math.floor(Date.now() / 1000) - 3600;

/** The page's time, which `__signedOutAt` has too. No save is timed while a skip runs. */
const time = () => Date.now() + (browser?.page.ahead() ?? 0);
const published = []; // { kind, pubkey, tags, at } for every event the relay accepted
const relay = createRelay({
  port: 0,
  log: null,
  onEvent: (e) => { published.push({ kind: e.kind, pubkey: e.pubkey, tags: e.tags, at: time() }); },
});
const PORT = await relay.ready;

// ---- the album, answered here (as e2e:npmenu does) --------------------------
function silentWav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}
const AUDIO = silentWav(30);
const GUID = 'ac0e4000-0000-4000-8000-0000000005a1';
const ALBUM = { id: 900994, podcastGuid: GUID, title: 'E2E Saving Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/saving.xml' };
const TRACKS = [0, 1].map((k) => ({
  id: 9400 + k, guid: `ac0e4000-0000-4000-8000-0000000005b${k}`, podcastGuid: GUID, feedId: ALBUM.id,
  title: `Saving track ${k}`, episode: k + 1, duration: 30, enclosureUrl: `${APP}/api/e2e-audio.wav?k=${k}`,
}));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');

// ---- the browser and its extension ------------------------------------------
let active = null;
let holdSign = false;
let held = [];
let extSwitch = null; // { to, n }: the extension's first getPublicKey names `to`, the next ones fail
let send; let js; let until; let skipUntil;
let pause; // `ms` of the page's time, ten times as fast and evenly: the signer and the relay answer in real time
let browser = null;

async function freshBrowser() {
  await browser?.close();
  browser = await launchChrome({
    name: 'signout-saving',
    clock: true,
    autoplay: true,
    args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const { page } = browser;
  ({ send, until, skipUntil } = page);
  pause = async (ms) => { await page.skip(ms, { rate: 10 }); await wait(REST_MS); };
  js = page.jsOrThrow;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  page.on(async (m) => {
    if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      const who = active;
      const answer = async () => {
        let out = null;
        let err = null;
        try {
          if (fn === 'getPublicKey' && extSwitch) {
            if (extSwitch.n++ === 0) out = extSwitch.to.pk;
            else err = 'the extension is locked';
          } else if (fn === 'getPublicKey') out = who.pk;
          else if (fn === 'signEvent') out = finalizeEvent(args[0], who.sk);
          else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
          else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
          else err = `no such method ${fn}`;
        } catch (e) { err = String(e?.message ?? e); }
        await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
      };
      if (fn === 'signEvent' && holdSign) held.push(answer);
      else await answer();
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    try {
      if (u.pathname === '/api/e2e-audio.wav') {
        const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
        const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
        const start = mm ? Number(mm[1]) : 0;
        const end = mm && mm[2] ? Math.min(Number(mm[2]), AUDIO.length - 1) : AUDIO.length - 1;
        const body = AUDIO.subarray(start, end + 1);
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: mm ? 206 : 200,
          responseHeaders: [
            { name: 'content-type', value: 'audio/wav' }, { name: 'accept-ranges', value: 'bytes' },
            { name: 'content-length', value: String(body.length) },
            ...(mm ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
          ],
          body: body.toString('base64'),
        });
        return;
      }
      const answer = u.pathname === '/api/by-guid' ? { podcast: ALBUM }
        : u.pathname === '/api/feed' ? { podcast: ALBUM, episodes: TRACKS }
        : u.pathname === '/api/live-shows' ? { items: [], unverifiedFeeds: 0, truncated: false }
        : null;
      if (answer) {
        await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(answer) });
        return;
      }
      await send('Fetch.continueRequest', { requestId });
    } catch {
      // The page navigated away under a paused request.
    }
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
    };
    // When the sign-out took the account off this device, and whether the
    // question was ever drawn.
    const rm = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (k) { if (k === 'bmb:npub' && this === window.localStorage) window.__signedOutAt = Date.now(); return rm.call(this, k); };
    window.__sawSaving = false;
    new MutationObserver(() => {
      if ([...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].some((d) => d.textContent.includes('Still saving'))) window.__sawSaving = true;
    }).observe(document, { childList: true, subtree: true });
  })();` });
}

// ---- the page --------------------------------------------------------------
const TRIGGER = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || '') && !b.closest('[role="dialog"]:not([data-fullscreen-player])'))`;
// The account menu: "Sign out" on its first screen, "← Account" on the others.
const MENU = `[...document.querySelectorAll('[role="menu"]')].find((m) => /sign out/i.test(m.innerText || '') || !!m.querySelector('[data-menu-back]'))`;
const signedIn = () => js(`localStorage.getItem('bmb:npub')`);

const press = (steps, ms = 12000) => js(`(async () => {
  const end = Date.now() + ${ms};
  for (const find of [${steps.join(',')}]) {
    let el = null;
    while (!(el = find()) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    if (!el) return 'missing: ' + find.toString().slice(0, 120);
    el.click();
  }
  return Date.now();
})()`);
const openMenu = `() => ${MENU} ? document.createElement('i') : ${TRIGGER}`;
// "Sign out" is on the menu's first screen. After an unmute the menu is on its
// "Muted accounts" screen, so this step presses "← Account" first and waits.
const signOutBtn = `() => { const back = ${MENU}?.querySelector('[data-menu-back]'); if (back) { back.click(); return null; }
  return [...(${MENU}?.querySelectorAll('button') ?? [])].find((b) => /^sign out$/i.test(b.textContent.trim())); }`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].find((d) => d.textContent.includes('Still saving'))`;
const dialogBtn = (label) => `() => [...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const signInMenu = `() => [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
const nostrRow = `() => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`;
const extensionRow = `() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Browser Extension'))`;
const SIGN_IN = [signInMenu, nostrRow, extensionRow];
const savingDialogs = () => js(`[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].filter((d) => d.textContent.includes('Still saving')).length`);
// The whole top row of the player: the ⌄ sits in its left cluster (UI review, 2026-12-08).
const BAR = `document.querySelector('[aria-label="Close fullscreen player"]')?.parentElement?.parentElement`;
const npTrigger = `() => ${BAR}?.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')`;
const npSignOut = `() => [...(${BAR}?.querySelector('[role="menu"]')?.querySelectorAll('button') ?? [])].find((b) => /^sign out$/i.test(b.textContent.trim()))`;
async function openPlayer() {
  await js(`[...document.querySelectorAll('ul > li')].find((li) => li.textContent.includes('Saving track 0')).click()`);
  t.ok('a track plays', await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000));
  await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
  await until(`!!document.querySelector('[aria-label="Close fullscreen player"]')`, 10000);
  await wait(800);
}
// The show's ♡ is in the header's ⋯ menu since the 2026-12-05 trial
// (docs/ui.md, "Episode detail view"): while no heart is on screen, open it.
// A feed heart names what it saves (UI review, 2026-12-08): this fixture is an album.
const heart = `() => [...document.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label') === 'Favorite album')
  ?? (document.querySelector('button[aria-label="More for this show"][aria-expanded="false"]')?.click(), null)`;
const unmute = (pk) => `() => [...(${MENU}?.querySelectorAll('li') ?? [])].find((li) => li.querySelector('span[title="${nip19.npubEncode(pk)}"]'))?.querySelector('button')`;
const until2 = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(50); }
  return false;
};
const dialogState = () => js(`JSON.stringify((() => { const d = ${DIALOG}; if (!d) return null;
  return { text: d.innerText, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()), focused: document.activeElement?.textContent?.trim() ?? null,
    status: d.querySelector('[role="status"]')?.textContent ?? null,
    countdown: d.querySelector('[data-countdown]')?.textContent ?? null }; })())`).then(JSON.parse);
const lists = (kind, who) => published.filter((e) => e.kind === kind && e.pubkey === who.pk);

/** Open the account menu on its "Muted accounts" screen (a row of the first screen). */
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

/** A page load of the album, signed in as `who` with the extension, favorites public. */
async function loadAs(who) {
  active = who;
  holdSign = false;
  held = [];
  extSwitch = null;
  await freshBrowser();
  const list = finalizeEvent({ kind: 10000, created_at: T0, tags: [['p', X], ['p', W]], content: '' }, who.sk);
  relay.events.set(list.id, list);
  await send('Page.navigate', { url: `${APP}/robots.txt` }); // this origin, with no app running on it
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(who.npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:${who.npub}', 'public');
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}` });
  await until(`!!(${TRIGGER})`, 45000);
  if (!(await until(`!!(${heart.slice(6)})`, 30000))) {
    console.log('    hearts on the page:', await js(`JSON.stringify([...document.querySelectorAll('button[aria-label*="avorite"]')].map((b) => b.getAttribute('aria-label')))`));
  }
  t.ok('A\'s two mutes are on screen', await until2(async () => (await mutedOnScreen()).length === 2, 25000));
  await press([openMenu]); // close it
  await pause(3000); // whatever the load started has settled
  published.length = 0;
}

async function shoot(name) {
  if (!SHOTS) return;
  const notes = [];
  for (const [kind, metrics] of [
    ['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
    ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await wait(400);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}-${kind}.png`), Buffer.from(shot.result.data, 'base64'));
    const m = JSON.parse(await js(`JSON.stringify((() => { const d = ${DIALOG};
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        small: [...(d?.querySelectorAll('button') ?? [])].map((b) => { const r = b.getBoundingClientRect(); return { b: b.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((x) => x.w < 24 || x.h < 24) }; })())`));
    t.equal(`${name}, ${kind}: no horizontal overflow`, m.sw, m.cw);
    t.equal(`${name}, ${kind}: every button is 24 × 24 or more`, m.small, []);
    notes.push(`- ${name}-${kind}.png: scrollWidth ${m.sw}, clientWidth ${m.cw}; buttons under 24 × 24: ${m.small.length ? JSON.stringify(m.small) : 'none'}`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  writeFileSync(join(SHOTS, `${name}.txt`), notes.join('\n') + '\n');
}

// ===========================================================================
if (want(1)) {
  console.log('\n1. Nothing pending: one press signs out');
  const A = account();
  await loadAs(A);
  const at = await press([openMenu, signOutBtn]);
  t.ok('signed out', await until2(async () => !(await signedIn()), 5000));
  const out = await js('window.__signedOutAt');
  t.ok('...at once', typeof at === 'number' && out >= at && out - at < 500, `${out - at} ms`);
  t.equal('no question was drawn', await js('window.__sawSaving'), false);
}

if (want(2)) {
  console.log('\n2. A mute still waiting: "Wait" publishes it, then signs out');
  const A = account();
  await loadAs(A);
  await mutedOnScreen();
  await press([unmute(X), signOutBtn]);
  t.ok('the question comes', await until(`!!(${DIALOG})`, 3000));
  const d = await dialogState();
  t.equal('it offers Wait and Sign out anyway', d?.buttons.filter((b) => b !== '×').sort(), ['Sign out anyway', 'Wait']);
  t.equal('Wait has the focus', d?.focused, 'Wait');
  t.ok('still signed in while it asks', !!(await signedIn()));
  const pressed = await press([dialogBtn('Wait')]);
  t.ok('signed out after the wait', await until2(async () => !(await signedIn()), 8000));
  const out = await js('window.__signedOutAt');
  const mine = lists(10000, A);
  t.equal('A\'s list went out once, without the unmuted account', mine.map((e) => e.tags.filter((x) => x[0] === 'p').map((x) => x[1])), [[W]]);
  t.ok('...before the sign-out', mine.length === 1 && mine[0].at <= out, `published ${mine[0]?.at}, signed out ${out}`);
  t.ok('Wait started the save at once, not at the end of its 1.5 s', typeof pressed === 'number' && out - pressed < 1200, `${out - pressed} ms`);
  t.equal('nothing else was published', published.length, 1);
}

if (want(11)) {
  console.log('\n11. "Mute list" is off: an unmute waits for nothing, so sign-out asks nothing, and it goes out when the switch is on again');
  const A = account();
  await loadAs(A);
  const SWITCH = `${MENU}?.querySelector('[data-nostr-sync="mutes"]')`;
  const settings = `() => ${SWITCH} ? document.createElement('i') : (${MENU}?.querySelector('[data-menu-back]')?.click(), ${MENU}?.querySelector('[data-menu-row="posting"]'))`;
  await press([openMenu, settings, `() => ${SWITCH}`]);
  t.equal('it is off', await js(`${SWITCH}?.getAttribute('aria-checked')`), 'false');
  await press([`() => ${MENU}?.querySelector('[data-menu-back]')`]);
  await mutedOnScreen();
  await press([unmute(X), signOutBtn]);
  t.ok('signed out at once', await until2(async () => !(await signedIn()), 3000));
  t.equal('...no question was drawn, and nothing was published', [await js('window.__sawSaving'), published.length], [false, 0]);
  await press(SIGN_IN);
  t.ok('A signs in again', await until2(async () => (await signedIn()) === A.npub));
  await pause(4000);
  t.equal('the unmute is kept here, and nothing went out', [await mutedOnScreen(), published.length], [[nip19.npubEncode(W)], 0]);
  await press([settings, `() => ${SWITCH}`]);
  t.ok('on again: it is published', await until2(async () => lists(10000, A).length === 1, 15000));
  t.equal('...without the unmuted account', lists(10000, A)[0]?.tags.filter((x) => x[0] === 'p').map((x) => x[1]), [W]);
}

if (want(3)) {
  console.log('\n3. A favorite still waiting: "Wait" publishes it, then signs out');
  const A = account();
  await loadAs(A);
  t.ok('the heart is pressed', typeof (await press([heart])) === 'number');
  t.ok('...and fills', await until(`!!document.querySelector('button[aria-label="Unfavorite album"]')`, 3000));
  await press([openMenu, signOutBtn]);
  t.ok('the question comes', await until(`!!(${DIALOG})`, 3000));
  await press([dialogBtn('Wait')]);
  t.ok('signed out after the wait', await until2(async () => !(await signedIn()), 8000));
  const out = await js('window.__signedOutAt');
  const favs = lists(10333, A);
  t.ok('A\'s favorites went out, with the album in them', favs.length === 1 && JSON.stringify(favs[0].tags).includes(GUID), JSON.stringify(favs));
  t.ok('...before the sign-out', favs.length === 1 && favs[0].at <= out);
}

if (want(4)) {
  console.log('\n4. A favorite still waiting: "Sign out anyway" signs out at once');
  const A = account();
  await loadAs(A);
  t.ok('the heart is pressed', typeof (await press([heart])) === 'number');
  t.ok('...and fills', await until(`!!document.querySelector('button[aria-label="Unfavorite album"]')`, 3000));
  await press([openMenu, signOutBtn]);
  t.ok('the question comes', await until(`!!(${DIALOG})`, 3000));
  const pressed = await press([dialogBtn('Sign out anyway')]);
  t.ok('signed out', await until2(async () => !(await signedIn()), 3000));
  const out = await js('window.__signedOutAt');
  t.ok('...at once', typeof pressed === 'number' && out - pressed < 300, `${out - pressed} ms`);
  t.ok('the question is gone', !(await js(`!!(${DIALOG})`)));
}

if (want(5)) {
  console.log('\n5. × keeps the account signed in, and the save still goes out');
  const A = account();
  await loadAs(A);
  await mutedOnScreen();
  await press([unmute(X), signOutBtn]);
  t.ok('the question comes', await until(`!!(${DIALOG})`, 3000));
  await press([`() => ${DIALOG}?.querySelector('button[aria-label="Close"]')`]);
  t.ok('the question is gone', await until(`!(${DIALOG})`, 2000));
  t.ok('A\'s list goes out by itself', await until2(async () => lists(10000, A).length === 1, 6000));
  t.equal('...without the unmuted account', lists(10000, A)[0]?.tags.filter((x) => x[0] === 'p').map((x) => x[1]), [W]);
  t.equal('still signed in as A', await signedIn(), A.npub);
}

if (want(6)) {
  console.log('\n6. A signer that does not answer');
  const A = account();
  await loadAs(A);
  await mutedOnScreen();
  holdSign = true;
  await press([unmute(X), signOutBtn]);
  t.ok('the question comes', await until(`!!(${DIALOG})`, 3000));
  await shoot('still-saving');
  const waitedAt = await press([dialogBtn('Wait')]);
  await pause(2000);
  let d = await dialogState();
  t.ok('Wait says that it waits', d?.buttons.includes('Saving…') && /signed out when it is done/.test(d?.status ?? ''), JSON.stringify(d));
  t.ok('the signer was asked', held.length >= 1, `${held.length} held`);
  t.equal('still signed in while the signer has it', await signedIn(), A.npub);
  t.ok('after 10 s it says the signer has not answered', (await skipUntil(`!!(${DIALOG})?.querySelector('[role="status"]')?.textContent.includes('has not answered')`, 12000, { rate: 10 })) !== null);
  d = await dialogState();
  t.ok('...and still offers Sign out anyway', d?.buttons.includes('Sign out anyway'), JSON.stringify(d));
  t.ok('...and counts down to the sign-out by itself', /signed out in \d+\sseconds?\./.test(d?.countdown ?? ''), d?.countdown);
  t.ok('...outside the live region, so a screen reader does not reread it each second', !/signed out in/.test(d?.status ?? ''), d?.status);
  await shoot('still-saving-slow');
  t.ok('at 30 s it signs out by itself', (await skipUntil(async () => !(await signedIn()), 25000, { rate: 10 })) !== null);
  const out = await js('window.__signedOutAt');
  if (process.env.DEBUG) console.log('    debug', JSON.stringify({ waitedAt, out, url: await js('location.href'), signIn: await js(`!!(${signInMenu.slice(6)})`), menus: await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].map((b) => b.textContent.trim().slice(0, 30))`) }));
  t.ok('...not before', out - waitedAt > 28000, `${out - waitedAt} ms after Wait`);
  t.ok('the question is gone', !(await js(`!!(${DIALOG})`)));
  // (c) The held signature never answers. A new sign-in, then a sign-out with
  // nothing of ITS session pending, is one press again.
  holdSign = false;
  const signInAt = time();
  await press(SIGN_IN);
  t.ok('A signs in again', await until2(async () => (await signedIn()) === A.npub));
  // What this sign-in starts has settled: it republishes A's mute list (the
  // unmute whose signature never came back), and while that save is in
  // flight the question is honest. It landed about 5 s after the sign-in
  // when this section ran alone and later after another section, so a fixed
  // 5 s wait failed every full run (82/85) and passed every ONLY=6 run.
  t.ok('the unblock whose signature never came goes out now',
    await until2(async () => published.some((e) => e.kind === 10000 && e.pubkey === A.pk && e.at >= signInAt), 20000));
  await pause(1000);
  await js('window.__sawSaving = false; window.__signedOutAt = 0');
  const at = await press([openMenu, signOutBtn]);
  t.ok('the next sign-out is one press', await until2(async () => !(await signedIn()), 5000));
  const again = await js('window.__signedOutAt');
  t.ok('...at once', again >= at && again - at < 500, `${again - at} ms`);
  t.equal('...and asks nothing about the old signature', await js('window.__sawSaving'), false);
  for (const answer of held.splice(0)) await answer();
}

if (want(7)) {
  console.log('\n7. The now-playing screen\'s account menu asks too');
  const A = account();
  await loadAs(A);
  holdSign = true; // the favorite's signature waits, so the save is still pending on the player
  t.ok('the heart is pressed', typeof (await press([heart])) === 'number');
  t.ok('...and fills', await until(`!!document.querySelector('button[aria-label="Unfavorite album"]')`, 3000));
  await openPlayer();
  await press([npTrigger, npSignOut]);
  t.ok('the question comes over the player', await until(`!!(${DIALOG})`, 3000));
  await press([dialogBtn('Wait')]);
  await wait(500);
  t.equal('still signed in while the signer has it', await signedIn(), A.npub);
  holdSign = false;
  for (const answer of held.splice(0)) await answer();
  t.ok('signed out once the signature came', await until2(async () => !(await signedIn()), 8000));
  const out = await js('window.__signedOutAt');
  const favs = lists(10333, A);
  t.ok('A\'s favorites went out before the sign-out', favs.length >= 1 && favs[0].at <= out && JSON.stringify(favs[0].tags).includes(GUID), JSON.stringify(favs));
}

if (want(8)) {
  console.log('\n8. The account changes while the question is open');
  const A = account();
  const B = account();
  await loadAs(A);
  holdSign = true; // A's favorite stays pending all through
  t.ok('the heart is pressed', typeof (await press([heart])) === 'number');
  await press([openMenu, signOutBtn]);
  t.ok('the header asks, for A', await until(`!!(${DIALOG})`, 3000));
  // Behind that open question: the player's menu signs A out (its own copy of
  // useSignOut), and B signs in. A press cannot reach behind the card; a
  // failed restore or another sign-in path can change the account the same way.
  await openPlayer();
  await press([npTrigger, npSignOut]);
  t.ok('the player\'s menu asks too', await until2(async () => (await savingDialogs()) === 2, 3000));
  await press([`() => [...([...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].filter((d) => d.textContent.includes('Still saving')).at(-1)?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Sign out anyway')`]);
  t.ok('A is signed out from the player', await until2(async () => !(await signedIn()), 3000));
  t.equal('the header\'s question for A closed with it', await savingDialogs(), 0);
  active = B;
  holdSign = false;
  await press(SIGN_IN);
  t.ok('B signs in', await until2(async () => (await signedIn()) === B.npub));
  await wait(1000);
  t.equal('...and A\'s question does not come back over B', await savingDialogs(), 0);
  // If A's question were still open, its Wait would finish A's old sign-out now.
  if (await savingDialogs()) await press([dialogBtn('Wait')]);
  for (const answer of held.splice(0)) await answer();
  await wait(4000);
  t.equal('B is still signed in: nothing of A\'s sign-out ran on B', await signedIn(), B.npub);
}

if (want(9)) {
  console.log('\n9. The extension changes account and will not give it: signed out at once, no question');
  const A = account();
  const C = account();
  await loadAs(A);
  holdSign = true; // A's favorite is still being signed when the extension changes
  t.ok('the heart is pressed', typeof (await press([heart])) === 'number');
  t.ok('...and fills', await until(`!!document.querySelector('button[aria-label="Unfavorite album"]')`, 3000));
  t.ok('A\'s favorite waits for its signature', await until2(async () => held.length > 0, 5000));
  // The extension now holds C, and its second answer fails (locked, denied).
  extSwitch = { to: C, n: 0 };
  await js(`window.dispatchEvent(new Event('focus'))`);
  t.ok('the focus check asked the extension', await until2(async () => extSwitch.n >= 2, 5000), `${extSwitch.n} calls`);
  t.ok('signed out', await until2(async () => !(await signedIn()), 5000));
  t.equal('no question was drawn', await js('window.__sawSaving'), false);
  holdSign = false;
  for (const answer of held.splice(0)) await answer();
  await pause(2000);
  t.equal('...and nothing went out under C', lists(10333, C).length + lists(10000, C).length, 0);
}

if (want(10)) {
  console.log('\n10. The now-playing screen\'s × under "Wait": the question ends as × does');
  const A = account();
  await loadAs(A);
  holdSign = true; // the favorite's signature waits, so "Wait" waits
  t.ok('the heart is pressed', typeof (await press([heart])) === 'number');
  t.ok('...and fills', await until(`!!document.querySelector('button[aria-label="Unfavorite album"]')`, 3000));
  await openPlayer();
  await press([npTrigger, npSignOut]);
  t.ok('the question comes over the player', await until(`!!(${DIALOG})`, 3000));
  await press([dialogBtn('Wait')]);
  await wait(500);
  t.equal('still signed in while the signer has it', await signedIn(), A.npub);
  // A press cannot reach the player's × behind the card; a click from script
  // can. Its history step pops the card's entry first (measured: the player
  // stays open), which closes the question as × does.
  await js(`document.querySelector('[aria-label="Close fullscreen player"]')?.click()`);
  t.ok('the question closes', await until(`!(${DIALOG})`, 5000));
  holdSign = false;
  for (const answer of held.splice(0)) await answer();
  await wait(3000);
  t.equal('still signed in: no sign-out ran later', await signedIn(), A.npub);
  t.ok('A\'s favorite still went out', lists(10333, A).some((e) => JSON.stringify(e.tags).includes(GUID)), JSON.stringify(lists(10333, A)));
}

await browser?.close();
relay.close?.();
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
