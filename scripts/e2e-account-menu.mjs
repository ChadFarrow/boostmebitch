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
