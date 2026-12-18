// `"toc": false` in a chapters file: a chapter that changes only the PICTURE.
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:picturechapters
//   APP_URL=http://127.0.0.1:3019 npm run e2e:picturechapters -- --headed --keep
//   ONLY=desktop|phone|download                   # one part; the three are independent,
//                                                 # so three processes can run at once
//
// THE FAULT (Chad, 2026-12-18, candr 018 "slapps"): the app dropped `toc`, so
// all 33 entries of that file were chapters, 17 of them picture-only, and
// "Boostagrams" was listed four times.
//
// `check:chapters` pins the pure rule against that file. What it cannot see is
// the wiring, which is this script: the episode page and the player fetch the
// file separately, and the tab's count, the rows, the ticks, the hover tip, the
// chapter line, ⏮/⏭, the two covers and the lock screen each read it on their
// own. One reader left on the full list is a wrong chapter with no error.
//
// Everything the page asks for is answered here; nothing reaches Podcast Index.
// The last section downloads an episode (a 120 s silent WAV) and takes the
// network's chapters answer away, so the STORED copy is the one that is read.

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
const AUDIO = silentWav(120);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const GUID = 'c0de5000-0000-4000-8000-0000000c4a91';
const ID = 900795;
const IMG = (name) => `https://img.example.invalid/${name}.png`;
const N = (startTime, title, img, url) => ({ startTime, title, img: img ? IMG(img) : '', url: url ?? '' });
const P = (startTime, title, img, url) => ({ ...N(startTime, title, img, url), toc: false });
const FILES = {
  // The shapes of 018: a picture-only chapter that repeats a title, one 2 s
  // after a normal one, one with no picture of its own.
  mixed: [
    N(0, 'Opening', 'opening'),
    P(10, 'Hidden link', 'hidden10', 'https://hidden.example.invalid/'),
    N(40, 'Bare chapter'),
    P(42, 'Two seconds later', 'hidden42'),
    P(60, 'Opening', ''),
    N(80, 'Closing', 'closing'),
    P(100, 'Closing', 'hidden100'),
  ],
  early: [P(0, 'Cover card', 'hidden0'), N(30, 'First', 'first'), N(60, 'Second', 'second')],
  allhidden: [P(0, 'One', 'hiddenA'), P(60, 'Two', 'hiddenB')],
  notoc: [N(0, 'Alpha', 'alpha'), N(40, 'Beta'), N(80, 'Gamma', 'gamma')],
};
const SHOW = {
  id: ID, podcastGuid: GUID, title: 'E2E Picture Chapter Show', author: 'e2e', medium: 'podcast',
  image: IMG('show'), artwork: IMG('show'), url: 'https://feeds.example.invalid/picturechapters.xml',
};
const EPISODES = Object.keys(FILES).map((k, i) => ({
  id: 8930 + i, guid: `c0de5000-0000-4000-8000-00000000010${i}`, podcastGuid: GUID, feedId: ID,
  title: `Episode ${k}`, description: 'What this one is about.', image: IMG('ep'), enclosureUrl: `${APP}/api/e2e-audio.wav?e=${k}`, enclosureType: 'audio/wav',
  duration: 120, chaptersUrl: `https://chapters.example.invalid/${k}.json`, datePublished: 1763800000 - i,
}));
const ep = (k) => EPISODES.find((e) => e.title === `Episode ${k}`);

