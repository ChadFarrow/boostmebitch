'use client';

// "Sync my bookmarks" (alpha only): when the list is read, merged and sent. The rules are in
// lib/community/bookmark-rules.ts, the note and the signer in lib/nostr/bookmark-list.ts, the
// design in docs/nostr.md, "Clip bookmarks on your other devices".
//
// ONE JOB, one at a time: read what the relays hold, make one list of it and of this device's,
// keep that here, and send it when the relays' list says something else. It runs at the start,
// when the app comes to the front, and some seconds after the last change. A read that proves
// nothing writes nothing. No bookmark waits for any of it: the tap writes to this device.

import { useSyncExternalStore } from 'react';
import { IS_ALPHA } from './beta';
import { BRAND } from './brand';
import { useApp } from './store';
import { storage, subscribeNostrSettings } from './storage';
import { createObservable } from './pubsub';
import { mapLimit } from './util';
import { guidAnsweredMissing, resolvePodcastByGuid, warmPodcastCache } from './podcast-meta';
import { rereadClipBookmarks, subscribeClipBookmarks, takeClipBookmarks } from './clip-bookmarks';
import { bookmarkNoteText, mergeBookmarks, noBookmarks, readBookmarkNote, sameBookmarks, type BookmarkStore, type ClipBookmark } from './community/bookmark-rules';
import {
  BookmarksMovedError, bookmarkStrike, bookmarkSyncOn, openBookmarkList, readBookmarkList, repairBookmarkList, sendBookmarkList, type BookmarkSyncState,
} from './nostr/bookmark-list';
import { SignerQuietError, signerIsThere, signerKind, signerReady } from './nostr/quiet-signer';
import { SignStoppedError } from './nostr/publish';
import { supersedes } from './nostr/read-trust';
import type { NostrIdentity } from './nostr/auth';

/** After the last change. A person who marks three places asks the signer once. */
const QUIET_MS = 10_000;
/** After a send: another device may have sent at the same moment. Both hold every bookmark, so
 *  one more look puts them together. */
const AFTER_SEND_MS = 20_000;
/** A fault of ours must not ask a signer all day. */
const SENDS_AN_HOUR = 30;

/** Why the list on Nostr is not the one on the screen. `soon`: a change goes out in some seconds.
 *  `index`: Podcast Index did not answer. `closed`: another device removed the list. */
export type BookmarkSyncWhy = 'start' | 'soon' | 'index' | 'offline' | 'signer' | 'unread' | 'too-big' | 'limit' | 'closed' | null;
export interface BookmarkSyncStatus { why: BookmarkSyncWhy; /** Bookmarks that stay here: Podcast Index does not know their show. */ here: number }
const START: BookmarkSyncStatus = { why: 'start', here: 0 };
let status = START;
const said = createObservable();
const say = (next: Partial<BookmarkSyncStatus>) => {
  if (Object.entries(next).every(([k, v]) => status[k as keyof BookmarkSyncStatus] === v)) return;
  status = { ...status, ...next };
  said.notify();
};
export const useBookmarkSyncStatus = () => useSyncExternalStore(said.subscribe, () => status, () => START);

const LATER: Partial<Record<NonNullable<BookmarkSyncWhy>, string>> = {
  start: 'The app is looking at the list of your other devices.',
  soon: 'The last change goes to your other devices in a moment.',
  offline: 'They sync when your relays answer.',
  signer: 'They sync when your signer answers.',
  index: 'Some are not on your other devices yet: Podcast Index did not answer. The app tries again.',
  limit: 'They sync later: there were many changes in the last hour.',
  'too-big': 'They do not sync: the list is too big. Remove some bookmarks.',
  unread: 'They do not sync: this version of the app cannot read the list on Nostr. Reload the page to get the newest one.',
};
/** What keeps the list from being the same everywhere, for the switch. Null: nothing. */
export const bookmarkSyncTrouble = ({ why }: BookmarkSyncStatus) => (why && why !== 'start' && why !== 'soon' ? LATER[why] ?? null : null);
const STOPPED = 'Syncing has stopped, because your signer no longer answers by itself: turn “Sync my bookmarks” on again in Settings, Nostr.';

/** Where the bookmarks are, for My clips. `may`: there is a switch to name. */
export function bookmarkPlaceLine(state: BookmarkSyncState, { why, here }: BookmarkSyncStatus, may: boolean): string {
  if (state === 'stopped') return `They are on this device. ${STOPPED}`;
  if (state !== 'on') {
    if (state === 'off' && why === 'closed') return 'They are on this device only: the list was removed from Nostr on another device.';
    return `They are on this device only.${may && state === 'off' ? ' To have them on your other devices, turn on “Sync my bookmarks” in Settings, Nostr.' : ''}`;
  }
  if (why) return `They are on this device. ${LATER[why] ?? ''}`;
  return `They are the same on each device where “Sync my bookmarks” is on.${here ? ` ${here === 1 ? 'One stays on this device only: Podcast Index does not know its show.' : `${here} stay on this device only: Podcast Index does not know their shows.`}` : ''}`;
}

