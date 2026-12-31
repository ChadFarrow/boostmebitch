'use client';
import { useState, useSyncExternalStore } from 'react';
import { BRAND } from '@/lib/brand';
import { quietEnd, quietWaiting, subscribeQuietRecords } from '@/lib/nostr/quiet-record-run';
import type { RecordAs } from '@/lib/nostr/quiet-record';
import { storage, subscribeStreamName, subscribeStreamRecordAs } from '@/lib/storage';
import { ChoiceRow } from '../settings/parts';

/**
 * What holds back the public records of streamed payments (kind 3369, alpha only,
 * docs/value-playback.md) of this account, or null, and how many wait. `recordAs`, `recordBy` and
 * `signOne` (lib/nostr/quiet-record-run.ts) mirror these states. `again`: the press that asks a
 * signer once more after its no, in the words of the screen. `named`: the record is Anonymous and
 * the payment itself is not, which a person can take for one thing.
 */
export function useStreamRecords(npub: string | null, again = ''): { held: string | null; waiting: string; named: boolean } {
  const value = useSyncExternalStore(subscribeStreamRecordAs, () => storage.streamRecordAs.get(npub) ?? 'none', () => 'none');
  const name = useSyncExternalStore(subscribeStreamName, () => storage.streamName.get(), () => 'name');
  const end = useSyncExternalStore(subscribeQuietRecords, quietEnd, () => null);
  const count = useSyncExternalStore(subscribeQuietRecords, () => quietWaiting(npub), () => 0);
  // Whose records they are after the name on the payments: that name makes them less, never more.
  const self = value === 'self' && name === 'name';
  const amber = !!npub && storage.signer.get() === 'amber';
  const not = 'Streamed sats are not posted';
  const held = value === 'none' ? null
    : name === 'none' ? `${not}: the name on streamed payments is “None” (Wallet and payments).`
      : self && amber ? `${not} with Amber: it would open for each payment.`
        : self && end === 'no' ? `${not}: your signer said no. ${again}`
          : self && end === 'other' ? `${not}: your signer answered with another account. Change the account there. The app asks again the next time you open it.`
            : self && end === 'silent' ? `${not}: your signer did not answer. The app asks again the next time you open it.`
              : end === 'relays' ? `${not}: ${self ? 'your' : 'the'} relays refused them. The app tries again the next time you open it.`
                : value === 'self' && !self ? 'Streamed sats go out as Anonymous, because the name on streamed payments is “Anonymous” (Wallet and payments).' : null;
  return {
    held, named: value === 'site' && name === 'name',
    waiting: count ? `${count} ${count === 1 ? 'record' : 'records'} not sent yet.${held ? '' : ' The app tries again by itself.'}` : '',
  };
}

/**
 * "When I stream sats", signed out: the site signs the public record of each streamed payment, or
 * nobody does. It starts on None. The one kind that a person without an account can choose here, so
 * there is no choice for all posts (`<PostChoice>`). **What it makes public stands here BEFORE it is
 * pressed**: a record cannot be taken back.
 */
export function GuestStreamChoice() {
  const value = useSyncExternalStore<RecordAs>(subscribeStreamRecordAs, () => storage.streamRecordAs.get(null) ?? 'none', () => 'none');
  const { held, waiting } = useStreamRecords(null);
  const [kept, setKept] = useState(true);
  return (
    <ChoiceRow
      id="streamed"
      glyph="≋"
      label="When I stream sats"
      options={[{ value: 'site', label: 'Anonymous' }, { value: 'none', label: 'None' }]}
      value={value}
      onChange={(v) => setKept(storage.streamRecordAs.set(null, v))}
      tone="nostr"
    >
      <div className="text-[0.8125rem] leading-normal text-muted mt-2 space-y-2" data-stream-record>
        <p role="status" className={held ? 'text-nostr' : 'text-bone'}>
          {held ?? (value === 'none' ? 'No record goes out. Your sats still stream.' : 'Each streamed payment makes a public record.')}
          {waiting && ` ${waiting}`}
          {!kept && ' This visit only: this browser did not keep it.'}
        </p>
        <p>
          <span className="text-bone">Anonymous</span>: signed by {BRAND.domain}. It says what was
          paid, where you heard it (show, episode or playlist), how much and when. It has no name
          and no key of yours.
        </p>
        <p>It is public for good. It does not show in a timeline, but anyone can look it up.</p>
      </div>
    </ChoiceRow>
  );
}
