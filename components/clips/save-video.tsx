'use client';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { clipFileWords, makeClipFile } from '@/lib/clip-video/clip-file';
import { LOOKS, MAKE_MAX_SEC, type LookId } from '@/lib/clip-video/looks';
import type { MadeClip, MakeProblem } from '@/lib/clip-video/make';
import { clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { fmtBytes } from '@/lib/format';
import { PostVideo } from './post-video';
import { useClipNostr } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';

// SAVE VIDEO on the clip page: the clip as an MP4 that this device makes by itself, to save, to
// share or to post to Nostr. docs/ui.md, "Clips".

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

const fileName = (title: string) => `${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'clip'}.mp4`;

type Made = { clip: MadeClip; src: string; file: File; look: LookId };

/** `url` is the file that the clip's times belong to, as the page plays it. `shown`: the panel is open. */
export function SaveVideo({ clip, url, shown }: { clip: StoredClip; url: string; shown: boolean }) {
  const { video } = clip.snapshot;
  // A sound clip has no picture of its own, so it has one look and nothing to choose.
  const looks = video ? LOOKS : LOOKS.filter((l) => l.soundOnly);
  const [look, setLook] = useState<LookId>(video ? 'vertical' : 'sound');
  const [part, setPart] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [made, setMade] = useState<Made | null>(null);
  const job = useRef<AbortController | null>(null);
  const result = useRef<HTMLElement | null>(null);
  /** Here and not in the panel: a post that runs keeps its answer when a new video is made. */
  const nostr = useClipNostr();
  /** The post of the made video runs: a new video would take it off the screen half-way. */
  const posting = !!nostr.busy;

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
  const { title, show } = clipFileWords(clip);
  const busy = part !== null;
  const step = useStepFocus(busy ? 'busy' : made ? 'made' : 'ready');
  /** Both are drawn into the picture, where no later check can read them. */
  const secret = textHoldsSecret(`${title} ${show}`);

  const make = async () => {
    const control = new AbortController();
    const { signal } = control;
    job.current = control;
    setMade(null);
    setMessage('');
    setPart(0);
    try {
      const out = await makeClipFile(clip, url, look, setPart, signal);
      if (signal.aborted) return;
      setMade({ clip: out, file: new File([out.blob], fileName(title), { type: 'video/mp4' }), src: URL.createObjectURL(out.blob), look });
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
    <section id="clip-save-video" className="card p-4 flex flex-col gap-4" aria-label="Save video" data-save-video>
      <p className="text-sm text-muted">
        Your device makes the video by itself. Nothing is uploaded unless you post it. Keep this page open while it works.
        {whole > MAKE_MAX_SEC && ` A video can be ${MAKE_MAX_SEC / 60} minutes long, so it has the first ${MAKE_MAX_SEC / 60} minutes of this ${clipTimeLabel(whole)} clip.`}
      </p>

      {looks.length > 1 && (
        <fieldset disabled={busy || posting} className="disabled:opacity-60">
          <div role="radiogroup" aria-label="Look" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {looks.map((l) => (
              <label key={l.id} className={`card p-3 cursor-pointer flex gap-3 items-start ${look === l.id ? 'border-bolt' : ''}`}>
                <input type="radio" name="look" value={l.id} checked={look === l.id} onChange={() => setLook(l.id)} className="mt-1" />
                <span className="min-w-0">
                  <span className="block font-bold">{l.name}</span>
                  <span className="block text-xs text-muted">{l.note}</span>
                </span>
              </label>
            ))}
          </div>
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
        <button ref={(el) => { if (!made) step.current = el; }} type="button" className="btn-bolt min-h-11 self-start disabled:opacity-40" disabled={secret || posting} onClick={() => void make()} data-save-make>
          {made ? 'MAKE IT AGAIN' : 'MAKE VIDEO'}
        </button>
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
              <button type="button" className="btn-bolt min-h-11" onClick={() => { void navigator.share({ files: [made.file] }).catch(() => {}); }}>
                SHARE OR SAVE
              </button>
            )}
            <a className="btn-ghost min-h-11" href={made.src} download={made.file.name}>DOWNLOAD</a>
          </div>
          {CLIP_EVENTS_ON && <PostVideo key={made.src} clip={clip} made={made.clip} look={made.look} nostr={nostr} />}
          <p className="text-xs text-muted" data-save-report>
            {LOOKS.find((l) => l.id === made.look)!.name}, {clipTimeLabel(seconds)}, {made.clip.width}×{made.clip.height}, {fmtBytes(made.clip.blob.size)}. Made in {made.clip.tookSec.toFixed(1)} s,
            with {fmtBytes(made.clip.readBytes) ?? '0 B'} from the podcast host.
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