const { page } = await launchChrome({ name: 'picturechapters', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const t = checker();
const ONLY = process.env.ONLY;
const pageErrors = [];
let chaptersDown = false;
let refused = 0;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
function answer(u) {
  if (u.pathname === '/api/by-guid') return { podcast: SHOW };
  if (u.pathname === '/api/feed') return { podcast: SHOW, episodes: EPISODES };
  if (u.pathname === '/api/episode-by-guid') return { episode: EPISODES.find((e) => e.guid === u.searchParams.get('episodeguid')) ?? EPISODES[0] };
  if (u.pathname === '/api/chapters') {
    const k = /\/(\w+)\.json$/.exec(u.searchParams.get('url') ?? '')?.[1];
    return { version: '1.2.0', chapters: FILES[k] ?? [] };
  }
  if (u.pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return {};
}
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/*', requestStage: 'Request' },
  { urlPattern: '*img.example.invalid*', requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.hostname === 'img.example.invalid' || u.pathname === '/api/art') {
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/png' }], body: PNG });
      return;
    }
    if (u.pathname === '/api/chapters' && chaptersDown) {
      refused++;
      await send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' });
      return;
    }
    if (u.pathname === '/api/e2e-audio.wav') {
      const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
      const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
      const start = mm ? Number(mm[1]) : 0;
      const end = mm && mm[2] ? Math.min(Number(mm[2]), AUDIO.length - 1) : AUDIO.length - 1;
      const body = AUDIO.subarray(start, end + 1);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: mm ? 206 : 200,
        responseHeaders: [
          { name: 'content-type', value: 'audio/wav' },
          { name: 'accept-ranges', value: 'bytes' },
          { name: 'content-length', value: String(body.length) },
          ...(mm ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
        ],
        body: body.toString('base64'),
      });
      return;
    }
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      // The browser's own HTTP cache must not answer for the stored copy below.
      responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: 'no-store' }],
      body: b64(answer(u)),
    });
  } catch {
    // The page navigated away under a paused request.
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });

// ---- helpers ---------------------------------------------------------------

const FULL = '[data-fullscreen-player]';
const MEDIA = `document.querySelector('audio')`;
/** The now-playing seek bar's value: where the player IS, also while paused. */
const place = () => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); return i ? Math.round(Number(i.value)) : null; })()`);
/** Move the seek bar, as a drag does. */
const seek = async (s) => {
  await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${s}');
    i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await until(`Math.abs(Number(document.querySelector('${MINI_BAR} input[type="range"]').value) - ${s}) <= 1`, 5000);
};
/** The name of the picture an <img> holds, whether it is proxied or raw. */
const NAME = `(s) => (/img\\.example\\.invalid\\/(\\w+)\\.png/.exec(decodeURIComponent(s || '')) || [])[1] ?? null`;
const coverOf = (scope) => `(() => { const i = document.querySelector('${scope} img'); return i ? (${NAME})(i.currentSrc || i.src) : null; })()`;
const MINI_COVER = coverOf(MINI_BAR);
/** The big cover is the only square picture over 200px in the pane. */
const FULL_COVER = `(() => { const i = [...document.querySelectorAll('${FULL} img')].find((x) => x.getBoundingClientRect().width > 150); return i ? (${NAME})(i.currentSrc || i.src) : null; })()`;
/** The chapter line of a surface: its text, or null with none. */
const lineOf = (scope) => js(`(() => { const e = document.querySelector('${scope} .text-bolt\\\\/90 span.truncate[title]'); return e ? e.textContent : null; })()`);
const hrefOf = (scope) => js(`document.querySelector('${scope} .text-bolt\\\\/90 a')?.getAttribute('href') ?? null`);
const ticks = (scope) => js(`document.querySelectorAll('${scope} span.w-px').length`);
const tabs = (full) => js(`[...document.querySelectorAll('[role=tab]')].filter((b) => !!b.closest('${FULL}') === ${full}).map((b) => b.textContent.trim().replace(/\\s+/g, ' ').toUpperCase()).filter((x) => /CHAPTERS|TRACKS/.test(x))`);
/** The titles of the chapter rows of the page, or of the fullscreen player. */
const rows = (full) => js(`[...document.querySelectorAll('ul li')].filter((li) => li.querySelector('button[title^="Jump to"]') && !!li.closest('${FULL}') === ${full}).map((li) => li.querySelector('button[title^="Jump to"] .sr-only').textContent)`);
const openTab = (full) => js(`(() => { const b = [...document.querySelectorAll('[role=tab]')].find((b) => !!b.closest('${FULL}') === ${full} && /^chapters/i.test(b.textContent.trim())); b && b.click(); return !!b; })()`);
const press = (scope, label) => js(`(() => { const b = [...document.querySelectorAll('${scope} button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
const hasButton = (scope, label) => js(`[...document.querySelectorAll('${scope} button')].some((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)})`);
const pause = async () => {
  await js(`(() => { const b = document.querySelector('${MINI_BAR} button[aria-label="Pause"]'); b && b.click(); return 1; })()`);
  await until(`${MEDIA}.paused`, 5000);
};
const cover = async (label, expr, want) => t.ok(`${label}: ${want}`, await until(`${expr} === ${JSON.stringify(want)}`, 6000), `shows ${await js(expr)}`);

/** Open the fullscreen player; its content mounts with the first open. */
async function openFull() {
  await js(`document.querySelector('${MINI_BAR}').click()`);
  await until(`(() => { const i = document.querySelector('${FULL} input[type="range"]'); if (!i) return false; const b = i.getBoundingClientRect(); return b.width > 0 && b.top >= 0 && b.top < innerHeight; })()`, 8000);
  await wait(600);
}

async function play(k) {
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}&episode=${ep(k).guid}` });
  const btn = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
  t.ok(`${k}: the episode page opens`, await until(`document.body.textContent.includes('Episode ${k}') && !!${btn}`, 30000));
  // Play the row's own button even when a reload put another episode in the player.
  await js(`${btn}.click()`);
  t.ok(`${k}: it plays`, await until(`(() => { const a = ${MEDIA}; return !!a && !a.paused && a.currentTime > 0.1; })()`, 15000));
  await pause();
  await wait(300);
}

// ---- the checks ------------------------------------------------------------

const VIEWS = [
  { label: '1280px', m: { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, touch: false },
  { label: '390px phone', m: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, touch: true },
];
const LISTED = ['Opening', 'Bare chapter', 'Closing'];

for (const v of VIEWS) {
  if (ONLY && ONLY !== (v.touch ? 'phone' : 'desktop')) continue;
  const L = v.label;
  console.log(`\n== ${L}`);
  await send('Emulation.setDeviceMetricsOverride', v.m);
  await send('Emulation.setTouchEmulationEnabled', { enabled: v.touch, maxTouchPoints: v.touch ? 5 : 0 });

  console.log('1. Three normal chapters and four picture-only ones');
  await play('mixed');
  t.equal(`${L}: the page's tab counts the three`, await tabs(false), ['CHAPTERS 3']);
  await openTab(false);
  await until(`[...document.querySelectorAll('button[title^="Jump to"]')].length > 0`, 5000);
  t.equal(`${L}: …and lists them`, await rows(false), LISTED);
  t.equal(`${L}: …with a share link on each`, await js(`[...document.querySelectorAll('button[title^="Copy link to this chapter"]')].filter((b) => !b.closest('${FULL}')).map((b) => b.title.replace(/^.* at /, ''))`), ['0:00', '0:40', '1:20']);
  // 0:00 gets no tick, on any file.
  t.equal(`${L}: two ticks on the mini-bar's seek bar`, await ticks(MINI_BAR), 2);

  // [second, picture, chapter line]
  const STOPS = [
    [5, 'opening', '0:00–0:40 Opening'],
    [15, 'hidden10', '0:00–0:40 Opening'],
    [41, 'ep', '0:40–1:20 Bare chapter'],
    [43, 'hidden42', '0:40–1:20 Bare chapter'],
    // Its own picture is empty, and so is the chapter's it sits in.
    [65, 'ep', '0:40–1:20 Bare chapter'],
    [85, 'closing', '1:20–2:00 Closing'],
    [105, 'hidden100', '1:20–2:00 Closing'],
  ];
  for (const [s, picture, line] of STOPS) {
    await seek(s);
    await cover(`${L}: at ${s}s the mini-bar's picture is`, MINI_COVER, picture);
    t.equal(`${L}: …and its chapter line reads`, await lineOf(MINI_BAR), line);
    t.equal(`${L}: …with no link of a picture-only chapter`, await hrefOf(MINI_BAR), null);
  }

  console.log('2. ⏮ and ⏭ step over the picture-only chapters');
  await seek(1);
  await press(MINI_BAR, 'Next chapter');
  t.ok(`${L}: ⏭ from 0:01 goes to 0:40, not 0:10`, await until(`Math.round(Number(document.querySelector('${MINI_BAR} input[type="range"]').value)) === 40`, 4000), `at ${await place()}`);
  await press(MINI_BAR, 'Next chapter');
  t.ok(`${L}: ⏭ again goes to 1:20`, await until(`Math.round(Number(document.querySelector('${MINI_BAR} input[type="range"]').value)) === 80`, 4000), `at ${await place()}`);
  await press(MINI_BAR, 'Previous chapter');
  t.ok(`${L}: ⏮ goes back to 0:40, not 1:00`, await until(`Math.round(Number(document.querySelector('${MINI_BAR} input[type="range"]').value)) === 40`, 4000), `at ${await place()}`);
  await seek(70);
  await press(MINI_BAR, 'Previous chapter');
  t.ok(`${L}: ⏮ at 1:10 restarts the chapter at 0:40`, await until(`Math.round(Number(document.querySelector('${MINI_BAR} input[type="range"]').value)) === 40`, 4000), `at ${await place()}`);

  if (!v.touch) {
    console.log('3. The hover tip names the normal chapter');
    const b = await js(`(() => { const r = document.querySelector('${MINI_BAR} input[type="range"]').getBoundingClientRect(); return { x: r.left, w: r.width, y: r.top + r.height / 2 }; })()`);
    const at = async (s) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x + 6 + (b.w - 12) * (s / 120), y: b.y });
      await wait(200);
      return js(`([...document.querySelectorAll('${MINI_BAR} span.bottom-full')].find((e) => !e.hidden)?.textContent ?? '').replace(/^.* · /, '')`);
    };
    t.equal(`${L}: at 0:20 (picture-only) it says`, await at(20), 'Opening');
    t.equal(`${L}: at 0:50 (picture-only) it says`, await at(50), 'Bare chapter');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  }

  console.log('4. The fullscreen player');
  await seek(15);
  await openFull();
  await cover(`${L}: the big cover at 15s is`, FULL_COVER, 'hidden10');
  t.equal(`${L}: …its chapter line reads`, await lineOf(FULL), '0:00–0:40 Opening');
  t.equal(`${L}: …with no link of a picture-only chapter`, await hrefOf(FULL), null);
  t.equal(`${L}: …and its seek bar has two ticks`, await ticks(FULL), 2);
  t.equal(`${L}: its tab counts the three`, await tabs(true), ['CHAPTERS 3']);
  await openTab(true);
  await wait(400);
  t.equal(`${L}: …and lists them`, await rows(true), LISTED);
  await press(FULL, 'Next chapter');
  await cover(`${L}: ⏭ goes to 0:40, and the big cover is`, FULL_COVER, 'ep');
  t.equal(`${L}: …at 0:40`, await place(), 40);

  console.log('5. The lock screen follows the picture');
  await seek(15);
  await js(`document.querySelector('${FULL} button[aria-label="Play"]')?.click()`);
  const LOCK = `(${NAME})(navigator.mediaSession.metadata?.artwork?.[0]?.src)`;
  t.ok(`${L}: its artwork becomes the picture-only chapter's`, await until(`${LOCK} === 'hidden10'`, 12000), `shows ${await js(LOCK)}`);
  await pause();

  console.log('6. A picture-only chapter at 0:00, before the first normal one');
  await play('early');
  await seek(5);
  t.equal(`${L}: the tab counts two`, await tabs(false), ['CHAPTERS 2']);
  await cover(`${L}: at 5s the picture is`, MINI_COVER, 'hidden0');
  t.equal(`${L}: …and no chapter is named`, await lineOf(MINI_BAR), null);
  await press(MINI_BAR, 'Next chapter');
  t.ok(`${L}: ⏭ goes to the first normal chapter`, await until(`Math.round(Number(document.querySelector('${MINI_BAR} input[type="range"]').value)) === 30`, 4000), `at ${await place()}`);
  await cover(`${L}: …and its picture shows`, MINI_COVER, 'first');

  console.log('7. Every chapter is picture-only');
  await play('allhidden');
  await seek(5);
  await cover(`${L}: the file was read: at 5s the picture is`, MINI_COVER, 'hiddenA');
  await openFull();
  t.equal(`${L}: no Chapters tab on the page or in the player`, [await tabs(false), await tabs(true)], [[], []]);
  t.equal(`${L}: …and no rows`, [await rows(false), await rows(true)], [[], []]);
  t.ok(`${L}: …and nothing still says it is loading`, !(await js(`/Loading chapters/.test(document.body.textContent)`)));
  t.equal(`${L}: …and no ticks`, [await ticks(MINI_BAR), await ticks(FULL)], [0, 0]);
  t.equal(`${L}: ⏮/⏭ are episode buttons again, in both players`,
    [await hasButton(MINI_BAR, 'Next chapter'), await hasButton(MINI_BAR, 'Previous chapter'), await hasButton(FULL, 'Next chapter'), await hasButton(MINI_BAR, 'Next track')],
    [false, false, false, true]);
  await seek(70);
  await cover(`${L}: …and the second picture shows at 70s`, MINI_COVER, 'hiddenB');
  await cover(`${L}: …on the big cover too`, FULL_COVER, 'hiddenB');

  console.log('8. A file with no toc is as it was');
  await play('notoc');
  t.equal(`${L}: the tab counts three`, await tabs(false), ['CHAPTERS 3']);
  await openTab(false);
  await wait(300);
  t.equal(`${L}: …and lists them`, await rows(false), ['Alpha', 'Beta', 'Gamma']);
  t.equal(`${L}: …with two ticks`, await ticks(MINI_BAR), 2);
  for (const [s, picture, line] of [[5, 'alpha', '0:00–0:40 Alpha'], [45, 'ep', '0:40–1:20 Beta'], [85, 'gamma', '1:20–2:00 Gamma']]) {
    await seek(s);
    await cover(`${L}: at ${s}s the picture is`, MINI_COVER, picture);
    t.equal(`${L}: …and the line reads`, await lineOf(MINI_BAR), line);
  }
}

