'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';
import { hydrateMutes, hydrateSettings, listDecryptDefault, listDecryptOnLoadOk, nowSyncState, queueSwitchFor, queueSyncState, setNowSync, bookmarkSyncState, testBookmarkSigner, testQueueSigner, testSigner, type BookmarkSyncState, type NostrIdentity, type NowSyncState, type QueueSyncState } from './nostr';
import { placeChosen, siteSwitched } from './nostr/site-settings-run';
import { switchBookmarkSyncOff, switchBookmarkSyncOn, useBookmarkSyncStatus, type BookmarkSyncStatus } from './bookmark-sync-run';
import { storage, subscribeNostrSettings, type NostrSyncId } from './storage';
import {
  queueChangesWaiting, queueSyncStatus, queueSyncStatusOnServer, runQueueSync, subscribeQueueSync, switchQueueSyncOff, switchQueueSyncOn, type QueueSyncStatus,
} from './queue-sync-run';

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
    if (id === 'settings') siteSwitched(npub);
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

/** Counts the signer tests, for every mount of the row: RESET TO DEFAULTS draws a new one. */
let nowSyncTest = 0;
export const stopNowSyncTest = () => { nowSyncTest += 1; };

/**
 * "Keep my place on my other devices" (alpha only). It comes on only after the signer
 * answered by itself (`testSigner`): `said` is what that test found. A press during the test
 * stops it.
 */
export function useNowSync(identity: NostrIdentity):
  { state: NowSyncState; said: 'testing' | 'asks' | 'no' | null; press: () => void; thisVisitOnly: boolean } {
  const { npub } = identity;
  const state = useSyncExternalStore(subscribeNostrSettings, () => nowSyncState(npub), () => 'off' as const);
  const [said, setSaid] = useState<'testing' | 'asks' | 'no' | null>(null);
  const [lost, setLost] = useState(false);
  const press = () => {
    const id = ++nowSyncTest;
    if (said === 'testing' || state === 'on') {
      setSaid(null); setNowSync(npub, false);
      // A test that a person stops says nothing about the other devices.
      if (state === 'on') placeChosen(npub, false);
      return;
    }
    setSaid('testing');
    void testSigner(identity).then((r) => {
      if (id !== nowSyncTest || storage.npub.get() !== npub) return;
      setSaid(r === 'ok' ? null : r);
      if (r !== 'ok') return;
      setLost(!setNowSync(npub, true));
      placeChosen(npub, true);
    });
  };
  return { state, said, press, thisVisitOnly: lost };
}

let bookmarkSyncTest = 0;
export const stopBookmarkSyncTest = () => { bookmarkSyncTest += 1; };

/** "Sync my bookmarks" (alpha only): on only where the signer answers by itself, as
 *  `useNowSync`. A press during the test stops it. */
export function useBookmarkSync(identity: NostrIdentity):
  { state: BookmarkSyncState; status: BookmarkSyncStatus; said: 'testing' | 'asks' | 'no' | 'full' | null; press: () => void } {
  const { npub } = identity;
  const state = useSyncExternalStore(subscribeNostrSettings, () => bookmarkSyncState(npub), () => 'off' as const);
  const status = useBookmarkSyncStatus();
  const [said, setSaid] = useState<'testing' | 'asks' | 'no' | 'full' | null>(null);
  const press = () => {
    const id = ++bookmarkSyncTest;
    if (said === 'testing') { setSaid(null); return; }
    if (state === 'on') { setSaid(null); switchBookmarkSyncOff(npub); return; }
    setSaid('testing');
    void testBookmarkSigner(identity).then((r) => {
      if (id !== bookmarkSyncTest || storage.npub.get() !== npub) return;
      setSaid(r !== 'ok' ? r : switchBookmarkSyncOn(npub) ? null : 'full');
    });
  };
  return { state, status, said, press };
}

let queueSyncTest = 0;
export const stopQueueSyncTest = () => { queueSyncTest += 1; };

/** The state of "Sync my queue", for every surface that says something about it. */
export function useQueueSyncState(npub: string | null | undefined): { state: QueueSyncState; status: QueueSyncStatus; waiting: number } {
  const state = useSyncExternalStore(subscribeNostrSettings, () => (npub ? queueSyncState(npub) : 'off'), () => 'off' as const);
  const status = useSyncExternalStore(subscribeQueueSync, queueSyncStatus, queueSyncStatusOnServer);
  const waiting = useSyncExternalStore(subscribeQueueSync, () => (npub && state !== 'off' ? queueChangesWaiting(npub) : 0), () => 0);
  return { state, status, waiting };
}

/**
 * "Sync my queue" (alpha only). A signer that answers by itself turns it on; one that asks
 * each time, and Amber, get it with the SYNC QUEUE button: then only a press asks the signer.
 * A press during the test stops it.
 */
export function useQueueSync(identity: NostrIdentity) {
  const { npub } = identity;
  const { state, status, waiting } = useQueueSyncState(npub);
  const [said, setSaid] = useState<'testing' | 'no' | 'full' | null>(null);
  const turnOn = (value: string) => setSaid(switchQueueSyncOn(npub, value) ? null : 'full');
  const press = () => {
    const id = ++queueSyncTest;
    if (said === 'testing') { setSaid(null); return; }
    if (state === 'on' || state === 'press') { setSaid(null); switchQueueSyncOff(npub); return; }
    // Amber opens as its own app for each request: no test, only the button.
    if (storage.signer.get() === 'amber') { turnOn('press'); return; }
    setSaid('testing');
    void testQueueSigner(identity).then((r) => {
      if (id !== queueSyncTest || storage.npub.get() !== npub) return;
      if (r === 'no') setSaid('no'); else turnOn(queueSwitchFor(r));
    });
  };
  /** Off with no test: the way out of `stopped`, whose switch turns it on again. */
  const off = () => { queueSyncTest += 1; setSaid(null); switchQueueSyncOff(npub); };
  return { state, status, waiting, said, press, off, sync: () => void runQueueSync(true) };
}
