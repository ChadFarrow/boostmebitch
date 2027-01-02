// The menu at the top right: what is used often, and the way to the settings page.
//
//   npm run e2e -- only accountmenu
//   SHOTS=<dir> ... also saves pictures of the menu, dark and light.
//
// ASKED FOR (Chad, 2026-12-27): "in that top right menu we have some like general settings, and
// then there's a button where it just opens up a page in the app for a lot more detailed stuff,
// so you're not like scrolling through a side menu". So a new setting goes on the page
// (e2e:settings), and this test goes red when one lands in the menu.
//
// WHAT IT PINS:
//   1. The rows, signed in: All favorites, Downloads, the theme, Settings, Report a bug, Sign out. One x for
//      every label, a glyph, 44 px or more, and no scroll on a phone of 390 x 844.
//   2. A row's hover colour shows only where the device can hover: iOS keeps :hover on the last
//      tapped element (Chad's photo, 2026-12-06).
//   3. All favorites goes to /favorites with the page's own count, never "0".
//   4. The keyboard: arrows move, Enter opens the settings, Escape closes the menu.
//   5. Signed out, with and without a wallet: the ways in, the theme, Settings, the bug report.
//   7. PLAYLISTS=1, a build with community playlists: "My playlists" stands after All favorites and
//      opens the visitor's own section of /playlists, its heading just under the pinned switch.
//   8. PLAYLISTS=1 is a build with clips too: "My bookmarks" stands under "My clips" with the number
//      of the list that this person sees, and lands on its heading, with the focus there.
//   6. 320 x 568 and 390: no horizontal overflow, and the last row is in reach above the dock.
//      375 x 667 and 390 x 844 with something playing: all of it, with no scroll.
//   9. "Streaming sats" (Chad, 2026-12-29: "some other main items that a user might need quickly"):
//      only with a wallet, never beside the theme, the same switch as on the settings page, its
//      state in words, in colour and for a screen reader, and never the row with the first focus.
import { mkdirSync, writeFileSync } from 'node:fs';
import { checker, exit, wait } from './cdp.mjs';
import { openSignedInPage } from './signed-in-page.mjs';

const P = await openSignedInPage('accountmenu');
const { js, until, send, MENU, press, row, key } = P;
const t = checker();
// "google" is there only with a client id.
const rows = () => js(`[...(${MENU}?.querySelectorAll('[data-menu-row]') ?? [])].map((b) => b.dataset.menuRow).filter((id) => id !== 'google')`);
const colour = (cls) => js(`(() => { const d = document.createElement('span'); d.className = ${JSON.stringify(cls)}; document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);

await P.size(390, 844);
console.log('\n1. The rows');
await P.start();
t.ok('the menu opens', await P.openMenu());
t.equal('what is used often, and nothing else', await rows(), ['all-favorites', ...(process.env.PLAYLISTS ? ['my-playlists', 'my-clips', 'my-bookmarks'] : []), 'downloads', 'theme', 'settings', 'bug', 'signout']);
t.ok('the header has the stamp, and no Edit profile or My boosts (Chad, 2026-12-29)', await js(`/NOSTR ACCOUNT/.test(${MENU}.querySelector('[data-menu-stamp]')?.textContent ?? '') && !/edit profile|my boosts/i.test(${MENU}.textContent)`));
const look = await js(`[...${MENU}.querySelectorAll('[data-menu-row]')].map((b) => { const l = b.querySelector('[data-row-label]'); const g = b.querySelector('[data-row-glyph]');
  return { id: b.dataset.menuRow, role: b.getAttribute('role'), h: Math.round(b.getBoundingClientRect().height), x: l && Math.round(l.getBoundingClientRect().left), glyph: !!(g?.textContent.trim() || b.querySelector('svg')) }; })`);
t.ok('every row is 44 px or more, with a glyph', look.every((r) => r.h >= 44 && r.glyph), JSON.stringify(look));
t.ok('every row is a menu item for a screen reader', look.every((r) => /^menuitem/.test(r.role)), JSON.stringify(look));
t.equal('every label starts at the same x', new Set(look.filter((r) => r.x !== null).map((r) => r.x)).size, 1);
t.ok('no scroll on a phone', await js(`${MENU}.scrollHeight <= ${MENU}.clientHeight + 1`));
const was = await js(`document.documentElement.dataset.theme ?? 'dark'`);
await press(row('theme'));
t.ok('the theme changes in place, and the menu stays', await until(`(document.documentElement.dataset.theme ?? 'dark') !== '${was}' && !!${MENU}`, 3000));
await press(row('theme')); await wait(200);

console.log('\n2. Hover');
const NOSTR = await colour('text-nostr');
async function underMouse(hover) {
  await send('Emulation.setTouchEmulationEnabled', { enabled: hover === 'none', maxTouchPoints: 5 });
  if (!(await until(`matchMedia('(hover: ${hover})').matches`, 2000))) return `could not emulate hover: ${hover}`;
  const at = await js(`(() => { const r = ${row('settings')}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at }); await wait(250);
  return js(`getComputedStyle(${row('settings')}.querySelector('[data-row-label]')).color`);
}
const phone = await underMouse('none');
t.ok('no hover (a phone): the row under the pointer keeps its colour', phone !== NOSTR && /^rgb/.test(phone), phone);
t.equal('...and with a mouse it turns magenta', await underMouse('hover'), NOSTR);
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
await P.closeMenu();

