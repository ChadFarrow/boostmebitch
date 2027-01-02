'use client';

import { useApp } from '@/lib/store';
import { isWebKit } from '@/lib/util';

/**
 * WHO MUTES AN ELEMENT OF THE PLAYER, AND WHEN. Every `el.muted` of the player is set here.
 *
 * **ON AN IPHONE, SOUND THAT STARTS MUTED IS DEAD** (#1175, #1176, measured on iOS 27.2 with
 * `npm run ios:start`): an MP3 that is muted at the moment its sound starts says `playing`, and
 * then `pause` and `ended` some ms later, at whatever place it stands, also at 0:00, from the
 * network and from a blob. HLS sound stands still at 0:00 instead. A file with a picture is not
 * touched by it. Mute it once it runs, and it plays on; ▶ after a pause is a start again.
 * We muted from ▶ to `seeked`, so that the beginning is not heard under a bar that says 27:25:
 * every start at a saved place ended there. A listener who muted the player had the same fault.
 *
 * So on WebKit an element is muted only while its sound RUNS: from the moment that its clock moves
 * to the next `pause`, the next source, or the moment that it runs out of data. `playing` alone is too early: on a busy phone it came
 * before the sound, and a song muted there ended at 0.001 s. What is heard of a muted item is
 * that moment, a tenth of a second. Other browsers mute at once, and so does a picture here.
 */
const LOOK_MS = 25;
const MOVED_SEC = 0.05;
const SLACK_SEC = 0.5;
const silent = new WeakSet<HTMLMediaElement>();
const behind = new WeakSet<HTMLMediaElement>();
const running = new WeakSet<HTMLMediaElement>();
const watched = new WeakSet<HTMLMediaElement>();
const clocks = new WeakMap<HTMLMediaElement, { at: number; ms: number; moved: number; timer: ReturnType<typeof setInterval> }>();

const isPicture = (el: HTMLMediaElement) => el instanceof HTMLVideoElement && el.videoWidth > 0;

/** From `playing` on: looks until the clock has moved by itself, not by a jump. A hidden page
 *  runs a timer once a second, so a step is measured against the time that passed, and each
 *  `timeupdate` looks too: that one is not slowed there. */
function watchClock(el: HTMLMediaElement): void {
  if (!isWebKit() || isPicture(el) || running.has(el) || clocks.has(el)) return;
  clocks.set(el, { at: el.currentTime, ms: performance.now(), moved: 0, timer: setInterval(() => look(el), LOOK_MS) });
}
function look(el: HTMLMediaElement): void {
  const c = clocks.get(el);
  if (!c) return;
  const ms = performance.now();
  const step = el.seeking ? 0 : el.currentTime - c.at;
  const own = step >= 0 && step < ((ms - c.ms) / 1000) * el.playbackRate + SLACK_SEC;
  c.moved = own ? c.moved + step : 0;
  c.at = el.currentTime;
  c.ms = ms;
  if (c.moved < MOVED_SEC) return;
  stopClock(el);
  running.add(el);
  applyMute(el);
}
function stopClock(el: HTMLMediaElement): void {
  clearInterval(clocks.get(el)?.timer);
  clocks.delete(el);
}

/** Gives `el` the mute it has to have now: the listener's, the silence of a jump, or a picture's. */
export function applyMute(el: HTMLMediaElement): void {
  if (!watched.has(el)) {
    watched.add(el);
    el.addEventListener('playing', () => watchClock(el));
    el.addEventListener('timeupdate', () => look(el));
    // A mute made on the browser's own buttons (picture-in-picture, an iPhone's full screen) is not
    // in the store, so nothing is written where the rule of WebKit has nothing to change.
    // The size of an HLS picture is 0 at `loadedmetadata`, and comes with a `resize` after it.
    for (const ev of ['loadedmetadata', 'resize']) el.addEventListener(ev, () => { if (isWebKit() && useApp.getState().muted) applyMute(el); });
    const stops = () => { stopClock(el); running.delete(el); if (isWebKit() && !isPicture(el)) applyMute(el); };
    for (const ev of ['pause', 'ended', 'emptied']) el.addEventListener(ev, stops);
    // Out of data, a muted sound never starts again. A jump while it runs does, muted.
    el.addEventListener('waiting', () => { if (!el.seeking) stops(); });
  }
  const on = behind.has(el) || ((useApp.getState().muted || silent.has(el)) && (!isWebKit() || isPicture(el) || running.has(el)));
  if (el.muted !== on) el.muted = on;
}

/** A picture that loads behind the sound: muted from the start, or iOS pauses the sound for it
 *  (./use-picture-return). Only for a file with a picture. */
export function setBehind(el: HTMLMediaElement, on: boolean): void {
  if (on) behind.add(el); else behind.delete(el);
  applyMute(el);
}

/**
 * SILENT UNTIL THE JUMP HAS WORKED (./start-seek). Never on a hidden page: a muted element does
 * not hold an iPhone's audio session, and the phone would put the page to sleep. `runs`: the
 * sound runs already, although `playing` did not come (a jump that an iPhone never finishes).
 */
export function silence(el: HTMLMediaElement, on: boolean, runs = false): void {
  if (on && document.visibilityState === 'hidden') return;
  // Not silent, or muted on the browser's own buttons (`applyMute`): nothing to change.
  if (!silent.has(el) && (!on || (el.muted && !useApp.getState().muted && !behind.has(el)))) return;
  if (runs) running.add(el);
  if (on) silent.add(el); else silent.delete(el);
  applyMute(el);
}
