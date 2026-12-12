// Listener clips in a real browser: the ✂ CLIP tile, the clip sheet, a guest save, the
// clip page, and a clip's playback stop. docs/ui.md and docs/feeds.md, "Clips"; the
// design is docs/superpowers/specs/2026-12-12-clips-design.md.
//
// ASKED FOR (Chad, 2026-12-12): a Podverse-style clipper. "you can touch the time the
// start end time buttons and it replaces that time with what's currently on the thing so
// you don't have to type in the times", and a shared link that "should just go right to a
// page on boost me bitch that they can just listen to it".
//
// WHAT IT PINS, at 390 x 844 (CDP device emulation, mobile):
//   1. A podcast episode's ⋯ menu holds ✂ CLIP; a press closes the menu and opens the
//      sheet AT THE TIME PLAYING (START = now, END = now + 30 s).
//   2. A tap on START or END sets it to the time playing now; ±1s nudges; the length
//      follows. Every control of the sheet is at least 44 x 44; no sideways scroll.
//   3. A clip over 5 minutes and an nsec in the title are refused on the page, with
//      words, before any request.
//   4. ▶ beside END plays the last 3 seconds and the player PAUSES at END, and the
//      clip's playback writes no resume place.
//   5. Cancel with changes asks first: Keep editing keeps the sheet, Discard closes it.
//   6. Signed out with no key, SAVE asks "Do you have Nostr?" in clip words; I DON'T
//      HAVE NOSTR saves with the browser key, and the sheet shows /clip/<id>.
//   7. /clip/<id> shows the title, the times and the og tags; PLAY CLIP plays from START
//      and pauses at END; a press of play after that continues the episode.
//   8. The episode page's Clips tab lists the clip and its ▶ plays it; My clips lists
//      the guest clip; Podcasts › Clips lists it under New clips and My clips, and DELETE
//      (after a confirm) removes it from both, and its page says so.
//   9. A music album has no ✂ CLIP.
//  10. Nothing throws.
// Not here: a signed-in save (a real signer), the transcript lines (BAB has none; the
// range text is pinned through `transcriptOfRange` in check:clips), a real iPhone.
//
//   COMMUNITY_DB_URL=<LOCAL postgres> NEXT_PUBLIC_CLIPS=on npm run dev -- -p 3123
//   APP_URL=http://localhost:3123 npm run e2e:clips               # --headed to watch
//
// It needs the network (Podcast Index through the app's routes) and a LOCAL Postgres
// with scripts/community-schema.sql applied: it saves one clip. Never point it at the
// real community database.
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

