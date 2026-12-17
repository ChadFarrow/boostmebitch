// Clips where people listen (Chad, 2026-12-17: "show those in the episode or maybe even show
// level ... the clips need to have their own section"): the show page's Clips section, the ✂
// marks on its episode rows, and ▶ on a list row that plays the clip in place. docs/ui.md,
// "Clips".
//
// WHAT IT PINS, at 390 x 844 (CDP device emulation, mobile) and 1280 x 800:
//   1. The candr show page has a Clips section with the show's public clips, newest first,
//      FIVE rows and "SHOW 1 MORE" (six clips), each row naming its episode; SHOW MORE
//      shows the sixth. The episode row of candr 017 carries "✂ 6" (one mark, not a control).
//      The section's ▶ and SHOW MORE are at least 44 x 44; no sideways scroll at either width.
//   2. ▶ on a show-section row plays THAT clip from its START and the player pauses at END.
//   3. ▶ on a Podcasts › Clips row (no episode in hand: one lookup at the press) plays it.
//   3b. Home's "New clips" row (Chad's pick, 2026-12-17): the five newest, ALL CLIPS to
//      Podcasts › Clips, ▶ plays, the list is CDN-cached (s-maxage=900).
//   4. A music album asks for no clips (`/api/clips?feed=` never sent) and shows no section.
//   5. Nothing throws.
// Not here: a real iPhone (a tap, then a lookup, then play: the store plays from an effect in
// every path, so the gesture rule is the same as for the clip page's PLAY CLIP).
//
//   COMMUNITY_DB_URL=<LOCAL postgres> NEXT_PUBLIC_CLIPS=on npm run dev -- -p 3123
//   APP_URL=http://localhost:3123 npm run e2e:clipsshow        # --headed to watch
//
// It needs the network (Podcast Index through the app's routes) and a LOCAL Postgres with
// scripts/community-schema.sql applied. It saves six clips with a throwaway key (NIP-98) and
// deletes them at the end. Never point it at the real community database.
import { randomBytes } from 'node:crypto';
import { finalizeEvent } from 'nostr-tools/pure';
import { getToken } from 'nostr-tools/nip98';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
/** Chad and Reed (candr) and its episode 017. */
const CANDR = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const CANDR_017 = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';
/** A Wavlake single — `medium=music`. */
const MUSIC = '225fa8a9-abc4-53ec-a133-2d3f10f1486e';

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start the dev server with NEXT_PUBLIC_CLIPS=on and a local COMMUNITY_DB_URL.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);

// --- seed: six clips on candr 017, made by a throwaway key -------------------------------
const sk = Uint8Array.from(randomBytes(32));
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let sent = 0;
async function call(method, path, body) {
  const h = { 'x-real-ip': `10.${IP_RUN}.${sent++}.7` };
  if (body !== undefined) h['content-type'] = 'application/json';
  h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, sk), true, body);
  const res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const ids = [];
section('0. Six clips on candr 017 (local Postgres)');
for (let i = 0; i < 6; i++) {
  const start = 300 + i * 60;
  const r = await call('POST', '/api/clips', { draft: {
    feedGuid: CANDR, itemGuid: CANDR_017, startSec: start, endSec: start + 8,
    title: `e2e show clip ${i + 1}`, visibility: 'public', ownerName: 'e2e', durationSec: 7200,
    enclosureUrl: 'https://example.com/spoof.mp3', snapshot: { episodeTitle: 'spoof', showTitle: 'spoof' },
  } });
  if (r.status === 201) ids.push(r.body.id); else console.log(`  POST ${i}: ${r.status} ${JSON.stringify(r.body)}`);
  await wait(50);
}
t.equal('six clips saved', ids.length, 6);
const newest = ids[ids.length - 1];
const newestStart = 300 + 5 * 60;

