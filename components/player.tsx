'use client';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  createHtmlPortalNode,
  InPortal,
  OutPortal,
  type HtmlPortalNode,
} from 'react-reverse-portal';
import type Hls from 'hls.js';
import { clipBringsPicture, clipHolds, clipSoundInstead, dropRefusedPlaybackRate, isKnownGoneEpisode, isKnownGoneFile, isMusicItem, makerHolds, pickOf, resolvePlaybackRate, soundInstead, startsWithPicture, useApp } from '@/lib/store';
import { markDeliberateSeek, seekedRecently } from '@/lib/resume-position';
import { storage } from '@/lib/storage';
import { useMediaSession } from './player/use-media-session';
import { useClipStop } from './player/use-clip-stop';
import { hasOwnButtons, interrupted, useOutsidePause } from './player/use-outside-pause';
import { acceptEnd, EARLY_SEC, earlyEndStep, endsEarly, heardBefore, lengthOf, useLengths, type EarlyEnd } from './player/false-end';
import { isTrailer, useResumePosition } from './player/use-resume-position';
import { applyMute, silence } from './player/mute';
import { armStartSeek, END_SEC, loadsAgainForSeek, type StartSeek } from './player/start-seek';
import { usePlayHistory } from './player/use-play-history';
import { useNowPlaying } from './player/use-now-playing';
import { useColdStart } from './player/use-cold-start';
import { useShowSpeed } from './player/use-show-speed';
import { useLateFix } from './player/use-late-fix';
import { useMusicHold } from './player/use-music-hold';
import { usePlayerHotkeys } from './player/use-player-hotkeys';
import { useSilentVideo } from './player/use-silent-video';
import { askVideoSound, muteNote } from './player/video-sound';
import { useSlowVideo } from './player/use-slow-video';
import { usePictureReturn } from './player/use-picture-return';
import { useLastPicture } from './player/use-last-picture';
import { playHidden } from './player/play-hidden';
import { useSoundReady, type SoundReady } from './player/use-sound-ready';
import { useNextProbe } from './player/use-next-probe';
import { useSignalWait } from './player/use-signal-wait';
import { keepsFirstLoad } from '@/lib/signal-wait';
import { dataSaverOn } from '@/lib/slow-video';
import { useAndroidSessionKeeper } from './player/use-android-session-keeper';
import { closePlayer, usePlayerHistory } from './player/use-player-history';
import { fmt } from '@/lib/format';
import { valueNotRead, artGateOpen, backgroundPausesVideo, boostButtonTitle, boostGate, isFeedlessStation, showLine, canPlayNativeHlsAudio, epKey, isHlsUrl, isWebKit, episodeSound, episodeVideo, hiddenVideoStops, mainFileIsVideo, soundBeside, pipNeedsOwnButton, pipSupported, playableAhead, playsAsTracks, togglePip, advanceBeforeEnd, splitAtPosition, inPictureInPicture } from '@/lib/util';
import { useChapters, chapterUrlFor, chapterPictureAt, chapterState, buildChapterNav } from '@/lib/chapters';
import { useResolvedSplitsRead, splitArtAt, nowPlayingArt } from '@/lib/track-art';
import { settlePlayedOut, startStreamingEngine, stopStreamingEngine } from '@/lib/v4v/streaming';
import { liveTargetSnapshot, startLiveValueWatcher, stopLiveValueWatcher } from '@/lib/v4v/live-value';
import { downloadManager } from '@/lib/downloads/download-manager';
import { noteHeard, startNowSync } from '@/lib/now-sync-run';
import { startQueueSync } from '@/lib/queue-sync-run';
import { startBookmarkSync } from '@/lib/bookmark-sync-run';
import { isLikelyIOS } from '@/lib/nostr';
import type { Episode, Podcast } from '@/lib/types';
import { logPlayback, playbackItemId, startPlaybackLog, watchMediaElement } from '@/lib/playback-log';
import { loadItemValue } from '@/lib/podcast-meta';
import { useLiveBlockImage } from './live-now-playing';
import { useTranscript, transcriptSourceFor, transcriptIndexAt, cuesOnShowClock } from '@/lib/transcript';
import { ChapterTicks, ChapterHoverTip, ChapterLabel } from './chapter-ui';
// DEFERRED. It is already rendered conditionally at the site below, so its code
// was in the bundle for a modal most readers never open — `dynamic()` makes the
// download match that condition. `.then((m) => m.BoostModal)` because it is a
// NAMED export and a `dynamic()` resolving the wrong shape renders nothing and
// throws no error.
const BoostModal = dynamic(
  () => import('./boost-modal').then((m) => m.BoostModal),
  { ssr: false },
);
import { StreamPulse } from './streaming-settings';
import { BoltIcon, PipIcon } from './icons';
import { FullscreenPlayer, warmPlayerPanes } from './fullscreen-player';
import { ClipSheet } from './clips/clip-sheet';
import { PodcastCover } from './podcast-cover';
import { TransportControls } from './transport-controls';
import { SpeedButton } from './player/speed-button';
import { VideoToggle, hlsJsFirstHere } from './video-toggle';
import { LiveEdge } from './player/live-edge';
import { VolumeControl } from './player/volume-control';
import { PlaySource, type PlaySourceKind } from './player/play-source';
import { liveLag, behindToShow, type LiveAnchor } from '@/lib/live-lag';
import { liveStartDepth, latchLiveDepth, liveRebufferGoal, liveHoldDone, liveBufferAhead, liveInGap, LIVE_HOLD_START_SEC, LIVE_HOLD_REARM_SEC } from '@/lib/live-start';

/** How long the now-playing art must hold still before the OS is told about it.
 *  Long enough that a run of ⏭ presses issues no lock-screen fetch at all —
 *  the timer restarts on each one — and short enough that stopping on a chapter
 *  updates the lock screen while the user is still looking at it. */

/**
 * Start an element, and PARK the store's play flag when the browser refuses.
 *
 * `play()` rejects with `NotAllowedError` when there is no user activation
 * behind it — every mobile browser and desktop Safari, for audible media. The
 * audio path has always answered that with `setPlaying(false)`, so the episode
 * sits loaded and the transport draws ▶: one tap, inside a real gesture, and it
 * plays. **The <video> path swallowed it**, and that is the one path a visitor
 * can reach with no gesture at all — `/live/<npub>` and `/stream/<naddr>` call
 * `play()` from an effect after a relay round trip, so the activation window is
 * long gone before the source is even known. The store said `isPlaying`, the
 * element was paused, and the fullscreen player drew ❚❚ over silence: the same
 * lie about what a press will do that this file already refuses to tell
 * elsewhere. Reported as "this stream isn't playing".
 *
 * ONLY `NotAllowedError`. A blanket catch here is not the audio path's blanket
 * catch arriving late — it breaks the live resume. Re-sourcing a live stream
 * (the `reloadNonce` path) tears the old source down, which rejects the PREVIOUS
 * run's pending `play()` with `AbortError`; parking on that would clear
 * `isPlayingRef` behind the new run's own async `play()`, and the resume the
 * user just asked for would silently decline to start. `NotAllowedError` is the
 * one rejection a tap can fix, and the only one that means the element is
 * parked rather than progressing.
 */
/**
 * Tell WebKit this is long-form PLAYBACK audio, not a UI sound.
 *
 * iOS decides whether audio survives a lock screen, a ringer switch and an app
 * switch from the page's audio-session type, and the default (`auto`) gets a
 * web app the conservative answer: audio stops the moment the PWA is not in
 * front. `navigator.audioSession.type = 'playback'` is the documented lever
 * (Safari 16.4+), and it is the one this app wants everywhere — a podcast and a
 * live stream are both content somebody keeps listening to with the screen off.
 *
 * Set on the first play attempt rather than at mount, because it is a statement
 * about audio we are about to make: `playback` interrupts other apps' audio and
 * ignores the silent switch, which is right for a player and rude for a page
 * nobody has pressed play on. Feature-detected and wrapped, so every browser
 * without it is a no-op.
 *
 * It does NOT make a backgrounded `<video>` keep its picture — iOS suspends
 * that regardless, and Picture-in-Picture is the answer there.
 */
function primePlaybackAudioSession(): void {
  try {
    const s = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (s && s.type !== 'playback') s.type = 'playback';
  } catch { /* unsupported, or refused — nothing to fall back to */ }
}

/**
 * `HTMLMediaElement.HAVE_FUTURE_DATA` — the lowest readyState at which the
 * element can play the next frame. Below it, playback has run dry.
 *
 * Named rather than written as `3`, because it is the whole test behind whether
 * the player may claim a live stream stopped: everything at or above it is
 * audible, everything below it is the gap the listener is hearing. A bare `3`
 * in that comparison reads as a tuning knob somebody may nudge.
 */
const HAVE_FUTURE_DATA = 3;
/** `HTMLMediaElement.HAVE_CURRENT_DATA`: from here the element holds the frame to show. */
const HAVE_CURRENT_DATA = 2;

function playOrPark(el: HTMLMediaElement, park: () => void): void {
  primePlaybackAudioSession();
  el.play().catch((e: unknown) => {
    if (e instanceof DOMException && e.name === 'NotAllowedError') {
      const now = useApp.getState().current;
      if (now) useApp.getState().noteAutoplayRefused(epKey(now.episode));
      park();
    }
  });
}

/**
 * What a failed `play()` does: pause the STORE — but only if the call is not
 * stale: the element still holds the source it was called on, AND the store
 * still holds the item it was for.
 *
 * It used to be `() => setPlaying(false)`, unconditionally, and a `play()`
 * promise settles late. Two measured ways that paused the WRONG track, both
 * after a dead file (error 4), both in Chromium with the next track at
 * readyState 4, `paused`, under a ▶:
 *
 * - The dead file's own `play()` is rejected after its `error` event, by which
 *   time the dead-track skip has moved the store on — the STORE test.
 * - A press after the error (⏭, ▶, a row) flips `isPlaying` and the effect
 *   below runs BEFORE the source effect, so it calls `play()` on the element
 *   still holding the dead file, which rejects at once; the rejection lands
 *   after the next track's source is in — the SOURCE test.
 * - An `AbortError`: a NEWER load of the element (or a `pause()`) interrupted
 *   this call. After a dead file `waiting` marks the element stalled, so the
 *   next press re-sources it through `reloadNonce` — the same item, the same
 *   URL, loaded twice — and the first `play()` was aborted by the second. The
 *   playback log showed it: `play.err name=AbortError`, then `want playing=0`.
 *   A newer load plays by itself and a `pause()` has already paused, so an
 *   abort is never a reason to pause the store.
 *
 * - A `NotSupportedError` for a call made on an element with NO source. A
 *   download's bytes attach asynchronously, so the play effect's `play()` can
 *   run first, on an empty element; the refusal it gets is about the source
 *   attached after it, and `attach`'s own `play()` reports on that source. It
 *   paused the stream that a refused parts file falls back to (`localFailedKey`):
 *   the fallback parks the element (`src` empty again), so the empty-source call
 *   read as current. Measured 2026-12-06: `src.localfail`, two
 *   `play.err name=NotSupportedError`, `want playing=0`, the stream at 0:00
 *   under ▶.
 *
 * - A `NotSupportedError` while the element holds an `error`: `onMediaError` has that
 *   error and always ends it (a skip, a wait for the signal, or the message), and a
 *   pause here would end the wait before it started. **Only when the error came after the
 *   call.** An element that held it BEFORE gets no second `error` event: a download that the
 *   browser refused while paused drew ❚❚ over silence at the next Play. Not while the next
 *   source is still on its way (`pendingSrc`): that error is the previous item's.
 *
 * The middle two predate the skip: a tap on another track after a dead one
 * loaded it paused. A refusal for the item and source on screen —
 * `NotAllowedError`, `NotSupportedError` — still pauses, as before.
 */
function pauseIfStillCurrent(el: HTMLMediaElement, key: string | null, pendingSrc?: { current: boolean }): (e: unknown) => void {
  const src = el.src;
  const hadError = !!el.error;
  return (e: unknown) => {
    if (e instanceof DOMException && e.name === 'AbortError') return;
    if (e instanceof DOMException && e.name === 'NotSupportedError') {
      if (!src || (!hadError && el.error)) return;
      if (hadError && pendingSrc?.current) return;
    }
    if (el.src !== src) return;
    const now = useApp.getState().current;
    if (key && now && epKey(now.episode) !== key) return;
    // A hidden phone page may not start audio. While it waits for the signal, the wait
    // keeps the item and tries again on the screen; its end still pauses the store.
    if (e instanceof DOMException && e.name === 'NotAllowedError' && useApp.getState().signalWait
      && document.visibilityState === 'hidden') return;
    // A refused start the page made by itself (a refresh picking a live item
    // back up) says TAP TO RESUME, not only ▶ (docs/ui.md).
    if (key && e instanceof DOMException && e.name === 'NotAllowedError') useApp.getState().noteAutoplayRefused(key);
    useApp.getState().setPlaying(false);
  };
}

/**
 * How far backwards the playhead must jump, with no control pressed, before it
 * is read as the element having lost its buffer rather than as playback.
 *
 * Well above any rebuffer or clock wobble, and well below the "did I lose my
 * place?" a listener would notice. The writer refuses a rewind over the same
 * distance for the same reason — see RESUME_REWIND_MAX_SEC.
 */
const RESTORE_JUMP_SEC = 120;
/** See `lastGoodPos`: three attempts, then stand down rather than fight. */
const RESTORE_MAX_TRIES = 3;

/** The item a `<PlaySource>` answer belongs to — the source effect's own deps. */
const playSourceKey = (ep: Pick<Episode, 'id' | 'enclosureUrl'>) => `${ep.id}\n${ep.enclosureUrl}`;

/** Whether `el.currentTime` is the element's real position. Before its
 *  `loadedmetadata` an element reads 0 while `armStartSeek` still waits to seek
 *  it to the stored position, so a hide or a return in that moment would write
 *  0 and start the other element at the top. 0 itself is never worth writing:
 *  the stored position is already there or near it. */
function positionIsReal(el: HTMLMediaElement): boolean {
  return el.readyState >= 1 && el.currentTime > 0;
}

/** How long the silence after a hide was: writes `bg.sound` once the <audio> really moves, or,
 *  when the listener is back before that, `ran=0`. Returns the end of the measure. */
function logSoundStart(el: HTMLAudioElement, prep: 0 | 1, place: number): () => void {
  const began = performance.now();
  let from = -1;
  const say = (ran: 0 | 1, ms: number) => {
    el.removeEventListener('timeupdate', onTime);
    logPlayback('bg.sound', { ms: Math.max(0, Math.round(ms)), prep, ran });
  };
  function onTime() {
    const t = el.currentTime;
    if (el.paused || el.seeking) return;
    // What it played since its place is not silence. A live stream has a clock of its own.
    if (from < 0 || t < from || t - from > 2) from = t >= place && t - place < 2 ? place : t;
    if (t > from) { stop = () => {}; say(1, performance.now() - began - ((t - from) * 1000) / el.playbackRate); }
  }
  el.addEventListener('timeupdate', onTime);
  let stop = () => say(0, performance.now() - began);
  return () => stop();
}

// The query this tab LOADED with, read once when the module loads and so
// before any effect can rewrite the address: <HomePage>'s view mirror calls
// `replaceState` from its own mount effects, which run before <Player>'s (the
// page renders ahead of <Player> in the layout). <Player> lives in the layout
// and mounts once per load, so the load's query is the one it must judge.
const LOAD_SEARCH = typeof window === 'undefined' ? '' : window.location.search;

/**
 * Why the sound of a video item plays when nobody asked for that. `mini` has the room of
 * about 27 characters on a phone, and 20 beside the picture-in-picture button; the bar shows
 * it for a while, because that line belongs to the chapter and the show.
 */
const SOUND_NOTES = {
  slow: { mini: 'video too slow: audio', full: 'Video was too slow: playing the audio' },
  saver: { mini: 'data saver: audio', full: 'Data saver is on: playing the audio' },
  failed: { mini: "video didn't load", full: "Video didn't load: playing the downloaded audio" },
  failedNoCopy: { mini: "video didn't load", full: "Video didn't load" },
};
const NOTE_MS = 12_000;

/** One file: the item, which of its videos, and Audio or Video. */
const fileKeyOf = (ep: Episode, files: number, video: boolean) => `${epKey(ep)} ${files} ${video ? 'v' : 'a'}`;