console.log('\n3. All favorites');
await P.openMenu();
t.equal('nothing saved: no count, and never "0"', await P.value('all-favorites'), null);
await P.start({ extra: { [`bmb:favorites:${P.npub}`]: JSON.stringify({
  'fce40d63-ef30-5c85-af07-d99b3c759807': { id: 0, podcastGuid: 'fce40d63-ef30-5c85-af07-d99b3c759807', title: 'Homegrown Hits', medium: 'music', addedAt: 1 },
  '917393e3-1b1e-5cef-ace4-edaa54e1f810': { id: 0, podcastGuid: '917393e3-1b1e-5cef-ace4-edaa54e1f810', title: 'Podcasting 2.0', medium: 'podcast', addedAt: 2 },
}) } });
await P.openMenu();
t.ok('two shows: the row counts them', await until(`${row('all-favorites')}?.querySelector('[data-row-value]')?.textContent === '2'`, 15000), String(await P.value('all-favorites')));
await press(row('all-favorites'));
t.ok('it goes to /favorites, the menu closed', await until(`location.pathname === '/favorites' && !${MENU}`, 15000));
t.ok('...whose header says the same count', await until(`[...document.querySelectorAll('main span')].some((x) => /^2 saved$/i.test(x.textContent.trim()))`, 15000));

await P.start(); await P.openMenu();
t.equal('Downloads: nothing on the device, no count', await P.value('downloads'), null);
await press(row('downloads'));
t.ok('Downloads opens /downloads, the menu closed', await until(`location.pathname === '/downloads' && !${MENU}`, 15000));
// A record as the app stores it (lib/downloads/downloads-db.ts), with no file behind it: only the count is read.
const put = await js(`new Promise((done) => { const r = indexedDB.open('BmbDownloadsDB'); r.onerror = () => done(String(r.error));
  r.onsuccess = () => { const db = r.result, store = db.objectStoreNames[0], tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put({ key: 'menu-1', enclosureUrl: 'http://127.0.0.1:9/d.mp3', sizeBytes: 1000, createdAt: Date.now(), title: 'Saved here' });
    tx.oncomplete = () => { db.close(); done('ok'); }; tx.onabort = () => done(String(tx.error)); }; })`);
await P.go('/listen'); await P.openMenu();
t.ok('one download: the row counts it', put === 'ok' && await until(`${row('downloads')}?.querySelector('[data-row-value]')?.textContent === '1'`, 8000), `${put}, ${await P.value('downloads')}`);

// A press in the menu is a new visit: the box of /downloads is empty, also after SHOW kept its words.
await js(`new Promise((done) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => { const db = r.result, tx = db.transaction(db.objectStoreNames[0], 'readwrite');
  for (let i = 0; i < 10; i += 1) tx.objectStore(db.objectStoreNames[0]).put({ key: 'song-' + i, enclosureUrl: 'http://127.0.0.1:9/' + i + '.mp3', sizeBytes: 1000, createdAt: Date.now() - i, title: 'Song ' + i, feedTitle: 'Record ' + i, feedGuid: 'g-menu-' + i, feedMedium: 'music' });
  tx.oncomplete = () => { db.close(); done(true); }; }; })`);
