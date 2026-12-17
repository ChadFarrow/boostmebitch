// A link that starts an episode at a time: `/?podcast=…&episode=…&t=<seconds>`.
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:sharetime                         # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:sharetime -- --headed --keep
//
// ASKED FOR (Chad, 2026-12-12): "being able to share a link from the site and
// have the show start at a certain time. So say you share a link and it starts
// at the 30-minute mark."
//
// WHAT IT PINS:
//   1. A COLD visitor (empty profile) who opens a `t=` link gets the episode
//      page and the sound at that second.
//   2. A RETURNING visitor — something else revealed in the mini-bar from
//      `bmb:now_playing`, paused — gets the LINKED episode at that second, not
//      the one on disk. The restore used to require `!current`, and every
//      device that had played anything had a `current` before the link's two
//      network reads came back, so the link opened the page and dropped `t`.
//   3. A visitor who is ALREADY LISTENING when the link resolves keeps what they
//      chose: the link never takes over sound the visitor started.
//   4. With AUTOPLAY BLOCKED (a phone, Safari) the episode sits in the player at
//      that second with ▶ showing, and one tap starts the sound THERE.
//   5. A `t` past the end does not skip to the next item or throw.
//   6. The player's ⋯ menu offers "start at <time>": it copies the episode link
//      with `t` = the second it is pressed at, and it is absent at 0:00. The
//      episode page offers the same tile while that episode is the one playing,
//      and not while another one plays. Desktop 1280 and a 390 phone (CDP
//      device emulation).
//   7. With STREAMING SATS on, a link parks at its second even where autoplay
//      is allowed: a link names the show, so it must never start the meter —
//      the visitor's ▶ does.
//   8. A visitor who leaves the linked show while its episode loads gets
//      nothing played: the link only plays under the show it names.
//
// Everything the page asks for is answered here — the show, its episodes, a
// silent WAV — so nothing reaches Podcast Index.

import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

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
// 40 minutes, so a link at 30:00 is inside it. 8 kHz mono 8-bit: 19 MB.
const LEN = 2400;
const AUDIO = silentWav(LEN);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const GUID = 'c0de4000-0000-4000-8000-00000005e7a1';
const ID = 900812;
const IMG = (name) => `https://img.example.invalid/${name}.png`;
const SHOW = {
  id: ID, podcastGuid: GUID, title: 'E2E Share Time Show', author: 'e2e', medium: 'podcast',
  image: IMG('show'), artwork: IMG('show'), url: 'https://feeds.example.invalid/sharetime.xml',
};
const ep = (n) => ({
  id: 8120 + n, guid: `c0de4000-0000-4000-8000-0000005e7a${10 + n}`, podcastGuid: GUID, feedId: ID,
  title: `Share time episode ${n}`, image: IMG(`ep${n}`), enclosureUrl: `${APP}/api/e2e-audio-${n}.wav`,
  duration: LEN, datePublished: 1765500000 - n * 86400,
});
const EP1 = ep(1);
const EP2 = ep(2);
const EPS = [EP1, EP2];
const link = (e, t) => `${APP}/?podcast=${GUID}&episode=${e.guid}${t === undefined ? '' : `&t=${t}`}`;

