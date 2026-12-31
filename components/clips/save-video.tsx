'use client';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { httpUrl, isVideoFile } from '@/lib/util';
import { clipFileWords, isMade, makeClipFile } from '@/lib/clip-video/clip-file';
import { LOOKS, MAKE_MAX_SEC, looksOf, makePercent, tooLongForVideo, videoDataUse, type LookId, type MakeStep } from '@/lib/clip-video/looks';
import type { MadeClip, MakeProblem } from '@/lib/clip-video/make';
import { soundUseOf } from '@/lib/clip-video/ranges';
import { clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import { resolveEpisodeByGuid } from '@/lib/podcast-meta';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { fmtBytes } from '@/lib/format';
import { PostVideo } from './post-video';
import { useClipNostr, type ClipNostr } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';

// The clip as an MP4 that this device makes by itself: in the "Clip saved" window, on the clip page
// and on My clips. ONE ORDER IN ALL THREE (Chad, 2026-12-29: "You pick the kind you want and then send
// it to Nostr or save it"): the look, one press that makes the video, and then POST TO NOSTR, SHARE and
// DOWNLOAD of that same file. docs/ui.md, "Clips".

const PROBLEMS: Record<MakeProblem, string> = {
  'no-codecs': 'This browser cannot make videos. Update the browser or the phone, then try again.',
  'no-h264': 'This device cannot make a video of this size. Try another browser or device.',
  // A host that refuses the browser (CORS) and a lost connection look the same to a page.
  host: 'The podcast host did not send the file. Some hosts do not let a browser read their files. Check the connection, then try again.',
  lost: 'The connection to the podcast host was lost, so no video was made. Try again when the connection is good.',
  'no-parts': 'This podcast host sends the whole episode and not only the clip, which would use a lot of your data. So no video was made, and another try will not help.',
  'too-much': 'This took much more data than the clip needs, so it was stopped. No video was made. Another try can use as much data again.',
  'no-video': 'This file has no picture.',
  'no-sound': 'This file has no sound.',
  'past-end': 'The episode ends before this clip. Its file changed since the clip was made.',
  format: 'This kind of file cannot be made into a video here.',
  secret: 'The names on the video hold a secret key or a wallet connection, so no video was made.',
  cancelled: 'Stopped.',
};

/** The names are asked before the press, so a secret that the maker finds is in the words. */
const SECRET_WORDS = 'The words of the transcript hold a secret key or a wallet connection, so no video was made. Turn off “Show the words” to make it without them.';

/** Words were asked for, and the video has none. */
const NO_WORDS = {
  late: 'The transcript did not come, so this video has no words. MAKE IT AGAIN tries once more.',
  untimed: 'The transcript of this episode has no times, so this video has no words.',
};

/** Can its lines follow the sound? A web page or a plain text has no times, but some feeds call a subtitle file plain text. */
const hasTimes = (url: string, type = ''): boolean => !/html|plain/i.test(type) || /\.(srt|vtt|json)(\?|$)/i.test(url);

const fileName = (title: string) => `${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'clip'}.mp4`;

/** A video that would be lost now: it is being made, or it is made and nobody saved or shared it. */
export type VideoHeld = 'making' | 'made' | null;

type Made = { clip: MadeClip; src: string; file: File; look: LookId };

/** The button that opens the panel, and that shows that it is open. */
export function SaveVideoButton({ open, panelId, onClick, mayPost = true, of, disabled }: {
  open: boolean; panelId: string; onClick: () => void; mayPost?: boolean; /** The clip's name, in a list of clips. */ of?: string; disabled?: boolean;
}) {
  const label = CLIP_EVENTS_ON && mayPost ? 'POST OR SAVE VIDEO' : 'SAVE VIDEO';
  return (
    <button type="button" className={`btn-ghost min-h-11 disabled:opacity-40 ${open ? 'border-bolt text-bolt' : ''}`} aria-expanded={open} aria-controls={panelId} disabled={disabled} onClick={onClick}
      aria-label={of && `${label[0]}${label.slice(1).toLowerCase()}: ${of}`} data-clip-save-video>
      {label} <span aria-hidden="true" className="ml-1">{open ? '▴' : '▾'}</span>
    </button>
  );
}

/** About how much a video reads from the podcast host, with the picture and with the sound only. The size is
 *  the host's own answer to a HEAD, because a feed's `length` is often wrong. Null when the host does not tell
 *  it to a page. For the sound the file's own tables are looked at too, once a look asks for it (`sound`): how
 *  much picture comes with it depends on how the file was made. Where the sound cannot be read alone it costs
 *  as much as the picture, when it has one (`pictured`). A question that failed says nothing. */
function useDataUse(url: string, seconds: number, fileSec: number | null | undefined, ask: boolean, sound: boolean, pictured: boolean): { picture: number | null; sound: number | null } {
  const [host, setHost] = useState<{ size: number; at: string } | null>(null);
  const [alone, setAlone] = useState<{ bytes: number | null } | null>(null);
  // https, as `make.ts` reads it.
  const named = fileSec ? httpUrl(url) : null;
  const file = named && typeof location !== 'undefined' && location.protocol === 'https:' ? named.replace(/^http:/, 'https:') : named;
  useEffect(() => {
    if (!file || !ask) return;
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 8000);
    fetch(file, { method: 'HEAD', signal: control.signal })
      .then((r) => { if (r.ok) setHost({ size: Number(r.headers.get('content-length')), at: r.url || file }); })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
    return () => control.abort();
  }, [file, ask]);
  const picture = host && fileSec ? videoDataUse(host.size, fileSec, seconds) : null;
  const wanted = ask && sound && !!picture && !alone;
  useEffect(() => {
    if (!wanted || !host || !fileSec) return;
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 8000);
    // Where the redirects end: a prefix counts no download, and WebKit keeps the range (`part-reader.ts`).
    void soundUseOf(host.at, host.size, fileSec, seconds, control.signal).then((bytes) => { if (!control.signal.aborted) setAlone({ bytes }); }).catch(() => {}).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); control.abort(); };
  }, [wanted, host, fileSec, seconds]);
  const read = alone && (alone.bytes ?? (pictured ? picture : null));
  return { picture, sound: picture && read && Math.min(read, picture) };
}

