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
//   2. NOW beside START or END sets it to the time playing now; no ±1s in the boxes (the
//      sheet's −1 skip, then NOW, fine-tunes); the length
//      follows. Every control of the sheet is at least 44 x 44 (NOW and ▶
//      are 38 to 42 wide on a phone, so that 1:02:03 fits); no sideways scroll.
//  2b. START and END can be typed (Chad, 2026-12-29: "I can't edit the time for the clip"):
//      5:45, 1:02:03 or digits alone (200 is 2:00), the point of a phone's number keys as the colon. A time that
//      cannot be read, or is past the end, leaves the old one and says why, also when SAVE is
//      the next press. Escape takes back what was typed. The boxes do not make the sheet higher,
//      and what is typed and its words stand above a phone's keyboard, also in the transcript view.
//   3. A clip over 5 minutes, NO TITLE (empty or spaces only; Chad, 2026-12-16: "for clips
//      in alpha require a title"), a title over 100 characters and an nsec in the title are
//      refused on the page, with words, before any request. The title rule is quiet until
//      the first SAVE; that SAVE focuses the field and marks it aria-invalid.
//   4. ▶ beside END plays the last 3 seconds and the player PAUSES at END, and the
//      clip's playback writes no resume place.
//   5. Cancel with changes asks first: Keep editing keeps the sheet, Discard closes it.
//   6. Signed out with no key, SAVE asks "Do you have Nostr?" in clip words; I DON'T
//      HAVE NOSTR saves with the browser key, and the sheet shows /clip/<id>. "See all my
//      clips" lands on /podcasts/clips and stays, with the sheet and the player closed; Done
//      closes a saved sheet (7d saves a second clip for it).
//   6b. Signed out, the sheet asks for an optional name (16px, 44 high) and says where it
//      shows; the clip page, the Clips tab and New clips show "Clipped by
//      <name>" and no "not verified"; a maker key WITH a kind:0 shows the profile's name instead, linked
//      to /npub/<npub> (that profile is put in the app's own kind:0 cache). No ⚡ ZAP for the
//      typed name, nor on the clip this browser's guest key made (e2e:clipzap has the rest).
//   7. /clip/<id> shows the title, the times and the og tags; PLAY CLIP plays from START
//      and pauses at END; a press of play after that continues the episode.
//   8. The episode page's Clips tab lists the clip and its ▶ plays it; My clips lists
//      the guest clip; Podcasts › Clips lists it under New clips and My clips, and DELETE
//      (after a confirm) removes it from both, and its page says so.
//  7d. With a transcript, the phone's sheet has two views (Chad, 2026-12-24: "the transcript
//      box is really small and it's hard to kinda scroll through"): the form with a few lines
//      under it, and the transcript view that a tap or a swipe on those lines opens. In the
//      transcript view the lines have at least half of the sheet at 390 x 844 and room for
//      at least 5 at 375 x 667, the title, START, END, the length, SAVE and the player are on the
//      screen, and two found lines stay above a keyboard. ‹ Back and the browser's back show
//      the form again, with everything as it was. A finger's scroll is never undone by the
//      playback; "Now" goes back to the line playing. START and END from two lines, SAVE.
//   9. A music album has no ✂ CLIP.
//  10. Nothing throws.
// Not here: a signed-in save (a real signer; e2e:clipnostr and e2e:cliphidename), the clip
// page's lines (e2e:clippage), a real iPhone (its momentum scroll and its keyboard).
//
//   COMMUNITY_DB_URL=<LOCAL postgres> NEXT_PUBLIC_CLIPS=on npm run dev -- -p 3123
//   APP_URL=http://localhost:3123 npm run e2e:clips               # --headed to watch
//
// It needs the network (Podcast Index through the app's routes) and a LOCAL Postgres
// with scripts/community-schema.sql applied: it saves two clips and deletes both. Never
// point it at the real community database.
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

// It writes a clip, so it refuses a non-local APP_URL (alpha's would land in the real DB).
const APP = localAppUrl('http://localhost:3123');
/** Bowl After Bowl 456: over two hours, a podcast with its own guids. */
const POD = '2d418249-453a-5714-8abc-5b657570b641';
const EPISODE_GUID = 'https://bowlafterbowl.com/episodes/episode-456/';
/** Chad and Reed (candr) 017, which has a transcript. */
const CANDR = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const CANDR_017 = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';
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
const timeIn = (box) => js(`${q(`[data-clip-value=${box}]`)}?.value ?? ''`);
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
const startShown = await timeIn('start');
const toSec = (l) => l.split(':').reduce((a, x) => a * 60 + Number(x), 0);
t.ok('START is the time playing (±2 s: the store keeps whole seconds at 1 Hz)', Math.abs(toSec(startShown) - now0) <= 2, `${startShown} vs ${now0}`);
t.equal('END is 30 s later', toSec(await timeIn('end')) - toSec(startShown), 30);
// Pause with the sheet's own ▶/❚❚, so the steps below read a still playhead.
await tap(q('[data-clip-toggle]'));
t.ok('the sheet\'s ❚❚ pauses', await until(`document.querySelector('audio')?.paused === true`, 5000));
t.equal('the length reads 0:30', await text('[data-clip-length]'), 'Length 0:30');

// ---------------------------------------------------------------------------
section('2. NOW sets START / END to the time playing; −1 then NOW; sizes');
// ---------------------------------------------------------------------------
await seekSheet(700);
await tap(q('[data-clip-set=end]'));
await wait(200);
t.equal('NOW beside END sets it to now', await timeIn('end'), label(700));
await seekSheet(690);
await tap(q('[data-clip-set=start]'));
await wait(200);
t.equal('NOW beside START sets it to now', await timeIn('start'), label(690));
// The boxes hold the label, the time and ▶ only (Chad, 2026-12-12: the ±1s took too much room).
t.equal('each box has two buttons (NOW, ▶), no ±1s', await js(`[...document.querySelectorAll('[data-clip-box]')].map(b => b.querySelectorAll('button').length)`), [2, 2]);
// Paused, so the clock stays where −1 puts it (it is a playing episode otherwise).
if (!(await audio()).paused) { await tap(q('[data-clip-toggle]')); await until(`document.querySelector('audio').paused`, 5000); }
await seekSheet(690);
// A DOM click: in dev the Next "1 Issue" pill sits over the bottom-left −10 / −1 buttons.
await js(`${q('[data-clip-sheet] button[aria-label="Back 1 second"]')}.click(); 1`);
// The sheet's own clock reads the store, which follows the element at 1 Hz: wait for it.
await until(`(${q('[data-clip-now]')}?.innerText ?? '').trim() === ${JSON.stringify(label(689))}`, 10000);
await tap(q('[data-clip-set=start]'));
await wait(200);
t.equal('−1 below, then NOW beside START, sets START one second earlier', await timeIn('start'), label(689));
t.equal('the length follows', await text('[data-clip-length]'), 'Length 0:11');
const small = await js(`(() => [...document.querySelectorAll('[data-clip-sheet] button, [data-clip-sheet] select, [data-clip-value]')]
  .filter(b => b.offsetParent).map(b => { const r = b.getBoundingClientRect(); return { t: (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height), least: b.closest('[data-clip-box]') ? 40 : 44 }; })
  .filter(b => b.w < b.least || b.h < 44))()`);
