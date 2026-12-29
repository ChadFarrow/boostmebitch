'use client';
import { useEffect, useRef, useState } from 'react';
import { clientTag } from '@/lib/brand';
import { buildVideoNote, noteText, type VideoFile, type VideoNoteFrom } from '@/lib/clip-video/note';
import type { MadeClip } from '@/lib/clip-video/make';
import type { PostProblem } from '@/lib/clip-video/post';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { useApp } from '@/lib/store';
import { useStepFocus } from './use-step-focus';

// POST TO NOSTR under a made clip: the words of the note, what will happen, then one press.
// Mounted with a `key` per made video, so nothing of an earlier one stays.

const PROBLEMS: Record<PostProblem, string> = {
  'no-signer': 'Your signer is not connected. Sign in again, then try again.',
  refused: 'The upload server refused the video. Try again later, or save the video and post it from another app.',
  'too-big': 'The video is too big for the upload server. Make a shorter one.',
  network: 'The upload stopped. Check the connection, then try again.',
  'not-served': 'The upload server took the video but does not show it. Try again later.',
  secret: 'The words hold a secret key or a wallet connection. Take it out.',
  cancelled: 'Stopped. No note was posted.',
};

function why(e: unknown, at: Step['at']): string {
  const { problem, name } = (e ?? {}) as { problem?: PostProblem; name?: string };
  if (problem) return PROBLEMS[problem];
  if (name === 'SignStoppedError') return 'Your signer did not answer. No note was posted.';
  if (name === 'WrongSignerError') return 'Your signer is on another account. No note was posted.';
  if (name === 'NoRelayAcceptedError') return 'No relay took the note. Try again.';
  if (at === 'sign-upload' || at === 'sign-note') return 'Your signer did not sign. No note was posted.';
  return 'It did not work, and no note was posted. Try again.';
}
/** The file is public from its upload on, so a try that ends after it says so. */
const FILE_STAYS = ' The video is on the upload server already, and the next try does not send it again.';
/** Every byte went, and no answer came. */
const FILE_MAY_STAY = ' The video may be on the upload server already.';

type Step = { at: 'idle' | 'prepare' | 'sign-upload' | 'sign-note' | 'send' } | { at: 'upload'; part: number };

function stepText(step: Step): string {
  switch (step.at) {
    case 'upload': return step.part < 1 ? `Uploading: ${Math.floor(step.part * 100)}%. Keep this page open.` : 'The server is saving the video…';
    case 'sign-upload': return 'Approve the upload in your signer…';
    case 'sign-note': return 'Approve the note in your signer…';
    case 'send': return 'Sending the note to your relays…';
    default: return 'Preparing the video…';
  }
}

