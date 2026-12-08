#!/usr/bin/env node
// e2e: Podcasts › Recommended (components/podcasts-recommended-page.tsx).
//
// The pure rules are pinned by `check:podrollrecs`. This drives the real page,
// the real `/api/podrolls` route and real feeds, and holds or fails that route
// where a section needs it:
//
//   1. Signed out, two saved shows (Podcasting 2.0 and No Agenda). One request
//      reads both; the list is A to Z, names its source, and leaves out every
//      saved show. Visiting writes no favorite. No sideways scroll on a phone.
//   2. A reload inside the day makes NO request: the copy on the device is used.
//   3. A day-old entry is read again, and only that one.
//   4. A failed read (503) writes nothing, says how many feeds were not read and
//      offers TRY AGAIN, never "no recommendations". TRY AGAIN reads them.
//   5. Podcast Index cannot be asked for the names (503): the page says so,
//      never "no recommendations"; TRY AGAIN names them.
//   6. A saved show whose feed cannot be read gets a dated miss: a reload does
//      not read it again, the footer says so, and TRY AGAIN reads it at once.
//   7. A recommended show that is then saved leaves the list, and only the new
//      saved show is read.
//   8. Signed in as A, a read completes and is kept under A. Then A's next read
//      is held, and the signer switches to B (the window focus check). The held
//      answer writes nothing under A or B, and B's page shows none of A's
//      recommendations.
//   9. Signed in with the favorites read degraded (the only relay is dead): the
//      sync notice shows, the page says the list waits for the saved shows (never
//      a bare "Waiting…"), and no podroll is read.
//
// Chrome resolves no host but this machine; the app server reads Podcast Index
// and the feeds. A local relay serves A's favorites. Throwaway keys only.
//
//   BMB_APP=http://127.0.0.1:5150 npm run e2e:recommended
//   SHOT_DIR=/some/dir   also writes screenshots there
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.BMB_APP ?? 'http://localhost:3000';
const SHOT_DIR = process.env.SHOT_DIR;
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });

const t = checker();
const sg = (g) => `podcast:guid:${g}`;
const PC20 = '917393e3-1b1e-5cef-ace4-edaa54e1f810';
const NA = '856cd618-7f34-57ea-9b84-3600f1f65e7f';
const DAY = 24 * 3600 * 1000;

// ---- real shows, confirmed at run time -------------------------------------
const facts = (await (await fetch(`${APP}/api/by-guid/batch?guids=${PC20},${NA}`)).json()).podcasts ?? {};
if (!facts[PC20]?.title || !facts[NA]?.title) {
  console.error('Podcast Index did not answer for Podcasting 2.0 and No Agenda; cannot build the fixture.');
  process.exit(2);
}
const fav = (g) => ({ id: facts[g].id, podcastGuid: g, title: facts[g].title, author: facts[g].author, image: facts[g].image, medium: 'podcast', url: facts[g].url, addedAt: 1 });
const GUEST_FAVS = { [PC20]: fav(PC20), [NA]: fav(NA) };

// ---- relay and keys (section 6) ---------------------------------------------
const skA = generateSecretKey();
const skB = generateSecretKey();
const npubA = nip19.npubEncode(getPublicKey(skA));
const npubB = nip19.npubEncode(getPublicKey(skB));
const now = Math.floor(Date.now() / 1000);
const published = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => { if (e.kind === 10333) published.push(e); } });
const PORT = await relay.ready;
await new Promise((resolve, reject) => {
  const ev = finalizeEvent({
    kind: 10333, created_at: now - 3600, content: '',
    tags: [['alt', 'PC 2.0 Favorites'], ['medium', 'podcast'], ['i', sg(PC20)], ['k', 'podcast:guid']],
  }, skA);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  ws.onopen = () => ws.send(JSON.stringify(['EVENT', ev]));
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d[0] !== 'OK') return;
    ws.close();
    if (d[2]) resolve();
    else reject(new Error(d[3]));
  };
  ws.onerror = reject;
});
const seeded = published.length;

