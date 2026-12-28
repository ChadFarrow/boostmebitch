'use client';
import type { ClipNostr, ClipNostrResult, ClipStanding } from './use-clip-nostr';

/** What a yes is for. Said before the first press, wherever that press is. */
export const CLIP_POST_HINT = 'Public, under the episode, with your name. Copies can stay after a delete.';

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
 * the episode, SEND AGAIN renews the saved clip only, POST IT posts the missing note.
 * `justSaved`: the sheet's view after SAVE. The words about the post stand here too, because the
 * box was off or never seen, and a first press needs no read: no relay can have the clip yet.
 * `hidden`: "Hide name" is on, so there is no send; a copy that is still out gets its removal.
 */
export function ClipNostrLine({ id, title, state, hidden = false, justSaved = false, nostr, disabled = false }: {
  id: string;
  title: string;
  state: ClipStanding;
  hidden?: boolean;
  justSaved?: boolean;
  nostr: ClipNostr;
  disabled?: boolean;
}) {
  const busy = nostr.busy?.id === id ? nostr.busy.op : null;
  const result = nostr.results[id];
  const saved = state.clip === 'saved' || state.clip === 'changed';
  const there = saved || state.note === 'there';
  const off = disabled || !!nostr.busy;
  const words = busy === 'send' ? 'Sending to Nostr…'
    : busy === 'remove' ? 'Removing from Nostr…'
    : hidden && there ? 'Still on Nostr with your name.'
    : hidden ? (state.clip === 'unknown' ? 'Nostr could not be checked.' : '')
    : standing(state);
  if (!words && !result) return null;
  const canSend = !hidden && !busy;
  const button = (label: string, press: () => void, data: string) => (
    <button type="button" className="btn-mini min-h-11 sm:min-h-6 text-bone" disabled={off} onClick={press}
      aria-label={`${label[0]}${label.slice(1).toLowerCase().replace('nostr', 'Nostr')}: ${title}`} {...{ [data]: '' }}>
      {label}
    </button>
  );
  return (
    <div className="basis-full mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-clip-nostr={state.clip} data-clip-note={state.note} data-clip-nostr-busy={busy ?? undefined}>
      {words && <span role={busy ? 'status' : undefined}>{words}</span>}
      {canSend && (state.clip === 'none' || state.clip === 'unknown') && state.note !== 'there' && button('SEND TO NOSTR', () => void nostr.send(id, undefined, justSaved && !result), 'data-clip-nostr-send')}
      {canSend && (state.clip === 'changed' || (state.clip === 'none' && state.note === 'there')) && button('SEND AGAIN', () => void nostr.send(id, ['clip']), 'data-clip-nostr-send')}
      {canSend && saved && state.note === 'none' && button('POST IT', () => void nostr.send(id, ['note']), 'data-clip-nostr-post')}
      {!busy && there && (
        <button type="button" className={hidden ? 'btn-mini min-h-11 sm:min-h-6 text-bone' : 'btn-inline min-h-11 sm:min-h-6 hover:text-bone'} disabled={off}
          onClick={() => void nostr.remove(id)} aria-label={`Remove from Nostr: ${title}`} data-clip-nostr-remove>
          {hidden ? 'REMOVE FROM NOSTR' : 'Remove'}
        </button>
      )}
      {justSaved && !hidden && state.note !== 'there' && <p className="basis-full" data-clip-post-hint>{CLIP_POST_HINT}</p>}
      {result && !busy && <ClipNostrResultLines result={result} />}
    </div>
  );
}
