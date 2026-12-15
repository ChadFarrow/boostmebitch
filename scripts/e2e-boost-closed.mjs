// End-to-end for A CLOSED BOOST SAYING WHY, in the players.
//
// Usage:
//   npm run dev                                  # in another terminal
//   npm run e2e:boostclosed                      # headless, against :3000
//   APP_URL=http://127.0.0.1:3047 npm run e2e:boostclosed -- --headed --keep
//   SHOTS=/some/dir npm run e2e:boostclosed      # also writes screenshots
//
// THE REPORT (2026-12-07, iPhone, alpha): "why is this boost button not active?
// my wallet wasn't connected but is now." The episode was Ask the Podcast Coach
// 603, whose RSS carries no `<podcast:value>` tag at all — so BOOST was closed
// for the one reason that closes it (`boostGate`), and the only words for that
// were a `title`, which a phone never shows. A signer banner on the same screen
// made it read as a signer or wallet fault. Neither gates BOOST.
//
// What it pins, in order of what it costs when wrong:
//   1. A feed with no value block: the fullscreen BOOST is disabled AND a line
//      under it says why, ON SCREEN on a notched phone (the line sits inside the
//      BOOST line the cover measures, so the cover gives up room for it).
//   2. The mini-bar's closed bolt is not a dead control: a press opens the
//      player, where the line is — and never the BOOST modal.
//   3. The downloaded / PI-built path (no `value` key, so `pending` first) ends
//      on the same line once the item read answers, and a FAILED read says so.
//   4. The must-still-work half: a feed WITH a value block keeps an open BOOST
//      with no wallet and no signer, and while a NIP-46 signer is still
//      reconnecting — those two never gate BOOST, and the modal opens. Nothing
//      is ever sent: the run never presses Send, and no wallet is connected.
//
// Real feeds through the dev server (GET only); every enclosure is rewritten to
// a silent WAV served from inside this tab, so no episode audio is downloaded.
// The signer in 4 is a stub on a local relay that subscribes and says nothing,
// as in `e2e:bunkerrestore`; no key leaves this machine.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
// Ask the Podcast Coach: its RSS names nobody (0 value tags in 585 items on
// 2026-12-07). Podcast Index holds a block of its own for it, which this app
// does not read — boost invariant 3.
const COACH = '4272e55c-a9da-519b-b273-85e13b55e7e5';
// Bowl After Bowl: a value block on every item.
const BOWL = '2d418249-453a-5714-8abc-5b657570b641';
const HOST = 'https://boost-closed.e2e.invalid/';

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

/** Silent 8 kHz mono WAV: real audio, so the element plays. */
function wav(sec, rate = 8000) {
  const n = sec * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}
// Long enough that no scenario reaches the end and auto-advances.
const WAV = wav(600);

const { page } = await launchChrome({ name: `boostclosed-${process.env.CLAUDE_CODE_SESSION_ID ?? 'run'}`, autoplay: true });
const { send, js, until, on } = page;
const t = checker();
const exceptions = [];
on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails?.exception?.description ?? JSON.stringify(m.params.exceptionDetails));
  }
});
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.env.SHOTS, name), Buffer.from(r.result.data, 'base64'));
};

