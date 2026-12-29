'use client';
import { useState } from 'react';
import { MAKE_MAX_SEC, tooLongForVideo, type LookId } from '@/lib/clip-video/looks';
import type { MadeClip } from '@/lib/clip-video/make';
import { clipRangeLabel, clipDisplayTitle, type StoredClip } from '@/lib/community/clip-rules';
import { clipNoteFrom, clipNoteWords } from '@/lib/nostr/clip-event';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { useApp } from '@/lib/store';
import { ClipNostrResultLines, ClipSendStep, clipPostHint } from './clip-nostr-line';
import type { ClipNostr } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';

// POST TO NOSTR under a made clip: the words of the note, what will happen, then one press. The
// note is the one that SAVE in "Make a clip" posts, with the video that was made here in it
// (`sendClip`, lib/nostr/clips.ts), so a clip that is out already gets no second note.

export function PostVideo({ clip, made, look, nostr }: { clip: StoredClip; made: MadeClip; look: LookId; nostr: ClipNostr }) {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const [open, setOpen] = useState(false);
  const { snapshot } = clip;
  const [words, setWords] = useState(() => clipNoteWords({
    title: clipDisplayTitle(clip), from: clipNoteFrom(snapshot.showTitle, snapshot.episodeTitle), range: clipRangeLabel(clip.startSec, clip.endSec),
  }));
  const mine = !!identity && clip.ownerPubkey === identity.pubkey;
  const busy = nostr.busy?.id === clip.id;
  const result = nostr.results[clip.id];
  /** Posted by this press, or out already: there is nothing left to press. */
  const out = !!result?.ok && !busy;
  const panel = open && (!!identity || busy);
  const box = useStepFocus(out ? 'out' : !panel ? 'closed' : !busy ? 'panel' : nostr.step ? 'busy' : 'note');
  const secret = textHoldsSecret(words);
  // Their own clip goes as SAVE sends it, with the saved clip. For anybody else it is one note.
  const post = (link = false) => void nostr.send(clip.id, { made: { file: made, look, startSec: clip.startSec, endSec: clip.endSec }, words, link, shared: !mine, ...(mine ? {} : { parts: ['note'] as const }) });

  if (!panel && !out) {
    return (
      <button ref={(el) => { box.current = el; }} type="button" className="btn-ghost min-h-11 self-start" data-post-open onClick={() => (identity ? setOpen(true) : setSignInOpen(true))}>
        {identity ? 'POST TO NOSTR' : 'SIGN IN TO POST TO NOSTR'}
      </button>
    );
  }
  if (out && result) {
    return (
      <div ref={(el) => { box.current = el; }} tabIndex={-1} className="card p-3 flex flex-col gap-2 text-sm" data-post-done>
        <ClipNostrResultLines result={result} />
        {result.nevent && (
          <p className="flex flex-wrap gap-2">
            <a className="btn-ghost min-h-11" href={`https://njump.me/${result.nevent}`} target="_blank" rel="noopener noreferrer">SEE THE NOTE</a>
            {result.fileUrl && <a className="btn-ghost min-h-11" href={result.fileUrl} target="_blank" rel="noopener noreferrer">SEE THE FILE</a>}
          </p>
        )}
      </div>
    );
  }
  return (
    <div ref={(el) => { box.current = el; }} tabIndex={-1} role="group" aria-label="Post to Nostr" className="card p-3 flex flex-col gap-3 text-sm" data-post-panel>
      <label className="flex flex-col gap-1">
        Your note
        <textarea className="input" rows={5} maxLength={1000} value={words} disabled={busy} onChange={(e) => setWords(e.target.value)} />
      </label>
      <p className="text-xs text-muted" data-post-hint>
        {tooLongForVideo(clip.endSec - clip.startSec) ? (
          <>Under these words comes the link to this clip. The video is not posted: in a post it can be {MAKE_MAX_SEC / 60} minutes long, and this clip is longer. Public, in your name. A delete can leave copies.</>
        ) : (
          <>Under these words come the link to this clip and the video. {clipPostHint(clip.endSec - clip.startSec, true, made.blob.size)}
            {' '}The server is your own (Blossom), or Primal&apos;s if none is found or yours does not take it. If the server refuses the video, the link goes alone. Your signer asks for each step.</>
        )}
      </p>
      {secret && <p className="text-stop" role="alert">These words hold a secret key or a wallet connection. Take it out.</p>}
      {busy ? <ClipSendStep nostr={nostr} /> : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-bolt min-h-11 disabled:opacity-40" disabled={secret} onClick={() => post()} data-post-send>POST</button>
          {result?.offerLink && <button type="button" className="btn-ghost min-h-11" disabled={secret} onClick={() => post(true)} data-post-link>POST THE LINK ONLY</button>}
          <button type="button" className="btn-ghost min-h-11" onClick={() => setOpen(false)}>CANCEL</button>
        </div>
      )}
      {result && !busy && <ClipNostrResultLines result={result} />}
    </div>
  );
}
