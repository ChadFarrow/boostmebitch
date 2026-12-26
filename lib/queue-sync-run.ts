'use client';

// "Sync my queue" (alpha only): the part between Up Next on this device and the list on Nostr.
// The rules are lib/queue-sync.ts, the event and the signer lib/nostr/queue-list.ts, the hook in
// the store lib/queue-log.ts, the design docs/nostr.md, "The queue on your other devices".
//
// ONE CYCLE at a time (`inLine`, and `navigator.locks` for the other tabs): read the relays, put
// this device's own changes into the list that is there, show it, send it when it changed. The
// queue on screen never waits for it, and it never touches the sound: what plays goes on.
//
// It never takes "I could not read" for "empty". Every way out of a cycle that is not a plan
// leaves the queue and the log as they are, and says why (`queueSyncStatus`).

import { IS_ALPHA } from './beta';
import { useApp } from './store';
import { storage, subscribeNostrSettings, type QueueLog } from './storage';
import { createObservable } from './pubsub';
import { subscribeQueueLog } from './queue-log';
import { guidAnsweredMissing, loadEpisodeFromFeed, resolveEpisodeByGuid, resolvePodcastByGuid } from './podcast-meta';
import { isPlayableRow, mapLimit, queueRowKey, queueShowFor, randomId, syncPairOf, trimForQueue } from './util';
import { addedTo, entriesOf, firstLog, joinRows, newer, pairKey, plan, settle, wholeLog, type Change, type Pair, type PlanStatus } from './queue-sync';
import {
  openQueueList, queueStrike, queueSyncState, QueueMovedError, queueRelays, readQueueList, resendQueueList, sendQueueList, watchQueueList,
  type QueueLook,
} from './nostr/queue-list';
import { SignerQuietError, signerIsThere, signerReady } from './nostr/quiet-signer';
import type { NostrIdentity } from './nostr/auth';
import type { QueueItem } from './types';
import type { Event } from 'nostr-tools';

const nowSec = () => Math.floor(Date.now() / 1000);

/** What the row on "Nostr settings" and Up Next say. `closed`: another device removed the list. */
export interface QueueSyncStatus {
  busy: boolean;
  why: 'offline' | 'signer' | 'relays' | 'closed' | Extract<PlanStatus, 'unopened' | 'ahead' | 'too-big'> | null;
  /** How many episodes of this device the first join put on the list. */
  joined: number;
  /** Pairs that Podcast Index does not know: they stay here (`pairKey`). */
  here: ReadonlySet<string>;
  /** Rows that are being loaded from their feed now. */
  loading: ReadonlySet<string>;
}
const IDLE: QueueSyncStatus = { busy: false, why: null, joined: 0, here: new Set(), loading: new Set() };
let status = IDLE;
const statusChanged = createObservable();
export const subscribeQueueSync = statusChanged.subscribe;
export const queueSyncStatus = () => status;
/** For the server's half of a render. */
export const queueSyncStatusOnServer = () => IDLE;
const say = (p: Partial<QueueSyncStatus>) => { status = { ...status, ...p }; statusChanged.notify(); };
export const forgetQueueJoin = () => say({ joined: 0 });

/** Changes that no relay has yet: what the SYNC QUEUE button is for. Not those of a row that
 *  stays on this device: they never go out. */
export const queueChangesWaiting = (npub: string): number => {
  const { log, turn } = storage.queueLog.get(npub);
  return log.filter((c) => !c.sent?.length && !(c.op !== 'remove' && status.here.has(pairKey(c.item)))).length || (turn ? 1 : 0);
};

// --- timers and turns ----------------------------------------------------------

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** One timer by name: the last call counts. */
function wake(name: 'change' | 'soon' | 'later' | 'retry', ms: number): void {
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => { timers.delete(name); void runQueueSync(); }, ms));
}
const stopTimers = () => { timers.forEach((t) => clearTimeout(t)); timers.clear(); };