// ---- browser ----------------------------------------------------------------
const { page } = await launchChrome({
  name: `recommended-${process.env.CLAUDE_CODE_SESSION_ID ?? 'run'}`,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');

// The signer: one window.nostr that answers for whichever key is active.
let activeSk = skA;
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out; let err = null;
  if (fn === 'getPublicKey') out = getPublicKey(activeSk);
  else if (fn === 'signEvent') out = finalizeEvent(args[0], activeSk);
  else err = `no such method ${fn}`;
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
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  })();
` });

// A page error (a hydration mismatch first of all: the store is `{}` on the
// server and full on the client) fails the run.
const errors = [];
page.on((m) => { if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description?.split('\n')[0] ?? 'exception'); });

// The route, watched: 'pass' sends it on, 'fail' answers 503, 'hold' keeps it.
// `namesMode` does the same to Podcast Index's batch route (the names).
let mode = 'pass';
let namesMode = 'pass';
const asked = []; // the guids of each request, in order
const heldReqs = [];
const FAIL_503 = { responseCode: 503, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from('{"error":"down"}').toString('base64') };
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/podrolls*', requestStage: 'Request' },
  { urlPattern: '*/api/by-guid/batch*', requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  if (request.url.includes('/api/by-guid/batch')) {
    if (namesMode === 'fail') await send('Fetch.fulfillRequest', { requestId, ...FAIL_503 });
    else await send('Fetch.continueRequest', { requestId });
    return;
  }
  asked.push(new URL(request.url).searchParams.get('guids').split(',').sort());
  if (mode === 'fail') {
    await send('Fetch.fulfillRequest', { requestId, ...FAIL_503 });
  } else if (mode === 'hold') {
    heldReqs.push(requestId);
  } else {
    await send('Fetch.continueRequest', { requestId });
  }
});

const phone = () => send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const desktop = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
async function shot(name) {
  if (!SHOT_DIR) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}
const READ = `(() => [...document.querySelectorAll('[data-recommended-row]')].map((li) => ({
  guid: li.getAttribute('data-recommended-row'),
  title: li.querySelector('[data-recommended-title]')?.textContent ?? '',
  from: li.querySelector('[data-recommended-from]')?.textContent ?? '',
})))()`;
const podrecs = (who) => js(`JSON.parse(localStorage.getItem('bmb:podrecs:${who}') ?? 'null')`);
const open = async () => {
  await send('Page.navigate', { url: `${APP}/podcasts/recommended` });
  await until(`!!document.querySelector('[data-recommended-page]')`, 30000);
};
// A to Z as the page promises: case and accents ignored, a leading "The" ignored.
const key = (s) => s.trim().replace(/^the\s+/i, '');
const azOrder = (titles) => [...titles].sort((a, b) => key(a).localeCompare(key(b), undefined, { sensitivity: 'base' }));

// ── 1. Signed out: one request, A to Z, sources named, saved shows left out ──
console.log('\n1. signed out, two saved shows');
await send('Page.navigate', { url: `${APP}/` });
await wait(800);
await js(`(() => {
  localStorage.clear();
  localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(GUEST_FAVS))});
})()`);
const favBytes = await js(`localStorage.getItem('bmb:favorites:guest')`);
await phone();
await open();
t.ok('rows appear', await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 90000),
  await js(`document.querySelector('[data-recommended-page]')?.textContent.slice(0, 300)`));
await wait(1500);
let rows = await js(READ);
t.equal('one request read both saved shows', asked, [[NA, PC20].sort()]);
t.ok('no saved show is a row', !rows.some((r) => r.guid === PC20 || r.guid === NA), JSON.stringify(rows.map((r) => r.guid)));
t.equal('the rows are A to Z by title', rows.map((r) => r.title), azOrder(rows.map((r) => r.title)));
t.ok('a row names the saved show that recommends it', rows.every((r) => r.from.startsWith(`Recommended by ${facts[PC20].title}`) || r.from.startsWith(`Recommended by ${facts[NA].title}`)),
  JSON.stringify(rows.map((r) => r.from)));
let copy = await podrecs('guest');
t.ok('the device copy holds both saved shows, dated', copy?.v === 1 && typeof copy.sources[PC20]?.at === 'number' && typeof copy.sources[NA]?.at === 'number', JSON.stringify(copy).slice(0, 200));
t.ok('nothing scrolls sideways on a phone', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
t.ok('every row button is at least 24 px', await js(`[...document.querySelectorAll('[data-recommended-row] button')].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 24 && r.height >= 24; })`));
t.ok('the Podcasts switch marks Recommended', await js(`document.querySelector('nav[aria-label="Podcasts"] a[aria-current="page"]')?.getAttribute('href') === '/podcasts/recommended'`));
t.equal('visiting changed no favorite', await js(`localStorage.getItem('bmb:favorites:guest')`), favBytes);
t.equal('no page error', errors, []);
await shot('recommended-phone');
await desktop();
await wait(500);
await shot('recommended-desktop');
await phone();

// ── 2. A reload inside the day asks nothing ──────────────────────────────────
console.log('\n2. reload inside the day');
asked.length = 0;
await open();
await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 30000);
await wait(2000);
t.equal('no request', asked, []);
t.equal('the same rows', (await js(READ)).map((r) => r.guid), rows.map((r) => r.guid));

// ── 3. A day-old entry is read again, alone ──────────────────────────────────
console.log('\n3. a day-old entry');
copy = await podrecs('guest');
copy.sources[PC20].at = Date.now() - DAY - 60000;
await js(`localStorage.setItem('bmb:podrecs:guest', ${JSON.stringify(JSON.stringify(copy))})`);
asked.length = 0;
await open();
await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 30000);
await wait(4000);
t.equal('only the old entry is read', asked, [[PC20]]);
t.ok('its date is new', ((await podrecs('guest'))?.sources[PC20]?.at ?? 0) > Date.now() - 60000);

// ── 4. A failed read writes nothing and says so ──────────────────────────────
console.log('\n4. a failed read');
await js(`localStorage.removeItem('bmb:podrecs:guest')`);
mode = 'fail';
asked.length = 0;
await open();
t.ok('the page says two feeds were not read', await until(`document.querySelector('[data-recommended-unread]')?.getAttribute('data-recommended-unread') === '2'`, 30000),
  await js(`document.querySelector('[data-recommended-page]')?.textContent.slice(0, 400)`));
t.ok('it does not say "no recommendations"', !(await js(`!!document.querySelector('[data-recommended-state="empty"]')`)));
t.equal('nothing was written', await podrecs('guest'), null);
await shot('recommended-failed-phone');
mode = 'pass';
asked.length = 0;
t.ok('the failure card offers TRY AGAIN', await js(`!!document.querySelector('[data-recommended-state="failed"] [data-recommended-retry]')`));
await js(`document.querySelector('[data-recommended-retry]').click()`);
t.ok('TRY AGAIN reads them', await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 90000));
t.equal('in one request', asked, [[NA, PC20].sort()]);
t.ok('the failure note is gone', !(await js(`!!document.querySelector('[data-recommended-unread]')`)));

// ── 5. Podcast Index cannot be asked for the names ───────────────────────────
console.log('\n5. the names cannot be looked up');
// The names are cached for 7 days on the device; clear them so they are asked.
await js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:pmeta:')).forEach((k) => localStorage.removeItem(k))`);
namesMode = 'fail';
asked.length = 0;
await open();
t.ok('the page says the shows could not be looked up', await until(`!!document.querySelector('[data-recommended-state="unnamed"]')`, 30000),
  await js(`document.querySelector('[data-recommended-page]')?.textContent.slice(0, 400)`));
