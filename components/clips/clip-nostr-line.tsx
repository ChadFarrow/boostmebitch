'use client';
import type { ClipNostr, ClipNostrResult } from './use-clip-nostr';
import type { ClipNostrState } from '@/lib/nostr/clip-event';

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

/**
 * Where one clip stands on Nostr, and the press that changes it (docs/ui.md, "Clips on
 * Nostr"). `hidden`: "Hide name" is on, so there is no send; a copy that is still out gets
 * its removal. "Could not check" is never shown as "not on Nostr".
 */
export function ClipNostrLine({ id, title, state, hidden = false, nostr, disabled = false }: {
  id: string;
  title: string;
  state: ClipNostrState | 'checking';
  hidden?: boolean;
  nostr: ClipNostr;
  disabled?: boolean;
}) {
  const busy = nostr.busy?.id === id ? nostr.busy.op : null;
  const result = nostr.results[id];
  const there = state === 'saved' || state === 'changed';
  const off = disabled || !!nostr.busy;
  const words = busy === 'send' ? 'Sending to Nostr…'
    : busy === 'remove' ? 'Removing from Nostr…'
    : hidden && there ? 'Still on Nostr with your name.'
    : hidden ? (state === 'unknown' ? 'Nostr could not be checked.' : '')
    : state === 'checking' ? 'Checking Nostr…'
    : state === 'saved' ? '✓ On Nostr'
    : state === 'changed' ? 'On Nostr, but changed since.'
    : state === 'unknown' ? 'Nostr could not be checked.'
    : 'Not on Nostr.';
  if (!words && !result) return null;
  return (
    <div className="basis-full mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-clip-nostr={state} data-clip-nostr-busy={busy ?? undefined}>
      {words && <span role={busy ? 'status' : undefined}>{words}</span>}
      {!hidden && !busy && state !== 'saved' && state !== 'checking' && (
        <button type="button" className="btn-mini min-h-11 sm:min-h-6 text-bone" disabled={off} onClick={() => void nostr.send(id)}
          aria-label={`${state === 'changed' ? 'Send again' : 'Send to Nostr'}: ${title}`} data-clip-nostr-send>
          {state === 'changed' ? 'SEND AGAIN' : 'SEND TO NOSTR'}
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
