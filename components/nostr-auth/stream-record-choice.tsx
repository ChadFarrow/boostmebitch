'use client';
import { useState, useSyncExternalStore } from 'react';
import { BRAND } from '@/lib/brand';
import { quietEnd, quietWaiting, subscribeQuietRecords } from '@/lib/nostr/quiet-record-run';
import { signerKind } from '@/lib/nostr/quiet-signer';
import type { RecordAs } from '@/lib/nostr/quiet-record';
import { storage, subscribeStreamName, subscribeStreamRecordAs } from '@/lib/storage';
import { ChoiceRow } from '../settings/parts';

const NAMES: Record<RecordAs, string> = { self: 'My feed', site: 'Anonymous', none: 'None' };

/**
 * "When I stream sats": the public record of each streamed payment, kind 3369 (alpha only,
 * docs/value-playback.md). The same three as "When I boost" (Chad, 2026-12-30), and it starts on
 * None. Signed out there is no key of the person's own, so there are two.
 *
 * **What each choice makes public stands here BEFORE it is pressed**, whatever is chosen now: a
 * record cannot be taken back. When something holds the records back, the first line says what:
 * `recordAs`, `recordBy` and `signOne` (lib/nostr/quiet-record-run.ts) mirror these states.
 */
export function StreamRecordChoice({ npub }: { npub: string | null }) {
  const chosen = useSyncExternalStore(subscribeStreamRecordAs, () => storage.streamRecordAs.get(npub), () => null);
  const name = useSyncExternalStore(subscribeStreamName, () => storage.streamName.get(), () => 'name');
  const end = useSyncExternalStore(subscribeQuietRecords, quietEnd, () => null);
  const waiting = useSyncExternalStore(subscribeQuietRecords, () => quietWaiting(npub), () => 0);
  const [kept, setKept] = useState(true);
  const amber = !!npub && signerKind() === 'amber';
  const value = chosen ?? 'none';
  const self = value === 'self';
  const held = value === 'none' ? null
    : name === 'none' ? 'Nothing goes out: the name on streamed payments is “None” (Wallet and payments).'
      : self && name === 'anonymous' ? 'These records go out as Anonymous: the name on streamed payments is “Anonymous” (Wallet and payments).'
        : self && amber ? 'Nothing goes out: Amber would open for each streamed payment. Choose Anonymous or None.'
          : self && end === 'no' ? 'Stopped: your signer said no. Press My feed to try again.'
            : self && end === 'other' ? 'Your signer answered with another account. Change the account there. The app asks again the next time you open it.'
              : self && end === 'silent' ? 'Your signer did not answer. The app asks again the next time you open it.'
                : end === 'relays' ? `${self ? 'Your relays' : 'The relays'} refused these records. The app tries again the next time you open it.` : null;
  const now = held
    ?? (value === 'none' ? 'No record goes out. Your sats still stream.'
      : `Each streamed payment makes a public record${self && signerKind() !== 'local' ? '. If your signer asks each time, choose “always allow” there for kind 3369' : ''}.`);
  return (
    <ChoiceRow
      id="streamed"
      glyph="≋"
      label="When I stream sats"
      options={(npub ? ['self', 'site', 'none'] as const : ['site', 'none'] as const).map((v) => ({
        value: v, label: NAMES[v], disabled: v === 'self' && amber && !self,
      }))}
      value={value}
      onChange={(v) => setKept(storage.streamRecordAs.set(npub, v))}
      tone="nostr"
    >
      <div className="text-[0.8125rem] leading-normal text-muted mt-2 space-y-2" data-stream-record>
        <p role="status" className={held ? 'text-nostr' : 'text-bone'}>
          {now}
          {waiting > 0 && ` ${waiting} ${waiting === 1 ? 'record' : 'records'} not sent yet.${held ? '' : ' The app tries again by itself.'}`}
          {!kept && ' This visit only: this browser did not keep it.'}
        </p>
        {npub && (
          <p>
            <span className="text-bone">My feed</span>: signed with your key. It says what you
            listened to, when, what you paid, and the name on your boosts.
            {amber && ' Not with Amber: it would open for each payment.'}
          </p>
        )}
        <p>
          <span className="text-bone">Anonymous</span>: signed by {BRAND.domain}. It says what was
          paid, where you heard it (show, episode or playlist), how much and when. It has no name
          and no key of yours.
        </p>
        <p>
          {npub ? 'Both are public for good. They do not show in a timeline, but anyone can look them up.'
            : 'It is public for good. It does not show in a timeline, but anyone can look it up.'}
        </p>
      </div>
    </ChoiceRow>
  );
}