/** With no bookmark on the screen: why there can be some on another device. Null: there are none. */
export function bookmarkEmptyLine(state: BookmarkSyncState, { why }: BookmarkSyncStatus): string | null {
  if (state === 'stopped') return `No bookmarks on this device. ${STOPPED}`;
  if (state !== 'on') return null;
  if (why === 'start') return LATER.start!;
  if (why === 'offline') return 'No bookmarks on this device. Those of your other devices come when your relays answer.';
  if (why === 'signer') return 'No bookmarks on this device. Those of your other devices come when your signer answers.';
  return why === 'unread' ? 'No bookmarks on this device, and this version of the app cannot read the list on Nostr. Reload the page to get the newest one.' : null;
}

let line: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let tries = 0;
let failedAt = 0;
let lookedAt = 0;
let sent: number[] = [];
/** A change of the person that is not on its way yet. */
let waiting = false;

/** A save of the sync itself is no change of the person, so it brings no next look. */
let own = false;
const take = (npub: string, next: (s: BookmarkStore) => BookmarkStore) => {
  own = true;
  try { return takeClipBookmarks(npub, next); } finally { own = false; }
};

function wake(ms: number): void {
  clearTimeout(timer);
  // A change that came in the middle of a look does not wait for the look after that one.
  timer = setTimeout(run, waiting ? Math.min(ms, QUIET_MS) : ms);
}

function run(): void {
  clearTimeout(timer);
  waiting = false;
  lookedAt = Date.now();
  line = line.then(async () => {
    const { identity } = useApp.getState();
    if (!identity || !bookmarkSyncOn(identity.npub)) return;
    for (let i = 0; i < 3; i += 1) if (!(await cycle(identity))) return;
    wake(60_000);
  }).catch((e: unknown) => {
    if (e instanceof SignStoppedError) return;
    console.warn('[bookmark-sync]', (e as Error)?.message ?? e);
    say({ why: 'offline' });
    wake(60_000);
  });
}

/** A silence or a no counts against the signer only when it is there: the relays did answer. */
async function failed(npub: string, e: unknown): Promise<false> {
  if (!(e instanceof SignerQuietError)) throw e;
  failedAt = Date.now();
  if (!e.slept && (await signerIsThere())) bookmarkStrike(npub);
  say({ why: 'signer' });
  wake(300_000);
  return false;
}

/** True: another device wrote meanwhile, so look again. */
async function cycle(identity: NostrIdentity): Promise<boolean> {
  const { npub } = identity;
  const still = () => bookmarkSyncOn(npub);
  const look = navigator.onLine === false ? null : await readBookmarkList(identity).catch(() => null);
  if (!still()) return false;
  if (!look) {
    say({ why: 'offline' });
    // On a phone the radio is late, not broken. After that: the next change, or the next look.
    if (tries < 3) wake([4_000, 15_000, 60_000][tries++]);
    return false;
  }
  tries = 0;
  const signerThere = async () => {
    if (Date.now() - failedAt > 30_000 && (await signerReady())) return true;
    if (still()) { say({ why: 'signer' }); wake(30_000); }
    return false;
  };

  // What the relays hold. Null: no list, or one older than the one that this device knows.
  let theirs: BookmarkStore | null = null;
  const { event } = look;
  const copy = storage.bookmarkCopy.get(npub);
  if (event && (!copy || event.id === copy.id || supersedes(event, copy))) {
    if (!event.content) {
      if (copy?.text) {
        switchBookmarkSyncOff(npub);
        say({ why: 'closed' });
        return false;
      }
    } else {
      let text = event.id === copy?.id ? copy.text : null;
      if (text === null) {
        if (!(await signerThere()) || !still()) return false;
        try { text = await openBookmarkList(identity, event); } catch (e) { return failed(npub, e); }
        if (!still()) return false;
      }
      // Kept also when it cannot be read: a later version of the app can, with no second ask.
      storage.bookmarkCopy.set(npub, { id: event.id, created_at: event.created_at, text });
      theirs = readBookmarkNote(text);
      if (!theirs) { say({ why: 'unread' }); return false; }
    }
  }

  // The relays that answered do not have the list that this app could not read: nothing goes over it.
  if (!theirs && copy?.text && !readBookmarkNote(copy.text)) { say({ why: 'unread' }); return false; }

  const there = new Set(theirs?.marks.map((b) => b.id));
  let mine = take(npub, (s) => (theirs ? mergeBookmarks(s, theirs, Date.now()) : s));
  // A feed that Podcast Index does not know can be a private one, so nothing of it goes out.
  const known = new Map<string, boolean>();
  const feeds = [...new Set(mine.marks.filter((b) => !there.has(b.id)).map((b) => b.feedGuid))];
  await warmPodcastCache(feeds).catch(() => {});
  await mapLimit(feeds, 4, async (g) => {
    const id = (await resolvePodcastByGuid(g).catch(() => null))?.id ?? 0;
    if (id > 0 || guidAnsweredMissing(g)) known.set(g, id > 0);
  });
  if (!still()) return false;
  mine = take(npub, (s) => s);
  const goes = (b: ClipBookmark) => there.has(b.id) || known.get(b.feedGuid) === true;
  const notAsked = mine.marks.some((b) => !there.has(b.id) && !known.has(b.feedGuid));
  say({ here: mine.marks.filter((b) => !there.has(b.id) && known.get(b.feedGuid) === false).length });

  const now = Date.now();
  const text = bookmarkNoteText(mine, goes, now, BRAND.wireName, theirs);
  if (text === null) { say({ why: 'too-big' }); return false; }
  // Removals alone are no reason for a first list.
  const same = theirs ? sameBookmarks(mine, theirs, goes) : !mine.marks.some(goes);
  if (!same) {
    sent = sent.filter((t) => now - t < 3_600_000);
    if (sent.length >= SENDS_AN_HOUR) { say({ why: 'limit' }); wake(600_000); return false; }
    if (!(await signerThere()) || !still()) return false;
    sent.push(now);
    try {
      const e = await sendBookmarkList(identity, text, look, copy?.created_at ?? 0);
      if (still()) storage.bookmarkCopy.set(npub, { id: e.id, created_at: e.created_at, text });
    } catch (e) {
      if (e instanceof BookmarksMovedError) return true;
      return failed(npub, e);
    }
    wake(AFTER_SEND_MS);
  } else {
    repairBookmarkList(npub, look);
    if (notAsked) wake(60_000);
  }
  if (still()) say({ why: notAsked ? 'index' : waiting ? 'soon' : null });
  return false;
}

