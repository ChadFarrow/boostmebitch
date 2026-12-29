'use client';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { CLIP_LINK_ORIGIN } from '@/lib/clip-links';
import { artCandidates, httpUrl } from '@/lib/util';
import { LOOKS, MAKE_MAX_SEC, videoDataUse, type LookId, type Picture } from '@/lib/clip-video/looks';
import type { MadeClip, MakeProblem } from '@/lib/clip-video/make';
import { clipTimeLabel, clipTitleShows, type StoredClip } from '@/lib/community/clip-rules';
import { clipNoteFrom, plainLine } from '@/lib/nostr/clip-event';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { fmtBytes } from '@/lib/format';
import { PostVideo } from './post-video';
import { useStepFocus } from './use-step-focus';

// SAVE VIDEO on the clip page and in the "Clip saved" window: the clip as an MP4 that this device
// makes by itself, to save, to share or to post to Nostr. docs/ui.md, "Clips".

const PROBLEMS: Record<MakeProblem, string> = {
  'no-codecs': 'This browser cannot make videos. Update the browser or the phone, then try again.',
  'no-h264': 'This device cannot make a video of this size. Try another browser or device.',
  // A host that refuses the browser (CORS) and a lost connection look the same to a page.
  host: 'The podcast host did not send the file. Some hosts do not let a browser read their files. Check the connection, then try again.',
  'no-video': 'This file has no picture.',
  'no-sound': 'This file has no sound.',
  'past-end': 'The episode ends before this clip. Its file changed since the clip was made.',
  format: 'This kind of file cannot be made into a video here.',
  secret: 'The names on the video hold a secret key or a wallet connection, so no video was made.',
  cancelled: 'Stopped.',
};

/** `var(--font-display)` as the family names a canvas can use, loaded. */
async function canvasFont(name: string): Promise<string> {
  const family = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'sans-serif';
  await Promise.all([500, 700].map((w) => document.fonts.load(`${w} 40px ${family}`))).catch(() => {});
  return family;
}

/**
 * The cover, from the first address that loads: the small copies that the page shows already, then
 * the podcast host's own. With none of them a plain dark square, because the clip is the sound.
 */
async function loadCover(clip: StoredClip): Promise<Picture> {
  for (const src of artCandidates(clip.snapshot.episodeArt, clip.snapshot.showArt, 640, { smallFirst: true })) {
    const img = new Image();
    // Without this the canvas is tainted, and no frame can be read back from it.
    img.crossOrigin = 'anonymous';
    img.src = src;
    const loaded = await img.decode().then(() => img.naturalWidth > 0, () => false);
    if (loaded) return { image: img, w: img.naturalWidth, h: img.naturalHeight };
  }
  const plain = document.createElement('canvas');
  plain.width = plain.height = 64;
  const ctx = plain.getContext('2d')!;
  ctx.fillStyle = '#2a2430';
  ctx.fillRect(0, 0, 64, 64);
  return { image: plain, w: 64, h: 64 };
}

/** STOP answers at once, also while the library, a font or the cover still loads. */
function orStop<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject({ problem: 'cancelled' satisfies MakeProblem });
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

const fileName = (title: string) => `${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'clip'}.mp4`;

/** A video that would be lost now: it is being made, or it is made and nobody saved or shared it. */
export type VideoHeld = 'making' | 'made' | null;

type Made = MadeClip & { src: string; file: File; look: string };

/** The button that opens the panel, and that shows that it is open. */
export function SaveVideoButton({ open, panelId, onClick }: { open: boolean; panelId: string; onClick: () => void }) {
  return (
    <button type="button" className={`btn-ghost min-h-11 ${open ? 'border-bolt text-bolt' : ''}`} aria-expanded={open} aria-controls={panelId} onClick={onClick} data-clip-save-video>
      SAVE VIDEO <span aria-hidden="true" className="ml-1">{open ? '▴' : '▾'}</span>
    </button>
  );
}

/** About how much a video reads from the podcast host. The size is the host's own answer to a HEAD,
 *  because a feed's `length` is often wrong. Null when the host does not tell it to a page. */
function useDataUse(url: string, seconds: number, fileSec: number | null | undefined, ask: boolean): number | null {
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => {
    const file = ask && fileSec ? httpUrl(url) : null;
    if (!file) return;
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 8000);
    // https, as `make.ts` reads it.
    fetch(location.protocol === 'https:' ? file.replace(/^http:/, 'https:') : file, { method: 'HEAD', signal: control.signal })
      .then((r) => { if (r.ok) setBytes(videoDataUse(Number(r.headers.get('content-length')), fileSec, seconds)); })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
    return () => control.abort();
  }, [url, seconds, fileSec, ask]);
  return bytes;
}