if (!ONLY || ONLY === 'download') {
  console.log('\n== A downloaded episode, with no answer from the network for its chapters');
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}&episode=${ep('mixed').guid}` });
  const DL = `[...document.querySelectorAll('button')].find((b) => /^Download /.test(b.getAttribute('aria-label') || '') && b.getBoundingClientRect().width > 0)`;
  if (!(await until(`!!${DL}`, 8000))) {
    // DOWNLOAD is a tile of the page's ⋯ menu.
    await js(`(() => { const b = [...document.querySelectorAll('main button[aria-haspopup="menu"], button[aria-haspopup="menu"]')].find((x) => /more|option/i.test(x.getAttribute('aria-label') || '') && x.getBoundingClientRect().width > 0); b && b.click(); return !!b; })()`);
    await until(`!!${DL}`, 5000);
  }
  t.ok('DOWNLOAD is offered', await js(`(() => { const b = ${DL}; if (!b) return false; b.click(); return true; })()`),
    await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].map((b) => b.getAttribute('aria-label')).join(' | ')`));
  const stored = `(async () => { for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) if (/\\/api\\/chapters\\?/.test(r.url)) return true; return false; })()`;
  let have = false;
  for (let i = 0; i < 60 && !have; i++) { have = await js(stored); if (!have) await wait(500); }
  t.ok('the download stored the chapters file', have);
  chaptersDown = true;
  await play('mixed');
  t.ok('the network refused the chapters', refused > 0, `refused ${refused}`);
  t.equal('the stored copy still lists the three', await tabs(false), ['CHAPTERS 3']);
  await seek(15);
  await cover('…and the picture-only chapter at 15s still shows', MINI_COVER, 'hidden10');
}

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