let line: Promise<unknown> = Promise.resolve();
/** After the cycle before it, in this tab and in every other one of this browser. */
function inLine<T>(npub: string, job: () => Promise<T>): Promise<T> {
  const alone = () => (typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request(`bmb-queue-sync:${npub}`, job) as Promise<T>
    : job());
  const run = line.then(alone, alone);
  line = run.catch(() => {});
  return run;
}

/** The newest list seen by account: by a read, or by the subscription. */
let seen: Event | null = null;
/** What was opened in this visit and did not make a list: the signer is not asked again. */
let openedId = ''; let openedText = '';
/** Unix seconds of the last request that the signer left without an answer. */
let quietAt = 0;
let tries = 0;
/** Relays that got the newest list again, `<url> <event id>`: once each. */
const healed = new Set<string>();
/** When this app sent, unix seconds. Two devices that undo each other would never stop. */
let sentAt: number[] = [];
const SENDS_AN_HOUR = 60;

function forgetAll(): void {
  stopTimers();
  seen = null; openedId = ''; openedText = ''; quietAt = 0; tries = 0; sentAt = [];
  healed.clear();
  status = IDLE;
  statusChanged.notify();
}

const signedIn = (npub: string) => useApp.getState().identity?.npub === npub && storage.npub.get() === npub;

// --- the cycle -----------------------------------------------------------------

/**
 * One cycle, for the account that is signed in now. `person`: SYNC QUEUE was pressed, so the
 * signer may ask. Resolves false when that press sent less than everything. Never rejects.
 */
export function runQueueSync(person = false): Promise<boolean> {
  const { identity } = useApp.getState();
  if (!IS_ALPHA || !identity) return Promise.resolve(false);
  const { npub } = identity;
  const allowed = () => signedIn(npub) && (person ? queueSyncState(npub) !== 'off' : queueSyncState(npub) === 'on');
  if (!allowed()) return Promise.resolve(false);
  clearTimeout(timers.get('change'));
  timers.delete('change');
  return inLine(npub, async () => {
    if (!allowed()) return false;
    say({ busy: true });
    try {
      // Another device wrote meanwhile: from the start, a few times.
      for (let i = 0; i < 4; i++) {
        const done = await cycle(identity, person, allowed);
        if (done !== 'again') return done;
      }
      wake('retry', 10_000);
      return false;
    } catch (e) {
      if (allowed()) await failed(npub, e, person);
      return false;
    } finally {
      if (signedIn(npub)) say({ busy: false });
    }
  });
}

/** A silence or a no counts against the signer only when it is there: the relays did answer. */
async function failed(npub: string, e: unknown, person: boolean): Promise<void> {
  if (person || e instanceof SignerQuietError) {
    say({ why: 'signer' });
    quietAt = nowSec();
    if (!person && e instanceof SignerQuietError && !e.slept && (await signerIsThere())) queueStrike(npub);
    wake('retry', 300_000);
    return;
  }
  console.warn('[queue-sync]', (e as Error)?.message ?? e);
  say({ why: 'relays' });
  wake('retry', 60_000);
}

