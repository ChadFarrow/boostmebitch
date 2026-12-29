'use client';
import { useEffect, useRef, useState } from 'react';
import { clientTag } from '@/lib/brand';
import { buildVideoNote, noteText, type VideoFile, type VideoNoteFrom } from '@/lib/clip-video/note';
import type { MadeClip } from '@/lib/clip-video/make';
import type { PostProblem } from '@/lib/clip-video/post';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { useApp } from '@/lib/store';

// POST TO NOSTR under a made clip: the words of the note, what will happen, then one press.
// Mounted with a `key` per made video, so nothing of an earlier one stays.

const PROBLEMS: Record<PostProblem, string> = {
  'no-signer': 'Your signer is not connected. Sign in again, then try again.',
  refused: 'The upload server refused the video.',
  'too-big': 'The video is too big for the upload server. Make a shorter one.',
  network: 'The upload stopped. Check the connection, then try again.',
  'not-served': 'The upload server took the video but does not show it. Try again later.',
  cancelled: 'Stopped. No note was posted.',
};

function why(e: unknown): string {
  const { problem, name } = (e ?? {}) as { problem?: PostProblem; name?: string };
  if (problem) return PROBLEMS[problem];
  if (name === 'SignStoppedError') return 'Your signer did not answer. No note was posted.';
  if (name === 'WrongSignerError') return 'Your signer is on another account. No note was posted.';
  if (name === 'NoRelayAcceptedError') return 'No relay took the note. Try again.';
  return 'Your signer did not sign. No note was posted.';
}
/** The file is public from its upload on, so a try that ends after it says so. */
const FILE_STAYS = ' The video is on the upload server already, and the next try does not send it again.';

type Step = { at: 'idle' | 'sign-upload' | 'sign-note' } | { at: 'upload'; part: number };

export function PostVideo({ made, seconds, title, from, guids }: {
  made: MadeClip; seconds: number; title: string; from: string; guids: VideoNoteFrom;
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

  /** Each step takes the pressed button away. Then the focus goes to the step, not to the top of the page. */
  const box = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState('');
  const now = posted ? 'posted' : !open ? '' : step.at === 'idle' ? 'panel' : 'busy';
  useEffect(() => {
    if (now === shown) return;
    setShown(now);
    if (document.activeElement === document.body) box.current?.focus({ preventScroll: true });
  }, [now, shown]);

  const busy = step.at !== 'idle';
  const secret = textHoldsSecret(text);

  const post = async () => {
    if (!identity || busy || secret) return;
    const control = new AbortController();
    job.current = control;
    setMessage('');
    setStep({ at: 'sign-upload' });
    // The STORE says whose turn it is: the person can change accounts while a signer waits.
    const same = () => useApp.getState().identity?.pubkey === identity.pubkey;
    try {
      const { uploadVideo, postVideoNote, PostError } = await import('@/lib/clip-video/post');
      const check = () => { if (control.signal.aborted || !same()) throw new PostError('cancelled'); };
      if (file.current?.pubkey !== identity.pubkey) {
        const up = await uploadVideo(made.blob, identity, (part) => setStep({ at: 'upload', part }), control.signal);
        file.current = { pubkey: identity.pubkey, v: { url: up.url, sha256: up.sha256, size: made.blob.size, width: made.width, height: made.height, seconds } };
      }
      check();
      const key = `${identity.pubkey}\n${text}`;
      if (last.current?.key !== key) {
        last.current = { key, note: buildVideoNote(text, file.current.v, guids, Math.floor(Date.now() / 1000), clientTag()) };
      }
      setStep({ at: 'sign-note' });
      const sent = await postVideoNote(last.current.note, identity);
      setPosted({ nevent: sent.nevent, relays: sent.acceptedRelays.length, url: file.current.v.url });
    } catch (e) {
      console.warn('[clip-video] not posted', e);
      setMessage((control.signal.aborted ? PROBLEMS.cancelled : why(e)) + (file.current?.pubkey === identity.pubkey ? FILE_STAYS : ''));
    } finally {
      setStep({ at: 'idle' });
    }
  };

  if (posted) {
    return (
      <div ref={box} tabIndex={-1} className="card p-3 flex flex-col gap-2 text-sm" role="status" data-post-done>
        <p className="font-bold">Posted to Nostr.</p>
        <p className="text-muted">{posted.relays} {posted.relays === 1 ? 'relay has' : 'relays have'} the note.</p>
        <p className="flex flex-wrap gap-2">
          <a className="btn-ghost min-h-11" href={`https://njump.me/${posted.nevent}`} target="_blank" rel="noopener noreferrer">SEE THE NOTE</a>
          <a className="btn-ghost min-h-11" href={posted.url} target="_blank" rel="noopener noreferrer">SEE THE FILE</a>
        </p>
      </div>
    );
  }
  if (!open) {
    return (
      <button type="button" className="btn-ghost min-h-11 self-start" data-post-open onClick={() => (identity ? setOpen(true) : setSignInOpen(true))}>
        {identity ? 'POST TO NOSTR' : 'SIGN IN TO POST TO NOSTR'}
      </button>
    );
  }
  const pct = step.at === 'upload' ? Math.round(step.part * 100) : 0;
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label="Post to Nostr" className="card p-3 flex flex-col gap-3 text-sm" data-post-panel>
      <label className="flex flex-col gap-1">
        Your note
        <textarea className="input" rows={4} maxLength={1000} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      </label>
      <p className="text-xs text-muted">
        The video plays under these words. The note and the video are public, and copies can stay after you delete them.
        The video goes to your own Blossom server. It goes to Primal&apos;s if you have none, or if yours does not take it. Your signer asks two times: for the upload and for the note.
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
            <span data-post-step>
              {step.at === 'upload' ? (pct < 100 ? `Uploading: ${pct}%. Keep this page open.` : 'The server is saving the video…')
                : step.at === 'sign-upload' ? 'Approve the upload in your signer…' : 'Approve the note in your signer…'}
            </span>
            {/* Not once the note is at the signer: it can be out before a STOP arrives. */}
            {step.at !== 'sign-note' && <button type="button" className="btn-ghost min-h-11" onClick={() => job.current?.abort()}>STOP</button>}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-bolt min-h-11" disabled={secret || !identity} onClick={() => void post()} data-post-send>POST</button>
          <button type="button" className="btn-ghost min-h-11" onClick={() => setOpen(false)}>CANCEL</button>
        </div>
      )}
      <p role="status" className="empty:hidden" data-post-message>{message}</p>
    </div>
  );
}
