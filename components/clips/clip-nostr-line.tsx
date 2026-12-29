'use client';
import type { ClipNostr, ClipNostrResult, ClipStanding } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';

/** What the device does for a post, with STOP until it is out. */
export function ClipSendStep({ nostr }: { nostr: ClipNostr }) {
  const { step } = nostr;
  const pct = step ? Math.floor(step.part * 100) : 0;
  const words = !step ? 'Sending to Nostr. Approve it in your signer…'
    : step.at === 'start' ? 'Getting ready…'
    : step.at === 'prepare' ? 'Preparing the upload…'
    : step.at === 'sign-upload' ? 'Approve the upload in your signer…'
    : pct >= 100 ? 'The server is saving the video…' : `Uploading the video: ${pct}%. Keep this page open.`;
  return (
    <div className="basis-full flex flex-col gap-2" data-clip-send-step={step?.at ?? 'send'}>
      {step?.at === 'upload' && (
        <div role="progressbar" aria-label="Uploading the video" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-3 rounded bg-line overflow-hidden">
          <div className="h-full bg-bolt" style={{ width: `${pct}%` }} />
        </div>
      )}
      <div className="flex items-center justify-between gap-3">
        {/* Each step is said once; the percent is on the bar. */}
        <span className="text-bone" aria-live={pct > 0 && pct < 100 ? 'off' : 'polite'}>{words}</span>
        <button type="button" className="btn-ghost min-h-11" onClick={nostr.stop} data-clip-send-stop>STOP</button>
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
 * Where one clip stands on Nostr, and the presses that change it (docs/ui.md, "Clips on Nostr").
 * The post itself is made in the video's panel (`<SaveVideo>`), which `children` opens. SEND AGAIN
 * renews the saved clip only. `hidden`: "Hide name" is on, so there is no send; a copy that is still
 * out gets its removal. `panelOpen`: the panel shows the post on its way and what came of it.
 */
export function ClipNostrLine({ id, title, state, hidden = false, panelOpen = false, nostr, disabled = false, children }: {
  id: string;
  title: string;
  state: ClipStanding;
  hidden?: boolean;
  panelOpen?: boolean;
  nostr: ClipNostr;
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const busy = nostr.busy?.id === id ? nostr.busy.op : null;
  const box = useStepFocus(busy ?? 'idle'); // the pressed button, STOP too, goes away
  const last = nostr.results[id];
  const result = panelOpen && last?.op === 'post' ? undefined : last;
  const saved = state.clip === 'saved' || state.clip === 'changed';
  const there = saved || state.note === 'there';
  const off = disabled || !!nostr.busy;
  const words = busy === 'renew' || (busy === 'post' && !panelOpen) ? ''
    : busy === 'remove' ? 'Removing from Nostr…'
    : hidden && there ? 'Still on Nostr with your name.'
    : hidden ? (state.clip === 'unknown' ? 'Nostr could not be checked.' : '')
    : standing(state);
  if (!words && !result && !busy && !children) return null;
  return (
    <div ref={(el) => { box.current = el; }} tabIndex={-1} className="basis-full mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-clip-nostr={state.clip} data-clip-note={state.note} data-clip-nostr-busy={busy ?? undefined}>
      {(busy === 'renew' || (busy === 'post' && !panelOpen)) && <ClipSendStep nostr={nostr} />}
      {words && <span role={busy ? 'status' : undefined}>{words}</span>}
      {children}
      {!hidden && !busy && (state.clip === 'changed' || (state.clip === 'none' && state.note === 'there')) && (
        <button type="button" className="btn-mini min-h-11 sm:min-h-6 text-bone disabled:opacity-40" disabled={off} onClick={() => void nostr.send(id, { parts: ['clip'] })}
          aria-label={`Send again: ${title}`} data-clip-nostr-send>
          SEND AGAIN
        </button>
      )}
      {!busy && there && (
        <button type="button" className={hidden ? 'btn-mini min-h-11 sm:min-h-6 text-bone' : 'btn-inline min-h-11 sm:min-h-6 hover:text-bone'} disabled={off}
          onClick={() => void nostr.remove(id)} aria-label={`Remove from Nostr: ${title}`} data-clip-nostr-remove>
          {hidden ? 'REMOVE FROM NOSTR' : 'Remove'}
        </button>
      )}
      {result && !busy && <ClipNostrResultLines result={result} />}
    </div>
  );
}
