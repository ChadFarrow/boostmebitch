// e2e for the clip page's words and hearts (components/clips/clip-view.tsx), in a real
// browser at 390 x 844 under CDP device emulation (mobile: true) and at 1280 x 800.
// docs/ui.md, "Clips".
//
// ASKED FOR (Chad, 2026-12-17): "can it follow the transcript when it plays?", the words
// were one block cut at 2,000 characters mid-word ("...as it t"), and "Can we also have a
// way to favorite the episode and/or show the clip is from?" — "but also keep them simple".
//
// Needs a dev server with the clips switch and a LOCAL Postgres (it saves one clip):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres NEXT_PUBLIC_CLIPS=on \
//   npm run dev -- -p 3143
//   APP_URL=http://localhost:3143 npm run e2e:clippage
// It refuses a non-local APP_URL (scripts/local-target.mjs). It needs the network: the page
// reads the episode from Podcast Index, its transcript, and plays its audio (muted Chrome).
// The clip is a copy of alpha's taiv5hbhec (We Get To Do This, 1:11:41-1:14:47, 186 s of a
// fast talker, past 2,000 characters), saved with a throwaway key and deleted at the end.
//
// NOTHING REACHES A PUBLIC RELAY: every relay socket the page opens goes to a relay on this
// machine (section 3) or to a closed local port (sections 1-2).
//
// WHAT IT PINS:
//   1. The words (390 and 1280): lines, not a block; no search box; the WHOLE range (more
//      than 2,000 characters, so no cut); the box scrolls, the page does not grow past it.
//      ▶ PLAY CLIP: one line is `aria-current`, it moves on as the clip plays, it stays inside
//      the box, and the page's own scroll does not move. No sideways scroll.
//   2. The hearts, signed out (390): ♡ EPISODE and ♡ SHOW in the header, under the names they
//      save and above the button row (Chad: "the favorites need to be at the top"),
//      (words visible on a phone), each at least 24 x 24; a press marks it, a reload keeps it,
//      and /favorites lists the episode (saved on this device only).
//   3. The hearts, signed in with a throwaway key on a local relay that holds a kind:10333
//      with two songs: ♡ SHOW, then ♡ EPISODE, each publish keeps the two old entries
//      unchanged and in order and adds only its own. Nothing but kind:10333 is published.
// `SHOTS_DIR=<dir>` saves pictures.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';

const APP = localAppUrl('http://localhost:3143');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

const FEED = '21bced69-6a7f-5f88-9430-d2a2f92adbae';
const ITEM = '86afae15-5478-4f6e-b8a4-b7d337ea7a9c';
const START = 4301;
const END = 4487;
const EPISODE_TITLE = 'This is how it starts';

const closedPort = await new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const DEAD = `ws://127.0.0.1:${closedPort}`;

// ---- the clip: a real row on the LOCAL database ------------------------------------
const maker = generateSecretKey();
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let ipn = 0;
async function call(method, path, body) {
  const h = { 'x-real-ip': `10.${IP_RUN}.93.${++ipn}` };
  if (body !== undefined) h['content-type'] = 'application/json';
  h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, maker), true, body);
  const res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const saved = await call('POST', '/api/clips', { draft: {
  feedGuid: FEED, itemGuid: ITEM,
  enclosureUrl: 'https://content.rss.com/episodes/342741/3404905/we-get-to-do-this/2026_12_10_19_27_26_905e58de-d1a1-4f1c-b3b5-73c9a142ede7.mp3',
  durationSec: 6044.44, startSec: START, endSec: END, title: 'E2E follow-along', visibility: 'public', ownerName: '',
  snapshot: { episodeTitle: `${EPISODE_TITLE} ...`, showTitle: 'We Get To Do This' },
} });
if (saved.status !== 201 || !saved.body?.id) {
  console.error(`could not save the clip: status ${saved.status} ${JSON.stringify(saved.body)}`);
  process.exit(2);
}
const ID = saved.body.id;
const cleanup = async () => {
  const r = await call('DELETE', `/api/clips/${ID}`);
  if (r.status !== 200 && r.status !== 204) console.log(`  (could not delete clip ${ID}: status ${r.status})`);
};