export function PostVideo({ made, seconds, title, from, guids, onBusy }: {
  made: MadeClip; seconds: number; title: string; from: string; guids: VideoNoteFrom;
  /** While true, the owner keeps this mounted: a note at the signer can still go out. */
  onBusy?: (busy: boolean) => void;
}) {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => noteText(title, from));
  const [step, setStep] = useState<Step>({ at: 'idle' });
  const [message, setMessage] = useState('');
  const [posted, setPosted] = useState<{ nevent: string; relays: number; url: string } | null>(null);
  const job = useRef<AbortController | null>(null);
  /** The file on a server, for the account that sent it: a second try uploads nothing. */
  const file = useRef<{ pubkey: string; v: VideoFile } | null>(null);
  /** The note of the last try. The same words and time give the same id, so a relay that took
   *  it without an answer gets no second post. */
  const last = useRef<{ key: string; note: ReturnType<typeof buildVideoNote> } | null>(null);

  useEffect(() => () => job.current?.abort(), []);

  // Signed out: a note that still waits at the signer goes nowhere. One that is on its way to the
  // relays cannot be called back.
  useEffect(() => { if (!identity) job.current?.abort(); }, [identity]);

  const busy = step.at !== 'idle';
  const panel = open && (!!identity || busy);
  // Not once the note is at the signer: it can be out before a STOP arrives.
  const canStop = step.at !== 'sign-note' && step.at !== 'send';
  // STOP goes away in the middle of a post, and the focus was on it.
  const box = useStepFocus(posted ? 'posted' : !panel ? 'closed' : !busy ? 'panel' : canStop ? 'busy' : 'note');
  const secret = textHoldsSecret(text);

  const post = async () => {
    if (!identity || busy || secret) return;
    const control = new AbortController();
    job.current = control;
    setMessage('');
    let now = { at: 'prepare' } as Step;
    /** Some server got every byte: the next one starts at 0 again. */
    let allSent = false;
    const go = (s: Step) => { now = s; if (s.at === 'upload' && s.part >= 1) allSent = true; setStep(s); };
    go(now);
    onBusy?.(true);
    // The STORE says whose turn it is: the person can change accounts while a signer waits.
    const same = () => useApp.getState().identity?.pubkey === identity.pubkey;
    try {
      const { uploadVideo, postVideoNote, PostError } = await import('@/lib/clip-video/post');
      const check = () => { if (control.signal.aborted || !same()) throw new PostError('cancelled'); };
      if (file.current?.pubkey !== identity.pubkey) {
        const up = await uploadVideo(made.blob, identity, () => go({ at: 'sign-upload' }), (part) => go({ at: 'upload', part }), control.signal);
        file.current = { pubkey: identity.pubkey, v: { url: up.url, sha256: up.sha256, size: made.blob.size, width: made.width, height: made.height, seconds } };
      }
      check();
      const key = `${identity.pubkey}\n${text}`;
      if (last.current?.key !== key) {
        last.current = { key, note: buildVideoNote(text, file.current.v, guids, Math.floor(Date.now() / 1000), clientTag()) };
      }
      go({ at: 'sign-note' });
      const sent = await postVideoNote(last.current.note, identity, control.signal, () => go({ at: 'send' }));
      setPosted({ nevent: sent.nevent, relays: sent.acceptedRelays.length, url: file.current.v.url });
    } catch (e) {
      console.warn('[clip-video] not posted', e);
      const cut = control.signal.aborted || (e as { problem?: PostProblem })?.problem === 'network';
      const fileNow = file.current?.pubkey === identity.pubkey ? FILE_STAYS : cut && allSent ? FILE_MAY_STAY : '';
      setMessage((control.signal.aborted ? PROBLEMS.cancelled : why(e, now.at)) + fileNow);
    } finally {
      setStep({ at: 'idle' });
      onBusy?.(false);
    }
  };

  if (posted) {
    return (
      <div ref={(el) => { box.current = el; }} tabIndex={-1} className="card p-3 flex flex-col gap-2 text-sm" role="status" data-post-done>
        <p className="font-bold">Posted to Nostr.</p>
        <p className="text-muted">{posted.relays} {posted.relays === 1 ? 'relay has' : 'relays have'} the note.</p>
        <p className="flex flex-wrap gap-2">
          <a className="btn-ghost min-h-11" href={`https://njump.me/${posted.nevent}`} target="_blank" rel="noopener noreferrer">SEE THE NOTE</a>
          <a className="btn-ghost min-h-11" href={posted.url} target="_blank" rel="noopener noreferrer">SEE THE FILE</a>
        </p>
      </div>
    );
  }
  if (!panel) {
    return (
      <button ref={(el) => { box.current = el; }} type="button" className="btn-ghost min-h-11 self-start" data-post-open onClick={() => (identity ? setOpen(true) : setSignInOpen(true))}>
        {identity ? 'POST TO NOSTR' : 'SIGN IN TO POST TO NOSTR'}
      </button>
    );
  }
  const pct = step.at === 'upload' ? Math.floor(step.part * 100) : 0;
  return (
    <div ref={(el) => { box.current = el; }} tabIndex={-1} role="group" aria-label="Post to Nostr" className="card p-3 flex flex-col gap-3 text-sm" data-post-panel>
      <label className="flex flex-col gap-1">
        Your note
        <textarea className="input" rows={4} maxLength={1000} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      </label>
      <p className="text-xs text-muted">
        The video plays under these words. The note and the video are public, and copies can stay after you delete them.
        The video goes to your own upload server (Blossom). It goes to Primal&apos;s if none is found, or if yours does not take it. Your signer asks two times: for the upload and for the note.
      </p>
      {secret && <p className="text-stop" role="alert">These words hold a secret key or a wallet connection. Take it out.</p>}
      {busy ? (
        <div className="flex flex-col gap-2">
          {step.at === 'upload' && (
            <div role="progressbar" aria-label="Uploading the video" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-3 rounded bg-line overflow-hidden">
              <div className="h-full bg-bolt" style={{ width: `${pct}%` }} />
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            {/* Each step is said once; the percent is on the bar. */}
            <span data-post-step aria-live={step.at === 'upload' && step.part < 1 ? 'off' : 'polite'}>{stepText(step)}</span>
            {canStop && <button type="button" className="btn-ghost min-h-11" onClick={() => job.current?.abort()}>STOP</button>}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-bolt min-h-11 disabled:opacity-40" disabled={secret} onClick={() => void post()} data-post-send>POST</button>
          <button type="button" className="btn-ghost min-h-11" onClick={() => setOpen(false)}>CANCEL</button>
        </div>
      )}
      {/* Always in the page, or a screen reader can miss its first words. The margin closes the gap. */}
      <p role="status" className="empty:-mt-3" data-post-message>{message}</p>
    </div>
  );
}
