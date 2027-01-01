// Drives the REAL <Player> in a real browser and asserts where an episode
// resumes, and what `bmb:resume` holds at each step.
//
// WHY THIS IS AN E2E AND NOT A `check:*`. The rules in lib/resume-position.ts
// are two thresholds and a key; the ways this feature breaks are all in the
// WIRING between the store, the writer's subscription and the source effect:
//
// - a new source's first `timeupdate` reports ~0 BEFORE `loadedmetadata` seeks,
//   and a writer that recorded it would erase the saved point during the very
//   load that returns the listener to it. It is a transient that lasts about
//   as long as `loadedmetadata` takes — well under 100 ms on a warm element —
//   so neither an endpoint read nor a poll sees it: step 4 wraps
//   `Storage.prototype.setItem` and records EVERY value written. And it
//   happens only IN-SESSION: Chromium fires `emptied` then `timeupdate@0.0`
//   when the source changes on an element that was somewhere else, which a
//   freshly loaded page never is. Measured, with the 15 s floor set to 0:
//   a reload and a 100 ms poll both passed that broken build.
// - the OUTGOING episode must be flushed from the store's `prev` state when
//   another one starts, because `play()` replaces `current` and `positionSec`
//   in one update. Step 3 moves the head less than the periodic-write distance
//   first, so only that flush can account for the value it reads.
// - `ended` deletes the entry through the pause flush, with no code in
//   `onEnded` — nothing but a real element reaching its end proves that. The
//   same flush writes `bmb:played`, which the PLAYED mark reads.
//
// It also pins the two things the feature must NOT do: an explicit start (a
// chapter tap) outranks the saved point, and a music track saves nothing.
//
//   npm run build && npm start          # in another terminal
//   npm run e2e:resume                  # add --headed to watch it
//
// Its shows are invented (scripts/fixed-feeds.mjs). Until 2026-12-27 it used a real episode, and
// went red when the show's newest one got a chapter of the same name: the test pressed that one,
// in the player, and the app rightly played it.
//
// The browser comes from scripts/cdp.mjs: CHROME_PATH, else the usual install
// paths. It is muted and on a free debug port, so a leftover browser can
// neither answer for this run nor be heard, and it is closed on any exit.
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { ALBUM, LONG_SHOW, fixedMedia, itemOf } from './fixed-feeds.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';

/** Over two hours, with a chapters JSON. */
const LONG = itemOf(LONG_SHOW, 'A Very Long Evening');
const POD = LONG_SHOW.guid;
const EPISODE_GUID = LONG.guid;
const CHAPTER = 'Behind The Counter';
const CHAPTER_START = LONG.chapters.find((c) => c.title === CHAPTER).startTime;
/** `medium=music`, so `playsAsTracks`. */
const MUSIC = ALBUM.guid;

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm start\` (after \`npm run build\`) in another terminal.`);

const media = await fixedMedia();
const { page } = await launchChrome({ name: 'resume', autoplay: true, args: ['--window-size=1200,900', ...media.args] });
const { send, js, until } = page;

const t = checker();
const check = (label, ok, detail) => t.ok(label, ok, detail);
const finish = async () => {
  console.log(t.fails ? `\n${t.fails} resume check(s) FAILED.` : '\nAll resume checks passed.');
  await exit(t.fails ? 1 : 0);
};
const go = async (url) => { await send('Page.navigate', { url }); await wait(1500); };

// `textContent`, not `innerText`: the app uppercases labels in CSS and
// innerText reports the rendered case.
const EP_KEY = `::${EPISODE_GUID}`;
/** The stored entry for the long episode, or null. */
const entry = () => js(`(() => { const m = JSON.parse(localStorage.getItem('bmb:resume') || '{}');
  const k = Object.keys(m).find(k => k.endsWith(${JSON.stringify(EP_KEY)})); return k ? m[k] : null; })()`);
