'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';
import { storage, subscribeNostrSend } from './storage';
import { maySendToNostr, type NostrSendTypeId } from './nostr-send';

/**
 * "Also send to Nostr" for one type and one account, live: the box in a form and the switch
 * on "Posting to Nostr" are the same value, and a change in one shows in the other at once
 * (both can be on screen: the account menu opens over the form). Another tab's change shows
 * at its next render. `false` on the server, signed out, and where the type is not offered.
 *
 * `thisVisitOnly`: this control's last change did not reach disk (a full or blocked store,
 * docs/storage.md): it holds for this visit, and a reload brings back the old value. The
 * caller says so beside the control, so a box that comes back is not a surprise.
 */
export function useNostrSend(id: NostrSendTypeId, npub: string | null | undefined):
  [on: boolean, set: (v: boolean) => void, thisVisitOnly: boolean] {
  const on = useSyncExternalStore(subscribeNostrSend, () => maySendToNostr(id, npub), () => false);
  const [lost, setLost] = useState<string | null>(null);
  const set = useCallback((v: boolean) => {
    if (!npub) return;
    const landed = storage.nostrSend.set(id, npub, v);
    setLost(landed ? null : npub);
  }, [id, npub]);
  return [on, set, lost !== null && lost === npub];
}