t.ok('it does not say "no recommendations"', !(await js(`!!document.querySelector('[data-recommended-state="empty"]')`)));
t.equal('the podrolls came from the device copy', asked, []);
await shot('recommended-unnamed-phone');
namesMode = 'pass';
await js(`document.querySelector('[data-recommended-retry]').click()`);
t.ok('TRY AGAIN names them', await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 60000));

// ── 6. A dead feed gets a dated miss ─────────────────────────────────────────
console.log('\n6. a feed that cannot be read');
const DEAD = crypto.randomUUID(); // Podcast Index has no such show, so its feed cannot be read
const favsDead = { ...GUEST_FAVS, [DEAD]: { id: 0, podcastGuid: DEAD, title: 'A Show With No Feed', medium: 'podcast', addedAt: 3 } };
await js(`localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favsDead))})`);
asked.length = 0;
await open();
t.ok('the footer says one feed could not be read', await until(`document.querySelector('[data-recommended-footer] [data-recommended-unread]')?.getAttribute('data-recommended-unread') === '1'`, 60000),
  await js(`document.querySelector('[data-recommended-footer]')?.textContent`));
t.equal('only the new show was read', asked, [[DEAD]]);
copy = await podrecs('guest');
t.ok('it has a dated miss and no entry', typeof copy?.misses?.[DEAD] === 'number' && !(DEAD in copy.sources), JSON.stringify(copy?.misses));
asked.length = 0;
await open();
await until(`!!document.querySelector('[data-recommended-footer] [data-recommended-unread]')`, 30000);
await wait(3000);
t.equal('a reload does not read it again', asked, []);
await js(`document.querySelector('[data-recommended-footer] [data-recommended-retry]').click()`);
await wait(5000);
t.equal('TRY AGAIN reads it at once', asked, [[DEAD]]);
await js(`localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(GUEST_FAVS))})`);