const playButton = `[...document.querySelectorAll('button')].find(b => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
const audioState = () => js(`(() => { const a = document.querySelector('audio');
  return a ? { t: a.currentTime, d: a.duration, paused: a.paused, ended: a.ended, ready: a.readyState } : null; })()`);
const setTime = (t) => js(`(() => { document.querySelector('audio').currentTime = ${t}; return true; })()`);
const pause = () => js(`(() => { const b = document.querySelector('button[aria-label="Pause"]'); b && b.click(); return !!b; })()`);
const playing = `(() => { const a = document.querySelector('audio'); return a && a.readyState >= 1 && !a.paused; })()`;
/** From the episode page back to the show's list, in-app (no page load, so no
 *  `pagehide` flush to muddy what a step measures). */
const backToList = async () => {
  await js(`(() => { const b = [...document.querySelectorAll('button')].find(b => /back to episodes/i.test(b.textContent)); b && b.click(); return !!b; })()`);
  await until(`document.querySelectorAll('li button[data-row-play][aria-label^="Play "]').length > 1`);
  await revealOwnRow();
};
/** LOAD MORE until the row is there. */
const revealOwnRow = async () => {
  for (let i = 0; i < 5; i++) {
    if (await js(`[...document.querySelectorAll('li')].some(l => l.textContent.includes(${JSON.stringify(title)}))`)) return true;
    const more = await js(`(() => { const b = [...document.querySelectorAll('button')].find(b => /^Load more episodes/i.test(b.textContent.trim())); b && b.click(); return !!b; })()`);
    if (!more) return false;
    await wait(500);
  }
  return false;
};
let title = '';
/** Press play on the first row that is not the long episode and CAN play. The show
 *  lists a pending live item first before each broadcast, and its Play is
 *  disabled ("Not started yet"): pressing it changed nothing, so every check
 *  after this one failed on whichever days the feed carried that item. */
const PLAYABLE = 'button[data-row-play][aria-label^="Play "]:not([disabled])';
const playOtherRow = () => js(`(() => {
  const li = [...document.querySelectorAll('li')].find(l => l.querySelector('${PLAYABLE}') && !l.textContent.includes(${JSON.stringify(title)}));
  if (!li) return false; li.querySelector('${PLAYABLE}').click(); return true; })()`);
/** Open the long episode's page from its row. */
const openOwnRow = () => js(`(() => { const li = [...document.querySelectorAll('li')].find(l => l.textContent.includes(${JSON.stringify(title)}));
  const b = li && [...li.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(title)})); (b || li)?.click(); return !!li; })()`);

await send('Page.enable');
await send('Runtime.enable');
await go(`${APP}/privacy`);
await js(`(() => { localStorage.clear(); return true; })()`);

console.log('1. Play, move to 5:00, pause — the pause writes the place');
await go(`${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}`);
if (!await until(`!!${playButton}`)) { check('the episode page renders a PLAY button', false, 'no button'); await finish(); }
title = await js(`document.querySelector('h2')?.textContent.trim()`);
await js(`${playButton}.click()`);
check('the episode starts playing', await until(playing), JSON.stringify(await audioState()));
await setTime(300);
await wait(2500);
await pause();
await wait(800);
let e = await entry();
check('bmb:resume holds ~300 s for the episode', e && e.t >= 299 && e.t < 306, JSON.stringify(e));

console.log('\n2. Reload — the player offers the saved place, and playing starts there');
await go(`${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}`);
await until(`!!${playButton}`);
// Since #486 a reload puts the episode back IN THE PLAYER, paused at its saved
// place, so the place is on the mini-bar's seek bar and the page's button is
// the current episode's plain "▶ RESUME" — it read "▶ RESUME 5:0x" while the
// player came back empty. 5:0x, not 5:00: the episode kept playing for the
// 2.5 s before the pause.
const seekAt = `(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); return i ? Number(i.value) : null; })()`;
await until(`(() => { const v = ${seekAt}; return v !== null && v >= 299; })()`);
const back = await js(seekAt);
check('the reload puts it back in the player at ~5:0x', back !== null && back >= 299 && back < 306, `seek bar: ${back}`);
const label = await js(`${playButton}.textContent.trim()`);
check('the button reads "▶ RESUME"', label === '▶ RESUME', `read: ${label}`);
await js(`${playButton}.click()`);
await until(playing);
await wait(5000);
const a2 = await audioState();
check('the element resumed at ~5:00', a2 && a2.t >= 299 && a2.t < 320, JSON.stringify(a2));

console.log('\n2b. Reload where the engine LOSES the start seek, as the iPhone does — ▶ still starts at the saved place');
// Chrome keeps every `currentTime` assignment, so step 2 cannot see what an
// iPhone did on 2026-11-20 (iOS 27.2.1, Safari): after a reopen the episode
// came back PAUSED at its saved 1:40, the player seeked the paused element at
// `loadedmetadata` (readyState 1, nothing buffered), and WebKit never finished
// that seek — no `seeked`, and from then on `currentTime` read 100 at every
// event while ▶ played the SOUND from 0:00, never fired `playing`, and the bar
// sat at 1:40. Its playback log:
//   m.loadedmetadata el=a rs=1 ct=0 paused=1
//   seek.start el=a ev=loadedmetadata from=0 to=100
//   m.play el=a rs=1 ct=100 paused=0
//   m.canplay el=a rs=3 ct=100 paused=0      (no m.seeked, no m.playing)
// A seek made while the element PLAYS is the case #485 verified on an iPhone.
// So the stub makes Chrome behave as both measurements did:
//   'paused' — every seek made while the <audio> is paused is LOST. The rule
//              this pins: the player makes none (it reads its own `currentTime`,
//              which on the iPhone said "done" — so the outcome alone cannot
//              catch a player that seeks while paused and is fooled by it);
//   'once'   — the first seek made while it plays is lost too, as Safari can
//              (docs/ui.md, "Switching AUDIO → VIDEO"); a later check re-applies.
// It lets every assignment through again once the step has measured, so the
// steps below seek as before.
const loseStartSeeks = (mode) => `(() => {
  const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  let on = true;
  let playingLeft = ${mode === 'once' ? 1 : 0};
  window.__lost = { paused: [], playing: [] };
  window.__stubOn = true;
  window.__stopLosing = () => { on = false; };
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true,
    enumerable: d.enumerable,
    get() { return d.get.call(this); },
    set(v) {
      if (on && this instanceof HTMLAudioElement && v > 1) {
        const seen = { to: Math.round(v), rs: this.readyState };
        if (this.paused) { window.__lost.paused.push(seen); return; }
        if (playingLeft > 0) { playingLeft -= 1; window.__lost.playing.push(seen); return; }
      }
      d.set.call(this, v);
    },
  });
})();`;
for (const mode of ['paused', 'once']) {
  await pause();
  await wait(800);
  const saved = (await entry())?.t ?? null;
  const { result: { identifier } } = await send('Page.addScriptToEvaluateOnNewDocument', { source: loseStartSeeks(mode) });
  await go(`${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}`);
  await until(`!!${playButton}`);
  await until(`(() => { const v = ${seekAt}; return v !== null && v >= ${(saved ?? 300) - 1}; })()`);
  // Long enough for a paused element's `loadedmetadata` and `canplay`, which
  // is where a seek on a paused element came from.
  await wait(2000);
  await js(`${playButton}.click()`);
  await until(playing);
  await wait(4000);
  const a = await audioState();
  const bar = await js(seekAt);
  const lost = await js(`window.__stubOn ? window.__lost : null`);
  await js(`(() => { window.__stopLosing(); return true; })()`);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  check(`${mode}: the stub was installed, so this step measured something`, !!lost, JSON.stringify(lost));
  check(`${mode}: no start seek was made while the element was paused`,
    !!lost && lost.paused.length === 0, JSON.stringify(lost?.paused));
  if (mode === 'once') {
    check('once: one seek made while playing was lost, so a later check had to re-apply it',
      !!lost && lost.playing.length === 1, JSON.stringify(lost?.playing));
  }
  check(`${mode}: the element resumed at the saved place (${saved})`,
    saved !== null && a && a.t >= saved - 1 && a.t < saved + 15, JSON.stringify(a));
  check(`${mode}: the bar shows the element's place, not only the saved one`,
    a && bar !== null && Math.abs(bar - a.t) < 2, `bar: ${bar}, element: ${a?.t}`);
}

