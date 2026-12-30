'use client';
import { useId, useState } from 'react';
import { BRAND } from '@/lib/brand';
import { POST_AS, notPicked, postsSay, postsWord, rowUnder, topOf, type PostAs } from '@/lib/nostr-posts';
import { nostrSendType } from '@/lib/nostr-send';
import { setAllPosts, setPost, useNostrPosts, type NostrPostRow } from '@/lib/use-nostr-posts';
import { storage } from '@/lib/storage';
import { StreamedSatsNote } from '../boost-modal/share-nostr-picker';
import { RowChevron } from '../menu-row';
import { Segmented } from '../settings/parts';
import { DEVICE_ONLY } from './site-settings';
import { useStreamRecords } from './stream-record-choice';

const NAMES: Record<PostAs, string> = { self: 'My feed', site: 'Anonymous', none: 'None' };
/** The heads of the table's columns, 60px wide. A screen reader hears `NAMES` with each box. */
const HEADS: Record<PostAs, string> = { self: 'Mine', site: 'Anon', none: 'None' };
const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_repeat(3,60px)]';
const SMALL = 'text-[0.8125rem] leading-normal text-muted';

/** A row's name, what goes out, and one line on what its choice costs or needs. */
function rowWords(row: NostrPostRow): { label: string; what: string; note?: string } {
  if (row.kind === 'boosts') {
    return {
      label: 'Boosts', what: 'a note people see',
      note: row.as === 'site' ? 'An Anonymous boost note costs 1% of the boost + network fee.' : undefined,
    };
  }
  if (row.kind === 'streamed') return { label: 'Streamed sats', what: 'a quiet record, not in timelines' };
  const type = nostrSendType(row.kind);
  return { label: type.row, what: type.what };
}

/**
 * "What I post to Nostr": one choice for boosts, streamed sats and playlists, and under "Fine tune"
 * the same three for each of them (Chad, 2026-12-30). The top is read from the rows and holds
 * nothing itself: lib/nostr-posts.ts has the rules and the words, docs/nostr.md the reasons.
 *
 * **What a press makes public stands here before it**: the text under the buttons names every kind in
 * every state, and the line below it says what a record of streamed sats tells. A post cannot be
 * taken back.
 */
export function PostChoice({ npub }: { npub: string }) {
  const id = useId();
  const rows = useNostrPosts(npub);
  const [open, setOpen] = useState(false);
  // A press that did not reach the disk, told until something changes.
  const [lost, setLost] = useState<string | null>(null);
  const top = topOf(rows);
  const mine = top === 'self';
  const { held, waiting, named } = useStreamRecords(npub, mine ? 'Press My feed to try again.' : `${open ? 'Press' : 'Open Fine tune and press'} My feed for streamed sats to try again.`);
  const streamed = rows.find((r) => r.kind === 'streamed');
  if (!rows.length) return null;

  const says = postsSay(rows, BRAND.displayName);
  const drawn = JSON.stringify(rows.map((r) => r.as));
  const keep = (as: (row: NostrPostRow) => PostAs, landed: boolean) => setLost(landed ? null : JSON.stringify(rows.map(as)));
  const pressTop = (as: PostAs) => {
    const landed = setAllPosts(npub, rows, as);
    keep((r) => rowUnder(r, as), landed);
  };
  const pressRow = (row: NostrPostRow, as: PostAs) => {
    const landed = setPost(npub, row.kind, as);
    keep((r) => (r === row ? as : r.as), landed);
  };

  // In the table while it is open, else under the text: never lost behind a closed row.
  const noMine = !!streamed && !streamed.can.includes('self');
  const lines = streamed && (
    <div className="space-y-1" data-stream-record>
      <p role="status" className={held ? 'text-nostr' : ''}>{[held, waiting].filter(Boolean).join(' ')}</p>
      {named && <p data-posts-named>Each streamed payment still shows your name and Nostr key to the people you pay (Wallet and payments).</p>}
      {!held && noMine && (open || mine) && <p>Streamed sats can’t go out in your name with Amber: it would open for each payment.</p>}
      {!held && streamed.goes === 'self' && storage.signer.get() !== 'local' && (
        <p>If your signer asks for kind 3369, choose “always allow”.</p>
      )}
    </div>
  );

  return (
    <div data-posts={top ?? (notPicked(rows) ? 'not-picked' : 'mix')}>
      <div className="pt-3.5 pb-3.5">
        <p id={`${id}-top`} className="text-base leading-snug">What I post to Nostr</p>
        <Segmented
          labelledBy={`${id}-top`}
          options={POST_AS.map((v) => ({ value: v, label: NAMES[v] }))}
          value={top}
          onChange={pressTop}
          tone="nostr"
        />
        <div className={`${SMALL} mt-2.5 space-y-1`}>
          <p role="status" data-posts-say>
            <span className="text-bone">{says.lead}</span> {says.rest}
            {lost === drawn && <span className="text-nostr"> This visit only: this browser did not keep it.</span>}
          </p>
          <p data-posts-public>
            Posts are public for good.{streamed && ' Streamed sats say what you heard, when and what you paid.'}
            {!open && rows[0].as === 'site' && ' An Anonymous boost note costs 1% of the boost + network fee.'}
          </p>
          {!open && lines}
          {top === 'site' && !streamed && <StreamedSatsNote anonymous />}
        </div>
      </div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={`${id}-table`}
        data-fine-tune
        className={`w-full min-h-[52px] py-2 flex flex-wrap items-center gap-x-3 text-left text-base leading-snug border-t border-bone/15 ${open ? '' : 'border-b'} [@media(hover:hover)]:hover:bg-bone/5`}
      >
        <span className="flex-1">Fine tune</span>
        <span className="flex items-center gap-3">
          <span className={SMALL}>{top ? 'all the same' : postsWord(rows)}</span>
          <RowChevron open={open} />
        </span>
      </button>
      {open && (
        <div id={`${id}-table`} data-posts-table className="border-b border-bone/15">
          {/* Each box has its column's name in its own. */}
          <div aria-hidden className={`${COLUMNS} pb-1 text-[0.6875rem] uppercase tracking-[0.04em] text-muted text-center`}>
            <span />
            {POST_AS.map((as) => <span key={as}>{HEADS[as]}</span>)}
          </div>
          {rows.map((row) => (
            <Row key={row.kind} id={`${id}-${row.kind}`} row={row} onPick={(as) => pressRow(row, as)}>
              {row.kind === 'streamed' && lines}
              {row.kind === 'boosts' && row.as === 'site' && top !== 'site' && !named && <StreamedSatsNote anonymous />}
            </Row>
          ))}
        </div>
      )}
    </div>
  );
}

