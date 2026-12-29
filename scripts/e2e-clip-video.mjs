// VIDEO CLIPS in a real browser (docs/feeds.md and docs/ui.md, "Video clips").
//
//   npm run e2e -- only clipvideo       # its parts side by side, and `--off` on the plain build
//
// ASKED FOR (Chad, 2026-12-28): "if you're on a video feed for a podcast and you're obviously
// clipping video, I feel like we could tag that somehow when we make the clip."
//
// The show is invented (scripts/fixed-feeds.mjs, VIDEO_SHOW), its videos are made here by ffmpeg,
// and nobody signs in. Rows go straight into a LOCAL Postgres; the script deletes them.
//
// WHAT IT PINS, at 390 x 844 (mobile: true), and at 1280 x 800 where the layout differs:
//   1. The clip maker shows the picture of an episode whose main file is a video, in the form and
//      in the transcript view, with every control on the screen; also at 375 x 553 and on desktop.
//      SAVE tags the clip `main`, with the file's address as the SERVER read it. The
//      "Clip saved" window makes the video, its bar moves with the read, and nothing closes the window by accident.
//   2. An episode with an extra video: a clip made on Video is tagged `alternate`; one made on
//      Audio has no tag. (`e2e:clipsapi` sends a false address.)
//   3. The clip page shows the art and asks for no video before ▶, the picture after it, from
//      START to END; and the picture goes to the bar when the page is left.
//   4. ▶ in a list starts the picture too. A video clip has a mark with a name; a sound clip none.
//   5. The listener's Audio or Video for the episode is what it was after a clip, also when the
//      switch was pressed in the clip. A sound clip of an extra-video episode plays as sound.
//   6. A video that is gone, and one that is too slow: the sound of the same stretch plays.
//   7. Another cut: the clip page says so, and the clip keeps its times. HLS: never a tag.
//   8. After the clip: KEEP LISTENING and Up Next go on, ⏭ gives the page its ▶ back, and the feed's
//      own video wins over the address in the clip. "Make a clip" keeps its episode when the player
//      goes on, and so does the "Clip saved" window.
//   `--off` (beta and www): no clip page and no trace on the episode.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { VIDEO_SHOW, fixedMedia, itemOf } from './fixed-feeds.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { madeOnce } from './made-once.mjs';

const APP = localAppUrl('http://localhost:3123');
const OFF = process.argv.includes('--off');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clipvideo\`.`);

const FILES = await madeOnce('clipvideo', (dir) => {
  const video = (name, sec, tone) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=10:duration=${sec}`, '-f', 'lavfi', '-i', `sine=frequency=${tone}:duration=${sec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart', join(dir, name)]);
  video('main.mp4', 240, 440);
  video('extra.mp4', 240, 550);
  video('longer.mp4', 300, 660);
});
FILES['slow-extra.mp4'] = FILES['extra.mp4'];
FILES['slow-main.mp4'] = FILES['main.mp4'];

const MAIN = itemOf(VIDEO_SHOW, 'Picture First');
const EXTRA = itemOf(VIDEO_SHOW, 'Sound First');
const CUT = itemOf(VIDEO_SHOW, 'Another Cut');
const GONE = itemOf(VIDEO_SHOW, 'Picture Gone');
const SLOW = itemOf(VIDEO_SHOW, 'Picture Slow');
const BOTH = itemOf(VIDEO_SHOW, 'Both Files');
const HLS = itemOf(VIDEO_SHOW, 'Streamed Picture');
const episodeUrl = (it) => `${APP}/?podcast=${VIDEO_SHOW.guid}&episode=${encodeURIComponent(it.guid)}`;

const t = checker();
/** `ONLY=3,4` runs those sections. Each one makes the clips it needs. */
const ONLY = process.env.ONLY?.split(',').map(Number);
const runs = (n) => !ONLY || ONLY.includes(n);
const section = (s) => console.log(`\n${s}`);
const media = await fixedMedia({ files: FILES });
const { page } = await launchChrome({ name: 'clipvideo', autoplay: true, args: ['--disable-gpu', ...media.args] });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => { if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)); });
await send('Page.enable'); await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 });
const PHONE = () => size(390, 844);
await PHONE();

const shot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await wait(400);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
};
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const click = (sel) => js(`(() => { const e = ${q(sel)}; if (!e) return false; e.click(); return true; })()`);
const type = (sel, v) => js(`(() => { const i = ${q(sel)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
/** What plays: the element that has a file and runs. */
const PLAYS = `(() => { const el = [...document.querySelectorAll('video, audio')].find((e) => e.currentSrc && e.hasAttribute('src') && !e.paused);
  return el ? { tag: el.tagName, t: el.currentTime, file: new URL(el.currentSrc).pathname } : null; })()`;
const plays = () => js(PLAYS);
const playsAt = (tag, from, to, ms = 30000) => until(`(() => { const p = ${PLAYS}; return !!p && p.tag === '${tag}' && p.t >= ${from} && p.t < ${to}; })()`, ms);
/** Is the picture drawn in this box: the <video> is in it, has a frame, and is not under a cover? */
const pictureIn = (box) => until(`(() => { const b = ${q(box)}; const v = b?.querySelector('video'); if (!v || !(v.videoWidth > 0) || v.readyState < 2) return false;
  const r = v.getBoundingClientRect(); return r.width > 60 && r.height > 30 && !b.querySelector('[data-picture-cover]'); })()`, 20000);
const seekVideo = async (s) => { for (let i = 0; i < 6; i++) { await js(`(() => { const v = document.querySelector('video'); v.currentTime = ${s}; })()`); await wait(500); if ((await js(`document.querySelector('video').currentTime`)) >= s - 0.6) return; } };
const stoppedAt = (tag, end) => until(`(() => { const e = document.querySelector('${tag}'); return e.paused && e.currentTime >= ${end - 0.3} && e.currentTime < ${end + 1.6}; })()`, 20000);
const go = async (url) => { await send('Page.navigate', { url }); };
let visits = 0;
/** A new visit, with nothing remembered. From a page with no player: that one
 *  writes its place again when it goes. */
const fresh = async (url) => { await go(`${APP}/llms.txt?${++visits}`); await until(`location.search === '?${visits}' && document.readyState === 'complete'`, 20000); await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:whats_new', 'x'); return 1; })()`); await go(url); };
const picks = () => js(`localStorage.getItem('bmb:play_as') ?? ''`);
const PLAY = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
const TOGGLE = (word) => `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => b.offsetParent && b.textContent.includes('${word}'))`;