console.log('\n2c. On the reopened, PAUSED episode, ⏭ chapter moves the place, and ▶ starts THERE — with a saved place and without one');
// Reported from an iPhone on beta, 2026-12-15: an episode back in the player
// after a reopen, chapter skips while paused, then ▶ — and the sound started
// at 0:00 under a bar that read 34:26. The start seek of 2b was never the
// only seek of a paused element: `seekMedia` (the seek bar and the chapter
// ⏮/⏭), `skipBy`, the lock screen's `seekto` and `requestSeek` all wrote
// `currentTime` on it at once, which is the seek an iPhone loses (2b). Two
// passes, because the start seek is armed only for a saved place: without
// one (`startAt` 0) there is nothing pending to take the new target, and the
// seek must still wait for ▶. The 'paused' stub loses every seek made while
// the <audio> is paused; Chrome keeps them, so only the stub can see this.
const visible = (sel) => `[...document.querySelectorAll('${sel}')].find(b => b.offsetParent && !b.disabled)`;
const dropSaved = `(() => { const m = JSON.parse(localStorage.getItem('bmb:resume') || '{}');
  for (const k of Object.keys(m)) if (k.endsWith(${JSON.stringify(EP_KEY)})) delete m[k];
  localStorage.setItem('bmb:resume', JSON.stringify(m)); })();`;
