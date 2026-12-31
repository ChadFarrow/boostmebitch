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
import { queueCurrentAt, useApp } from './store';
import { storage, subscribeNostrSettings, type QueueLog } from './storage';
import { createObservable } from './pubsub';
import { subscribeQueueLog } from './queue-log';
import { episodeAnsweredMissing, guidAnsweredMissing, loadEpisodeFromFeed, resolveEpisodeByGuid, resolvePodcastByGuid } from './podcast-meta';
import { isPlayableRow, mapLimit, queueRowKey, queueShowFor, randomId, syncPairOf, trimForQueue } from './util';
import { addedTo, entriesOf, firstLog, joinRows, newer, notesToOpen, noteText, opensQuietly, pairKey, plan, removalsInDoubt, settle, wholeLog, type Change, type Pair, type PlanStatus } from './queue-sync';
import {
  forgetNoes, keepsNothing, openQueueList, openQueueNote, queueStrike, queueSyncState, QueueMovedError, readQueueList, readQueueNotes, repairOwnQueue, resendQueueList, sendQueueList, takingRelays, watchQueueList,
  type QueueLook,
} from './nostr/queue-list';
import { SignerQuietError, signerIsThere, signerReady } from './nostr/quiet-signer';
import type { NostrIdentity } from './nostr/auth';
import type { Podcast, QueueItem } from './types';
import type { Event } from 'nostr-tools';

const nowSec = () => Math.floor(Date.now() / 1000);

/** What the row on "Nostr settings" and Up Next say. `closed`: another device removed the list. */
export interface QueueSyncStatus {
  busy: boolean;
  why: 'offline' | 'signer' | 'relays' | 'limit' | 'closed' | Extract<PlanStatus, 'unopened' | 'ahead' | 'too-big'> | null;
  /** How many episodes of this device the first join put on the list. */
  joined: number;
  /** Pairs with no yes from Podcast Index: they stay here (`pairKey`). */
  here: ReadonlySet<string>;
  /** Those of them that it does not know. For the others it did not answer yet. */
  unknown: ReadonlySet<string>;
  /** A press on SYNC QUEUE got and sent everything, and nothing changed here since. */
  fresh: boolean;
  /** Episodes that another app added and the full queue has no room for. */
  noRoom: number;
  /** Something that another app added is not read: the signer did not open it, or a press left some. */
  unread: boolean;
  /** Deletions that stay back until such a note is read. */
  held: number;
  /** Rows that are being loaded from their feed now. */
  loading: ReadonlySet<string>;
}
const IDLE: QueueSyncStatus = { busy: false, why: null, joined: 0, here: new Set(), unknown: new Set(), fresh: false, noRoom: 0, unread: false, held: 0, loading: new Set() };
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
  return log.filter((c) => !c.sent?.length && !c.still && !(c.op !== 'remove' && status.unknown.has(pairKey(c.item)))).length || (turn ? 1 : 0);
};