/** One kind: a radio group of three boxes. The whole cell is the target, 60 by 44 or more. */
function Row({ id, row, onPick, children }: { id: string; row: NostrPostRow; onPick: (as: PostAs) => void; children?: React.ReactNode }) {
  const { label, what, note } = rowWords(row);
  return (
    <div data-choice={row.kind} className="border-t border-bone/15">
      <div role="radiogroup" aria-labelledby={id} aria-describedby={`${id}-what`} className={COLUMNS}>
        <div className="py-2.5 pr-1.5 min-w-0">
          <span id={id} className="block text-sm leading-snug">{label}</span>
          <span id={`${id}-what`} className="block text-xs leading-snug text-muted mt-0.5">
            {what}
            {/* Boosts and playlists go to the person's other devices with "My settings", this one does not. */}
            {row.kind === 'streamed' && DEVICE_ONLY && <span className="block" data-device-only>{DEVICE_ONLY}</span>}
          </span>
        </div>
        {POST_AS.map((as) => (row.can.includes(as) ? (
          <label key={as} className="relative min-h-11 flex items-center justify-center cursor-pointer [@media(hover:hover)]:hover:bg-bone/5">
            <input
              type="radio"
              name={id}
              value={as}
              checked={row.as === as}
              aria-label={`${label}: ${NAMES[as]}`}
              onChange={() => onPick(as)}
              // A press on the box that is on counts too: it asks a signer again after its no. The
              // space bar makes no click there.
              onClick={() => { if (row.as === as) onPick(as); }}
              onKeyDown={(e) => { if (e.key === ' ' && row.as === as) onPick(as); }}
              className="peer sr-only"
            />
            <span aria-hidden className="w-[26px] h-[26px] border border-bone/55 flex items-center justify-center text-[13px] leading-none peer-checked:border-nostr peer-checked:text-nostr peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-bolt">
              {row.as === as && '◆'}
            </span>
          </label>
        ) : (
          <span key={as} className="flex items-center justify-center text-muted">
            <span aria-hidden>–</span>
            <span className="sr-only">{NAMES[as]}: not possible</span>
          </span>
        )))}
      </div>
      {(note || children) && (
        // The line that a screen reader hears change is there while it is empty.
        <div className={`${SMALL} space-y-1 [&:has(p:not(:empty))]:pb-2.5`}>
          {note && <p>{note}</p>}
          {children}
        </div>
      )}
    </div>
  );
}