for (const withSaved of [true, false]) {
  const tag = withSaved ? 'saved place' : 'no saved place';
  await pause();
  await wait(800);
  const ids = [(await send('Page.addScriptToEvaluateOnNewDocument', { source: loseStartSeeks('paused') })).result.identifier];
  if (!withSaved) ids.push((await send('Page.addScriptToEvaluateOnNewDocument', { source: dropSaved })).result.identifier);
  await go(`${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}`);
  await until(`!!${playButton}`);
  await wait(2000);
  const startBar = await js(seekAt);
  await js(`document.querySelector('${MINI_BAR}').click()`);
  const nextChapter = visible('button[aria-label="Next chapter"]');
  const found = await until(`!!${nextChapter}`, 20000);
  for (let i = 0; i < 2 && found; i++) {
    await js(`${nextChapter}.click()`);
    await wait(500);
  }
  const target = await js(seekAt);
  const before = await audioState();
  check(`${tag}: ⏭ moved the bar while the episode sat paused`, found && target !== null && target > (startBar ?? 0) + 1,
    `bar ${startBar} → ${target}, element ${JSON.stringify(before)}`);
  await js(`${visible('button[aria-label="Play"]')}.click()`);
  await until(playing);
  await wait(4000);
  const a = await audioState();
  const bar = await js(seekAt);
  const lost = await js(`window.__stubOn ? window.__lost : null`);
  await js(`(() => { window.__stopLosing(); return true; })()`);
  for (const identifier of ids) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  check(`${tag}: no seek was made while the element was paused`,
    !!lost && lost.paused.length === 0, JSON.stringify(lost?.paused));
  check(`${tag}: ▶ started at the chapter (${target}), not at the old place`,
    target !== null && a && a.t >= target - 1 && a.t < target + 15, JSON.stringify(a));
  check(`${tag}: the bar shows the element's place`,
    a && bar !== null && Math.abs(bar - a.t) < 2, `bar: ${bar}, element: ${a?.t}`);
  await js(`document.querySelector('[aria-label="Close fullscreen player"]')?.click()`);
  await wait(800);
}

