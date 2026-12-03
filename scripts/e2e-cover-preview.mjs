// The cover preview in the playlist maker: four DIFFERENT pictures.
//
// Usage (the maker is behind the feature switch):
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npx next dev -p 5123 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:5123 npm run e2e:coverpreview
//
// WHY. The preview drew the first four SONGS, so two songs of one album drew one
// picture twice (Chad, 2026-12-02). It now shows what the server's cover picks
// (`pickCoverLinks` + `coverSpots`, lib/community/cover-pick.ts, the rules
// themselves are pinned by `check:coverpick`). This pins the WIRING: which
// pictures stand in which place, and that the maker's own picture still wins.
//
// Signed out, on the `:guest` draft slot, with every /api/* answered here:
// nothing is published and no host is asked. E2E_SHOTS=<folder> saves pictures.

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start it with NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on.`);
if ((await fetch(`${APP}/playlists/make`)).status !== 200) {
  console.error(`${APP}/playlists/make is off: start the server with NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on.`);
  process.exit(2);
}

const COLOUR = { A: '#d8443c', B: '#3c7ad8', C: '#3ca66b', D: '#f2c14e', E: '#7b5cd6', M: '#ff7ad9' };
const pic = (letter) => `https://art.example.invalid/${letter}.jpg`;
const CLOSED = 'https://media.rssblue.com/podcasts/x/cover.jpg';

const { page } = await launchChrome({ name: 'coverpreview', args: ['--disable-gpu'] });
const { send, js, until } = page;
const t = checker();
const pageErrors = [];
const asked = [];
const svg = (letter) => `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="${COLOUR[letter] ?? '#000'}"/><text x="80" y="108" font-size="80" text-anchor="middle" font-family="sans-serif">${letter}</text></svg>`;
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: '*art.example.invalid*', requestStage: 'Request' }, { urlPattern: '*rssblue*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const letter = /([A-Z])\.jpg/.exec(decodeURIComponent(request.url))?.[1];
  asked.push(decodeURIComponent(request.url));
  const art = !!letter;
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: art ? 'image/svg+xml' : 'application/json' }],
    body: Buffer.from(art ? svg(letter) : '{}').toString('base64'),
  }).catch(() => {});
});
await send('Page.enable');
await send('Runtime.enable');

/** The four places: a picture's letter, or '-' for an empty place. */
const places = () => js(`JSON.stringify([...document.querySelectorAll('[data-testid=cover-preview] .grid > *')].map((el) =>
  el.tagName === 'IMG' ? (/([A-Z])\\.jpg/.exec(decodeURIComponent(el.src)) ?? [])[1] ?? el.src : '-'))`).then(JSON.parse);

async function open(pictures, { artUrl = null, mobile = true } = {}) {
  const songs = pictures.map((_, i) => ({ feedGuid: `f${i}`, itemGuid: `i${i}` }));
  const labels = Object.fromEntries(pictures.map((u, i) => [`i${i}`, { title: `Song ${i + 1}`, ...(u ? { image: u } : {}) }]));
  const cache = { draft: { title: 'E2E cover', description: '', ownerName: '', artUrl, songs }, editingId: null, expectedUpdatedAt: null, labels };
  await send('Emulation.setDeviceMetricsOverride', mobile
    ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:playlist_draft:guest', ${JSON.stringify(JSON.stringify(cache))}); return 1; })()`);
  asked.length = 0;
  await send('Page.navigate', { url: `${APP}/playlists/make` });
  await until('document.readyState === "complete"');
  const ok = await until(`document.querySelectorAll('[data-song-row]').length === ${pictures.length} && !!document.querySelector('[data-testid=cover-preview]')`, 20000);
  // Signed out, the maker opens its sign-in choice over the page: × decides later.
  await until(`!!document.querySelector('[role=dialog]')`, 4000);
  await js(`(document.querySelector('[role=dialog] button[aria-label="Close"]')?.click(), 1)`);
  const closed = await until(`!document.querySelector('[role=dialog]')`, 4000);
  await wait(400);
  return ok && closed;
}
async function shot(name) {
  if (!process.env.E2E_SHOTS) return;
  mkdirSync(process.env.E2E_SHOTS, { recursive: true });
  await js(`(() => { const st = document.createElement('style'); st.textContent = 'nextjs-portal { display: none !important; }'; document.head.appendChild(st); window.scrollTo(0, 0); return 1; })()`);
  await wait(300);
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.env.E2E_SHOTS, `${name}.png`), Buffer.from(s.result?.data ?? '', 'base64'));
}

const [A, B, C, D, E] = ['A', 'B', 'C', 'D', 'E'].map(pic);
const CASES = [
  ['four different: the first four', [A, B, C, D, E], ['A', 'B', 'C', 'D']],
  ['two songs of one album: the next picture', [A, B, B, C, D], ['A', 'B', 'C', 'D']],
  ['two pictures: A B / B A', [A, A, B, A, B], ['A', 'B', 'B', 'A']],
  ['three pictures: A B / C A', [A, A, B, C], ['A', 'B', 'C', 'A']],
  ['one picture: all four places', [A, A, A], ['A', 'A', 'A', 'A']],
  ['a song with no picture is passed over', [A, null, B, C, D], ['A', 'B', 'C', 'D']],
  ['a closed host is passed over', [A, CLOSED, B, C, D], ['A', 'B', 'C', 'D']],
  ['no pictures: four empty places', [null, null], ['-', '-', '-', '-']],
];
for (const [label, pictures, want] of CASES) {
  t.ok(`${label}: the maker opens`, await open(pictures));
  t.equal(label, await places(), want);
}
t.ok('two songs of one album, again', await open([A, B, B, C, D]));
t.ok('every preview picture goes through /api/art', await js(`[...document.querySelectorAll('[data-testid=cover-preview] .grid img')].every((i) => new URL(i.src).pathname === '/api/art')`));
t.ok('the words say where the cover comes from', await js(`document.body.textContent.includes('Empty: BMB makes the cover from your songs’ pictures.')`));
{
  const m = JSON.parse(await js(`JSON.stringify((() => { const d = document.documentElement; const b = document.querySelector('[data-testid=cover-preview]').getBoundingClientRect(); return { sw: d.scrollWidth, cw: d.clientWidth, w: Math.round(b.width), h: Math.round(b.height) }; })())`));
  t.ok('390: no sideways scroll, the preview is square', m.sw <= m.cw && m.w === m.h, JSON.stringify(m));
}
await shot('maker-phone');
await open([A, B, B, C, D], { mobile: false });
await shot('maker-desktop');
await open([A, A, B, A, B]);
await shot('maker-two-pictures-phone');
await open([A, A, B, A, B], { mobile: false });
await shot('maker-two-pictures-desktop');

t.ok('the maker\'s own picture: the maker opens', await open([A, B, B, C], { artUrl: pic('M') }));
t.equal('…and it is the whole cover, no grid', await js(`JSON.stringify([document.querySelectorAll('[data-testid=cover-preview] .grid').length, (/([A-Z])\\.jpg/.exec(decodeURIComponent(document.querySelector('[data-testid=cover-preview] img')?.src ?? '')) ?? [])[1]])`), JSON.stringify([0, 'M']));

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