/**
 * `url` is the file that the clip's times belong to, as the page plays it. `shown`: the panel is open.
 * `inWindow`: it stands in the "Clip saved" window, open from the start and with no bars over it.
 * `mayPost`: false for a guest's clip there, for one with a hidden name, and for one that is posted.
 * `nostr`: of the page or the window around it, which must know of a post on its way.
 */
export function SaveVideo({ clip, url, shown, panelId, inWindow = false, mayPost = true, nostr: given, onHeld }: {
  clip: StoredClip; url: string; shown: boolean; panelId: string; inWindow?: boolean; mayPost?: boolean; nostr?: ClipNostr; onHeld?: (held: VideoHeld) => void;
}) {
  const { video } = clip.snapshot;
  const looks = looksOf(!!video);
  const [look, setLook] = useState<LookId>(looks[0].id);
  const { size, soundOnly, word } = LOOKS.find((l) => l.id === look)!;
  /** Chad, 2026-12-29, is "not 100% sure" that a video needs the words, so they can be left out. */
  const [words, setWords] = useState(true);
  const [hasWords, setHasWords] = useState(false);
  useEffect(() => {
    let gone = false;
    if (shown && video) void resolveEpisodeByGuid(clip.feedGuid, clip.itemGuid).then((e) => { if (!gone) setHasWords(!!e?.transcriptUrl && hasTimes(e.transcriptUrl, e.transcriptType)); }, () => {});
    return () => { gone = true; };
  }, [shown, video, clip.feedGuid, clip.itemGuid]);
  const [step, setStep] = useState<MakeStep | null>(null);
  const [pct, setPct] = useState(0);
  const [message, setMessage] = useState('');
  const said = useRef<HTMLParagraphElement | null>(null);
  // Why no video was made: never under the dock.
  useEffect(() => { if (message) said.current?.scrollIntoView({ block: 'nearest' }); }, [message]);
  /** No video came of the last press, so the link alone can be posted. Not after a STOP. */
  const [failed, setFailed] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const job = useRef<AbortController | null>(null);
  const result = useRef<HTMLElement | null>(null);
  /** Here and not in the panel: a post that runs keeps its answer when a new video is made. */
  const own = useClipNostr();
  const nostr = given ?? own;
  /** The post of the made video runs: a new video would take it off the screen half-way. */
  const posting = nostr.busy?.id === clip.id;
  const post = nostr.results[clip.id]?.op === 'post' ? nostr.results[clip.id] : undefined;
  const canPost = CLIP_EVENTS_ON && (mayPost || !!post);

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
  const names = clipFileWords(clip);
  const busy = step !== null;
  const [taken, setTaken] = useState(false);
  /** A post that is at the signer has its video on the server already. */
  const uploaded = !!post?.fileUrl || (posting && !!nostr.busy?.video && !nostr.step);
  const held: VideoHeld = busy ? 'making' : made && !taken && !uploaded ? 'made' : null;
  useEffect(() => {
    if (!held || !onHeld) return;
    onHeld(held);
    return () => onHeld(null);
  }, [held, onHeld]);
  const panel = useRef<HTMLElement | null>(null);
  // On a phone the panel opens under the player and the dock, so a press looked like no answer
  // (Chad, 2026-12-29: "Save video doesn't seem to work").
  useEffect(() => {
    if (!shown || inWindow) return;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'nearest' });
  }, [shown, inWindow]);
  const dataUse = useDataUse(url, seconds, clip.durationSec, shown && (!!video || isVideoFile(url)), !!soundOnly, !!video);
  // A clip that was made on the sound can stand on a file with a picture all the same, or on an MP4 with none.
  const about = soundOnly ? dataUse.sound : dataUse.picture;
  const aboutNow = useRef(about);
  useEffect(() => { aboutNow.current = about; }, [about]);
  const box = useStepFocus(busy ? 'busy' : made ? 'made' : 'ready');
  /** Both are drawn into the picture, where no later check can read them. */
  const secret = textHoldsSecret(Object.values(names).join(' '));

  const make = async () => {
    const control = new AbortController();
    const { signal } = control;
    job.current = control;
    setMade(null);
    setTaken(false);
    setMessage('');
    setStep({ part: 0, read: 0, lost: false });
    setPct(0);
    // The size of the file can come while it is read, and must not move the bar back.
    const onProgress = (s: MakeStep) => { setStep(s); setPct((p) => Math.max(p, makePercent(s, aboutNow.current))); };
    try {
      const out = await makeClipFile(clip, url, look, onProgress, signal, { again: made?.look === look, spoken: words, about: video ? dataUse.picture : null });
      if (signal.aborted) return;
      setMade({ clip: out, file: new File([out.blob], fileName(names.title || names.episode || names.show), { type: 'video/mp4' }), src: URL.createObjectURL(out.blob), look });
    } catch (e) {
      const problem = (e as { problem?: MakeProblem }).problem;
      if (problem !== 'cancelled') console.warn('[clip-video] not made', e);
      setFailed(problem !== 'cancelled' && problem !== 'secret');
      setMessage(!problem ? 'No video was made. Check the connection and try again, or try another browser.'
        : problem === 'secret' ? SECRET_WORDS
        : problem === 'no-h264' && looks.length > 1 ? 'This device cannot make a video of this size. Try another look.' : PROBLEMS[problem]);
    } finally {
      setStep(null);
    }
  };

  const canShare = !!made && typeof navigator.canShare === 'function' && navigator.canShare({ files: [made.file] });
  const read = step && fmtBytes(step.read);
  /** Under the bar: what comes from the network, which is the slow part on a phone. */
  const reading = !step ? '' : step.lost ? 'The connection was lost. Trying again…'
    : !read ? 'Asking the podcast host for the episode…'
    : about && step.read < about ? `Reading the episode, ${read} of about ${fmtBytes(about)}.` : `Reading the episode, ${read} so far.`;
  const again = made?.look === look;

  return (
    <section
      ref={panel}
      id={panelId}
      tabIndex={-1}
      // The header over it, and the player bar on the dock under it.
      style={inWindow ? undefined : { scrollMarginTop: '5rem', scrollMarginBottom: 'calc(var(--dock-b) + 6rem)' }}
      className="card p-4 flex flex-col gap-4 focus-visible:outline-none"
      aria-label={canPost ? 'Post or save a video' : 'Save a video'}
      data-save-video
    >
      <p className="text-sm text-muted">
        Pick a look and make the video. Then {canPost && !tooLongForVideo(whole) ? 'post it to Nostr or save it' : 'save it'}.
        {whole > MAKE_MAX_SEC && ` A video can be ${MAKE_MAX_SEC / 60} minutes long, so it has the first ${MAKE_MAX_SEC / 60} minutes of this ${clipTimeLabel(whole)} clip.`}
      </p>

      {looks.length > 1 && (
        <fieldset disabled={busy || posting} className="disabled:opacity-60">
          <div role="radiogroup" aria-label="Look" className="grid grid-cols-2 gap-2">
            {looks.map((l) => (
              <label key={l.id} className={`relative card p-2 sm:p-3 min-h-11 cursor-pointer flex gap-2 sm:gap-3 items-center sm:items-start ${look === l.id ? 'border-bolt' : ''}`}>
                <input type="radio" name="look" value={l.id} checked={look === l.id} onChange={() => setLook(l.id)} className="shrink-0 sm:mt-1 accent-bolt" />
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
        <div ref={(el) => { box.current = el; }} tabIndex={-1} role="group" aria-label={`Making your ${word} video`} className="flex flex-col gap-2" data-save-busy>
          <div className="flex items-center justify-between gap-3">
            <p className="font-bold">Making your {word} video: {pct}%</p>
            <button type="button" className="btn-ghost min-h-11 shrink-0" onClick={() => job.current?.abort()} data-save-stop>STOP</button>
          </div>
          <div role="progressbar" aria-label={`Making your ${word} video`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-3 rounded bg-line overflow-hidden">
            {/* Before the first byte it moves with no number, so that it never looks dead. */}
            <div className={`h-full bg-bolt ${pct ? '' : 'motion-safe:animate-pulse'}`} style={{ width: `${Math.max(pct, 3)}%` }} />
          </div>
          <p className="text-xs text-muted">
            <span aria-live={step.lost ? 'polite' : 'off'} className={step.lost ? 'text-bone' : ''} data-save-reading>{reading}</span>{' '}Keep this page open.
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button ref={(el) => { if (!made) box.current = el; }} type="button" className={`${made ? 'btn-ghost' : 'btn-bolt'} min-h-11 shrink-0 disabled:opacity-40`} disabled={secret || posting} onClick={() => void make()} data-save-make>
            {again ? 'MAKE IT AGAIN' : `MAKE ${word.toUpperCase()} VIDEO`}
          </button>
          {hasWords && size && !soundOnly && (
            <label className="flex items-center gap-2 min-h-11 text-sm cursor-pointer">
              <input type="checkbox" checked={words} disabled={posting} onChange={(e) => setWords(e.target.checked)} className="accent-bolt" data-save-words />
              Show the words
            </label>
          )}
          {/* Beside the button or under it: it comes a moment later, and must not move it. */}
          {about && !isMade(clip, look, words) && <p className="text-xs text-muted" data-save-data>Uses about {fmtBytes(about)} of data.</p>}
        </div>
      )}
      {/* Always in the page, or a screen reader can miss its first words. The margin closes the gap. */}
      <p ref={said} role="status" className="text-sm empty:-mt-4" style={inWindow ? undefined : { scrollMarginBottom: 'calc(var(--dock-b) + 6rem)' }} data-save-message>{message}</p>
      {/* No video can go in a post here: the clip is too long for one, or no video came. */}
      {canPost && (tooLongForVideo(whole) || (failed && !made)) && (
        // Hidden while a video is made, and not taken away: the words in it would be lost.
        <div hidden={busy}><PostVideo clip={clip} made={null} nostr={nostr} fresh={inWindow} /></div>
      )}

      {made && (
        <section ref={(el) => { result.current = el; if (el) box.current = el; }} tabIndex={-1} className="flex flex-col gap-3 scroll-mt-20" data-save-result aria-label="Your video">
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
            {canPost && !tooLongForVideo(whole) && <PostVideo key={made.src} clip={clip} made={made.clip} nostr={nostr} fresh={inWindow} />}
            {canShare && (
              <button type="button" className={`${canPost ? 'btn-ghost' : 'btn-bolt'} min-h-11`} onClick={() => { void navigator.share({ files: [made.file] }).then(() => setTaken(true), () => {}); }}>
                SHARE OR SAVE
              </button>
            )}
            <a className="btn-ghost min-h-11" href={made.src} download={made.file.name} onClick={() => setTaken(true)}>DOWNLOAD</a>
          </div>
          {made.clip.noWords && <p className="text-sm" data-save-no-words>{NO_WORDS[made.clip.noWords]}</p>}
          <p className="text-xs text-muted" data-save-report>
            {LOOKS.find((l) => l.id === made.look)!.name}, {clipTimeLabel(seconds)}, {made.clip.width}×{made.clip.height}, {fmtBytes(made.clip.blob.size)}. Made in {made.clip.tookSec.toFixed(1)} s,
            with {fmtBytes(made.clip.readBytes) ?? '0 B'} from the podcast host.{made.clip.noCover && ` No cover: ${made.clip.noCover}.`}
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