console.log('\n3. Start another episode — the outgoing one is flushed from the store');
await setTime(600);
await wait(2500);
// Under the periodic-write distance from 600, so the store moves and nothing
// else writes: only the episode-change flush can put ~605+ on disk.
await setTime(605);
await wait(2000);
e = await entry();
check('no periodic write inside the 10 s distance', e && e.t < 604, JSON.stringify(e));
await backToList();
check('another episode row was started', await playOtherRow(), 'no other row with a Play button');
await wait(1500);
e = await entry();
check('the first episode was saved at ~605 when it was replaced', e && e.t >= 604 && e.t < 615, JSON.stringify(e));
const rowText = await js(`(() => { const li = [...document.querySelectorAll('li')].find(l => l.textContent.includes(${JSON.stringify(title)})); return li ? li.textContent : null; })()`);
check('its row says how much is left', !!rowText && /min left/.test(rowText), rowText ? rowText.slice(0, 160) : 'row not in the list');

console.log('\n4. Resume it in-session — the switch does not erase the saved place');
// The other episode must be somewhere other than 0 when the source changes,
// or the element has no transient 0 to report.
await wait(3000);
await openOwnRow();
await until(`!!${playButton}`);
const label4 = await js(`${playButton}.textContent.trim()`);
check('the button reads "▶ RESUME 10:0x"', /^▶ RESUME 10:[01]\d$/.test(label4 ?? ''), `read: ${label4}`);
await js(`(() => { window.__low = Infinity; window.__writes = 0;
  const set = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    if (k === 'bmb:resume') { window.__writes++; const m = JSON.parse(v);
      const key = Object.keys(m).find(x => x.endsWith(${JSON.stringify(EP_KEY)}));
      window.__low = Math.min(window.__low, key ? m[key].t : -1); }
    return set.call(this, k, v);
  };
  window.__unwrap = () => { Storage.prototype.setItem = set; };
  return true; })()`);
await js(`${playButton}.click()`);
await until(playing);
// The first write is the one after 10 s of play (WRITE_EVERY_SEC). There was an earlier one until
// 2027-01-01: the new file's 0 went to the bar and back. Now no clock counts before its jump is done.
await wait(5000);
await until('window.__writes > 0', 15000);
const low = await js(`(() => { window.__unwrap(); return window.__low; })()`);
const writes = await js(`window.__writes`);
check('the switch wrote bmb:resume at least once', writes > 0, `writes: ${writes}`);
const a4r = await audioState();
check('the element resumed at ~10:05', a4r && a4r.t >= 604 && a4r.t < 635, JSON.stringify(a4r));
check('no write during the switch lowered the saved place', low >= 600, `lowest written: ${low} (-1 = entry deleted)`);

console.log('\n5. A chapter tap outranks the saved place');
// The episode must not be current, or a chapter tap seeks in place instead of
// calling play(). Start the other one again first.
await backToList();
check('the other episode was started again', await playOtherRow(), 'no other row with a Play button');
await wait(1500);
await openOwnRow();
await until(`!!${playButton}`);
// The Chapters tab exists only once the chapters JSON has arrived, and a fixed
// 1 s wait pressed nothing on a slow fetch (measured 2026-11-20): wait for the
// tab, then for the row.
const CHAPTERS_TAB = `[...document.querySelectorAll('button, [role="tab"]')].find(b => /^Chapters/i.test(b.textContent.trim()))`;
await until(`!!${CHAPTERS_TAB}`, 20000);
await js(`(() => { const t = ${CHAPTERS_TAB}; t && t.click(); return !!t; })()`);
// On the episode's own page: the player lists the chapters of what PLAYS, which can have one of the same name.
const CHAPTER_ROW = `[...document.querySelectorAll('main button')].find(b => !b.closest('[data-fullscreen-player], ${MINI_BAR}') && b.textContent.includes(${JSON.stringify(CHAPTER)}))`;
await until(`!!${CHAPTER_ROW}`, 10000);
const tapped = await js(`(() => { const b = ${CHAPTER_ROW}; b && b.click(); return !!b; })()`);
check(`the "${CHAPTER}" chapter row exists`, tapped, 'no chapter button');
await until(playing);
await wait(4000);
const a4 = await audioState();
check('playback started at the chapter, not at ~605', a4 && Math.abs(a4.t - CHAPTER_START) < 20, JSON.stringify(a4));