const t = checker();
const SHOTS = process.env.SHOTS_DIR;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESK = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };

/** A browser whose relay sockets go to `relayUrl`, with an optional fake NIP-07 signer. */
async function browser(name, relayUrl, signer) {
  const { page } = await launchChrome({ name: `${name}-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, autoplay: true, args: ['--disable-gpu'] });
  const exceptions = [];
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    if (signer && m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      let out, err = null;
      try {
        if (fn === 'getPublicKey') out = signer.pk;
        else if (fn === 'signEvent') out = finalizeEvent(args[0], signer.sk);
        else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], signer.convo);
        else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], signer.convo);
        else if (fn === 'nip04.encrypt') out = await nip04.encrypt(signer.sk, args[0], args[1]);
        else if (fn === 'nip04.decrypt') out = await nip04.decrypt(signer.sk, args[0], args[1]);
        else err = `no such method ${fn}`;
      } catch (e) { err = String(e?.message ?? e); }
      await page.js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
    }
  });
  await page.send('Page.enable'); await page.send('Runtime.enable');
  if (signer) await page.send('Runtime.addBinding', { name: 'bmbSigner' });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      ${signer ? `
      const waiting = new Map(); let n = 0;
      window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
      const call = (fn, ...args) => new Promise((resolve, reject) => {
        const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
        window.bmbSigner(JSON.stringify({ rid, fn, args }));
      });
      window.nostr = {
        getPublicKey: () => call('getPublicKey'),
        signEvent: (e) => call('signEvent', e),
        nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
        nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
      };` : ''}
      const Real = window.WebSocket;
      function Redirected(url, protocols) {
        const u = String(url);
        const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
        const target = local ? u : ${JSON.stringify(relayUrl)};
        return protocols === undefined ? new Real(target) : new Real(target, protocols);
      }
      Redirected.prototype = Real.prototype;
      Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
      window.WebSocket = Redirected;
    })();
  ` });
  const waitFor = async (expr, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await page.js(`!!(${expr})`).catch(() => false)) return true; await wait(250); }
    return false;
  };
  const shot = async (file) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    const r = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/${file}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  };
  return { page, exceptions, waitFor, shot };
}

const ROWS = `document.querySelectorAll('[data-clip-transcript] li')`;
const ACTIVE = `document.querySelector('[data-clip-transcript] li[aria-current="true"]')`;
const FAVS = `document.querySelector('[data-clip-favs]')`;
const heart = (label) => `[...(${FAVS}?.querySelectorAll('button') ?? [])].find((b) => /^(Un)?[Ff]avorite ${label}$/.test(b.getAttribute('aria-label') ?? ''))`;
const overflowFree = (page) => page.js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);