const { page } = await launchChrome({ name: 'clipsshow', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
const phone = () => send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const desk = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await phone();

const SHOTS = process.env.SHOTS_DIR;
const shot = async (name) => {
  if (!SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data ?? r.data;
  if (data) writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
/** Press `find` where it IS at the moment of the press: the show page still grows under the
 *  list (covers, the deferred boosts), so a point measured before a short wait can land on a
 *  neighbour. Measures after the scroll settles and checks the element is on top there. */
const tap = async (find) => {
  for (let i = 0; i < 4; i++) {
    await js(`(() => { const el = ${find}; if (el) el.scrollIntoView({ block: 'center' }); return true; })()`);
    await wait(400);
    const at = await js(`(() => { const el = ${find}; if (!el) return null; const r = el.getBoundingClientRect();
      const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2); const top = document.elementFromPoint(x, y);
      return top === el || el.contains(top) ? { x, y } : 'covered'; })()`);
    if (!at) return false;
    if (at === 'covered') continue;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    }
    return true;
  }
  return false;
};
const size = (find) => js(`(() => { const r = (${find})?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null; })()`);
const noSideways = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
const audio = () => js(`(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused } : null; })()`);
const pause = () => js(`(() => { const a = document.querySelector('audio'); if (a) a.pause(); return true; })()`);
const scrollToSection = () => js(`(() => { window.scrollTo(0, document.body.scrollHeight); return true; })()`);

// ---------------------------------------------------------------------------
section('1. The show page: a Clips section, five rows, SHOW 1 MORE, the ✂ mark');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/privacy` });
await wait(600);
await js(`(() => { localStorage.clear(); return true; })()`);
await send('Page.navigate', { url: `${APP}/?podcast=${CANDR}` });
t.ok('the candr show page lists its episodes', await until(`document.querySelectorAll('[data-episode-clip-mark], li').length > 5`, 30000));
t.ok('the Clips section shows', await until(`!!${q('[data-show-clips]')}`, 20000));
await scrollToSection();
const rows = () => js(`[...document.querySelectorAll('[data-show-clips] [data-clip-row]')].map(li => li.getAttribute('data-clip-row'))`);
const first = await rows();
t.equal('five rows, newest first', first, ids.slice().reverse().slice(0, 5));
t.equal('the count says 6', await js(`(${q('[data-show-clips-count]')}?.innerText ?? '').trim()`), '6');
t.ok('each row names its episode', await js(`[...document.querySelectorAll('[data-show-clips] [data-clip-row-source]')].every(s => /017/.test(s.innerText))`),
  await js(`${q('[data-show-clips] [data-clip-row-source]')}?.innerText`));
t.equal('SHOW 1 MORE', await js(`(${q('[data-show-clips-more]')}?.innerText ?? '').trim()`), 'SHOW 1 MORE');
const playSize = await size(q('[data-show-clips] [data-clip-row-play]'));
t.ok('the row ▶ is at least 44 x 44', playSize && playSize[0] >= 44 && playSize[1] >= 44, JSON.stringify(playSize));
const moreSize = await size(q('[data-show-clips-more]'));
t.ok('SHOW MORE is at least 44 high', moreSize && moreSize[1] >= 44, JSON.stringify(moreSize));
t.ok('no sideways scroll at 390', await noSideways());
await shot('show-clips-phone');
const hit = await js(`(() => { const el = ${q('[data-show-clips-more]')}; el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return top === el || el.contains(top) ? 'self' : (top?.outerHTML ?? 'none').slice(0, 160); })()`);
t.equal('nothing covers SHOW MORE', hit, 'self');
await tap(q('[data-show-clips-more]'));
t.ok('SHOW MORE shows the sixth row', await until(`document.querySelectorAll('[data-show-clips] [data-clip-row]').length === 6`, 3000));
t.ok('...and SHOW MORE is gone', await js(`!${q('[data-show-clips-more]')}`));
const marks = await js(`[...document.querySelectorAll('[data-episode-clip-mark]')].map(m => m.getAttribute('data-episode-clip-mark'))`);
t.equal('one episode row carries "✂ 6"', marks, ['6']);
t.ok('the mark reads "6 clips" to a screen reader', await js(`/6 clips/.test(${q('[data-episode-clip-mark]')}?.textContent ?? '')`));
t.ok('the mark is no control', await js(`!${q('[data-episode-clip-mark]')}.closest('[data-episode-clip-mark] button, [data-episode-clip-mark] a')`));
t.equal('...and has a hover title for a mouse', await js(`${q('[data-episode-clip-mark]')}?.getAttribute('title') ?? null`), '6 clips');

// ---------------------------------------------------------------------------
section('2. ▶ on a show row plays that clip, and the player pauses at END');
// ---------------------------------------------------------------------------
await tap(q(`[data-show-clips] [data-clip-row-play="${newest}"]`));
t.ok('it plays from START', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= ${newestStart - 0.5} && a.currentTime < ${newestStart + 6}; })()`, 30000),
  JSON.stringify(await audio()));
t.ok('...the row says ❚❚ (aria-pressed)', await until(`${q(`[data-clip-row-play="${newest}"]`)}?.getAttribute('aria-pressed') === 'true'`, 5000));
const pausedSize = await size(q(`[data-clip-row-play="${newest}"]`));
t.ok('...and ❚❚ is as wide as ▶ (the row does not shift)', pausedSize && playSize && pausedSize[0] === playSize[0], JSON.stringify([playSize, pausedSize]));
t.ok('...and it pauses at END', await until(`(() => { const a = document.querySelector('audio'); return a && a.paused && a.currentTime >= ${newestStart + 7.5} && a.currentTime < ${newestStart + 9.6}; })()`, 20000),
  JSON.stringify(await audio()));

await desk();
await wait(800);
await js(`(() => { ${q('[data-show-clips]')}?.scrollIntoView({ block: 'center' }); return true; })()`);
await wait(600);
t.ok('the section shows at 1280', await js(`(() => { const r = ${q('[data-show-clips]')}?.getBoundingClientRect(); return !!r && r.width > 300 && r.bottom > 0 && r.top < innerHeight; })()`));
t.ok('no sideways scroll at 1280', await noSideways());
await shot('show-clips-desktop');
await phone();

// ---------------------------------------------------------------------------
section('3. Podcasts › Clips: ▶ looks the episode up and plays the clip');
// ---------------------------------------------------------------------------
await pause();
await send('Page.navigate', { url: `${APP}/podcasts/clips` });
const oldest = ids[0];
t.ok('New clips lists the oldest test clip', await until(`!!${q(`[data-recent-clip="${oldest}"]`)}`, 20000));
const allSize = await size(q(`[data-clip-row-play="${oldest}"]`));
t.ok('its ▶ is at least 44 x 44', allSize && allSize[0] >= 44 && allSize[1] >= 44, JSON.stringify(allSize));
t.ok('no sideways scroll at 390', await noSideways());
await shot('podcasts-clips-phone');
await tap(q(`[data-clip-row-play="${oldest}"]`));
t.ok('it plays from START (300 s)', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 299.5 && a.currentTime < 306; })()`, 30000),
  JSON.stringify(await audio()));
t.ok('...and it pauses at END', await until(`(() => { const a = document.querySelector('audio'); return a && a.paused && a.currentTime >= 307.5 && a.currentTime < 309.6; })()`, 20000),
  JSON.stringify(await audio()));
t.ok('...the clip page link is still a link', await js(`${q(`[data-clip-row-link="${oldest}"]`)}?.getAttribute('href') === '/clip/${oldest}'`));

// ---------------------------------------------------------------------------
section('3b. Home: a "New clips" row, five rows, ALL CLIPS, ▶ plays, a cached list');
// ---------------------------------------------------------------------------
await pause();
await send('Page.navigate', { url: `${APP}/` });
await until(`document.readyState === 'complete'`, 20000);
await js(`(() => { window.scrollTo(0, document.body.scrollHeight); return true; })()`);
t.ok('Home shows the New clips row', await until(`!!${q('[data-home-clips]')}`, 30000));
await js(`(() => { ${q('[data-home-clips]')}.scrollIntoView({ block: 'start' }); return true; })()`);
await wait(600);
t.equal('five rows, newest first', await js(`[...document.querySelectorAll('[data-home-clips] [data-clip-row]')].map(li => li.getAttribute('data-clip-row'))`),
  ids.slice().reverse().slice(0, 5));
t.equal('ALL CLIPS opens Podcasts › Clips', await js(`${q('[data-home-clips-all]')}?.getAttribute('href')`), '/podcasts/clips');
const allLink = await size(q('[data-home-clips-all]'));
t.ok('ALL CLIPS is at least 44 high', allLink && allLink[1] >= 44, JSON.stringify(allLink));
t.ok('no sideways scroll at 390', await noSideways());
await shot('home-clips-phone');
const homeCache = await js(`fetch('/api/clips?recent=1&home=1').then(r => r.headers.get('cache-control'))`);
t.ok('the Home list is CDN-cached (s-maxage=900)', /s-maxage=900/.test(homeCache ?? ''), homeCache);
const homeFresh = await js(`fetch('/api/clips?recent=1&home=1&fresh=1').then(r => r.headers.get('cache-control'))`);
t.ok('...and &fresh= reads it uncached (the tab that changed a clip)', /no-store/.test(homeFresh ?? ''), homeFresh);
await tap(q(`[data-home-clips] [data-clip-row-play="${ids[2]}"]`));
t.ok('▶ plays that clip from START (420 s)', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 419.5 && a.currentTime < 426; })()`, 30000),
  JSON.stringify(await audio()));