console.log('\n6. Play to the end — the entry is deleted, and the finish recorded');
const d = (await audioState())?.d;
await setTime(d - 4);
const ended = await until(`document.querySelector('audio')?.ended`, 20000);
check('the element reached its end', ended, JSON.stringify(await audioState()));
await wait(800);
e = await entry();
check('bmb:resume no longer holds the episode', e === null, JSON.stringify(e));
// The same flush records the finish, so the finished episode does not read as
// one never started.
const played = await js(`(() => { const m = JSON.parse(localStorage.getItem('bmb:played') || '{}');
  return Object.keys(m).some(k => k.endsWith(${JSON.stringify(EP_KEY)})); })()`);
check('bmb:played records the finish', played, await js(`localStorage.getItem('bmb:played')`));
check('the episode page shows ✓ PLAYED', await until(`document.body.textContent.includes('✓ PLAYED')`, 3000), 'no mark');

console.log('\n7. An element that lost its buffer is put back, and the place survives');
// Reported twice from an iPhone, the second time WITH THE DOWNLOAD STILL
// PRESENT, which is what ruled out eviction: "I did resume the episode earlier
// without an issue but the second time I tried minutes later it started over."
//
// iOS releases a backgrounded media element's buffer. It returns playable but
// sitting at 0, and nothing in the source effect re-runs — its deps are the
// episode and the url, and neither changed. So it plays from the beginning
// while the store and storage still hold the real place, and fifteen seconds
// later the writer has replaced 17:04 with 16. `RESUME_MIN_SEC` is the only
// reason the FIRST attempt survived.
//
// HOW THIS TEST MOVES THE PLAYHEAD IS THE TEST. Writing `audio.currentTime`
// directly is an element moving on its own — no control was pressed, nothing
// called `markDeliberateSeek`. The seek bar is driven for the deliberate half,
// because writing `currentTime` is precisely what must not count as intent.
await go(`${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}`);
await until(`!!${playButton}`);
await js(`${playButton}.click()`);
await until(playing);
await setTime(1024);
await wait(2500);
let deep = await entry();
check('a place 17 minutes in is saved', deep && deep.t >= 1020 && deep.t < 1045, JSON.stringify(deep));

// The element comes back at the start, exactly as iOS leaves it.
await setTime(5);
await wait(2500);
const restored = await audioState();
check('the element is PUT BACK to where it was', restored && restored.t > 1000, JSON.stringify(restored));
const kept = await entry();
check('...and the saved place was never overwritten', kept && kept.t >= 1020, JSON.stringify(kept));

// Five minutes in is past any distance threshold — the earlier positional guard
// failed here, reporting t: 296.
await setTime(296);
await wait(2500);
const restored2 = await audioState();
check('...and again from five minutes in', restored2 && restored2.t > 1000, JSON.stringify(restored2));
const kept2 = await entry();
check('...with the saved place still intact', kept2 && kept2.t >= 1020, JSON.stringify(kept2));