const BOX = `document.querySelector('[data-library-search] input')`;
await P.go('/downloads'); await until(`!!${BOX}`, 10000);
await js(`${BOX}.focus()`); await send('Input.insertText', { text: 'song 3' }); await wait(400);
await js(`[...document.querySelectorAll('main li button')].find((b) => b.textContent.trim() === 'SHOW').click()`);
t.ok('SHOW opens the show', await until(`location.pathname !== '/downloads'`, 8000));
await P.openMenu(); await press(row('downloads'));
t.ok('Downloads in the menu: an empty box', await until(`location.pathname === '/downloads' && ${BOX}?.value === ''`, 10000), await js(`${BOX}?.value ?? 'no box'`));

console.log('\n4. The keyboard');
await P.start();
await P.openMenu();
const first = await js(`document.activeElement?.textContent?.trim().slice(0, 30)`);
await key('ArrowDown', 'ArrowDown', 40);
t.ok('ArrowDown moves inside the menu', await until(`${MENU}?.contains(document.activeElement) && document.activeElement.textContent.trim().slice(0, 30) !== ${JSON.stringify(first)}`, 2000));
await key('Escape', 'Escape', 27);
t.ok('Escape closes it', await until(`!${MENU}`, 3000));
await P.openMenu();
await js(`${row('settings')}.focus()`); await key('Enter', 'Enter', 13);
t.ok('Enter on Settings opens the page, with the menu closed', await until(`location.pathname === '/settings' && !!document.querySelector('[data-settings="list"]') && !${MENU}`, 8000));
await js('history.back()');
t.ok('Back returns to the page before', await until(`location.pathname === '/listen'`, 8000));

console.log('\n5. Signed out');
await P.start({ signedIn: false });
await P.openMenu();
t.equal('no wallet: the ways in, the theme, Settings and the bug report', await rows(), ['sign-in', 'connect-wallet', 'theme', 'settings', 'bug']);
t.ok('...each a menu item too', await js(`[...${MENU}.querySelectorAll('[data-menu-row]')].every((b) => /^menuitem/.test(b.getAttribute('role')))`));
await press(row('settings'));
t.ok('Settings opens the page here too', await until(`location.pathname === '/settings' && !!document.querySelector('[data-settings-sign-in]')`, 8000));
await P.start({ signedIn: false, extra: { 'bmb:webln_picked': 'balance', 'bmb:rail_pref': 'webln' } });
await until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 10000);
await P.openMenu();
t.equal('with a wallet: the same without "Connect wallet"', await rows(), ['sign-in', 'theme', 'settings', 'bug']);

console.log('\n6. Layout');
for (const signedIn of [true, false]) {
  await P.start({ signedIn });
  for (const [w, h] of [[320, 568], [390, 844]]) {
    await P.size(w, h); await P.openMenu();
    const last = signedIn ? 'signout' : 'bug';
    let reach = {};
    // Again when the menu's own first focus came after the scroll and took it back to the top.
    for (let i = 0; i < 4 && !reach.hit; i++) {
      await js(`(() => { const m = ${MENU}; m.scrollTop = m.scrollHeight; return 1; })()`); await wait(200);
      reach = await js(`(() => { const m = ${MENU}.getBoundingClientRect(); const el = ${row(last)}; const r = el.getBoundingClientRect(); const de = document.documentElement;
        const dock = Math.min(innerHeight, ...[...document.querySelectorAll('[data-mini-player], nav[aria-label="Main"]')].map((d) => d.getBoundingClientRect()).filter((x) => x.height).map((x) => x.top));
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { over: de.scrollWidth - de.clientWidth, inside: m.left >= 0 && m.right <= innerWidth, above: m.bottom <= dock && r.bottom <= dock, hit: !!hit && el.contains(hit) }; })()`);
    }
    t.equal(`${w}, ${signedIn ? 'signed in' : 'signed out'}: inside the screen, above the dock, the last row in reach`, reach, { over: 0, inside: true, above: true, hit: true });
    await P.closeMenu();
  }
}

