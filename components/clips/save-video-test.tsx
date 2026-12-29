'use client';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { CLIP_LINK_ORIGIN } from '@/lib/clip-links';
import { getErrorMessage } from '@/lib/util';
import { LOOKS, type LookId, type Picture } from '@/lib/clip-video/looks';
import type { MadeClip, MakeProblem } from '@/lib/clip-video/make';
import { clipNoteFrom } from '@/lib/nostr/clip-event';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { fmt } from '@/lib/format';
import { PostVideo } from './post-video';
import { useStepFocus } from './use-step-focus';

// The screen of `/clips/save-test` (app/clips/save-test/page.tsx says what it is for). One
// fixed episode, so every phone does the same work and the times can be compared.

const SOURCE = {
  show: 'Homegrown Hits',
  episode: 'Episode 164',
  url: 'https://feed.homegrownhits.xyz/assets/episodes/mp4/HoHoHH26.mp4',
  cover: 'https://feed.homegrownhits.xyz/assets/images/episode-54.JPG',
  durationSec: 9786,
  guids: { feedGuid: 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f', itemGuid: 'b9f7f045-8d74-40d9-9a01-6816fa78067c' },
};
const LENGTHS = [10, 30, 60, 120];

const PROBLEMS: Record<MakeProblem, string> = {
  'no-codecs': 'This browser cannot make videos. Update the browser or the phone, then try again.',
  'no-h264': 'This device cannot make a video of this size.',
  host: 'The podcast host did not send the file. Check the connection, then try again.',
  'no-video': 'This file has no picture.',
  'no-sound': 'This file has no sound.',
  'past-end': 'The episode ends before this time. Type an earlier start time.',
  cancelled: 'Stopped.',
};

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

/** `1:02:03`, `62:03` or `3723` as seconds; NaN when it is none of them. */
function readTime(text: string): number {
  const parts = text.trim().split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return NaN;
  return parts.reduce((sum, p) => sum * 60 + Number(p), 0);
}

/** `var(--font-display)` as the family names a canvas can use, loaded. */
async function canvasFont(name: string): Promise<string> {
  const family = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'sans-serif';
  await Promise.all([500, 700].map((w) => document.fonts.load(`${w} 40px ${family}`))).catch(() => {});
  return family;
}

async function loadCover(url: string): Promise<Picture> {
  const img = new Image();
  // Without this the canvas is tainted, and no frame can be read back from it.
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode().catch(() => { throw new Error('the cover picture did not load. Check the connection, then try again.'); });
  return { image: img, w: img.naturalWidth, h: img.naturalHeight };
}

type Made = MadeClip & { src: string; file: File; look: string; seconds: number; title: string };

export function SaveVideoTest() {
  const [look, setLook] = useState<LookId>('vertical');
  const [start, setStart] = useState('1:00:00');
  const [length, setLength] = useState(10);
  const [title, setTitle] = useState('Ho Ho Homegrown Hits');
  const [part, setPart] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [made, setMade] = useState<Made | null>(null);
  const job = useRef<AbortController | null>(null);
  const result = useRef<HTMLElement | null>(null);
  /** The post of the made video runs: a new video would take it off the screen half-way. */
  const [posting, setPosting] = useState(false);

  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => {
    if (!made) return;
    // On a phone the result is under the dock, so a finished video looked like no answer.
    result.current?.scrollIntoView({ block: 'start' });
    return () => URL.revokeObjectURL(made.src);
  }, [made]);

  const startSec = readTime(start);
  const startOk = startSec >= 0 && startSec + length <= SOURCE.durationSec;
  const busy = part !== null;
  const step = useStepFocus(busy ? 'busy' : made ? 'made' : 'ready');
  /** The title is drawn into the picture, where no later check can read it. */
  const secret = textHoldsSecret(title);

  const make = async () => {
    const control = new AbortController();
    job.current = control;
    setMade(null);
    setMessage('');
    setPart(0);
    try {
      const { makeClipVideo } = await import('@/lib/clip-video/make');
      const [displayFont, monoFont, cover] = await Promise.all([
        canvasFont('--font-display'),
        canvasFont('--font-mono'),
        look === 'sound' ? loadCover(SOURCE.cover) : undefined,
      ]);
      const out = await makeClipVideo({
        url: SOURCE.url,
        startSec,
        endSec: startSec + length,
        look,
        cover,
        words: {
          title: title.trim() || SOURCE.episode,
          show: `${SOURCE.show} · ${SOURCE.episode}`,
          site: new URL(CLIP_LINK_ORIGIN).host.replace(/^www\./, ''),
          displayFont,
          monoFont,
        },
        onProgress: (p) => { if (!control.signal.aborted) setPart(p); },
        signal: control.signal,
      });
      if (control.signal.aborted) return;
      const file = new File([out.blob], `homegrown-hits-164-${look}.mp4`, { type: 'video/mp4' });
      setMade({ ...out, file, src: URL.createObjectURL(out.blob), look: LOOKS.find((l) => l.id === look)!.name, seconds: length, title: title.trim() });
    } catch (e) {
      const problem = (e as { problem?: MakeProblem }).problem;
      setMessage(problem ? PROBLEMS[problem] : `It did not work: ${getErrorMessage(e, 'unknown error')}`);
    } finally {
      setPart(null);
    }
  };

  const canShare = !!made && typeof navigator.canShare === 'function' && navigator.canShare({ files: [made.file] });
  const pct = Math.round((part ?? 0) * 100);

  return (
    <div className="flex flex-col gap-6" data-save-test>
      <div>
        <h1 className="headline text-3xl sm:text-4xl mb-1">save video test<span className="text-bolt">.</span></h1>
        <p className="text-sm text-muted">
          Your device makes this video by itself, from {SOURCE.show} {SOURCE.episode}. Nothing is
          uploaded unless you post it. Keep this page open while it works.
        </p>
      </div>

      <fieldset disabled={busy || posting} className="flex flex-col gap-5 disabled:opacity-60">
        <div role="radiogroup" aria-label="Look" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {LOOKS.map((l) => (
            <label key={l.id} className={`card p-3 cursor-pointer flex gap-3 items-start ${look === l.id ? 'border-bolt' : ''}`}>
              <input type="radio" name="look" value={l.id} checked={look === l.id} onChange={() => setLook(l.id)} className="mt-1" />
              <span className="min-w-0">
                <span className="block font-bold">{l.name}</span>
                <span className="block text-xs text-muted">{l.note}</span>
              </span>
            </label>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Title
          <input className="input" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {secret && <p className="text-sm text-stop" role="alert">The title holds a secret key or a wallet connection. Take it out.</p>}
        <div className="flex flex-wrap gap-4">
          <label className="flex flex-col gap-1 text-sm">
            Start time
            <input className="input w-32" value={start} onChange={(e) => setStart(e.target.value)} aria-invalid={!startOk} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Length
            <select className="input" value={length} onChange={(e) => setLength(Number(e.target.value))}>
              {LENGTHS.map((s) => <option key={s} value={s}>{s} seconds</option>)}
            </select>
          </label>
        </div>
        <p className="text-xs text-muted">The first 5 minutes of this video have no sound.</p>
        {!startOk && <p className="text-sm text-stop">For {length} seconds, type a start time from 0:00 to {fmt(SOURCE.durationSec - length)}.</p>}
      </fieldset>

      {busy ? (
        <div ref={(el) => { step.current = el; }} tabIndex={-1} role="group" aria-label="Making the video" className="flex flex-col gap-2">
          <div role="progressbar" aria-label="Making the video" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-3 rounded bg-line overflow-hidden">
            <div className="h-full bg-bolt" style={{ width: `${pct}%` }} />
          </div>
          <div className="flex items-center justify-between text-sm">
            <span>{pct ? `Making the video: ${pct}%` : 'Reading the episode…'}</span>
            <button type="button" className="btn-ghost min-h-11" onClick={() => job.current?.abort()}>STOP</button>
          </div>
        </div>
      ) : (
        <button ref={(el) => { if (!made) step.current = el; }} type="button" className="btn-bolt min-h-11 self-start disabled:opacity-40" disabled={!startOk || secret || posting} onClick={() => void make()} data-save-make>
          MAKE VIDEO
        </button>
      )}
      <p role="status" className="text-sm empty:hidden" data-save-message>{message}</p>

      {made && (
        <section ref={(el) => { result.current = el; if (el) step.current = el; }} tabIndex={-1} className="flex flex-col gap-3 scroll-mt-20" data-save-result aria-label="Your video">
          <video
            src={made.src}
            controls
            playsInline
            className="max-h-[70dvh] max-w-full self-start rounded bg-black"
            // The player's own sound stops first: two sounds at once would hide a fault.
            onPlay={() => { const s = useApp.getState(); if (s.isPlaying) s.togglePlay(); }}
          />
          <div className="flex flex-wrap gap-2">
            {canShare && (
              <button type="button" className="btn-bolt min-h-11" onClick={() => { void navigator.share({ files: [made.file] }).catch(() => {}); }}>
                SHARE OR SAVE
              </button>
            )}
            <a className="btn-ghost min-h-11" href={made.src} download={made.file.name}>DOWNLOAD</a>
          </div>
          <PostVideo key={made.src} made={made} seconds={made.seconds} title={made.title} from={clipNoteFrom(SOURCE.show, SOURCE.episode)} guids={SOURCE.guids} onBusy={setPosting} />
          <p className="text-xs text-muted" data-save-report>
            {made.look}, {made.seconds} s, {made.width}×{made.height}, {mb(made.blob.size)}. Made in {made.tookSec.toFixed(1)} s.
            Read {mb(made.readBytes)} from the podcast host. Sound: {made.wasmAac ? 'made by our own encoder' : 'made by the browser'}.
          </p>
        </section>
      )}
      <p className="text-xs text-muted">
        Made with <a className="underline" href="https://github.com/Vanilagy/mediabunny" target="_blank" rel="noopener noreferrer">Mediabunny</a> (MPL 2.0).
        Its sound encoder holds <a className="underline" href="https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder" target="_blank" rel="noopener noreferrer">FFmpeg</a> (LGPL 2.1).
      </p>
    </div>
  );
}
