// e2e:liveurl — a live show opened from `/live` puts THAT SHOW in the address
// bar (docs/ui.md, "PLAY on a /live card opens the show").
//
// Chad, 2026-12-02, listening to MMO live: "When you bring up a live to listen
// to, instead of the URL having boostmebitch.com/live, can it have the actual
// page like the share button on the page has?" — the title on a card already
// opened the show at `/?podcast=<guid>`; ▶ PLAY and the art played it and left
// the address on `/live`, so a copy or a reload of the address lost the show.
//
// What this drives, at desktop size and at 390 px under device emulation:
//  1. The title, ▶ PLAY and the art each end on the show's own address — the
//     one `showShareUrl` builds — with the show on screen, and PLAY and the art
//     playing it. A row with no podcastGuid ends on `?feed=<id>`.
//  2. Back from the show returns to `/live` (the browser's, and ← back to
//     live, which steps back and adds no entry), and the stream keeps playing.
//  3. The fullscreen player over the show keeps the address, and back closes
//     it on the same address.
//  4. A RELOAD on the show's address with the player open brings back the show
//     AND the stream with the player open, in both orders of the two restores
//     (the show's `/api/by-guid` slow, then the item's `/api/feed` slow), and
//     closing the player leaves the show page on the same address.
//  5. A MOMENT LINK (`?podcast=&episode=&t=`) opened in the same tab within
//     the refresh window plays THAT episode at that second, not the live
//     stream the tab had: the live pick-up is for a refresh, and the link is
//     the listener starting something else. It lost the race whenever the
//     live item's feed answered first (found by e2e:music-hold, 2026-12-10).
//
// Fixtures for every `/api/*` request and the audio, and no relay: nothing
// leaves this machine and nothing pays (the shows carry no value block).
//
// Usage: npx next dev -p 3061 ; npm run e2e:liveurl -- [http://127.0.0.1:3061]
import { checker, wait, exit, launchChrome, requireApp, MINI_BAR } from './cdp.mjs';

const APP = process.argv.slice(2).find((a) => /^https?:\/\//.test(a)) ?? 'http://127.0.0.1:3061';
const c = checker();

const GUID_A = '31740861-81e8-5dda-8801-a2abb2634271'; // MMO's own guid, from Chad's link
const GUID_B = 'b1e2e2e0-0000-4000-8000-00000000000b';
const FEED_A = 910801;
const FEED_B = 910802;
const FEED_C = 910803; // a row Podcast Index gave no podcastGuid
const FEED_D = 910804; // an ordinary show, never live
const GUID_D = 'b1e2e2e0-0000-4000-8000-00000000000d';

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

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npx next dev -p 3061\`.`);

const AUDIO = silentWav(600);
const now = Math.floor(Date.now() / 1000);
const show = (feedId, podcastGuid, feedTitle) => ({
  guid: `liveurl-e2e-${feedId}`, title: `${feedTitle} live now`, description: `The ${feedTitle} broadcast.`,
  enclosureUrl: `${APP}/api/e2e-audio.wav?f=${feedId}`, enclosureType: 'audio/wav', liveStatus: 'live',
  liveStartTime: now - 600, value: null, feedId, feedTitle, feedUrl: `https://feeds.example.invalid/${feedId}.xml`,
  podcastGuid, verified: true,
});
const LIVE = [
  show(FEED_A, GUID_A, 'E2E Alpha Live'),
  show(FEED_B, GUID_B, 'E2E Bravo Live'),
  { ...show(FEED_C, undefined, 'E2E Charlie Live'), verified: false },
];
// Section 5's episode: an ordinary item with a file, never live.
const EP_D = {
  guid: 'liveurl-e2e-ep-d', title: 'E2E Delta episode one', description: 'An ordinary episode.',
  enclosureUrl: `${APP}/api/e2e-audio.wav?f=${FEED_D}`, enclosureType: 'audio/wav', duration: 600,
  datePublished: now - 86400, value: null, feedId: FEED_D, feedTitle: 'E2E Delta',
  feedUrl: `https://feeds.example.invalid/${FEED_D}.xml`, podcastGuid: GUID_D,
};
const podcastOf = (item) => ({
  id: item.feedId, title: item.feedTitle, url: item.feedUrl, podcastGuid: item.podcastGuid,
  author: 'E2E', image: '', artwork: '', description: '', medium: 'podcast',
});