await pause();
await desk();
await wait(600);
await js(`(() => { ${q('[data-home-clips]')}?.scrollIntoView({ block: 'center' }); return true; })()`);
await wait(500);
t.ok('no sideways scroll at 1280', await noSideways());
await shot('home-clips-desktop');
await phone();

// ---------------------------------------------------------------------------
section('4. A music album asks for no clips');
// ---------------------------------------------------------------------------
await pause();
await send('Page.navigate', { url: `${APP}/?podcast=${MUSIC}` });
await until(`document.querySelectorAll('li').length > 0`, 30000);
await wait(2500);
t.ok('no /api/clips?feed= request', await js(`!performance.getEntriesByType('resource').some(e => e.name.includes('/api/clips?feed='))`));
t.ok('no Clips section', await js(`!${q('[data-show-clips]')}`));

// ---------------------------------------------------------------------------
section('5. Nothing throws');
// ---------------------------------------------------------------------------
t.equal('no exceptions', exceptions, []);

// --- clean up: delete the six clips (a delete keeps the row: an id is never reused) -------
for (const id of ids) {
  const r = await call('DELETE', `/api/clips/${id}`);
  if (r.status !== 200 && r.status !== 204) console.log(`  DELETE ${id}: ${r.status}`);
}

console.log(`\n${t.count - t.fails}/${t.count} ok`);
await exit(t.fails ? 1 : 0);