/** On, after `testBookmarkSigner`. The bookmarks of this device move into the account's list.
 *  False: this browser did not keep the switch, so nothing changed. */
export function switchBookmarkSyncOn(npub: string): boolean {
  if (!storage.bookmarkSync.set(npub, signerKind())) { storage.bookmarkSync.set(npub, null); return false; }
  // As a device that knows no list: an emptied one is no "removed on another device" now.
  storage.bookmarkCopy.set(npub, null);
  const merged = mergeBookmarks(storage.clipBookmarks.get(npub), storage.clipBookmarks.get(null));
  if (storage.clipBookmarks.set(merged, npub)) storage.clipBookmarks.set(noBookmarks(), null);
  rereadClipBookmarks(); // a list that is on the screen now is the other one
  say(START);
  return true;
}

/** Off: nothing is read or written from now on, and the bookmarks stay on this device. */
export function switchBookmarkSyncOff(npub: string): void {
  if (storage.bookmarkSync.get(npub) === null) return;
  const merged = mergeBookmarks(storage.clipBookmarks.get(null), storage.clipBookmarks.get(npub));
  if (storage.clipBookmarks.set(merged, null)) storage.clipBookmarks.set(null, npub);
  storage.bookmarkCopy.set(npub, null);
  storage.bookmarkSync.set(npub, null);
  rereadClipBookmarks();
  say(START);
}

const isOn = () => { const n = storage.npub.get(); return IS_ALPHA && !!n && bookmarkSyncOn(n); };
/** The person looks at the list, or comes back to the app: look now, not in ten seconds. */
export function lookForBookmarks(): void {
  // The app goes to the back: a change goes out now, since the page may not run again.
  if (document.visibilityState === 'hidden') { if (waiting && isOn()) run(); return; }
  if (Date.now() - lookedAt > 5_000 && isOn()) run();
}

/** Mounted once, by `<Player>`. Nothing at all outside alpha. */
export function startBookmarkSync(): (() => void) | undefined {
  if (!IS_ALPHA) return;
  const stops = [
    useApp.subscribe((s, prev) => {
      if (s.identity?.npub === prev.identity?.npub) return;
      clearTimeout(timer);
      tries = 0; failedAt = 0;
      say(START);
      if (s.identity) run();
    }),
    subscribeClipBookmarks(() => { if (!own && isOn()) { waiting = true; if (!bookmarkSyncTrouble(status)) say({ why: 'soon' }); wake(QUIET_MS); } }),
  ];
  let on = isOn();
  stops.push(subscribeNostrSettings(() => {
    const now = isOn();
    if (now && !on) run();
    on = now;
  }));
  if (useApp.getState().identity) run();
  const events = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'focus'], [window, 'online']] as const;
  for (const [at, name] of events) at.addEventListener(name, lookForBookmarks);
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
    for (const [at, name] of events) at.removeEventListener(name, lookForBookmarks);
  };
}