/** Per-path answer delays in ms, set by the reload sections. */
const delays = {};

const browser = await launchChrome({ name: 'liveurl', autoplay: true, args: ['--disable-gpu'] });
// `let`: each run gets a FRESH TAB. sessionStorage is per tab, and a run that
// left a stream playing would otherwise come back on the next run's first load
// (`bmb:live_refresh`, docs/ui.md "A refresh picks a live stream back up").
let tab = browser.page;
let { send, js, until } = tab;
try {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
  const answer = (u) => {
    if (u.pathname === '/api/live-shows') return { items: LIVE, unverifiedFeeds: 0, truncated: false };
    if (u.pathname === '/api/feed') {
      const item = [...LIVE, EP_D].find((x) => x.feedId === Number(u.searchParams.get('id')));
      return item ? { podcast: podcastOf(item), episodes: [item] } : {};
    }
    if (u.pathname === '/api/by-guid') {
      const item = [...LIVE, EP_D].find((x) => x.podcastGuid && x.podcastGuid === u.searchParams.get('guid'));
      return item ? { podcast: podcastOf(item) } : {};
    }
    if (u.pathname === '/api/live-status') {
      const item = LIVE.find((x) => x.feedId === Number(u.searchParams.get('id')));
      return { ok: true, items: item ? [{ guid: item.guid, status: 'live', startTime: item.liveStartTime }] : [] };
    }
    return {};
  };
  const setupTab = async (t) => {
    await t.send('Network.enable');
    // No public relay: the /live page's Nostr half and the show page's notes
    // would otherwise reach the internet.
    await t.send('Network.setBlockedURLs', { urls: ['wss://*'] });
    await t.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
    t.on(async (m) => {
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
          await t.send('Fetch.fulfillRequest', {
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
        if (delays[u.pathname]) await wait(delays[u.pathname]);
        await t.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: 'no-store' }],
          body: b64(answer(u)),
        });
      } catch { /* the page navigated away under a paused request */ }
    });
    await t.send('Page.enable');
    await t.send('Runtime.enable');
  };
  await setupTab(tab);

  const loc = () => js('location.pathname + location.search');
  // The Navigation API, because `history.length` cannot tell a push from a
  // replace once a back has left a forward entry: [index, entries].
  const histAt = () => js('JSON.stringify([navigation.currentEntry.index, navigation.entries().length])').then(JSON.parse);
  const miniHas = (title) => `!!document.querySelector(${JSON.stringify(MINI_BAR)})?.textContent.includes(${JSON.stringify(title)})`;
  const audioPlaying = `[...document.querySelectorAll('audio,video')].some((m) => !m.paused && m.currentSrc.includes('e2e-audio'))`;
  const playerUp = `(() => { const x = document.querySelector('[aria-label="Close fullscreen player"]'); return !!x && getComputedStyle(x).visibility !== 'hidden'; })()`;
  // The show page: its header names the show and its back control names /live.
  const onShow = (feedTitle) => `(location.pathname === '/'
    && [...document.querySelectorAll('main h2')].some((h) => h.textContent.includes(${JSON.stringify(feedTitle)}) && h.getBoundingClientRect().width > 0)
    && [...document.querySelectorAll('main a')].some((a) => a.textContent.includes('back to live')))`;
  const onLive = `location.pathname === '/live' && document.body.innerText.includes('E2E Bravo Live')`;
  // A control inside the card (`<article>`) of `feedTitle`.
  const pressInCard = (feedTitle, pick) => js(`(() => {
    const card = [...document.querySelectorAll('main article')].find((a) => a.textContent.includes(${JSON.stringify(feedTitle)}));
    const play = card && [...card.querySelectorAll('button')].find((x) => /PLAY/.test(x.textContent));
    const target = play && (${pick})(card, play);
    if (!target) return false;
    target.click();
    return true;
  })()`);
  const PLAY = '(card, play) => play';
  const TITLE = '(card) => [...card.querySelectorAll("button")].find((x) => x.title?.startsWith("Open "))';
  const ART = '(card) => card.querySelector("button[aria-label^=\\"Play \\"]")';
  const toLive = async () => {
    await send('Page.navigate', { url: `${APP}/live` });
    return until(onLive, 30000);
  };

  async function run(label) {
    console.log(`\n${label}`);
    c.ok('/live lists the fixture shows', await toLive());

    // ── 1. The three ways onto a show ──
    c.ok('the title of a card is there to press', await pressInCard('E2E Alpha Live', TITLE));
    c.ok('the title opens the show page', await until(onShow('E2E Alpha Live'), 15000));
    c.equal('…on the show\'s own address', await loc(), `/?podcast=${GUID_A}`);
    c.ok('…and plays nothing', !(await js(audioPlaying)));
    await js('history.back()');
    c.ok('back → /live', await until(onLive, 10000));

    const [before] = await histAt();
    c.ok('▶ PLAY on a card is there to press', await pressInCard('E2E Alpha Live', PLAY));
    c.ok('▶ PLAY opens the show page', await until(onShow('E2E Alpha Live'), 15000), await loc());
    c.equal('…on the show\'s own address, the one SHARE copies', await loc(), `/?podcast=${GUID_A}`);
    c.ok('…and the stream plays', await until(`${miniHas('E2E Alpha Live live now')} && ${audioPlaying}`, 15000));
    c.equal('…one history entry for it, on top', await histAt(), [before + 1, before + 2]);
    await js('history.back()');
    c.ok('back → /live', await until(onLive, 10000));
    c.ok('…and the stream keeps playing', await until(`${miniHas('E2E Alpha Live live now')} && ${audioPlaying}`, 5000));

    c.ok('the art of a card is a control', await pressInCard('E2E Bravo Live', ART));
    c.ok('the art opens the show page', await until(onShow('E2E Bravo Live'), 15000), await loc());
    c.equal('…on the show\'s own address', await loc(), `/?podcast=${GUID_B}`);
    c.ok('…and plays that stream', await until(`${miniHas('E2E Bravo Live live now')} && ${audioPlaying}`, 15000));
    const [atShow] = await histAt();
    c.ok('← back to live is there to press', await js(`(() => { const a = [...document.querySelectorAll('main a')].find((x) => x.textContent.includes('back to live')); a?.click(); return !!a; })()`));
    c.ok('← back to live → /live', await until(onLive, 10000));
    c.equal('…by a step back, not a new entry', (await histAt())[0], atShow - 1);
    c.ok('…and the stream keeps playing', await until(`${miniHas('E2E Bravo Live live now')} && ${audioPlaying}`, 5000));

    c.ok('▶ PLAY on a row with no podcastGuid', await pressInCard('E2E Charlie Live', PLAY));
    c.ok('…opens the show page', await until(onShow('E2E Charlie Live'), 15000), await loc());
    c.equal('…on its ?feed= address', await loc(), `/?feed=${FEED_C}`);
    await js('history.back()');
    c.ok('back → /live', await until(onLive, 10000));

    // ── 2. The fullscreen player over the show ──
    c.ok('▶ PLAY on Alpha again', await pressInCard('E2E Alpha Live', PLAY));
    c.ok('…opens the show page', await until(onShow('E2E Alpha Live'), 15000));
    await until(`${miniHas('E2E Alpha Live live now')} && ${audioPlaying}`, 15000);
    await js(`document.querySelector(${JSON.stringify(MINI_BAR)}).click()`);
    c.ok('the mini-bar opens the fullscreen player', await until(playerUp, 10000));
    c.equal('…and the address stays the show\'s', await loc(), `/?podcast=${GUID_A}`);
    await js('history.back()');
    c.ok('back closes the player', await until(`!${playerUp}`, 5000));
    c.ok('…on the show page, same address', await until(onShow('E2E Alpha Live'), 5000) && (await loc()) === `/?podcast=${GUID_A}`);

    // ── 3. A reload on the show's address, the player open ──
    for (const [slow, why] of [['/api/by-guid', 'the show resolves last'], ['/api/feed', 'the stream resolves last']]) {
      await js(`document.querySelector(${JSON.stringify(MINI_BAR)}).click()`);
      await until(playerUp, 10000);
      await until(audioPlaying, 10000);
      delays[slow] = 2500;
      await send('Page.reload');
      c.ok(`reload (${why}): the player opens again`, await until(playerUp, 30000));
      c.ok('…with the stream playing', await until(`${miniHas('E2E Alpha Live live now')} && ${audioPlaying}`, 20000));
      await wait(3000); // past the slow answer
      c.equal('…and the address is still the show\'s', await loc(), `/?podcast=${GUID_A}`);
      delete delays[slow];
      await js('document.querySelector(\'[aria-label="Close fullscreen player"]\').click()');
      c.ok('…closing the player shows the show page', await until(`!${playerUp} && ${onShowAfterReload('E2E Alpha Live')}`, 10000), await loc());
      c.equal('…on the same address', await loc(), `/?podcast=${GUID_A}`);
    }

    // ── 5. A moment link in the same tab, inside the refresh window ──
    // Alpha still plays, so leaving the page saves it for a refresh. The link's
    // show resolves slowly, so the live item's feed answers first: the order
    // in which the live stream used to win.
    await until(audioPlaying, 10000);
    delays['/api/by-guid'] = 2500;
    await send('Page.navigate', { url: `${APP}/?podcast=${GUID_D}&episode=${encodeURIComponent(EP_D.guid)}&t=30` });
    const onMoment = `(${miniHas(EP_D.title)} && [...document.querySelectorAll('audio')].some((m) => m.currentSrc.includes('f=${FEED_D}') && m.currentTime >= 29))`;
    // The phone tab can come back PARKED: the episode in the player at its
    // second and paused, the element not yet seeked (a paused element is never
    // seeked, #636). ▶ then plays it from there, as e2e:music-hold's `open()`
    // does. What must never be in the player is the live stream.
    const parked = `(${miniHas(EP_D.title)} && [...document.querySelectorAll('audio')].some((m) => m.currentSrc.includes('f=${FEED_D}') && m.paused && m.readyState >= 2))`;
    if (!await until(onMoment, 8000) && await js(parked)) {
      await js(`document.querySelector(${JSON.stringify(MINI_BAR)} + ' button[aria-label="Play"]')?.click()`);
    }
    c.ok('a moment link opened after a live stream plays its own episode at its second', await until(onMoment, 30000),
      await js(`JSON.stringify({ bar: document.querySelector(${JSON.stringify(MINI_BAR)})?.textContent.slice(0, 80), media: [...document.querySelectorAll('audio,video')].map((m) => ({ tag: m.tagName, src: m.currentSrc, t: Math.round(m.currentTime), paused: m.paused, rs: m.readyState })) })`));
    await wait(3500); // past the slow answer
    c.ok('…and the live stream never takes it back', await js(`${onMoment} && !${miniHas('live now')}`));
    delete delays['/api/by-guid'];
  }

  // After a reload `showOrigin` is gone (the store is in memory), so the back
  // control is the plain one: the show header alone says which page this is.
  function onShowAfterReload(feedTitle) {
    return `(location.pathname === '/' && [...document.querySelectorAll('main h2')].some((h) => h.textContent.includes(${JSON.stringify(feedTitle)}) && h.getBoundingClientRect().width > 0))`;
  }

  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await run('Desktop, 1280 x 900');

  const old = tab;
  tab = await browser.openTab();
  ({ send, js, until } = tab);
  await setupTab(tab);
  await old.close();
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await run('Phone, 390 x 844 (device emulation)');
  c.ok('390 px: the show page has no sideways scroll', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
} catch (e) {
  c.ok(`the run finished (${e.message})`, false);
} finally {
  await browser.close();
}
console.log(`\n${c.count - c.fails}/${c.count} passed`);
await exit(c.fails ? 1 : 0);
