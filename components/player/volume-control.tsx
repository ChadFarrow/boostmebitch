'use client';
import { useEffect, useState } from 'react';
import { useApp } from '@/lib/store';
import { SpeakerIcon } from '../icons';

/**
 * Whether this browser lets a page set a media element's volume. iOS does not
 * (every iPhone and iPad browser is WebKit): `volume` is read-only there and
 * always reads 1, so a slider would move and change nothing. `muted` works on
 * every platform, which is why the mute button is shown everywhere and the
 * slider only where this is true. Tested by writing and reading back, not by
 * user agent: an iPad asks for desktop sites and says "Macintosh".
 */
let volumeWritable: boolean | null = null;
export function canSetVolume(): boolean {
  if (typeof document === 'undefined') return false;
  if (volumeWritable === null) {
    try {
      const a = document.createElement('audio');
      a.volume = 0.5;
      volumeWritable = Math.abs(a.volume - 0.5) < 0.01;
    } catch {
      volumeWritable = false;
    }
  }
  return volumeWritable;
}

/**
 * Mute, and on a wide screen a volume slider beside it (Chad, 2026-12-05, on a
 * live stream that looped one 10-second ad: "Can we add a mute button … I just
 * muted the tab"; then "on desktop we also add a volume slider").
 *
 * Store-driven (`muted`, `volume`), so every surface shows the same state and
 * `<Player>` applies it to both media elements. Mute is in memory only and
 * the volume is kept (`bmb:volume`): a reload never starts silent.
 *
 * - **The button keeps ONE accessible name, "Mute", and says its state with
 *   `aria-pressed`** — the toggle-button pattern, so a screen reader hears
 *   "Mute, toggle button, pressed". The visible state is the speaker with an ✕
 *   and the bolt colour. The `m` key does the same (`usePlayerHotkeys`).
 * - **The slider is a native range input**: arrows, Page Up/Down, Home and End
 *   come with it, and `aria-valuetext` reads "40%" or "Muted". It shows from
 *   `lg:` only, and only where `canSetVolume()`. It needs a mounted check,
 *   because the server cannot know, and a first paint that differs from the
 *   server's is a hydration error.
 * - **Dragging it to 0 mutes and keeps the last volume**, so the button brings
 *   back what was playing rather than a silent 0%. Moving it up unmutes.
 * - **Clicks stop here**: the mini-bar is a hit area that opens the fullscreen
 *   player, and a mute that also opened it would be two actions for one press.
 */
export function VolumeControl({
  variant = 'bar',
  className = 'inline-flex',
}: {
  /** `bar`: a `.btn-ghost` square, for the mini-bar and the live action row.
   *  It stretches to the group's height, so a `self-stretch` group matches
   *  the BOOST and SHARE beside it (the fullscreen live row).
   *  `mini`: the 24px `.btn-mini` shape, for a row that must not grow. */
  variant?: 'bar' | 'mini';
  className?: string;
}) {
  const muted = useApp((s) => s.muted);
  const setMuted = useApp((s) => s.setMuted);
  const volume = useApp((s) => s.volume);
  const setVolume = useApp((s) => s.setVolume);
  const [sliderOk, setSliderOk] = useState(false);
  useEffect(() => setSliderOk(canSetVolume()), []);

  const pct = Math.round(volume * 100);
  const button =
    variant === 'mini'
      ? 'btn-mini min-h-6 min-w-6 py-0 -my-0.5 px-1.5'
      : 'btn-ghost px-2 self-stretch';
  const on = muted ? 'text-bolt border-bolt/60' : '';

  return (
    <div
      role="group"
      aria-label="Sound"
      data-volume-control={variant}
      className={`items-center gap-2 ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-mute
        className={`${button} ${on}`}
        aria-label="Mute"
        aria-pressed={muted}
        title={muted ? 'Unmute (M)' : 'Mute (M)'}
        onClick={() => setMuted(!muted)}
      >
        <SpeakerIcon muted={muted} />
      </button>
      {sliderOk && (
        <input
          type="range"
          data-volume
          min={0}
          max={100}
          step={5}
          value={muted ? 0 : pct}
          aria-label="Volume"
          aria-valuetext={muted ? 'Muted' : `${pct}%`}
          title={muted ? 'Volume: muted' : `Volume: ${pct}%`}
          className="hidden lg:block w-20 h-6 accent-bolt cursor-pointer"
          onChange={(e) => {
            const v = Number(e.currentTarget.value) / 100;
            if (v <= 0) {
              setMuted(true);
              return;
            }
            setVolume(v);
            if (muted) setMuted(false);
          }}
        />
      )}
    </div>
  );
}