const t = checker();
const pageErrors = [];
// Printed, not asserted: a dev server logs what the relays and the network do.
const consoleErrors = [];
// Holds the feed read this long, so a link resolves late (step 3).
let holdFeedMs = 0;
// Holds only the EPISODE read (`/api/feed`), after the show has resolved (step 8).
let holdEpisodeReadMs = 0;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
function answer(u) {
  const p = u.pathname;
  if (p === '/api/by-guid') return { podcast: SHOW };
  if (p === '/api/feed') return { podcast: SHOW, episodes: EPS };
  if (p === '/api/episode-by-guid') return { episode: EPS.find((e) => e.guid === u.searchParams.get('guid')) ?? EP1 };
  if (p === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return {};
}

/** A browser with every request answered here, and the clipboard captured. */
async function browser(name, { autoplay }) {
  const b = await launchChrome({
    name,
    autoplay,
    args: ['--disable-gpu', ...(autoplay ? [] : ['--autoplay-policy=document-user-activation-required'])],
  });
  const { page } = b;
  const { send } = page;
  await send('Fetch.enable', { patterns: [
    { urlPattern: '*/api/*', requestStage: 'Request' },
    { urlPattern: '*img.example.invalid*', requestStage: 'Request' },
  ] });
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push(`${name}: ${(m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)}`);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(`${name}: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    try {
      if (u.hostname === 'img.example.invalid' || u.pathname === '/api/art') {
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'image/png' }],
          body: PNG.toString('base64'),
        });
        return;
      }
      if (/^\/api\/e2e-audio-\d\.wav$/.test(u.pathname)) {
        const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
        const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
        const start = mm ? Number(mm[1]) : 0;
        // Small answers, as a real server gives to a seek: the element asks again.
        const end = Math.min(mm && mm[2] ? Number(mm[2]) : AUDIO.length - 1, start + 512 * 1024, AUDIO.length - 1);
        const body = AUDIO.subarray(start, end + 1);
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: 206,
          responseHeaders: [
            { name: 'content-type', value: 'audio/wav' },
            { name: 'accept-ranges', value: 'bytes' },
            { name: 'content-length', value: String(body.length) },
            { name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` },
          ],
          body: body.toString('base64'),
        });
        return;
      }
      if (holdFeedMs && (u.pathname === '/api/feed' || u.pathname === '/api/by-guid')) await wait(holdFeedMs);
      if (holdEpisodeReadMs && u.pathname === '/api/feed') await wait(holdEpisodeReadMs);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: b64(answer(u)),
      });
    } catch {
      // The page navigated away under a paused request.
    }
  });
  await send('Page.enable');
  // The clipboard, captured: a headless tab has no real one to read back.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__copied = [];
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: (s) => { window.__copied.push(String(s)); return Promise.resolve(); },
      } });
    } catch {}
  ` });
  await send('Runtime.enable');
  return b;
}

const audio = (js) => js(`(() => { const a = document.querySelector('audio'); return a && a.src
  ? { src: a.src.split('/').pop(), t: Math.round(a.currentTime), paused: a.paused, ended: a.ended } : null; })()`);
const transport = (js) => js(`(() => { const b = document.querySelector('${MINI_BAR} button[aria-label="Pause"], ${MINI_BAR} button[aria-label="Play"]'); return b ? b.getAttribute('aria-label') : null; })()`);
const barText = (js) => js(`document.querySelector('${MINI_BAR}')?.textContent ?? ''`);
const onEpisodePage = (e) => `[...document.querySelectorAll('h1, h2')].some((h) => h.textContent.includes(${JSON.stringify(e.title)}))`;

const VIEWS = [
  { label: '1280 desktop', m: { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, touch: false },
  { label: '390 phone', m: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, touch: true },
];
const SHOTS = process.env.SHOTS_DIR;

/** 6: the "AT <time>" tile in the player's ⋯ menu and on the episode page. */
async function shareTiles(page, v) {
  const { send, js, until } = page;
  const L = v.label;
  console.log(`\n6. The AT <time> share tile — ${L}`);
  await send('Emulation.setDeviceMetricsOverride', v.m);
  await send('Emulation.setTouchEmulationEnabled', { enabled: v.touch, maxTouchPoints: v.touch ? 5 : 0 });
  await send('Page.navigate', { url: link(EP1, 1800) });
  await until(`(() => { const a = document.querySelector('audio'); return a && a.src.endsWith('e2e-audio-1.wav') && !a.paused && a.currentTime > 1800.5; })()`, 20000);
  await js(`document.querySelector('${MINI_BAR} button[aria-label="Pause"]')?.click()`);
  await until(`document.querySelector('audio')?.paused === true`, 5000);
  await wait(400);
  const sec = await js(`Math.floor(document.querySelector('audio').currentTime)`);
  const mmss = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  const TILE = `[...document.querySelectorAll('button[title^="Copy link that starts this episode at "]')].find((b) => b.getBoundingClientRect().width > 0)`;
  const copied = () => js(`window.__copied[window.__copied.length - 1] ?? null`);
  const params = (u) => { try { const x = new URL(u); return Object.fromEntries(x.searchParams); } catch { return null; } };

  // The episode page first: EP1 is the one in the player.
  // ui-batch: the episode page's tiles sit behind its "More actions" menu.
  await js(`document.querySelector('button[aria-label="More actions"]')?.click()`);
  await wait(300);
  t.ok(`${L}: the episode page offers AT ${mmss}`, await until(`(() => { const b = ${TILE}; return !!b && b.textContent.includes('AT ${mmss}'); })()`, 5000),
    await js(`(${TILE})?.textContent ?? 'none'`));
  const pageTile = await js(`(() => { const b = ${TILE}; const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, right: r.right, vw: innerWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()`);
  t.ok(`${L}: the page tile is at least 24×24 and inside the screen`, pageTile.w >= 24 && pageTile.h >= 24 && pageTile.right <= pageTile.vw, JSON.stringify(pageTile));
  t.ok(`${L}: no horizontal overflow on the episode page`, pageTile.sw <= pageTile.cw, JSON.stringify(pageTile));
  if (SHOTS) {
    await js(`(${TILE}).scrollIntoView({ block: 'center' })`);
    const { result } = await send('Page.captureScreenshot', { format: 'png' });
    (await import('node:fs')).writeFileSync(`${SHOTS}/episode-page-${v.m.width}.png`, Buffer.from(result.data, 'base64'));
  }
  // The time ticks while the episode plays, so it must not sit in the live
  // region: a screen reader would read it every second (review of #898).
  t.equal(`${L}: the tile's live region is empty before a press`, await js(`(${TILE}).querySelector('[role="status"]').textContent`), '');
  await js(`(${TILE}).click()`);
  t.ok(`${L}: …and says COPIED after it`, await until(`(${TILE}).querySelector('[role="status"]').textContent === 'COPIED'`, 2000));
  t.equal(`${L}: the page tile copies the EP1 link at ${sec}`, params(await copied()), { podcast: GUID, episode: EP1.guid, t: String(sec) });
  t.ok(`${L}: it flashes COPIED`, await until(`(${TILE})?.textContent.includes('COPIED')`, 2000));

  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await wait(300);
  // The player's ⋯ menu.
  await js(`document.querySelector('${MINI_BAR}').click()`);
  const MORE = `document.querySelector('button[aria-label="More actions for this episode"]')`;
  t.ok(`${L}: the player opens`, await until(`!!(${MORE}) && (${MORE}).getBoundingClientRect().width > 0`, 5000));
  // Past the slide-up, so the menu is measured (and shot) where it stays.
  await wait(800);
  const MTILE = `document.querySelector('[role="menu"] button[title^="Copy link that starts this episode at "]')`;
  await js(`(${MORE}).click()`);
  t.ok(`${L}: the ⋯ menu offers AT ${mmss}`, await until(`(() => { const b = ${MTILE}; return !!b && b.closest('[role="menu"]') !== null && /AT ${mmss}|COPIED/.test(b.textContent); })()`, 5000),
    await js(`(${MTILE})?.outerHTML.slice(0, 300) ?? 'none'`));
  const menu = await js(`(() => { const b = ${MTILE}; const m = b.closest('[role="menu"]'); const r = b.getBoundingClientRect(); const mr = m.getBoundingClientRect();
    const sh = [...m.querySelectorAll('button')].find((x) => x.title === 'Copy link to this episode');
    const s = sh && sh.getBoundingClientRect();
    return { w: r.width, h: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom, mright: mr.right, mbottom: mr.bottom, vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, shareH: s && s.height, shareW: s && s.width }; })()`);
  t.ok(`${L}: the menu tile is the size of its neighbours`, menu.shareH && Math.abs(menu.h - menu.shareH) < 1 && Math.abs(menu.w - menu.shareW) < 1, JSON.stringify(menu));
  t.ok(`${L}: the menu tile is inside the menu and the screen`, menu.right <= menu.mright + 0.5 && menu.bottom <= menu.mbottom + 0.5 && menu.right <= menu.vw && menu.bottom <= menu.vh, JSON.stringify(menu));
  t.ok(`${L}: no horizontal overflow with the menu open`, menu.sw <= menu.cw, JSON.stringify(menu));
  if (SHOTS) {
    const { result } = await send('Page.captureScreenshot', { format: 'png' });
    (await import('node:fs')).writeFileSync(`${SHOTS}/player-menu-${v.m.width}.png`, Buffer.from(result.data, 'base64'));
  }
  await js(`(${MTILE}).click()`);
  t.equal(`${L}: the menu tile copies the EP1 link at ${sec}`, params(await copied()), { podcast: GUID, episode: EP1.guid, t: String(sec) });
  const name = await js(`(${MTILE}).getAttribute('aria-label')`);
  t.equal(`${L}: its accessible name says what it copies`, name, `Copy link that starts this episode at ${mmss}`);
  await js(`document.querySelector('button[aria-label="Close fullscreen player"]')?.click()`);
  await wait(500);

  // Another episode's page: no tile, because the player's place is EP1's.
  await send('Page.navigate', { url: link(EP2) });
  await until(onEpisodePage(EP2), 20000);
  await until(`!!document.querySelector('${MINI_BAR}')`, 5000);
  await wait(1000);
  t.ok(`${L}: EP2's page offers no AT tile while EP1 is in the player`, !(await js(`!!(${TILE})`)));
}

// ---- 1–3, 5, 6: autoplay allowed ------------------------------------------------

{
  const A = await browser('sharetime-a', { autoplay: true });
  const { send, js, until } = A.page;
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  console.log('\n1. A cold visitor: the link plays the episode from that second');
  await send('Page.navigate', { url: link(EP1, 1800) });
  t.ok('the episode page opens', await until(onEpisodePage(EP1), 20000));
  t.ok('the linked episode plays', await until(`(() => { const a = document.querySelector('audio'); return a && a.src.endsWith('e2e-audio-1.wav') && !a.paused && a.currentTime > 1799; })()`, 20000), JSON.stringify(await audio(js)));
  const a1 = await audio(js);
  t.ok('…from 30:00', a1 && a1.t >= 1800 && a1.t < 1810, JSON.stringify(a1));
  t.ok('the address bar no longer carries t', !(await js('new URLSearchParams(location.search).has("t")')), await js('location.search'));

  console.log('\n2. A returning visitor: EP2 on disk, revealed paused, then a link to EP1 at 12:34');
  // Play EP2 for a moment, so `bmb:now_playing` names it, then leave.
  await send('Page.navigate', { url: link(EP2, 60) });
  await until(`(() => { const a = document.querySelector('audio'); return a && a.src.endsWith('e2e-audio-2.wav') && !a.paused; })()`, 20000);
  t.ok('bmb:now_playing names EP2', await until(`(localStorage.getItem('bmb:now_playing') ?? '').includes(${JSON.stringify(EP2.guid)})`, 5000));
  await send('Page.navigate', { url: link(EP1, 754) });
  t.ok('the linked episode (EP1) plays', await until(`(() => { const a = document.querySelector('audio'); return a && a.src.endsWith('e2e-audio-1.wav') && !a.paused && a.currentTime > 753; })()`, 20000), JSON.stringify(await audio(js)));
  const a2 = await audio(js);
  t.ok('…from 12:34', a2 && a2.src === 'e2e-audio-1.wav' && a2.t >= 754 && a2.t < 764, JSON.stringify(a2));

  console.log('\n3. Already listening: a link that resolves late never takes over sound the visitor started');
  // EP1 is on disk now (from 2). The link names EP2 and its reads are held for
  // 4 s; inside that window the visitor presses ▶ on the revealed EP1.
  holdFeedMs = 4000;
  await send('Page.navigate', { url: link(EP2, 300) });
  t.ok('EP1 is revealed in the mini-bar', await until(`document.querySelector('${MINI_BAR} button[aria-label="Play"]') !== null`, 10000), await transport(js));
  await js(`document.querySelector('${MINI_BAR} button[aria-label="Play"]').click()`);
  t.ok('EP1 plays (the visitor pressed play)', await until(`(() => { const a = document.querySelector('audio'); return a && a.src.endsWith('e2e-audio-1.wav') && !a.paused; })()`, 3000), JSON.stringify(await audio(js)));
  t.ok('the link resolves (EP2 page opens)', await until(onEpisodePage(EP2), 15000));
  await wait(1500);
  const a3 = await audio(js);
  t.ok('EP1 still plays: the link did not take over', a3 && a3.src === 'e2e-audio-1.wav' && !a3.paused, JSON.stringify(a3));
  holdFeedMs = 0;

  console.log('\n5. t past the end');
  await send('Page.navigate', { url: link(EP2, LEN + 600) });
  await wait(4000);
  const a5 = await audio(js);
  t.ok('the page stays on EP2 and nothing advanced to EP1', a5 && a5.src === 'e2e-audio-2.wav', JSON.stringify(a5));
  t.ok('the episode page is still open', await js(onEpisodePage(EP2)));

  for (const v of VIEWS) await shareTiles(A.page, v);

  console.log('\n7. Streaming sats ON: a link parks at its second and never starts the meter by itself');
  // Autoplay is ALLOWED in this browser, so a parked item here is the guard,
  // not the browser. Global switch on at 10 sats/min (`bmb:stream_on`,
  // `bmb:stream_rate`); a link names the show, so it must not start spending.
  await send('Emulation.setDeviceMetricsOverride', VIEWS[0].m);
  await send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 0 });
  await js(`localStorage.setItem('bmb:stream_on', '1'); localStorage.setItem('bmb:stream_rate', '10'); true`);
  await send('Page.navigate', { url: link(EP2, 900) });
  t.ok('EP2 is in the player', await until(`(() => { const a = document.querySelector('audio'); return !!(a && a.src.endsWith('e2e-audio-2.wav')); })()`, 20000), JSON.stringify(await audio(js)));
  await wait(3000);
  const a7 = await audio(js);
  t.ok('…paused: the link did not autoplay', a7 && a7.paused, JSON.stringify(a7));
  t.equal('the transport shows Play', await transport(js), 'Play');
  t.ok('the mini-bar shows 15:00', (await barText(js)).includes('15:00'), await barText(js));
  await js(`document.querySelector('${MINI_BAR} button[aria-label="Play"]').click()`);
  t.ok('▶ plays from 15:00', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 900 && a.currentTime < 915; })()`, 10000), JSON.stringify(await audio(js)));
  await js(`document.querySelector('${MINI_BAR} button[aria-label="Pause"]')?.click(); localStorage.removeItem('bmb:stream_on'); localStorage.removeItem('bmb:stream_rate'); true`);

  console.log('\n8. The visitor leaves the linked show while its episode loads: the link plays nothing');
  // EP2 is in the player (from 7), paused. The link names EP1; its show
  // resolves at once and its episode read is held 4 s. Inside that window the
  // visitor presses "Go to home", which clears the selection. An episode
  // paired with whatever is selected then would make ▶ pay the wrong show.
  holdEpisodeReadMs = 4000;
  await send('Page.navigate', { url: link(EP1, 600) });
  // The show resolves at once (`/api/by-guid` is not held); 1.5 s is well
  // inside the 4 s hold on the episode read.
  await wait(1500);
  t.ok('the linked show is selected (its title is on the page)', await js(`document.body.innerText.includes(${JSON.stringify(SHOW.title)})`));
  await js(`document.querySelector('[aria-label="Go to home"]').click()`);
  await wait(5500);
  const a8 = await audio(js);
  t.ok('EP1 was not put in the player', !a8 || a8.src !== 'e2e-audio-1.wav', JSON.stringify(a8));
  t.ok('…and nothing plays', !a8 || a8.paused, JSON.stringify(a8));
  holdEpisodeReadMs = 0;

  await A.close();
}

// ---- 4: autoplay blocked -----------------------------------------------------

{
  const B = await browser('sharetime-b', { autoplay: false });
  const { send, js, until } = B.page;
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  console.log('\n4. Autoplay blocked (390 phone): parked at 30:00, one tap plays from there');
  await send('Page.navigate', { url: link(EP1, 1800) });
  t.ok('the episode is in the player', await until(`(() => { const a = document.querySelector('audio'); return !!(a && a.src.endsWith('e2e-audio-1.wav')); })()`, 20000));
  t.ok('the transport shows Play (not playing over silence)', await until(`document.querySelector('${MINI_BAR} button[aria-label="Play"]') !== null`, 10000), await transport(js));
  t.ok('the mini-bar shows 30:00', (await barText(js)).includes('30:00'), await barText(js));
  const tapAt = await js(`(() => { const b = document.querySelector('${MINI_BAR} button[aria-label="Play"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [tapAt] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  t.ok('a tap plays', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused; })()`, 10000), JSON.stringify(await audio(js)));
  t.ok('…from 30:00', await until(`(() => { const a = document.querySelector('audio'); return a && a.currentTime >= 1800 && a.currentTime < 1815; })()`, 10000), JSON.stringify(await audio(js)));

  console.log('\n4b. Autoplay blocked AND a returning visitor (EP1 on disk): a link to EP2 at 10:00 parks EP2 there');
  await send('Page.navigate', { url: link(EP2, 600) });
  t.ok('EP2 is in the player, not EP1', await until(`(() => { const a = document.querySelector('audio'); return !!(a && a.src.endsWith('e2e-audio-2.wav')); })()`, 20000), JSON.stringify(await audio(js)));
  t.ok('the transport shows Play', await until(`document.querySelector('${MINI_BAR} button[aria-label="Play"]') !== null`, 10000), await transport(js));
  t.ok('the mini-bar shows 10:00', await until(`(document.querySelector('${MINI_BAR}')?.textContent ?? '').includes('10:00')`, 5000), await barText(js));
  await B.close();
}

t.ok('no page errors', pageErrors.length === 0, pageErrors.join('\n'));
if (consoleErrors.length) console.log(`\nconsole errors (not asserted):\n  ${[...new Set(consoleErrors)].join('\n  ')}`);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