async function cycle(identity: NostrIdentity, person: boolean, allowed: () => boolean): Promise<boolean | 'again'> {
  const { npub, pubkey } = identity;
  const offline = () => {
    say({ why: 'offline' });
    // On a phone the radio is late, not broken. After that: the next change, or the next look.
    if (tries < 3) wake('retry', [4_000, 15_000, 60_000][tries++]);
    return false;
  };
  if (navigator.onLine === false) return offline();
  const look = await readQueueList(identity).catch(() => null);
  if (!allowed()) return false;
  if (!look) return offline();
  const { event } = look;
  if (event && (!seen || newer(event, seen))) seen = event;

  if (!storage.queueMark.get(npub)) await askWhichStayHere(npub, rowsNow().flatMap((i) => syncPairOf(i) ?? []));
  else await askWhichStayHere(npub);
  if (!allowed()) return false;

  const decide = () => {
    const mark = storage.queueMark.get(npub);
    const state = storage.queueLog.get(npub);
    if (!mark) {
      const log = wholeLog(state.log, rowsNow().map(syncPairOf), { now: nowSec(), newId: randomId });
      if (log.length !== state.log.length) { state.log = log; storage.queueLog.set(npub, state); }
    }
    const text = !event ? null : !event.content ? ''
      : mark?.event.id === event.id ? mark.text : openedId === event.id ? openedText : null;
    const { here } = status;
    const goes = (c: Change) => c.op === 'remove' || !here.has(pairKey(c.item));
    const p = plan({
      now: nowSec(), pubkey, mark: mark?.event ?? null, staleSince: state.staleSince, turn: state.turn,
      log: state.log.filter(goes), read: { event, plaintext: text, behind: look.behind.length > 0 },
    });
    return { mark, state, text, goes, p };
  };
  let now = decide();
  if (now.p.status === 'unopened' && now.text === null) {
    // The one request of a cycle that only reads, once for each new list.
    if (!person && (nowSec() - quietAt < 30 || !(await signerReady()))) {
      say({ why: 'signer' });
      wake('retry', 30_000);
      return false;
    }
    if (!allowed()) return false;
    openedText = await openQueueList(identity, event!, person);
    openedId = event!.id;
    if (!allowed()) return false;
    now = decide();
  }
  // From here to the send nothing waits: the log and the queue are those of this moment.
  const { p, state, mark, text, goes } = now;
  if (p.resend) heal(p.resend, p.status === 'stale' ? null : look);
  if (p.status === 'stale') {
    storage.queueLog.set(npub, { ...state, staleSince: state.staleSince ?? nowSec() });
    say({ why: 'offline' });
    if (tries < 5) { tries += 1; wake('retry', 20_000); }
    return false;
  }
  tries = 0;
  if (event && (!mark || event.id === mark.event.id || newer(event, mark.event)) && (text !== null || p.status === 'closed')) {
    if (event.id !== mark?.event.id || mark.text !== text) storage.queueMark.set(npub, { event, text });
  }
  if (p.status === 'closed') {
    // Removed on another device: this one keeps what it has and stops.
    storage.queueSync.set(npub, null);
    storage.queueLog.clear(npub);
    say({ why: 'closed', joined: 0 });
    return false;
  }
  if (p.status === 'unopened') { say({ why: 'unopened' }); return false; }

  const planned = new Set(p.log.map((c) => c.id));
  const left: QueueLog = { log: state.log.filter((c) => !goes(c) || planned.has(c.id)), turn: state.turn, staleSince: null };
  if (!p.publish && p.status === 'idle') left.turn = null;
  if (left.log.length !== state.log.length || left.turn !== state.turn || state.staleSince !== null) storage.queueLog.set(npub, left);
  if (p.queue) show(p.queue);
  if (state.turn === 'on' && event && p.queue) {
    const joined = addedTo(entriesOf(text) ?? [], p.queue);
    if (joined && entriesOf(text)?.length) say({ joined });
  }
  if (p.status === 'ahead' || p.status === 'too-big') { say({ why: p.status }); return false; }
  if (!p.publish) {
    say({ why: null });
    // A change is final only after it stood for a while (the spec, step 4).
    if (left.log.some((c) => c.sent?.some((s) => nowSec() - s.okAt < 35))) wake('later', 33_000);
    return true;
  }
  if (!person) {
    sentAt = sentAt.filter((t) => nowSec() - t < 3600);
    if (sentAt.length >= SENDS_AN_HOUR) { say({ why: 'relays' }); wake('retry', 600_000); return false; }
    if (nowSec() - quietAt < 30 || !(await signerReady())) { say({ why: 'signer' }); wake('retry', 30_000); return false; }
    if (!allowed()) return false;
  }
  return send(identity, p.publish, look, person, allowed);
}

