'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { storage, subscribeNostrSend } from './storage';
import { maySendToNostr, type NostrSendTypeId } from './nostr-send';

/**
 * "Also send to Nostr" for one type and one account, live: the box in a form and the switch
 * on "Posting to Nostr" are the same value, and a change in one shows in the other at once
 * (both can be on screen: the account menu opens over the form). Another tab's change shows
 * at its next render. `false` on the server, signed out, and where the type is not offered.
 */
export function useNostrSend(id: NostrSendTypeId, npub: string | null | undefined): [boolean, (v: boolean) => void] {
  const on = useSyncExternalStore(subscribeNostrSend, () => maySendToNostr(id, npub), () => false);
  const set = useCallback((v: boolean) => { if (npub) storage.nostrSend.set(id, npub, v); }, [id, npub]);
  return [on, set];
}
