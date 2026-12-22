'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';
import { hydrateMutes, hydrateSettings, listDecryptDefault, listDecryptOnLoadOk, type NostrIdentity } from './nostr';
import { storage, subscribeNostrSettings, type NostrSyncId } from './storage';

// The switches of "Nostr settings" that decide what the app reads and sends BY ITSELF, live.
// Each value is per account on this device. `thisVisitOnly`: the last change did not reach
// disk (a full or blocked store, docs/storage.md), so a reload brings the old value back.

/**
 * "Mute list" and "App settings" (`storage.nostrSync`). Both directions run the same
 * hydration, which reads the switch itself: off, it stops what is on its way and says
 * nothing more about Nostr; on, it reads what the relays hold FIRST, puts the changes made
 * here meanwhile into it, and sends only those (docs/nostr.md, "Nostr settings").
 */
export function useNostrSync(id: NostrSyncId, identity: NostrIdentity):
  [on: boolean, set: (v: boolean) => void, thisVisitOnly: boolean] {
  const { npub } = identity;
  const on = useSyncExternalStore(subscribeNostrSettings, () => storage.nostrSync.on(id, npub), () => true);
  const [lost, setLost] = useState<string | null>(null);
  const set = useCallback((v: boolean) => {
    setLost(storage.nostrSync.set(id, npub, v) ? null : npub);
    // Each reports its own state (the notices); a failure here is not the switch's.
    void (id === 'mutes' ? hydrateMutes(identity) : hydrateSettings(identity, v ? 'on' : 'load')).catch(() => {});
  }, [id, npub, identity]);
  return [on, set, lost !== null && lost === npub];
}

/**
 * "Open my private lists by themselves" (`storage.listUnlock`), one value for the Reading
 * group of "Nostr settings" and for "Keys & private lists". `asked`: the person pressed
 * "load" on a notice, which is what the second place exists to take back.
 */
export function useListUnlock(npub: string):
  { on: boolean; asked: boolean; set: (v: boolean) => void; thisVisitOnly: boolean } {
  const on = useSyncExternalStore(subscribeNostrSettings, () => listDecryptOnLoadOk(npub), () => false);
  const asked = useSyncExternalStore(subscribeNostrSettings, () => storage.listUnlock.get(npub), () => false);
  const [lost, setLost] = useState<string | null>(null);
  const set = useCallback((v: boolean) => {
    // Back at the signer's own default is "never chosen", not one more choice to remember.
    if (v === listDecryptDefault()) { storage.listUnlock.clear(npub); setLost(null); return; }
    setLost(storage.listUnlock.set(npub, v) ? null : npub);
  }, [npub]);
  return { on, asked, set, thisVisitOnly: lost !== null && lost === npub };
}
