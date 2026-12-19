'use client';
import { boostOutcomeText, type BoostOutcome } from '@/lib/util';

/**
 * The line at the top of a boost window once the payments are done and not
 * everyone was paid: "20 of 420 sats paid. CityBeach and DV were not paid."
 *
 * The ✗ beside each payee and the reason under the list were always there, at
 * the bottom of a sheet that closed itself after 1.5 s whenever one leg had
 * paid. A sender heard the chime and never knew (Chad, 2026-12-18).
 *
 * `sticky`, because SEND is in the sticky footer: the press can come from
 * anywhere in the sheet, and on a phone the top is often scrolled away. It must
 * stay a direct child of <ModalShell>, whose card is the scroll box, and come
 * after the header, or it covers the ×.
 *
 * The box is always in the tree, so a screen reader hears the text arrive.
 */
export function OutcomeLine({ outcome }: { outcome: BoostOutcome | null }) {
  // `?` legs alone are not a failure: the colour <LightningStatus> gives them.
  const failed = !!outcome && outcome.unpaid.length + outcome.partly.length > 0;
  return (
    <div role="status" data-boost-outcome className={outcome ? 'sticky top-0 z-[5] bg-ink' : undefined}>
      {outcome && (
        <p
          className={`px-5 py-3 border-b text-sm text-bone leading-snug break-words ${
            failed ? 'border-nostr/40 bg-nostr/10' : 'border-bolt/40 bg-bolt/10'
          }`}
        >
          {boostOutcomeText(outcome)}
        </p>
      )}
    </div>
  );
}
