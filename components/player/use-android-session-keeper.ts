'use client';

import { useEffect } from 'react';
import { logPlayback } from '@/lib/playback-log';
import { useApp } from '@/lib/store';
import { interrupted, pausedFromOutside, startedFromOutside } from './use-outside-pause';

/**
 * ANDROID ONLY: a silent, looping `<audio>` that plays while the store says
 * playing, so the lock-screen player does not vanish at every track change.
 *
 * Reported from Chad's Android phone on 2026-11-14 (the Boost Me Buddy
 * Zapstore app, a favorites shuffle): the lock-screen player disappeared for
 * a moment at each track change — ⏭ and a song ending alike — and came back
 * when the next song started.
 *
 * WHY: Chrome's lock-screen and notification player belongs to the page's
 * media SESSION, and the session is active only while it holds a player.
 * `<Player>` plays every track through one `<audio>`, and a new `src` makes
 * Chrome destroy the media player behind it and create another (measured
 * over CDP: `kWebMediaPlayerDestroyed`, then a new player id). A track that
 * ENDS leaves the session even before that. Until the next file plays, the
 * session holds no player, and Android removes the lock-screen player.
 *
 * So a second player stays in the session across the gap. Four rules:
 * - **It follows `isPlaying`, never the element.** A track change keeps
 *   `isPlaying` true (the shuffle, Up Next and an album all step with
 *   `isPlaying: true`), so the keeper plays straight through it, and a pause
 *   pauses it — or the lock screen would draw ❚❚ over a paused app.
 * - **Longer than 5 s.** Chrome counts shorter media as a ONE-SHOT player
 *   (`kMinimumDurationForContentSecs`), and a session that holds one is not
 *   controllable: the lock-screen buttons go dead. The loop is 10 s.
 * - **Not in the document.** A detached element's events never reach the
 *   document's capture listeners, so it writes no `m.*` lines to the playback
 *   log and does not trigger `useMediaSession`'s handler hand-over.
 * - **Full-rate stereo, never a telephone rate.** Chrome on Android mixes
 *   players into one output stream only when they have the same channel
 *   layout, and that stream runs at the sample rate of the first one to
 *   start. The first keeper was 8000 Hz MONO, so a mono podcast that started
 *   after it played at 8 kHz, like an old telephone (chrome://media-internals:
 *   output `sample_rate 8000`, `MONO`, while the mp3 decoded at 44100); a
 *   stereo track got an output of its own and was not hit. A pause long
 *   enough to close the output re-ran the race, which is why the sound came
 *   and went. At 48 kHz stereo the keeper never shares an output with a mono
 *   track, and a stereo track that starts after it plays at 48 kHz. Pinned
 *   by `npm run e2e:androidkeeper`; the limit is in docs/ui.md.
 *
 * The page sets `setPositionState`, `playbackState` and every action handler,
 * so Chrome takes the position and the buttons from the PAGE, not from either
 * player; a second player does not change the seek bar or the controls.
 *
 * Not on iOS, where this fault was not seen and where a second element is a
 * risk to background play (#555), and not on a desktop.
 */
const KEEPER_SECONDS = 10;
const RATE = 48000;
const CHANNELS = 2;

let keeper: HTMLAudioElement | null = null;

/** 8-bit stereo PCM, where 128 is silence. ~940 KB, built once, never fetched. */
function silentWav(seconds: number): Blob {
  const n = RATE * CHANNELS * seconds;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF'); v.setUint32(4, 36 + n, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, CHANNELS, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * CHANNELS, true); v.setUint16(32, CHANNELS, true); v.setUint16(34, 8, true);
  ascii(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return new Blob([buf], { type: 'audio/wav' });
}

/**
 * Android pauses and restarts EVERY player of the session, the keeper too (docs/ui.md,
 * "Another app takes the audio"):
 * - it starts the keeper while the app is paused: after a call the player plays on with it,
 *   else stop it, or it holds the audio;
 * - it pauses the keeper while the player's element has no sound yet (between two songs, a
 *   wait for the signal). That element is not in the session then and hears nothing, so
 *   this pause is the only word of it.
 */
let playerSounds: () => boolean = () => true;
function onKeeperPlay(): void {
  if (useApp.getState().isPlaying) return;
  startedFromOutside('keeper', interrupted() ? 'resume' : 'system');
  if (!useApp.getState().isPlaying) keeper?.pause();
}
function onKeeperPause(): void {
  if (!keeper?.paused || !useApp.getState().isPlaying || playerSounds()) return;
  pausedFromOutside('keeper', 'now');
}

function keeperElement(): HTMLAudioElement {
  if (!keeper) {
    keeper = new Audio(URL.createObjectURL(silentWav(KEEPER_SECONDS)));
    keeper.loop = true;
    keeper.preload = 'auto';
    keeper.addEventListener('play', onKeeperPlay);
    keeper.addEventListener('pause', onKeeperPause);
  }
  return keeper;
}

function onAndroid(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

/**
 * @param sounds whether the player's own element gives sound now (for `onKeeperPause`).
 */
export function useAndroidSessionKeeper(isPlaying: boolean, sounds: () => boolean): void {
  playerSounds = sounds;
  useEffect(() => {
    if (!onAndroid()) return;
    const el = keeperElement();
    if (isPlaying) {
      if (!el.paused) return;
      el.play().then(
        () => logPlayback('keeper', { on: 1 }),
        // A refusal costs only the fix: the lock screen gaps as it did before.
        (e: unknown) => logPlayback('keeper', { on: 0, err: e instanceof Error ? e.name : 'unknown' }),
      );
    } else if (!el.paused) {
      el.pause();
      logPlayback('keeper', { on: 0 });
    }
  }, [isPlaying]);

  // `<Player>` lives in the root layout, so this runs at a page unload or a
  // dev remount; a keeper left playing would hold the session on its own.
  useEffect(() => () => { playerSounds = () => true; keeper?.pause(); }, []);
}
