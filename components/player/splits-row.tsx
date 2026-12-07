'use client';
import type { ValueBlock } from '@/lib/types';
import type { SplitsShown } from '@/lib/util';
import { BoltIcon } from '../icons';
import { ValueSplitRows } from '../value-split-rows';

/** A share as the row prints it: 99 → "99%", 0.5 → "0.5%", 66.6999… → "66.7%". */
function pct(n: number): string {
  return `${Number(n.toFixed(2))}%`;
}

/**
 * The now-playing screen's splits row: who a boost pressed THIS SECOND pays.
 *
 * It follows playback. Inside a `<podcast:valueTimeSplit>` window it lists the
 * song's recipients under the song's share, then the show's under the rest,
 * and it changes as playback enters and leaves each window, with no tap (Chad,
 * 2026-12-07: "I'd like to see it change as the VTS changes"). Outside a window
 * it is the row it always was: the show's block, "Splits to N recipients".
 *
 * `shown` is `splitsShownAt` (`lib/util.ts`, pinned by `check:vts`), which copies
 * the boost modal's rule for which song a boost pays and how the shares divide,
 * so the row and the payment cannot name different people. The two blocks stay
 * two lists, each with its own authored weights: merging them, or scaling the
 * weights by the share, would print numbers no feed wrote.
 *
 * The button is the same `h-11` element in every state, so a window starting or
 * ending changes its words and never its height: a row that came and went would
 * move the list under it on every song (the jump of 2026-11-13, docs/ui.md).
 */
export function SplitsRow({
  value,
  showTitle,
  shown,
  open,
  onToggle,
}: {
  /** The SHOW's block — `boostGate(...).value`, the host leg of every boost. */
  value: ValueBlock;
  showTitle: string;
  shown: SplitsShown;
  open: boolean;
  onToggle: () => void;
}) {
  const count = value.recipients.length;
  const showLabel = `Splits to ${count} recipient${count === 1 ? '' : 's'}`;
  const songTitle = shown.kind === 'track' ? shown.split.title?.trim() || 'this song' : '';
  const label =
    shown.kind === 'track' ? `Splits: ${songTitle}`
    : shown.kind === 'pending' ? 'Checking splits…'
    : showLabel;

  return (
    <div className="-mt-1 border-t border-bone/10" data-splits-row={shown.kind}>
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-2 h-11 text-xs text-muted hover:text-bone transition"
        aria-expanded={open}
        aria-busy={shown.kind === 'pending' || undefined}
      >
        <BoltIcon className={`w-3.5 h-3.5 flex-shrink-0 ${shown.kind === 'pending' ? 'text-bolt/40' : 'text-bolt'}`} />
        <span className="min-w-0 truncate">{label}</span>
        <span aria-hidden className={`ml-auto transition-transform ${open ? 'rotate-180' : ''}`}>▾</span>
      </button>
      {open && shown.kind === 'track' && (
        <div className="space-y-4 pb-3">
          <section data-splits-group="song">
            <p className="mb-2 text-[11px] text-muted break-words">
              <span className="text-bone">{songTitle}</span> gets {pct(shown.trackPct)}
            </p>
            <ValueSplitRows value={shown.split.value!} />
          </section>
          {shown.hostPct > 0 && (
            <section data-splits-group="show">
              <p className="mb-2 text-[11px] text-muted break-words">
                <span className="text-bone">{showTitle}</span> gets {pct(shown.hostPct)}
              </p>
              <ValueSplitRows value={value} />
            </section>
          )}
        </div>
      )}
      {open && shown.kind !== 'track' && shown.kind !== 'pending' && (
        <div className="pb-3">
          {shown.kind === 'unresolved' && (
            <p className="mb-2 text-[11px] text-muted" data-splits-note>
              This song has no split we can read, so a boost pays the show.
            </p>
          )}
          {shown.kind === 'unread' && (
            <p className="mb-2 text-[11px] text-muted" data-splits-note>
              Could not read this song&rsquo;s split. BOOST checks again when it opens.
            </p>
          )}
          <ValueSplitRows value={value} className="space-y-2" />
        </div>
      )}
    </div>
  );
}