async function send(identity: NostrIdentity, publish: NonNullable<ReturnType<typeof plan>['publish']>, look: QueueLook, person: boolean, allowed: () => boolean): Promise<boolean | 'again'> {
  const { npub } = identity;
  try {
    const { event, okAt } = await sendQueueList(identity, publish, { look, person, still: allowed, latest: () => seen });
    sentAt.push(nowSec());
    quietAt = 0;
    if (okAt === null) { say({ why: 'relays' }); wake('retry', 60_000); return false; }
    if (!seen || newer(event, seen)) seen = event;
    // The log of NOW: the listener may have changed the queue while the signer worked.
    const state = storage.queueLog.get(npub);
    const mark = storage.queueMark.get(npub);
    const after = settle({ log: state.log, mark: mark?.event ?? null, event, changes: publish.changes, okAt });
    storage.queueLog.set(npub, { log: after.log, turn: null, staleSince: null });
    if (after.mark === event) storage.queueMark.set(npub, { event, text: publish.plaintext });
  } catch (e) {
    if (e instanceof QueueMovedError) return 'again';
    throw e;
  }
  say({ why: null });
  // Did it stand? A press asks nothing more of the signer, and these only read.
  wake('soon', 5_000);
  wake('later', 34_000);
  return true;
}

/** A relay that is behind gets the newest list's own signed bytes, once. `look` null: all. */
function heal(event: Event, look: QueueLook | null): void {
  const { identity } = useApp.getState();
  if (!identity) return;
  const to = (look ? look.behind : queueRelays(identity)).filter((r) => !healed.has(`${r} ${event.id}`));
  to.forEach((r) => healed.add(`${r} ${event.id}`));
  void resendQueueList(event, to).catch(() => { /* the next read says who is behind */ });
}

/**
 * Which rows of this device may not go: a show that Podcast Index does not know by its guid can
 * be a private feed, and no other device could load it. No answer is no yes: it waits.
 */
async function askWhichStayHere(npub: string, also: Pair[] = []): Promise<void> {
  const asks = [...storage.queueLog.get(npub).log.filter((c) => c.op !== 'remove' && !c.sent?.length).map((c) => c.item), ...also];
  const feeds = [...new Set(asks.map((i) => i.feedGuid))];
  const knows = new Map<string, boolean>();
  await mapLimit(feeds, 4, async (g) => { knows.set(g, ((await resolvePodcastByGuid(g).catch(() => null))?.id ?? 0) > 0); });
  const here = new Set(asks.filter((i) => !knows.get(i.feedGuid)).map(pairKey));
  if (here.size !== status.here.size || [...here].some((k) => !status.here.has(k))) say({ here });
  if (feeds.some((g) => !knows.get(g) && !guidAnsweredMissing(g))) wake('retry', 60_000);
}

// --- the rows --------------------------------------------------------------------

const rowPair = (i: QueueItem): Pair | null => {
  const p = syncPairOf(i);
  return p && !status.here.has(pairKey(p)) ? p : null;
};

/** A row for an episode that another device queued, until its feed is read. */
const blank = ({ feedGuid, itemGuid }: Pair): QueueItem => ({
  episode: { id: 0, guid: itemGuid, feedId: 0, podcastGuid: feedGuid, title: 'Episode from another device', enclosureUrl: '', unresolved: 'could-not-ask' },
  podcast: { id: 0, podcastGuid: feedGuid, title: '' },
});

/** Up Next as it is on disk: another tab may have changed it, and a row that is on this device
 *  only stands nowhere else. The rows this tab holds keep what a copy from disk leaves out. */
function rowsNow(): QueueItem[] {
  const { identity, listenQueue, listenQueueSaved } = useApp.getState();
  if (!listenQueueSaved) return listenQueue;
  const held = new Map(listenQueue.map((i) => [queueRowKey(i), i]));
  return storage.listenQueue.get(identity?.npub).map((i) => {
    const mine = held.get(queueRowKey(i));
    return mine && !mine.episode.unresolved === !i.episode.unresolved ? mine : i;
  });
}