// --- timers and turns ----------------------------------------------------------

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** One timer by name: the last call counts. */
function wake(name: 'change' | 'soon' | 'later' | 'retry' | 'note', ms: number): void {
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
/** The add notes of 30 days that the relays gave in this visit, by id. */
const notes = new Map<string, Event>();
/** `taken` tags whose note no relay has any more. */
const goneNotes = new Set<string>();
/** What was opened in this visit and did not make a list: the signer is not asked again. */
let openedId = ''; let openedText = '';
/** Unix seconds of the last request that the signer left without an answer. */
let quietAt = 0;
let tries = 0;
/** Relays that got the newest list again, `<url> <event id>`: once each. `healing`: no answer yet. */
const healed = new Set<string>(); const healing = new Set<string>();
/** When this app sent, unix seconds. Two devices that undo each other would never stop. */
let sentAt: number[] = [];
const SENDS_AN_HOUR = 60;
/** When this visit asked the signer to open a note, for the limit of `opensQuietly`. */
let openedAt: number[] = [];

function forgetAll(): void {
  stopTimers();
  seen = null; openedId = ''; openedText = ''; quietAt = 0; tries = 0; sentAt = []; openedAt = [];
  healed.clear(); healing.clear(); notes.clear(); goneNotes.clear();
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
    say({ busy: true, fresh: false });
    try {
      // Just after a load a remote signer still connects: a press waits for it, as each quiet request does.
      if (person) await signerReady();
      if (!allowed()) return false;
      // Another device wrote meanwhile: from the start, a few times.
      for (let i = 0; i < 4; i++) {
        const done = await cycle(identity, person, allowed);
        if (done !== 'again') { if (person && done && allowed()) say({ fresh: true }); return done; }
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

// An add note is one press of "+ Queue" in another app. It is never needed for the list: one that
// did not come, or that the signer did not open, waits for a later cycle and stops nothing.

/** The notes as `plan` wants them: with what this device knows of each. */
function notesNow(npub: string) {
  const said = storage.queueNotes.get(npub);
  return [...notes.values()].map((event) => {
    const n = said[event.id];
    return { event, plaintext: n?.text ?? null, openedAt: n && n.text !== null ? n.openedAt : null };
  });
}

/** Opens the notes that the list (`text`) did not take, each one once. True when it left some. */
async function openNotes(identity: NostrIdentity, text: string | null, person: boolean, allowed: () => boolean): Promise<boolean> {
  const { npub, pubkey } = identity;
  const said = () => storage.queueNotes.get(npub);
  const wanted = () => notesToOpen({ events: [...notes.values()], text, log: storage.queueLog.get(npub).log, pubkey, now: nowSec(), said: said() });
  const quietly = (some: Event[]) => { openedAt = openedAt.filter((t) => nowSec() - t < 3600); return opensQuietly(some, said(), nowSec(), openedAt.length); };
  // A press with Amber is one trip to Amber for each note: not more than ten.
  const some = person ? wanted().slice(0, 10) : quietly(wanted()).slice(0, 20);
  const sayUnread = (unread: boolean) => { if (status.unread !== unread) say({ unread }); };
  if (some.length && !person && (nowSec() - quietAt < 30 || !(await signerReady()))) {
    if (allowed()) sayUnread(true);
    wake('retry', 30_000);
    return true;
  }
  let no = false;
  for (const e of some) {
    if (!allowed()) return true;
    openedAt.push(nowSec());
    let silent = false;
    const opened = await openQueueNote(identity, e, person).catch(async (err) => {
      // A signer that is not there says nothing about the note: that does not count.
      silent = !person && ((err instanceof SignerQuietError && err.slept) || !(await signerIsThere()));
      return null;
    });
    // Switched off or signed out meanwhile: nothing of it stays.
    if (!allowed()) return true;
    const before = said();
    storage.queueNotes.set(npub, { ...before, [e.id]: {
      at: e.created_at, text: opened === null ? null : noteText(opened, pubkey), openedAt: nowSec(), ...(opened === null ? { fails: (before[e.id]?.fails ?? 0) + (silent ? 0 : 1) } : {}),
    } });
    if (opened === null) { no = true; break; }
  }
  const rest = wanted();
  // Said for each that is left, but for one that is opened in a moment. It stays as long as that
  // note is not read: a done that hides it would be a lost episode.
  const soon = !person && !no && quietly(rest).length > 0;
  sayUnread(rest.length > 0 && (!soon || rest.some((e) => said()[e.id])));
  if (soon) wake('note', 1_000);
  else if (!person && rest.some((e) => (said()[e.id]?.fails ?? 0) < 3)) wake('retry', 300_000);
  return rest.length > 0;
}

/** The row of the queue that this device has in its player, for the place of a "next" note. */
function inPlayer(): { playing: Pair | null; paused: boolean } {
  const s = useApp.getState();
  const at = queueCurrentAt(s);
  return { playing: at >= 0 ? syncPairOf(s.listenQueue[at]) : null, paused: !s.isPlaying };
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
  const read = await readQueueList(identity).catch(() => null);
  if (!allowed()) return false;
  if (!read) return offline();
  if (read.event && (!seen || newer(read.event, seen))) seen = read.event;
  // A newer one that only the subscription brought is the list too. On top of the older one the
  // signer would sign for nothing, again and again: such a list is never sent (`mayPublish`).
  // Our own last list has rules of its own (`stale`).
  const look = seen && seen.id !== read.event?.id && seen.id !== storage.queueMark.get(npub)?.event.id
    ? { ...read, event: seen, behind: read.answered } : read;
  const { event } = look;
  if (event) {
    const deaf = look.behind.filter((r) => healed.has(`${r} ${event.id}`));
    if (deaf.length) { keepsNothing(deaf); look.behind = look.behind.filter((r) => !deaf.includes(r)); }
  }

  /** What Podcast Index said about a show in this cycle. */
  const knows = new Map<string, boolean>();
  /** The plan of this moment. A show that came into the log meanwhile is asked about first. */
  const decide = async () => {
    for (;;) {
      const mark = storage.queueMark.get(npub);
      const state = storage.queueLog.get(npub);
      if (!mark) {
        const log = wholeLog(state.log, rowsNow().map(syncPairOf), { now: nowSec(), newId: randomId });
        if (log.length !== state.log.length) { state.log = log; storage.queueLog.set(npub, state); }
      }
      const text = !event ? null : !event.content ? ''
        : mark?.event.id === event.id ? mark.text : openedId === event.id ? openedText : null;
      const unsure = new Set(notOnAList(state.log, [text, mark?.text ?? null]));
      const ask = [...unsure].map((c) => c.item.feedGuid).filter((g) => !knows.has(g));
      if (ask.length) {
        await askPodcastIndex(ask, knows);
        if (!allowed()) return null;
        continue;
      }
      // A deletion in doubt stays back, and the row stays on the screen until the note is read.
      const doubt = removalsInDoubt({ log: state.log, text, event, notes: notesNow(npub), gone: goneNotes, now: nowSec() });
      const known = (c: Change) => !unsure.has(c) || !!knows.get(c.item.feedGuid);
      const goes = (c: Change) => known(c) && !doubt.changes.has(c);
      sayHere(state.log.filter((c) => !known(c)));
      const p = plan({
        now: nowSec(), pubkey, mark: mark?.event ?? null, staleSince: state.staleSince, turn: state.turn,
        log: state.log.filter(goes), notes: notesNow(npub), ...inPlayer(), read: { event, plaintext: text, behind: look.behind.length > 0, alone: look.own.alone },
      });
      return { mark, state, text, goes, doubt, p };
    }
  };
  let now = await decide();
  if (!now) return false;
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
    now = await decide();
    if (!now) return false;
  }
  let left = false;
  if (now.p.queue) {
    const { tags } = now.doubt; const dates = tags.map((t) => t.at);
    const [all, old] = await Promise.all([
      person ? readQueueNotes(identity) : null,
      tags.length ? readQueueNotes(identity, { since: Math.min(...dates), until: Math.max(...dates) }) : null,
    ]);
    if (!allowed()) return false;
    for (const e of [...all?.events ?? [], ...old?.events ?? []]) notes.set(e.id, e);
    if (old?.complete) for (const t of tags) if (![...notes.keys()].some((id) => id.startsWith(t.id))) goneNotes.add(t.id);
    // A press that could not look for notes is not done.
    left = await openNotes(identity, now.text ?? '', person, allowed) || (person && !all);
    if (!allowed()) return false;
    now = await decide();
    if (!now) return false;
    if (now.doubt.changes.size) { left = true; wake('retry', 300_000); }
    if (status.held !== now.doubt.changes.size) say({ held: now.doubt.changes.size });
  }
  // From here to the send nothing waits: the log and the queue are those of this moment.
  const { p, state, mark, text, goes } = now;
  if (p.resend) heal(p.resend, p.status === 'stale' ? null : look);
  if (!p.publish) repairOwnQueue(look, p.status === 'stale' ? mark!.event : event);
  if (p.status === 'stale') {
    storage.queueLog.set(npub, { ...state, staleSince: state.staleSince ?? nowSec() });
    say({ why: 'offline' });
    if (tries < 5) { tries += 1; wake('retry', 20_000); }
    return false;
  }
  tries = 0;
  // A text that is no list is not kept: the wallet backups open with the same key (`noteText`).
  if (event && (!mark || event.id === mark.event.id || newer(event, mark.event)) && ((text !== null && p.status !== 'unopened') || p.status === 'closed')) {
    if (event.id !== mark?.event.id || mark.text !== text) storage.queueMark.set(npub, { event, text });
  }
  if (p.status === 'closed') {
    // Removed on another device: this one keeps what it has and stops.
    storage.queueSync.set(npub, null);
    storage.queueLog.clear(npub);
    storage.queueNotes.clear(npub);
    say({ why: 'closed', joined: 0, noRoom: 0, unread: false, held: 0 });
    return false;
  }
  if (p.status === 'unopened') { say({ why: 'unopened' }); return false; }

  const planned = new Set(p.log.map((c) => c.id));
  const rest: QueueLog = { log: state.log.filter((c) => !goes(c) || planned.has(c.id)), turn: state.turn, staleSince: null };
  if (!p.publish && p.status === 'idle') rest.turn = null;
  if (rest.log.length !== state.log.length || rest.turn !== state.turn || state.staleSince !== null) storage.queueLog.set(npub, rest);
  const mine = new Set(rowsNow().flatMap((r) => { const k = syncPairOf(r); return k ? [pairKey(k)] : []; }));
  if (p.queue) show(p.queue, rest.log);
  if (status.noRoom !== p.waiting.length) say({ noRoom: p.waiting.length });
  if (state.turn === 'on' && event && p.queue) {
    const joined = addedTo(entriesOf(text) ?? [], p.queue.filter((e) => mine.has(pairKey(e))));
    if (joined && entriesOf(text)?.length) say({ joined });
  }
  if (p.status === 'ahead' || p.status === 'too-big') { say({ why: p.status }); return false; }
  if (!p.publish) {
    say({ why: null });
    // A change is final only after it stood for a while (the spec, step 4): 34 s after the last send,
    // not after this look, or each look in between would put it off.
    const wait = Math.max(...rest.log.flatMap((c) => c.sent ?? []).map((x) => x.okAt)) + 34 - nowSec();
    if (wait >= 0) wake('later', wait * 1000 + 500);
    return !left;
  }
  if (!person) {
    sentAt = sentAt.filter((t) => nowSec() - t < 3600);
    if (sentAt.length >= SENDS_AN_HOUR) { say({ why: 'limit' }); wake('retry', 600_000); return false; }
    if (nowSec() - quietAt < 30 || !(await signerReady())) { say({ why: 'signer' }); wake('retry', 30_000); return false; }
    if (!allowed()) return false;
  }
  const sent = await send(identity, p.publish, look, person, allowed);
  return sent === true ? !left : sent;
}

async function send(identity: NostrIdentity, publish: NonNullable<ReturnType<typeof plan>['publish']>, look: QueueLook, person: boolean, allowed: () => boolean): Promise<boolean | 'again'> {
  const { npub } = identity;
  // Before the signer is asked: a list that is signed and thrown away counts too.
  sentAt.push(nowSec());
  try {
    const { event, okAt } = await sendQueueList(identity, publish, { look, person, still: allowed, latest: () => seen });
    // Another person may be signed in by now. What is on disk is by npub; the rest is theirs.
    const mine = signedIn(npub);
    if (okAt === null) { if (mine) { say({ why: 'relays' }); wake('retry', 60_000); } return false; }
    // The log of NOW: the listener may have changed the queue while the signer worked.
    const state = storage.queueLog.get(npub);
    const mark = storage.queueMark.get(npub);
    const after = settle({ log: state.log, mark: mark?.event ?? null, event, changes: publish.changes, okAt });
    if (storage.queueSync.get(npub) !== null) storage.queueLog.set(npub, { log: after.log, turn: null, staleSince: null });
    if (after.mark === event) storage.queueMark.set(npub, { event, text: publish.plaintext });
    if (!mine) return true;
    quietAt = 0;
    if (!seen || newer(event, seen)) seen = event;
  } catch (e) {
    if (e instanceof QueueMovedError) {
      // Kept: the next read may miss it, and the signer would sign for nothing again.
      if (e.event && signedIn(npub) && (!seen || newer(e.event, seen))) seen = e.event;
      return 'again';
    }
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
  const key = (r: string) => `${r} ${event.id}`;
  const to = (look ? look.behind : takingRelays(identity)).filter((r) => !healed.has(key(r)) && !healing.has(key(r)));
  to.forEach((r) => healing.add(key(r)));
  void resendQueueList(event, to, !!look?.own.alone).then(({ again }) => to.filter((r) => !again.includes(r)).forEach((r) => healed.add(key(r))))
    .catch(() => { /* the next read says who is behind */ }).finally(() => to.forEach((r) => healing.delete(key(r))));
}

// Which rows of this device may not go: a show that Podcast Index does not know by its guid can
// be a private feed, and no other device could load it. No answer is no yes: it waits. An item
// that is on a list already, or was sent, needs no question.

/** The adds and moves whose item no list holds yet, by the lists that this device opened. */
function notOnAList(log: readonly Change[], texts: readonly (string | null)[]): Change[] {
  const listed = new Set(texts.flatMap((t) => entriesOf(t) ?? []).map(pairKey));
  return log.filter((c) => c.op !== 'remove' && !c.sent?.length && !listed.has(pairKey(c.item)));
}

async function askPodcastIndex(feeds: readonly string[], knows: Map<string, boolean>): Promise<void> {
  await mapLimit([...new Set(feeds)], 4, async (g) => { knows.set(g, ((await resolvePodcastByGuid(g).catch(() => null))?.id ?? 0) > 0); });
  if (feeds.some((g) => !knows.get(g) && !guidAnsweredMissing(g))) wake('retry', 60_000);
}

function sayHere(changes: readonly Change[]): void {
  const here = new Set(changes.map((c) => pairKey(c.item)));
  const unknown = new Set(changes.filter((c) => guidAnsweredMissing(c.item.feedGuid)).map((c) => pairKey(c.item)));
  const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((k) => b.has(k));
  if (!same(here, status.here) || !same(unknown, status.unknown)) say({ here, unknown });
}

/** The same for a signer that only a press asks, so that the rows say it before the press. */
async function sayWhatStays(npub: string): Promise<void> {
  const knows = new Map<string, boolean>();
  while (signedIn(npub) && queueSyncState(npub) !== 'off') {
    const unsure = notOnAList(storage.queueLog.get(npub).log, [storage.queueMark.get(npub)?.text ?? null]);
    const ask = unsure.map((c) => c.item.feedGuid).filter((g) => !knows.has(g));
    if (!ask.length) { sayHere(unsure.filter((c) => !knows.get(c.item.feedGuid))); return; }
    await askPodcastIndex(ask, knows);
  }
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

/** `log`: what still has to go out. A row whose add found no room on the list stays on screen. */
function show(entries: Parameters<typeof joinRows>[1], log: readonly Change[]): void {
  const listed = new Set(entries.map(pairKey));
  const owed = new Set(log.filter((c) => c.op === 'add' && !c.sent?.length).map((c) => pairKey(c.item)).filter((k) => !listed.has(k)));
  const pairOf = (row: QueueItem) => { const p = rowPair(row); return p && owed.has(pairKey(p)) ? null : p; };
  const from = new Map(entries.flatMap((e) => (e.via ? [[pairKey(e), e.via] as const] : [])));
  const rows = joinRows(rowsNow().map((row) => ({ row, pair: pairOf(row) })), entries, blank).map((row) => {
    const p = from.size ? syncPairOf(row) : null;
    const via = p && from.get(pairKey(p));
    return via && row.via !== via ? { ...row, via } : row;
  });
  useApp.getState().setSyncedQueue(rows);
  void loadQueueRows();
}

const sameItem = (a: QueueItem, key: string) => { const p = syncPairOf(a); return !!p && pairKey(p) === key; };

/** An episode that did not load, with the name of its show when that is known. */
interface Missing { why: 'not-found' | 'could-not-ask'; show?: string }

/** The two guids only. Title, art, address and payee come from the feed, on this device.
 *  `podcast` and `loaded`: what Podcast Index and that feed said, asked once for the show. */
async function loadRow(pair: Pair, podcast: Podcast | null, loaded: Awaited<ReturnType<typeof loadEpisodeFromFeed>>): Promise<QueueItem | Missing> {
  if (!podcast?.id) return { why: guidAnsweredMissing(pair.feedGuid) ? 'not-found' : 'could-not-ask' };
  // The feed's own item first. An item that is no longer in it can still be on Podcast Index.
  const episode = loaded?.episode ?? await resolveEpisodeByGuid(pair.feedGuid, pair.itemGuid);
  const show = podcast.title;
  if (!episode) return { why: loaded && episodeAnsweredMissing(pair.feedGuid, pair.itemGuid) ? 'not-found' : 'could-not-ask', show };
  if (!isPlayableRow(episode) || episode.liveStatus) return { why: 'not-found', show };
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
  const put = (key: string, got: QueueItem | Missing) => {
    if (!signedIn(npub)) return;
    say({ loading: new Set([...status.loading].filter((k) => k !== key)) });
    useApp.getState().setSyncedQueue(rowsNow().map((i) => {
      if (!i.episode.unresolved || !sameItem(i, key)) return i;
      if ('episode' in got) return i.via ? { ...got, via: i.via } : got;
      const title = got.show || i.podcast.title;
      return i.episode.unresolved === got.why && i.podcast.title === title ? i
        : { episode: { ...i.episode, unresolved: got.why }, podcast: { ...i.podcast, title } };
    }));
  };
  // One question to Podcast Index and one read of the feed for each SHOW, however many of its
  // episodes wait (`loadFeed` joins the reads that are asked together). What the feed does not
  // hold is asked one by one, a few at a time.
  const loadShow = async (of: Pair[]) => {
    const podcast = await resolvePodcastByGuid(of[0].feedGuid).catch(() => null);
    const loaded = await Promise.all(of.map((p) => (podcast?.id ? loadEpisodeFromFeed(podcast.id, p.itemGuid) : null)));
    await mapLimit(of.map((pair, i) => ({ pair, from: loaded[i] })), 3, async ({ pair, from }) => {
      put(pairKey(pair), await loadRow(pair, podcast, from).catch((): Missing => ({ why: 'could-not-ask' })));
    });
  };
  const shows = new Map<string, Pair[]>();
  for (const p of pairs) shows.set(p.feedGuid, [...(shows.get(p.feedGuid) ?? []), p]);
  await mapLimit([...shows.values()], 3, loadShow);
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
    // From disk: a row that another tab added is on the queue, and this tab may not know it.
    const rows = rowsNow().map(syncPairOf);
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
  storage.queueNotes.clear(npub);
  say({ why: null, joined: 0, noRoom: 0, unread: false, held: 0, here: new Set(), unknown: new Set(), fresh: false });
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
      const read = await readQueueList(identity);
      if (!read) throw new Error('no relay answered');
      const mark = storage.queueMark.get(npub);
      // The relays lost the newest one: the closed list goes over the one this device knows, or
      // each press would fail and an old list would stay there.
      const look = mark && (!read.event || newer(mark.event, read.event)) ? { ...read, event: mark.event } : read;
      const { event } = look;
      const ask = (plaintext: string | null) => plan({ now: nowSec(), pubkey, read: { event, plaintext }, mark: mark?.event ?? null, turn: 'off' });
      let p = ask(!event?.content ? '' : mark?.event.id === event.id ? mark.text : null);
      if (event && p.status === 'unopened') p = ask(await openQueueList(identity, event, true));
      if (p.status === 'closed' && event) {
        // Closed before, but a relay can have missed that and hold the old list. The same signed
        // bytes go to it. An open list that stays there is no "there is none".
        const open = read.event?.id !== event.id;
        repairOwnQueue(look, event);
        const { took } = await resendQueueList(event, open ? [...new Set([...read.answered, ...read.behind])] : read.behind);
        if (open && read.event && !took.length) throw new Error('no relay took it');
        return open && read.event ? event : null;
      }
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
  const onlyByPress = () => { const i = me(); if (i && signedIn(i.npub) && !isOn() && queueSyncState(i.npub) !== 'off') void sayWhatStays(i.npub); };
  const watch = () => {
    const should = isOn() && document.visibilityState === 'visible';
    if (!should) { stopWatch?.(); stopWatch = null; return; }
    stopWatch ??= watchQueueList(me()!, (e) => {
      const known = storage.queueMark.get(me()?.npub ?? '')?.event;
      if (e.id === known?.id || (seen && !newer(e, seen))) return;
      seen = e;
      wake('soon', 500);
    }, (e) => {
      const { npub, pubkey } = me()!;
      if (notes.has(e.id)) return;
      notes.set(e.id, e);
      const text = storage.queueMark.get(npub)?.text ?? null;
      // One that the list took needs no look. No press of this listener here waits for it: a random
      // moment later, a second open device finds that the first one took it.
      if (text !== null && !notesToOpen({ events: [e], text, log: storage.queueLog.get(npub).log, pubkey, now: nowSec() }).length) return;
      wake('note', 1_000 + Math.random() * 4_000);
    });
  };
  const lookAgain = () => {
    lookedAt = Date.now();
    if (status.fresh) say({ fresh: false });
    tries = 0;
    void loadQueueRows();
    if (isOn()) void runQueueSync(); else onlyByPress();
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
  const stopLog = subscribeQueueLog(() => { if (status.fresh) say({ fresh: false }); if (isOn()) wake('change', 3_000); else onlyByPress(); statusChanged.notify(); });
  const unsubscribe = useApp.subscribe((s, prev) => {
    if (s.identity?.npub === prev.identity?.npub) return;
    stopWatch?.(); stopWatch = null;
    forgetAll();
    // A sign-in stores its signer just after the identity, in the same step.
    if (s.identity) { forgetNoes(s.identity); setTimeout(lookAgain, 0); }
  });
  let on = isOn();
  const stopSettings = subscribeNostrSettings(() => {
    const now = isOn();
    if (now !== on) { on = now; if (now) lookAgain(); else watch(); }
    onlyByPress();
  });
  if (me()) { forgetNoes(me()!); lookAgain(); }
  const events = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'focus'], [window, 'online']] as const;
  for (const [at, name] of events) at.addEventListener(name, front);
  return () => {
    unsubscribe(); stopLog(); stopSettings(); stopWatch?.(); stopTimers();
    for (const [at, name] of events) at.removeEventListener(name, front);
  };
}