/** Opens an episode, plays it and opens the full player. */
async function playEpisode(it) {
  await go(episodeUrl(it));
  if (!(await until(`!!(${PLAY})`, 30000))) return false;
  await js(`(${PLAY}).click()`);
  if (!(await until(`!!${PLAYS}`, 30000))) return false;
  await js(`${q(MINI_BAR)}.click()`);
  await wait(900);
  return true;
}
async function openSheet() {
  await click('button[aria-label="More actions for this episode"]');
  if (!(await until(`!!document.querySelector('[data-clip-tile]')`, 5000))) return false;
  await click('[data-clip-tile]');
  return until(`!!document.querySelector('[data-clip-sheet]')`, 5000);
}
const setRange = (s) => js(`(() => { const r = document.querySelector('[data-clip-sheet] input[type=range]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '${s}'); r.dispatchEvent(new Event('input', { bubbles: true })); })()`);
/** START and END by the sheet's own controls, a title, SAVE. The id of the new clip. */
async function saveClip(title, from, to) {
  for (const [at, box] of [[from, 'start'], [to, 'end']]) {
    await setRange(at);
    await until(`${q('[data-clip-now]')}?.innerText.trim() === '${Math.floor(at / 60)}:${String(at % 60).padStart(2, '0')}'`, 8000);
    await click(`[data-clip-set=${box}]`);
  }
  await type('[data-clip-title]', title);
  await wait(200);
  await click('[data-clip-save]');
  await until(`!!document.querySelector('[data-start-choice], [data-clip-saved]')`, 20000);
  if (await js(`!!document.querySelector('[data-start-guest]')`)) await click('[data-start-guest]');
  await until(`!!document.querySelector('[data-clip-saved]')`, 20000);
  return (await js(`${q('[data-clip-url]')}?.innerText ?? ''`)).split('/clip/')[1]?.trim();
}
const inWindow = (sel) => q(`[data-clip-saved] ${sel}`);
const dialogButton = (label) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim().toLowerCase() === '${label}')`;
/** The video in the "Clip saved" window. */
/** The podcast host waits until `__hostGo()`, so the work can be looked at. */
const holdHost = () => js(`(() => { window.__f ??= window.fetch; const wait = new Promise((r) => { window.__hostGo = r; }); window.fetch = (...a) => (/\\.mp4/.test(String(a[0]?.url ?? a[0])) && a[1]?.method !== 'HEAD' ? wait.then(() => window.__f(...a)) : window.__f(...a)); return 1; })()`);
async function saveInWindow(name, look) {
  await size(390, 664);
  await wait(300);
  await shot(`saved-${name}`);
  t.ok('the "Clip saved" window has the looks at once, and MAKE on the screen (390 x 664)', await js(`(() => { const b = ${inWindow('[data-save-make]')}.getBoundingClientRect(), box = ${q('[data-clip-saved]')}.getBoundingClientRect(); return !!${inWindow('input[name=look]:checked')} && b.top >= box.top && b.bottom <= Math.min(box.bottom, innerHeight); })()`));
  t.ok('...and it says how much data the video uses', await until(`/^Uses about [\\d.]+ (KB|MB) of data\\.$/.test(${inWindow('[data-save-data]')}?.innerText ?? '')`, 5000), await js(`${inWindow('[data-save-data]')}?.innerText ?? ''`));
  if (SHOTS) { await size(1280, 800); await shot(`saved-${name}-panel-desktop`); await size(390, 664); }
  await holdHost();
  await click(`[data-clip-saved] input[name=look][value=${look}]`);
  await click('[data-clip-saved] [data-save-make]');
  t.ok('MAKE works in the window', await until(`!!${inWindow('[role=progressbar]')}`, 5000));
  await js(`(() => { window.__bar = []; new MutationObserver(() => { const b = ${inWindow('[role=progressbar]')}; if (b) window.__bar.push([Number(b.getAttribute('aria-valuenow')), ${inWindow('[data-save-reading]')}.innerText]); }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-valuenow'] }); return 1; })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await js('history.back(), 1');
  await js(`${q('[data-clip-sheet]')}.closest('[role=dialog]').parentElement.click(), 1`);
  await wait(500);
  t.ok('...Escape, Back and a press beside it do not close it', await js(`!!${inWindow('[role=progressbar]')} && !(${dialogButton('stop the video')})`));
  for (const way of ['[data-clip-done]', '[data-clip-cancel]', '[data-clip-mine]']) {
    await click(way);
    t.ok(`...${way} asks first`, await until(`!!(${dialogButton('stop the video')})`, 5000));
    await js(`(${dialogButton('keep it going')}).click(), 1`);
    await until(`!(${dialogButton('stop the video')})`, 5000);
  }
  await js('window.__hostGo(), 1');
  t.ok('...the video is made there', await until(`!!${inWindow('[data-save-result] video')}`, 60000), await js(`${inWindow('[data-save-message]')}?.innerText ?? ''`));
  const bar = await js('window.__bar');
  t.ok('...the bar went up with the read and never back, and the words said how much of about how much', bar.every(([n], i) => !i || n >= bar[i - 1][0]) && bar.at(-1)[0] > 0 && bar.some(([n, s]) => n > 0 && /^Reading the episode, [\d.]+ [KM]B of about [\d.]+ [KM]B\.$/.test(s)), JSON.stringify([bar.map(([n]) => n).join(), ...new Set(bar.map(([, s]) => s))]));
  t.ok('...to save, and not to post: this clip is a guest\'s', await js(`!!${inWindow('[data-save-result] a[download]')} && !${inWindow('[data-post-open]')}`));
  await wait(400);
  await shot(`saved-${name}-made`);
  t.ok('...no sideways scroll', await js(`${q('[data-clip-saved]')}.scrollWidth <= ${q('[data-clip-saved]')}.clientWidth`));
  // Nobody saved it yet, so it would be lost. Back asked, and "Stay here" got the question again without end.
  await js('history.back(), 1');
  await wait(800);
  t.ok('...Back keeps the window and the video, with no question', await js(`!!${inWindow('[data-save-result] video')} && !(${dialogButton('leave without it')})`));
  await click('[data-clip-done]');
  t.ok('...Done asks while nobody saved the video', await until(`!!(${dialogButton('leave without it')})`, 5000));
  await shot(`saved-${name}-ask`);
  await js(`(${dialogButton('stay here')}).click(), 1`);
  await until(`!(${dialogButton('leave without it')})`, 5000);
  t.ok('...and the video is still there', await js(`!!${inWindow('[data-save-result] video')}`));
  await send('Page.setDownloadBehavior', { behavior: 'deny' });
  await click('[data-clip-saved] [data-save-result] a[download]');
  await wait(300);
  await click('[data-clip-done]');
  t.ok('...and once it is saved, Done closes the window with no question', await until(`!${q('[data-clip-sheet]')}`, 5000));
  await PHONE();
}
/** ⏭ of the player, also under a window. */
const NEXT = `[...document.querySelectorAll('button[aria-label^="Next"]')].find((b) => b.offsetParent && !b.disabled)?.click()`;
const stored = async (id) => (await (await fetch(`${APP}/api/clips/${id}`)).json()).clip;
/** Postgres gives the keys back in an order of its own. `'no clip'` is not `undefined`, which is a sound clip. */
const tagOf = (c) => { const v = c ? c.snapshot.video : 'no clip'; return v?.file ? { file: v.file, url: v.url, type: v.type } : v; };
/** Every control and field of the sheet that is off the screen, or under something. */
const lost = () => js(`[...document.querySelectorAll('[data-clip-sheet] button, [data-clip-sheet] input')].filter((e) => !e.closest('[data-clip-transcript]') && e.offsetParent).map((e) => {
  const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1 && (top === e || e.contains(top) || top?.contains(e)) ? null : (e.getAttribute('aria-label') || e.placeholder || e.textContent).trim().slice(0, 30); }).filter(Boolean)`);

let db;
const owner = randomBytes(32).toString('hex');
let rowN = 0;
/** A clip straight in the table, as the server stores it. */
async function row(it, title, video, more = {}) {
  const id = `e2evid${String(++rowN).padStart(4, '0')}`;
  await db.query(`insert into community_clips (id, owner_pubkey, owner_name, feed_guid, item_guid, enclosure_url, duration_sec, start_sec, end_sec, title, snapshot) values ($1,$2,'e2e',$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, owner, VIDEO_SHOW.guid, it.guid, it.enclosure, more.duration ?? 240, more.start ?? 100, more.end ?? 130, title,
      { episodeTitle: it.title, showTitle: VIDEO_SHOW.title, showArt: VIDEO_SHOW.image, ...(video ? { video: { file: video, url: more.url ?? (video === 'main' ? it.enclosure : it.alternates[0].source), type: 'video/mp4' } } : {}) }]);
  return id;
}
const playPage = async (id) => { await go(`${APP}/clip/${id}`); if (!(await until(`/PLAY CLIP/.test(${q('[data-clip-play]')}?.textContent ?? '')`, 30000))) return false; return click('[data-clip-play]'); };

if (OFF) {
  section('The switch off');
  await go(`${APP}/clip/e2evid0001`);
  await wait(2500);
  t.ok('no clip page', await js(`!document.querySelector('[data-clip-page], [data-clip-picture=page]')`));
  t.ok('the episode plays with its picture, as before', await playEpisode(MAIN) && await playsAt('VIDEO', 0, 30));
  await click('button[aria-label="More actions for this episode"]');
  await wait(800);
  t.ok('no ✂ CLIP, no mark, no clip words', await js(`!document.querySelector('[data-clip-tile], [data-clip-video-mark], [data-clip-picture]')`));
  t.equal('nothing threw', exceptions, []);
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  media.close();
  await exit(t.fails ? 1 : 0);
}

const DB_URL = localDbUrl();
if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); await exit(2); }
db = new pg.Client({ connectionString: DB_URL });
await db.connect();
const made = [];
try {
  if (runs(1)) {
    section('1. A clip of an episode whose main file is a video');
    await fresh(`${APP}/privacy`);
    t.ok('the episode starts with its picture', await playEpisode(MAIN) && await playsAt('VIDEO', 0, 60), JSON.stringify(await plays()));
    t.ok('✂ CLIP opens the sheet', await openSheet());
    t.ok('the clip maker shows the picture', await pictureIn('[data-clip-picture=sheet]'));
    t.ok('...and it plays on', await playsAt('VIDEO', 0, 60, 3000));
    await click('[data-clip-toggle]');
    await wait(300);
    await shot('maker-phone');
    t.equal('every control is on the screen (390 x 844)', await lost(), []);
    t.ok('the transcript peek is there', await js(`(() => { const r = ${q('[data-clip-lines-open]')}.getBoundingClientRect(); return r.height >= 44 && r.bottom <= innerHeight; })()`));
    // About 36 px more for the rows of a signed-in maker, 81 px for the safe areas of an installed iPhone.
    t.ok('...with room for a signed-in maker on an installed iPhone', await js(`${q('[data-clip-lines-open]')}.parentElement.getBoundingClientRect().height >= 48 + 36 + 81`), await js(`${q('[data-clip-lines-open]')}.parentElement.getBoundingClientRect().height`));
    await click('[data-clip-lines-open]');
    await wait(500);
    t.ok('the transcript view keeps the picture', await pictureIn('[data-clip-picture=sheet]'));
    await shot('maker-phone-lines');
    t.equal('...and every control', await lost(), []);
    t.ok('...and the lines have at least 40% of the screen', await js(`${q('ol[data-clip-transcript]')}.getBoundingClientRect().height >= innerHeight * 0.4`), await js(`${q('ol[data-clip-transcript]')}.getBoundingClientRect().height + ' of ' + innerHeight`));
    await click('[data-clip-lines-back]');
    await wait(400);
    for (const [w, h] of [[375, 667], [375, 553], [320, 568], [360, 800], [375, 812], [1280, 800], [1280, 640]]) {
      await size(w, h);
      await wait(700);
      t.equal(`${w} x ${h}: every control is on the screen`, await lost(), []);
      t.ok(`${w} x ${h}: the picture is there`, await pictureIn('[data-clip-picture=sheet]'));
      const [hint, room] = await js(`(() => { const i = ${q('[data-clip-title]')}; const s = getComputedStyle(i); const e = document.createElement('span'); e.textContent = i.placeholder;
        Object.assign(e.style, { position: 'fixed', whiteSpace: 'pre', fontFamily: s.fontFamily, fontSize: s.fontSize, letterSpacing: s.letterSpacing }); document.body.append(e);
        const w = e.getBoundingClientRect().width; e.remove(); return [w, i.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)]; })()`);
      // At 320 px the last letters of the hint are cut; the field's name says it whole.
      t.ok(`${w} x ${h}: the title field shows its hint`, hint <= room + (w === 320 ? 24 : 0.5), `${hint} px in ${room} px`);
      if (w < 600 && h > 760) t.ok(`${w} x ${h}: a high screen has the big picture over the title`, await js(`(() => { const p = ${q('[data-clip-picture=sheet]')}.getBoundingClientRect(); return p.height > 110 && p.bottom <= ${q('[data-clip-title]')}.getBoundingClientRect().top; })()`));
      t.ok(`${w} x ${h}: no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
      await shot(`maker-${w}x${h}`);
    }
    await PHONE();
    await wait(500);
    // Typed on a video clip too, over a picture that is paused (Chad, 2026-12-29).
    for (const [box, v] of [['start', '1:05'], ['end', '1:17']]) {
      await js(`${q(`[data-clip-value=${box}]`)}.focus()`);
      await send('Input.insertText', { text: v });
    }
    await js(`document.activeElement.blur()`);
    t.equal('START and END can be typed with the picture on', await js(`['start', 'end'].map((b) => document.querySelector('[data-clip-value=' + b + ']').value)`), ['1:05', '1:17']);
    const main = await saveClip('Main picture', 60, 72);
    made.push(main);
    const mainRow = main ? await stored(main) : null;
    t.equal('the clip is tagged with the main file', tagOf(mainRow), { file: 'main', url: MAIN.enclosure, type: 'video/mp4' });
    await saveInWindow('video', 'original');
  }
  if (runs(2)) {
    section('2. An episode with an extra video');
    await fresh(`${APP}/privacy`);
    t.ok('it starts with the sound', await playEpisode(EXTRA) && await playsAt('AUDIO', 0, 60), JSON.stringify(await plays()));
    t.ok('the sheet opens', await openSheet());
    t.ok('no picture in the maker on Audio', await js(`!document.querySelector('[data-clip-picture=sheet]')`));
    const sound = await saveClip('Only the sound', 60, 72);
    made.push(sound);
    t.equal('a clip made on Audio has no tag', tagOf(await stored(sound)), undefined);
    t.ok('...and the "Clip saved" window has the panel of a sound clip: the cover, square or tall', await until(`!!${q('[data-clip-saved] [data-save-make]')}`, 5000) && await js(`[...document.querySelectorAll('input[name=look]')].map((i) => i.value).join()`) === 'sound,sound-tall');
    await click('[data-clip-done]');
    await wait(600);
    await js(`(${TOGGLE('Video')}).click()`);
    t.ok('Video is on', await playsAt('VIDEO', 0, 240));
    t.ok('the sheet opens again', await openSheet());
    t.ok('...with the picture', await pictureIn('[data-clip-picture=sheet]'));
    const extra = await saveClip('Extra picture', 90, 102);
    made.push(extra);
    t.equal('a clip made on Video is tagged with the alternate', tagOf(await stored(extra)), { file: 'alternate', url: EXTRA.alternates[0].source, type: 'video/mp4' });
  }
  if (runs(3)) {
    section('3. The clip page');
    const extra = await row(EXTRA, 'Extra picture', 'alternate', { start: 90, end: 102 });
    await fresh(`${APP}/privacy`);
    media.asked.length = 0;
    await go(`${APP}/clip/${extra}`);
    t.ok('PLAY CLIP is ready', await until(`/PLAY CLIP/.test(${q('[data-clip-play]')}?.textContent ?? '')`, 30000));
    await wait(1500);
    t.ok('the art stands in the picture\'s place', await js(`(() => { const b = ${q('[data-clip-picture=page]')}; return !!b && !b.querySelector('video') && !!b.querySelector('img'); })()`));
    t.equal('no video was asked for before ▶', media.asked.filter((p) => p.endsWith('.mp4')), []);
    await shot('page-phone-before');
    const box0 = await js(`JSON.stringify(${q('[data-clip-picture=page]')}?.getBoundingClientRect() ?? null)`);
    await click('[data-clip-play]');
    t.ok('▶ plays the extra video from START', await playsAt('VIDEO', 89.5, 95), JSON.stringify(await plays()));
    t.ok('...in the page', await pictureIn('[data-clip-picture=page]'));
    t.equal('...and nothing moved', await js(`JSON.stringify(${q('[data-clip-picture=page]')}?.getBoundingClientRect() ?? null)`), box0);
    t.equal('no audio file was asked for', media.asked.filter((p) => p === new URL(EXTRA.enclosure).pathname), []);
    await shot('page-phone-playing');
    await seekVideo(99);
    t.ok('it stops at END', await stoppedAt('video', 102), JSON.stringify(await js(`document.querySelector('video').currentTime`)));
    await click('[data-clip-play]');
    t.ok('▶ again plays it again', await playsAt('VIDEO', 89.5, 95));
    await size(1280, 800);
    await wait(600);
    t.ok('desktop: PLAY CLIP is on the screen, over the bar', await js(`(() => { scrollTo(0, 0); return ${q('[data-clip-play]')}.getBoundingClientRect().bottom <= ${q('[data-mini-player]')}.getBoundingClientRect().top; })()`));
    t.ok('desktop: the picture', await pictureIn('[data-clip-picture=page]'));
    t.ok('...and no sideways scroll', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
    await shot('page-desktop-playing');
    await PHONE();
    await js(`${q(MINI_BAR)}.click()`);
    await wait(900);
    t.ok('the full player takes the picture', await pictureIn('.video-stage'));
    await js(`history.back()`);
    await wait(900);
    t.ok('...and gives it back to the page', await pictureIn('[data-clip-picture=page]'));
    await js(`[...document.querySelectorAll('nav a')].find((a) => a.offsetParent && new URL(a.href).pathname === '/podcasts')?.click()`);
    t.ok('another page: the bar has the picture, and it plays on', await until(`location.pathname.startsWith('/podcasts') && !!document.querySelector('[data-mini-player] video')?.videoWidth`, 20000) && !!(await plays()), JSON.stringify(await plays()));
  }
  if (runs(4)) {
    section('4. The lists');
    const main = await row(MAIN, 'Main picture', 'main', { start: 60, end: 72 });
    const extra = await row(EXTRA, 'Extra picture', 'alternate', { start: 90, end: 102 });
    const sound = await row(EXTRA, 'Only the sound', null, { start: 60, end: 72 });
    const old = await row(EXTRA, 'An old clip', null);
    const oldMain = await row(MAIN, 'An old clip of a video', null);
    await fresh(`${APP}/clips`);
    await until(`document.querySelectorAll('[data-clip-row]').length >= 5`, 30000);
    const mark = (id) => js(`${q(`[data-clip-row="${id}"]`)}?.querySelector('[data-clip-video-mark]')?.textContent.trim() ?? null`);
    t.equal('the mark: on the video clips only', [await mark(main), await mark(extra), await mark(sound), await mark(old), await mark(oldMain)], ['Video clip', 'Video clip', null, null, null]);
    t.ok('...inside the link that names the row', await js(`/Video clip/.test(${q(`[data-clip-row-link="${extra}"]`)}.textContent)`));
    await shot('list-phone');
    await click(`[data-clip-row-play="${extra}"]`);
    t.ok('▶ in a list plays the picture from START', await playsAt('VIDEO', 89.5, 95), JSON.stringify(await plays()));
    await click(`[data-clip-row-play="${sound}"]`);
    t.ok('a sound clip of the same episode then plays as sound', await playsAt('AUDIO', 59.5, 65), JSON.stringify(await plays()));
    await click(`[data-clip-row-play="${extra}"]`);
    t.ok('...and the video clip as video again', await playsAt('VIDEO', 89.5, 95), JSON.stringify(await plays()));
    await click(`[data-clip-row-play="${old}"]`);
    t.ok('an old clip plays as it did', await playsAt('AUDIO', 99.5, 105), JSON.stringify(await plays()));
    await click(`[data-clip-row-play="${oldMain}"]`);
    t.ok('...and one of a video-first episode with its picture, as it did', await playsAt('VIDEO', 99.5, 105), JSON.stringify(await plays()));
  }
  if (runs(5)) {
    section('5. The listener\'s own choice stays');
    const main = await row(MAIN, 'Main picture', 'main', { start: 60, end: 72 });
    await fresh(`${APP}/privacy`);
    await playEpisode(MAIN);
    await js(`(${TOGGLE('Audio')}).click()`);
    t.ok('he picks Audio for the episode', await until(`/audio/.test(localStorage.getItem('bmb:play_as') ?? '')`, 5000));
    const before = await picks();
    await playPage(main);
    t.ok('a video clip of it plays with the picture', await playsAt('VIDEO', 59.5, 65), JSON.stringify(await plays()));
    await js(`${q(MINI_BAR)}.click()`);
    await wait(900);
    await js(`(${TOGGLE('Audio')}).click()`);
    t.ok('Audio in the clip plays the sound at the same place', await until(`(() => { const p = ${PLAYS}; const v = document.querySelector('video'); return !!p && p.t >= 60 && p.t < 72.5 && ${TOGGLE('Audio')}.getAttribute('aria-pressed') === 'true'; })()`, 15000), JSON.stringify(await plays()));
    await js(`(${TOGGLE('Video')}).click()`);
    await js(`(() => { document.querySelectorAll('video, audio').forEach((e) => { if (!e.paused) e.currentTime = 70; }); })()`);
    t.ok('...and the clip still stops at END', await until(`!${PLAYS}`, 15000) && await js(`[...document.querySelectorAll('video, audio')].some((e) => e.currentTime >= 71.7 && e.currentTime < 73.6)`), await js(`JSON.stringify([...document.querySelectorAll('video, audio')].map((e) => e.currentTime))`));
    await playPage(main);
    await until(`!!${PLAYS}`, 15000);
    await js(`${q(MINI_BAR)}.click()`);
    await wait(900);
    t.ok('...and Video the picture again', await until(`${TOGGLE('Video')}.getAttribute('aria-pressed') === 'true'`, 15000));
    await seekVideo(70);
    t.ok('...which stops at END too', await stoppedAt('video', 72));
    t.equal('his choice for the episode is as it was', await picks(), before);
    await playEpisode(MAIN);
    t.ok('...and the episode still starts as Audio', await until(`${TOGGLE('Audio')}?.getAttribute('aria-pressed') === 'true'`, 10000));
  }
  if (runs(6)) {
    section('6. A video that is gone, or too slow');
    const gone = await row(GONE, 'Gone', 'alternate');
    await fresh(`${APP}/privacy`);
    await playPage(gone);
    t.ok('gone: the sound of the same stretch plays', await playsAt('AUDIO', 99.5, 108), JSON.stringify(await plays()));
    t.ok('...and the art is back', await until(`!${q('[data-clip-picture=page]')}?.querySelector('video')`, 5000));
    await js(`(() => { document.querySelector('audio').currentTime = 128; })()`);
    t.ok('...and it stops at END', await stoppedAt('audio', 130));
    const slow = await row(SLOW, 'Slow', 'alternate');
    await fresh(`${APP}/privacy`);
    await playPage(slow);
    t.ok('too slow: the sound of the same stretch plays', await playsAt('AUDIO', 99.5, 108, 45000), JSON.stringify(await plays()));
    await js(`${q(MINI_BAR)}.click()`);
    await wait(900);
    await js(`${TOGGLE('Video')}.click()`);
    // Past SLOW_WAIT_MS (8 s), with room for the count to start.
    await wait(14000);
    t.ok('...and a press on Video is not taken back', await js(`${TOGGLE('Video')}.getAttribute('aria-pressed') === 'true'`), JSON.stringify(await plays()));
    t.equal('...and is no choice for the episode', JSON.parse(await picks() || '{}').picks ?? {}, {});
    await js(`${TOGGLE('Audio')}.click()`);
    await playsAt('AUDIO', 99.5, 129);
    await js(`(() => { document.querySelector('audio').currentTime = 128; })()`);
    t.ok('...and it stops at END', await stoppedAt('audio', 130));
    // `holdsSound`: the download of a video with an audio file beside it is that audio file.
    for (const [what, it, file] of [['an extra video', SLOW, 'alternate'], ['a main video', BOTH, 'main']]) {
      const id = await row(it, `Slow, ${what}`, file);
      await fresh(`${APP}/privacy`);
      await playEpisode(it);
      await click('button[aria-label="More actions for this episode"]');
      await wait(500);
      await js(`[...document.querySelectorAll('[role="menu"] button')].find((b) => /DOWNLOAD/.test(b.textContent))?.click()`);
      t.ok(`${what}: the sound is downloaded`, await until(`/✓\\s*DOWNLOAD/.test(document.querySelector('[role="menu"]')?.textContent ?? '')`, 30000), await js(`document.querySelector('[role="menu"]')?.textContent.slice(0, 300)`));
      await playPage(id);
      t.ok('...too slow: the sound on the device plays', await until(`(() => { const e = document.querySelector('audio'); return !!e && !e.paused && e.currentSrc.startsWith('blob:') && e.currentTime >= 99.5 && e.currentTime < 108; })()`, 45000), JSON.stringify(await plays()));
    }
  }
  if (runs(7)) {
    section('7. Another cut, and a stream');
    const extra = await row(EXTRA, 'Extra picture', 'alternate', { start: 90, end: 102 });
    await row(EXTRA, 'Only the sound', null, { start: 60, end: 72 });
    const cut = await row(CUT, 'Cut', 'alternate', { duration: 300, start: 250, end: 262 });
    await fresh(`${APP}/privacy`);
    await playPage(cut);
    t.ok('the clip keeps the times of its own file', await playsAt('VIDEO', 249.5, 256), JSON.stringify(await plays()));
    t.ok('the page says that the other file is another cut', await until(`/different length/i.test(${q('[data-clip-cut]')}?.textContent ?? '')`, 5000));
    t.ok('...and not that the episode changed', await js(`!document.querySelector('[data-clip-drift]')`));
    await shot('page-phone-cut');
    await fresh(`${APP}/privacy`);
    await playPage(extra);
    await playsAt('VIDEO', 89.5, 95);
    t.ok('two files of one length: no such line', await js(`!document.querySelector('[data-clip-cut], [data-clip-drift]')`));
    await playEpisode(HLS);
    await openSheet();
    const hls = await saveClip('Of a stream', 10, 20);
    made.push(hls);
    t.equal('an episode whose picture is a stream makes a sound clip', tagOf(await stored(hls)), undefined);
    const xml = await (await fetch(`${APP}/feeds/clips.xml`)).text();
    t.ok('the RSS feed names the file that the times belong to', xml.includes(`${CUT.alternates[0].source}#t=250,262`) && xml.includes(`${EXTRA.enclosure.replace(/&/g, '&amp;')}#t=60,72`));
  }
  if (runs(8)) {
    section('8. After the clip');
    const extra = await row(EXTRA, 'Extra picture', 'alternate', { start: 90, end: 102 });
    const sound = await row(EXTRA, 'Only the sound', null, { start: 60, end: 72 });
    const stale = await row(EXTRA, 'An older address', 'alternate', { url: CUT.alternates[0].source });
    // Up Next goes on from an episode that is IN it, so the clip's own episode goes in first.
    const queueBoth = async () => {
      await fresh(`${APP}/privacy`);
      for (const it of [EXTRA, MAIN]) {
        await go(episodeUrl(it));
        const ADD = `[...document.querySelectorAll('button[aria-label^="Add "][aria-label$=" to the queue"]')].find((b) => b.offsetParent && b.getAttribute('aria-label').includes('${it.title}'))`;
        if (!(await until(`!!${q('button[aria-label="More actions"]')} && document.body.innerText.includes('${it.title}')`, 30000))) return false;
        await click('button[aria-label="More actions"]');
        if (!(await until(`!!(${ADD})`, 10000))) return false;
        await js(`(${ADD}).click()`);
        await wait(500);
      }
      return true;
    };
    t.ok('the episode and another one are in Up Next', await queueBoth());
    await go(`${APP}/clips`);
    await until(`document.querySelectorAll('[data-clip-row]').length >= 3`, 30000);
    await click(`[data-clip-row-play="${sound}"]`);
    await playsAt('AUDIO', 59.5, 65);
    await click(`[data-clip-row-play="${extra}"]`);
    t.ok('a video clip after a sound clip', await playsAt('VIDEO', 89.5, 95), JSON.stringify(await plays()));
    await seekVideo(100.5);
    t.ok('it stops at END', await stoppedAt('video', 102));
    await js(`document.querySelector('[data-mini-player] button[aria-label="Play"]').click()`);
    t.ok('▶ again: the episode plays on', await playsAt('VIDEO', 101, 110), JSON.stringify(await plays()));
    await seekVideo(238.5);
    t.ok('its end goes on to Up Next', await until(`(() => { const p = ${PLAYS}; return !!p && p.file === '/main.mp4'; })()`, 20000), JSON.stringify(await plays()));

    await queueBoth();
    await playPage(extra);
    t.ok('the clip page plays', await playsAt('VIDEO', 89.5, 95) && await js(`/PAUSE/.test(${q('[data-clip-play]')}.textContent)`));
    await js(`${q(MINI_BAR)}.click()`);
    await wait(900);
    await js(`[...document.querySelectorAll('button[aria-label^="Next"]')].find((b) => b.offsetParent && !b.disabled)?.click()`);
    t.ok('⏭ goes to Up Next', await until(`(() => { const p = ${PLAYS}; return !!p && p.file === '/main.mp4'; })()`, 20000), JSON.stringify(await plays()));
    t.ok('...and the clip page has ▶ and its art again', await js(`/PLAY CLIP/.test(${q('[data-clip-play]')}.textContent) && !${q('[data-clip-picture=page]')}.querySelector('video')`));

    // "Make a clip" over a player that goes on to another episode: SAVE put the old times on the new one.
    const NEXT_PLAYS = `(() => { const p = ${PLAYS}; return !!p && p.file === '/main.mp4'; })()`;
    const leaveIt = async () => {
      await queueBoth();
      t.ok('the first episode plays, and "Make a clip" is open', await playEpisode(EXTRA) && await playsAt('AUDIO', 0, 60) && await openSheet());
      for (const [box, v] of [['start', '1:05'], ['end', '1:17']]) {
        await js(`${q(`[data-clip-value=${box}]`)}.focus()`);
        await send('Input.insertText', { text: v });
      }
      await js('document.activeElement.blur(), 1');
      await type('[data-clip-title]', 'Stays on its episode');
      await js(NEXT);
      t.ok('...the player goes on under it', await until(NEXT_PLAYS, 20000), JSON.stringify(await plays()));
    };
    await leaveIt();
    t.ok('...the window names its own episode, and says that the player left', await until(`(() => { const s = ${q('[data-clip-sheet]')}; return s.innerText.includes(${JSON.stringify(EXTRA.title)}) && !s.innerText.includes(${JSON.stringify(MAIN.title)}) && /The player went on/.test(${q('[data-clip-left-line]')}?.innerText ?? '') && !!${q('[data-clip-left]')}; })()`, 5000), await js(`${q('[data-clip-sheet]')}?.innerText`));
    t.equal('...it does not take the time or the picture of the other episode', await js(`[...document.querySelectorAll('[data-clip-set]')].map((b) => b.disabled).concat(!!document.querySelector('[data-clip-picture=sheet]'))`), [true, true, false]);
    await size(390, 664);
    await shot('maker-left');
    await PHONE();
    await click('[data-clip-save]');
    await until(`!!document.querySelector('[data-start-choice], [data-clip-saved]')`, 20000);
    if (await js(`!!document.querySelector('[data-start-guest]')`)) await click('[data-start-guest]');
    await until(`!!document.querySelector('[data-clip-saved]')`, 20000);
    t.ok('the player is still on the next one', await js(NEXT_PLAYS), JSON.stringify(await plays()));
    const keptId = (await js(`${q('[data-clip-url]')}?.innerText ?? ''`)).split('/clip/')[1]?.trim();
    made.push(keptId);
    const keptClip = keptId ? await stored(keptId) : null;
    t.equal('SAVE while the player is on the next one: the clip is on the first episode', keptClip && [keptClip.itemGuid, keptClip.enclosureUrl, keptClip.snapshot.episodeTitle, keptClip.startSec, keptClip.endSec, keptClip.title, keptClip.snapshot.video ?? null],
      [EXTRA.guid, EXTRA.enclosure, EXTRA.title, 65, 77, 'Stays on its episode', null]);

    await leaveIt();
    t.equal('...no line of the transcript looks as if it plays', await js(`document.querySelectorAll('[data-clip-cue].text-bolt').length`), 0);
    await js(`${q('[data-clip-hush]')}.focus(), 1`);
    await click('[data-clip-hush]');
    t.ok('❚❚ stops the other episode, and the window stays', await until(`!(${PLAYS}) && !!${q('[data-clip-left]')}`, 5000));
    t.ok('...with the focus in it, though ❚❚ is gone', await until(`!${q('[data-clip-hush]')} && document.activeElement === ${q('[data-clip-return]')}`, 3000), await js('document.activeElement?.outerHTML.slice(0, 120)'));
    await click('[data-clip-return]');
    t.ok('PLAY THIS EPISODE goes back to it, at START', await playsAt('AUDIO', 64.5, 75), JSON.stringify(await plays()));
    t.ok('...with the focus still in the window', await until(`${q('[data-clip-sheet]')}.contains(document.activeElement)`, 3000));
    t.ok('...with NOW and the player again', await until(`!${q('[data-clip-left]')} && !document.querySelector('[data-clip-set]:disabled')`, 5000));
    t.equal('...and the times as they were', await js(`['start', 'end'].map((b) => document.querySelector('[data-clip-value=' + b + ']').value)`), ['1:05', '1:17']);

    // The "Clip saved" window over a player that goes on to another episode: the video is still the clip's.
    await queueBoth();
    t.ok('the first episode plays, with the next one in Up Next', await playEpisode(EXTRA) && await playsAt('AUDIO', 0, 60), JSON.stringify(await plays()));
    t.ok('a sound clip of it', await openSheet() && !!made.push(await saveClip('Stays itself', 60, 72)));
    await until(`!!${inWindow('[data-save-make]')}`, 5000);
    await js(`(() => { window.__read = []; const f = window.fetch; window.fetch = (...a) => { const u = String(a[0]?.url ?? a[0]); if (/^https?:/.test(u) && !u.startsWith(location.origin)) window.__read.push(new URL(u).pathname); return f(...a); }; })()`);
    await js(NEXT);
    t.ok('...the player goes on under the window', await until(`(() => { const p = ${PLAYS}; return !!p && p.file === '/main.mp4'; })()`, 20000), JSON.stringify(await plays()));
    await js('window.__read.length = 0, 1');
    await click('[data-clip-saved] [data-save-make]');
    const file = new URL(EXTRA.enclosure).pathname;
    t.ok('...and the video is made of the clip\'s own file', await until(`window.__read.includes(${JSON.stringify(file)})`, 20000) && !(await js(`window.__read.includes('/main.mp4')`)), JSON.stringify(await js('window.__read')));

    // "See all my clips" with "Stop the video" must arrive there: the question's own step back undid it.
    await fresh(`${APP}/privacy`);
    await playEpisode(MAIN);
    await openSheet();
    made.push(await saveClip('Stopped', 60, 72));
    await until(`!!${inWindow('[data-save-make]')}`, 5000);
    await holdHost();
    await click('[data-clip-saved] [data-save-make]');
    await until(`!!${inWindow('[role=progressbar]')}`, 5000);
    await click('[data-clip-mine]');
    await until(`!!(${dialogButton('stop the video')})`, 5000);
    await js(`(${dialogButton('stop the video')}).click(), 1`);
    t.ok('"See all my clips", "Stop the video": the page opens and the window is shut', await until(`location.pathname === '/podcasts/clips' && !${q('[data-clip-sheet]')}`, 15000), await js('location.pathname'));
    await wait(1200);
    t.equal('...and it stays there', await js('location.pathname'), '/podcasts/clips');

    await fresh(`${APP}/privacy`);
    await playPage(stale);
    t.ok('the feed names another video now: that one plays, in the clip', await until(`(() => { const p = ${PLAYS}; return !!p && p.file === '/extra.mp4' && p.t >= 99.5 && p.t < 112; })()`, 20000), JSON.stringify(await plays()));
    await seekVideo(128.5);
    t.ok('...and stops at END', await stoppedAt('video', 130));
  }

  t.equal('nothing threw', exceptions, []);
} catch (e) {
  t.fail('the script ran to its end', String(e?.stack ?? e));
} finally {
  await db.query('delete from community_clips where owner_pubkey = $1 or id = any($2)', [owner, made.filter(Boolean)]);
  await db.end();
  media.close();
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