t.equal('every control is at least 44 x 44 (NOW and ▶ in the boxes: 40 wide)', small, []);
t.ok('no sideways scroll', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
const onScreen = await js(`(() => { const r = ${q('[data-clip-sheet]')}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1; })()`);
t.ok('the sheet is wholly on the screen', onScreen);
// Every clip is public (Chad, 2026-12-12): no Public / Link only choice in the sheet.
t.ok('the sheet has no Public / Link only choice', await js(`!document.querySelector('[data-clip-sheet] select') && !/Link only/i.test(${q('[data-clip-sheet]')}.innerText)`));
await shot('clip-sheet');
// BAB 456 has no transcript: on desktop the sheet stays one narrow column (PR #902 review:
// the two-column grid drew a 1024 px sheet with an empty right half).
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await wait(800);
const narrow = await js(`(() => { const s = ${q('[data-clip-sheet]')}; return { w: Math.round(s.getBoundingClientRect().width), grid: getComputedStyle(s.firstElementChild.nextElementSibling ?? s).display }; })()`);
t.ok('desktop with no transcript: the sheet stays narrow (512 px or less), no grid', narrow.w <= 512 && narrow.grid !== 'grid', JSON.stringify(narrow));
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await wait(800);

// ---------------------------------------------------------------------------
section('2b. START and END can be typed');
// ---------------------------------------------------------------------------
const key = async (name) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: name === 'Enter' ? 13 : 27, ...(name === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); await wait(150); };
/** A tap on the time, then keys: the tap selects the old time, so the keys take its place. */
const typeTime = async (box, v) => { if (await inField() !== box) await tap(q(`[data-clip-value=${box}]`)); await wait(100); await send('Input.insertText', { text: v }); await wait(100); };
const timeError = () => text('[data-clip-time-error]');
const inField = () => js(`document.activeElement?.dataset?.clipValue ?? ''`);
const sheetHeights = () => js(`(() => { const f = ${q('[data-clip-length]')}.parentElement.parentElement; return { form: Math.round(f.getBoundingClientRect().height), box: Math.round(${q('[data-clip-box=start]')}.getBoundingClientRect().height) }; })()`);
const calm = await sheetHeights();
t.ok('a box is no higher than before the times could be typed (56 px)', calm.box <= 56, JSON.stringify(calm));
await typeTime('start', '5.45');
t.equal('the point of a number keyboard types the colon', await timeIn('start'), '5:45');
t.equal('typing makes the window no higher', await sheetHeights(), calm);
t.ok('...the words say how to type', /545 or 5:45/.test(await text('[data-clip-time-words]')), await text('[data-clip-time-words]'));
await shot('clip-sheet-typing');
await key('Enter');
t.equal('Enter takes the time and leaves the field', [await timeIn('start'), await inField()], ['5:45', '']);
// A phone moves the caret after the focus, in the same tap; headless Chrome does not, so it is done here.
await js(`(() => { const i = ${q('[data-clip-value=start]')}; i.focus(); i.setSelectionRange(1, 1); i.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
await send('Input.insertText', { text: '6:00' });
await wait(100);
t.equal('the first tap on a phone selects the old time too, so what is typed takes its place', await timeIn('start'), '6:00');
await js(`(() => { const i = ${q('[data-clip-value=start]')}; i.setSelectionRange(1, 1); i.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
t.equal('...and a second tap keeps the caret where the finger is', await js(`(() => { const i = ${q('[data-clip-value=start]')}; return [i.selectionStart, i.selectionEnd]; })()`), [1, 1]);
await key('Escape');
await key('Enter');
await typeTime('end', '200');
await key('Enter');
t.equal('digits alone: the last two are the seconds', await timeIn('end'), '2:00');
await typeTime('end', '615');
await tap(q('[data-clip-title]'));
await wait(150);
t.equal('...and leaving the field takes them too', [await timeIn('end'), await text('[data-clip-length]')], ['6:15', 'Length 0:30']);
await typeTime('start', '1:2:3');
t.equal('the length follows while a time is typed', await text('[data-clip-length]'), 'Length 0:00');
t.ok('...with no complaint about half a time', await js(`!document.querySelector('[data-clip-problems]')`));
await key('Escape');
t.ok('Escape takes back what was typed, and the sheet stays', await js(`!!document.querySelector('[data-clip-sheet]') && !/Discard this clip/.test(document.body.innerText)`) && await timeIn('start') === '5:45', await timeIn('start'));
await typeTime('start', '1:02:03');
await key('Enter');
t.equal('hours, minutes and seconds', await timeIn('start'), '1:02:03');
await typeTime('start', '5:45');
await key('Enter');
for (const [v, why] of [['5:75', /^“5:75” is not a time\. START stays 5:45\.$/], ['275', /^“275” is not a time\. START stays 5:45\.$/], ['abc', /^“abc” is not a time\. START stays 5:45\.$/], ['9:59:59', /^Past the end \(\d:\d\d:\d\d\)\. START stays 5:45\.$/]]) {
  await typeTime('start', v);
  await key('Enter');
  t.ok(`"${v}" keeps the old time and says why`, why.test(await timeError()) && await timeIn('start') === '5:45', `${await timeIn('start')} / ${await timeError()}`);
  t.ok('...marked, spoken, and the field is ready for a new try', await js(`(() => { const i = ${q('[data-clip-value=start]')}, e = ${q('[data-clip-time-error]')}; return i.getAttribute('aria-invalid') === 'true' && i.getAttribute('aria-describedby').includes(e.id) && e.getAttribute('role') === 'alert' && document.activeElement === i && i.selectionStart === 0 && i.selectionEnd === i.value.length; })()`));
}
await shot('clip-sheet-time-error');
if (SHOTS) {
  await js(`document.documentElement.dataset.theme = 'light'`);
  await shot('clip-sheet-time-error-light');
  await js(`delete document.documentElement.dataset.theme`);
}
t.ok('the window is no higher with the reason in it', (await sheetHeights()).form <= calm.form, JSON.stringify([await sheetHeights(), calm]));
await tap(q('[data-clip-set=start]'));
await wait(200);
t.ok('NOW clears the reason', await js(`!document.querySelector('[data-clip-time-error]')`) && await timeIn('start') === await text('[data-clip-now]'), await timeIn('start'));
// NOW on one box is about that box only: what is typed in the other counts, or says why not.
await typeTime('end', '6:40');
await js(`${q('[data-clip-set=start]')}.click()`); // no blur first, as on an iPhone
await wait(200);
t.equal('NOW on START keeps the time that is typed in END', [await timeIn('end'), await timeIn('start')], ['6:40', await text('[data-clip-now]')]);
await js(`document.activeElement.blur()`); // the click above left the focus in END
await typeTime('end', '5:75');
await tap(q('[data-clip-set=start]'));
await wait(200);
t.ok('...and a time in END that cannot be read still says why', /^“5:75” is not a time\. END stays 6:40\.$/.test(await timeError()), await timeError());
await typeTime('end', '6:15');
await key('Enter');
await typeTime('start', '5:45');
// SAVE over a time that cannot be read: the press takes the focus first, and the old time stands again.
const typeTitle = (v) => js(`(() => { const i = ${q('[data-clip-title]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await typeTitle('e2e typed');
await typeTime('end', '6:7x');
await tap(q('[data-clip-save]'));
await wait(500);
t.ok('SAVE over a time that cannot be read saves nothing, and says why', /END stays 6:15/.test(await timeError()) && await js(`!document.querySelector('[data-start-guest], [data-clip-saved]')`) && await js('window.__clipPosts') === 0, await timeError());
await typeTime('end', '6:20');
await js(`${q('[data-clip-save]')}.click()`); // no blur first, as on an iPhone
await wait(500);
t.ok('SAVE straight from the field takes the typed time', await js(`!!document.querySelector('[data-start-guest]')`) && await timeIn('end') === '6:20', await timeIn('end'));
await key('Escape');
await until(`!document.querySelector('[data-start-guest]')`, 3000);
await typeTitle('');
await js(`document.activeElement?.blur?.()`);
// Above the keyboard: its height with the bar over it is taken off the bottom of the screen
// (375 x 553 is Safari with its bars, which the keyboard covers too).
for (const [w, h, keyboard] of [[390, 844, 336], [375, 553, 260], [320, 568, 253]]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 3, mobile: true });
  await wait(500);
  await typeTime('end', '1:45:12');
  const m = await js(`(() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(); const i = ${q('[data-clip-value=end]')}, sheet = ${q('[data-clip-sheet]')};
    return { box: Math.round(r('[data-clip-box=end]').bottom), words: Math.round(r('[data-clip-time-words]').bottom), foot: Math.round(r('[data-clip-sheet] footer').bottom), cut: i.scrollWidth - i.clientWidth, wide: sheet.scrollWidth - sheet.clientWidth, right: Math.round(r('[data-clip-box=end]').right) }; })()`);
  t.ok(`${w} x ${h}: the field and its words stand above the keyboard`, m.words > 0 && m.words <= h - keyboard && m.box <= h - keyboard, JSON.stringify(m));
  t.ok(`...the whole time is in its field, and nothing leaves the screen`, m.cut <= 0 && m.wide <= 0 && m.right <= w && m.foot <= h, JSON.stringify(m));
  await shot(`clip-sheet-typing-${w}`);
  await send('Input.insertText', { text: 'x' });
  await key('Enter');
  const e = await js(`(() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect() ?? { bottom: 9999 }; return { error: Math.round(r('[data-clip-time-error]').bottom), foot: Math.round(r('[data-clip-sheet] footer').bottom) }; })()`);
  t.ok('...and so does the reason', e.error <= h - keyboard && e.foot <= h, JSON.stringify(e));
  await shot(`clip-sheet-time-error-${w}`);
  await typeTime('end', '6:20');
  await key('Enter');
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await wait(500);
// A new sheet: the ones below test the words before the first SAVE.
await tap(q('[data-clip-cancel]'));
const discard = `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Discard')`;
await until(`!!(${discard})`, 3000);
await js(`(${discard}).click()`);
await until(`!document.querySelector('[data-clip-sheet]')`, 5000);
t.ok('a new sheet opens', await openSheet());
await typeTime('start', String(689));
await key('Enter');

// ---------------------------------------------------------------------------
section('3. Refusals before any request');
// ---------------------------------------------------------------------------
await seekSheet(1100);
await tap(q('[data-clip-set=end]'));
await wait(200);
t.ok('a clip over 5 minutes says so', /5 minutes|shorter/i.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.ok('...and says nothing of the title before SAVE', !/title/i.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.ok('the title field says it is required', await js(`${q('[data-clip-title]')}.placeholder === 'Clip title (required)' && ${q('[data-clip-title]')}.getAttribute('aria-required') === 'true'`));
await seekSheet(720);
await tap(q('[data-clip-set=end]'));
await wait(200);
t.ok('good times and no title: no line before SAVE', await js(`!document.querySelector('[data-clip-problems]')`), await text('[data-clip-problems]'));
const setTitle = (v) => js(`(() => { const i = ${q('[data-clip-title]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await js(`document.activeElement?.blur?.()`);
await tap(q('[data-clip-save]'));
await wait(400);
await shot('clip-sheet-no-title');
t.ok('SAVE with no title says "Give the clip a title."', /Give the clip a title\./.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.ok('...the title field has the focus and is aria-invalid', await js(`document.activeElement === ${q('[data-clip-title]')} && ${q('[data-clip-title]')}.getAttribute('aria-invalid') === 'true'`));
t.equal('...and no request left', await js('window.__clipPosts'), 0);
t.ok('...and no "Do you have Nostr?" question', await js(`!document.querySelector('[data-start-guest]')`));
await setTitle('    ');
await wait(150);
await tap(q('[data-clip-save]'));
await wait(300);
t.ok('a title of spaces only is refused the same way', /Give the clip a title\./.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.equal('...and no request left', await js('window.__clipPosts'), 0);
await setTitle('x'.repeat(110));
await wait(150);
t.ok('a 110-character title says the cap', /at most 100 characters/.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.ok('...and no longer asks for a title', !/Give the clip a title/.test(await text('[data-clip-problems]')), await text('[data-clip-problems]'));
t.ok('...and the sheet does not scroll sideways', await js(`(() => { const s = ${q('[data-clip-sheet]')}; return s.scrollWidth <= s.clientWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth; })()`));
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
// A guest's credit is typed (Chad, 2026-12-12: "or just type their name in so they get credit").
const nameBox = await js(`(() => { const i = document.querySelector('[data-clip-name]'); if (!i) return null; const r = i.getBoundingClientRect(); return { h: r.height, font: parseFloat(getComputedStyle(i).fontSize) }; })()`);
t.ok('signed out, the sheet asks for an optional name', !!nameBox);
t.ok('...in a field at least 44 high with 16px text (no iOS zoom)', nameBox && nameBox.h >= 44 && nameBox.font >= 16, JSON.stringify(nameBox));
await js(`(() => { const i = document.querySelector('[data-clip-name]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(i, 'e2e maker'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
t.ok('...and says where it shows, with no "not verified"', /Shows as “Clipped by …”/.test(await text('[data-clip-sheet]')) && !/verified/i.test(await text('[data-clip-sheet]')));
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
// "See all my clips" goes to the page, THEN closes the sheet and the player. Closing first
// stepped back off the sheet's history entry, and that step undid the push: on a phone the
// press ended on the page under the player (Chad, 2026-12-13: "went back to the home page").
await tap(q('[data-clip-mine]'));
t.ok('See all my clips opens /podcasts/clips', await until(`location.pathname === '/podcasts/clips'`, 15000), await js('location.pathname'));
await wait(2500);
t.ok('...and stays there (no step back undid it)', await js(`location.pathname === '/podcasts/clips'`), await js('location.pathname'));
t.ok('...with the sheet closed', await js(`!document.querySelector('[data-clip-sheet]')`));
// The full player stays mounted when closed: `invisible` + `translate-y-full`.
t.ok('...and the full player closed', await js(`document.querySelector('[data-fullscreen-player]')?.classList.contains('invisible') === true`));
t.ok('...and My clips lists the new clip', await until(`[...document.querySelectorAll('a[href^="/clip/"]')].some(a => a.getAttribute('href') === ${JSON.stringify(new URL(url).pathname)})`, 20000));

// ---------------------------------------------------------------------------
section('7. The clip page plays the clip');
// ---------------------------------------------------------------------------
const clipsTab = `[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Clips')`;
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
// A bare `currentTime` write made before the clip's own start seek has landed is taken as
// that seek's echo and undone at `playing` (it played on from 703 on some runs): wait until
// the element plays past START, then write, and check it held before the END wait.
await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 690.5; })()`, 15000);
for (let i = 0; i < 5; i++) {
  await setTime(716);
  await wait(800);
  if ((await audio()).t >= 715) break;
}
t.ok('...and it pauses at END', await until(`(() => { const a = document.querySelector('audio'); return a && a.paused && a.currentTime >= 719.5 && a.currentTime < 721.6; })()`, 15000), JSON.stringify(await audio()));
await js(`(() => { const b = document.querySelector('button[aria-label="Play"]'); b && b.click(); return !!b; })()`);
t.ok('play after the end continues the episode past END', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 721.7; })()`, 15000), JSON.stringify(await audio()));
const wide = await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
t.ok('the clip page has no sideways scroll', wide);
// The guest key has no kind:0, so the typed name shows, with no words about it (Chad, 2026-12-19).
t.ok('the page credits the typed name, and no word marks it', await until(`(document.querySelector('[data-clip-maker="typed"]')?.innerText ?? '').trim() === 'Clipped by e2e maker'`, 30000), await text('[data-clip-credit]'));
t.ok('...with no profile link', await js(`!document.querySelector('[data-clip-maker-link]')`));
t.ok('...the typed name sits in a <bdi> (a right-to-left override cannot turn the text after it backwards)', await js(`document.querySelector('[data-clip-maker="typed"] bdi')?.textContent === 'e2e maker'`));
// ⚡ ZAP is for a verified credit only (docs/money-boosts.md, "A clip maker's ZAP"): none here.
t.ok('...and no ZAP beside a typed name', await js(`!document.querySelector('[data-clip-zap]')`));
// A key WITH a profile: the profile's name, linked to the person's page, never the typed one.
// The profile comes from the app's own kind:0 cache (fetchProfilesFor reads it before any relay).
const owner = (await (await fetch(`${APP}/api/clips/${id}`)).json()).clip.ownerPubkey;
// With a Lightning address, so ZAP would light for anyone else: this browser holds the guest
// key that made the clip, so it is the maker's own page and shows none.
await js(`(() => { localStorage.setItem('bmb:profile4:' + ${JSON.stringify(owner)}, JSON.stringify({ t: Date.now(), v: { name: 'Cached Alice', lud16: 'alice@example.com' } })); return true; })()`);
await send('Page.navigate', { url: `${APP}/clip/${id}` });
await until(`!!document.querySelector('[data-clip-page] h1')`, 30000); // a dev navigation can be slow
t.ok('with a kind:0, the page credits the profile name', await until(`(document.querySelector('[data-clip-maker="nostr"]')?.innerText ?? '').trim() === 'Clipped by Cached Alice'`, 30000), await text('[data-clip-credit]'));
const ml = await js(`(() => { const a = document.querySelector('[data-clip-maker-link]'); if (!a) return null; const r = a.getBoundingClientRect(); return { href: a.getAttribute('href'), w: r.width, h: r.height }; })()`);
t.ok('...linked to /npub/<npub>', ml && /^\/npub\/npub1[0-9a-z]{58}$/.test(ml.href), JSON.stringify(ml));
t.ok('...a link at least 24 x 24', ml && ml.w >= 24 && ml.h >= 24, JSON.stringify(ml));
await wait(2000); // the guest key is an IndexedDB read
t.ok('...and no ZAP on the clip this browser\'s guest key made (its own page)', await js(`!document.querySelector('[data-clip-zap]')`));
await shot('clip-page-credit');
await js(`(() => { localStorage.removeItem('bmb:profile4:' + ${JSON.stringify(owner)}); return true; })()`);
// PLAY FULL EPISODE (Chad, 2026-12-12): from 0:00, not the clip's start, and onto the
// episode's own page (its Clips tab is the episode page's mark), with a way back here.
await send('Page.navigate', { url: `${APP}/clip/${id}` });
t.ok('PLAY FULL EPISODE shows', await until(`!!document.querySelector('[data-clip-full]')`, 30000));
await tap(q('[data-clip-full]'));
t.ok('...it plays the episode from the beginning', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime < 10; })()`, 30000), JSON.stringify(await audio()));
t.ok('...and opens the episode page', await until(`location.pathname !== '/clip/${id}' && !!(${clipsTab})`, 30000), await js('location.href'));
// The episode page steps back to its show, and the show page back to the clip (showOrigin).
const backEp = `[...document.querySelectorAll('main button')].find(b => /back to episodes/i.test(b.textContent))`;
t.ok('...whose ← back to episodes shows the show', await until(`!!(${backEp})`, 10000) && await tap(backEp));
t.ok('...and the show page offers ← back to clip', await until(`/back to clip/i.test(document.querySelector('main')?.innerText ?? '')`, 10000));
await js(`(() => { document.querySelector('audio').pause(); return true; })()`);
// The show name links to the show page (Chad, 2026-12-12: "a link on those clip pages back
// to the main show"), with a real href for a new tab.
await send('Page.navigate', { url: `${APP}/clip/${id}` });
t.ok('the show name is a link', await until(`!!document.querySelector('[data-clip-show-link]') && !!document.querySelector('[data-clip-episode-link]')`, 30000));
t.ok('...with a real href to the show', await js(`/[?&]podcast=${POD}/.test(document.querySelector('[data-clip-show-link]').getAttribute('href'))`));
await tap(q('[data-clip-show-link]'));
t.ok('...that opens the show page', await until(`location.pathname !== '/clip/${id}' && /back to clip/i.test(document.querySelector('main')?.innerText ?? '')`, 30000), await js('location.href'));

// ---------------------------------------------------------------------------
section('7b. The episode page has a Clips tab with the clip');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}` });
t.ok('a Clips tab shows', await until(`!!(${clipsTab})`, 30000));
await tap(clipsTab);
t.ok('...holding the clip, linked to its page', await until(`!!document.querySelector('[data-episode-clips] a[href="/clip/${id}"]')`, 5000));
t.ok('...with its credit', await until(`/Clipped by e2e maker(?! *[(])/.test(document.querySelector('[data-episode-clips] a[href="/clip/${id}"]')?.innerText ?? '')`, 30000), await text('[data-episode-clips]'));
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
t.ok('...with its credit', await until(`/Clipped by e2e maker(?! *[(])/.test(document.querySelector('[data-recent-clip="${id}"]')?.innerText ?? '')`, 30000), await text('[data-recent-clips]'));
t.ok('...the whole credit is on the screen (never cut off)', await js(`(() => { const m = document.querySelector('[data-recent-clip="${id}"] [data-clip-maker]'); if (!m) return false; const r = m.getBoundingClientRect(), row = m.closest('a').getBoundingClientRect(); return r.right <= row.right + 1 && r.width > 0; })()`));
t.ok('My clips lists it too', await until(`!!document.querySelector('[data-my-clip="${id}"]')`, 20000), await text('[data-my-clips]'));
t.ok('My clips no longer mentions link-only clips', !/link-only/i.test(await text('[data-my-clips]')));
await shot('podcasts-clips');
t.ok('the page has no sideways scroll', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
// Centred first: `tap` scrolls to the NEAREST edge, and a row at the bottom edge sits under
// the dock, which then takes the tap (a longer New clips list put it there).
const centre = (sel) => js(`(() => { ${q(sel)}?.scrollIntoView({ block: 'center' }); return true; })()`);
await centre(`[data-my-clip="${id}"] [data-my-clip-delete]`);
await tap(q(`[data-my-clip="${id}"] [data-my-clip-delete]`));
const del = `[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Delete clip')`;
t.ok('DELETE asks first', await until(`!!(${del})`, 3000));
await tap(del);
t.ok('...and the row goes', await until(`!document.querySelector('[data-my-clip="${id}"]')`, 15000));
t.ok('...from New clips too', await until(`!document.querySelector('[data-recent-clip="${id}"]')`, 15000));
const gone = await (await fetch(`${APP}/clip/${id}`)).text();
t.ok('the clip page now says it was deleted', /This clip was deleted/.test(gone));

// ---------------------------------------------------------------------------
section('7d. The transcript (candr 017): its own view on a phone, its search, the roll');
// ---------------------------------------------------------------------------
// Chad, 2026-12-12: "Would we be able to add a search box for the transcripts?"
await send('Page.navigate', { url: `${APP}/?podcast=${CANDR}&episode=${encodeURIComponent(CANDR_017)}` });
if (await until(`!!(${playBtn})`, 30000)) {
  await tap(playBtn);
  await until(`(() => { const a = document.querySelector('audio'); return a && a.readyState >= 2; })()`, 30000);
  await wait(1500);
  const b4 = await js(`(() => { const d = ${q(MINI_BAR)}; const r = d.getBoundingClientRect(); return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: b4.x, y: b4.y, button: 'left', clickCount: 1 });
  await wait(1200);
  await setTime(600);
  await until(`document.querySelector('audio').currentTime > 600.5`, 20000);
  await wait(1200);
  await openSheet();
  const cues = '[data-clip-transcript] [data-clip-cue]';
  t.ok('the sheet lists the transcript', await until(`document.querySelectorAll(${JSON.stringify(cues)}).length > 20`, 30000));
  const phone = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  /** One finger, as a phone sends it: Chrome turns it into its own touch scroll. */
  const swipe = async (dy, steps = 10, dx = 0) => {
    const at = await js(`(() => { const r = ${q('[data-clip-transcript]')}.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    const y0 = Math.round(at.y - dy / 2);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: y0 }] });
    for (let i = 1; i <= steps; i++) {
      await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(at.x + (dx * i) / steps), y: Math.round(y0 + (dy * i) / steps) }] });
      await wait(16);
    }
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const linesOpen = () => js(`!!${q('[data-clip-lines-back]')} && !!${q('[data-clip-search]')}`);
  const formOpen = () => js(`!!${q('[data-clip-lines-open]')} && !!${q('[data-clip-name]')} && !${q('[data-clip-search]')}`);
  const scrollTop = () => js(`${q('[data-clip-transcript]')}.scrollTop`);
  /** The sheet as it is on the screen. A line of this episode is 1 to 11 rows of text, so
   *  room for N lines is N times the 44 px of a line with one row. */
  const measure = () => js(`(() => {
    const r = (s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b ? { top: b.top, bottom: b.bottom } : null; };
    const sheet = ${q('[data-clip-sheet]')}, ol = ${q('[data-clip-transcript]')}.getBoundingClientRect();
    const rows = [...document.querySelectorAll(${JSON.stringify(cues)})].map(b => b.getBoundingClientRect());
    const order = ['[data-clip-save]', '[data-clip-title]', '[data-clip-box=start]', '[data-clip-search]', '[data-clip-transcript]', '[data-clip-length]', '[data-clip-toggle]'].map(r);
    return { share: ol.height / sheet.getBoundingClientRect().height, low: Math.min(...rows.map(b => b.height)), list: Math.round(ol.height), top: Math.round(ol.top),
      stacked: order.every((b, i) => b && b.top >= 0 && b.bottom <= innerHeight && (i === 0 || b.top >= order[i - 1].bottom - 1)),
      search: r('[data-clip-search]')?.bottom ?? 9999,
      small: [...sheet.querySelectorAll('button, input:not([type=range])')].filter(b => b.offsetParent).filter(b => { const r = b.getBoundingClientRect(); return r.width < (b.closest('[data-clip-box]') ? 36 : 44) || r.height < 44; }).length,
      flat: document.documentElement.scrollWidth <= document.documentElement.clientWidth && sheet.scrollWidth <= sheet.clientWidth }; })()`);
  t.ok('phone: it opens on the form, with the lines under it and no search field', await formOpen());
  await shot('clip-form-view');
  await js(`(() => { const i = ${q('[data-clip-title]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'typed first'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  // The keyboard cannot open in headless Chrome: its height with the bar over it, on an
  // iPhone of that size (336 and 304), is taken off the bottom of the screen.
  for (const [w, h, keyboard] of [[390, 844, 336], [375, 667, 304]]) {
    await phone(w, h);
    await wait(300);
    const form = await js(`(() => { const f = ${q('[data-clip-sheet] footer')}.getBoundingClientRect(), l = ${q('[data-clip-transcript]')}.getBoundingClientRect(); return { foot: f.bottom <= innerHeight, line: l.height >= 44 }; })()`);
    t.ok(`${w} x ${h}: the form view has the whole player and at least one line`, form.foot && form.line, JSON.stringify(form));
    await tap(q('[data-clip-lines-open]'));
    await until(`!!${q('[data-clip-lines-back]')}`, 3000);
    await wait(300);
    const m = await measure();
    console.log(`  ${w} x ${h}: ${JSON.stringify(m)}`);
    if (h === 844) t.ok('...the transcript has at least half of the sheet', m.share >= 0.5, m.share);
    t.ok(`...${w} x ${h}: room for at least 5 lines, each 44 px or more`, m.list >= 5 * 44 && m.low >= 44, JSON.stringify(m));
    t.ok('...SAVE, the title, START / END, the length and the player are on the screen, over and under the lines', m.stacked, JSON.stringify(m));
    t.equal('...every control is at least 44 x 44 (NOW and ▶ in the boxes: 36 wide)', m.small, 0);
    t.ok('...no sideways scroll', m.flat);
    t.ok('...the search field and room for two lines stay above a keyboard', m.search < h - keyboard && m.top + 2 * 44 <= h - keyboard, JSON.stringify(m));
    await shot(`clip-lines-view-${w}`);
    await tap(q('[data-clip-lines-back]'));
    await until(`!!${q('[data-clip-lines-open]')}`, 3000);
    t.ok('...‹ Back shows the form again, with the title typed', await formOpen() && await js(`${q('[data-clip-title]')}.value === 'typed first'`));
  }
  // The smallest iPhone in Safari with its bars: the card must not have to scroll.
  await phone(375, 550);
  await wait(400);
  t.ok('375 x 550: the form view has the whole player with no scroll', await js(`(() => { const f = ${q('[data-clip-sheet] footer')}.getBoundingClientRect(), c = ${q('[data-clip-sheet]')}; return f.bottom <= c.getBoundingClientRect().bottom + 1 && c.scrollHeight <= c.clientHeight; })()`));
  await shot('clip-form-view-550');
  await phone(390, 844);
  await wait(300);
  await js(`(() => { const i = ${q('[data-clip-title]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await swipe(-12, 10, 120);
  await wait(300);
  t.ok('a sideways swipe on the few lines opens nothing', await formOpen());
  await swipe(-60);
  t.ok('a swipe on the few lines opens the transcript', await until(`!!${q('[data-clip-lines-back]')}`, 3000) && await linesOpen());
  await tap(q('[data-clip-save]'));
  await wait(200);
  t.ok('SAVE there with no title: words, and the title field on the screen with the focus', /Give the clip a title/.test(await text('[data-clip-problems]')) && await js(`document.activeElement === ${q('[data-clip-title]')}`));
  await js('history.back()');
  t.ok('the browser\'s back shows the form, not the page under the sheet', await until(`!!${q('[data-clip-lines-open]')}`, 3000) && await formOpen());
  const peeked = await js(`(() => { const ol = ${q('[data-clip-transcript]')}.getBoundingClientRect(); return Number([...document.querySelectorAll(${JSON.stringify(cues)})].find(b => { const r = b.getBoundingClientRect(); return r.top >= ol.top && r.bottom <= ol.bottom + 1; })?.dataset.clipCue ?? -1); })()`);
  await tap(q(`[data-clip-cue="${peeked}"]`));
  t.ok('a tap on one of the few lines opens the transcript with SET START / SET END on that line', await until(`!!document.querySelector('[data-clip-cue="${peeked}"][aria-expanded=true]') && !!${q('[data-clip-cue-start]')}`, 3000) && await linesOpen());
  await tap(q(`[data-clip-cue="${peeked}"]`)); // closes that line again

  // The roll and a finger. The episode plays; the lines here are 1 to 3 s long.
  if ((await audio()).paused) await tap(q('[data-clip-toggle]'));
  await until(`!document.querySelector('audio').paused`, 5000);
  await until(`(() => { const ol = ${q('[data-clip-transcript]')}.getBoundingClientRect(); const r = document.querySelector('[data-clip-cue].text-bolt')?.getBoundingClientRect(); return r && r.top >= ol.top && r.bottom <= ol.bottom; })()`, 9000);
  t.ok('no way-back button while the list follows', await js(`!${q('[data-clip-follow]')}`));
  const playing = () => js(`document.querySelector('[data-clip-cue].text-bolt')?.dataset.clipCue ?? null`);
  const top0 = await scrollTop();
  await swipe(-300);
  await swipe(-300);
  await wait(900); // the end of the scroll
  const top1 = await scrollTop();
  const line1 = await playing();
  t.ok('a finger scrolls the lines while the audio plays', top1 > top0 + 300, `${top0} -> ${top1}`);
  t.ok('...and not the page behind', await js(`scrollY === 0 && ${q('[data-clip-sheet]')}.getBoundingClientRect().top >= 0`));
  await wait(6000); // longer than the 4 s that a touch alone holds the roll
  t.ok('...the line playing moves on', !(await audio()).paused && await playing() !== line1);
  t.ok('...and the list stays where the finger left it', Math.abs(await scrollTop() - top1) <= 1, `${top1} -> ${await scrollTop()}`);
  const now1 = await js(`(() => { const r = ${q('[data-clip-follow]')}?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null; })()`);
  t.ok('...with "Now" as the way back, 44 px or more', !!now1 && now1.w >= 44 && now1.h >= 44, JSON.stringify(now1));
  await shot('clip-lines-scrolled');
  await tap(q('[data-clip-lines-back]'));
  await until(`!!${q('[data-clip-lines-open]')}`, 3000);
  await tap(q('[data-clip-lines-open]'));
  await wait(300);
  t.ok('‹ Back and open again: the same place in the list', Math.abs(await scrollTop() - top1) <= 2, `${top1} -> ${await scrollTop()}`);
  // This transcript has pauses, where no line plays. The way back must not go away in one.
  await until(`!document.querySelector('[data-clip-cue].text-bolt')`, 20000);
  t.ok('in a pause between two lines the way back stays', await js(`!!${q('[data-clip-follow]')} && !document.querySelector('[data-clip-cue].text-bolt')`));
  await tap(q('[data-clip-follow]'));
  const playingInView = `(() => { const ol = ${q('[data-clip-transcript]')}.getBoundingClientRect(); const r = document.querySelector('[data-clip-cue].text-bolt')?.getBoundingClientRect(); return !!r && r.top >= ol.top - 1 && r.bottom <= ol.bottom + 1; })()`;
  t.ok('"Now" goes back to the line playing', await until(playingInView, 9000) && await js(`!${q('[data-clip-follow]')}`));
  const line2 = await playing();
  await until(`(document.querySelector('[data-clip-cue].text-bolt')?.dataset.clipCue ?? ${JSON.stringify(line2)}) !== ${JSON.stringify(line2)}`, 20000);
  t.ok('...and the list follows again', await until(playingInView, 2000) && Math.abs(await scrollTop() - top1) > 100);
  await tap(q('[data-clip-toggle]'));
  await until(`document.querySelector('audio').paused`, 5000);
  // The last line of the box: its two buttons open under the edge, so the list makes room.
  const last = await js(`(() => { const ol = ${q('[data-clip-transcript]')}.getBoundingClientRect(); return Number([...document.querySelectorAll(${JSON.stringify(cues)})].filter(b => b.getBoundingClientRect().bottom <= ol.bottom).at(-1).dataset.clipCue); })()`);
  await tap(q(`[data-clip-cue="${last}"]`));
  await wait(200);
  t.ok('SET START / SET END of the last line in the box are in view', await js(`(() => { const ol = ${q('[data-clip-transcript]')}.getBoundingClientRect(); const r = ${q('[data-clip-cue-end]')}?.getBoundingClientRect(); return !!r && r.bottom <= ol.bottom + 1; })()`));
  await tap(q(`[data-clip-cue="${last}"]`));
  const all = await js(`document.querySelectorAll(${JSON.stringify(cues)}).length`);
  // A word from one line, so the test needs no fixed text of the episode.
  const word = await js(`(() => { const b = document.querySelectorAll(${JSON.stringify(cues)})[12]; const w = b.innerText.replace(/^[\d:]+\s*/, '').split(/[^A-Za-z]+/).filter(x => x.length >= 6); return w.sort((a, b) => b.length - a.length)[0] ?? ''; })()`);
  const typeSearch = (v) => js(`(() => { const i = ${q('[data-clip-search]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await typeSearch(word);
  await wait(300);
  const shown = await js(`[...document.querySelectorAll(${JSON.stringify(cues)})].map(b => b.innerText.toLowerCase())`);
  t.ok(`a search for "${word}" shows only the lines that say it`, shown.length >= 1 && shown.length < all && shown.every(x => x.includes(word.toLowerCase())), `${shown.length} of ${all}`);
  t.equal('...and says how many', await text('[data-clip-search-count]'), `${shown.length} ${shown.length === 1 ? 'line' : 'lines'}`);
  const field = await js(`(() => { const r = ${q('[data-clip-search]')}.getBoundingClientRect(); return { h: Math.round(r.height), font: parseFloat(getComputedStyle(${q('[data-clip-search]')}).fontSize) }; })()`);
  t.ok('the search field is 44 px tall or more, with 16 px text (no iOS zoom)', field.h >= 44 && field.font >= 16, JSON.stringify(field));
  await shot('clip-transcript-search');
  const first = `document.querySelector(${JSON.stringify(cues)})`;
  const firstTime = (await js(`${first}.querySelector('[data-clip-cue-time]').innerText`)).trim();
  await tap(first);
  await until(`!!document.querySelector('[data-clip-cue-start]')`, 3000);
  await tap(q('[data-clip-cue-start]'));
  await wait(300);
  t.equal('SET START on a found line sets START to its time', await timeIn('start'), firstTime);
  await typeSearch('zzqx no such words');
  await wait(300);
  t.ok('a search with no match says so', /No line says/.test(await text('[data-clip-transcript]')));
  await tap(q('[data-clip-search] ~ [data-search-clear]'));
  await wait(300);
  t.equal('clearing the search shows every line again', await js(`document.querySelectorAll(${JSON.stringify(cues)}).length`), all);
  await typeSearch(word);
  await tap(q('[data-clip-lines-back]'));
  await until(`!!${q('[data-clip-lines-open]')}`, 3000);
  t.equal('the form view shows every line, also with a search typed', await js(`document.querySelectorAll(${JSON.stringify(cues)}).length`), all);
  await tap(q('[data-clip-lines-open]'));
  t.ok('...and the search is there again in the transcript view', await until(`${q('[data-clip-search]')}?.value === ${JSON.stringify(word)} && document.querySelectorAll(${JSON.stringify(cues)}).length === ${shown.length}`, 3000));
  // A word with many results: the place in them stays too, not the place of the full list.
  await js(`(() => { ${q('[data-clip-transcript]')}.scrollTop = 9000; return true; })()`);
  await typeSearch('the');
  await wait(300);
  t.equal('a new search starts at its first result', await scrollTop(), 0);
  await js(`(() => { const ol = ${q('[data-clip-transcript]')}; ol.scrollTop = 2000; return true; })()`);
  await wait(200);
  await tap(q('[data-clip-lines-back]'));
  await until(`!!${q('[data-clip-lines-open]')}`, 3000);
  await tap(q('[data-clip-lines-open]'));
  await until(`!!${q('[data-clip-lines-back]')}`, 3000);
  await wait(300);
  t.equal('...and the place in its results', Math.round(await scrollTop()), 2000);
  await typeSearch('');
  // It rolls with playback: a seek far down the episode brings that line into the box.
  await wait(4500); // past the 4 s hold of the taps above, inside the list
  const far = Math.min(all - 1, 150);
  const farAt = toSec((await js(`document.querySelector('[data-clip-cue="${far}"] [data-clip-cue-time]').innerText`)).trim());
  await seekSheet(farAt + 0.5);
  await wait(1500);
  const inView = await js(`(() => { const ol = document.querySelector('[data-clip-transcript]'); const b = ol.getBoundingClientRect(); const r = document.querySelector('[data-clip-cue="${far}"]').getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; })()`);
  t.ok('the transcript rolls to the line playing now', inView);
  t.ok('...marked as playing', await js(`document.querySelector('[data-clip-cue="${far}"]').classList.contains('text-bolt')`));
  // The player row is one centred group (Chad, 2026-12-12: spread edge to edge it looked
  // "kind of out of place"): equal space left and right of it, every button 44 px or more.
  const row = await js(`(() => { const bs = [...document.querySelectorAll('[data-clip-sheet] footer button')]; const f = document.querySelector('[data-clip-sheet] footer').getBoundingClientRect();
    const l = bs[0].getBoundingClientRect().left - f.left, r = f.right - bs[bs.length - 1].getBoundingClientRect().right;
    return { n: bs.length, small: bs.filter(b => { const x = b.getBoundingClientRect(); return x.width < 44 || x.height < 44; }).length, l: Math.round(l), r: Math.round(r) }; })()`);
  t.ok('the player row is centred, 5 buttons of 44 px or more', row.n === 5 && row.small === 0 && Math.abs(row.l - row.r) <= 2, JSON.stringify(row));
  // Desktop (Chad, 2026-12-12: "for desktop, does it need to be that narrow?"): a wide sheet,
  // the form and the player on the left, the transcript the full height on the right.
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(800);
  const wide = await js(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect();
    const sheet = r('[data-clip-sheet]'), form = r('[data-clip-box=start]'), list = r('[data-clip-transcript]'), foot = r('[data-clip-sheet] footer');
    return { w: Math.round(sheet.width), right: list.left >= form.right, under: foot.top >= form.bottom && foot.right <= list.left + 1,
      tall: list.bottom - list.top > sheet.height * 0.6, inside: sheet.left >= 0 && sheet.right <= innerWidth && sheet.bottom <= innerHeight,
      sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()`);
  t.ok('desktop: no transcript view, the search beside the form', await js(`!${q('[data-clip-lines-back]')} && !${q('[data-clip-lines-open]')} && !!${q('[data-clip-search]')} && !!${q('[data-clip-name]')}`));
  await typeTime('start', '2:05');
  await key('Enter');
  await typeTime('end', '2:3b');
  await key('Enter');
  t.ok('desktop: the times can be typed too', await timeIn('start') === '2:05' && /is not a time/.test(await timeError()), await timeError());
  await tap(q('[data-clip-set=end]'));
  t.ok('desktop: the sheet is 900 px wide or more, the transcript beside the form, the player under it', wide.w >= 900 && wide.right && wide.under && wide.tall && wide.inside && wide.sw === wide.cw, JSON.stringify(wide));
  if (SHOTS) {
    const { writeFileSync } = await import('node:fs');
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/clip-sheet-desktop.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await wait(800);
  // Done closes the saved sheet (section 6 leaves by "See all my clips" instead): a short
  // clip from two lines, saved with this browser's guest key from section 6.
  await tap(q('[data-clip-lines-open]'));
  await until(`!!${q('[data-clip-lines-back]')}`, 3000);
  await typeTime('start', '1:30');
  await key('Enter');
  await typeTime('end', '1:9x');
  await key('Enter');
  t.ok('the transcript view: a time can be typed, and the reason stands there too', await timeIn('start') === '1:30' && /is not a time/.test(await timeError()) && await js(`!!${q('[data-clip-lines-back]')} && ${q('[data-clip-time-error]')}.getBoundingClientRect().bottom <= 844 - 336`), await timeError());
  await shot('clip-lines-time-error');
  await tap(`document.querySelector('[data-clip-cue="${far}"]')`);
  await until(`!!document.querySelector('[data-clip-cue-start]')`, 3000);
  await tap(q('[data-clip-cue-start]'));
  await wait(300);
  await tap(`document.querySelector('[data-clip-cue="${far + 2}"]')`);
  await until(`!!document.querySelector('[data-clip-cue-end]')`, 3000);
  await tap(q('[data-clip-cue-end]'));
  await wait(300);
  t.equal('START and END come from two lines', [toSec(await timeIn('start')), toSec(await timeIn('end')) > farAt], [farAt, true]);
  await js(`(() => { const i = ${q('[data-clip-title]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'e2e done check'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await tap(q('[data-clip-save]'));
  if (await until(`!!document.querySelector('[data-start-guest]') || !!document.querySelector('[data-clip-saved]')`, 10000) && await js(`!!document.querySelector('[data-start-guest]')`)) await tap(q('[data-start-guest]'));
  t.ok('a second clip saves', await until(`!!document.querySelector('[data-clip-saved]')`, 20000), await text('[data-clip-error]'));
  const id2 = (await text('[data-clip-url]')).split('/clip/')[1];
  await tap(q('[data-clip-done]'));
  await wait(500);
  t.ok('Done closes the sheet', await js(`!document.querySelector('[data-clip-sheet]')`));
  // Delete it as 7c does, so a run leaves no clip behind.
  await send('Page.navigate', { url: `${APP}/podcasts/clips` });
  t.ok('My clips lists the second clip', await until(`!!document.querySelector('[data-my-clip="${id2}"]')`, 20000), await text('[data-my-clips]'));
  await centre(`[data-my-clip="${id2}"] [data-my-clip-delete]`);
  await tap(q(`[data-my-clip="${id2}"] [data-my-clip-delete]`));
  await until(`!!(${del})`, 3000);
  await tap(del);
  t.ok('...and DELETE removes it', await until(`!document.querySelector('[data-my-clip="${id2}"]')`, 15000));
} else {
  t.fail('the candr episode loads', 'no PLAY button');
}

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