// ---- 1 + 2. signed out ---------------------------------------------------------------
{
  const { page, exceptions, waitFor, shot } = await browser('clippage', DEAD, null);
  const { send, js } = page;
  for (const [name, metrics] of [['phone', PHONE], ['desktop', DESK]]) {
    console.log(`--- 1. the words, ${metrics.width} x ${metrics.height} ---`);
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await send('Page.navigate', { url: `${APP}/clip/${ID}` });
    t.ok('the clip page opens and the episode resolves', await waitFor(`document.querySelector('[data-clip-full]')`, 60000));
    t.ok('the clip\'s lines show', await waitFor(`${ROWS}.length > 1`, 60000), await js(`document.querySelector('[data-clip-transcript]')?.innerText.slice(0, 200) ?? 'no transcript section'`));
    const words = await js(`(() => { const s = document.querySelector('[data-clip-transcript]'); const rows = [...s.querySelectorAll('li')];
      const box = s.querySelector('.overflow-y-auto'); return { rows: rows.length, chars: rows.map((r) => r.innerText).join(' ').length,
      search: !!s.querySelector('input'), boxH: Math.round(box?.getBoundingClientRect().height ?? 0), scrolls: box ? box.scrollHeight > box.clientHeight : false,
      last: rows.at(-1)?.innerText.slice(-60) }; })()`);
    t.ok('...as lines (one row per cue), with no search box', words.rows > 1 && !words.search, JSON.stringify(words));
    t.ok('...the WHOLE range: past 2,000 characters, nothing cut', words.chars > 2000, JSON.stringify(words));
    t.ok('...in a box of its own height that scrolls', words.boxH > 0 && words.boxH <= 400 && words.scrolls, JSON.stringify(words));
    console.log(`      ${words.rows} lines, ${words.chars} characters, last line ends "${words.last}"`);
    t.ok(`no sideways scroll at ${metrics.width} px`, await overflowFree(page));
    if (name === 'phone') await shot('clip-page-loaded-phone');

    // Follow along: play the clip.
    await js(`document.querySelector('[data-clip-play]').click(), 1`);
    t.ok('▶ PLAY CLIP: a line is marked as playing', await waitFor(ACTIVE, 45000));
    const at = async () => js(`(() => { const a = ${ACTIVE}; if (!a) return null; const box = a.closest('.overflow-y-auto');
      const r = a.getBoundingClientRect(), b = box.getBoundingClientRect();
      return { i: [...${ROWS}].indexOf(a), inside: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, y: Math.round(scrollY) }; })()`);
    const first = await at();
    await wait(9000);
    const later = await at();
    t.ok('...the mark moves on as the clip plays', first && later && later.i > first.i, JSON.stringify({ first, later }));
    t.ok('...and the playing line stays inside the box', later?.inside, JSON.stringify(later));
    t.equal('...while the page itself does not scroll', later?.y, first?.y);
    await shot(`clip-page-playing-${name}`);
    await js(`(() => { const b = document.querySelector('[data-clip-play]'); if (b?.getAttribute('aria-pressed') === 'true') b.click(); return 1; })()`);
    await wait(500);
  }

  console.log('--- 2. the hearts, signed out (390) ---');
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await send('Page.navigate', { url: `${APP}/clip/${ID}` });
  t.ok('the hearts show once the episode resolves', await waitFor(`${heart('episode')} && ${heart('podcast')}`, 60000));
  const row = await js(`(() => { const s = ${FAVS}; const hs = [...s.querySelectorAll('button')];
    const t = document.querySelector('[data-clip-transcript]');
    return { words: hs.map((b) => b.innerText.replace(/\\s+/g, ' ').trim()), sizes: hs.map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
      tops: [...new Set(hs.map((b) => Math.round(b.getBoundingClientRect().top)))].length,
      top: (() => { const names = document.querySelector('[data-clip-episode-link]'); const play = document.querySelector('[data-clip-play]');
        return !!names && names.getBoundingClientRect().bottom <= s.getBoundingClientRect().top && s.getBoundingClientRect().bottom <= play.getBoundingClientRect().top; })() }; })()`);
  t.equal('♡ EPISODE and ♡ SHOW, words visible on a phone', row.words, ['♡ EPISODE', '♡ SHOW']);
  t.ok('...each at least 24 x 24', row.sizes.every(([w, h]) => w >= 24 && h >= 24), JSON.stringify(row.sizes));
  t.ok('...on one line, at the top: under the names, above the button row', row.tops === 1 && row.top, JSON.stringify(row));
  t.ok('no sideways scroll at 390 px', await overflowFree(page));
  await js(`(${heart('episode')}).click(), 1`);
  t.ok('a press marks the episode heart', await waitFor(`${heart('episode')}?.getAttribute('aria-pressed') === 'true'`, 5000));
  t.equal('...its title says it is not synced (signed out)', await js(`${heart('episode')}.title`), 'Unfavorite');
  await shot('clip-page-hearts-guest-phone');
  await send('Page.navigate', { url: `${APP}/clip/${ID}` });
  t.ok('...a reload keeps it', await waitFor(`${heart('episode')}?.getAttribute('aria-pressed') === 'true'`, 60000));
  t.equal('...and the show heart is still off', await js(`${heart('podcast')}?.getAttribute('aria-pressed')`), 'false');
  await send('Page.navigate', { url: `${APP}/favorites` });
  t.ok('/favorites lists the episode on this device', await waitFor(`document.body.innerText.includes(${JSON.stringify(EPISODE_TITLE)})`, 60000));
  await shot('favorites-guest-phone');
  t.equal('no page exception (signed out)', exceptions, []);
  await page.close?.();
}