// A DELIBERATE rewind is the same numbers with a gesture in front of them. It
// must be honoured — both by the player, which must not undo it, and by the
// writer, which must record it.
const scrub = (t) => js(`(() => {
  const r = document.querySelector('input[type=range].seek') || document.querySelector('input[type=range]');
  if (!r) return false;
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  set.call(r, String(${t}));
  r.dispatchEvent(new Event('change', { bubbles: true }));
  r.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
check('the seek bar is reachable', await scrub(150), true);
await wait(2500);
const afterScrub = await audioState();
check('a deliberate rewind is NOT undone', afterScrub && afterScrub.t < 400, JSON.stringify(afterScrub));
const moved = await entry();
check('...and it IS recorded', moved && moved.t >= 145 && moved.t < 400, JSON.stringify(moved));

// An ordinary mid-episode scrub, nowhere near the start.
await scrub(3000);
await wait(2000);
await scrub(2400);
await wait(2500);
const scrubbed = await entry();
check('a mid-episode scrub still saves', scrubbed && scrubbed.t >= 2380 && scrubbed.t < 2470, JSON.stringify(scrubbed));
await pause();
await wait(600);

console.log('\n7b. Skipping on a PAUSED episode is not undone when play resumes');
// Written against a reported "the skip buttons don't work" that it did NOT
// reproduce, and kept anyway as a behaviour pin.
//
// THIS SECTION PASSES WITH AND WITHOUT the baseline lines in `seekMedia` and
// `skipBy` — say so rather than let a future reader assume it guards them.
// Chromium fires `timeupdate` when `currentTime` is assigned even on a paused
// element, so the restore's baseline stays fresh there on its own; WebKit is
// not verified to. What this does pin is the behaviour itself: skipping a
// PAUSED episode back past RESTORE_JUMP_SEC and then playing must leave the
// listener where they put themselves, not where the restore thinks they were.
//
// The presses go through the REAL button, and the gap between the last press
// and play is deliberately longer than DELIBERATE_SEEK_WINDOW_MS (15 s), so
// `seekedRecently()` has expired and only the baseline can save it.
await go(`${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}`);
await until(`!!${playButton}`);
await js(`${playButton}.click()`);
await until(playing);
// Positioned through the SEEK BAR, not `setTime`: a raw `currentTime` write is
// exactly what the restore undoes, so using one here would be the test fighting
// the feature rather than exercising it.
const scrub7b = (t) => js(`(() => {
  const r = document.querySelector('input[type=range].seek') || document.querySelector('input[type=range]');
  if (!r) return false;
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  set.call(r, String(${t}));
  r.dispatchEvent(new Event('change', { bubbles: true }));
  r.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
check('the seek bar is reachable', await scrub7b(900), true);
await wait(2500);
await pause();
await wait(1000);
const pausedAt = await audioState();
check('paused, with a position to skip back from', pausedAt && pausedAt.paused && pausedAt.t > 300, JSON.stringify(pausedAt));
const startedAt = pausedAt.t;

const tapSkipBack = () => js(`(() => {
  const b = [...document.querySelectorAll('button')].filter(x => (x.getAttribute('aria-label') || '') === 'Skip back 15 seconds');
  if (!b.length) return false; b[b.length - 1].click(); return true;
})()`);
let taps = 0;
for (let i = 0; i < 12; i++) { if (await tapSkipBack()) taps++; await wait(120); }
check('the skip-back control was pressed twelve times', taps === 12, `presses: ${taps}`);
const afterTaps = await audioState();
// Twelve presses of −15 s is three minutes: well past RESTORE_JUMP_SEC, which is
// the whole point — a smaller total would not reach the condition being tested.
check('...and the presses moved it back ~3 minutes',
  afterTaps && startedAt - afterTaps.t > 150, `${startedAt} -> ${afterTaps && afterTaps.t}`);
const target = afterTaps.t;

// Let the deliberate-seek window lapse, so only the baseline can hold the line.
await wait(16000);
await js(`(() => { const b = document.querySelector('button[aria-label="Play"]'); b && b.click(); return !!b; })()`);
await until(playing);
await wait(3000);
const afterPlay = await audioState();
check('pressing play does NOT yank it back', afterPlay && afterPlay.t < target + 30, `skipped to ${target}, play left it at ${afterPlay && afterPlay.t}`);
await pause();
await wait(600);

console.log('\n8. A music track saves nothing');
await go(`${APP}/?podcast=${MUSIC}`);
await until(`!!document.querySelector('li button[data-row-play][aria-label^="Play "]')`);
await js(`document.querySelector('li button[data-row-play][aria-label^="Play "]').click()`);
check('the track starts playing', await until(playing), JSON.stringify(await audioState()));
const md = (await audioState())?.d;
await setTime(Math.min(60, Math.max(20, (md || 120) / 2)));
await wait(2500);
await pause();
await wait(800);
const musicKeys = await js(`Object.keys(JSON.parse(localStorage.getItem('bmb:resume') || '{}')).filter(k => k.startsWith(${JSON.stringify(MUSIC)}))`);
check('no entry for the music feed', Array.isArray(musicKeys) && musicKeys.length === 0, JSON.stringify(musicKeys));

await finish();