// What each scenario changes in the responses. Reset by `go()`.
let mode = {};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/feed?*', requestStage: 'Response' },
  { urlPattern: '*/api/item-value?*', requestStage: 'Request' },
  { urlPattern: `${HOST}*`, requestStage: 'Request' },
] });
const itemValueAsks = [];
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, responseStatusCode, responseHeaders } = m.params;
  const fulfill = (body, code, headers) =>
    send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: headers, body: Buffer.from(body).toString('base64') });
  try {
    if (request.url.startsWith(HOST)) {
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers?.Range ?? request.headers?.range ?? '');
      const base = [
        { name: 'content-type', value: 'audio/wav' },
        { name: 'accept-ranges', value: 'bytes' },
        { name: 'access-control-allow-origin', value: '*' },
      ];
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), WAV.length - 1) : WAV.length - 1;
        const part = WAV.subarray(start, end + 1);
        await fulfill(part, 206, [...base,
          { name: 'content-range', value: `bytes ${start}-${end}/${WAV.length}` },
          { name: 'content-length', value: String(part.length) }]);
      } else {
        await fulfill(WAV, 200, [...base, { name: 'content-length', value: String(WAV.length) }]);
      }
      return;
    }
    if (request.url.includes('/api/item-value')) {
      itemValueAsks.push(request.url);
      // Held, so the run can see the player BEFORE the read lands.
      if (mode.itemValueDelayMs) await wait(mode.itemValueDelayMs);
      if (mode.itemValueFails) {
        await fulfill(JSON.stringify({ error: 'down' }), 503, [{ name: 'content-type', value: 'application/json' }]);
      } else {
        await send('Fetch.continueRequest', { requestId });
      }
      return;
    }
    // /api/feed, at the response stage.
    const r = await send('Fetch.getResponseBody', { requestId });
    const raw = r.result.base64Encoded ? Buffer.from(r.result.body, 'base64').toString('utf8') : r.result.body;
    const data = JSON.parse(raw);
    if (Array.isArray(data.episodes)) {
      data.episodes = data.episodes.map((e, i) => {
        const out = { ...e, enclosureUrl: `${HOST}${encodeURIComponent(String(e.id))}.wav`, enclosureType: 'audio/wav', enclosureLength: WAV.length };
        delete out.alternateEnclosures;
        // A copy rebuilt from storage (a download, the queue, a playlist row)
        // carries no `value` key: `valueNotRead`, so the player asks the feed.
        if (mode.unread) delete out.value;
        if (mode.longTitle && i === 0) out.title = 'OBDM1424 - Recycled UFO Disclosure | China Nuclear War Scare | Greenland Deal | Missing 411 Cruise';
        return out;
      });
    }
    await fulfill(JSON.stringify(data), responseStatusCode,
      (responseHeaders ?? []).filter((h) => !/^content-(length|encoding)$/i.test(h.name)));
  } catch (e) {
    console.log(`  (interception of ${request.url} failed: ${e.message})`);
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
});

const phone = async (width, height, insets = { top: 59, bottom: 34 }) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  // Without the insets every phone viewport reads as fitting (docs/ui.md, "The
  // cover is capped by the height left under it").
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 0, right: 0, ...insets } });
};
const desktop = async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
};