/**
 * `url` is the file that the clip's times belong to, as the page plays it. `shown`: the panel is open.
 * `inWindow`: it stands in the "Clip saved" window, which has its own line for Nostr and no bars over it.
 */
export function SaveVideo({ clip, url, shown, panelId, inWindow = false, onHeld }: {
  clip: StoredClip; url: string; shown: boolean; panelId: string; inWindow?: boolean; onHeld?: (held: VideoHeld) => void;
}) {
  const { episodeTitle, showTitle, video } = clip.snapshot;
  // A sound clip has no picture of its own, so it has one look and nothing to choose.
  const looks = video ? LOOKS : LOOKS.filter((l) => l.soundOnly);
  const [look, setLook] = useState<LookId>(video ? 'vertical' : 'sound');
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

  /** The made video is silent when nobody can see it, and when the player starts. */
  const playing = useApp((s) => s.isPlaying);
  const player = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { if (!shown || playing) player.current?.pause(); }, [shown, playing]);

  const whole = clip.endSec - clip.startSec;
  const seconds = Math.min(whole, MAKE_MAX_SEC);
  /** The clip's maker can be anybody. */
  const title = plainLine(clipTitleShows(clip.title) ? clip.title : episodeTitle);
  const show = [showTitle, episodeTitle].filter(Boolean).join(' · ');
  const busy = part !== null;
  const [taken, setTaken] = useState(false);
  const held: VideoHeld = busy ? 'making' : made && !taken ? 'made' : null;
  useEffect(() => {
    if (!held || !onHeld) return;
    onHeld(held);
    return () => onHeld(null);
  }, [held, onHeld]);
  const panel = useRef<HTMLElement | null>(null);
  // On a phone the panel opens under the player and the dock, so a press looked like no answer
  // (Chad, 2026-12-29: "Save video doesn't seem to work").
  useEffect(() => {
    if (!shown) return;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'nearest' });
  }, [shown]);
  const dataUse = useDataUse(url, seconds, clip.durationSec, shown && !!video);
  const step = useStepFocus(busy ? 'busy' : made ? 'made' : 'ready');
  /** Both are drawn into the picture, where no later check can read them. */
  const secret = textHoldsSecret(`${title} ${show}`);

  const make = async () => {
    const control = new AbortController();
    const { signal } = control;
    job.current = control;
    setMade(null);
    setTaken(false);
    setMessage('');
    setPart(0);
    try {
      const [{ makeClipVideo }, displayFont, monoFont, cover] = await orStop(Promise.all([
        import('@/lib/clip-video/make'),
        canvasFont('--font-display'),
        canvasFont('--font-mono'),
        look === 'sound' ? loadCover(clip) : undefined,
      ]), signal);
      const out = await makeClipVideo({
        url,
        startSec: clip.startSec,
        endSec: clip.startSec + seconds,
        look,
        cover,
        words: { title, show, site: new URL(CLIP_LINK_ORIGIN).host.replace(/^www\./, ''), displayFont, monoFont },
        onProgress: (p) => { if (!signal.aborted) setPart(p); },
        signal,
      });
      if (signal.aborted) return;
      const file = new File([out.blob], fileName(title), { type: 'video/mp4' });
      setMade({ ...out, file, src: URL.createObjectURL(out.blob), look: LOOKS.find((l) => l.id === look)!.name });
    } catch (e) {
      const problem = (e as { problem?: MakeProblem }).problem;
      if (problem !== 'cancelled') console.warn('[clip-video] not made', e);
      setMessage(!problem ? 'No video was made. Check the connection and try again, or try another browser.'
        : problem === 'no-h264' && looks.length > 1 ? 'This device cannot make a video of this size. Try another look.' : PROBLEMS[problem]);
    } finally {
      setPart(null);
    }
  };

  const canShare = !!made && typeof navigator.canShare === 'function' && navigator.canShare({ files: [made.file] });
  const pct = Math.round((part ?? 0) * 100);

  return (
    <section
      ref={panel}
      id={panelId}
      tabIndex={-1}
      // The header over it, and the player bar on the dock under it.
      style={inWindow ? undefined : { scrollMarginTop: '5rem', scrollMarginBottom: 'calc(var(--dock-b) + 6rem)' }}
      className="card p-4 flex flex-col gap-4 focus-visible:outline-none"
      aria-label="Save video"
      data-save-video
    >
      <p className="text-sm text-muted">
        Your device makes the video. {inWindow ? 'Nothing is uploaded.' : 'Nothing is uploaded unless you post it.'} Keep this page open.
        {whole > MAKE_MAX_SEC && ` A video can be ${MAKE_MAX_SEC / 60} minutes long, so it has the first ${MAKE_MAX_SEC / 60} minutes of this ${clipTimeLabel(whole)} clip.`}
      </p>

      {looks.length > 1 && (
        <fieldset disabled={busy || posting} className="disabled:opacity-60">
          <div role="radiogroup" aria-label="Look" className="grid grid-cols-2 gap-2">
            {looks.map((l) => (
              <label key={l.id} className={`relative card p-2 sm:p-3 min-h-11 cursor-pointer flex gap-2 sm:gap-3 items-center sm:items-start ${look === l.id ? 'border-bolt' : ''}`}>
                <input type="radio" name="look" value={l.id} checked={look === l.id} onChange={() => setLook(l.id)} className="shrink-0 sm:mt-1" />
                <span className="min-w-0">
                  <span className="block text-sm sm:text-base font-bold">{l.name}</span>
                  <span className="block sr-only sm:not-sr-only text-xs text-muted">{l.note}</span>
                </span>
              </label>
            ))}
          </div>
          {/* A phone has the note of the chosen look only, so MAKE VIDEO is on the screen too. Two lines
              high for each of them, so that the button stays where it is. */}
          <p aria-hidden="true" className="sm:hidden mt-2 min-h-8 text-xs text-muted" data-look-note>{looks.find((l) => l.id === look)!.note}</p>
        </fieldset>
      )}
      {secret && <p className="text-sm text-stop" role="alert">{PROBLEMS.secret}</p>}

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
        <div className="flex items-center gap-3">
          <button ref={(el) => { if (!made) step.current = el; }} type="button" className="btn-bolt min-h-11 shrink-0 disabled:opacity-40" disabled={secret || posting} onClick={() => void make()} data-save-make>
            {made ? 'MAKE IT AGAIN' : 'MAKE VIDEO'}
          </button>
          {/* Beside the button: it comes a moment later, and must not move it. A look with the sound
              only reads much less, and how much nobody knows before. */}
          {dataUse && look !== 'sound' && <p className="text-xs text-muted" data-save-data>Uses about {fmtBytes(dataUse)} of data.</p>}
        </div>
      )}
      {/* Always in the page, or a screen reader can miss its first words. The margin closes the gap. */}
      <p role="status" className="text-sm empty:-mt-4" data-save-message>{message}</p>

      {made && (
        <section ref={(el) => { result.current = el; if (el) step.current = el; }} tabIndex={-1} className="flex flex-col gap-3 scroll-mt-20" data-save-result aria-label="Your video">
          <video
            ref={player}
            src={made.src}
            controls
            playsInline
            className="max-h-[70dvh] max-w-full self-start rounded bg-black"
            // The player's own sound stops first: two sounds at once would hide a fault.
            onPlay={() => { const s = useApp.getState(); if (s.isPlaying) s.togglePlay(); }}
          />
          <div className="flex flex-wrap gap-2">
            {canShare && (
              <button type="button" className="btn-bolt min-h-11" onClick={() => { void navigator.share({ files: [made.file] }).then(() => setTaken(true), () => {}); }}>
                SHARE OR SAVE
              </button>
            )}
            <a className="btn-ghost min-h-11" href={made.src} download={made.file.name} onClick={() => setTaken(true)}>DOWNLOAD</a>
          </div>
          {!inWindow && <PostVideo key={made.src} made={made} seconds={seconds} title={title} from={clipNoteFrom(showTitle, episodeTitle)} guids={clip} onBusy={setPosting} />}
          <p className="text-xs text-muted" data-save-report>
            {made.look}, {clipTimeLabel(seconds)}, {made.width}×{made.height}, {fmtBytes(made.blob.size)}. Made in {made.tookSec.toFixed(1)} s,
            with {fmtBytes(made.readBytes) ?? '0 B'} from the podcast host.
          </p>
        </section>
      )}
      <p className="text-xs text-muted">
        Made with <a className="underline" href="https://github.com/Vanilagy/mediabunny" target="_blank" rel="noopener noreferrer">Mediabunny</a> (MPL 2.0).
        Its sound encoder holds <a className="underline" href="https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder" target="_blank" rel="noopener noreferrer">FFmpeg</a> (LGPL 2.1).
      </p>
    </section>
  );
}
