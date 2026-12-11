'use client';
import { useApp } from '@/lib/store';
import { backgroundPausesVideo, canPlayNativeHlsAudio, isHlsUrl, pickVideoAlternate } from '@/lib/util';
import { liveHlsPrefersHlsJs } from '@/lib/live-start';
import type { Episode } from '@/lib/types';

/**
 * Whether this browser plays a live HLS enclosure through hls.js on the
 * `<video>` although it has an HLS player of its own: desktop Chromium
 * (`liveHlsPrefersHlsJs`, lib/live-start.ts). `<Player>` routes by it
 * (`hlsJsFirst`) and the switch hides by it, so the two cannot disagree: the
 * `<audio>` route is never taken there, so 🎧 Audio and 📺 Video would play the
 * same thing and a press would only reload the stream (the review of #817).
 */
export function hlsJsFirstHere(): boolean {
  return typeof navigator !== 'undefined'
    && liveHlsPrefersHlsJs(navigator.userAgent, backgroundPausesVideo(), typeof MediaSource !== 'undefined');
}

/**
 * Whether `<VideoToggle>` renders for this episode. A surface that must make
 * ROOM for it (the fullscreen cover, docs/ui.md) asks this, so the two cannot
 * disagree about when the switch is on screen.
 */
export function videoToggleShows(episode: Episode | null | undefined): boolean {
  if (!episode) return false;
  if (isHlsUrl(episode.enclosureUrl)) return canPlayNativeHlsAudio() && !hlsJsFirstHere();
  return !!pickVideoAlternate(episode);
}

// Segmented Audio | Video control, shown when the current item carries a video
// <podcast:alternateEnclosure>, or is an HLS live stream on a browser that
// plays HLS on the <audio> (Safari — see `canPlayNativeHlsAudio`) and does not
// take hls.js first (desktop Chromium does: `hlsJsFirstHere`). Store-driven
// (videoMode), so every surface renders the same state and stays in sync.
// Defaults to Audio (videoMode starts false and resets on every play), which
// for a live stream is what keeps it playing with the screen off. Elsewhere an
// HLS stream can only play on the <video>, so there is nothing to toggle.
// Switching preserves the current playback position (<Player> re-sources the
// media element and seeks back to positionSec); a live stream rejoins at the
// live edge.
//
// The caller owns the `display` utility via className (e.g. `inline-flex`, or
// `hidden sm:inline-flex` to drop it on a cramped mobile mini-bar) — the base
// class sets no display so those don't collide.
export function VideoToggle({ className = 'inline-flex' }: { className?: string }) {
  const current = useApp((s) => s.current);
  const videoMode = useApp((s) => s.videoMode);
  const setVideoMode = useApp((s) => s.setVideoMode);

  if (!current || !videoToggleShows(current.episode)) return null;

  const seg = (on: boolean) =>
    `px-3 py-1.5 text-xs font-semibold uppercase tracking-widest rounded-full transition ${
      on ? 'bg-bolt text-on-bolt shadow-sm' : 'text-bone/70 hover:text-bone'
    }`;

  return (
    <div
      role="group"
      data-video-toggle
      aria-label="Play audio or video"
      className={`items-center gap-0.5 p-0.5 rounded-full border border-bone/15 bg-bone/5 ${className}`}
    >
      <button
        type="button"
        onClick={() => setVideoMode(false)}
        className={seg(!videoMode)}
        aria-pressed={!videoMode}
      >
        🎧 Audio
      </button>
      <button
        type="button"
        onClick={() => setVideoMode(true)}
        className={seg(videoMode)}
        aria-pressed={videoMode}
      >
        📺 Video
      </button>
    </div>
  );
}