/** A fresh page on a show, with storage as `seed` leaves it. */
async function go(guid, nextMode = {}, seed = null) {
  mode = nextMode;
  await send('Page.navigate', { url: `${APP}/privacy` });
  await wait(800);
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); ${seed ?? ''}; return 1; })()`);
  await send('Page.navigate', { url: `${APP}/?podcast=${guid}` });
  return until(`!!document.querySelector('li button[data-row-play][aria-label^="Play "]')`, 45000);
}
// The first ordinary episode: Bowl After Bowl lists its next LIVE show first,
// and a pending live item does not play.
const playFirst = async () => {
  await js(`[...document.querySelectorAll('li')]
    .find((li) => li.querySelector('button[data-row-play][aria-label^="Play "]') && !/PENDING|LIVE/.test(li.innerText))
    .querySelector('button[data-row-play][aria-label^="Play "]').click()`);
  return until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !!a && a.src.startsWith(${JSON.stringify(HOST)}) && !a.paused; })()`, 15000);
};
const MINI_BOOST = `[...document.querySelectorAll('${MINI_BAR} button.btn-bolt')].at(-1)`;
// Inside the player's own root: a show page under it renders BOOSTs too (its
// header, and every row whose payee is unread).
const FULL_ROOT = `document.querySelector('button[aria-label="Close fullscreen player"]')?.closest('.z-50')`;
const FULL_BOOST = `[...(${FULL_ROOT}?.querySelectorAll('button.btn-bolt') ?? [])].find((b) => /BOOST/.test(b.textContent))`;
const fullOpen = `(() => { const c = document.querySelector('button[aria-label="Close fullscreen player"]'); return !!c && getComputedStyle(c).visibility === 'visible' && c.getBoundingClientRect().top >= 0 && c.getBoundingClientRect().top < innerHeight; })()`;
const modalOpen = `!!document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')`;
const openFull = async () => {
  await js(`document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]').click()`);
  const ok = await until(fullOpen, 5000);
  await wait(900); // the slide-in, and the cover's one measure pass
  return ok;
};
const mini = () => js(`(() => { const b = ${MINI_BOOST}; return b ? { disabled: b.disabled, shut: b.dataset.boostShut ?? null, label: b.getAttribute('aria-label') } : null; })()`);
/** The fullscreen BOOST, its reason line, and where both sit against the visible bottom. */
const full = () => js(`(() => {
  const b = ${FULL_BOOST};
  if (!b) return null;
  const line = ${FULL_ROOT}.querySelector('[data-boost-closed]');
  let row = b.parentElement;
  while (row && !/(auto|scroll)/.test(getComputedStyle(row).overflowY)) row = row.parentElement;
  const rowR = row ? row.getBoundingClientRect() : null;
  const cover = document.querySelector('div.aspect-square[class*="max-w-[min(28rem"]');
  const bR = b.getBoundingClientRect();
  const lR = line ? line.getBoundingClientRect() : null;
  return {
    disabled: b.disabled,
    describedBy: b.getAttribute('aria-describedby'),
    lineId: line ? line.id : null,
    reason: line ? line.dataset.boostClosed : null,
    text: line ? line.textContent.trim() : null,
    boostBottom: Math.round(bR.bottom), boostRight: Math.round(bR.right),
    lineTop: lR ? Math.round(lR.top) : null, lineBottom: lR ? Math.round(lR.bottom) : null, lineRight: lR ? Math.round(lR.right) : null,
    lineAlign: line ? getComputedStyle(line).textAlign : null,
    visibleBottom: rowR ? Math.round(rowR.bottom) : innerHeight,
    scrollTop: row ? row.scrollTop : null,
    cover: cover ? Math.round(cover.getBoundingClientRect().width) : null,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
const checkLine = (label, f, reason, text) => {
  t.ok(`${label}: BOOST is disabled`, f?.disabled === true, JSON.stringify(f));
  t.equal(`${label}: the reason line says ${reason}`, f?.reason, reason);
  t.ok(`${label}: its words: "${text}"`, f?.text === text, JSON.stringify(f?.text));
  t.ok(`${label}: BOOST names the line (aria-describedby)`, !!f?.describedBy && f.describedBy === f.lineId, JSON.stringify(f));
  t.ok(`${label}: the line is under BOOST`, f && f.lineTop >= f.boostBottom - 1, JSON.stringify(f));
  t.ok(`${label}: the line is ONE line (${f && f.lineBottom - f.lineTop}px)`, f && f.lineBottom - f.lineTop <= 18, JSON.stringify(f));
  t.ok(`${label}: the line is on screen with the row unscrolled (${f?.lineBottom} <= ${f?.visibleBottom})`,
    f && f.scrollTop === 0 && f.lineBottom <= f.visibleBottom, JSON.stringify(f));
  t.ok(`${label}: no horizontal overflow`, f && !f.overflow, JSON.stringify(f));
};
const NONE = 'No value block in this feed: nobody to pay.';
const UNREAD = 'Could not read the value block. Reload.';

// ---------------------------------------------------------------------------
console.log('\n1. No value block in the feed — 390x844, notched');
// ---------------------------------------------------------------------------
await phone(390, 844);
t.ok('the show page lists its episodes', await go(COACH));
t.ok('an episode plays', await playFirst());
await wait(1500);
const m1 = await mini();
t.ok('mini-bar: the closed bolt is pressable, not disabled', m1 && m1.disabled === false && m1.shut === 'none', JSON.stringify(m1));
t.ok('mini-bar: its label still says why', /no value block/i.test(m1?.label ?? ''), JSON.stringify(m1));
await js(`${MINI_BOOST}.click()`);
t.ok('mini-bar: a press opens the player', await until(fullOpen, 5000));
t.equal('mini-bar: and never the BOOST modal', await js(modalOpen), false);
await wait(900);
const f1 = await full();
checkLine('390x844', f1, 'none', NONE);
t.equal('390x844: the line is centred under the full-width BOOST', f1?.lineAlign, 'center');
console.log(`  (cover ${f1?.cover}px, BOOST ends ${f1?.boostBottom}, line ends ${f1?.lineBottom}, visible to ${f1?.visibleBottom})`);
await shot('390-none.png');
await js(`${FULL_BOOST}.click()`);
await wait(500);
t.equal('390x844: a press on the disabled BOOST opens nothing', await js(modalOpen), false);

// ---------------------------------------------------------------------------
console.log('\n2. The same at 375x667, and with a four-line title at 390x844');
// ---------------------------------------------------------------------------
await phone(375, 667, { top: 20, bottom: 0 });
await wait(1200);
const f2 = await full();
checkLine('375x667', f2, 'none', NONE);
console.log(`  (cover ${f2?.cover}px, line ends ${f2?.lineBottom}, visible to ${f2?.visibleBottom})`);
await shot('375-none.png');
await phone(390, 844);
t.ok('long title: the show page lists its episodes', await go(COACH, { longTitle: true }));
t.ok('long title: the episode plays', await playFirst());
t.ok('long title: the player opens', await openFull());
const f3 = await full();
checkLine('390x844, 4-line title', f3, 'none', NONE);
console.log(`  (cover ${f3?.cover}px, line ends ${f3?.lineBottom}, visible to ${f3?.visibleBottom})`);
await shot('390-none-long-title.png');

// ---------------------------------------------------------------------------
console.log('\n3. A copy with its payee unread (a download): pending, then the line');
// ---------------------------------------------------------------------------
t.ok('unread rows: the show page lists its episodes', await go(COACH, { unread: true, itemValueDelayMs: 4000 }));
itemValueAsks.length = 0;
t.ok('unread rows: the episode plays', await playFirst());
t.ok('the player opens', await openFull());
const pending = await full();
t.ok('while the read is out: BOOST is disabled, no reason line, "Checking splits…" holds the row',
  pending?.disabled === true && pending.reason === null && await js(`!!${FULL_ROOT}.querySelector('[data-splits-pending]')`), JSON.stringify(pending));
t.ok('the read answers and the line appears', await until(`!!document.querySelector('[data-boost-closed="none"]')`, 20000));
await wait(700);
const f4 = await full();
// THE ONE JUMP THIS ADDS, recorded: the line arrives with the answer, and the
// cover gives up its height so BOOST and the line stay on screen.
console.log(`  (cover ${pending?.cover}px while pending, ${f4?.cover}px with the line)`);
t.ok('the cover gives up no more than one line and its gap (<= 26px)', pending && f4 && pending.cover - f4.cover <= 26, `${pending?.cover} -> ${f4?.cover}`);
checkLine('390x844, read at play time', f4, 'none', NONE);
t.ok('the item read went out', itemValueAsks.some((u) => u.includes('itemGuid=')), JSON.stringify(itemValueAsks));

console.log('\n3b. The item read FAILS');
t.ok('failing read: the show page lists its episodes', await go(COACH, { unread: true, itemValueFails: true }));
t.ok('failing read: the episode plays', await playFirst());
t.ok('failing read: the player opens', await openFull());
t.ok('failing read: the line says the read failed', await until(`!!document.querySelector('[data-boost-closed="unread"]')`, 20000));
await wait(500);
checkLine('390x844, failed read', await full(), 'unread', UNREAD);
const m3 = await mini();
t.ok('failing read: the mini-bar bolt opens the player too', m3 && m3.disabled === false && m3.shut === 'unread', JSON.stringify(m3));
await shot('390-unread.png');

// ---------------------------------------------------------------------------
console.log('\n4. Desktop, 1280x800');
// ---------------------------------------------------------------------------
await desktop();
t.ok('desktop: the show page lists its episodes', await go(COACH));
t.ok('desktop: the episode plays', await playFirst());
t.ok('desktop: the player opens', await openFull());
const f5 = await full();
checkLine('1280x800', f5, 'none', NONE);
t.equal('1280x800: the line sits right, under BOOST', f5?.lineAlign, 'right');
t.ok('1280x800: its right edge is BOOST\'s', f5 && Math.abs(f5.lineRight - f5.boostRight) <= 1, JSON.stringify(f5));
await shot('1280-none.png');

// ---------------------------------------------------------------------------
console.log('\n4b. A HISTORY row: a press that finds no payee says so in words');
// ---------------------------------------------------------------------------
await phone(390, 844);
mode = {};
// Seeded from a page that plays nothing: leaving a page that holds a player can
// write the history back over the seed.
await send('Page.navigate', { url: `${APP}/privacy` });
await wait(1200);
const histSeeded = await js(`(async () => {
  localStorage.clear();
  const d = await (await fetch('/api/feed?id=738526')).json();
  const ep = d.episodes && d.episodes[0];
  if (!ep || !d.podcast) return null;
  localStorage.setItem('bmb:play_history', JSON.stringify([{ episode: ep, podcast: d.podcast, at: Date.now() }]));
  return ep.title;
})()`);
t.ok('history: one entry seeded from the feed', typeof histSeeded === 'string', String(histSeeded));
await send('Page.navigate', { url: `${APP}/listen` });
const HIST_BOOST = `[...document.querySelectorAll('button[aria-label^="Boost "]')].find((b) => b.getAttribute('aria-label') === 'Boost ' + ${JSON.stringify(histSeeded)})`;
await until(`[...document.querySelectorAll('[role="tab"]')].some((b) => /History/.test(b.textContent))`, 20000);
// Pressed until it holds: a press before hydration is lost.
t.ok('history: the row has its BOOST', await until(`(() => {
  if (${HIST_BOOST}) return true;
  const tab = [...document.querySelectorAll('[role="tab"]')].find((b) => /History/.test(b.textContent));
  if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
  return false;
})()`, 15000),
  JSON.stringify(await js(`({ seeded: ${JSON.stringify(histSeeded)}, labels: [...document.querySelectorAll('button[aria-label^="Boost"]')].map((b) => b.getAttribute('aria-label')), tabs: [...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent), url: location.pathname })`)));
await js(`(${HIST_BOOST}).click()`);
t.ok('history: the press reads the feed and shows "No value block"',
  await until(`(() => { const s = document.querySelector('span[data-boost-closed]'); return !!s && s.textContent.trim() === 'No value block'; })()`, 20000));
t.equal('history: no BOOST modal', await js(modalOpen), false);
t.ok('history: no horizontal overflow', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
await shot('390-history-none.png');

// ---------------------------------------------------------------------------
console.log('\n5. A value block, no wallet, signed out: BOOST stays open');
// ---------------------------------------------------------------------------
await phone(390, 844);
t.ok('value show: the show page lists its episodes', await go(BOWL));
t.ok('value show: an episode plays', await playFirst());
t.ok('value show: the mini-bar BOOST is open', await until(`(() => { const b = ${MINI_BOOST}; return !!b && !b.disabled && !b.dataset.boostShut; })()`, 20000));
t.ok('value show: the player opens', await openFull());
const f6 = await full();
t.ok('value show: the fullscreen BOOST is enabled with no wallet and no signer', f6?.disabled === false, JSON.stringify(f6));
t.equal('value show: no reason line', f6?.reason, null);
t.equal('value show: BOOST names no description', f6?.describedBy, null);
await js(`${FULL_BOOST}.click()`);
t.ok('value show: BOOST opens the modal (nothing is sent)', await until(modalOpen, 5000));
await shot('390-value-no-wallet.png');

// ---------------------------------------------------------------------------
console.log('\n6. A value block while a NIP-46 signer is still reconnecting');
// ---------------------------------------------------------------------------
const PORT = await createRelay({ port: 0, log: null }).ready;
const sk = generateSecretKey();
const npub = nip19.npubEncode(getPublicKey(sk));
const bunkerSk = generateSecretKey();
const bunkerPk = getPublicKey(bunkerSk);
const clientSk = generateSecretKey();
const rpcKey = nip44.v2.utils.getConversationKey(bunkerSk, getPublicKey(clientSk));
const seen = [];
const relayWs = new WebSocket(`ws://127.0.0.1:${PORT}`);
await new Promise((r) => relayWs.addEventListener('open', r));
relayWs.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
// The signer reads every request and answers none: the reconnect hangs.
relayWs.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'bunker') return;
  try { seen.push(JSON.parse(nip44.v2.decrypt(msg[2].content, rpcKey)).method); } catch { /* not ours */ }
});
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const seed = `localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'bunker');
  localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hex(clientSk) }))})`;
t.ok('reconnecting: the show page lists its episodes', await go(BOWL, {}, seed));
t.ok('reconnecting: an episode plays', await playFirst());
t.ok('reconnecting: the player opens', await openFull());
t.ok('reconnecting: the signer notice is on screen',
  await until(`/(Reconnecting to your signer|Checking the link to your signer)/.test(document.body.innerText)`, 15000));
t.ok('reconnecting: the connect went out and got no answer', seen.includes('connect'), JSON.stringify(seen));
const f7 = await full();
t.ok('reconnecting: the fullscreen BOOST is enabled', f7?.disabled === false, JSON.stringify(f7));
t.equal('reconnecting: no reason line', f7?.reason, null);
await shot('390-value-signer-reconnecting.png');
await js(`${FULL_BOOST}.click()`);
t.ok('reconnecting: BOOST opens the modal (nothing is sent)', await until(modalOpen, 5000));
relayWs.close();

t.equal('no uncaught exceptions', exceptions, []);
console.log(t.fails ? `\n${t.fails} of ${t.count} boost-closed check(s) FAILED.` : `\nAll ${t.count} boost-closed checks passed.`);
await exit(t.fails ? 1 : 0);