// ── 7. A recommended show that is saved leaves the list ──────────────────────
console.log('\n7. save a recommended show');
await open();
await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 30000);
rows = await js(READ);
const pick = rows[0];
const pickFacts = (await (await fetch(`${APP}/api/by-guid/batch?guids=${pick.guid}`)).json()).podcasts?.[pick.guid];
const favs2 = { ...GUEST_FAVS, [pick.guid]: { id: pickFacts?.id ?? 0, podcastGuid: pick.guid, title: pick.title, medium: 'podcast', addedAt: 2 } };
await js(`localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs2))})`);
asked.length = 0;
await open();
await until(`document.querySelectorAll('[data-recommended-row]').length >= 1`, 60000);
await wait(4000);
t.equal('only the new saved show is read', asked, [[pick.guid]]);
t.ok('its row is gone', !(await js(READ)).some((r) => r.guid === pick.guid));
await js(`localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(GUEST_FAVS))})`);

// ── 8. Signed in: a read completes; an account switch while one waits writes nothing
console.log('\n8. signed in, then switch accounts mid-read');
await js(`(() => {
  localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npubA)});
  localStorage.setItem('bmb:signer', 'nip07');
  localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npubA)}, 'public');
})()`);
mode = 'pass';
asked.length = 0;
activeSk = skA;
await open();
// The read starts only after A's favorites are loaded and their shows resolved.
t.ok('signed in as A, the rows appear', await until(`document.querySelectorAll('[data-recommended-row]').length >= 3`, 90000),
  await js(`document.querySelector('[data-recommended-page]')?.textContent.slice(0, 300)`));
t.ok('A\'s read is kept under A', !!(await podrecs(npubA))?.sources?.[PC20]);
t.equal('this visit published no favorite', published.length, seeded);
// Now hold A's next read: the copy goes, so the next visit must read again.
await js(`localStorage.removeItem('bmb:podrecs:' + ${JSON.stringify(npubA)})`);
mode = 'hold';
asked.length = 0;
await open();
for (let i = 0; i < 120 && !heldReqs.length; i++) await wait(500);
t.ok('A\'s read is waiting', heldReqs.length > 0, await js(`document.querySelector('[data-recommended-page]')?.textContent.slice(0, 300)`));
t.equal('A asked for A\'s saved show', asked[0] ?? null, [PC20]);
activeSk = skB;
const switchBy = Date.now() + 45000;
let switched = false;
while (!switched && Date.now() < switchBy) {
  await js(`window.dispatchEvent(new Event('focus')), 1`);
  switched = await until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(npubB)}`, 2000);
}
t.ok('the focus check switched the app to B', switched);
mode = 'pass';
for (const requestId of heldReqs.splice(0)) await send('Fetch.continueRequest', { requestId });
await wait(8000); // the held answer lands, and B's page settles
t.equal('nothing written under A', await podrecs(npubA), null);
const underB = await podrecs(npubB);
t.ok('nothing of A\'s written under B', !underB || !(PC20 in underB.sources), JSON.stringify(underB));
t.equal('B\'s page shows none of A\'s recommendations', await js(`document.querySelectorAll('[data-recommended-row]').length`), 0);
const byB = published.slice(seeded).filter((e) => e.pubkey === getPublicKey(skB));
if (byB.length) console.log(`  note: B published ${byB.length} kind:10333 during the switch (the known favorites switch gap, not this page)`);
t.equal('this page published no favorite for A', published.slice(seeded).filter((e) => e.pubkey === getPublicKey(skA)).length, 0);
t.equal('no page error in any section', errors, []);
await shot('recommended-after-switch-phone');

// ── 9. A degraded favorites read is not "waiting" ────────────────────────────
console.log('\n9. the favorites read is degraded');
await js(`(() => {
  localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(['ws://127.0.0.1:9']))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npubA)});
  localStorage.setItem('bmb:signer', 'nip07');
})()`);
activeSk = skA;
mode = 'pass';
asked.length = 0;
await open();
t.ok('the page says the list waits for the saved shows', await until(`!!document.querySelector('[data-recommended-state="degraded"]')`, 60000),
  await js(`document.querySelector('[data-recommended-page]')?.textContent.slice(0, 400)`));
t.ok('the favorites notice says why', await js(`[...document.querySelectorAll('[data-recommended-page] [role="status"]')].some((n) => n.textContent.trim().length > 0)`));
t.equal('no bare "Waiting for your saved shows"', await js(`!!document.querySelector('[data-recommended-state="waiting"]')`), false);
t.equal('no podroll is read', asked, []);
t.equal('no page error', errors, []);
await shot('recommended-degraded-phone');

relay.close?.();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
