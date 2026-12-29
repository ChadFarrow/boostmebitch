'use client';
import { fmtBytes } from '@/lib/format';
import { MAKE_MAX_SEC, clipFileMb, tooLongForVideo } from '@/lib/clip-video/looks';
import { clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import type { ClipNostr, ClipNostrResult, ClipStanding } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';

/**
 * What a yes is for. Said before the first press, wherever that press is: the video is on a server
 * that anybody can read, and it costs the person's data. `bytes`: of a video that is made already.
 */
export function clipPostHint(seconds: number, video: boolean, bytes?: number): string {
  // Two lines of 42 characters at 375 px, where the whole form must fit (`e2e:clipnostr` 8).
  const what = tooLongForVideo(seconds) ? `Over ${clipTimeLabel(MAKE_MAX_SEC)}: posts a link with no video`
    : `Uploads a ${bytes ? fmtBytes(bytes) : `~${clipFileMb(seconds, video)} MB`} video to a public server`;
  return `${what}, in your name. A delete can leave copies.`;
}

/** What the device does for a post, with STOP until the post itself is at the signer. */
export function ClipSendStep({ nostr }: { nostr: ClipNostr }) {
  const { step } = nostr;
  const pct = step ? Math.floor(step.part * 100) : 0;
  const words = !step ? 'Sending to Nostr. Approve it in your signer…'
    : step.at === 'start' ? 'Getting ready…'
    : step.at === 'prepare' ? 'Preparing the upload…'
    : step.at === 'sign-upload' ? 'Approve the upload in your signer…'
    : step.at === 'make' ? `Making the video${pct ? `: ${pct}%` : ''}. Keep this page open.`
    : pct >= 100 ? 'The server is saving the video…' : `Uploading the video: ${pct}%. Keep this page open.`;
  return (
    <div className="basis-full flex flex-col gap-2" data-clip-send-step={step?.at ?? 'send'}>
      {(step?.at === 'make' || step?.at === 'upload') && (
        <div role="progressbar" aria-label={step.at === 'make' ? 'Making the video' : 'Uploading the video'} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-3 rounded bg-line overflow-hidden">
          <div className="h-full bg-bolt" style={{ width: `${pct}%` }} />
        </div>
      )}
      <div className="flex items-center justify-between gap-3">
        {/* Each step is said once; the percent is on the bar. */}
        <span className="text-bone" aria-live={pct > 0 && pct < 100 ? 'off' : 'polite'}>{words}</span>
        {step && <button type="button" className="btn-ghost min-h-11" onClick={nostr.stop} data-clip-send-stop>STOP</button>}
      </div>
    </div>
  );
}

/** What the last press did. A relay that said no gets a line each; its words are text, never a link. */
export function ClipNostrResultLines({ result }: { result: ClipNostrResult }) {
  return (
    <div className="basis-full text-xs" role={result.ok ? 'status' : 'alert'} data-clip-nostr-result={result.ok ? 'ok' : 'failed'}>
      <p className={result.ok ? 'text-muted' : 'text-bone'}>{result.line}</p>
      {result.refused.length > 0 && (
        <ul className="text-muted break-words" aria-label="Relays that did not take it" data-clip-nostr-refused>
          {result.refused.map((r) => <li key={r}>✕ {r}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Where it stands, in words. "Could not check" is never worded as "not on Nostr". */
function standing({ clip, note }: ClipStanding): string {
  if (clip === 'checking') return 'Checking Nostr…';
  const there = clip === 'saved' || clip === 'changed';
  if (!there) {
    if (note === 'there') return clip === 'unknown' ? '✓ Posted under the episode. The saved clip could not be checked.' : 'Posted under the episode, but not saved as a clip on Nostr.';
    return clip === 'unknown' ? 'Nostr could not be checked.' : 'Not on Nostr.';
  }
  if (clip === 'changed') return `On Nostr, but changed since.${note === 'none' ? ' Not posted under the episode.' : ''}`;
  return note === 'there' ? '✓ On Nostr, posted under the episode'
    : note === 'none' ? 'Saved on Nostr, not posted under the episode.'
    : '✓ Saved on Nostr. The post under the episode could not be checked.';
}

/**
 * Where one clip stands on Nostr, and the presses that change it (docs/ui.md, "Clips on
 * Nostr"). Each button does one thing: SEND TO NOSTR sends the saved clip and the note under
 * the episode, with the clip's video in it, SEND AGAIN renews the saved clip only, POST IT posts
 * the missing note. POST THE LINK ONLY is there after a STOP or an upload that the signer refused.
 * `justSaved`: the sheet's view after SAVE. The words about the post stand here too, because the
 * box was off or never seen, and a first press needs no read: no relay can have the clip yet.
 * `hidden`: "Hide name" is on, so there is no send; a copy that is still out gets its removal.
 */
export function ClipNostrLine({ id, title, state, clip, hidden = false, justSaved = false, making = false, nostr, disabled = false }: {
  id: string;
  title: string;
  state: ClipStanding;
  /** For the words about its video; a clip that is deleted here has none. */
  clip?: Pick<StoredClip, 'startSec' | 'endSec' | 'snapshot'>;
  hidden?: boolean;
  justSaved?: boolean;
  /** SAVE VIDEO beside it makes a video now: a phone makes one at a time, and a post then takes that one. */
  making?: boolean;
  nostr: ClipNostr;
  disabled?: boolean;
}) {
  const busy = nostr.busy?.id === id ? nostr.busy.op : null;
  const box = useStepFocus(busy === 'send' && !nostr.step ? 'signer' : busy ?? 'idle'); // the pressed button, STOP too, goes away
  const result = nostr.results[id];
  const saved = state.clip === 'saved' || state.clip === 'changed';
  const there = saved || state.note === 'there';
  const off = disabled || !!nostr.busy;
  const words = busy === 'send' ? ''
    : busy === 'remove' ? 'Removing from Nostr…'
    : hidden && there ? 'Still on Nostr with your name.'
    : hidden ? (state.clip === 'unknown' ? 'Nostr could not be checked.' : '')
    : standing(state);
  if (!words && !result && !busy) return null;
  const canSend = !hidden && !busy;
  /** Nothing of it can be out: it was saved a moment ago, and no press got further than its video. */
  const fresh = justSaved && (!result || !!result.offerLink);
  const button = (label: string, press: () => void, data: string) => (
    <button type="button" className="btn-mini min-h-11 sm:min-h-6 text-bone disabled:opacity-40" disabled={off || making} onClick={press}
      aria-label={`${label[0]}${label.slice(1).toLowerCase().replace('nostr', 'Nostr')}: ${title}`} {...{ [data]: '' }}>
      {label}
    </button>
  );
  return (
    <div ref={(el) => { box.current = el; }} tabIndex={-1} className="basis-full mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-clip-nostr={state.clip} data-clip-note={state.note} data-clip-nostr-busy={busy ?? undefined}>
      {busy === 'send' && <ClipSendStep nostr={nostr} />}
      {words && <span role={busy ? 'status' : undefined}>{words}</span>}
      {canSend && (state.clip === 'none' || state.clip === 'unknown') && state.note !== 'there' && button('SEND TO NOSTR', () => void nostr.send(id, { fresh }), 'data-clip-nostr-send')}
      {canSend && (state.clip === 'changed' || (state.clip === 'none' && state.note === 'there')) && button('SEND AGAIN', () => void nostr.send(id, { parts: ['clip'] }), 'data-clip-nostr-send')}
      {canSend && saved && state.note === 'none' && button('POST IT', () => void nostr.send(id, { parts: ['note'] }), 'data-clip-nostr-post')}
      {canSend && result?.offerLink && state.note !== 'there' && button('POST THE LINK ONLY', () => void nostr.send(id, { link: true, fresh, ...(saved ? { parts: ['note'] as const } : {}) }), 'data-clip-nostr-link')}
      {!busy && there && (
        <button type="button" className={hidden ? 'btn-mini min-h-11 sm:min-h-6 text-bone' : 'btn-inline min-h-11 sm:min-h-6 hover:text-bone'} disabled={off}
          onClick={() => void nostr.remove(id)} aria-label={`Remove from Nostr: ${title}`} data-clip-nostr-remove>
          {hidden ? 'REMOVE FROM NOSTR' : 'Remove'}
        </button>
      )}
      {justSaved && clip && !busy && !hidden && state.note !== 'there' && <p className="basis-full" data-clip-post-hint>{making ? 'SAVE VIDEO makes a video now. This works after it.' : clipPostHint(clip.endSec - clip.startSec, !!clip.snapshot.video)}</p>}
      {result && !busy && <ClipNostrResultLines result={result} />}
    </div>
  );
}
