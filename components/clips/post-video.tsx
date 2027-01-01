'use client';
import { useEffect, useRef, useState } from 'react';
import { fmtBytes } from '@/lib/format';
import type { MadeClip } from '@/lib/clip-video/make';
import { clipRangeLabel, clipDisplayTitle, type StoredClip } from '@/lib/community/clip-rules';
import { clipNoteFrom, clipNoteWords } from '@/lib/nostr/clip-event';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { useApp } from '@/lib/store';
import { ClipNostrResultLines, ClipSendStep } from './clip-nostr-line';
import type { ClipNostr } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';

// POST TO NOSTR beside a made clip: the words of the note, what will happen, then one press
// (`sendClip`, lib/nostr/clips.ts). A clip that is out already gets no second note.
//
// A POST WITH NO VIDEO IS A CHOICE OF ITS OWN, never what is left after a STOP or a failure. Its two
// buttons say it, and a person comes to it only where no video can go out: `made` is null for a clip
// that is too long or that could not be made, and after a failed upload.

/** `fresh`: it was saved in this window, so no relay can have it. */
export function PostVideo({ clip, made, nostr, fresh = false }: { clip: StoredClip; made: MadeClip | null; nostr: ClipNostr; fresh?: boolean }) {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const [open, setOpen] = useState(false);
  const [noVideo, setNoVideo] = useState(false);
  const link = !made || noVideo;
  const { snapshot } = clip;
  const [words, setWords] = useState(() => clipNoteWords({
    title: clipDisplayTitle(clip), from: clipNoteFrom(snapshot.showTitle, snapshot.episodeTitle), range: clipRangeLabel(clip.startSec, clip.endSec),
  }));
  const mine = !!identity && clip.ownerPubkey === identity.pubkey;
  const busy = nostr.busy?.id === clip.id && nostr.busy.op === 'post';
  const last = nostr.results[clip.id];
  const result = last?.op === 'post' ? last : undefined;
  /** Posted by this press, or out already: there is nothing left to press. */
  const out = !!result?.ok && !busy;
  const panel = open && (!!identity || busy);
  const box = useStepFocus(out ? 'out' : !panel ? 'closed' : busy ? 'busy' : link ? 'link' : 'panel');
  // It opens under the video, so on a phone its POST was under the edge of the screen.
  useEffect(() => { if (panel || out) box.current?.scrollIntoView({ block: 'nearest' }); }, [panel, out, link, box]);
  // What came of the press stands under the buttons, so there it was out of sight.
  const answer = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (result && !busy) answer.current?.scrollIntoView({ block: 'nearest' }); }, [result, busy]);
  /** The player bar on the dock; the "Clip saved" window has no bars over it. */
  const clear = fresh ? undefined : { scrollMarginBottom: 'calc(var(--dock-b) + 6rem)' };
  const secret = textHoldsSecret(words);
  // Their own clip goes with the saved clip. For anybody else it is one note.
  const post = () => void nostr.send(clip.id, {
    words, shared: !mine, ...(mine ? {} : { parts: ['note'] as const }),
    // A video post reads the relays after its upload. A link has no such second look, so it is never `fresh`:
    // this window can be old, and the clip posted on another device by now.
    ...(link ? {} : { made: { file: made, startSec: clip.startSec, endSec: clip.endSec }, fresh: fresh && (!result || !!result.nothingOut) }),
  });

  if (!panel && !out) {
    return (
      <button ref={(el) => { box.current = el; }} type="button" className={made ? 'btn-bolt min-h-11' : 'btn-inline min-h-11 text-sm self-start text-left'}
        data-post-open={made ? 'video' : 'link'} onClick={() => (identity ? setOpen(true) : setSignInOpen(true))}>
        {made ? (identity ? 'POST TO NOSTR' : 'SIGN IN TO POST TO NOSTR') : `${identity ? 'Post' : 'Sign in to post'} only the link to Nostr, with no video`}
      </button>
    );
  }
  if (out && result) {
    return (
      <div ref={(el) => { box.current = el; }} tabIndex={-1} style={clear} className="basis-full card p-3 flex flex-col gap-2 text-sm" data-post-done>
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
    <div ref={(el) => { box.current = el; }} tabIndex={-1} style={clear} role="group" aria-label={link ? 'Post to Nostr with no video' : 'Post to Nostr'} className="basis-full card p-3 flex flex-col gap-3 text-sm" data-post-panel={link ? 'link' : 'video'}>
      <label className="flex flex-col gap-1">
        Your note
        <textarea className="input" rows={5} maxLength={1000} value={words} disabled={busy} onChange={(e) => setWords(e.target.value)} />
      </label>
      <p className="text-xs text-muted" data-post-hint>
        {link ? (
          <><b className="text-bone">This post has no video.</b> Under these words comes the link to this clip, where people can listen to it. Public, in your name. A delete can leave copies.</>
        ) : (
          <>Under these words come the link to this clip and the video. It uploads {fmtBytes(made.blob.size)} to a public server, in your name: your own (Blossom), or Primal&apos;s if none is
            found or yours does not take it. A delete can leave copies. Your signer asks for each step. If the upload fails, nothing is posted.</>
        )}
      </p>
      {secret && <p className="text-stop" role="alert">These words hold a secret key or a wallet connection. Take it out.</p>}
      {busy ? <ClipSendStep nostr={nostr} /> : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-bolt min-h-11 disabled:opacity-40" disabled={secret || !!nostr.busy} onClick={post} data-post-send={link ? 'link' : 'video'}>{link ? 'POST THE LINK, NO VIDEO' : 'POST'}</button>
          <button type="button" className="btn-ghost min-h-11" onClick={() => (noVideo ? setNoVideo(false) : setOpen(false))}>{noVideo ? 'BACK TO THE VIDEO' : 'CANCEL'}</button>
        </div>
      )}
      {result && !busy && (
        <div ref={answer} style={clear} className="flex flex-col gap-3">
          <ClipNostrResultLines result={result} />
          {result.offerLink && !link && (
            <button type="button" className="btn-inline min-h-11 self-start text-left" onClick={() => setNoVideo(true)} data-post-no-video>Post only the link, with no video</button>
          )}
        </div>
      )}
    </div>
  );
}