function show(entries: Parameters<typeof joinRows>[1]): void {
  useApp.getState().setSyncedQueue(joinRows(rowsNow().map((row) => ({ row, pair: rowPair(row) })), entries, blank));
  void loadQueueRows();
}

const sameItem = (a: QueueItem, key: string) => { const p = syncPairOf(a); return !!p && pairKey(p) === key; };

/** The two guids only. Title, art, address and payee come from the feed, on this device. */
async function loadRow(pair: Pair): Promise<QueueItem | 'not-found' | 'could-not-ask'> {
  const podcast = await resolvePodcastByGuid(pair.feedGuid);
  if (!podcast?.id) return guidAnsweredMissing(pair.feedGuid) ? 'not-found' : 'could-not-ask';
  const loaded = await loadEpisodeFromFeed(podcast.id, pair.itemGuid);
  // The feed's own item first. An item that is no longer in it can still be on Podcast Index.
  const episode = loaded?.episode ?? await resolveEpisodeByGuid(pair.feedGuid, pair.itemGuid);
  if (!episode) return loaded ? 'not-found' : 'could-not-ask';
  if (!isPlayableRow(episode) || episode.liveStatus) return 'not-found';
  // Under the guid it was queued by: that pair is the item, here and on every other device.
  const own = { ...trimForQueue(episode), guid: pair.itemGuid, podcastGuid: pair.feedGuid, feedId: episode.feedId || podcast.id };
  return { episode: own, podcast: queueShowFor(own, { ...(loaded?.podcast ?? podcast), podcastGuid: pair.feedGuid }) };
}

/** Load what is on the queue only as two guids. `all`: also what a feed did not hold before. */
export async function loadQueueRows(all = false): Promise<void> {
  const { identity, listenQueue } = useApp.getState();
  if (!IS_ALPHA || !identity) return;
  const { npub } = identity;
  const pairs = listenQueue.filter((i) => i.episode.unresolved && (all || i.episode.unresolved === 'could-not-ask'))
    .flatMap((i) => syncPairOf(i) ?? []).filter((p) => !status.loading.has(pairKey(p)));
  if (!pairs.length) return;
  say({ loading: new Set([...status.loading, ...pairs.map(pairKey)]) });
  await mapLimit(pairs, 3, async (pair) => {
    const key = pairKey(pair);
    const got = await loadRow(pair).catch(() => 'could-not-ask' as const);
    if (!signedIn(npub)) return;
    say({ loading: new Set([...status.loading].filter((k) => k !== key)) });
    useApp.getState().setSyncedQueue(rowsNow().map((i) => (!i.episode.unresolved || !sameItem(i, key) ? i
      : typeof got !== 'string' ? got
        : i.episode.unresolved === got ? i : { ...i, episode: { ...i.episode, unresolved: got } })));
  });
}

// --- the switch ------------------------------------------------------------------

/**
 * The switch comes on: everything on this device is an add, in its order, under what is on the
 * list already. After `stopped` it only goes on: the log is still there, and a second "add
 * everything" would bring back what was played meanwhile. False: the log did not reach disk (a
 * full or blocked store), and the switch stays off, or the next load would drop those rows.
 */
export function switchQueueSyncOn(npub: string, value: string): boolean {
  if (storage.queueSync.get(npub) === null) {
    const rows = useApp.getState().listenQueue.map(syncPairOf);
    if (!storage.queueLog.set(npub, { log: firstLog(rows, { now: nowSec(), newId: randomId }), turn: 'on', staleSince: null })) {
      storage.queueLog.clear(npub);
      return false;
    }
  }
  say({ why: null, joined: 0 });
  quietAt = 0; tries = 0;
  return storage.queueSync.set(npub, value);
}

/** Off for this device: nothing is read or sent any more, and the queue stays. */
export function switchQueueSyncOff(npub: string): void {
  stopTimers();
  storage.queueSync.set(npub, null);
  storage.queueLog.clear(npub);
  say({ why: null, joined: 0, here: new Set() });
}