// The normal case on the smallest iPhone of today: the mini-player over the dock, nothing cut and no scroll.
const PLAYING = { 'bmb:now_playing': JSON.stringify({ episode: { id: 7001, guid: 'menu-1', title: 'An episode', feedId: 71, feedTitle: 'A show', enclosureUrl: 'http://127.0.0.1:9/a.mp3', enclosureType: 'audio/mpeg', duration: 600 }, podcast: { id: 71, title: 'A show', url: 'http://127.0.0.1:9/feed.xml', podcastGuid: '00000000-0000-4000-8000-000000000071', medium: 'podcast' } }) };
const shoot = async (name) => { if (!process.env.SHOTS) return; mkdirSync(process.env.SHOTS, { recursive: true }); writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
for (const [w, h] of [[375, 667], [390, 844]]) {
  await P.size(w, h); await P.start({ extra: PLAYING }); await until(`!!document.querySelector('[data-mini-player]')`, 15000);
  await P.openMenu(); await wait(500);
  const small = await js(`(() => { const m = ${MENU}, b = m.getBoundingClientRect(); return { need: m.scrollHeight, room: m.clientHeight, top: Math.round(b.top), bottom: Math.round(b.bottom), mini: Math.round(document.querySelector('[data-mini-player]').getBoundingClientRect().top), low: Math.min(...[...m.querySelectorAll('[data-menu-row]')].map((r) => Math.round(r.getBoundingClientRect().height))), rows: m.querySelectorAll('[data-menu-row]').length }; })()`);
  t.ok(`${w} x ${h}, something playing: the whole menu, no scroll, rows of 44 px`, small.need <= small.room && small.bottom <= small.mini && small.low >= 44, JSON.stringify(small));
  await shoot(`menu-playing-${w}`);
}

console.log('\n9. Streaming sats');
{
  const WALLET = { 'bmb:webln_picked': 'balance', 'bmb:rail_pref': 'webln' };
  const TRACK = { 'bmb:stream_mode': 'track', 'bmb:stream_rate': '50', 'bmb:stream_amount': '10000' };
  /** A page with a wallet, and the menu open on it. The balance chip says that the wallet is there. */
  const open = async (extra = {}, path = '/listen') => {
    await P.start({ extra: { ...WALLET, ...extra }, path });
    await until(`!!document.querySelector('button[aria-label*="wallet" i]')`, 15000);
    return P.openMenu();
  };
  const seen = async () => ({ on: await js(`${row('streaming')}?.getAttribute('aria-checked')`), box: await js(`${row('streaming')}?.querySelector('[data-row-onoff]')?.textContent`), says: await P.value('streaming') });
  /** What a screen reader gets for the row. */
  const heard = async () => {
    const nodes = (await send('Accessibility.getFullAXTree')).result.nodes;
    const n = nodes.find((x) => x.role?.value === 'menuitemcheckbox' && /^Streaming sats/.test(x.name?.value ?? ''));
    return n && { name: n.name.value.replace(/\s+/g, ' '), checked: n.properties.find((x) => x.name === 'checked')?.value.value };
  };
  await P.size(390, 844);
  await P.start(); await P.openMenu();
  t.ok('no wallet: no row', !(await js(`!!${row('streaming')}`)));

  t.ok('with a wallet the menu opens', await open());
  const order = await rows();
  const at = order.indexOf('streaming');
  t.ok('the row is there, and never beside the theme', at > 0 && ![order[at - 1], order[at + 1]].includes('theme'), order.join());
  t.equal('off, and the line says what ON pays', await seen(), { on: 'false', box: 'Off', says: 'When on: 10 sats/min' });
  t.equal('...a screen reader hears the same', await heard(), { name: 'Streaming sats When on: 10 sats/min', checked: 'false' });
  const height = await js(`${MENU}.getBoundingClientRect().height`);
  await press(row('streaming'));
  t.ok('a press turns it on, and the menu stays', await until(`${row('streaming')}?.getAttribute('aria-checked') === 'true'`, 3000));
  t.equal('...in words', await seen(), { on: 'true', box: 'On', says: 'Pays 10 sats/min' });
  t.equal('...for a screen reader', await heard(), { name: 'Streaming sats Pays 10 sats/min', checked: 'true' });
  t.equal('...in Lightning yellow', await js(`getComputedStyle(${row('streaming')}.querySelector('[data-row-onoff]')).color`), await colour('text-bolt'));
  t.equal('...and nothing in the menu moved', await js(`${MENU}.getBoundingClientRect().height`), height);
  t.equal('it is the stored switch', await P.ls('bmb:stream_on'), '1');
  await P.closeMenu(); await P.openMenu();
  t.ok('opened again: the first focus is not on the switch', await until(`document.activeElement === ${row('all-favorites')}`, 3000), await js(`document.activeElement?.textContent`));

  // The settings page and the menu show one switch.
  const PAGE = `document.querySelector('[data-stream-settings] [data-menu-row="streaming"]')`;
  const IN_MENU = `${MENU}?.querySelector('[data-menu-row="streaming"]')`;
  await P.go('/settings/wallet');
  t.ok('Settings, Wallet and payments says ON too', await until(`${PAGE}?.getAttribute('aria-checked') === 'true'`, 15000));
  await P.openMenu(); await press(IN_MENU);
  t.ok('off in the menu is off on the page behind it', await until(`${PAGE}.getAttribute('aria-checked') === 'false' && ${IN_MENU}.getAttribute('aria-checked') === 'false'`, 3000));
  t.ok('...and stored', (await P.ls('bmb:stream_on')) !== '1', String(await P.ls('bmb:stream_on')));
  await P.closeMenu();
  // A number that is typed on the page and not stored yet: the way to the menu stores it.
  await js(`(() => { const f = document.querySelector('[data-stream-amount="rate"] input'); f.scrollIntoView({ block: 'center' }); f.focus(); f.select(); })()`);
  await send('Input.insertText', { text: '21' });
  await P.openMenu();
  t.ok('a number typed on the page counts in the menu', await until(`/^When on: 21 sats\\/min$/.test(${IN_MENU}?.querySelector('[data-row-value]')?.textContent ?? '')`, 3000), await js(`${IN_MENU}?.textContent`));

  for (const [why, extra, says] of [
    ['per track, on', { ...TRACK, 'bmb:stream_on': '1' }, 'Pays 10,000 sats/track'],
    ['per track, off', TRACK, 'When on: 10,000 sats/track'],
    ['a device that had both amounts on (alpha, 2026-12-29): per minute', { ...TRACK, 'bmb:stream_mode': 'both', 'bmb:stream_on': '1' }, 'Pays 50 sats/min'],
    ['on, with both amounts off', { 'bmb:stream_on': '1', 'bmb:stream_mode': 'none' }, 'Both amounts are off: pays nothing'],
    ['off, but one show streams', { 'bmb:stream_on:a': '1' }, 'When on: 10 sats/min. Already on for 1 show'],
    ['both amounts off, but one show has its own', { 'bmb:stream_on': '1', 'bmb:stream_mode': 'none', 'bmb:stream_on:a': '1', 'bmb:stream_mode:a': 'rate' }, 'Both amounts are off, but 1 show still streams'],
    ['...a pick, and no switch of its own', { 'bmb:stream_on': '1', 'bmb:stream_mode': 'none', 'bmb:stream_mode:a': 'rate' }, 'Both amounts are off, but 1 show still streams'],
    ['...and the same with the switch off: what ON starts', { 'bmb:stream_mode': 'none', 'bmb:stream_mode:a': 'rate' }, 'When on: 1 show with a setting of its own streams'],
    ['...and two shows, with the switch off', { 'bmb:stream_mode': 'none', 'bmb:stream_on:a': '1', 'bmb:stream_mode:a': 'rate', 'bmb:stream_on:b': '1', 'bmb:stream_mode:b': 'track' }, 'Both amounts are off, but 2 shows still stream'],
  ]) {
    await open(extra);
    t.equal(why, await P.value('streaming'), says);
  }

  // A store with no room: the switch works for this visit, and the row says so. Off as well: a
  // reload would stream again.
  await open({ 'bmb:stream_on': '1' });
  await js(`(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'bmb:stream_on') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; })()`);
  const note = () => js(`${row('streaming')}?.querySelector('[data-row-note]')?.textContent ?? null`);
  t.equal('stored: the row says nothing about a reload', await note(), null);
  await press(row('streaming'));
  await until(`${row('streaming')}?.getAttribute('aria-checked') === 'false'`, 3000);
  t.equal('off, but not stored: it says so', [(await seen()).box, await note(), await P.ls('bmb:stream_on')], ['Off', 'Not saved: a reload undoes it.', '1']);

  // The sizes: Chad's iPhone 11, a small iPhone with something playing, the smallest screen, a desktop.
  // Then the longest words that the row has.
  for (const [w, h, long] of [[414, 896], [375, 667], [320, 568], [1280, 900], [414, 896, true], [375, 667, true], [320, 568, true]]) {
    await P.size(w, h, w < 1000);
    await open({ ...PLAYING, ...TRACK, ...(long ? { 'bmb:stream_on:a': '1' } : { 'bmb:stream_on': '1' }) }); await wait(500);
    const m = await js(`(() => { const m = ${MENU}, b = m.getBoundingClientRect(), de = document.documentElement; return { need: m.scrollHeight, room: m.clientHeight, over: de.scrollWidth - de.clientWidth + m.scrollWidth - m.clientWidth,
      above: b.bottom <= document.querySelector('[data-mini-player]').getBoundingClientRect().top, low: Math.min(...[...m.querySelectorAll('[data-menu-row]')].map((r) => Math.round(r.getBoundingClientRect().height))), rows: m.querySelectorAll('[data-menu-row]').length }; })()`);
    t.ok(`${w} x ${h}, something playing, an amount per track${long ? ', off, one show on' : ''}: ${h > 600 ? 'the whole menu with no scroll' : 'no sideways scroll'}, targets of 44 px`, m.over === 0 && m.above && m.low >= 44 && (h < 600 || m.need <= m.room), JSON.stringify(m));
    if (process.env.SHOTS) { mkdirSync(process.env.SHOTS, { recursive: true }); writeFileSync(`${process.env.SHOTS}/menu-streaming-${w}${long ? '-long' : ''}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); }
  }
}

if (process.env.PLAYLISTS) {
  console.log('\n7. My playlists');
  // The heading's distance from the foot of the switch: 16px is the section's own margin.
  const GAP = `Math.round(document.querySelector('#my-playlists h2').getBoundingClientRect().top - document.querySelector('nav[aria-label="Music"]').getBoundingClientRect().bottom)`;
  for (const [w, h] of [[390, 844], [320, 568], [1280, 900]]) {
    await P.size(w, h, w < 1000);
    await P.start(); await P.openMenu();
    t.equal(`${w}: no count, because no number is known without a request`, await P.value('my-playlists'), null);
    await press(row('my-playlists'));
    t.ok(`${w}: it opens /playlists at the section, the menu closed`, await until(`location.pathname + location.hash === '/playlists#my-playlists' && !${MENU} && !!document.querySelector('#my-playlists h2')`, 15000));
    t.equal(`${w}: ...whose heading has the row's words, with "music"`, await js(`document.querySelector('#my-playlists h2').textContent`), 'My music playlists');
    t.ok(`${w}: ...just under the pinned switch`, await until(`Math.abs(${GAP} - 16) <= 2`, 4000), String(await js(GAP)));
    await wait(1500);
    t.ok(`${w}: ...and it stays there while the lists load`, await js(`Math.abs(${GAP} - 16) <= 2`), String(await js(GAP)));
    await js('window.scrollTo(0, 0)'); await wait(200);
    await P.openMenu(); await press(row('my-playlists'));
    t.ok(`${w}: a press on the page itself goes there again`, await until(`Math.abs(${GAP} - 16) <= 2 && !${MENU}`, 4000), String(await js(GAP)));
    t.ok(`${w}: no sideways scroll`, await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
    if (process.env.SHOTS) {
      mkdirSync(process.env.SHOTS, { recursive: true });
      writeFileSync(`${process.env.SHOTS}/my-playlists-${w}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    }
  }
  await P.start(); await P.openMenu(); await press(row('my-playlists'));
  await until(`location.pathname === '/playlists'`, 15000); await js('history.back()');
  t.ok('Back returns to the page before, in one step', await until(`location.pathname === '/listen'`, 8000));
}

if (process.env.PLAYLISTS) {
  console.log('\n8. My bookmarks');
  const mark = (id) => ({ id, at: Date.now(), t: 200, feedGuid: '00000000-0000-4000-8000-000000000071', itemGuid: `item-${id}`, enclosureUrl: 'http://127.0.0.1:9/a.mp3', episodeTitle: `Episode ${id}`, showTitle: 'A show', image: 'http://127.0.0.1:9/a.png' });
  const list = (...ids) => JSON.stringify({ marks: ids.map(mark), gone: [] });
  const HEAD = `document.querySelector('#clip-bookmarks h3')`;
  // The heading under the pinned Podcasts bar, where a person sees it, with the focus.
  const LANDED = `location.pathname === '/podcasts/clips' && !${MENU} && document.activeElement === ${HEAD} && ${HEAD}.textContent === 'Bookmarks' && (() => { const y = ${HEAD}.getBoundingClientRect().top; return y >= document.querySelector('nav[aria-label="Podcasts"]').getBoundingClientRect().bottom && y < innerHeight / 2; })()`;
  const where = () => js(`JSON.stringify([location.pathname + location.hash, Math.round(${HEAD}?.getBoundingClientRect().top), document.activeElement?.outerHTML.slice(0, 90)])`);
  for (const [w, h] of [[390, 844], [320, 568], [1280, 900]]) {
    await P.size(w, h, w < 1000);
    await P.start({ extra: { 'bmb:clip_bookmarks': list('a', 'b', 'c') } }); await P.openMenu();
    t.equal(`${w}: the number of this device's list`, await P.value('my-bookmarks'), '3');
    await shoot(`bookmarks-menu-${w}`);
    await press(row('my-bookmarks'));
    t.ok(`${w}: it lands on the heading, with the focus, the menu closed`, await until(LANDED, 20000), await where());
    t.equal(`${w}: ...and the list has that many`, await js(`document.querySelectorAll('[data-clip-bookmark]').length`), 3);
    await wait(1500);
    t.ok(`${w}: ...and it stays there`, await js(LANDED), await where());
    await shoot(`bookmarks-landed-${w}`);
    await js('window.scrollTo(0, 0)'); await wait(200);
    await P.openMenu(); await press(row('my-bookmarks'));
    t.ok(`${w}: a press on the page itself goes there again`, await until(LANDED, 5000), await where());
    t.ok(`${w}: no sideways scroll`, await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  }
  await P.size(390, 844);
  await P.start(); await P.openMenu();
  t.equal('no bookmarks: no number', await P.value('my-bookmarks'), null);
  await js(`${row('my-bookmarks')}.focus()`); await key('Enter', 'Enter', 13);
  t.ok('...and Enter lands on the heading of the empty list', await until(`${LANDED} && !!document.querySelector('[data-clip-bookmarks-empty]')`, 20000), await where());
  // An account with "Sync my bookmarks" has its own list. "stopped" keeps that list, and asks nothing.
  await P.start({ extra: { 'bmb:clip_bookmarks': list('a', 'b', 'c'), [`bmb:bookmark_sync:${P.npub}`]: 'stopped', [`bmb:clip_bookmarks:${P.npub}`]: list('d', 'e') } });
  await P.openMenu();
  t.equal('a synced list: its number, not the one of the device', await P.value('my-bookmarks'), '2');
  await press(row('my-bookmarks')); await until(LANDED, 20000);
  t.equal('...the number that the list shows', await js(`document.querySelectorAll('[data-clip-bookmark]').length`), 2);
  await js(`localStorage.setItem('bmb:clip_bookmarks:${P.npub}', ${JSON.stringify(list('d', 'e', 'f'))})`);
  await P.openMenu();
  t.ok('another tab added one: the menu reads it when it opens', await until(`${row('my-bookmarks')}?.querySelector('[data-row-value]')?.textContent === '3'`, 3000), await P.value('my-bookmarks'));
}

if (process.env.SHOTS) {
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const theme of ['dark', 'light']) for (const signedIn of [true, false]) for (const [w, h, name] of [[390, 844, 'phone'], [1280, 900, 'desktop']]) {
    await P.size(w, h, w < 1000);
    await P.start({ signedIn, extra: theme === 'light' ? { 'bmb:theme': 'light' } : {} });
    await P.openMenu(); await wait(600);
    writeFileSync(`${process.env.SHOTS}/menu-${signedIn ? 'in' : 'out'}-${name}-${theme}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  }
}
t.equal('no uncaught page errors', P.errors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
P.relay.close?.();
await exit(t.fails ? 1 : 0);