// It writes a clip, so it refuses a non-local APP_URL (alpha's would land in the real DB).
const APP = localAppUrl('http://localhost:3123');
/** Bowl After Bowl 456: over two hours, a podcast with its own guids. */
const POD = '2d418249-453a-5714-8abc-5b657570b641';
const EPISODE_GUID = 'https://bowlafterbowl.com/episodes/episode-456/';
/** A Wavlake single — `medium=music`. */
const MUSIC = '225fa8a9-abc4-53ec-a133-2d3f10f1486e';

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start the dev server with NEXT_PUBLIC_CLIPS=on and a local COMMUNITY_DB_URL.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'clips', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const clip = { writeText: (s) => { window.__copied = String(s); return Promise.resolve(); }, readText: () => Promise.resolve(window.__copied ?? '') };
    try { Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true }); } catch {}
    window.__clipPosts = 0;
    const f = window.fetch;
    window.fetch = (u, o) => { if (String(u).includes('/api/clips') && (o?.method ?? 'GET') !== 'GET') window.__clipPosts++; return f(u, o); };
  })();`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// SHOTS_DIR=<dir>: also save phone screenshots of the sheet for a review-gate UI job
// (docs/testing.md, "Review gate screenshots"): review-screens.mjs cannot open a sheet
// that needs a playing episode.
const SHOTS = process.env.SHOTS_DIR;
const shot = async (name) => {
  if (!SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data ?? r.data;
  if (data) writeFileSync(`${SHOTS}/${name}-phone.png`, Buffer.from(data, 'base64'));
};
const tap = async (find) => {
  const at = await js(`(() => { const el = ${find}; if (!el) return null; el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  if (!at) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
};
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const text = (sel) => js(`(${q(sel)}?.innerText ?? '').trim()`);
const audio = () => js(`(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused, ready: a.readyState } : null; })()`);
const setTime = (s) => js(`(() => { const a = document.querySelector('audio'); a.currentTime = ${s}; return true; })()`);
const label = (x) => { const v = Math.floor(x); const h = Math.floor(v / 3600); const m = Math.floor((v % 3600) / 60); const ss = String(v % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
const resumeEntry = () => js(`(() => { const m = JSON.parse(localStorage.getItem('bmb:resume') || '{}');
  const k = Object.keys(m).find(k => k.endsWith(${JSON.stringify(`::${EPISODE_GUID}`)})); return k ? m[k] : null; })()`);
/** Move the playhead with the SHEET'S scrubber, as a person does (`onSeek` writes the
 *  store's position; a bare `currentTime` on a paused element does not), and wait until
 *  the element reports it there. */
const seekSheet = async (s) => {
  await js(`(() => { const r = document.querySelector('[data-clip-sheet] input[type=range]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '${s}');
    r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const ok = await until(`(() => { const a = document.querySelector('audio'); return a && Math.abs(a.currentTime - ${s}) < 0.6; })()`, 20000);
  if (!ok) console.log(`  (the playhead did not reach ${s}: ${JSON.stringify(await audio())})`);
  await wait(300);
  return ok;
};

async function openSheet() {
  await tap(`document.querySelector('button[aria-label="More actions for this episode"]')`);
  await until(`!!document.querySelector('[data-clip-tile]')`, 5000);
  // The tile draws scissors as an SVG, not the thin ✂ text glyph (Chad, 2026-12-12: "The
  // scissors are kind of hard to see"); `.tile svg` sizes it 18 x 18.
  t.ok('✂ CLIP shows an 18 x 18 scissors icon', await js(`(() => { const r = document.querySelector('[data-clip-tile] svg')?.getBoundingClientRect(); return !!r && Math.round(r.width) === 18 && Math.round(r.height) === 18; })()`));
  await shot('clip-menu');
  await tap(q('[data-clip-tile]'));
  return until(`!!document.querySelector('[data-clip-sheet]')`, 5000);
}

// ---------------------------------------------------------------------------
section('1. ✂ CLIP opens the sheet at the time playing');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/privacy` });
await wait(800);
await js(`(() => { localStorage.clear(); indexedDB.deleteDatabase('bmb-guest'); return true; })()`);
await send('Page.navigate', { url: `${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}` });
const playBtn = `[...document.querySelectorAll('button')].find(b => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
t.ok('the episode page loads with PLAY', await until(`!!(${playBtn})`, 30000));
await tap(playBtn);
t.ok('the episode plays', await until(`(() => { const a = document.querySelector('audio'); return a && a.readyState >= 2 && !a.paused; })()`, 30000));
await setTime(600);
await until(`(() => { const a = document.querySelector('audio'); return a && a.currentTime > 600.5 && !a.paused; })()`, 20000);
await wait(1500);
// Open the full player: a pointer press on the bar's title half.
const bar = await js(`(() => { const d = ${q(MINI_BAR)}; const r = d.getBoundingClientRect(); return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
for (const type of ['mousePressed', 'mouseReleased']) {
  await send('Input.dispatchMouseEvent', { type, x: bar.x, y: bar.y, button: 'left', clickCount: 1 });
}
await wait(1200);
t.ok('the ⋯ menu holds ✂ CLIP and it opens the sheet', await openSheet());
t.ok('...and the ⋯ menu closed', await js(`!document.querySelector('[role=menu]')`));
const now0 = (await audio()).t;
const startShown = await text('[data-clip-value=start]');
const toSec = (l) => l.split(':').reduce((a, x) => a * 60 + Number(x), 0);
t.ok('START is the time playing (±2 s: the store keeps whole seconds at 1 Hz)', Math.abs(toSec(startShown) - now0) <= 2, `${startShown} vs ${now0}`);
t.equal('END is 30 s later', toSec(await text('[data-clip-value=end]')) - toSec(startShown), 30);
// Pause with the sheet's own ▶/❚❚, so the steps below read a still playhead.
await tap(q('[data-clip-toggle]'));
t.ok('the sheet\'s ❚❚ pauses', await until(`document.querySelector('audio')?.paused === true`, 5000));
t.equal('the length reads 0:30', await text('[data-clip-length]'), 'Length 0:30');

// ---------------------------------------------------------------------------
section('2. A tap on START / END sets it to now; ±1s; sizes');
// ---------------------------------------------------------------------------
await seekSheet(700);
await tap(q('[data-clip-set=end]'));
await wait(200);
t.equal('a tap on END sets it to now', await text('[data-clip-value=end]'), label(700));
await seekSheet(690);
await tap(q('[data-clip-set=start]'));
await wait(200);
t.equal('a tap on START sets it to now', await text('[data-clip-value=start]'), label(690));
await tap(`[...document.querySelectorAll('[data-clip-box=start] button')].find(b => b.textContent.trim() === '−1s')`);
await wait(200);
t.equal('−1s moves START one second earlier', await text('[data-clip-value=start]'), label(689));
t.equal('the length follows', await text('[data-clip-length]'), 'Length 0:11');
const small = await js(`(() => [...document.querySelectorAll('[data-clip-sheet] button, [data-clip-sheet] select')]
  .filter(b => b.offsetParent).map(b => { const r = b.getBoundingClientRect(); return { t: (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; })
  .filter(b => b.w < 44 || b.h < 44))()`);
t.equal('every control is at least 44 x 44', small, []);
t.ok('no sideways scroll', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
const onScreen = await js(`(() => { const r = ${q('[data-clip-sheet]')}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1; })()`);
t.ok('the sheet is wholly on the screen', onScreen);
// Every clip is public (Chad, 2026-12-12): no Public / Link only choice in the sheet.
t.equal('the sheet says a saved clip is public', await text('[data-clip-public]'), 'Saved clips are public: they show on the episode and in Podcasts › Clips.');
t.ok('the sheet has no Public / Link only choice', await js(`!document.querySelector('[data-clip-sheet] select') && !/Link only/i.test(${q('[data-clip-sheet]')}.innerText)`));
await shot('clip-sheet');

// ---------------------------------------------------------------------------
section('3. Refusals before any request');
// ---------------------------------------------------------------------------
await seekSheet(1100);
await tap(q('[data-clip-set=end]'));
await wait(200);
t.ok('a clip over 5 minutes says so', /5 minutes|shorter/i.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
await seekSheet(720);
await tap(q('[data-clip-set=end]'));
await wait(200);
await js(`(() => { const i = ${q('[data-clip-title]')}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(i, 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await wait(200);
await tap(q('[data-clip-save]'));
await wait(500);
await shot('clip-sheet-refusal');
t.ok('an nsec in the title is refused with words', /secret|key/i.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.equal('...and no request left', await js('window.__clipPosts'), 0);
t.ok('...and the key is not echoed', !(await text('[data-clip-problems]')).includes('nsec1'));
await js(`(() => { const i = ${q('[data-clip-title]')}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(i, 'e2e clip — the best bit'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await wait(200);

// ---------------------------------------------------------------------------
section('4. ▶ beside END plays the last 3 seconds and pauses at END');
// ---------------------------------------------------------------------------
const before = await resumeEntry();
await tap(q('[data-clip-preview=end]'));
t.ok('the preview starts near END − 3', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 715 && a.currentTime < 720; })()`, 20000));
t.ok('...and the player pauses at END', await until(`(() => { const a = document.querySelector('audio'); return a && a.paused && a.currentTime >= 719.5 && a.currentTime < 721.6; })()`, 15000), JSON.stringify(await audio()));
await wait(300);
const after = await resumeEntry();
t.ok('the clip preview wrote no resume place', JSON.stringify(after) === JSON.stringify(before) || !after || Math.abs((after.t ?? after.position ?? 0) - 720) > 5,
  `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

// ---------------------------------------------------------------------------
section('5. Cancel with changes asks first');
// ---------------------------------------------------------------------------
await tap(q('[data-clip-cancel]'));
await wait(500);
const confirmBtn = (w) => `[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === ${JSON.stringify(w)})`;
t.ok('Cancel asks "Discard this clip?"', await until(`!!(${confirmBtn('Keep editing')})`, 3000));
await tap(confirmBtn('Keep editing'));
await wait(400);
t.ok('Keep editing keeps the sheet and the title', await js(`${q('[data-clip-title]')}?.value === 'e2e clip — the best bit'`));

// ---------------------------------------------------------------------------
section('6. A signed-out save asks, then saves with the browser key');
// ---------------------------------------------------------------------------
await tap(q('[data-clip-save]'));
t.ok('SAVE asks "Do you have Nostr?"', await until(`!!document.querySelector('[data-start-choice]')`, 5000));
await wait(300);
await shot('clip-start-choice');
t.ok('...in clip words', /The clip is tied to your Nostr account/.test(await text('[data-start-choice]')), await text('[data-start-choice]'));
await tap(q('[data-start-guest]'));
t.ok('I DON\'T HAVE NOSTR saves the clip', await until(`!!document.querySelector('[data-clip-saved]')`, 20000), await text('[data-clip-error]'));
const url = await text('[data-clip-url]');
await shot('clip-saved');
t.ok('...and shows its link /clip/<id>', /\/clip\/[0-9a-z]{10}$/.test(url), url);
await tap(q('[data-clip-copy]'));
await wait(300);
t.equal('COPY LINK copies it', await js('window.__copied'), url);
await tap(q('[data-clip-done]'));
await wait(500);
t.ok('Done closes the sheet', await js(`!document.querySelector('[data-clip-sheet]')`));

// ---------------------------------------------------------------------------
section('7. The clip page plays the clip');
// ---------------------------------------------------------------------------
const id = url.split('/clip/')[1];
const html = await (await fetch(`${APP}/clip/${id}`)).text();
t.ok('og:title is the clip title', /<meta property="og:title" content="e2e clip — the best bit"/.test(html));
t.ok('og:audio names the range', new RegExp(`og:audio" content="[^"]+#t=689,720"`).test(html), (html.match(/og:audio" content="[^"]+"/) ?? [''])[0]);
t.ok('og:image is set', /<meta property="og:image" content="https:/.test(html));
await send('Page.navigate', { url: `${APP}/clip/${id}` });
t.ok('the page shows the title', await until(`/e2e clip — the best bit/.test(document.querySelector('[data-clip-page] h1')?.innerText ?? '')`, 20000));
t.ok('...and the times', /11:29–12:00 · 0:31/.test(await text('[data-clip-page]')), await text('[data-clip-page]'));
t.ok('PLAY CLIP is ready', await until(`/PLAY CLIP/.test(document.querySelector('[data-clip-play]')?.textContent ?? '')`, 30000));
await tap(q('[data-clip-play]'));
t.ok('...it plays from START', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 688 && a.currentTime < 695; })()`, 30000), JSON.stringify(await audio()));
t.ok('...the button reads PAUSE', /PAUSE/.test(await text('[data-clip-play]')));
await setTime(716);
t.ok('...and it pauses at END', await until(`(() => { const a = document.querySelector('audio'); return a && a.paused && a.currentTime >= 719.5 && a.currentTime < 721.6; })()`, 15000), JSON.stringify(await audio()));
await js(`(() => { const b = document.querySelector('button[aria-label="Play"]'); b && b.click(); return !!b; })()`);
t.ok('play after the end continues the episode past END', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 721.7; })()`, 15000), JSON.stringify(await audio()));
const wide = await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
t.ok('the clip page has no sideways scroll', wide);

// ---------------------------------------------------------------------------
section('7b. The episode page has a Clips tab with the clip');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}` });
const clipsTab = `[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Clips')`;
t.ok('a Clips tab shows', await until(`!!(${clipsTab})`, 30000));
await tap(clipsTab);
t.ok('...holding the clip, linked to its page', await until(`!!document.querySelector('[data-episode-clips] a[href="/clip/${id}"]')`, 5000));
await tap(q(`[data-clip-row-play="${id}"]`));
t.ok('...and its ▶ plays the clip from START', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 688 && a.currentTime < 696; })()`, 30000), JSON.stringify(await audio()));
await js(`(() => { document.querySelector('audio').pause(); return true; })()`);

// ---------------------------------------------------------------------------
section('7c. Podcasts › Clips: New clips and My clips list it; DELETE removes it');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/podcasts` });
const clipsLink = `[...document.querySelectorAll('nav[aria-label="Podcasts"] a')].find(a => a.textContent.trim() === 'Clips')`;
t.ok('the Podcasts switch has Clips', await until(`!!(${clipsLink})`, 20000));
await tap(clipsLink);
t.ok('...and it opens /podcasts/clips', await until(`location.pathname === '/podcasts/clips'`, 10000));
t.ok('New clips lists the clip, linked to its page', await until(`!!document.querySelector('[data-recent-clip="${id}"][href="/clip/${id}"]')`, 20000), await text('[data-recent-clips]'));
t.ok('My clips lists it too', await until(`!!document.querySelector('[data-my-clip="${id}"]')`, 20000), await text('[data-my-clips]'));
t.ok('My clips no longer mentions link-only clips', !/link-only/i.test(await text('[data-my-clips]')));
await shot('podcasts-clips');
t.ok('the page has no sideways scroll', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
await tap(q(`[data-my-clip="${id}"] [data-my-clip-delete]`));
const del = `[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Delete clip')`;
t.ok('DELETE asks first', await until(`!!(${del})`, 3000));
await tap(del);
t.ok('...and the row goes', await until(`!document.querySelector('[data-my-clip="${id}"]')`, 15000));
t.ok('...from New clips too', await until(`!document.querySelector('[data-recent-clip="${id}"]')`, 15000));
const gone = await (await fetch(`${APP}/clip/${id}`)).text();
t.ok('the clip page now says it was deleted', /This clip was deleted/.test(gone));

// ---------------------------------------------------------------------------
section('8. Music has no ✂ CLIP');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/?podcast=${MUSIC}` });
const playAlbum = `document.querySelector('button[aria-label="Play album from the start"]')`;
if (await until(`!!(${playAlbum})`, 30000)) {
  await tap(playAlbum);
  await until(`!!document.querySelector(${JSON.stringify(MINI_BAR)})`, 15000);
  await wait(1200);
  const b2 = await js(`(() => { const d = ${q(MINI_BAR)}; const r = d.getBoundingClientRect(); return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: b2.x, y: b2.y, button: 'left', clickCount: 1 });
  }
  await wait(1200);
  await tap(`document.querySelector('button[aria-label="More actions for this episode"]')`);
  await until(`!!document.querySelector('[role=menu]')`, 5000);
  t.ok('a music track\'s ⋯ menu has no ✂ CLIP', await js(`!!document.querySelector('[role=menu]') && !document.querySelector('[data-clip-tile]')`));
} else {
  t.fail('the music album loads', 'no Play album button');
}

// SHOTS_DIR: the player's ⋯ menu at desktop width, with ✂ CLIP.
if (SHOTS) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}` });
  if (await until(`!!(${playBtn})`, 30000)) {
    await tap(playBtn);
    await wait(2500);
    const b3 = await js(`(() => { const d = ${q(MINI_BAR)}; if (!d) return null; const r = d.getBoundingClientRect(); return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
    if (b3) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: b3.x, y: b3.y, button: 'left', clickCount: 1 });
    await wait(1200);
    await tap(`document.querySelector('button[aria-label="More actions for this episode"]')`);
    await until(`!!document.querySelector('[data-clip-tile]')`, 10000);
    await wait(500);
    const { writeFileSync } = await import('node:fs');
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const data = r.result?.data ?? r.data;
    if (data) writeFileSync(`${SHOTS}/clip-row-desktop.png`, Buffer.from(data, 'base64'));
  }
}

t.equal('nothing threw', exceptions, []);
console.log(t.fails ? `\n${t.fails} clip check(s) FAILED.` : `\nAll ${t.count} clip checks passed.`);
await exit(t.fails ? 1 : 0);