// ---- 3. signed in, on a local relay --------------------------------------------------
console.log('--- 3. the hearts, signed in (local relay, throwaway key) ---');
{
  const published = [];
  const relay = createRelay({ port: 0, log: null, onEvent: (e) => published.push(e) });
  const PORT = await relay.ready;
  const LIVE = `ws://127.0.0.1:${PORT}`;
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const npub = nip19.npubEncode(pk);
  const signer = { sk, pk, convo: nip44.v2.utils.getConversationKey(sk, pk) };
  const OLD_A = ['i', 'podcast:guid:b1b1b1b1-0000-4000-8000-0000000000b1', 'podcast:item:guid:e2e-old-song-a'];
  const OLD_B = ['i', 'podcast:guid:b2b2b2b2-0000-4000-8000-0000000000b2', 'podcast:item:guid:e2e-old-song-b'];
  const seed = finalizeEvent({
    kind: 10333, created_at: Math.floor(Date.now() / 1000) - 60,
    tags: [['alt', 'PC 2.0 Favorites'], OLD_A, OLD_B, ['k', 'podcast:item:guid']], content: '',
  }, sk);
  relay.events.set(seed.id, seed);

  const { page, exceptions, waitFor, shot } = await browser('clippage-signed', LIVE, signer);
  const { send, js } = page;
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await send('Page.navigate', { url: `${APP}/privacy` });
  await waitFor(`document.readyState === 'complete'`);
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public');
    localStorage.setItem('bmb:share_nostr', '0');
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/clip/${ID}` });
  t.ok('signed in, the hearts show', await waitFor(`${heart('episode')} && ${heart('podcast')}`, 60000));
  t.ok('...and the old list is read first', await waitFor(`Object.keys(JSON.parse(localStorage.getItem('bmb:favepisodes:${npub}') || '{}')).length >= 2`, 30000));
  const lastList = () => published.filter((e) => e.kind === 10333).at(-1);
  const iTags = (e) => (e?.tags ?? []).filter((x) => x[0] === 'i').map((x) => JSON.stringify(x));
  const before = published.length;
  await js(`(${heart('podcast')}).click(), 1`);
  const end1 = Date.now() + 20000;
  while (Date.now() < end1 && !published.slice(before).some((e) => e.kind === 10333)) await wait(250);
  const one = iTags(lastList());
  t.ok('♡ SHOW publishes one kind:10333', published.slice(before).some((e) => e.kind === 10333));
  t.ok('...that keeps the two old songs first, unchanged and in order', one[0] === JSON.stringify(OLD_A) && one[1] === JSON.stringify(OLD_B), JSON.stringify(one));
  t.ok('...and adds the show', one.length === 3 && one[2].includes(`podcast:guid:${FEED}`), JSON.stringify(one));
  const before2 = published.length;
  await wait(1500);
  await js(`(${heart('episode')}).click(), 1`);
  const end2 = Date.now() + 20000;
  while (Date.now() < end2 && !published.slice(before2).some((e) => e.kind === 10333)) await wait(250);
  const two = iTags(lastList());
  t.ok('♡ EPISODE publishes again: the old songs and the show kept, the episode added', two.length === 4
    && two[0] === JSON.stringify(OLD_A) && two[1] === JSON.stringify(OLD_B) && two[2] === one[2]
    && two[3].includes(`podcast:item:guid:${ITEM}`), JSON.stringify(two));
  t.equal('...its title says it syncs to Nostr', await js(`${heart('episode')}.title`), 'Unfavorite (synced to Nostr)');
  t.equal('only kind:10333 was published', [...new Set(published.map((e) => e.kind))], [10333]);
  await shot('clip-page-hearts-signed-in-phone');
  t.equal('no page exception (signed in)', exceptions, []);
  relay.close();
}

await cleanup();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
