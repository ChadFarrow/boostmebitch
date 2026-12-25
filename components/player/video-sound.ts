'use client';

import { downloadManager } from '@/lib/downloads/download-manager';
import { logPlayback, playbackItemId } from '@/lib/playback-log';
import { useApp, type MuteWhy } from '@/lib/store';
import { episodeVideo, isHlsUrl, mainFileIsVideo, soundBeside } from '@/lib/util';
import type { Episode } from '@/lib/types';
import { probeFile } from './use-next-probe';

const PLAYS = new Map<string, boolean>();
/** The browser's names for one kind of sound: a no counts only when it is a no to each.
 *  Firefox 157 says no to `mp4a.6B`, plays such a file, and says yes to `mp3` (measured
 *  2026-12-24). Apple's answer to `mp3` is not measured, so there (the only browsers with an
 *  `audioTracks` list) the name in the file alone counts: that one is a no. */
function names(kind: string): string[] {
  if (/^mp4a\.(6B|69|40\.34)$/.test(kind)) return 'audioTracks' in HTMLMediaElement.prototype ? [kind] : [kind, 'mp3'];
  return kind === 'flac' ? ['flac', 'fLaC'] : kind === 'opus' ? ['opus', 'Opus'] : [kind];
}

/** Does this browser say that it can NOT play this kind of sound in an MP4? Its own answer,
 *  never the name of the phone. A browser that says no to ordinary AAC too says nothing. */
function refuses(kind: string): boolean {
  if (!/^[a-z0-9-]{3,8}(\.[0-9A-Za-z]{1,3}){0,2}$/.test(kind)) return false;
  const says = (k: string) => {
    let can = PLAYS.get(k);
    if (can === undefined) {
      can = document.createElement('video').canPlayType(`video/mp4; codecs="avc1.64001f,${k}"`) !== '';
      if (PLAYS.size < 50) PLAYS.set(k, can);
    }
    return can;
  };
  return says('mp4a.40.2') && !names(kind).some(says);
}

/** An answer holds this long: a host can put another file at the same address. */
const HOLD_MS = 5 * 60_000;
const RETRY_MS = 30_000;
/** When each file may be asked about again. */
const nextAsk = new Map<string, number>();

/** The item's copy on the device is the VIDEO: its bytes may be older than the host's file. */
const hasVideoCopy = (ep: Episode) => !!downloadManager.localKeyFor(ep) && !downloadManager.holdsSound(ep);

/**
 * Finds out, before play, that this browser cannot play the sound of the item's video: our
 * server reads the kind of sound from the start of the file, and the browser says if it can
 * play that kind. Asked when an item is opened, becomes the current one, or is next, never for
 * the rows of a list. "Not known" changes nothing: `useSilentVideo` is the second way.
 */
export async function askVideoSound(episode: Episode): Promise<void> {
  const url = episodeVideo(episode)?.source;
  if (!url || !/^https?:\/\//i.test(url) || isHlsUrl(url) || episode.liveStatus === 'live' || episode.liveStatus === 'pending') return;
  if (hasVideoCopy(episode) || navigator.onLine === false || (nextAsk.get(url) ?? 0) > Date.now()) return;
  if (nextAsk.size > 300) nextAsk.clear();
  nextAsk.set(url, Date.now() + HOLD_MS);
  let sounds: unknown = null;
  try {
    const r = await fetch(`/api/video-sound?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) sounds = ((await r.json()) as { sounds?: unknown } | null)?.sounds;
  } catch { /* not known */ }
  if (!Array.isArray(sounds) || !sounds.every((k) => typeof k === 'string')) { nextAsk.set(url, Date.now() + RETRY_MS); return; }
  // The downloads may have been read only now.
  if (hasVideoCopy(episode)) return;
  // No sound track at all: only a browser that lists the tracks acts on that, as
  // `useSilentVideo` would after a second of picture.
  const why = !sounds.length ? ('audioTracks' in HTMLMediaElement.prototype ? 'none' as const : null)
    : sounds.every(refuses) ? 'kind' as const : null;
  const app = useApp.getState();
  if (!why) { app.clearNoSound(url); return; }
  logPlayback('video.mute', { item: playbackItemId(episode), kind: sounds.join('+') || 'none' });
  const beside = soundBeside(episode, app.goneFiles);
  app.markNoSound(url, !!beside, why);
  // A dead audio file is no way out: the picture comes back (`markFileGone`).
  if (beside && mainFileIsVideo(episode)) await probeFile(beside);
}

/**
 * A video whose sound does not play here. The words name the player that cannot play it, so
 * nobody takes it for a fault of the feed (Chad, 2026-12-24: "let them know that it's like an
 * Apple issue and not an issue with the feed"). Apple's name only where Apple's own player
 * runs, so not in Chrome on a Mac; the name decides these words and nothing else.
 */
export function muteNote(state: 'silent' | 'refused' | 'mute', why: MuteWhy | undefined, beside: boolean): { mini: string; full: string } {
  const apple = typeof navigator !== 'undefined' && /^Apple/.test(navigator.vendor);
  const what = why === 'none' ? 'This video has no sound' : `${apple ? 'Apple' : 'This browser'} can't play this video's sound`;
  return {
    mini: why === 'none' ? 'video has no sound' : !apple ? 'no video sound here' : state === 'mute' ? 'no sound on Apple' : 'no video sound on Apple',
    full: state === 'silent' ? `${what}. Playing the audio version.`
      : state === 'refused' ? `${what}, so the audio version stays on.`
      : beside ? `${what}. Tap Audio to listen.` : `${what}.`,
  };
}