export function Player() {
  // Per-field selectors, not a bare `useApp()`. In zustand v5 a selector-less
  // call re-renders on EVERY store write; <Player> is mounted in the root
  // layout and owns the fullscreen player, chapters/transcript fetches, and the
  // reverse-portal <video>, so an unrelated write (mute, favorite, boostsTick,
  // selectPodcast, signInOpen, walletOpen, …) would re-render this whole heavy
  // subtree on top of the 1 Hz position ticks. Actions are stable refs — free
  // to select individually.
  const current = useApp((s) => s.current);
  const isPlaying = useApp((s) => s.isPlaying);
  const positionSec = useApp((s) => s.positionSec);
  const playerExpanded = useApp((s) => s.playerExpanded);
  const videoMode = useApp((s) => s.videoMode);
  const seekReq = useApp((s) => s.seekReq);
  const setPlaying = useApp((s) => s.setPlaying);
  const liveResumeBlocked = useApp((s) => s.liveResumeBlocked);
  const setPosition = useApp((s) => s.setPosition);
  // NOT `playNext`: that is the listener's ⏭, which walks past a dead file.
  // A list moving on by itself lands on it, so `advanceOnItsOwn` can log it.
  const stepOnEnd = useApp((s) => s.stepOnEnd);
  const handlePlaybackEnded = useApp((s) => s.handlePlaybackEnded);
  const setPlayerExpanded = useApp((s) => s.setPlayerExpanded);
  const clipMaker = useApp((s) => s.clipMaker);
  const closeClipMaker = useApp((s) => s.closeClipMaker);
  const playbackRate = useApp((s) => s.playbackRate);
  const muted = useApp((s) => s.muted);
  const volume = useApp((s) => s.volume);
  const musicHold = useApp((s) => s.musicHold);
  const audio = useRef<HTMLAudioElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  // The mini-bar title: focus comes back here when the fullscreen player
  // closes (`usePlayerDialog`), the control that opened it.
  const miniTitleRef = useRef<HTMLButtonElement | null>(null);
  // With the file it is the length OF: until the next one has said its own, the last one stands
  // here. `fileSec` below is for what must not take it for its own: a bookmark, the clip maker.
  const [timed, setTimed] = useState({ sec: 0, key: '' });
  const duration = timed.sec;
  const setDuration = useCallback((sec: number) => {
    const s = useApp.getState();
    setTimed({ sec, key: s.current ? fileKeyOf(s.current.episode, s.clipFiles, isVideoRef.current) : '' });
  }, []);
  // What the BOOST modal was opened for, taken at the press — null while it is
  // closed. NOT `current` alone, which moves on by itself: a list that plays as
  // tracks steps to the next one when a track ends, and a playlist row's payee
  // is not read until it plays (`valueNotRead`). Rendered from `current`, the
  // modal unmounted the moment the next track started — mid-send included —
  // and came back, blank, for the NEW track once its block arrived (#551). See
  // `boostFollows` below for when the modal still reads `current`.
  const [boostFor, setBoostFor] = useState<{ episode: Episode; podcast: Podcast; positionSec: number } | null>(null);
  const [audioErr, setAudioErr] = useState<string | null>(null);
  // Whether the active <video> can enter Picture-in-Picture (the <audio> can't).
  // Recomputed per item and when its picture is known; gates the PiP button.
  const [pipOk, setPipOk] = useState(false);
  // Same question for the big fullscreen stage, where desktop Chrome and Firefox paint
  // their own hover control and ours would be a duplicate icon in the same
  // corner. The 48px mini-bar thumbnail is below the size at which they do that,
  // so the two flags genuinely differ — see pipNeedsOwnButton.
  const [stagePipOk, setStagePipOk] = useState(false);
  // Last whole second pushed to the store. timeupdate fires ~4×/sec, but
  // every consumer renders whole seconds (fmt(), step=1 seek bars, chapter
  // highlighting) — gating on the floor cuts store-driven re-renders to 1 Hz.
  const lastTick = useRef(-1);
  // True while a DOWNLOADED episode's local source is being resolved. Until
  // `attach()` runs, `el.src` is still the PREVIOUS episode, and its
  // `timeupdate`s would be written into the store as the NEW episode's position —
  // which the resume writer (#414) then saves under the new episode, with the old
  // file's duration. Near the old file's end that even FORGETS the new episode's
  // saved place. So the audio element's position is ignored until the source it
  // is reporting on is the one `current` names.
  const pendingLocalSrc = useRef(false);
  /** The item (`epKey`) whose source the active element holds, and when it was given it
   *  (`Date.now()`). Its clock is that item's place, and nobody else's. */
  const sourced = useRef<{ key: string; at: number } | null>(null);
  /** The elements that gave sound since the page loaded: an iPhone lets those start again
   *  outside a press (`reconnect`). */
  const gaveSound = useRef(new WeakSet<HTMLMediaElement>());
  /** The idle elements that a press unlocked (the effect after the source effect). */
  const unlocked = useRef(new WeakSet<HTMLMediaElement>());

/**
 * The last position the element actually reported, and how many times we have
 * tried to put it back.
 *
 * **iOS RELEASES A BACKGROUNDED MEDIA ELEMENT'S BUFFER.** It returns playable
 * but sitting at 0, and nothing in the source effect re-runs — its deps are the
 * episode and the url, and neither changed. So the element plays from the
 * beginning while the store and storage still hold the real place. Reported
 * twice from an iPhone, the second time with the download still present, which
 * is what ruled out eviction: *"I did resume the episode earlier without an
 * issue but the second time I tried minutes later it started over."*
 *
 * The guards in `lib/resume-position.ts` stop that from destroying the SAVED
 * value, and `↺ Resume` gives a way back by hand. Neither puts the audio back,
 * which is what a listener actually wants — hence this.
 *
 * CAPPED, and the cap is the point. If the element cannot seek — a stream whose
 * server refuses ranges, a source still loading — retrying on every `timeupdate`
 * would fight it four times a second forever. Three attempts, then it stands
 * down and leaves `↺ Resume` as the way back.
 */
  const lastGoodPos = useRef(0);
  const restoreTries = useRef(0);
  /**
   * True from the moment `advanceBeforeEnd` moves the store on until the source
   * effect hands the element the next file (`attach` clears it). In between the
   * OLD file still plays, and it belongs to nothing on screen: its `timeupdate`
   * would write its position onto the next item (whose start the source effect
   * reads), and its `ended`, if it gets there first, would move on a second time.
   */
  const advancedEarly = useRef(false);
  /**
   * An element that reached its end starts again at 0 on the next play() — the
   * spec requires it. Left at the duration, the baseline read that restart as a
   * lost buffer and put the playhead back at the end, which ended it again:
   * replaying a finished episode took four presses. The end is not a place to
   * restore to.
   */
  const forgetRestoreBaseline = () => {
    lastGoodPos.current = 0;
    restoreTries.current = 0;
  };

  // Video plays through a <video> + (for HLS) hls.js instead of the native
  // <audio>. Two sources feed the <video>: (1) an HLS (.m3u8) enclosure — a
  // Nostr live stream; (2) a video <podcast:alternateEnclosure> the user opted
  // into via <VideoToggle> (videoMode). The <video> lives in a reverse portal so
  // it can move between the mini-bar thumbnail and the fullscreen art pane
  // WITHOUT remounting (a remount would kill playback + the hls.js attachment),
  // which is what keeps playback alive when you collapse the fullscreen player.

  /**
   * The HLS URL whose NATIVE playback already failed, so the next attempt uses
   * hls.js instead.
   *
   * NATIVE HLS IS AN ATTEMPT, NOT A VERDICT. `canPlayType` answers whether the
   * browser *implements* HLS, which on iOS is always yes — it says nothing about
   * this playlist. When Safari's own player then rejects one it fires
   * `MEDIA_ERR_SRC_NOT_SUPPORTED`, and because `canPlayType` had already sent us
   * down the native branch, hls.js was never even loaded: the stream ended at
   * `live stream format not supported or URL unreachable`, on the platform where
   * we have the least to say about why. Reported from an iPhone against a
   * zap.stream broadcast that other clients played.
   *
   * hls.js is a real second chance there rather than a formality. Safari 17.1
   * ships `ManagedMediaSource`, which `Hls.isSupported()` accepts, so the same
   * MSE path desktop takes is available — and it parses playlists Safari's own
   * player refuses, fetches over CORS, and carries the retry/recover ladder
   * below. Failing that, it at least names the failure (`manifestLoadError`,
   * `manifestParsingError`, …) where the native element only ever said `4`.
   *
   * Keyed by URL rather than a boolean, so the flag cannot outlive the source it
   * describes: a new stream starts on native again, and a `reloadNonce` retry of
   * the SAME url stays on hls.js instead of ping-ponging. `onMediaError` sets it
   * and bumps the nonce; that is the one path here, and it fires once per url.
   */
  const nativeHlsFailedUrl = useRef<string | null>(null);
  /**
   * The episode (`epKey`) whose downloaded file, stored as PARTS, the element
   * refused: its next source is the network. `onMediaError` sets it and bumps
   * `reloadNonce`, once per episode; the source effect then streams, and clears
   * it when another episode attaches. The record is kept — a refusal can be
   * one-off (WPE answered error 4 on a first play now and then, on the Cache
   * path too, docs/downloads.md "What a download costs in memory") — so the next
   * play of the episode tries its file again. A download stored the old way
   * (one Cache API entry) shows the error as before.
   */
  const localFailedKey = useRef<string | null>(null);
  /** The download whose ONE next load comes from the network (`onLostJump`, `earlyEnd`): every
   *  later load takes the file again, which plays with no signal. */
  const streamOnce = useRef<string | null>(null);
  const skipsFile = (key: string) => {
    const once = streamOnce.current === key && navigator.onLine;
    streamOnce.current = null;
    if (localFailedKey.current !== key) localFailedKey.current = null;
    return once || localFailedKey.current === key;
  };
  /**
   * The reverse hand-off, desktop Chromium only (`hlsJsFirst`): a live stream
   * hls.js could not load AT ALL goes back to Chrome's own player. hls.js
   * fetches over CORS and Chrome's media element does not, so a stream host
   * that sends no `Access-Control-Allow-Origin` (or an `http:` playlist on a
   * host that also answers on https: Chrome upgrades a media element's request
   * to https and blocks hls.js's fetch as mixed content) played in Chrome before
   * desktop Chromium moved to hls.js, and after it would only retry (the
   * review of #817). Only before the first fragment buffers, and only when the
   * request got no HTTP status (CORS, mixed content and a dead network all read
   * `0`): a 404 from a broadcast that has not started keeps hls.js's retries.
   * Keyed by URL and set once, like `nativeHlsFailedUrl`, so the two cannot
   * ping-pong: a stream both players refuse ends on hls.js's retry ladder.
   */
  const hlsJsFailedUrl = useRef<string | null>(null);
  /**
   * The item whose <video> was moved to the <audio> because the app went to
   * the background, or null. A ROUTING override, never a write to `videoMode`:
   * the store's switch still says what the listener chose, so the picture
   * comes back on return, and it is keyed to the ITEM, so an item that changes
   * while the phone is in a pocket can never inherit it (a stale `videoMode`
   * on an item with no video alternate is a black box with no audio).
   * Set by the hide handler below, and by an item that STARTS with its picture on a
   * hidden page; cleared on return by `handBackVideo`, or by `takePicture` when the
   * picture has loaded behind the sound.
   */
  const [bgAudioKey, setBgAudioKey] = useState<string | null>(null);
  const bgAudioKeyRef = useRef(bgAudioKey);
  bgAudioKeyRef.current = bgAudioKey;
  /** The item whose picture loads behind its sound, after a return (`usePictureReturn`). */
  const [returnKey, setReturnKey] = useState<string | null>(null);
  const returnKeyRef = useRef(returnKey);
  returnKeyRef.current = returnKey;
  const itemKey = current ? epKey(current.episode) : null;
  const wantVideo = videoMode && !(itemKey && bgAudioKey === itemKey);
  // NOTHING MOVES TO THE <video> WHILE THE PAGE IS HIDDEN, where a hidden one stops
  // (`hiddenVideoStops`). An item whose main file is a video starts with the picture, and
  // the next one in an album or a queue can start with the phone locked: it plays on the
  // <audio>, and `handBackVideo` shows the picture on return. Derived during the render,
  // not in an effect, so the source effect never sees the wrong element.
  // A PRESS ON PLAY ON THE LOCK SCREEN IS SUCH A START TOO (`playing`): `onHide` moves
  // only an item that plays, so one paused on screen is still on the <video> then. Not in
  // picture-in-picture, where the <video> is on screen and plays.
  // Not for the item whose <video> plays on, hidden (`playHidden`), while it does: the phone
  // starts it again after a call. A press on play after a pause starts the <audio>, which has a
  // way on when the phone refuses, and so does an item that the list comes back to.
  const hiddenPlays = useRef<string | null>(null);
  // The item came in with its picture, and nobody pressed the switch in this play. An EXTRA
  // video does so when the listener picked Video for it before (`picks`). Nobody watches over
  // it, so it does what its sound would: a dead one gives way, and its end moves the list on.
  // Keyed on the video too: that of an episode Podcast Index built comes later.
  const cameWithPicture = useRef({ key: '', yes: false });
  const inVideoClip = useApp(clipBringsPicture);
  const askedInClip = useApp((s) => clipBringsPicture(s) && !!s.clip?.asked);
  const pictureKey = `${itemKey} ${!!(current && episodeVideo(current.episode))}`;
  if (cameWithPicture.current.key !== pictureKey) cameWithPicture.current = { key: pictureKey, yes: videoMode };
  else if (!videoMode) cameWithPicture.current.yes = false;
  // The picture of a video clip comes the same way, also when the item was there as sound: the
  // clip asked for it, and nobody watches over it when the episode plays on after the clip.
  else if (inVideoClip) cameWithPicture.current.yes = true;
  const clipFiles = useApp((s) => s.clipFiles);
  const [route, setRoute] = useState({ key: null as string | null, video: false, playing: false });
  if (route.key !== itemKey || route.video !== wantVideo || route.playing !== isPlaying) {
    const playsOn = hiddenPlays.current === itemKey && video.current?.paused === false;
    if (wantVideo && isPlaying && document.visibilityState === 'hidden' && hiddenVideoStops() && !(video.current && inPictureInPicture(video.current)) && !playsOn) {
      hiddenPlays.current = null;
      setBgAudioKey(itemKey);
    } else setRoute({ key: itemKey, video: wantVideo, playing: isPlaying });
  }
  const isHls = isHlsUrl(current?.episode.enclosureUrl);
  const itemVideo = current ? episodeVideo(current.episode) : undefined;
  // A LIVE STREAM PLAYS ON THE <audio> WHERE THE BROWSER CAN, UNTIL THE
  // LISTENER ASKS FOR THE PICTURE. iOS pauses a backgrounded <video> that has a
  // video track — a zap.stream broadcast has two — so a live show stopped when
  // the screen turned off, while a podcast on the <audio> kept going. Only
  // where the browser plays HLS natively (Safari, so every iPhone browser); a
  // browser without it needs hls.js, which needs the <video>. `videoMode` is
  // the listener's 📺 Video on <VideoToggle>, reset on every play, so each
  // stream starts on audio. A native refusal (`nativeHlsFailedUrl`) sends the
  // url to hls.js, which is the <video>, and the reload nonce that sets it
  // re-renders this.
  //
  // DESKTOP CHROMIUM TAKES HLS.JS FOR A LIVE STREAM (`liveHlsPrefersHlsJs`,
  // lib/live-start.ts; Chad, 2026-12-05): its own HLS player has no
  // `seekable` window, so the start depth and the rebuffer hold cannot reach
  // it. hls.js is the <video>, as in Firefox, so the picture tile shows there
  // as it does in Firefox. Android and Apple WebKit keep the native <audio>.
  // The same test hides <VideoToggle> there (`hlsJsFirstHere`).
  const hlsJsFirst = isHls && hlsJsFirstHere() && hlsJsFailedUrl.current !== current?.episode.enclosureUrl;
  const hlsOnAudio = isHls
    && !wantVideo
    && !hlsJsFirst
    && canPlayNativeHlsAudio()
    && nativeHlsFailedUrl.current !== current?.episode.enclosureUrl;
  // The URL that should play through the <video>, if any. Live HLS wins; else
  // the item's own video (`episodeVideo`) while the switch says Video.
  const videoUrl = isHls
    ? (hlsOnAudio ? undefined : current?.episode.enclosureUrl)
    : wantVideo
      ? itemVideo?.source
      : undefined;
  const isVideo = !!videoUrl;
  /** The video that loads, muted, while the <audio> plays on. The <audio> is the active
   *  element (`isVideo` is false) until `takePicture`. */
  const warmUrl = returnKey && returnKey === itemKey && bgAudioKey === itemKey && videoMode ? itemVideo?.source : undefined;
  // The switch went to Audio, or another item plays: the return is over.
  useEffect(() => {
    if (!returnKey || (videoMode && returnKey === itemKey)) return;
    setBgAudioKey(null);
    setReturnKey(null);
  }, [returnKey, itemKey, videoMode]);
  // The URL the <audio> plays when it is the one that plays: the enclosure, but for an item
  // whose main file is a VIDEO its audio file when the feed has one (`episodeSound`). So 🎧
  // Audio, a hidden phone page and a video that fails all get the MP3, not the sound of the
  // big file. A dead one (`goneFiles`) gives way to the next, and at the end to the video's own.
  const goneFiles = useApp((s) => s.goneFiles);
  const soundUrl = current ? episodeSound(current.episode, goneFiles).source : undefined;
  // Both are read by `soundInstead` too, below.
  useApp((s) => s.picks);
  useApp((s) => s.slowPictures);
  const noSoundFiles = useApp((s) => s.noSoundFiles);
  /** This browser cannot play the sound of the item's video. */
  const videoIsMute = !!itemVideo && noSoundFiles.has(itemVideo.source);
  /** The item's audio file, when it is not a video too. */
  const beside = current ? soundBeside(current.episode, goneFiles) : undefined;
  const pictureRefused = useApp((s) => s.pictureRefused);
  // Asked once per item, before play when the item stands here paused. It answers in the store.
  // Not again when only the audio file changes: the question is about the video.
  const askSound = useRef(current);
  askSound.current = current;
  useEffect(() => { if (askSound.current) void askVideoSound(askSound.current.episode); }, [itemKey, itemVideo?.source]);
  /** A picture the listener picked, now or before, that ended on the sound: the item, and the number of that
   *  failure, which is never used again: the next one is said again, also after another item. */
  const [noPicture, setNoPicture] = useState<{ key: string; n: number } | null>(null);
  const pictureFailures = useRef(0);
  const sayNoPicture = (ep: Episode) => setNoPicture({ key: epKey(ep), n: ++pictureFailures.current });
  const refusedNow = useRef<{ key: string | null; from: number }>({ key: null, from: 0 });
  // A press counts for as long as its item stays: coming back to it later, nobody pressed.
  if (refusedNow.current.key !== itemKey) refusedNow.current = { key: itemKey, from: useApp.getState().pictureRefused?.n ?? 0 };
  const refused = pictureRefused?.key === itemKey && pictureRefused.n > refusedNow.current.from ? pictureRefused.n : 0;
  const soundWhy: keyof typeof SOUND_NOTES | 'silent' | 'mute' | 'refused' | null = !current ? null
    // The picture plays, or the item has no audio file to go to.
    : videoIsMute && (videoMode || !beside) ? 'mute'
    : videoMode ? null
    : videoIsMute && refused ? 'refused'
    : noPicture?.key === itemKey ? (downloadManager.localKeyFor(current.episode) ? 'failed' : 'failedNoCopy')
    : soundInstead(current.episode, current.podcast) ?? (inVideoClip && !askedInClip && pickOf(current.episode, current.podcast) !== 'video' ? clipSoundInstead(current.episode) : null);
  const soundNote = soundWhy === 'silent' || soundWhy === 'mute' || soundWhy === 'refused'
    ? muteNote(soundWhy, noSoundFiles.get(itemVideo!.source), !!beside)
    : soundWhy && SOUND_NOTES[soundWhy];
  // It belongs to that press: coming back to the item later, nobody pressed Video. But one that
  // was picked and starts as sound, because there is no network, says so.
  useEffect(() => {
    const s = useApp.getState();
    if (s.current && !s.videoMode && !navigator.onLine && pickOf(s.current.episode, s.current.podcast) === 'video') sayNoPicture(s.current.episode);
    else setNoPicture(null);
  }, [itemKey]);
  // The picture is on again: an Audio after that is his choice, not a failure.
  useEffect(() => { if (videoMode) setNoPicture(null); }, [videoMode]);
  const [noteSaid, setNoteSaid] = useState<string | null>(null);
  // Said again when the item comes back after another one.
  useEffect(() => setNoteSaid(null), [itemKey]);
  const noteKey = soundWhy && `${itemKey} ${soundWhy} ${noPicture?.n} ${refused}`;
  useEffect(() => {
    if (!noteKey) return;
    const timer = setTimeout(() => setNoteSaid(noteKey), NOTE_MS);
    return () => clearTimeout(timer);
  }, [noteKey]);
  /** What the <audio> was given last: the item, and its file (null for a download). */
  const audioHolds = useRef<{ key: string; url: string | null } | null>(null);
  /** What the IDLE <audio> holds, ready for the next hide (`useSoundReady`, `takePicture`). */
  const soundReady = useRef<SoundReady | null>(null);
  /** Set while one element takes over from the other for the background and back: the
   *  download's blob lives on, and `picture` is the <video> that plays already. */
  const handOver = useRef<{ picture?: StartSeek } | null>(null);
  /** For `armStartSeek`: the two files of a video item can differ in length. */
  const onShorter = current && itemVideo && soundUrl !== itemVideo.source ? (t: number) => setPosition(t) : undefined;
  /** …and for an EXTRA video, which can be a trailer: the sound goes on at its place. */
  const onShorterVideo = !current || mainFileIsVideo(current.episode) ? onShorter : () => { toSound('shorter'); return false; };
  /**
   * What the <video> shows, for a FILE (an HLS stream keeps the box it always had):
   * - `wait`: no frame yet. The surfaces draw the cover and hide the <video> (`opacity-0`),
   *   so the cover and a frame never stand together, and nothing is a black box.
   * - `on`: it has a frame of the place it was sent to. It stays so through every later seek.
   * - `none`: a second of sound and still no picture: the file holds only sound. The
   *   cover comes back and, for a main file, the switch goes (`soundOnlyFiles`); the sound
   *   plays on where it is, because moving it to the <audio> would only add a gap.
   */
  const [seen, setPicture] = useState<{ of: string | null; is: 'on' | 'none' } | null>(null);
  const pictureOf = `${itemKey} ${videoUrl}`;
  const picture = seen?.of === pictureOf ? seen.is : 'wait';
  // From the hide until the <video> plays again, its last picture stands in its box: never the
  // cover in between. The cover only where there is no such picture.
  const lastPictureOf = itemVideo && !isHlsUrl(itemVideo.source) ? `${itemKey} ${itemVideo.source}` : null;
  const stillCanvas = useRef<HTMLCanvasElement | null>(null);
  const lastPicture = useLastPicture({
    video, canvas: stillCanvas, playing: isPlaying,
    key: isVideo && !isHls && picture === 'on' && hiddenVideoStops() ? lastPictureOf : null,
  });
  // Back on screen with the item PAUSED: the <video> shows nothing until it plays.
  const [pausedReturn, setPausedReturn] = useState<string | null>(null);
  const hasStill = lastPictureOf !== null && lastPicture.current === lastPictureOf;
  const stillForSound = hasStill && !isVideo && videoMode && bgAudioKey !== null && bgAudioKey === itemKey;
  const showsStill = stillForSound || (hasStill && isVideo && picture === 'wait' && pausedReturn === itemKey);
  const coverOverVideo = !showsStill && (!!warmUrl || (isVideo && !isHls && !isHlsUrl(videoUrl) && picture !== 'on'));
  const showsVideo = showsStill || !!warmUrl || (isVideo && !(coverOverVideo && picture === 'none'));
  // 0 while the picture still loads behind the sound too: the length is the sound's then.
  const fileSec = current && (isVideo || !showsVideo) && timed.key === fileKeyOf(current.episode, clipFiles, isVideo) ? duration : 0;
  // Who has the one <video>: the clip maker, the full player's stage, a clip's page, the bar.
  const pictureBoxes = useApp((s) => s.pictureBoxes);
  const pictureBox = showsVideo ? pictureBoxes.sheet ?? (playerExpanded ? null : pictureBoxes.page) : null;
  const notePicture = (el: HTMLVideoElement) => {
    if (!isVideoRef.current || isHlsRef.current || !videoUrl || pendingLocalSrc.current) return;
    const { played } = el;
    if (el.readyState < HAVE_CURRENT_DATA) return;
    // NOT `played` for a picture: WebKit leaves it empty until the clock moves, and after a
    // scrub on a slow host the frame of the new place stood under the cover for seconds.
    if (el.videoWidth > 0) {
      // While it seeks, its frame can be of the place before.
      if (el.seeking) return;
      // The frame of 0:00 is often black, and one that nobody started stands there also when
      // its item waits at another place (`armStartSeek`): not before it can play.
      if (!played.length && !el.currentTime && (el.paused || el.readyState < HAVE_FUTURE_DATA)) return;
      setNoPicture(null);
      setPicture((p) => (p?.of === pictureOf && p.is === 'on' ? p : { of: pictureOf, is: 'on' }));
      return;
    }
    if (!played.length || played.end(played.length - 1) - played.start(played.length - 1) < 1) return;
    setPicture({ of: pictureOf, is: 'none' });
    // Not for an EXTRA video: the switch is the listener's only way back to the episode's
    // own file.
    if (videoUrl === current?.episode.enclosureUrl) useApp.getState().markSoundOnly(videoUrl);
  };
  // A live item has no meaningful resume position: pausing doesn't hold the
  // broadcast, it just falls behind a window that keeps rolling. Covers both
  // live shapes — a Nostr/HLS stream, and an RSS <podcast:liveItem> whose
  // enclosure is a plain icecast-style audio stream on the native <audio>.
  // Deliberately NOT the same value as the `isLive` used for the LIVE badge
  // below: this one also catches an HLS enclosure that never carried a
  // liveStatus, because the resume behaviour follows the transport, not the tag.
  const isLiveMedia = isHls || current?.episode.liveStatus === 'live';
  // The speed the audio plays at, which `playbackRate` is not: that one stays what
  // the listener SET, and music is hard-coded at 1× — an album or playlist track
  // whole, a song inside an episode for as long as it plays (./player/use-music-hold).
  const musicItem = isMusicItem(current);
  const effectiveRate = isLiveMedia || musicItem || musicHold ? 1 : playbackRate;
  // isHlsRef gates the HLS-only foreground-resume nudge; isLiveRef gates the
  // resume-from-pause reconnect; isVideoRef selects the active media element
  // (video vs audio) in the other effects. isHlsRef follows what PLAYS, not the
  // enclosure: a live item's 📺 Video can be an HLS alternate over an MP3
  // enclosure (Homegrown Hits), and that stream needs the nudge and the
  // native-to-hls.js retry in `onMediaError` as much as an HLS enclosure does.
  const isHlsRef = useRef(isHls);
  isHlsRef.current = isHls || isHlsUrl(videoUrl);
  const isLiveRef = useRef(isLiveMedia);
  isLiveRef.current = isLiveMedia;
  const isVideoRef = useRef(isVideo);
  isVideoRef.current = isVideo;
  // Bumped to re-run the source effect against the same item — the one way to
  // reconnect a live stream at the live edge without duplicating the whole
  // attach/hls.js/recovery setup that effect already owns.
  const [reloadNonce, setReloadNonce] = useState(0);
  /**
   * How far a live item plays behind a fresh connect — the `N s behind` and
   * `⏭ GO LIVE` of `<LiveEdge>`. The anchor is the wall clock and `currentTime`
   * at the source's first `playing`; the source effect clears it, so every
   * reconnect (GO LIVE, a resume from pause, a stall retry) counts from its own
   * start. The state holds `behindToShow`'s whole seconds, written only when
   * that number changes — 0 the whole time a stream is on time, so a healthy
   * broadcast adds no render. Why the clock and not `buffered`: lib/live-lag.ts.
   */
  const liveAnchor = useRef<LiveAnchor | null>(null);
  const [liveBehindSec, setLiveBehindSec] = useState(0);
  const anchorLiveClock = (el: HTMLMediaElement) => {
    if (isLiveRef.current && !liveAnchor.current) {
      liveAnchor.current = { wallSec: performance.now() / 1000, mediaSec: el.currentTime };
    }
  };
  const sampleLiveLag = (el: HTMLMediaElement) => {
    if (!isLiveRef.current || !liveAnchor.current) return;
    const { behindSec, anchor } = liveLag(liveAnchor.current, performance.now() / 1000, el.currentTime);
    if (behindSec === null) return; // a re-attach put the play head before its start
    liveAnchor.current = anchor;
    setLiveBehindSec((shown) => behindToShow(behindSec, shown));
  };
  /** ⏭ GO LIVE — the same reconnect a resume from pause makes (below). */
  const goLive = () => setReloadNonce((n) => n + 1);

  /**
   * A — THE START DEPTH (lib/live-start.ts): how far behind the live edge this
   * source starts, and the playlist's target duration, as the hls.js branch of
   * the source effect last read them. 0 until a live playlist is read, and
   * reset by every source. B reads both for its goal.
   */
  const liveDepth = useRef(0);
  const liveTd = useRef(0);
  /**
   * A on a NATIVE element (Safari and every iPhone browser): there is no
   * playlist to configure, so the start is a seek back on the first `playing`
   * — never earlier, because an iPhone loses a seek made on an element that is
   * not playing yet (`armStartSeek`). Armed by the source effect, spent by the
   * first try. Chrome's own HLS player reports an EMPTY `seekable` on a live
   * stream (measured 2026-12-05, zap.stream), so there the try finds no
   * window and changes nothing: detected on `seekable`, never on the browser.
   */
  /** Each element's start seek (`armStartSeek`), so a seek asked for while the element
   *  cannot take one moves its target rather than being lost (`moveHead`). */
  const startSeekA = useRef<StartSeek | null>(null);
  const startSeekV = useRef<StartSeek | null>(null);
  /**
   * AN ELEMENT WHOSE JUMP IS NOT DONE (`armStartSeek`: it waits for ▶, or for `seeked`) IS NOT AT THAT PLACE YET, so its clock
   * may not say where the item is: not to the bar (`onMediaTime`), and not to the saved place
   * (`useResumePosition`). Its new source says 0 once, and the bar said 0:00. And after RESUME, a
   * pause while the saved place loaded and a move of the bar, that old place arrived and took the
   * bar back, and a page that closed then saved it (e2e:signalwait 14).
   */
  const placeWaits = useCallback(() => !!(isVideoRef.current ? startSeekV : startSeekA).current?.waits(), []);
  /**
   * The element never finished its jump (`armStartSeek`). Twice, the source loads again, still
   * silent: a fresh file that is sent there while it plays is the jump that our iPhone logs show
   * working. A third time within the minute the player stops at the place and says so, which is
   * better than another part of the item under a bar that reads the place.
   */
  const lostAt = useRef({ key: '', ms: 0, n: 0 });
  /** The source loads again for a jump: what the old one still plays until then is not the place. */
  const silentLoad = useRef(false);
  /** The last `ended` that was none (`earlyEnd`). */
  const earlyEndAt = useRef<EarlyEnd | null>(null);
  /** The item whose line below is on screen: the next ▶ takes it away. */
  const saysLost = useRef<string | null>(null);
  const sayLost = (line: string) => {
    const { current: now } = useApp.getState();
    saysLost.current = now ? epKey(now.episode) : null;
    setAudioErr(line);
    setPlaying(false);
  };
  const onLostJump = (t: number) => {
    const { current: now } = useApp.getState();
    if (!now) return;
    const key = epKey(now.episode);
    const was = lostAt.current;
    const n = was.key === key && Date.now() - was.ms < 60_000 ? was.n + 1 : 1;
    if (n <= 2) {
      lostAt.current = { key, ms: Date.now(), n };
      silentLoad.current = true;
      // A download comes from the network this once: its bytes may be what cannot be read.
      if (localSrcRef.current && navigator.onLine) streamOnce.current = key;
      setReloadNonce((n) => n + 1);
      return;
    }
    lostAt.current = { key: '', ms: 0, n: 0 };
    sayLost(`Couldn't get to ${fmt(t)}. Press play to try again.`);
  };
  /**
   * Every control seek goes through here — the seek bar and chapter ⏮/⏭ (`seekMedia`),
   * ±15/30 (`skipBy`), the lock screen's `seekto` and `requestSeek` — never a bare
   * `currentTime =`. On a PAUSED element that has not played this source yet, an iPhone
   * loses the assignment and then reports it as done: after a reopen,
   * ⏭ chapter moved the bar to 34:26 and ▶ played the sound from 0:00 (Chad, iPhone,
   * beta, 2026-12-15). Such a seek becomes the source's start seek, which lands at
   * `play` (`StartSeek.retarget`).
   */
  const moveHead = (el: HTMLMediaElement, t: number, starts?: boolean) => {
    if (!(el === video.current ? startSeekV : startSeekA).current?.retarget(t, starts)) el.currentTime = t;
  };
  const liveSeekArmed = useRef(false);
  const deepenNativeLiveStart = (el: HTMLMediaElement) => {
    if (!liveSeekArmed.current || !isLiveRef.current || !isHlsRef.current || hls.current) return;
    liveSeekArmed.current = false;
    // Not on a hidden page. Every re-source arms this (the hide hand-off, a
    // lock-screen ▶), and a jump on a locked phone is not something anybody
    // has tested. What a hidden start costs is the browser's own depth.
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    // An HLS file that is NOT live (an episode's VOD playlist) has a finite
    // duration: a resume near its end must not jump back. A live stream reads
    // Infinity.
    if (Number.isFinite(el.duration)) return;
    const s = el.seekable;
    if (!s.length) return;
    const start = s.start(0);
    const end = s.end(s.length - 1);
    const depth = liveStartDepth(end - start, 0);
    const target = end - depth;
    // Only ever BACK, and only when it is worth an audible jump.
    if (!(target >= start) || el.currentTime - target < 2) return;
    const src = el.currentSrc;
    const tag = el === video.current ? 'v' : 'a';
    const seekTo = (to: number) => {
      markDeliberateSeek();
      lastGoodPos.current = to;
      // The depth was chosen, so it is not "behind": the clock starts again
      // where the seek lands. On `seeked`, not the next `playing`: a seek that
      // lands inside the buffer fires no `playing`, and the row would stay
      // without a clock until the next stall. GO LIVE re-runs the source and
      // lands at the same depth, so this keeps that button honest too.
      liveAnchor.current = null;
      el.addEventListener('seeked', () => { if (el.currentSrc === src) anchorLiveClock(el); }, { once: true });
      el.currentTime = to;
    };
    seekTo(target);
    liveDepth.current = depth;
    logPlayback('live.depth', { el: tag, depth: Math.round(depth), win: Math.round(end - start) });
    // Checked once more, never looped: a seek the element dropped is tried a
    // second time, and then the start is what it is. Bound to THIS source: an
    // item that changed inside the 2 s is not this one's to move.
    window.setTimeout(() => {
      if (el.currentSrc !== src || Number.isFinite(el.duration) || el.paused || !el.seekable.length) return;
      const endNow = el.seekable.end(el.seekable.length - 1);
      if (endNow - el.currentTime < depth - 4 && el.currentTime - (endNow - depth) >= 2) {
        seekTo(endNow - depth);
        logPlayback('live.depth', { el: tag, retry: 1 });
      }
    }, 2000);
  };

  /**
   * B — THE REBUFFER HOLD (lib/live-start.ts): a live stream on hls.js that ran
   * dry waits until `liveRebufferGoal` seconds are buffered before it plays on,
   * so a connection slower than the stream gives ONE longer pause rather than a
   * dropout every segment. The `N s behind · GO LIVE` row then says what the
   * pause cost.
   *
   * - The ELEMENT is paused, never the store. The store pause sets
   *   `pausedLive`, and the next play would re-source and throw away the very
   *   buffer the hold waited for. The transport keeps ❚❚ and the mini-bar its
   *   buffering line, because `stalled` stays true until the next `playing`.
   * - hls.js only. A native element (every iPhone browser) is left to its own
   *   rebuffering: a page in the background runs only while its element plays,
   *   so a programmatic pause on a locked phone could end the audio for good.
   *   For the same reason no hold starts on a hidden page.
   * - Never at the start: the first `playing` of a source has not happened yet
   *   (`liveAnchor` is null), and a start already waits for its first segment.
   * - Only when the buffer ran out under the play head: under
   *   `LIVE_HOLD_START_SEC` ahead, measured across hairline holes
   *   (`liveBufferAhead`). `noteStarvation` asks for exactly 0, and hls.js
   *   fires `waiting` with a sliver left, so that test never saw these stalls
   *   (measured: 30 stalls in 75 s on a link at 0.7×, none counted). A play
   *   head outside every buffered range (null) is a gap, and hls.js's gap
   *   controller skips it only on an element that is playing.
   * - It ends on the goal, on `LIVE_HOLD_MAX_MS`, on a pause, on any new
   *   source, and at once when the page hides. The foreground nudge stands
   *   down while it runs.
   * - After a hold that ran to its ceiling, no new one until the play head has
   *   moved `LIVE_HOLD_REARM_SEC`. A stream that sends nothing would otherwise
   *   cycle: the ceiling plays, `waiting` fires at once, a new hold starts,
   *   every 15 s, each one two more lines in a 150-line log.
   */
  const liveHoldSpentAt = useRef<number | null>(null);
  const liveHold = useRef<{ el: HTMLMediaElement; timer: ReturnType<typeof setInterval>; onHide: () => void } | null>(null);
  // Only for the mini-bar's line: a hold ends by itself, so it must not say
  // "press play" (`stallLine`).
  const [liveHolding, setLiveHolding] = useState(false);
  const endLiveHold = (playOn: boolean) => {
    const h = liveHold.current;
    if (!h) return;
    clearInterval(h.timer);
    document.removeEventListener('visibilitychange', h.onHide);
    liveHold.current = null;
    setLiveHolding(false);
    if (playOn && isPlayingRef.current) playOrPark(h.el, () => setPlaying(false));
  };
  const maybeHoldLive = (el: HTMLMediaElement) => {
    if (liveHold.current || !isLiveRef.current || !hls.current || !isPlayingRef.current) return;
    if (!liveAnchor.current) return;
    if (liveHoldSpentAt.current !== null && el.currentTime < liveHoldSpentAt.current + LIVE_HOLD_REARM_SEC) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    const goal = liveRebufferGoal(liveDepth.current, liveTd.current);
    if (goal <= 0) return;
    const left = liveBufferAhead(el.buffered, el.currentTime);
    if (left === null || left >= LIVE_HOLD_START_SEC) return;
    const since = performance.now();
    el.pause();
    // The buffering line, for the whole hold: `playing` clears it.
    setStalled(true);
    setLiveHolding(true);
    logPlayback('live.hold', { goal });
    const onHide = () => {
      if (document.visibilityState !== 'hidden') return;
      logPlayback('live.play', { why: 'hidden' });
      endLiveHold(true);
    };
    const timer = setInterval(() => {
      if (!isPlayingRef.current || video.current !== el || !hls.current) { endLiveHold(false); return; }
      const ahead = liveBufferAhead(el.buffered, el.currentTime);
      const held = performance.now() - since;
      // A gap is hls.js's gap controller's to step, and it does that only on
      // an element that plays. A play head with nothing after it either is a
      // jump back into a window that slid past it: hold for that one too
      // (measured on a link at half speed, 2026-12-05: playing it at once
      // stalled again within the second).
      if (liveInGap(el.buffered, el.currentTime)) {
        logPlayback('live.play', { why: 'gap', ms: Math.round(held) });
        endLiveHold(true);
      } else if (liveHoldDone(ahead, goal, held)) {
        logPlayback('live.play', { ahead: Math.round((ahead ?? 0) * 10) / 10, ms: Math.round(held) });
        liveHoldSpentAt.current = (ahead ?? 0) < goal ? el.currentTime : null;
        endLiveHold(true);
      }
    }, 250);
    document.addEventListener('visibilitychange', onHide);
    liveHold.current = { el, timer, onHide };
  };
  // `<Player>` lives in the root layout: this runs at a page unload or a dev remount.
  useEffect(() => () => endLiveHold(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Set when the user pauses a live item; the signal that the next resume must
  // reconnect rather than continue. Cleared by the source effect, so the FIRST
  // play of an item takes the normal path (that effect owns that play).
  const pausedLive = useRef(false);
  // The element ran out of data and is waiting on the network. NOT an error: the
  // request is still open and it may recover on its own, so this only drives a
  // readout and the resume path below — nothing here calls pause().
  //
  // Without it a starved element is indistinguishable from a playing one from
  // the outside, which is the whole reported bug: `paused` stays false and
  // `isPlaying` stays true while `readyState` sits at 1 with nothing buffered at
  // the play head, so the transport shows ❚❚ over silence and the app has
  // nothing to say about it. Measured on a real feed after six chapter skips:
  // frozen at the same currentTime for 15 s, still claiming to play.
  const [stalled, setStalled] = useState(false);
  // Mirror for the play/pause effect, which must not re-run on this.
  const stalledRef = useRef(false);
  stalledRef.current = stalled;
  // A jump that is not done after half a second is said as any other wait. It is not taken back in
  // the moment between two tries.
  const jumping = useApp((s) => s.jumping && s.isPlaying);
  const [lateJump, setLateJump] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLateJump(jumping), jumping ? 500 : 300);
    return () => clearTimeout(t);
  }, [jumping]);

  /**
   * Whether there is enough buffered audio to afford loading heavy artwork.
   *
   * Chapter art is a nice-to-have; the enclosure is the product. On a music feed
   * the two compete directly — chapter art is routinely hosted on the SAME
   * ORIGIN as the enclosure and routinely enormous (20–36 MB animated GIFs on
   * Homegrown Hits) — and the audio loses. Measured A/B on ep. 146 over a 2 Mbit
   * link, six chapter skips, identical in every other respect:
   *
   *   images blocked → +13.1 s of playback in the next 20 s, readyState 4
   *   images allowed → +0.0 s, frozen at readyState 1
   *
   * Lazy loading, `fetchPriority="low"` and killing the duplicate fetches all
   * helped and none of them were enough, because one 36 MB GIF is still 36 MB.
   * So the art yields instead: below the floor we show the episode cover (one
   * fetch per episode, already warm), which also CANCELS an in-flight chapter
   * image, and we only go back to chapter art once there is real headroom again.
   *
   * Hysteresis is the whole design. A single threshold oscillates — dropping the
   * art frees the pipe, the buffer recovers, the art reloads, the buffer starves
   * — so the gate opens at 20 s of headroom and doesn't close until 5 s.
   * Sampled from the existing 1 Hz `timeupdate` tick and written only on a
   * crossing, so it costs no extra renders.
   *
   * **Every input to it is a MEASUREMENT, and no event is taken as evidence on
   * its own.** `waiting`/`stalled` are wired here because they are the only
   * signals a wedged element still emits, but they arrive on healthy elements
   * too, and reading either as "we are starved" is what made this flicker on
   * iOS — see `noteStarvation`.
   *
   * **Closing it is cheap and reopening it is not, so every way back has to be
   * wired or the gate is one-way.** It shipped sampled from `timeupdate` alone,
   * which fires only while audio is advancing — so a `waiting`/`stalled` (which
   * iOS Safari raises on an ordinary seek) shut the gate, and then a listener who
   * paused to let it buffer, or who simply stopped, never produced another
   * sample. Reported as chapter art that "should change everywhere" while the
   * mini-bar sat on the show cover next to the buffering line, on a chapter whose
   * own art was visible in the chapter list one scroll above. `progress` and
   * `playing` sample too, and the gate doesn't apply at all while nothing is
   * playing — see `artUsable` below.
   */
  const [artOk, setArtOk] = useState(true);
  /** Seconds of item left. Non-finite — Infinity on a live stream, NaN before
   *  metadata arrives — means "no end in sight"; `artGateOpen` handles both. */
  function timeLeftOf(el: HTMLMediaElement): number {
    return Number.isFinite(el.duration) ? Math.max(0, el.duration - el.currentTime) : Infinity;
  }
  function sampleHeadroom(el: HTMLMediaElement) {
    // No ranges yet (fresh source / mid-seek) says nothing either way — leave
    // the gate where it is rather than flapping it shut on every seek. The
    // EVENT path below deliberately does not take this exit: an element that
    // reports no buffered audio while it is trying to play is starved, and that
    // is the one thing this gate exists to answer.
    if (!el.buffered.length) return;
    setArtOk((prev) => artGateOpen(prev, playableAhead(el.buffered, el.currentTime), timeLeftOf(el)));
  }
  /**
   * A `waiting` or `stalled` arrived — MEASURE the buffer, never assume it.
   * Returns whether the element is genuinely out of audio.
   *
   * **`stalled` is a claim about the FETCH, and this code used to read it as a
   * claim about the BUFFER.** The spec fires it when no media data has arrived
   * for three seconds, whatever the element holds; AVFoundation pulls a huge
   * chunk and then goes quiet, so WebKit raises it on a perfectly healthy
   * element. Measured in Safari on 2026-09-09 against Bowl After Bowl 456:
   * `stalled` twice inside eleven seconds, `readyState` 4, **2,001 seconds of
   * audio buffered ahead of the play head**, sound never interrupted. Both
   * handlers slammed the gate shut on that, which dropped the fullscreen cover
   * from the chapter art to the episode art and back, minutes apart, on the
   * iPhone only — Chromium never fires it here.
   *
   * Measuring keeps the reason the events are wired at all. `sampleHeadroom`
   * rides on `timeupdate`, which a wedged element stops firing, so these two
   * are the only signals still arriving once playback has run dry — and a
   * wedged element has no playable audio in front of the play head, so the gate
   * still shuts, still cancels the in-flight chapter image, and the yielding
   * behaviour docs/ui.md measured is unchanged.
   *
   * The buffering line and the "press play" resume path hang off the
   * same claim, so they move with it: saying "buffering" over sound that is
   * running is the same error on a second surface.
   */
  function noteStarvation(el: HTMLMediaElement): boolean {
    const ahead = playableAhead(el.buffered, el.currentTime);
    setArtOk((prev) => artGateOpen(prev, ahead, timeLeftOf(el)));
    // `null` is "the play head is not where the buffer is" and 0 is "the buffer
    // ran out under it". Either way there is nothing left to play from here,
    // which is what every consumer of this flag means by starved.
    const starved = ahead === null || ahead <= 0;
    if (starved) setStalled(true);
    return starved;
  }
  // Created lazily on the client only — createHtmlPortalNode() touches
  // document, which would crash Next's server render. Player renders null until
  // there's a `current` (client-only state), so the server never needs it and
  // there's no hydration mismatch.
  const videoNodeRef = useRef<HtmlPortalNode | null>(null);
  if (typeof window !== 'undefined' && !videoNodeRef.current) {
    videoNodeRef.current = createHtmlPortalNode({ attributes: { class: 'w-full h-full block' } });
  }
  const videoNode = videoNodeRef.current;
  const hls = useRef<Hls | null>(null);
  const recoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The sentence a live-stream reconnect WOULD say, held until the listener can
   * tell. Non-null exactly while an hls.js network recovery is armed.
   *
   * A fatal hls.js error and an audible gap are different moments: the loader
   * gives up the instant a request fails, while the fragments already in the
   * buffer keep playing for as long as they last. Painting on the error is what
   * put "stream unreachable" over a stream nobody heard stop. So the error
   * records the sentence here, and it reaches the screen from the two places
   * that know the element actually ran dry — this handler's own readyState
   * test, and the `waiting`/`stalled` events. Cleared by FRAG_BUFFERED (the
   * loader caught back up) and by a fresh source.
   */
  const reconnectMsg = useRef<string | null>(null);
  // Watchdog for the foreground-resume nudge — see the visibilitychange effect.
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Until this `performance.now()`, the foreground nudge stands down: the
  // background hand-back has just re-sourced the <video>, and a fresh element
  // that has not moved in 1.5 s is loading, not wedged.
  const skipForegroundNudgeUntil = useRef(0);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  /**
   * The blob URL of the downloaded file currently attached to `<audio>`, if any.
   *
   * A ref rather than state on purpose: it must NOT be a dependency of the
   * source effect below, or a URL that resolves after playback has begun
   * restarts the episode from zero. At most one is alive at a time.
   */
  const localSrcRef = useRef<string | null>(null);
  const revokeLocalSrc = useCallback(() => {
    if (!localSrcRef.current) return;
    URL.revokeObjectURL(localSrcRef.current);
    localSrcRef.current = null;
  }, []);
  // Revoke on unmount too. <Player> lives in the root layout so this is rare,
  // but a Fast Refresh in dev remounts it on every edit.
  useEffect(() => revokeLocalSrc, [revokeLocalSrc]);

  /**
   * Where the attached source came from, for `<PlaySource>` (#669): the file
   * downloaded to this device, or the network.
   *
   * IT IS READ OFF WHAT THE SOURCE EFFECT ATTACHED, NEVER OFF THE DOWNLOAD
   * RECORD. `downloadManager` only says a file exists, and that is a different
   * question in three ordinary cases: a download that FINISHES while the item
   * streams (nothing re-sources it, so it keeps streaming), a record whose
   * bytes were evicted (`attach` falls back to the enclosure), and the video
   * rendition, which is never downloaded.
   *
   * State, unlike the blob URL above, and safe as state for one reason: it is
   * NOT a dependency of the source effect and must never become one — that
   * effect writes it, so a dep would re-source the element in a loop. `key`
   * ties the answer to the item it was given for, so the last item's answer is
   * never shown under the next one while its local read is in flight.
   */
  const [playSource, setPlaySource] = useState<{ key: string; kind: PlaySourceKind } | null>(null);

  /**
   * Read the download library into memory now, not on the first tap.
   *
   * `downloadManager.localKeyFor` can only answer synchronously once this has
   * landed, and a synchronous answer is what keeps `el.src = …` on the same
   * tick as the user's gesture — see the source effect below. Doing it at mount
   * instead means the IndexedDB read happens while somebody is still choosing
   * an episode, rather than in front of the one they chose.
   */
  useEffect(() => { void downloadManager.hydrate(); }, []);

  // Pull the fullscreen player's lazy pane chunks down while there IS a
  // connection. They are fetched on FIRST OPEN otherwise, so a listener who
  // downloads episodes, goes offline and then opens the player asks for files
  // nothing ever cached — reported from an iPhone, twice. `<Pane>` keeps that
  // from killing playback; this is what makes the tabs actually work. Runs on
  // idle, so the deferral that keeps them out of the first load still holds.
  useEffect(() => { warmPlayerPanes(); }, []);

  // The playback diagnostic log (lib/playback-log.ts) — what "Report a bug"
  // attaches. The page half runs for the life of the page. The element half
  // keys on `hasCurrent` because both elements render only while something is
  // loaded (`if (!current) return null` below), and it is declared BEFORE the
  // source effect so the first `play()` of an item is already watched.
  useEffect(() => startPlaybackLog(), []);
  const hasCurrent = !!current;
  useEffect(() => {
    if (!hasCurrent) return;
    const stops: (() => void)[] = [];
    if (audio.current) stops.push(watchMediaElement(audio.current, 'a'));
    if (video.current) stops.push(watchMediaElement(video.current, 'v'));
    return () => { for (const stop of stops) stop(); };
  }, [hasCurrent]);

  // Source the active media element when the current item changes. Audio and
  // video are mutually exclusive (one `current`), so the inactive element is
  // left srcless/paused. HLS attaches to the <video> via hls.js (or native
  // Safari on canPlayType) — or, on Safari while the listener has not asked for
  // the picture, to the <audio> as a plain source (`hlsOnAudio`).
  useEffect(() => {
    lastTick.current = -1;
    pausedLive.current = false;
    // A new source is a fresh connect: it is the new zero for "behind".
    liveAnchor.current = null;
    // …and a new start depth: read again from this source's playlist (hls.js)
    // or tried again on its first `playing` (native). A hold of the old source
    // ends without playing it.
    liveDepth.current = 0;
    liveTd.current = 0;
    liveSeekArmed.current = isLiveMedia;
    liveHoldSpentAt.current = null;
    endLiveHold(false);
    setLiveBehindSec(0);
    setAudioErr(null);
    reconnectMsg.current = null;
    // A fresh source is a fresh verdict — clear the stall so a recovered element
    // (this effect re-runs on the reload nonce that recovery itself bumps) can't
    // keep reporting the starvation it was just rescued from.
    setStalled(false);
    setPicture(null);

    if (isVideo) {
      const taken = handOver.current?.picture;
      soundReady.current = null;
      if (audio.current && taken) {
        // It has the item's sound and its place, so the next hide starts from that.
        audio.current.pause();
        audio.current.preload = 'metadata';
        const url = audio.current.getAttribute('src');
        if (url) soundReady.current = { url, at: Date.now() };
      } else if (audio.current) {
        // Park the audio element so it doesn't error on the video URL.
        audio.current.removeAttribute('src');
        audio.current.load();
      }
      const el = video.current;
      const url = videoUrl;
      if (!el || !url) return;
      logPlayback('src', { el: 'v', kind: isHlsUrl(url) ? 'hls' : 'stream', kept: taken ? 1 : undefined, item: current ? playbackItemId(current.episode) : undefined });
      if (current) sourced.current = { key: epKey(current.episode), at: Date.now() };
      // A live picture that waits for ▶ shows as before; the press connects again, at the
      // live edge, as in the audio branch below.
      if (current?.episode.liveStatus === 'live' && !isPlayingRef.current) pausedLive.current = true;
      // An alternate rendition or a live stream comes from the network. A main file that
      // is a video can be a download, and says so when it is attached (`attach`, below).
      const show = (kind: PlaySourceKind | null) =>
        setPlaySource(current && kind ? { key: playSourceKey(current.episode), kind } : null);
      show('network');

      // Start position: preserved when toggling audio→video mid-play (positionSec
      // holds the live position), and set by play(ep, pod, startSec). Applied on
      // loadedmetadata; 0 (a fresh play) → no seek. Forced to 0 for a live item:
      // positionSec keeps ticking while a stream plays, so a resume-driven
      // re-source would seek straight back to the stale offset it exists to
      // escape. Live means live — there is nothing else to resume to.
      const startAt = isLiveMedia ? 0 : useApp.getState().positionSec;

      // Armed for EVERY video path, the HLS one included: Buzzsprout publishes
      // its video `alternateEnclosure` as an `.m3u8`, which takes the HLS
      // branch below — written for live streams, where there is nothing to
      // resume, so it never seeked and the picture started at 0:00 (#485).
      // Why the seek waits for the element to play, and is checked more than
      // once: `armStartSeek`. The audio branch below arms the same helper.
      const doneSeeking = taken ?? armStartSeek(el, startAt, 'v', onShorterVideo, onLostJump);
      startSeekV.current = doneSeeking;

      // A plain progressive video (mp4/webm) — an alternateEnclosure rendition —
      // plays natively; only HLS needs hls.js. isHlsUrl(url) distinguishes them.
      if (!isHlsUrl(url)) {
        const ep = current?.episode;
        let gone = false;
        /**
         * The browser refused to start the picture by itself: an iPhone, or its Low Power
         * Mode, on an element that no press ever started. The SOUND goes on where the
         * <audio> may start, and the switch then says Audio, one press from the picture.
         * Where the <audio> was never started either, it would be refused too: the item
         * waits for ▶, as an audio item does.
         */
        const refused = () => {
          if (gone) return;
          const a = audio.current;
          if (a && (gaveSound.current.has(a) || unlocked.current.has(a))) {
            logPlayback('video.sound', { why: 'refused' });
            useApp.getState().playAsSound();
          } else setPlaying(false);
        };
        const attach = (src: string) => {
          pendingLocalSrc.current = false;
          advancedEarly.current = false;
          forgetRestoreBaseline();
          if (src !== localSrcRef.current) revokeLocalSrc();
          const local = src.startsWith('blob:');
          if (local) localSrcRef.current = src;
          show(local ? 'local' : 'network');
          el.src = src;
          if (isPlayingRef.current) playOrPark(el, refused);
        };
        // A DOWNLOADED main file IS the picture, so 📺 Video keeps its promise offline.
        // It goes before an extra video too: that one needs the network. The same rules
        // as the audio branch below, where each is explained: no wait when nothing is
        // downloaded, and a parts file that the element refused streams once. A download
        // that is the item's SOUND (`holdsSound`) has no picture: a press on Video streams it.
        const localFailed = !!ep && skipsFile(epKey(ep));
        silentLoad.current = false;
        const localKey = !ep || localFailed || !mainFileIsVideo(ep) || downloadManager.holdsSound(ep) ? null : downloadManager.localKeyFor(ep);
        if (taken) {
          // It plays already, at the place, and it is heard (`usePictureReturn`).
          pendingLocalSrc.current = false;
          advancedEarly.current = false;
          forgetRestoreBaseline();
          show(el.src.startsWith('blob:') ? 'local' : 'network');
          if (Number.isFinite(el.duration)) setDuration(el.duration);
          if (el.videoWidth > 0) setPicture({ of: pictureOf, is: 'on' });
        } else if (!ep || localKey === null) attach(url);
        else {
          pendingLocalSrc.current = true;
          show(null);
          logPlayback('src.wait', { el: 'v', why: localKey === undefined ? 'hydrating' : 'local', item: playbackItemId(ep) });
          void (localKey === undefined ? downloadManager.resolveSource(ep) : downloadManager.objectUrlFor(localKey)).then((localSrc) => {
            if (gone || video.current !== el) {
              if (localSrc) URL.revokeObjectURL(localSrc);
              return;
            }
            // The app opened with this item before it knew its downloads
            // (`startsWithPicture` had no answer): the copy here is the sound, so play that,
            // unless the listener picked Video for it: then the picture streams.
            // With no copy after all, the data saver has its say now (`soundInstead`).
            const show = useApp.getState().current?.podcast;
            const isSound = localKey === undefined && downloadManager.holdsSound(ep);
            if (isSound && localSrc) URL.revokeObjectURL(localSrc);
            if (show && ((isSound && !startsWithPicture(ep, show)) || (!localSrc && soundInstead(ep, show)))) {
              if (pickOf(ep, show) === 'video') sayNoPicture(ep);
              useApp.getState().playAsSound();
              return;
            }
            attach(isSound ? url : localSrc ?? url);
          });
        }
        return () => {
          gone = true;
          pendingLocalSrc.current = false;
          doneSeeking();
          el.removeAttribute('src');
          el.load();
          if (!handOver.current) revokeLocalSrc();
        };
      }

      let cancelled = false;
      // As in both `attach`es: left set, `onMediaTime` would drop every tick of this item.
      advancedEarly.current = false;
      const nativeHls =
        el.canPlayType('application/vnd.apple.mpegurl') !== '' &&
        nativeHlsFailedUrl.current !== url &&
        // Desktop Chromium's own player cannot start a live stream deeper or
        // hold a stall (`hlsJsFirst`, above). An HLS video ALTERNATE is not
        // `isHls` and keeps the native player.
        !hlsJsFirst;
      if (nativeHls) {
        el.src = url;
        if (isPlayingRef.current) playOrPark(el, () => setPlaying(false));
      } else {
        import('hls.js').then(({ default: HlsLib }) => {
          if (cancelled || video.current !== el) return;
          if (!HlsLib.isSupported()) {
            el.src = url; // last resort — most browsers will fail, surfaces as onError
            return;
          }
          // We're a *viewer* client, not the broadcaster: smooth playback beats
          // sub-second latency. `lowLatencyMode` loads `#EXT-X-PART` fragments
          // and hugged the live edge with a tiny buffer, so any jitter stalled
          // playback; off, hls.js waits for whole segments. A LIVE playlist's
          // cushion is set in seconds by the `liveSyncDuration` getter below;
          // `liveSyncDurationCount: 4` is what any other playlist falls back to.
          //
          // **DO NOT PUT `maxLiveSyncPlaybackRate` BACK.** It was here, set to
          // 1.5, with a comment claiming it "gently catches up instead of
          // seeking past missed segments" — and it had never once run.
          // `latency-controller.onTimeupdate` returns before reading it unless
          // `lowLatencyMode` is true, so the option is inert for every config
          // this player can hold, and buying it back means buying part loading
          // back with it. Nothing catches a drifting play head up here: latency
          // grows, and `synchronizeToLiveEdge` seeks only once the play head
          // falls out of the sliding window entirely. That is the trade, and it
          // is deliberate — a seek is audible and a few extra seconds behind
          // live is not.
          //
          // `backBufferLength` IS A LIVE-STREAM MEMORY BOUND, NOT A TUNING
          // KNOB. hls.js defaults it to `Infinity`, and `trimBuffers` skips the
          // flush entirely on a non-finite value — so a broadcast keeps every
          // second it ever appended, for the whole show, in one SourceBuffer on
          // a phone. What that buys is a rewind this player does not offer on
          // the item it matters for: a live item has no seek bar (the ● LIVE
          // stamp replaces it) and no skip buttons, so the back buffer is held
          // for a control that is not on the screen. What it costs is real — an
          // append that runs out of room raises `QuotaExceededError`, which
          // hls.js answers by flushing and reloading, and that is heard as a
          // dropout that gets worse the longer somebody listens. The one item
          // that does pay is an HLS `alternateEnclosure` VOD, which IS
          // seekable: a backward seek past 90 s re-downloads. That is what
          // every other player does, and the browser cache usually answers it.
          //
          // `ignorePlaylistParsingErrors` IS THE FIX FOR `levelParsingError`,
          // AND IT IS NOT A WAY OF HIDING A BROKEN STREAM. On a live playlist
          // that error is a CONTINUITY ASSERTION over two snapshots, not a
          // report that the playlist could not be read: hls.js merges each
          // reload over the previous one and gives up if a segment URI moved to
          // a different media-sequence number, or if the discontinuity counter
          // changed under it (`mapFragmentIntersection` — "media sequence
          // mismatch" / "discontinuity sequence mismatch"). A broadcaster that
          // restarts its encoder, an origin that rolls its live window across
          // backends, a stream stitched from more than one source — all of them
          // trip it while the media stays perfectly playable. What makes it
          // fatal rather than a warning is that `error-controller` answers a
          // parsing error by switching LEVEL, and a level switch cannot fix a
          // fault that belongs to the origin rather than to one rendition.
          //
          // DO NOT RE-DERIVE THAT FROM THE RENDITION COUNT. This comment used
          // to assert that every zap.stream broadcast is single-rendition, so
          // there was no other level to switch to and it escalated at once.
          // The premise is false: measured 2026-09-11 on a live zap.stream
          // broadcast, the master playlist carried 720p and 480p video plus a
          // separate `EXT-X-MEDIA` audio group. A multi-rendition broadcast
          // only delays the escalation by the number of renditions — every one
          // of them is packaged by the same origin and re-merges against the
          // same rolling window, so each mismatches for the same reason and
          // `error-controller` runs out of levels and calls `stopLoad()`
          // anyway. Single-rendition is the fast version of the same ending,
          // not a separate case, and the flag is what prevents both.
          //
          // RECONNECTING CANNOT FIX IT, which is why the handler below is not
          // the answer: `stream-controller` stores the new snapshot even on the
          // error path, so the next reload merges against the newest playlist
          // and mismatches again. An origin that mismatches every consecutive
          // pair keeps the stream behind "stream unreachable — reconnecting…"
          // for as long as it is live.
          //
          // What we give up is nothing a viewer wants: the flag only suppresses
          // the assertion, so a playlist that genuinely cannot be read still
          // surfaces — a body that yields no fragments becomes `levelEmptyError`,
          // which hls.js retries by itself on a LIVE playlist and escalates to
          // the handler below only after exhausting that, and an unreachable one
          // is still `levelLoadError`/`levelLoadTimeout`. We are a viewer, not a
          // packager: a stream we can play beats a playlist that validates.
          const inst = new HlsLib({
            enableWorker: true,
            lowLatencyMode: false,
            liveSyncDurationCount: 4,
            backBufferLength: 90,
            ignorePlaylistParsingErrors: true,
            // No rendition larger than the box the picture is drawn in. The
            // mini-bar's tile is 46 px, and without a cap hls.js picked
            // zap.stream's 1080p rendition for it: 8.25 Mbit/s and 35% of a
            // CPU core in Chrome, against 1.7 Mbit/s and 13% for Chrome's own
            // player on the same stream (60 s each, 2026-12-05). Firefox paid
            // that too. The cap rises when the fullscreen player draws it
            // large (hls.js measures the element every second and refetches
            // ahead at the new size); a box of 0 x 0 keeps the cap it had.
            capLevelToPlayerSize: true,
            // A VOD rendition (an HLS `alternateEnclosure`) loads from where the
            // audio was, not from fragment 0; -1 is hls.js's own default.
            startPosition: startAt > 0 ? startAt : -1,
          });
          hls.current = inst;
          // A — START IN SECONDS, NOT SEGMENTS (lib/live-start.ts). The depth
          // is a GETTER on `config.liveSyncDuration`, which hls.js's latency
          // controller reads every time it is asked for `liveSyncPosition`.
          // An event listener is too late, and that was measured: the stream
          // controller stores the start (`nextLoadPosition`) in
          // `setStartPosition` BEFORE it fires LEVEL_UPDATED, so a
          // `targetLatency` set there loaded the first segment 24 s behind and
          // then SEEKED to the stored 4-segment start, 8 s behind (2026-12-05,
          // e2e:livestart). At that call `latestLevelDetails` already holds the
          // new playlist, so the getter answers in time. It is defined on the
          // instance's config after construction because hls.js refuses a
          // config that sets both `liveSyncDuration` and
          // `liveSyncDurationCount`; the count stays as what a playlist that
          // never says `live` (an HLS VOD) falls back to, and its truthy
          // `userConfig` value is what makes the controller read this at all.
          // `latchLiveDepth` keeps it steady across reloads. Nothing here calls
          // `hls.targetLatency =`, the one writer, so a write is ignored.
          let latched = 0;
          Object.defineProperty(inst.config, 'liveSyncDuration', {
            configurable: true,
            enumerable: true,
            get: () => {
              const d = inst.latestLevelDetails;
              if (!d?.live) return undefined;
              latched = latchLiveDepth(latched, d.totalduration, d.targetduration);
              return latched;
            },
            set: () => {},
          });
          inst.on(HlsLib.Events.LEVEL_UPDATED, (_e, { details }) => {
            if (!details.live) return;
            liveTd.current = details.targetduration;
            const depth = inst.config.liveSyncDuration;
            if (depth === undefined || depth === liveDepth.current) return;
            liveDepth.current = depth;
            logPlayback('live.depth', { el: 'v', depth: Math.round(depth), win: Math.round(details.totalduration), td: details.targetduration });
          });
          inst.loadSource(url);
          inst.attachMedia(el);
          // Fatal hls.js errors used to freeze the stream until a hard page
          // refresh — the old handler only showed a message and never restarted
          // the loader, so the <video> stayed dead while the broadcaster was
          // perfectly fine. Live streams throw fatal NETWORK errors constantly
          // (a segment 404s / the playlist reload times out as the broadcaster
          // rolls the live window, a CDN blip, a brief broadcaster dropout), so
          // recover in place the way hls.js documents — this is the auto-version
          // of the hard refresh. Counters are *consecutive* failures: a buffered
          // fragment resets them, so an hours-long stream with occasional blips
          // never exhausts the budget, but a genuinely dead stream settles into
          // a slow reconnect poll instead of hammering.
          let netRetries = 0;
          let mediaRetries = 0;
          // Whether any fragment ever buffered: the hand-back to Chrome's own
          // player (`hlsJsFailedUrl`) is only for a stream hls.js never loaded.
          let everBuffered = false;
          const clearRecover = () => {
            if (recoverTimer.current) { clearTimeout(recoverTimer.current); recoverTimer.current = null; }
          };
          inst.on(HlsLib.Events.FRAG_BUFFERED, () => {
            everBuffered = true;
            netRetries = 0;
            mediaRetries = 0;
            reconnectMsg.current = null;
            setAudioErr(null);
          });
          inst.on(HlsLib.Events.ERROR, (_evt, data) => {
            if (!data.fatal) return;
            // hls.js's `details` code (manifestLoadError, fragLoadError, …) is
            // the only clue to WHAT failed — surface it so a stuck stream is
            // diagnosable from the UI instead of reading as a silent black box.
            const detail = data.details ? ` (${data.details})` : '';
            // An extra video that came with the item and never loaded: as in `fileIsDead`.
            if (!isHls && !everBuffered && cameWithPicture.current.yes) {
              clearRecover();
              inst.destroy();
              if (hls.current === inst) hls.current = null;
              if (current) sayNoPicture(current.episode);
              toSound('error');
              return;
            }
            if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR && hlsJsFirst && !everBuffered
              && (data.response?.code ?? 0) === 0 && hlsJsFailedUrl.current !== url) {
              // Chrome's own player may still play it (`hlsJsFailedUrl`).
              hlsJsFailedUrl.current = url;
              logPlayback('live.native', { why: data.details });
              clearRecover();
              inst.destroy();
              if (hls.current === inst) hls.current = null;
              setAudioErr(null);
              setReloadNonce((n) => n + 1);
              return;
            }
            if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR) {
              // Backoff 1s→15s so a longer dropout doesn't spin the network; no
              // hard give-up — keep retrying so the stream auto-resumes when the
              // broadcaster comes back (what a manual refresh used to do).
              clearRecover();
              const delay = Math.min(1000 * 2 ** netRetries, 15000);
              netRetries++;
              // A FATAL NETWORK ERROR IS NOT PROOF THE LISTENER HEARD ANYTHING
              // STOP, so the recovery starts on the first one and the CLAIM
              // waits for the gap. The fragments already in the buffer play on
              // for as long as they last — routinely tens of seconds — so an
              // error-driven banner is a message over a stream the listener can
              // still hear. **A COUNT OF FAILURES IS NOT A MEASURE OF SILENCE
              // EITHER**: the previous version also spoke on the second
              // consecutive failure, which on a deep buffer is the same lie two
              // seconds later, and that is the report this replaces.
              //
              // The element is the only witness. `readyState` below
              // HAVE_FUTURE_DATA means it cannot play the next frame, which is
              // exactly what the listener hears; `waiting`/`stalled` say the
              // same thing at the moment it happens, so the sentence is parked
              // in `reconnectMsg` for those handlers to paint. Both matter: the
              // buffer usually outlives the error that killed the loader, and
              // the retry backoff runs out to 15 s, so waiting for the next
              // error to coincide with the gap would leave a dead stream silent
              // and unexplained.
              reconnectMsg.current = `stream unreachable — reconnecting…${detail}`;
              if (el.readyState < HAVE_FUTURE_DATA) setAudioErr(reconnectMsg.current);
              recoverTimer.current = setTimeout(() => {
                if (hls.current === inst) inst.startLoad();
              }, delay);
            } else if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 3) {
              inst.recoverMediaError();
            } else {
              clearRecover();
              // Nothing is coming back from this one, so there is no gap to wait
              // for — say it now.
              reconnectMsg.current = null;
              setAudioErr(`live stream unavailable${detail}`);
              inst.destroy();
              if (hls.current === inst) hls.current = null;
            }
          });
          if (isPlayingRef.current) playOrPark(el, () => setPlaying(false));
        });
      }
      return () => {
        cancelled = true;
        doneSeeking();
        reconnectMsg.current = null;
        if (recoverTimer.current) { clearTimeout(recoverTimer.current); recoverTimer.current = null; }
        if (hls.current) {
          hls.current.destroy();
          hls.current = null;
        }
        if (el) {
          el.removeAttribute('src');
          el.load();
        }
      };
    }

    // Audio path.
    if (!audio.current || !current) return;
    const el = audio.current;
    const episode = current.episode;
    // Start position: play(episode, podcast, startSec) sets positionSec before
    // this effect runs, so an episode launched from a transcript line / chapter
    // begins there, and a restart comes back at the saved place. Applied by
    // `armStartSeek` once the element PLAYS — never while it is paused, because
    // an iPhone loses a seek on a paused, unbuffered element and then reports
    // the target (the sound ran from 0:00 under a bar that read 1:40). See
    // the helper. positionSec 0 (a normal play) → no seek. Live items force 0
    // for the same reason as the video branch above.
    const startAt = isLiveMedia ? 0 : useApp.getState().positionSec;
    // Armed in `attach`, which can run after a download resolves; until then
    // there is nothing to disarm.
    let doneSeeking = () => {};

    let cancelled = false;

    // A LIVE item that waits for ▶ opens no connection: it would bring data that nobody
    // hears, and a press minutes later would play what was live then. The press connects,
    // at the live edge, by the path of a resumed pause (`pausedLive`).
    if (episode.liveStatus === 'live' && !isPlayingRef.current) {
      pausedLive.current = true;
      pendingLocalSrc.current = false;
      advancedEarly.current = false;
      sourced.current = null;
      setPlaySource(null);
      el.removeAttribute('src');
      el.load();
      return;
    }

    const attach = (src: string) => {
      pendingLocalSrc.current = false;
      advancedEarly.current = false;
      sourced.current = { key: epKey(episode), at: Date.now() };
      audioHolds.current = { key: epKey(episode), url: src.startsWith('blob:') ? null : src };
      // A new source starts with NO baseline, and seeding it from `startAt`
      // was a real bug: a fresh source reports ~0 for a moment before
      // `loadedmetadata` seeks to `startAt`, so a seeded baseline read that
      // transient as a lost position and "restored" it — consuming the very
      // transient `e2e:resume` step 4 exists to measure, and suppressing the
      // store update that step needs. `lastGoodPos` may only ever hold a
      // position this element was OBSERVED to reach.
      lastGoodPos.current = 0;
      restoreTries.current = 0;
      if (src !== localSrcRef.current) revokeLocalSrc();
      if (src.startsWith('blob:')) localSrcRef.current = src;
      // The file is here already (`soundReady`). Not for a paused item: the element still says
      // its last place, and an iPhone loses a seek before it plays. Not for a start at 0:00
      // either: `armStartSeek` makes no seek there, and the last place would be heard.
      const kept = isPlayingRef.current && startAt > 0 && soundReady.current?.url === src && el.getAttribute('src') === src && !el.error;
      soundReady.current = null;
      logPlayback('src', { el: 'a', kept: kept ? 1 : undefined, kind: src.startsWith('blob:') ? 'local' : isHlsUrl(src) ? 'hls' : 'stream', alt: src === episode.enclosureUrl || src.startsWith('blob:') ? undefined : 1, item: playbackItemId(episode) });
      // The same `blob:` test as the log line above: a blob URL here is only
      // ever a download's bytes (`localSrcRef`).
      setPlaySource({ key: playSourceKey(episode), kind: src.startsWith('blob:') ? 'local' : 'network' });
      el.removeAttribute('preload'); // `useSoundReady` asked for the head only
      if (!kept) el.src = src;
      else if (Number.isFinite(el.duration)) setDuration(el.duration);
      const armed = armStartSeek(el, startAt, 'a', onShorter, onLostJump);
      startSeekA.current = armed;
      doneSeeking = armed;
      // Silent since the press, below: the file is here, and only a jump may keep it so.
      if (!armed.waits()) silence(el, false);
      if (isPlayingRef.current) {
        primePlaybackAudioSession();
        el.play().catch(pauseIfStillCurrent(el, epKey(episode)));
        // After `play()`, never before: a browser lets a muted element start with no press.
        if (armed.waits()) silence(el, true);
        if (kept) armed.now();
      }
    };

    /**
     * A downloaded episode plays from local bytes.
     *
     * **THE NO-DOWNLOAD PATH STAYS SYNCHRONOUS, AND THAT IS THE WHOLE POINT OF
     * `localKeyFor`.** iOS ties `play()` to the user gesture and an `await` over
     * real I/O can lose it, so an episode nobody downloaded must reach `el.src`
     * on the same tick as before. Written the obvious way — always `await
     * resolveSource()` — this feature would put an IndexedDB read in front of
     * every play, downloaded or not, and the failure would be a play button
     * that needs pressing twice, on the one platform this app is mostly
     * listened on.
     *
     * `undefined` means hydration has not landed. It is NOT "no": reading it
     * that way streams over a file the listener already has. `<Player>` mounts
     * in the root layout and hydrates below, so by the first tap this is
     * normally already decided; the async branch is the honest answer when it
     * is not.
     *
     * **The resolved URL is never state.** This effect's deps are
     * `[id, enclosureUrl, videoMode, reloadNonce]`, so a blob URL arriving in a
     * `useState` AFTER playback began would re-run the effect, repoint `el.src`
     * and restart the episode from zero.
     */
    // A live stream is never downloaded, so it never waits on hydration. A
    // parts download the element just refused streams this once
    // (`localFailedKey`); any other episode clears the mark.
    const localFailed = skipsFile(epKey(episode));
    const quiet = silentLoad.current;
    silentLoad.current = false;
    // A copy that is the VIDEO, in a browser that cannot play its sound: the audio file.
    const muteCopy = videoIsMute && soundUrl !== episode.enclosureUrl && !downloadManager.holdsSound(episode);
    const localKey = isHlsUrl(episode.enclosureUrl) || localFailed || muteCopy ? null : downloadManager.localKeyFor(episode);
    const url = soundUrl ?? episode.enclosureUrl;
    // On a hide the bytes of the download are open already: `play()` in this same task.
    const open = handOver.current && localKey !== null ? localSrcRef.current : null;
    if (localKey === null || open) {
      attach(open ?? url);
    } else {
      pendingLocalSrc.current = true;
      // Undecided until the read lands: the record may have lost its bytes.
      setPlaySource(null);
      // ▶ plays the element in the press, and it still holds the item that stood paused here, or
      // the file whose jump was lost: not a moment of that (e2e:soundplace, otherdownload). An
      // iPhone cannot start muted (./player/mute), so there it holds nothing until the file is here.
      if ((el.paused || quiet) && isWebKit() && document.visibilityState !== 'hidden') {
        if (el.hasAttribute('src')) { el.removeAttribute('src'); el.load(); }
      } else if (el.paused || quiet) silence(el, true);
      logPlayback('src.wait', { el: 'a', why: localKey === undefined ? 'hydrating' : 'local', item: playbackItemId(episode) });
      void (localKey === undefined
        ? downloadManager.resolveSource(episode)
        : downloadManager.objectUrlFor(localKey)
      ).then((localSrc) => {
        // The episode changed while the read was in flight. Revoke immediately —
        // nothing else holds this URL, so skipping it leaks the whole file.
        if (cancelled || audio.current !== el) {
          if (localSrc) URL.revokeObjectURL(localSrc);
          return;
        }
        // `null` here is an evicted download, which the manager has already
        // forgotten. Streaming is what the listener had before they pressed it.
        attach(localSrc ?? url);
      });
    }
    // The start seek's listeners go when this effect is torn down, not only
    // when they land — the audio element is a single long-lived node (it lives
    // in the reverse portal), so a listener left armed outlives the episode
    // that armed it.
    //
    // Switching episodes before the start lands is the ordinary way to get
    // there: tapping the next row while the first is still opening its stream.
    // A's listeners are never removed, `el.src` is repointed at B, and B's
    // `loadedmetadata` then runs A's check — seeking B to A's resume position.
    // It is worst exactly where it is least expected, on a NEW episode: B has
    // `startAt === 0`, so it arms nothing of its own, and a fresh track
    // silently opens partway in.
    //
    // The video branch above disarms its copy in cleanup too.
    //
    // `cancelled` covers the resolve still being in flight; `revokeLocalSrc`
    // covers it having landed. A blob URL that is never revoked pins the whole
    // downloaded file in memory for the life of the document — tens of
    // megabytes per episode switch, on a phone.
    return () => {
      cancelled = true;
      pendingLocalSrc.current = false;
      doneSeeking();
      silence(el, false);
      if (!handOver.current) revokeLocalSrc();
    };
  // `enclosureUrl` is a dep as well as `id`: an episode object can be enriched
  // in place (`syncSelectedPodcast`, the /api/feed backfill) and a NEW url on
  // the same id must re-attach the source; an identical url never re-runs.
  // `clipFiles`: a video clip named the episode's OTHER video while one played (`playClip`).
  }, [current?.episode.id, current?.episode.enclosureUrl, wantVideo, clipFiles, reloadNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * ANOTHER SOUND FILE FOR THE ITEM THAT PLAYS AS SOUND: load it at the same place. Its
   * audio file was read after it started (`refreshCurrentAlternates`: Podcast Index does
   * not index the tag), or the one that played is dead. Compared with what the <audio> was
   * GIVEN, so a switch that loaded the new one already is left alone, and never over a
   * download.
   */
  useEffect(() => {
    const held = audioHolds.current;
    if (isVideo || !soundUrl || !held?.url || held.key !== itemKey || held.url === soundUrl) return;
    setReloadNonce((n) => n + 1);
  }, [isVideo, itemKey, soundUrl]);

  /**
   * THE OTHER ELEMENT IS UNLOCKED IN THE SAME PRESS, ON WEBKIT ONLY. WebKit lets an
   * element start by itself only after a press started THAT element once. An item that
   * starts with its picture is started on the <video>, so the <audio> that has to take
   * over (the app left, the next song) would be refused, and the music would stop. The
   * other way round, the <video> of a list that holds one. `play()` on an element with no
   * source (the file that `useSoundReady` gave it goes first) inside a press lifts the rule
   * for its life (`reconnect`, below); the `pause()` keeps it from starting what it is given
   * later. Not proven on an iPhone.
   */
  useEffect(() => {
    if (!isPlaying || !isWebKit() || navigator.userActivation?.isActive === false) return;
    const other = isVideoRef.current ? audio.current : video.current;
    const held = other?.getAttribute('src');
    if (!other || (held && held !== soundReady.current?.url) || gaveSound.current.has(other) || unlocked.current.has(other)) return;
    if (other === video.current) {
      const s = useApp.getState();
      const show = s.current?.podcast;
      const lists = [...s.episodeQueue.map((episode) => ({ episode, podcast: show! })), ...s.listenQueue, ...(s.shuffle?.items ?? [])];
      if (!show || !lists.some((i) => mainFileIsVideo(i.episode) || pickOf(i.episode, i.podcast) === 'video')) return;
    }
    // With a file, this `play()` could pause the picture (`ConcurrentPlaybackNotPermitted`).
    // `useSoundReady` gets it again.
    if (held) { other.removeAttribute('src'); other.load(); soundReady.current = null; }
    unlocked.current.add(other);
    other.play().catch(() => {});
    other.pause();
  }, [isPlaying, itemKey, wantVideo]);

  // Playback speed. Hydrated here rather than at store creation, which also
  // runs on the server. The show's own speed when it has one, else the global
  // one; `useShowSpeed` re-resolves it each time `current` moves to another show.
  useEffect(() => {
    useApp.setState({ playbackRate: resolvePlaybackRate(useApp.getState().current) });
  }, []);

  // Volume and mute (`<VolumeControl>`). The volume is hydrated here for the
  // same reason as the speed. Both go on BOTH elements, not on the active one:
  // `muted` and `volume` survive `load()`, so the element that takes over on a
  // switch (📺 Video, a native HLS refusal, the background hand-back) already
  // has them. `applyMute` watches the element from then on: WebKit has to start a source
  // with its sound on, and is muted again as soon as it runs (./player/mute). Keyed on
  // `hasCurrent` because the elements mount only with an item (`return null`
  // below). Setting `volume` on iOS is ignored, not an error; the try is for a
  // browser that throws on it.
  useEffect(() => {
    useApp.setState({ volume: storage.volume.get() });
  }, []);
  useEffect(() => {
    for (const el of [audio.current, video.current]) {
      if (!el) continue;
      applyMute(el); // `muted` is read from the store there
      try { el.volume = volume; } catch { /* read-only here */ }
    }
  }, [muted, volume, hasCurrent]);

  // Applies the speed to the active element. Declared AFTER the source effect
  // and keyed on the same deps, so it runs once the element has been
  // re-sourced. `defaultPlaybackRate` is set as well as `playbackRate` because
  // `load()` resets the latter to the former — without it every episode change
  // and every stall reload would drop back to 1×.
  //
  // A live item is always 1×: there is no timeline ahead of the live edge to
  // play faster into, and hls.js would only stall against it. Music is always 1×
  // by the listener's wish (`effectiveRate`), and `defaultPlaybackRate` follows,
  // so a stall reload inside a song stays at 1×.
  useEffect(() => {
    const el = isVideoRef.current ? video.current : audio.current;
    if (!el) return;
    const rate = effectiveRate;
    // A browser may refuse a speed: the spec lets it throw NotSupportedError
    // for one it cannot play, and Chrome does outside 0.0625–16. Uncaught, that
    // throw is an effect error that takes the player down with it. Fall back
    // to 1× on the element, and drop the stored speed that holds the refused
    // one, so the tile does not claim a speed the audio is not playing at —
    // never through `setPlaybackRate(1)`, which would save 1× as this show's
    // own choice (`dropRefusedPlaybackRate`, lib/store.ts).
    try {
      el.defaultPlaybackRate = rate;
      el.playbackRate = rate;
    } catch {
      el.defaultPlaybackRate = 1;
      el.playbackRate = 1;
      if (rate !== 1) dropRefusedPlaybackRate(rate);
    }
  }, [effectiveRate, current?.episode.id, current?.episode.enclosureUrl, wantVideo, reloadNonce]);

  // Streaming sats. The engine is a module singleton driven by its own 1 Hz
  // timer reading useApp.getState() — mounted from here because <Player> is the
  // one always-mounted owner of playback, but deliberately NOT subscribed to
  // via a hook: a store subscription for the accrual would re-render this whole
  // subtree every tick, which is exactly what the per-field selectors above
  // exist to prevent. Surfaces that want to SHOW the accrual use <StreamMeter>,
  // which subscribes to the engine's own observable instead.
  // The live-value watcher rides along for the same reasons — its own timer,
  // no store subscription. It only polls while a live item is playing.
  useEffect(() => {
    startStreamingEngine();
    startLiveValueWatcher();
    return () => {
      stopStreamingEngine();
      stopLiveValueWatcher();
    };
  }, []);

  // A lost signal: wait a little, then go on from the same place (./player/use-signal-wait).
  // Function declarations below, so each call reads this render's own.
  const signal = useSignalWait({
    media: () => (isVideoRef.current ? video.current : audio.current),
    url: videoUrl ?? soundUrl,
    isHlsRef, isLiveRef, pendingLocalSrc,
    onPhone: () => !!current && !isVideo && !localSrcRef.current && localFailedKey.current !== epKey(current.episode)
      && !(videoIsMute && soundUrl !== current.episode.enclosureUrl && !downloadManager.holdsSound(current.episode))
      && !!downloadManager.localKeyFor(current.episode),
    reload: () => setReloadNonce((n) => n + 1),
    onDead: fileIsDead,
    onGiveUp: signalGaveUp,
  });
  const signalPress = signal.onPress;

  // A picture that the connection cannot carry goes to the item's audio file, unless the
  // listener asked for the picture (./player/use-slow-video, lib/slow-video.ts).
  // Also while it loads behind the sound: then only the loading stops.
  // The picture of a video clip does so for an extra video too. Not when the picture
  // is on the device; in a clip, a download that is the SOUND is what to go to. A press on
  // Video in the clip counts like a pick, for as long as the clip holds.
  const mayGoToSound = !!current && (isVideo || !!warmUrl)
    && ((mainFileIsVideo(current.episode) && soundUrl !== current.episode.enclosureUrl) || (inVideoClip && !!beside))
    && !askedInClip && pickOf(current.episode, current.podcast) !== 'video' && !(mainFileIsVideo(current.episode) && downloadManager.localKeyFor(current.episode) && !(inVideoClip && downloadManager.holdsSound(current.episode)));
  useSlowVideo({
    media: () => video.current,
    // The wait behind the sound was not heard, so it does not count against the picture later.
    itemKey: mayGoToSound ? `${itemKey} ${!!warmUrl}` : null,
    soundUrl,
    lost: signal.lost,
    onSlow: (why) => {
      logPlayback('video.sound', { why: `slow-${why}` });
      setAudioErr(null);
      useApp.getState().pictureTooSlow();
    },
  });

  // A video whose sound this browser cannot play goes there too (./player/use-silent-video).
  const loadsVideo = videoUrl ?? warmUrl;
  useSilentVideo({
    media: () => video.current,
    url: current && loadsVideo && !isHls && !isHlsUrl(loadsVideo) && !['live', 'pending'].includes(current.episode.liveStatus ?? '')
      && (!videoIsMute || beside) ? loadsVideo : null,
    soundUrl: beside,
    onSilent: (toSound) => {
      if (!loadsVideo) return;
      if (toSound) {
        logPlayback('video.sound', { why: 'mute' });
        setAudioErr(null);
      }
      useApp.getState().markNoSound(loadsVideo, toSound);
    },
  });

  // Leaving: the sound's file stands ready beside the picture (./player/use-sound-ready). Not
  // with a download, which needs no network, and not over the listener's data saver.
  useSoundReady({
    audio, video, held: soundReady,
    url: current && isVideo && !isLiveMedia && !isHlsUrl(videoUrl) && soundUrl && hiddenVideoStops() && !dataSaverOn()
      && downloadManager.localKeyFor(current.episode) === null ? soundUrl : null,
  });

  // Coming back: the picture loads behind the sound (./player/use-picture-return).
  /** The picture is at the sound's place and is heard: from here it is the active element. */
  const takePicture = (picture: StartSeek) => {
    if (video.current) gaveSound.current.add(video.current);
    handOver.current = { picture };
    flushSync(() => { setBgAudioKey(null); setReturnKey(null); });
    handOver.current = null;
  };
  usePictureReturn({
    audio, video,
    key: warmUrl ? `${itemKey} ${warmUrl}` : null,
    src: () => {
      const local = localSrcRef.current;
      return local && current && mainFileIsVideo(current.episode) && !downloadManager.holdsSound(current.episode) ? local : warmUrl!;
    },
    hasSound: !!beside,
    place: () => {
      const a = audio.current;
      return startSeekA.current?.target() ?? (a && positionIsReal(a) ? a.currentTime : useApp.getState().positionSec);
    },
    onShorter: current && mainFileIsVideo(current.episode) ? onShorter : undefined,
    onTake: takePicture,
    onStop: (why) => {
      logPlayback('video.sound', { why });
      if (why === 'dry' && mayGoToSound) useApp.getState().pictureTooSlow();
      else useApp.getState().playAsSound();
    },
  });

  // Play/pause the active element on store toggles. Reads isVideo from a ref so
  // an episode switch (which doesn't change isPlaying) can't re-run this and call
  // play() on a not-yet-sourced element — the source effect above owns first play.
  useEffect(() => {
    logPlayback('want', { playing: isPlaying });
    const el = isVideoRef.current ? video.current : audio.current;
    if (!el) return;
    if (!isPlaying) {
      // Paused already by a call or another app: a `pause()` here would keep the phone from
      // starting it again after a call (./player/use-outside-pause). But one whose data is
      // still to come is not paused (only Android's keeper was), and would start later.
      if (!interrupted() || !el.paused) el.pause();
      if (isLiveRef.current) pausedLive.current = true;
      return;
    }
    const item = useApp.getState().current;
    const said = !!item && saysLost.current === epKey(item.episode);
    saysLost.current = null;
    if (said) setAudioErr(null);
    // Resuming a LIVE item can't be a plain play(). Nothing held the broadcast
    // while we were paused: the live window rolled on, so the element's stale
    // currentTime now points outside it, and whatever sits in the buffer is
    // content the server has already dropped from the playlist. hls.js stalls
    // on the dead position, native HLS and a plain icecast <audio> resume onto
    // a connection the browser closed underneath them — all three read to the
    // user as a play button that does nothing until they reload the page,
    // which is exactly the report this branch exists to answer. Re-running the
    // source effect IS that reload, scoped to the media element: it tears down
    // hls.js, re-fetches the manifest (or reopens the stream connection) and
    // starts at the live edge, then plays because isPlayingRef is already true.
    // **`reconnect` plays the element first, for the iPhone's rule on sound.** WebKit
    // refuses the first `play()` of an element outside the press, and the source effect
    // can run in a LATER task: measured, it does for a live show that waited for ▶, and
    // not after a failed load, where React renders `useSignalWait`'s store write at once.
    // A `play()` inside the press lifts the rule for the element's life, also when it
    // holds no source or a failed one. Its own answer says nothing. Only for an
    // element that never gave sound: another one would let a moment of old sound out.
    const reconnect = () => {
      if (!gaveSound.current.has(el)) el.play().catch(() => {});
      setReloadNonce((n) => n + 1);
    };
    if (pausedLive.current) {
      pausedLive.current = false;
      reconnect();
      return;
    }
    // A stalled element reads to the user exactly like the paused-live case
    // above — "the play button does nothing until I reload the page" — and it
    // has the same answer, for the same reason: re-running the source effect IS
    // that reload, scoped to the media element. The difference is only how it
    // got wedged. A starved buffer (chapter art of tens of MB competing with the
    // enclosure on one connection) leaves the element with an open request it
    // will not finish; `el.play()` on it resolves and then plays nothing.
    //
    // The source effect restores `positionSec` via its loadedmetadata handler,
    // so this resumes where the listener was rather than at the top.
    //
    // An item whose wait for the signal ended, or whose element holds an error, loads
    // again for the same reason. `onPress` starts a wait of its own, which keeps the
    // place while the fresh element still reads 0.
    //
    // **Not the FIRST load of an item, while it still runs** (`keepsFirstLoad`): the app
    // opened with it in the bar, the host is slow, and starting over makes the listener
    // wait twice. `stalled` stays, so the bar says "buffering" until it plays, and
    // `useSignalWait` takes a load that brings nothing.
    const firstLoad = !isHlsRef.current && !isLiveRef.current && keepsFirstLoad({
      played: el.played.length > 0, failed: !!el.error, sinceLoadMs: Date.now() - (sourced.current?.at ?? 0),
    });
    // An iPhone never finishes the first jump of a source that it loaded while paused
    // (`armStartSeek`): the press loads it again, and the jump is made while it plays. So does
    // ▶ after "Couldn't get to": no jump is made twice on one source.
    const seek = (isVideoRef.current ? startSeekV : startSeekA).current;
    const again = loadsAgainForSeek(el, seek) || (said && !!seek?.waits());
    if (again) { seek?.hold(); logPlayback('seek.fresh', { el: isVideoRef.current ? 'v' : 'a', rs: el.readyState }); }
    // ▶ on an ended element begins at 0. After a false end (`earlyEnd`) it goes on at the place.
    const cut = endsEarly(el, useApp.getState().current?.episode.duration);
    silentLoad.current = again || cut;
    if (signalPress() || again || cut || (stalledRef.current && !firstLoad)) {
      setStalled(false);
      reconnect();
      return;
    }
    primePlaybackAudioSession();
    const playingNow = useApp.getState().current;
    el.play().catch(pauseIfStillCurrent(el, playingNow ? epKey(playingNow.episode) : null, pendingLocalSrc));
    if (seek?.waits()) silence(el, true);
  }, [isPlaying, signalPress]);

  // Honor a seek request for the current episode (from a transcript line /
  // chapter tap in the detail view). Fires per nonce, so re-clicking the same
  // line seeks again.
  useEffect(() => {
    if (!seekReq) return;
    const el = isVideoRef.current ? video.current : audio.current;
    if (!el) return;
    markDeliberateSeek(); // `requestSeek` only ever comes from a control.
    lastGoodPos.current = seekReq.t; // and the baseline moves with it — see `seekMedia`.
    restoreTries.current = 0;
    moveHead(el, seekReq.t, seekReq.starts); // a paused element that cannot take it seeks at ▶ (`moveHead`)
    lastTick.current = Math.floor(seekReq.t);
    setPosition(seekReq.t);
  }, [seekReq]); // eslint-disable-line react-hooks/exhaustive-deps

  // A <VIDEO> KEEPS ITS SOUND WHEN THE APP LEAVES THE SCREEN. iOS pauses a
  // backgrounded <video> that has a video track and lets an <audio> play on,
  // so a listener who had 📺 Video on heard the show stop the moment they
  // switched apps or locked the phone, while the same show on Audio kept
  // going (Chad, iPhone, 2026-12-05). So on the way out the
  // player moves the item to the audio route — the same re-source the Audio
  // button makes, at the same position (a live item rejoins the live edge) —
  // and on the way back it puts the picture back.
  //
  // On iOS that is the second way: `playHidden` starts the same <video> again first.
  //
  // INSIDE `flushSync`, SO THE <audio>'s `play()` RUNS IN THIS EVENT'S TASK.
  // A plain state update renders in a later task, and on iOS that task may be
  // the far side of the suspension. React flushes the effects of a sync render
  // before `flushSync` returns, so the source effect has called `play()` by
  // the time this handler ends (`e2e:bgvideo` asserts it). Whether iOS lets an
  // element START in the background is the phone's to show; if it refuses,
  // `pauseIfStillCurrent` pauses the store, the lock screen keeps the item, and
  // one lock-screen play (a user gesture to WebKit) resumes it on the audio.
  // Each hand-off writes `bg.audio` / `bg.video` to the playback log, so a bug
  // report from the phone shows which it was.
  //
  // ONLY WHERE THE BROWSER STOPS A HIDDEN <video> (`hiddenVideoStops`: iOS, iPadOS
  // and Android). A desktop tab keeps it playing, and a hand-off there would
  // only add two gaps. Not when there is no audio route:
  // a stream whose native HLS was refused (`nativeHlsFailedUrl`) plays only
  // through hls.js, which is the <video>. Not in picture-in-picture, which
  // already keeps playing.
  const timeSound = useRef<(() => void) | null>(null);
  /** Ends the watch on a <video> that plays on, hidden. */
  const endHidden = useRef<(() => void) | null>(null);
  useEffect(() => {
    /** To the <audio>, at the place of the <video>. In the task of the hide where it can be. */
    function toSound(ep: Episode, v: HTMLVideoElement) {
      if (!isLiveRef.current && positionIsReal(v)) setPosition(v.currentTime);
      logPlayback('bg.audio', { item: playbackItemId(ep), t: Math.round(v.currentTime) });
      const prep = soundReady.current && audio.current && audio.current.readyState >= 1 ? 1 : 0;
      timeSound.current?.();
      timeSound.current = audio.current && logSoundStart(audio.current, prep, v.currentTime);
      hiddenPlays.current = null;
      // The page's own pause: without it WebKit remembers "was playing".
      v.pause();
      handOver.current = {};
      flushSync(() => setBgAudioKey(epKey(ep)));
      handOver.current = null;
    }
    function onHide() {
      endHidden.current?.();
      endHidden.current = null;
      if (document.visibilityState !== 'hidden') { hiddenPlays.current = null; return; }
      const st = useApp.getState();
      const cur = st.current;
      if (returnKeyRef.current) {
        // Away again before the picture was back: the sound never stopped, so it goes on.
        logPlayback('bg.picture', { why: 'hide' });
        flushSync(() => setReturnKey(null));
        return;
      }
      if (!cur || !st.videoMode || !isVideoRef.current || !isPlayingRef.current) return;
      if (!hiddenVideoStops()) return;
      const v = video.current;
      if (!v || inPictureInPicture(v)) return;
      const ep = cur.episode;
      if (isHlsUrl(ep.enclosureUrl) && (!canPlayNativeHlsAudio() || nativeHlsFailedUrl.current === ep.enclosureUrl)) {
        logPlayback('bg.audio', { skip: 'no-audio-route', item: playbackItemId(ep) });
        return;
      }
      // THE SAME <video> FIRST, on iOS: at its place, with its data (./player/play-hidden). A
      // stream and Android keep the way to the <audio>, and so does an extra video that is much
      // shorter than its item (a trailer): the list would move on at its end.
      const short = isTrailer(ep, v);
      if (backgroundPausesVideo() && !short && !isLiveRef.current && !isHlsRef.current && positionIsReal(v)) {
        const key = epKey(ep);
        const plays = () => { const s = useApp.getState(); return s.isPlaying && !!s.current && epKey(s.current.episode) === key && isVideoRef.current; };
        endHidden.current = playHidden(v, plays, {
          runs: () => { hiddenPlays.current = key; },
          fail: () => toSound(ep, v),
        });
        if (endHidden.current) return;
      }
      toSound(ep, v);
    }
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Put the picture back after a background hand-off. True when it re-sourced
   *  the <video>, or when that loads behind the sound: the caller (`onForeground`)
   *  then leaves this return alone. */
  const handBackVideo = useRef<() => boolean>(() => false);
  handBackVideo.current = () => {
    const key = bgAudioKeyRef.current;
    if (key === null) return false;
    timeSound.current?.();
    timeSound.current = null;
    const st = useApp.getState();
    const file = st.current && episodeVideo(st.current.episode)?.source;
    if (st.current && file && !isHlsUrl(file) && st.isPlaying && st.videoMode && !isLiveRef.current && epKey(st.current.episode) === key) {
      // THE SOUND PLAYS ON. Emptied here, it left a silence for as long as the video took to
      // load (Chad, 2026-12-24: "it takes a minute to pick back up"). `focus` comes on the
      // same return, and finds the picture on its way.
      if (returnKeyRef.current !== key) {
        logPlayback('bg.video', { same: true, behind: 1 });
        returnKeyRef.current = key;
        setReturnKey(key);
      }
      return true;
    }
    // Cleared NOW, not at the next render: `focus` arrives on the same return,
    // and a second pass would log and write the position twice.
    bgAudioKeyRef.current = null;
    const cur = st.current;
    const same = !!cur && epKey(cur.episode) === key;
    logPlayback('bg.video', { same });
    setBgAudioKey(null);
    setReturnKey(null);
    setPausedReturn(same ? key : null);
    // An item that changed while hidden routes as it would anyway (one that starts
    // with its picture set this key again, for itself): nothing is re-sourced, so the
    // return is an ordinary one and the nudge below must still see it.
    if (!same) return false;
    // The <video> starts where the <audio> got to.
    if (!isLiveRef.current && audio.current && positionIsReal(audio.current)) setPosition(audio.current.currentTime);
    skipForegroundNudgeUntil.current = performance.now() + 5000;
    return true;
  };

  // Resume a live HLS stream when the tab comes back to the foreground. iOS
  // Safari suspends media loading while backgrounded; on return the <video> is
  // paused and stalled at a stale position (the live window has rolled past
  // what's buffered), so it can't resume on its own — the user had to refresh.
  // This nudges it back to the live edge, which is what a refresh did.
  useEffect(() => {
    function onForeground() {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      // The background hand-back goes FIRST, in this listener rather than a
      // second one, so no listener order can let the nudge below watch the
      // <audio> the hand-back is about to empty — that read "not moving",
      // and re-sourced the <video> a second time 1.5 s later.
      if (handBackVideo.current()) return;
      if (performance.now() < skipForegroundNudgeUntil.current) return;
      // A rebuffer hold (B) paused the element on purpose and ends itself; a
      // `focus` (a click back into the window) must not play it early.
      if (liveHold.current) return;
      if (!isHlsRef.current || !isPlayingRef.current) return;
      const el = isVideoRef.current ? video.current : audio.current;
      if (!el) return;

      // Try a plain resume first — a short background often recovers without a
      // rebuffer. On the hls.js path, restart the loader too: it re-fetches the
      // playlist and catches back up to the live edge. `playOrPark` because
      // coming back to the tab is not a user gesture, so a browser that wants
      // one declines here as well, and no amount of reloading fixes that — only
      // a tap does. Leaving the flag set draws ❚❚ over a stream that stopped
      // while the phone was in a pocket.
      const before = el.currentTime;
      const inst = hls.current;
      if (inst) {
        try { inst.startLoad(); } catch { /* destroyed mid-call — ignore */ }
      }
      playOrPark(el, () => setPlaying(false));

      // THE WATCHDOG COVERS BOTH PATHS, AND IT RE-SOURCES THROUGH THE NONCE
      // RATHER THAN BY HAND. It was on the native branch only, and a plain
      // `startLoad()` is not always enough for hls.js either: iOS suspends the
      // app on a switch away, and a `ManagedMediaSource` that was torn down
      // while hidden comes back with a loader that restarts onto nothing. The
      // hand-rolled `el.src = url; el.load()` this replaces also went behind
      // `nativeHlsFailedUrl`, so it would put a stream that only plays under
      // hls.js back on the native element it had already failed. Re-running the
      // source effect is the one reload that rebuilds whichever path this url
      // needs, and it starts at the live edge.
      if (resumeTimer.current) clearTimeout(resumeTimer.current);
      resumeTimer.current = setTimeout(() => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        if (!isPlayingRef.current) return;
        if (el.paused || el.currentTime === before) setReloadNonce((n) => n + 1);
      }, 1500);
    }

    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
      if (resumeTimer.current) { clearTimeout(resumeTimer.current); resumeTimer.current = null; }
    };
  }, [current?.episode.enclosureUrl, setPlaying]);

  // PiP applies to the <video> path (HLS stream or a video alternateEnclosure);
  // recompute when the item OR the audio/video mode changes, and at each `loadedmetadata`:
  // WebKit says no until it knows that the file has a picture. The <video> is
  // always mounted (in the portal) so video.current is live here.
  useEffect(() => {
    const el = video.current;
    const ask = () => {
      setPipOk(showsVideo && pipSupported(el));
      setStagePipOk(showsVideo && pipNeedsOwnButton(el));
    };
    ask();
    const events = ['loadedmetadata', 'resize', 'playing'] as const;
    events.forEach((name) => el?.addEventListener(name, ask));
    return () => events.forEach((name) => el?.removeEventListener(name, ask));
  }, [showsVideo, current?.episode.id]);

  function requestPip() {
    void togglePip(video.current).then((why) => { if (why) logPlayback('pip.refused', { why }); });
  }

  /**
   * Jump by a signed number of seconds, relative to where playback ACTUALLY is.
   *
   * **Reads `el.currentTime`, never `positionSec`, and that is the whole point
   * of it existing separately from `seekMedia`.** The store's position is a
   * copy refreshed from `timeupdate`, which fires about 4x a second and is
   * mirrored into React state — so two quick taps on +30 both compute from the
   * same stale base and the second one *overwrites* the first instead of adding
   * to it. The user presses twice and moves thirty seconds. Relative seeking has
   * to read the clock it is offsetting from.
   *
   * Clamped to `[0, duration]`. `duration` comes off the element too: it is
   * `Infinity` on a live stream and `NaN` before metadata, and in both cases
   * there is no end to clamp against, so the upper bound is simply skipped
   * rather than turned into a NaN comparison that swallows the seek.
   *
   * Defined with refs and stable setters only, so it can be a dependency-free
   * `useCallback` and the Media Session effect below can close over it.
   */
  const skipBy = useCallback((deltaSec: number) => {
    markDeliberateSeek(); // as in `seekMedia` — a press is intent.
    const el = isVideoRef.current ? video.current : audio.current;
    if (!el) return;
    const dur = el.duration;
    // A seek still waiting for ▶ (`moveHead`) has not moved `currentTime`: count from it.
    // While it waits for the signal the element may hold nothing and read 0: count from the bar.
    const base = (el === video.current ? startSeekV : startSeekA).current?.target()
      ?? (useApp.getState().signalWait || el.error ? useApp.getState().positionSec : el.currentTime);
    const target = base + deltaSec;
    const clamped = Math.max(0, Number.isFinite(dur) ? Math.min(target, dur) : target);
    moveHead(el, clamped);
    // As in `seekMedia`, and on the same terms: hardening, not a demonstrated
    // fix. The press knows where it is going; nothing should have to observe it.
    lastGoodPos.current = clamped;
    restoreTries.current = 0;
    lastTick.current = Math.floor(clamped);
    setPosition(clamped);
  }, [setPosition]);

  /**
   * The lock screen's ABSOLUTE scrub (`seekto`). It is a deliberate move exactly
   * as the in-app seek bar is, so it marks intent and moves the restore baseline
   * too — without that, a lock-screen or CarPlay rewind of more than
   * `RESTORE_JUMP_SEC` read as a lost buffer: `onTimeUpdate` put the playhead
   * back and `recordPosition` refused to save the rewind.
   */
  const seekTo = useCallback((t: number) => {
    markDeliberateSeek();
    lastGoodPos.current = t;
    restoreTries.current = 0;
    const el = isVideoRef.current ? video.current : audio.current;
    if (el) moveHead(el, t);
    lastTick.current = Math.floor(t);
    setPosition(t);
  }, [setPosition]);

  // Space / k, ← / j, → / l — document-wide, guarded so a key pressed while
  // typing or on a focused control is left alone. See the hook.
  const togglePlay = useCallback(() => setPlaying(!isPlayingRef.current), [setPlaying]);
  const toggleMute = useCallback(() => {
    const { muted: m, setMuted } = useApp.getState();
    setMuted(!m);
  }, []);
  usePlayerHotkeys({ enabled: !!current, togglePlay, skipBy, toggleMute });

  // Single chapters fetch for the whole player — passed down to <FullscreenPlayer>
  // so it isn't fetched twice. No-ops on an empty url (music/live/no tag). Above
  // the early return (and the lock-screen metadata effect below, which reads the
  // active chapter's art) for hook order.
  const { chapters, allChapters, loading: chaptersLoading } = useChapters(chapterUrlFor(current), useApp((s) => s.lateFixLook));

  // Single transcript fetch for the whole player — passed down to
  // <FullscreenPlayer>. Mirrors the chapters fetch (no-ops when there's no
  // transcript / on music / live). Above the early return for hook order.
  const transcriptSrc = transcriptSourceFor(current);
  const { cues: transcriptCues, loading: transcriptLoading } = useTranscript(
    transcriptSrc.url,
    transcriptSrc.type,
  );

  // Above the early return (hook rules); returns null unless a live block with
  // art is being credited, so ordinary playback is untouched.
  // WHO GETS PAID, read when it plays. A playlist row, a queue item from disk and a
  // download carry no payee (`valueNotRead`), and only the item's own feed names
  // one. BOOST and the streaming engine both read `current`, so they see it the
  // moment it lands: the engine's next tick, and this surface's next render.
  //
  // Primitives in the deps: `refreshCurrentValue` replaces the episode object, and
  // that must not re-ask.
  const valueUnread = !!current && valueNotRead(current.episode);
  const valueGuid = current?.episode.guid;
  const valueFeedGuid = current?.episode.podcastGuid;
  const valueFeedId = current?.episode.feedId ?? 0;
  const valueMedium = current?.podcast.medium;
  useEffect(() => {
    if (!valueUnread || !valueGuid) return;
    let cancelled = false;
    void loadItemValue(
      { guid: valueGuid, podcastGuid: valueFeedGuid, feedId: valueFeedId },
      { medium: valueMedium },
    ).then((r) => {
      if (cancelled) return;
      const app = useApp.getState();
      if (r.read) {
        app.refreshCurrentValue(valueGuid, r.value, r.valueTimeSplits);
        // The same read names a video rendition, if the item has one: an
        // episode Podcast Index built (a note, a favorite, NEW EPISODES, a
        // playlist track) never read its feed, so this is where 📺 Video
        // comes from. The audio did not wait for it, and its landing does not
        // re-source the element (the source effect keys on primitives).
        app.refreshCurrentAlternates(valueGuid, r.alternateEnclosures);
      } else app.markCurrentValueUnread(valueGuid);
    });
    return () => { cancelled = true; };
  }, [valueUnread, valueGuid, valueFeedGuid, valueFeedId, valueMedium]);

  // Its song windows can be corrected while it plays (docs/feeds.md, "A late correction").
  useLateFix();

  const liveBlockImage = useLiveBlockImage(current?.episode.guid);

  // This episode's resolved <podcast:valueTimeSplit> windows. Owned here and
  // passed down for the same reason `chapters` is — <FullscreenPlayer> is
  // always mounted, so a hook in both would fetch the episode's splits twice.
  // No-ops (and issues no request) on an episode with no windows.
  //
  // Two surfaces read the one fetch: the art below (the cover of whatever is
  // playing this second — the pre-recorded twin of the live block) and the
  // fullscreen player's Tracks list, which is the same windows enumerated.
  // `splitsRead` keeps the read's state (undefined while out, null when it
  // failed) for the splits row (`splitsShownAt`); everything else reads the
  // plain list, exactly as `useResolvedSplits` returns it.
  const splitsRead = useResolvedSplitsRead(current?.episode);
  const splits = splitsRead ?? null;
  const splitArt = splitArtAt(splits, positionSec);

  // THE SONG'S LYRICS, inside a show. The window playing this second (the same
  // `splitAtPosition` rule as the art above and the boost) names its track's own
  // transcript, out of the record `/api/value-splits` already read. One fetch per
  // song, when its window starts — not when the episode loads — and nothing for
  // a window whose track names none. `cuesOnShowClock` moves the cue times from
  // the track's clock onto the show's, so the highlight and a tap both use the
  // one position the rest of the player does.
  const lyricSplit = splitAtPosition(splits, positionSec);
  const lyricUrl = lyricSplit?.transcriptUrl ?? '';
  const { cues: lyricTrackCues, loading: lyricLoading } = useTranscript(
    lyricUrl,
    lyricSplit?.transcriptType,
  );
  const lyricStart = lyricSplit?.startTime;
  const lyricDuration = lyricSplit?.duration;
  const lyricOffset = lyricSplit?.remoteStartTime;
  const lyricCues = useMemo(
    () =>
      lyricStart == null || lyricDuration == null
        ? null
        : cuesOnShowClock(lyricTrackCues, { startTime: lyricStart, duration: lyricDuration, remoteStartTime: lyricOffset }),
    [lyricTrackCues, lyricStart, lyricDuration, lyricOffset],
  );

  // Both above the early return: the lock-screen effect below reads `nowArt`,
  // and `chapterState` is pure — with no chapters it answers `{-1, null, 0}`,
  // which is what it would have answered after the return anyway.
  const { index: activeIdx, chapter: activeChapter, end: activeChapterEnd } = chapterState(
    chapters,
    positionSec,
    duration,
  );
  // The picture follows EVERY entry of the chapters file, the picture-only ones
  // included (`"toc": false`), where the name, the ticks and ⏮/⏭ above follow
  // the listed ones. Passed down to <FullscreenPlayer> like `splitArt`, so the
  // two covers cannot name two different pictures.
  const chapterImage = chapterPictureAt(allChapters, positionSec);
  // The artwork for the moment being played — the redirected track's cover
  // ahead of the chapter's own `img`, and only while the buffer can afford it.
  // Both art surfaces compose it through `nowPlayingArt`, never from
  // `chapterImage` directly, so neither the gate nor the precedence can be
  // half-applied: one surface still fetching the 36 MB GIF starves the audio
  // just as thoroughly as two did.
  //
  // **The gate only applies while audio is actually flowing.** Its whole claim
  // is that artwork must not outrank the enclosure — with nothing playing there
  // is no enclosure in flight to outrank, and a paused screen is exactly when
  // someone is looking at the art. This is also the only thing that unsticks a
  // gate shut by the `waiting` on a seek: a paused element that has finished
  // downloading emits neither `timeupdate` nor `progress`, so there is no
  // sample left to reopen it with. Computed once here and passed to
  // <FullscreenPlayer> so both surfaces still share ONE verdict.
  const artUsable = artOk || !isPlaying;
  // Published so surfaces this component cannot reach by prop share the same
  // one verdict — <LivePlayedTracks> renders on the episode page too. In an
  // effect, never during render: a store write while rendering re-enters every
  // subscriber mid-pass.
  const setArtOkShared = useApp((s) => s.setArtOk);
  useEffect(() => { setArtOkShared(artUsable); }, [artUsable, setArtOkShared]);
  const nowArt = nowPlayingArt({
    liveBlockImage,
    splitImage: splitArt,
    chapterImage,
    artOk: artUsable,
  });

  /**
   * The current item's DOWNLOADED cover, published for the surfaces that paint
   * now-playing art.
   *
   * Every download already stores its cover, and until this existed only
   * `/downloads` could read it: on a plane the episode played from local bytes
   * under a coloured initial tile, which is not what "the cover comes too"
   * promised. Reported from an iPhone in airplane mode.
   *
   * It is always a LAST rung — see <PodcastCover>'s `localSrc` and the mini
   * bar's ladder below. Online, chapter and track art still win; this only
   * catches when every network candidate fails, which offline they all do.
   *
   * This effect OWNS the blob URL. An unrevoked one pins the whole decoded
   * image for the life of the document, and `<Player>` lives in the root
   * layout, so nothing else would ever collect it.
   */
  const setNowPlayingCover = useApp((s) => s.setNowPlayingCover);
  const nowPlayingCover = useApp((s) => s.nowPlayingCover);
  useEffect(() => {
    const ep = current?.episode;
    let cancelled = false;
    let mine: string | null = null;
    if (ep) {
      void (async () => {
        // The cover is not on a user-gesture deadline the way `el.src` is, so
        // this one may wait for the library rather than answering `undefined`.
        await downloadManager.hydrate();
        const key = cancelled ? null : downloadManager.storedKeyFor(ep);
        const url = key ? await downloadManager.coverUrlFor(key) : null;
        if (cancelled || !url) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        mine = url;
        setNowPlayingCover(url);
      })();
    }
    return () => {
      cancelled = true;
      if (mine) URL.revokeObjectURL(mine);
      setNowPlayingCover(null);
    };
  }, [current?.episode.id, current?.episode.enclosureUrl, setNowPlayingCover]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lock-screen / notification integration — transport handlers, play state,
  // scrub bar and metadata — lives in ./player/use-media-session. It is called
  // HERE, after `nowArt`, because the metadata effect consumes it.
  useMediaSession({
    current, isPlaying, positionSec, duration, nowArt,
    playbackRate: effectiveRate,
    // Play on a lock screen during a wait for the signal means "try now".
    setPlaying: (v) => { if (v) signal.tryNow(); setPlaying(v); },
    skipBy, seekTo,
  });

  // Saves where each episode was left, so the next play() of it resumes there.
  // See ./player/use-resume-position and lib/resume-position.ts.
  useClipStop({ audio, video, isVideoRef, pendingLocalSrc });
  // Another app takes the audio, a call, headphones out: the store says paused too.
  useOutsidePause({ audio, video, isVideoRef, isHeld: (el) => liveHold.current?.el === el });
  useLengths();
  useResumePosition({ audio, video, isVideoRef, sourced, placeWaits, onPlace: noteHeard });

  // Plays each podcast at the speed last chosen for it. Subscribes before the
  // reveal effect below sets `current`. See ./player/use-show-speed.
  useShowSpeed();

  // Plays the songs of an episode at 1×. Subscribes before the reveal effect for
  // the same reason. Reads the one fetch of `splits` above: no request of its own.
  const syncMusicHold = useMusicHold(current?.episode, splits);

  // Puts an episode listened to for a minute into the Listen tab's HISTORY,
  // so it can be boosted later. See ./player/use-play-history.
  usePlayHistory();

  // Checks the file a track ENDING would move to, ~30 s early, so a gone one is
  // passed over before the element loads it (`advanceOnItsOwn`). See
  // ./player/use-next-probe.
  useNextProbe(duration, isLiveMedia, askVideoSound);

  // Android only: a silent second player while playing, so the lock-screen
  // player does not vanish at each track change. See
  // ./player/use-android-session-keeper.
  useAndroidSessionKeeper(isPlaying, () => {
    const el = isVideoRef.current ? video.current : audio.current;
    return !!el && !el.paused && el.readyState >= HAVE_FUTURE_DATA;
  });

  // The open fullscreen player is a history entry, so the browser's and
  // Android's back closes it, as its ← back does (#556). See
  // ./player/use-player-history.
  usePlayerHistory();

  // What the bar holds after a load: the live show, else the last item, else the queue's
  // head. AFTER `useNowPlaying`, whose subscription sees the reveal. See
  // ./player/use-cold-start.
  useNowPlaying();
  useColdStart(LOAD_SEARCH, () => (isVideoRef.current ? video.current : audio.current));
  // Last: it may put a newer item of another device over what the start showed (alpha only).
  useEffect(() => startNowSync(LOAD_SEARCH), []);
  // Here because the player is mounted on every page.
  useEffect(() => startQueueSync(), []);
  // "Sync my bookmarks" (alpha only).
  useEffect(() => startBookmarkSync(), []);

  if (!current) return null;
  const { episode, podcast } = current;
  // The same question <FullscreenPlayer> asks, and the one to ask before
  // <BoostModal> opens: `payableValue`, not `episode.value`. They used to differ, so a
  // show-level block gave an enabled fullscreen BOOST that opened nothing,
  // because the modal's render below was gated on this surface's answer.
  const boost = boostGate(episode, podcast);
  const hasValue = boost.hasValue;
  // BOOST is closed and will stay closed until something changes: no payee in
  // the feed, or a read that failed. Not a read still in flight (`'pending'`).
  const boostShut = !hasValue && boost.reason !== 'pending';
  const isLive = episode.liveStatus === 'live';
  // No mark on a live item: ● LIVE already says it comes over the network, and
  // it can never be a download (`isDownloadable` refuses every liveItem).
  const playSourceKind = isLive ? undefined
    : playSource && playSource.key === playSourceKey(episode) ? playSource.kind : null;

  // BOOST, from the mini-bar and from <FullscreenPlayer>. The position is the
  // press's: it is the `ts` a held copy's boostagram names, a second of the
  // track the modal was opened for.
  const openBoost = () => {
    // The copy of a live item has the show's OWN block: while a song is on the air `current` has
    // the song's, and the song ends with the item.
    const on = isLive ? liveTargetSnapshot() : null;
    const own = on?.split && on.guid === episode.guid ? { ...episode, value: on.hostValue ?? undefined } : episode;
    setBoostFor({ episode: own, podcast, positionSec: isLive ? 0 : positionSec });
  };
  // The open modal reads `current` while `current` is still the item it was
  // opened for, with its payee read, and the press's copy otherwise (#551).
  // Following the SAME item is what it always did: the boostagram's `ts` is the
  // position at Send, and a live item's on-air block reaches the modal by
  // `live-value.ts` swapping it into `current.episode`. `hasValue` is part of
  // the test because the same item played again from a playlist row arrives
  // with its payee unread, which is the case that unmounted the modal.
  //
  // A LIVE item is followed for as long as it plays, also while nobody is named:
  // its payee is what the watcher (or the relays) say now, never the press's copy.
  // When another item plays, the copy holds it, with the show's own block
  // (`openBoost`). It used to follow into the next item, and named that one's payee.
  const boostFollows = !!boostFor && epKey(boostFor.episode) === epKey(episode)
    && (hasValue || boostFor.episode.liveStatus === 'live');
  const boostTarget = boostFollows ? { episode, podcast, positionSec: isLive ? 0 : positionSec } : boostFor;

  function seekMedia(v: number) {
    // The listener moved the playhead on purpose: licenses a large rewind that
    // ordinary playback may not make. See `markDeliberateSeek`.
    markDeliberateSeek();
    // AND MOVE THE BASELINE WITH IT — hardening, NOT a fix for anything
    // observed. Chromium fires `timeupdate` when `currentTime` is assigned even
    // on a paused element, so the baseline stays fresh there on its own, and
    // `e2e:resume` section 7b passes with and without these two lines. It was
    // written for a reported "the skip buttons don't work" that it turned out
    // NOT to explain, and it is kept because the invariant should not depend on
    // an event firing: every deliberate move knows its destination, and WebKit
    // is not verified to fire that event on a paused seek.
    lastGoodPos.current = v;
    restoreTries.current = 0;
    const el = isVideoRef.current ? video.current : audio.current;
    if (el) moveHead(el, v);
    lastTick.current = Math.floor(v);
    setPosition(v);
  }
  const chapterNav = buildChapterNav(chapters, activeIdx, positionSec, seekMedia);
  const transcriptActiveIdx = transcriptIndexAt(transcriptCues, positionSec);
  const lyricActiveIdx = transcriptIndexAt(lyricCues, positionSec);

  // Below `sm:` the text column carries ONE secondary line instead of three.
  // The mini-bar stacks the show title, a buffering readout and the chapter
  // label on top of the episode title and the seek row — five lines of text at
  // 390px in a bar that exists to be glanced at, reported as "too busy". Every
  // one of those lines still renders at `sm:` and up, and all three are one tap
  // away in the fullscreen player, which this whole bar is a button for: the
  // same hide-don't-drop trade `sidesOnDesktopOnly` and <VideoToggle> already
  // make on this row.
  //
  // The ladder is what the listener needs NOW: a stall is actionable, the
  // chapter names what is playing, the show is context the episode title above
  // it usually carries anyway. **`audioErr` is deliberately NOT in it** — an
  // error keeps its own wrapping line at every width, because truncating the
  // one sentence that says why playback died is the failure this bar already
  // documents. The chapter keeps its `text-bolt/90` here so the collapsed line
  // still says which of the three it is showing.
  //
  // **The STALL folds at every width, not only below `sm:`.** The bar is fixed
  // to the dock and grows UPWARD, so a line that comes and goes moves its top
  // edge — and a new source starts with nothing buffered, so `waiting` raised
  // the stall on every track change. From `sm:` up the readout was a line of
  // its own: the bar stood 78px, then 98.5px (115px at 640, where the long
  // sentence wrapped) until the next file arrived, then 78px again. Reported as
  // "the now playing bar moves up and down when songs change". From `sm:` it now
  // takes the show title's place on the second line, which is the same trade
  // the phone ladder makes (e2e:minibar).
  const loads = lateJump && isPlaying;
  const miniStalled = (stalled || loads || signal.shown) && !audioErr;
  // Short, so it fits both lines it can land on without truncating — a
  // truncated instruction is not an instruction.
  // A rebuffer hold (B) plays on by itself, so it asks the listener to wait
  // instead. Kept short: at 390 px the line shows about 23 characters, and
  // "resumes by itself" was cut to "resumes b…" (the review of #814).
  // "press play", not the old "press play to retry": the play-source mark
  // (#677) took 20 px of the line, and the long form was cut at 640 px as well
  // as at 390 (218 px of text in a 211 px box, e2e:minibar, 2026-12-10).
  // An episode or a song goes on by itself too (`useSignalWait`), so it asks for nothing.
  const stallLine = signal.shown ? '⋯ waiting for signal'
    : liveHolding ? '⋯ buffering — wait'
    : isLive ? '⋯ buffering — press play' : '⋯ buffering';
  const miniNote = !miniStalled && soundNote && noteKey !== noteSaid ? soundNote.mini : undefined;
  const miniChapter = !miniStalled && !miniNote ? activeChapter?.title : undefined;
  // Below `sm:` the `N s behind` of <LiveEdge> folds into this line, the way
  // the buffering line does: at 390 px the row held `● LIVE 7 s behind
  // ⏭ GO LIVE` and the play/pause button covered the end of GO LIVE.
  const miniBehind = isLive && isPlaying ? liveBehindSec : 0;
  // The browser refused the start a refresh made by itself: say TAP TO RESUME.
  const resumeBlocked = isLive && !isPlaying && liveResumeBlocked === epKey(episode);
  const miniSecondary = miniStalled
    ? stallLine
    : miniNote ? miniNote
    : miniBehind > 0
      ? `${miniBehind} s behind live`
      : miniChapter || showLine(episode, podcast);

  // The element ran dry. If a live-stream reconnect is armed, this is the moment
  // its sentence becomes true, so paint it; otherwise there is nothing to add to
  // the plain buffering state.
  function noteLiveGap() {
    if (reconnectMsg.current) setAudioErr(reconnectMsg.current);
  }

  /**
   * Move to whatever plays next ON ITS OWN, and say which list moved: the
   * listen queue first (it is an explicit decision and owns its own items),
   * then a feed whose rows are tracks. `null` when nothing moved. ONE copy,
   * shared by a track ending and a dead track being skipped, so the two can
   * never disagree about which lists continue — see `onEnded` for why each
   * rule is what it is.
   */
  function advanceOnItsOwn(): 'queue' | 'tracks' | null {
    const via = stepOnItsOwn();
    // A next file the EARLY CHECK found gone (`useNextProbe`, ~30 s before the
    // end) is passed over HERE, before the element is handed it: on an iPhone
    // in the background its load error would end the page's audio, and the
    // track after it would sit at 0:00 under a page that believes it plays
    // (#555). Each step is the same step an ending takes — an Up Next item is
    // drained as `skipDeadTrack` drains one — and the store moves before the
    // source effect runs, so only the file that survives is ever loaded. The
    // bound is a backstop; a list only moves forward. Three cases stop the pass:
    // - a DOWNLOADED item plays from the phone whatever its host answers;
    // - a gone item with NOTHING after it stays for the element, whose error
    //   says why and drains an Up Next item there, once — stepping it here
    //   drained it and then, on the next pass, walked into whatever album was
    //   on screen (review of #545);
    // - a step that did not MOVE (the queue's last item answers by stopping).
    for (let i = 0; via && i < 100; i++) {
      const now = useApp.getState().current;
      if (!now || !isKnownGoneEpisode(now.episode)) break;
      if (downloadManager.localKeyFor(now.episode) !== null) break;
      if (!useApp.getState().peekNextOnEnd()) break;
      logPlayback('skip_dead', { via: 'probe', item: playbackItemId(now.episode) });
      const before = epKey(now.episode);
      if (!stepOnItsOwn()) break;
      const after = useApp.getState().current;
      if (!after || epKey(after.episode) === before) break;
    }
    return via;
  }

  /** One step of `advanceOnItsOwn`: the listen queue (and the shuffle inside
   *  it), then a feed whose rows are tracks. Reads the store, not the render's
   *  `current`, because it runs again on an item this render never saw. */
  function stepOnItsOwn(): 'queue' | 'tracks' | null {
    if (handlePlaybackEnded()) return 'queue';
    const now = useApp.getState().current;
    return now && playsAsTracks(now.podcast) && stepOnEnd() ? 'tracks' : null;
  }

  /**
   * What an item reaching its end does: on `ended`, and (`early`) from
   * `advanceBeforeEnd`, about a second before the end on a hidden iPhone page,
   * which can no longer start audio once the element has ended (#647). ONE
   * copy, so the two can never continue different lists or forget different
   * things. An early move that finds nothing to move to does nothing at all:
   * the item plays out, and its `ended` stops it here as before.
   */
  function moveOnFromEnd(early: boolean): void {
    if (pendingLocalSrc.current) { logPlayback('advance', { via: 'pending' }); return; }
    // The `ended` of a file an early move already left, before the source
    // effect swapped it: the store is on the next item, and stepping again
    // would skip it.
    if (!early && advancedEarly.current) { logPlayback('advance', { via: 'early.done' }); return; }
    const end = earlyEnd();
    if (end === 'kept') return;
    forgetRestoreBaseline();
    // Before anything moves: the song that ended earns its amount per track, and what the item
    // owes goes out. The early move says it below, once it moved.
    const ended = current;
    const endedAt = (isVideoRef.current ? video.current : audio.current)?.currentTime ?? 0;
    if (ended && !early) settlePlayedOut(ended, endedAt);
    // In the player for the clip maker only: its end moves no list on and deletes no download.
    if (current && makerHolds(useApp.getState(), current.episode)) {
      if (early) return;
      logPlayback('advance', { via: 'maker' });
      setPlaying(false);
      return;
    }
    // A playlist-maker PREVIEW is one song: stop here, never advance.
    if (current && useApp.getState().previewKey === epKey(current.episode)) {
      if (early) return;
      logPlayback('advance', { via: 'preview' });
      setPlaying(false);
      return;
    }
    // The file ended INSIDE a clip: its end is past the end of the file, as one from a note on
    // Nostr can be. That is the clip's end, so nothing is stepped to and nothing is deleted.
    const clip = useApp.getState().clip;
    if (clip && current && clipHolds(clip, current.episode)) {
      if (early) return;
      logPlayback('advance', { via: 'clip' });
      // A start past the end lands ON the end when the file is loaded already (`useClipStop` has the other way).
      const el = isVideoRef.current ? video.current : audio.current;
      useApp.getState().setClip({ ...clip, ended: true, past: !!el && clip.startSec >= el.duration });
      setPlaying(false);
      return;
    }
    if (end === 'done' && current && !playsAsTracks(current.podcast) && storage.deleteAfterPlay.get()) {
      const key = downloadManager.deletableAfterPlay(current.episode);
      if (key) void downloadManager.remove(key);
    }
    // `advanceOnItsOwn` is these two steps — the queue, then a feed of
    // tracks — and `skipDeadTrack` moves on through the same one, so a
    // dead file and an ended one continue the same lists.
    const before = useApp.getState().current?.episode;
    const via = advanceOnItsOwn();
    // Set only when the source effect WILL run (a new id or enclosure, its
    // deps): a step that answered without moving — a shuffle's last track
    // stops — must not leave this file's `timeupdate` and `ended` ignored.
    const after = useApp.getState().current?.episode;
    if (early && via && after && (after.id !== before?.id || after.enclosureUrl !== before?.enclosureUrl)) {
      advancedEarly.current = true;
      if (ended) settlePlayedOut(ended, endedAt);
    }
    if (via === 'queue') {
      logPlayback('advance', { via: 'queue', early: early || undefined, playing: useApp.getState().isPlaying });
      return;
    }
    if (via === 'tracks') {
      logPlayback('advance', { via: 'tracks', early: early || undefined });
      return;
    }
    if (early) return;
    logPlayback('advance', { via: 'none' });
    // Nothing plays next, so the fullscreen player is a screen over a
    // finished episode: collapse it to the mini-bar, which still carries
    // BOOST. Only here — an advance above keeps it open on the next item.
    setPlaying(false);
    setPlayerExpanded(false);
  }

  /**
   * An `ended` far before the end of the file (./player/false-end) ends nothing: no step, no
   * payment, no delete, and the place stays. The source loads again there, a download from the
   * network this once: its bytes may be what the phone could not read. `kept` = it was one;
   * `doubt` = two sources stop here, so the list moves on, but no download is deleted for it.
   */
  function earlyEnd(): 'done' | 'kept' | 'doubt' {
    const el = isVideoRef.current ? video.current : audio.current;
    if (!el || !current || isLiveRef.current || !endsEarly(el, current.episode.duration)) return 'done';
    const at = el.currentTime;
    const now = { key: epKey(current.episode), at, heard: heardBefore(el) };
    const step = earlyEndStep(earlyEndAt.current, now);
    logPlayback('end.early', { el: isVideoRef.current ? 'v' : 'a', at: Math.floor(at), len: Math.floor(lengthOf(el)), feed: Math.floor(current.episode.duration ?? 0), heard: Math.floor(now.heard), do: step });
    earlyEndAt.current = step === 'again' ? now : null;
    if (step === 'real') { acceptEnd(el); return 'doubt'; }
    lastTick.current = Math.floor(at);
    setPosition(at);
    if (step === 'again') {
      if (localSrcRef.current && el.src === localSrcRef.current && navigator.onLine) streamOnce.current = epKey(current.episode);
      setReloadNonce((n) => n + 1);
    } else sayLost(`Playback stopped at ${fmt(at)}, before the end. Press play to try again.`);
    return 'kept';
  }

  /** `advanceBeforeEnd` for the audio element now. The cheap half first, so the
   *  store's next-item walk runs only in the last second of a hidden track. */
  function earlyMoveDue(el: HTMLMediaElement): boolean {
    const state = {
      hidden: document.visibilityState === 'hidden',
      ios: isLikelyIOS(),
      paused: el.paused,
      done: advancedEarly.current,
      currentTime: el.currentTime,
      duration: el.duration,
      playbackRate: el.playbackRate,
    };
    if (!advanceBeforeEnd({ ...state, hasNext: true })) return false;
    const s = useApp.getState();
    const now = s.current;
    if (!now || s.previewKey === epKey(now.episode) || clipHolds(s.clip, now.episode) || makerHolds(s, now.episode)) return false;
    const next = s.peekNextOnEnd();
    // The source effect re-runs on a new id or enclosure. A "next" that is the
    // same file (a one-track list on repeat) would leave this one playing to an
    // `ended` that the guard above then ignores.
    const moves = !!next
      && (next.episode.id !== now.episode.id || next.episode.enclosureUrl !== now.episode.enclosureUrl);
    return advanceBeforeEnd({ ...state, hasNext: moves });
  }

  /**
   * A file that is GONE does not stop a list that plays on its own.
   *
   * Reported from Chad's iPhone on 2026-11-13: a favorites shuffle reached
   * Herbivore's "Winds of Change", whose audio and cover answer HTTP 410 at
   * RSS Blue while the feed and Podcast Index still list them. Error 4, the
   * message, and nothing more played until he came back to the app. A V4V
   * album with a deleted track is common, and an album, a musicL playlist and
   * Up Next all stopped there the same way.
   *
   * Chad's rule (2026-11-13): *"I'd rather have the app continue to play and
   * not stop when it hits a dead item."* So EVERY dead item is passed over when
   * a list continues after it — one the list advanced onto, one the listener
   * tapped, any number in a row. A list is finite and this only moves forward,
   * so it cannot loop. (The first build skipped only items the player reached
   * by itself, and stopped on the third dead one in a row.)
   *
   * Only error 4 — the source was refused: gone, or a format the browser cannot
   * play. And never offline: the files are not dead then, only out of reach,
   * the browsers report that as error 4 too, and the place in the list is
   * worth more than a run to its end. **And only once OUR server has answered
   * about the file** (`probeFile`, asked by `useSignalWait`): a captive portal or
   * Wi-Fi with no internet keeps `navigator.onLine` true while every file
   * fails fast, and the skip drained a whole Up Next queue (review of #545).
   * A file the early check already found gone skips at once.
   */
  function deadSkipAllowed(code: number | undefined): boolean {
    if (code !== 4 || isHlsRef.current) return false;
    const item = useApp.getState().current;
    if (!item || item.episode.liveStatus || makerHolds(useApp.getState(), item.episode)) return false;
    // An extra video that is dead says nothing about the episode's own file.
    if (isVideoRef.current && !mainFileIsVideo(item.episode)) return false;
    // The step starts the next item, and a pause must stay a pause.
    if (!useApp.getState().isPlaying) return false;
    return !(typeof navigator !== 'undefined' && navigator.onLine === false);
  }

  /** Move past `item` now; true when the player MOVED. */
  function skipDeadTrack(item: { episode: Episode }): boolean {
    const via = advanceOnItsOwn();
    // MOVED, not merely "a list answered": the listen queue's last item (and a
    // list's last track) answers by stopping on the dead item, and that must
    // still say why nothing plays.
    const now = useApp.getState().current;
    const moved = !!via && !!now && epKey(now.episode) !== epKey(item.episode);
    logPlayback('skip_dead', { via: via ?? 'none', moved });
    return moved;
  }

  function onMediaError(code: number | undefined) {
    // A downloaded file stored as PARTS that the element refused: stream the
    // episode instead, once (`localFailedKey`). Parked inside the error event
    // for the reason the HLS hand-off below gives. Before the dead-item skip:
    // a refused LOCAL file says nothing about the host's file. A video item does so from
    // any store: its two files make `fileIsDead` ask for "the next one", and with a `blob:`
    // in the element that was never the file it named (review of #1034: silence, no message).
    const el = isVideoRef.current ? video.current : audio.current;
    if (
      el && localSrcRef.current && el.src === localSrcRef.current
      && localFailedKey.current !== epKey(episode) && (downloadManager.storedAsParts(episode) || mainFileIsVideo(episode))
    ) {
      localFailedKey.current = epKey(episode);
      logPlayback('src.localfail', { el: isVideoRef.current ? 'v' : 'a', err: code ?? 0, item: playbackItemId(episode) });
      el.removeAttribute('src');
      el.load();
      setAudioErr(null);
      setReloadNonce((n) => n + 1);
      return;
    }
    // A native-HLS refusal is not the end of the road — retry the same url
    // through hls.js first. `hls.current` is null exactly when the native branch
    // owns the element, and the url guard makes this fire once, so a genuinely
    // dead playlist still reaches the message below on the second pass. See
    // `nativeHlsFailedUrl`. The url the element was given: the <video>'s when
    // it plays (an HLS alternate is not the enclosure), else the enclosure.
    const url = videoUrl ?? episode.enclosureUrl;
    if (isHlsRef.current && !hls.current && url && nativeHlsFailedUrl.current !== url) {
      nativeHlsFailedUrl.current = url;
      // PARK THE REFUSING ELEMENT NOW, inside its own `error` event — the
      // source effect would do it a moment later, and that moment is the bug.
      // The spec fires `error` and THEN rejects the element's pending `play()`
      // promises with `NotSupportedError`, and `pauseIfStillCurrent` reads that
      // as "this item cannot play" and pauses the store: the hand-off below put
      // the url on hls.js, which buffered it into a <video> nothing ever
      // started (readyState 4, paused, ▶ on the bar). Measured 2026-12-05 on a
      // Stream Road broadcast Chrome refused natively — "I clicked on them,
      // nothing happened". An element with no `src` is the "no longer holds
      // the source it was called on" case `pauseIfStillCurrent` already
      // ignores, for BOTH pending calls (the source effect's and the play
      // effect's). `e2e:nativehls`.
      const refused = isVideoRef.current ? video.current : audio.current;
      if (refused) {
        refused.removeAttribute('src');
        refused.load();
      }
      setAudioErr(null);
      setReloadNonce((n) => n + 1);
      return;
    }
    // A picture that lost the network, over sound that is on the device: no wait at all.
    if (soundOnDevice() && (code === 2 || code === 4)) { toDownload(code); return; }
    // A file this tab already knows is gone needs no question. Every other network
    // error or refusal goes to `useSignalWait`, which asks OUR server before it calls
    // the file dead: no answer means no signal, and the item waits for it.
    // On a paused player the message that is there stays, and nothing moves.
    const failed = videoUrl ?? audioHolds.current?.url ?? soundUrl ?? episode.enclosureUrl;
    const held = isKnownGoneFile(failed) ? 'mine' : signal.onError(code);
    if (held === 'wait') setAudioErr(null);
    if (held === 'mine') fileIsDead(code, failed);
  }

  /** The picture plays, and the item's sound is a download. */
  function soundOnDevice(): boolean {
    // The copy of an item whose main file is no video is always its sound.
    return isVideoRef.current && (mainFileIsVideo(episode) ? downloadManager.holdsSound(episode) : !!downloadManager.localKeyFor(episode));
  }

  /** From the picture to the sound, at the same place; the switch then says Audio. */
  function toSound(why: string, code?: number) {
    logPlayback('video.sound', { why, err: code });
    setAudioErr(null);
    useApp.getState().playAsSound(why === 'shorter' ? undefined : itemVideo?.source);
  }

  /** …to the download, because the picture did not load. Said, or the press looks broken. */
  function toDownload(code?: number) {
    sayNoPicture(episode);
    toSound('signal', code);
  }

  /** The file is the fault, not the signal: move past it, or say so. `url` is that file. */
  function fileIsDead(code: number | undefined, url: string) {
    // An item that starts with its picture never asked for it: before it is called dead,
    // its SOUND is tried, its audio file first (`soundUrl`). The <audio> answers for itself,
    // by the rules below. Not when our server says that no file of it is left.
    if (isVideoRef.current && mainFileIsVideo(episode) && !isKnownGoneEpisode(episode)) {
      // The switch goes with it: a press on it could only come back here, with no word.
      if (videoUrl) useApp.getState().markSoundOnly(videoUrl);
      toSound('error', code ?? 0);
      return;
    }
    // An extra video that came with the item: nobody pressed Video now, so the sound goes on.
    if (isVideoRef.current && videoUrl && videoUrl !== episode.enclosureUrl && cameWithPicture.current.yes) {
      sayNoPicture(episode);
      toSound('error', code ?? 0);
      return;
    }
    // The audio file of a video item: the next sound is tried, and at the end the video's
    // own (`episodeSound`). The effect on `soundUrl` loads it, and only over a file that the
    // <audio> was given from the network: without that, nothing would load.
    if (!isVideoRef.current && mainFileIsVideo(episode) && url !== episode.enclosureUrl && audioHolds.current?.url === url) {
      logPlayback('sound.next', { err: code ?? 0 });
      setAudioErr(null);
      useApp.getState().markFileGone(url);
      return;
    }
    if (deadSkipAllowed(code)) {
      const item = useApp.getState().current!;
      // The element refused the file while the network reaches us, so it is dead for this
      // tab whatever the host's status was — a 403, a format this browser cannot play.
      // Into `goneFiles`, so a later ⏮ walks PAST it: without this, ⏮ from the track
      // after it landed on it again, and the skip carried the listener forward to where
      // they pressed from (review of the merged #541/#545/#547).
      useApp.getState().markFileGone(item.episode.enclosureUrl);
      if (skipDeadTrack(item)) { setAudioErr(null); return; }
    }
    showMediaError(code);
  }

  /**
   * The wait for the signal is over and there is none. A list goes on with its next item
   * when that one is DOWNLOADED: music is better than silence, and it needs no signal.
   * The item that waited stays in Up Next, below the last downloaded one (`stepKeeping`). Never out of a clip or a
   * preview, which are one item by definition. Else the player stops here, at its
   * place, and one press on Play goes on.
   */
  function signalGaveUp(answered: boolean) {
    if (soundOnDevice()) { toDownload(); return; }
    const s = useApp.getState();
    const next = s.clip || s.clipMaker || s.previewKey ? null : s.peekNextOnEnd();
    if (next && downloadManager.localKeyFor(next.episode) && s.stepKeeping((e) => !!downloadManager.localKeyFor(e))) {
      logPlayback('advance', { via: 'signal' });
      return;
    }
    setAudioErr(`${answered ? `Couldn't load this ${mediaNoun()}` : 'No signal'}. Press play to try again.`);
    setPlaying(false);
  }

  /** What the playing item is called to a listener. */
  function mediaNoun(): string {
    return isHlsRef.current ? 'stream'
      : isVideoRef.current ? 'video'
      : isMusicItem(useApp.getState().current) ? 'track'
      : 'episode';
  }

  function showMediaError(code: number | undefined) {
    // WORDS FOR A LISTENER, NOT A DEVELOPER (Chad, 2026-11-15: "they just need
    // to know that it's an issue with what's trying to be played and not the
    // app"). It read "audio format not supported or URL unreachable" over a
    // song whose host had deleted the file — true, and no help. The noun names
    // WHAT failed, so the fault reads as the item's; the element's error code is
    // already in the playback log (`err=`) for a bug report. Fired by the <video> too, so the noun
    // follows the medium.
    const what = mediaNoun();
    const What = what[0].toUpperCase() + what.slice(1);
    setAudioErr(
      code === 4 ? `${What} not found.`
      : code === 2 ? `Couldn't load this ${what}.`
      : `This ${what} can't be played.`,
    );
    setPlaying(false);
  }

  /**
   * ONE `timeupdate` FOR BOTH ELEMENTS. An item whose main file is a video plays on the
   * <video> by default, and that handler had none of the guards below.
   */
  function onMediaTime(el: HTMLMediaElement): void {
    // ONLY THE ELEMENT THAT PLAYS NOW MAY SAY WHERE THE ITEM IS. The other one, emptied by
    // a hand-over, reports 0 once: written to the store, that moved the per-song streaming
    // (`streamTick`) out of its song and back, and the song could be paid twice
    // (review of #1030). A <video> with no metadata has no place either.
    if (el !== (isVideoRef.current ? video.current : audio.current)) return;
    if (isVideoRef.current && el.readyState === 0) return;
    // The previous episode, still playing while a download resolves.
    if (pendingLocalSrc.current) return;
    // The previous item, still playing after an early move: see
    // `advancedEarly`. Its position must not land on the next item.
    if (advancedEarly.current) return;
    const t = el.currentTime;
    if (placeWaits()) return;
    // It played on past a false end: that one is over, and a later one there is a first one.
    if (earlyEndAt.current && t > earlyEndAt.current.at + EARLY_SEC) earlyEndAt.current = null;
    // An element that loads again after a lost signal is not at its place yet.
    if (signal.onTime(el)) return;
    // PUT IT BACK. A large jump BACKWARDS that no control asked for is
    // the element having lost its buffer — see `lastGoodPos`. The same
    // numbers just after a seek are the listener's instruction, which
    // `seekedRecently` is what tells them apart; one timestamp answers
    // that for the writer and for here, so the two cannot disagree. Not for HLS on the
    // <video>, whose window hls.js moves.
    if (
      !(isVideoRef.current && isHlsUrl(videoUrl))
      && lastGoodPos.current - t > RESTORE_JUMP_SEC
      && restoreTries.current < RESTORE_MAX_TRIES
      && !seekedRecently()
    ) {
      restoreTries.current += 1;
      el.currentTime = lastGoodPos.current;
      return;
    }
    // A hidden iPhone page moves on before the end, while it can still
    // start audio (`advanceBeforeEnd`, #647). It returns at once: this
    // file's time is not the next item's. An extra video does not move on at all.
    if ((!isVideoRef.current || mainFileIsVideo(episode) || hiddenPlays.current === itemKey) && earlyMoveDue(el)) { moveOnFromEnd(true); return; }
    if (t > 0) lastGoodPos.current = t;
    syncMusicHold(t);
    const tick = Math.floor(t);
    if (tick !== lastTick.current) {
      lastTick.current = tick;
      setPosition(t);
      sampleHeadroom(el);
      sampleLiveLag(el);
    }
  }

  /**
   * The mini-bar's cover: the tile of an item that plays as sound, and what stands over
   * the <video> until it has a picture.
   *
   * `nowPlayingArt` picks the record a live Split Kit show is playing, then the track a
   * <podcast:valueTimeSplit> redirects to, then the active chapter's artwork (Podcasting
   * 2.0 chapters `img`), falling back to the episode cover on a missing/broken image. The
   * downloaded cover is LAST — see `nowPlayingCover` above.
   *
   * THIS USED TO BE A HAND-ROLLED <img> ON THE RAW URL, and the two faults it had are both
   * the reason <PodcastCover> exists. It paid the feed's full-size file for a 48px tile:
   * measured on Mutton, Mead & Music, one chapter's animated cover is 4,472,805 bytes
   * against 5,502 proxied at w=160, on the connection the audio is streaming over. And its
   * ladder ended on a broken-image glyph where this one ends on the initial tile.
   *
   * `w={160}` is the smallest allowlisted width and the right one: 48 CSS px at a phone's
   * 3x device pixel ratio is 144. It is also why the big cover in <FullscreenPlayer> asks
   * for `preferOriginal` — the proxy takes frame one, so the animation the artist
   * published belongs on the surface that paints it 400px across, not behind a thumbnail.
   */
  const miniCover = (className: string) => (nowArt || episode.image || nowPlayingCover) ? (
    <PodcastCover
      image={nowArt || episode.image}
      artwork={episode.image}
      localSrc={nowPlayingCover}
      title={podcast.title}
      seed={podcast.id?.toString()}
      // Nothing about a 48px thumbnail is worth a frame of audio.
      lowPriority
      // Nor a 10 MB original, when the proxy cannot shrink the track's art.
      smallFirst
      w={160}
      // The tile changes IN PLACE on every track, so it holds the old picture until the
      // new one has loaded. Without it ⏭ left it empty for ~170 ms in WebKit — the flicker
      // reported from beta while shuffling (e2e:coverhold section 2).
      hold
      className={className}
    />
  ) : null;

  return (
    <>
      {/* Said once to a screen reader: the visible line replaces the show's title. */}
      <span role="status" className="sr-only">{signal.shown ? 'Waiting for signal' : soundNote?.full ?? ''}</span>
      {/* The single <video> instance — rendered once, displayed via an OutPortal
          in either the mini-bar or the fullscreen art pane. */}
      {videoNode && (
        <InPortal node={videoNode}>
          <video
            ref={video}
            playsInline
            // A file's bars (a picture that is not 16:9) are the cover's canvas, not black.
            className={`w-full h-full object-contain ${isVideo && !isHlsUrl(videoUrl) ? '' : 'bg-black'}`}
            onTimeUpdate={(e) => { notePicture(e.currentTarget); onMediaTime(e.currentTarget); }}
            // A SEEK MADE ON CONTROLS THAT ARE NOT THIS PAGE'S (the iPhone's own full screen,
            // picture-in-picture) is the listener's, as one on our seek bar is: without this
            // the lost-buffer restore put a drag back of more than 2 minutes forward again. A
            // lost buffer brings no `seeking`.
            onSeeking={(e) => {
              const el = e.currentTarget;
              if (!isVideoRef.current || pendingLocalSrc.current || !hasOwnButtons(el)) return;
              markDeliberateSeek();
              lastGoodPos.current = el.currentTime;
              restoreTries.current = 0;
            }}
            onSeeked={(e) => { if (!isVideoRef.current || pendingLocalSrc.current) return; notePicture(e.currentTarget); syncMusicHold(e.currentTarget.currentTime); }}
            onLoadedData={(e) => notePicture(e.currentTarget)}
            // A video alternateEnclosure has a finite duration (unlike a live HLS
            // stream, whose duration is Infinity) — feed the seek bar. Guard on
            // isFinite so a live stream doesn't set a bogus duration.
            onLoadedMetadata={(e) => {
              if (!isVideoRef.current) return; // it loads behind the sound
              const d = e.currentTarget.duration;
              // Paused, so the seek still waits for ▶, but this extra video ends before the
              // place: the bar would show the video's end as the place.
              // A clip's times are of this very file, so its last second is a place in it.
              if ((startSeekV.current?.target() ?? 0) > d - (inVideoClip ? 0 : END_SEC) && !mainFileIsVideo(episode)) { toSound('shorter'); return; }
              if (isFinite(d)) setDuration(d);
              setAudioErr(null);
            }}
            // The picture can arrive after the sound: a track that starts late.
            onResize={(e) => notePicture(e.currentTarget)}
            // An item whose MAIN file is a video ends as every item does: the album, the
            // queue or the shuffle goes on. So does an extra video that came with the item;
            // after a trailer, the sound. One that the listener switched on in this play
            // just stops (docs/ui.md, "The listen queue"). Live HLS never fires this.
            onEnded={() => {
              if (!isVideoRef.current) return;
              // The end of the file in a clip is the clip's end (`moveOnFromEnd`).
              if (inVideoClip) { moveOnFromEnd(false); return; }
              // …but one that plays on, hidden, is there as the sound of its list.
              const came = cameWithPicture.current.yes;
              // With no length in the feed nothing says that this was all of it. The sound's own
              // end then moves the list on, and only that end deletes a download.
              if (came && !mainFileIsVideo(episode) && !episode.duration) { toSound('shorter'); return; }
              if (came && isTrailer(episode, video.current)) { toSound('shorter'); return; }
              if (came || mainFileIsVideo(episode) || hiddenPlays.current === itemKey) { moveOnFromEnd(false); return; }
              if (earlyEnd() === 'kept') return;
              forgetRestoreBaseline();
              if (current) settlePlayedOut(current, video.current?.currentTime ?? 0, !isTrailer(episode, video.current));
              setPlaying(false); setPlayerExpanded(false);
            }}
            // THIS IS WHERE A LIVE-STREAM RECONNECT BECOMES VISIBLE, and the
            // ordinary rebuffer must stay distinguishable from it. `stalled`
            // alone is the mini-bar's "⋯ buffering — press play"; only
            // a reconnect that is actually armed has a sentence parked in
            // `reconnectMsg`, so a normal buffer dip still says nothing about
            // the stream being unreachable.
            // B: a live stream on hls.js that ran dry holds for its rebuffer
            // goal (`maybeHoldLive`); `waiting` only, because `stalled` is a
            // claim about the fetch, not the buffer.
            onWaiting={(e) => { if (!isVideoRef.current) return; if (noteStarvation(e.currentTarget)) noteLiveGap(); maybeHoldLive(e.currentTarget); }}
            onStalled={(e) => { if (!isVideoRef.current) return; if (noteStarvation(e.currentTarget)) noteLiveGap(); }}
            onProgress={(e) => { signal.onBytes(e.currentTarget); if (isVideoRef.current) sampleHeadroom(e.currentTarget); }}
            onPlaying={(e) => { if (!isVideoRef.current) return; gaveSound.current.add(e.currentTarget); notePicture(e.currentTarget); setStalled(false); sampleHeadroom(e.currentTarget); anchorLiveClock(e.currentTarget); deepenNativeLiveStart(e.currentTarget); useApp.getState().clearAutoResume(); }}
            onError={(e) => { if (isVideoRef.current) onMediaError(e.currentTarget.error?.code); }}
          />
          {/* Its last picture, from the hide until it plays again (`useLastPicture`). */}
          <canvas ref={stillCanvas} aria-hidden className={`absolute inset-0 w-full h-full object-contain ${showsStill ? '' : 'hidden'}`} />
        </InPortal>
      )}

      {/* A video clip's page, or the clip maker, has the picture (`<ClipPicture>`). Out of
          sight until a frame is there: the box has the art under it. */}
      {videoNode && pictureBox && createPortal(
        <div className={`absolute inset-0 bg-black ${coverOverVideo ? 'opacity-0' : ''}`} data-picture-cover={coverOverVideo ? '' : undefined}>
          <OutPortal node={videoNode} />
        </div>,
        pictureBox,
      )}

      {/* The bar is NOT a `role="button"`, and it used to be. ARIA makes a
          button's children presentational and its `aria-label` the name of the
          whole subtree, so a screen reader could present the bar as ONE button
          named "Open fullscreen player" — with the seek input, the transport and
          BOOST inside it unreachable. The keyboard/screen-reader way in is the
          real <button> on the episode title below, a SIBLING of those controls
          (docs/ui.md: "a real <button> with the other control as its SIBLING,
          never a role="button" on the row"). The bar keeps its `onClick` as a
          pointer-only hit area, like <ModalShell>'s backdrop; the inner controls
          all `stopPropagation`. */}
      {/* `bottom` is the tab bar's full height (`--dock-b`, globals.css), not
          0, and there is no `pb-[env(safe-area-inset-bottom)]` here any more:
          <TabBar> is the one element that pays the inset, and this sits on top
          of it. Both read the same variable so a change to the bar's height
          moves this with it.

          `--kb-inset` is the other half of the same rule, and it is TWO
          corrections in one number: both halves of the dock hide behind the
          on-screen keyboard together, or the mini-bar is left floating over the
          composer with the tab bar gone from under it — and both come back down
          together when iOS leaves the visual viewport scrolled past the layout
          one. See lib/keyboard-inset.ts — <TabBar> publishes it. */}
      {/* `data-mini-player` is how the e2e scripts find this bar (`MINI_BAR` in
          scripts/cdp.mjs). They used `aria-label="Open fullscreen player"`, which
          left with the `role="button"` above, and five scripts went red with it. */}
      <div
        data-mini-player
        className="fixed left-0 right-0 z-30 bg-ink/95 backdrop-blur border-t border-bolt/40 cursor-pointer"
        style={{ bottom: 'var(--dock-b)', transform: 'translateY(var(--kb-inset, 0px))' }}
        onClick={() => setPlayerExpanded(true)}
      >
        <audio
          ref={audio}
          onTimeUpdate={(e) => onMediaTime(e.currentTarget)}
          onSeeked={(e) => {
            // The previous episode, as in `onTimeUpdate` above.
            if (!isVideoRef.current && !pendingLocalSrc.current) syncMusicHold(e.currentTarget.currentTime);
          }}
          onLoadedMetadata={(e) => { if (isVideoRef.current) return; setDuration(e.currentTarget.duration); setAudioErr(null); }}
          // **`playsAsTracks`, not `isMusicMedium` — an ALBUM is not the only
          // thing whose rows are tracks.** `isMusicMedium` is `music` alone, so
          // a `musicL` PLAYLIST stopped dead at the end of every track: the one
          // surface in the app whose entire purpose is to play one song after
          // another was the one that would not. `playsAsTracks` is the gate the
          // rest of the app already uses for exactly this question, and its own
          // documentation names auto-advance as one of the behaviours it
          // decides. The two had simply drifted.
          //
          // The RETURN VALUE is the other half. `playNext` no-ops at the end of
          // the queue, so `isPlaying` stayed true over an element that had
          // stopped and the transport drew ❚❚ over silence — true of albums
          // since before playlists existed. Ask whether it moved.
          //
          // **The listen queue is asked FIRST**, because it is an explicit
          // decision and outranks both the medium test and a show's display
          // order. It answers false — changing nothing — unless the item that
          // just ended is in it, which is what leaves the two lines below on
          // exactly the states they ran on before. It is also what makes a
          // queued TALK show advance, which `playsAsTracks` would refuse: that
          // gate decides whether a FEED plays as tracks, and a queue is not a
          // feed.
          //
          // DELETE AFTER PLAYING (`storage.deleteAfterPlay`, off by default) runs
          // here, BEFORE `handlePlaybackEnded` moves `current` on, and only here:
          // `ended` is the one signal that the episode was heard to the end. A
          // skip out of the outro does not count — the safe direction, since a
          // wrong delete costs the listener the data they downloaded to save.
          // Podcast episodes only: an album is downloaded to be played again.
          // The RECORD decides that (`deletableAfterPlay`), because a row
          // played from /downloads carries a show rebuilt with no medium.
          // The element keeps its blob URL until the next source revokes it, so
          // a replay of this one still plays (measured in Chromium; see
          // docs/downloads.md for what is not yet measured on iOS).
          //
          // Each branch writes its decision to the playback log: "the next
          // item did not play" needs to tell an advance that never happened
          // from one the browser refused.
          onEnded={() => { if (!isVideoRef.current) moveOnFromEnd(false); }}
          // `waiting` fires the moment playback runs dry; `stalled` when the
          // browser has had no data for a while. Neither is an error and neither
          // pauses anything — they only make the starved state SAYABLE, and arm
          // the resume path so pressing play re-sources instead of doing nothing.
          // `playing` is the all-clear, which is why recovery needs no timer.
          //
          // They are also the only signals still arriving once playback has run
          // dry — `sampleHeadroom` rides on `timeupdate`, which a wedged element
          // stops firing — which is why the art gate is wired to them at all.
          // But NEITHER EVENT IS EVIDENCE ON ITS OWN: `stalled` describes the
          // fetch, not the buffer, and WebKit raises it with readyState 4 and
          // half an hour of audio in hand. `noteStarvation` measures instead of
          // assuming; see its own note.
          onWaiting={(e) => { if (!isVideoRef.current) noteStarvation(e.currentTarget); }}
          onStalled={(e) => { if (!isVideoRef.current) noteStarvation(e.currentTarget); }}
          // The two ways back in that don't need audio to be advancing.
          // `progress` fires as bytes land, including while paused — it is the
          // only sample a stopped-but-downloading element produces at all.
          // `playing` is the all-clear after a stall, and sampling it there
          // means resuming with a warm buffer restores the art in the same tick
          // rather than blanking it for another 20 s of `timeupdate`s.
          onProgress={(e) => { signal.onBytes(e.currentTarget); if (!isVideoRef.current) sampleHeadroom(e.currentTarget); }}
          onPlaying={(e) => { gaveSound.current.add(e.currentTarget); if (!isVideoRef.current) { setStalled(false); sampleHeadroom(e.currentTarget); anchorLiveClock(e.currentTarget); deepenNativeLiveStart(e.currentTarget); useApp.getState().clearAutoResume(); } }}
          onError={(e) => { if (!isVideoRef.current) onMediaError(e.currentTarget.error?.code); }}
        />
        {/* Tighter padding and gap below sm:. At 390px the row has 358px to
            divide and every px of it is contested — art, title, seek bar and
            controls. gap-4 twice plus px-4 spent 64px of that on nothing. */}
        <div className="max-w-7xl mx-auto px-safe [--px-floor:0.75rem] sm:[--px-floor:1rem] py-3 flex items-center gap-3 sm:gap-4">
          {(isVideo || showsVideo) && !pictureBox && (
            // The node stays in the page while it plays, also under the cover and also
            // with no picture (`none`): a browser pauses an element that is taken out.
            <div className={showsVideo
              ? `relative w-12 h-12 flex-shrink-0 overflow-hidden border border-bone/20 ${coverOverVideo || !isHlsUrl(videoUrl) ? 'bg-bone/5' : 'bg-black'}`
              : 'absolute w-px h-px overflow-hidden opacity-0 pointer-events-none'}
            >
              {videoNode && !(playerExpanded && showsVideo) && <div className={`w-full h-full ${coverOverVideo ? 'opacity-0' : ''}`}><OutPortal node={videoNode} /></div>}
              {showsVideo && coverOverVideo && <div className="absolute inset-0">{miniCover('w-full h-full')}</div>}
            </div>
          )}
          {(!showsVideo || pictureBox) && miniCover('w-12 h-12 border border-bone/20 flex-shrink-0')}
          <div className="min-w-0 flex-1">
            {/* `-my-1 py-1` grows the target past 24px (WCAG 2.5.8) without
                moving the row: the margin gives back what the padding takes. */}
            <button
              ref={miniTitleRef}
              type="button"
              className="block w-full -my-1 py-1 text-left text-sm font-display leading-tight truncate"
              aria-label={`Open fullscreen player: ${episode.title}`}
              onClick={(e) => { e.stopPropagation(); setPlayerExpanded(true); }}
            >
              {episode.title}
            </button>
            {/* The streaming indicator rides on the show line, NOT the controls
                cluster — that side is already tight on mobile. It's shrink-0
                (~40px) so the already-truncating title just truncates slightly
                earlier; nothing else moves. <StreamPulse> subscribes to the
                engine itself, so this stays off <Player>'s render path. */}
            <div className="flex items-center gap-2 text-[11px] min-w-0">
              {/* Where the bytes come from (#669) LEADS the line, so it sits in
                  one place whatever the title's length, and the slot is held
                  while the answer is pending. */}
              {playSourceKind !== undefined && <PlaySource kind={playSourceKind} variant="mini" />}
              <span className={`truncate sm:hidden ${miniChapter ? 'text-bolt/90' : 'text-muted'}`}>
                {miniSecondary}
              </span>
              {/* From `sm:` the chapter keeps its own line below the seek row,
                  so this line's ladder is only stall → show title. */}
              <span className="hidden sm:inline text-muted truncate">
                {miniStalled ? stallLine : miniNote ?? showLine(episode, podcast)}
              </span>
              {/* A note has this line for a while. On a phone the count gives it its room: beside
                  1,000 sats or more the last words were cut. A failure is never hidden. */}
              <StreamPulse roomForNote={!!miniNote} />
            </div>
            {/* The error is the one line the user actually needs to read when
                playback dies — wrap it (break-words), never truncate it. */}
            {audioErr && (
              <div className="text-[11px] text-nostr mt-1 break-words">⚠ {audioErr}</div>
            )}
            {/* Buffering is NOT an error — muted, not nostr — but it has to be
                said. A starved element keeps `paused === false`, so the transport
                shows ❚❚ over silence and the only honest reading of the screen is
                "this app is broken". Naming it also makes the fix discoverable:
                the resume path re-sources a stalled element, so "press play"
                is real advice rather than a shrug. */}
            {/* Deliberately does NOT name a cause. Starvation by the feed's own
                artwork is the case that prompted this, but the gate above now
                handles that one, so a stall that still reaches the user is a
                plain slow network — and guessing at a cause we've already
                mitigated would be a confident lie. Say what is true and what to
                do about it. It is said on the secondary line above, at every
                width (`stallLine`): a line of its own here moved the whole bar
                on every track change. */}
            {isLive ? (
              <LiveEdge variant="mini" className="mt-1" behindSec={miniBehind} onGoLive={goLive} onResume={resumeBlocked ? () => setPlaying(true) : undefined} />
            ) : (
              <>
                <div className="flex items-center gap-2 mt-1" onClick={(e) => e.stopPropagation()}>
                  <span className="text-[11px] text-muted tabular-nums">{fmt(positionSec)}</span>
                  <div className="relative flex-1 flex items-center">
                    <ChapterTicks chapters={chapters} duration={duration} />
                    <ChapterHoverTip chapters={chapters} duration={duration} />
                    <input
                      type="range"
                      className="seek block w-full relative"
                      min={0}
                      max={duration || 0}
                      value={positionSec}
                      onChange={(e) => seekMedia(Number(e.target.value))}
                      // The scrub control of a podcast player announced as
                      // "slider, 412" without these — a name, and the value in
                      // the clock form the sighted user reads beside it.
                      aria-label="Seek"
                      aria-valuetext={fmt(positionSec)}
                    />
                  </div>
                  <span className="text-[11px] text-muted tabular-nums">{fmt(duration)}</span>
                </div>
                {/* Same fold: below `sm:` the chapter is named on the one
                    secondary line above, without the time range that does not
                    fit beside it. */}
                <ChapterLabel
                  chapter={activeChapter}
                  end={activeChapterEnd}
                  className="hidden sm:block text-[11px] leading-[15px] mt-0.5"
                />
              </>
            )}
          </div>
          <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            {/* Compact enough for the mini-bar on desktop; hidden on the cramped
                mobile mini-bar (the fullscreen player carries the toggle there).
                BOTH LEFT OF THE TRANSPORT, so neither can move play/pause. This
                cluster is anchored to the bar's right edge, so a control that
                appears to the RIGHT of ⏮ ▶ ⏭ slides them left: the switch
                arrives 1-2 s into playback for an episode Podcast Index built
                (its feed is read then), and it slid play/pause 197px left at
                1440, measured. PiP appears on 📺 Video the same way. Chad,
                2026-11-26: "layout: b" — play/pause stays in a fixed place. */}
            {/* Mute (and from lg: the volume slider) — LEFT of the transport
                for the reason above. Not below sm:, where the bar has no room
                and the phone has volume keys; the fullscreen player's live rows
                carry the mute there. */}
            <VolumeControl className="hidden sm:inline-flex" />
            <VideoToggle className="hidden sm:inline-flex" />
            {pipOk && (
              <button
                onClick={requestPip}
                // It loads behind the sound: a muted picture, on its way to its place.
                disabled={!!warmUrl || stillForSound}
                className="btn-ghost px-2 disabled:opacity-40 disabled:cursor-not-allowed"
                title="Picture-in-Picture"
                aria-label="Picture-in-Picture"
              >
                <PipIcon />
              </button>
            )}
            <TransportControls
              playOnly={isLive}
              prev={chapterNav?.prev}
              next={chapterNav?.next}
              sidesOnDesktopOnly
              // No live gate needed here: `playOnly` already collapses the whole
              // cluster to play/pause on a live stream, before skip is reached.
              onSkip={skipBy}
            />
            {/* Speed from lg: only, where the bar has the width (docs/ui.md,
                "Playback speed"). A live item and a music item are always 1×, so
                no control. */}
            {!isLive && !musicItem && <SpeedButton variant="chip" className="hidden lg:inline-flex" />}
            {/* Collapses to a 44px icon square below sm:, the same trade the
                track rows make — the word cost 104px of a 358px row and the
                bolt already says "boost" everywhere else in this app. The
                aria-label is REQUIRED, not decorative: `title` is not an
                accessible name, so without it the mobile button is unlabelled.

                A CLOSED BOOST OPENS THE PLAYER, which says why in words
                (`boostClosedLine`). This bar has no room for a sentence and a
                phone never shows the title, so a disabled bolt here said
                nothing, and a tap on it did nothing (Chad, 2026-12-07). Only a
                read still in flight stays disabled: it answers within seconds.
                `openBoost` is never reached without a payee: the modal would
                only say so, with SEND off. */}
            {!isFeedlessStation(episode) && <button
              onClick={boostShut ? () => setPlayerExpanded(true) : openBoost}
              disabled={!hasValue && !boostShut}
              data-boost-shut={boostShut ? boost.reason : undefined}
              className={`btn-bolt btn-compact flex-shrink-0 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 disabled:opacity-40 disabled:cursor-not-allowed ${boostShut ? 'opacity-40' : ''}`}
              title={boostButtonTitle(boost, 'Episode')}
              aria-label={boostButtonTitle(boost, 'Episode')}
            >
              <BoltIcon />
              <span className="hidden sm:inline">BOOST</span>
            </button>}
          </div>
        </div>
      </div>

      <FullscreenPlayer
        open={playerExpanded}
        duration={duration}
        fileSec={fileSec}
        onSeek={seekMedia}
        onSkip={skipBy}
        videoNode={pictureBox ? null : videoNode}
        videoRef={video}
        isVideo={showsVideo}
        coverOverVideo={coverOverVideo}
        pictureLoads={!!warmUrl || stillForSound}
        audioErr={audioErr}
        waiting={signal.shown}
        loading={loads}
        soundNote={soundNote?.full}
        // Not "ONLINE" beside "waiting for signal": the mark keeps its place, empty.
        playSource={signal.shown ? null : playSourceKind ?? null}
        liveBehindSec={isPlaying ? liveBehindSec : 0}
        onGoLive={goLive}
        artOk={artUsable}
        splitArt={splitArt}
        chapterImage={chapterImage}
        splits={splits}
        splitsRead={splitsRead}
        pipAvailable={stagePipOk}
        onPip={requestPip}
        chapters={chapters}
        chaptersLoading={chaptersLoading}
        transcriptCues={transcriptCues}
        transcriptLoading={transcriptLoading}
        transcriptActiveIdx={transcriptActiveIdx}
        hasTranscriptUrl={!!transcriptSrc.url}
        songLyrics={
          lyricUrl
            ? { cues: lyricCues, loading: lyricLoading, activeIdx: lyricActiveIdx, title: lyricSplit?.title }
            : null
        }
        onClose={closePlayer}
        onBoost={openBoost}
        returnFocusRef={miniTitleRef}
      />

      {clipMaker && (
        <ClipSheet
          key={clipMaker.mark.id}
          bookmark={clipMaker.mark}
          episode={episode}
          podcast={podcast}
          duration={fileSec}
          picture={showsVideo}
          audioErr={audioErr}
          waiting={signal.shown}
          cues={transcriptCues}
          onSeek={seekMedia}
          onSkip={skipBy}
          onClose={closeClipMaker}
        />
      )}

      {boostTarget && (
        <BoostModal
          episode={boostTarget.episode}
          podcast={boostTarget.podcast}
          positionSec={boostTarget.positionSec}
          onClose={() => setBoostFor(null)}
        />
      )}
    </>
  );
}