/**
 * REMOVE FROM NOSTR, on a press, with the switch off: a closed list over the one that is there.
 * This device keeps its queue, and each other device stops and keeps its own. Null when there
 * is none. Rejects when a relay or the signer did not answer.
 */
export function removeQueueFromNostr(identity: NostrIdentity): Promise<Event | null> {
  const { npub, pubkey } = identity;
  const still = () => signedIn(npub) && queueSyncState(npub) === 'off';
  return inLine(npub, async () => {
    for (let i = 0; i < 3; i++) {
      const look = await readQueueList(identity);
      if (!look) throw new Error('no relay answered');
      const { event } = look;
      const mark = storage.queueMark.get(npub);
      const ask = (plaintext: string | null) => plan({ now: nowSec(), pubkey, read: { event, plaintext }, mark: mark?.event ?? null, turn: 'off' });
      let p = ask(!event?.content ? '' : mark?.event.id === event.id ? mark.text : null);
      if (event && p.status === 'unopened') p = ask(await openQueueList(identity, event, true));
      if (p.status === 'closed') return null;
      if (!p.publish || !still()) throw new Error(`not now: ${p.status}`);
      try {
        const sent = await sendQueueList(identity, p.publish, { look, person: true, still, latest: () => null });
        if (sent.okAt === null) throw new Error('no relay took it');
        storage.queueMark.set(npub, { event: sent.event, text: p.publish.plaintext });
        return sent.event;
      } catch (e) {
        if (!(e instanceof QueueMovedError)) throw e;
      }
    }
    throw new Error('another device writes');
  });
}

// --- when ------------------------------------------------------------------------

/** Mounted once, by `<Player>`. Nothing at all outside alpha. */
export function startQueueSync(): (() => void) | undefined {
  if (!IS_ALPHA) return;
  let stopWatch: (() => void) | null = null;
  let lookedAt = 0;
  const me = () => useApp.getState().identity;
  const isOn = () => { const i = me(); return !!i && signedIn(i.npub) && queueSyncState(i.npub) === 'on'; };
  const watch = () => {
    const should = isOn() && document.visibilityState === 'visible';
    if (!should) { stopWatch?.(); stopWatch = null; return; }
    stopWatch ??= watchQueueList(me()!, (e) => {
      const known = storage.queueMark.get(me()?.npub ?? '')?.event;
      if (e.id === known?.id || (seen && !newer(e, seen))) return;
      seen = e;
      wake('soon', 500);
    });
  };
  const lookAgain = () => {
    lookedAt = Date.now();
    tries = 0;
    void loadQueueRows();
    if (isOn()) void runQueueSync();
    // A subscription that slept with the phone delivers nothing: a new one.
    stopWatch?.(); stopWatch = null;
    watch();
  };
  const front = () => {
    if (document.visibilityState === 'visible') { if (Date.now() - lookedAt > 5_000) lookAgain(); else watch(); return; }
    // The phone may freeze the page now: what waits for its three seconds goes at once.
    if (timers.has('change')) void runQueueSync();
    watch();
  };
  const stopLog = subscribeQueueLog(() => { if (isOn()) wake('change', 3_000); statusChanged.notify(); });
  const unsubscribe = useApp.subscribe((s, prev) => {
    if (s.identity?.npub === prev.identity?.npub) return;
    stopWatch?.(); stopWatch = null;
    forgetAll();
    // A sign-in stores its signer just after the identity, in the same step.
    if (s.identity) setTimeout(lookAgain, 0);
  });
  let on = isOn();
  const stopSettings = subscribeNostrSettings(() => {
    const now = isOn();
    if (now !== on) { on = now; if (now) lookAgain(); else watch(); }
  });
  if (me()) lookAgain();
  const events = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'focus'], [window, 'online']] as const;
  for (const [at, name] of events) at.addEventListener(name, front);
  return () => {
    unsubscribe(); stopLog(); stopSettings(); stopWatch?.(); stopTimers();
    for (const [at, name] of events) at.removeEventListener(name, front);
  };
}
