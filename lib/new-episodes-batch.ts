import { useSyncExternalStore } from 'react';
import type { Episode, NewEpisodeMarks } from './types';
import { capDismissed, epKey, LISTEN_QUEUE_CAP } from './util';
import { storage } from './storage';
import { useApp } from './store';
import { loadEpisodeFromFeed } from './podcast-meta';
import { downloadManager } from './downloads/download-manager';
import { batchStep, enclosureKind } from './downloads/download-rules';
import type { BatchPlan, BatchRowFacts } from './downloads/download-rules';

/**
 * DOWNLOAD + QUEUE ALL on Favorites › NEW EPISODES (#793): for every row left on
 * the list, in list order and one at a time — download the episode, add it to
 * the queue, then remove the row. The three things the listener did by hand.
 *
 * **A SLOW ROW DOES NOT HOLD THE LIST** (Chad, 2026-12-05: one self-hosted show
 * at 94 KB/s held twenty episodes behind its 222 MB file). When the row's
 * download is slow and the engine would start one more beside it
 * (`downloadManager.whenSlowBeside`), the run goes on to the next row and the
 * slow row finishes on its own — downloaded, queued, removed, by the same
 * `batchStep`. So a slow episode joins the listen queue when its download ends,
 * after rows that were below it on the list. Its place in the queue is held for
 * it meanwhile (`queueFullFor`), and its bytes count in the next row's room
 * check. The run ends only when every row it started has ended.
 *
 * Browser-only. → docs/downloads.md, "Download + queue all (NEW EPISODES)"
 *
 * **A MODULE, NOT COMPONENT STATE**, for the reason the download engine is one:
 * a press here can run for many minutes, and the listener leaving `/favorites`
 * to look at something else is not a request to stop. The section reads this
 * state through `useNewEpisodesBatch` and shows it again when it mounts.
 *
 * **WHEN A ROW MAY LEAVE THE LIST is `batchStep`'s decision**, in the
 * import-free `download-rules.ts` where `check:downloads` replays it: only once
 * the episode is on the device AND in the queue. This file is the async shell
 * around that decision and holds no rule of its own.
 *
 * **THE FEED'S OWN EPISODE, NEVER THE ROW.** The rows are Podcast Index's record,
 * which carries no value block, so the row's QUEUE and DOWNLOAD each load the
 * real episode first (`loadEpisodeFromFeed`) — queueing the record would stream
 * a track to the album instead of to the artist. This does the same, once per
 * row, and hands that one episode to both steps.
 *
 * **WHAT STOPS IT, and what each one keeps.** STOP cancels the download the run
 * started and keeps what finished; a download the listener started with a row's
 * own ↓ goes on, and only the wait for it ends. A full queue stops it BEFORE the next download, so no
 * data goes to an episode the queue cannot take. No room stops it once. An
 * account switch stops it: the list and the queue belong to the account the
 * press was made in. In every case the rows not yet done stay on the list.
 *
 * **THE BACKGROUND.** A web app cannot download in the background: Chrome on
 * Android freezes the page about a minute after it is hidden (the #793 report's
 * own playback log shows `vis state=hidden`, then `freeze` sixty seconds later).
 * This loop is then frozen with it and goes on when the app comes back. A
 * download the freeze breaks fails like any other: its row stays, with its
 * error. A killed app loses only the run — every download that finished is a
 * record on disk, and a second press queues those rows with no new download.
 */

export type BatchStop = 'stopped' | 'queue-full' | 'no-room' | 'account';

export interface BatchFailure {
  /** The ROW's `epKey`, which is what the list renders and removes by. */
  key: string;
  title: string;
  message: string;
}

export interface NewEpisodesBatchState {
  phase: 'idle' | 'running' | 'done';
  /** The account the run was started in — `npub`, or null signed out. */
  owner: string | null;
  /** The page the press was made on (`/podcasts` or For you, PR 3b): only that
   *  page's section shows the run's progress and its closing sentence, so a
   *  run of podcast episodes never paints itself over the new tracks. */
  page: 'podcasts' | 'music' | null;
  /** Rows the run works on. */
  total: number;
  /** 0-based position of the row being worked on. */
  index: number;
  /** The row being worked on, by its `epKey`. */
  currentKey: string | null;
  currentTitle: string | null;
  /** The FEED's episode for the current row, once loaded: the download's
   *  progress is read off it (`downloadManager.getEpisodeState`). */
  currentEpisode: Episode | null;
  step: 'load' | 'download' | 'queue' | null;
  /** A row whose SLOW download goes on while the run works on a later one,
   *  by title — so the card can say why that row is still on the list. */
  besideTitle: string | null;
  /** Rows that reached the queue and left the list. */
  moved: number;
  /** Of `moved`, the streams (an HLS manifest): queued with no download, so
   *  the closing sentence does not call them downloaded. */
  streamed: number;
  failed: BatchFailure[];
  stop: BatchStop | null;
  /** The `epKey`s this run removed, so a section that is on screen drops them
   *  at once — and a check pass running meanwhile does not paint them back. */
  removed: string[];
  /** A removal did not reach disk (`storage.newEpisodeMarks.set`). */
  saveFailed: boolean;
  /** With `stop: 'no-room'`: the sentence with this browser's numbers — the
   *  refused row's own, or the room check's (`noSpaceMessage`). */
  noSpaceText: string | null;
}

const IDLE: NewEpisodesBatchState = {
  phase: 'idle', owner: null, page: null, total: 0, index: 0, currentKey: null, currentTitle: null,
  currentEpisode: null, step: null, besideTitle: null, moved: 0, streamed: 0, failed: [], stop: null, removed: [], saveFailed: false,
  noSpaceText: null,
};

let state: NewEpisodesBatchState = IDLE;
const listeners = new Set<() => void>();
/** Set by the press, before its first `await`, so a second press cannot start a
 *  second run in the gap. */
let busy = false;
let stopAsked = false;
/** The downloads STOP cancels — every one this run started, by the key it is
 *  filed under: the current row's, and a slow row's still running beside it. A
 *  download the LISTENER started (the row's own ↓) is never in it: STOP is not a
 *  request to throw that one away. */
const runKeys = new Set<string>();
/** Resolved by STOP, so a run waiting on a download it did not start stops
 *  waiting at once instead of when that download ends. */
let wakeOnStop: (() => void) | null = null;
let stopped: Promise<void> = Promise.resolve();
/**
 * Rows the listener removed — by ✕ or CLEAR — after the press. The run took its
 * list at the press, so without this it would still download, queue and remove
 * a row the listener had just said they do not want.
 */
const skipped = new Set<string>();

/** ✕ and CLEAR call this: a removed row is not worked on by a running press. */
export function skipNewEpisodesBatchRows(keys: string[]): void {
  if (state.phase !== 'running') return;
  for (const k of keys) skipped.add(k);
}

function set(next: Partial<NewEpisodesBatchState>) {
  state = { ...state, ...next };
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useNewEpisodesBatch(): NewEpisodesBatchState {
  return useSyncExternalStore(subscribe, () => state, () => IDLE);
}

/**
 * ONE ROW OFF THE LIST, on disk — the write ✕ makes, and the one this run makes.
 *
 * The row goes and the MARKS stay, so the next pass does not fetch it again;
 * the key joins `dismissed`, so a pass that was already running does not write
 * it back. Read from disk at the moment of the write, never from a render: a
 * pass may have written a newer list since.
 */
export function removeNewEpisodeRow(
  npub: string | null,
  key: string,
): { record: NewEpisodeMarks; saved: boolean } {
  const stored = storage.newEpisodeMarks.get(npub);
  const record: NewEpisodeMarks = {
    ...stored,
    rows: (stored.rows ?? []).filter((r) => epKey(r) !== key),
    dismissed: capDismissed([...(stored.dismissed ?? []), key]),
  };
  return { record, saved: storage.newEpisodeMarks.set(npub, record) };
}

/**
 * The press after the question. `rows` is the list as the section shows it.
 *
 * The plan is asked AGAIN here, not taken from what the question showed, so an
 * episode that finished downloading while the question was on screen is not
 * charged — `downloadAlbum`'s rule. The room check is for the whole spend,
 * before anything starts, for `downloadAlbum`'s reason too: per-episode checks
 * alone would download four of ten and then refuse.
 */
/**
 * The plan for `rows` against the listen queue as it is NOW: the room left in
 * it, and the rows already in it (#800). The question and the press both ask
 * this, so the count, the size and the room check are for the rows the press
 * can finish — the run stops before the first row the queue cannot take.
 */
export function planNewEpisodesBatch(rows: Episode[]): BatchPlan {
  const q = queue();
  const inQ = new Set(q.map((i) => epKey(i.episode)));
  return downloadManager.planNewEpisodes(rows, Math.max(0, LISTEN_QUEUE_CAP - q.length), (e) => inQ.has(epKey(e)));
}

export async function startNewEpisodesBatch(
  owner: string | null,
  rows: Episode[],
  page: 'podcasts' | 'music' = 'podcasts',
): Promise<'started' | 'busy' | 'nothing' | 'no-room' | 'queue-full'> {
  if (busy) return 'busy';
  busy = true;
  try {
    await downloadManager.hydrate();
    const plan = planNewEpisodesBatch(rows);
    if (!plan.rows.length) { busy = false; return plan.overRoom > 0 ? 'queue-full' : 'nothing'; }
    if (plan.knownBytes > 0 && (await downloadManager.roomFor(plan.knownBytes)) === 'no') {
      busy = false;
      return 'no-room';
    }
    stopAsked = false;
    stopped = new Promise((resolve) => { wakeOnStop = resolve; });
    skipped.clear();
    set({ ...IDLE, phase: 'running', owner, page, total: plan.rows.length });
    void run(owner, plan.rows.map((i) => rows[i]), plan.overRoom);
    return 'started';
  } catch {
    busy = false;
    return 'nothing';
  }
}

/** STOP: cancel the run's downloads, keep what finished, start nothing more. */
export function stopNewEpisodesBatch(): void {
  if (state.phase !== 'running') return;
  stopAsked = true;
  wakeOnStop?.();
  for (const k of runKeys) void downloadManager.cancel(k);
}

/**
 * Forget a FINISHED run's closing sentence. The section calls this when it
 * unmounts, so "3 episodes added to the queue." does not greet the listener
 * hours later, over a list a later check has refilled. A running press is
 * never touched.
 */
export function forgetNewEpisodesBatchResult(): void {
  if (state.phase === 'done') set(IDLE);
}

/** How many sections show this state now (`viewNewEpisodesBatch`). */
let viewers = 0;

/**
 * The section's mount: counts it on screen, and forgets the sentence when it
 * leaves. The count is the other half of that rule: a run that ENDS while no
 * section is on screen (the listener pressed, then left /new) has nobody to say
 * its sentence to, so it keeps none. The unmount alone missed that case, and
 * only in a production build — React's development double mount ran the
 * forget a second time after the run, which hid it from `e2e:newbatch` §9 on
 * `next dev`.
 */
export function viewNewEpisodesBatch(): () => void {
  viewers++;
  return () => {
    viewers--;
    forgetNewEpisodesBatchResult();
  };
}

const accountNow = () => useApp.getState().identity?.npub ?? null;
const queue = () => useApp.getState().listenQueue;
const inQueue = (e: Episode) => {
  const k = epKey(e);
  return queue().some((i) => epKey(i.episode) === k);
};
const queueFull = () => queue().length >= LISTEN_QUEUE_CAP;

const MESSAGE: Record<'leave-not-loaded' | 'leave-download-failed' | 'leave-not-queued', string> = {
  'leave-not-loaded': 'Could not load this episode from its feed.',
  'leave-download-failed': 'The download did not finish.',
  'leave-not-queued': 'Could not add it to the queue.',
};

/** One row the run has started. */
interface RunRow {
  i: number;
  key: string;
  title: string;
  episode: Episode | null;
  step: NewEpisodesBatchState['step'];
  /** In the listen queue already, or never going there: it holds no place. */
  enqueued: boolean;
  /** Resolves once this row's own download runs, is slow, and one more may
   *  start beside it — the moment the run may go on to the next row. */
  slow: Promise<'slow'>;
  markSlow: () => void;
}

async function run(owner: string | null, work: Episode[], overRoom: number): Promise<void> {
  const failed: BatchFailure[] = [];
  const removed: string[] = [];
  let moved = 0;
  let streamed = 0;
  let stop: BatchStop | null = null;
  /** A stop that a row left running beside a later one reached by itself — the
   *  queue filled before it could join it, say. The run stops at its next row. */
  let rowStop: BatchStop | null = null;
  /** Set when THIS run ends. `stopAsked` is the press's, and the next press
   *  resets it: a row still loading its feed when STOP ended the run would then
   *  go on inside the next run, writing its title and counts into that run's
   *  card and downloading a row the listener stopped (#812's approver). */
  let over = false;
  const halted = (): BatchStop | null =>
    over || stopAsked ? 'stopped' : accountNow() !== owner ? 'account' : rowStop;

  /** Rows whose slow download goes on while the run works on a later row. */
  const behind = new Map<RunRow, Promise<BatchStop | null>>();
  let current: RunRow | null = null;
  const publish = () => {
    const r = current;
    const beside = [...behind.keys()].find((b) => b !== r) ?? null;
    set({
      index: r?.i ?? state.index,
      currentKey: r?.key ?? null,
      currentTitle: r?.title ?? null,
      currentEpisode: r?.episode ?? null,
      step: r?.step ?? null,
      besideTitle: beside?.title ?? null,
    });
  };
  /**
   * The queue as THIS row sees it: what is in it, plus a place held for every
   * row left downloading beside a later one. Without the hold, a later row
   * fills the last place and the slow row — 222 MB spent — is refused at the
   * end. A row does not hold a place against itself.
   */
  const queueFullFor = (row: RunRow) =>
    queue().length + [...behind.keys()].filter((b) => b !== row && !b.enqueued).length >= LISTEN_QUEUE_CAP;
  /** Bytes still on their way to the device from rows left running behind: not
   *  on disk yet, so `roomFor` cannot see them. */
  const bytesBehind = () =>
    [...behind.keys()].reduce((sum, b) => sum + (b.episode && !downloadManager.isStored(b.episode) ? downloadManager.sizeHint(b.episode) ?? 0 : 0), 0);

  /** One row, start to end: load, download, queue, remove — `batchStep` decides
   *  each step. Returns the stop it reached, or null when the run may go on. */
  const workRow = async (row: RunRow, src: Episode): Promise<BatchStop | null> => {
    const loaded = src.guid && src.feedId
      ? await loadEpisodeFromFeed(src.feedId, src.guid).catch(() => null)
      : null;
    const real = loaded?.episode ?? null;
    const early = halted();
    if (early) return early;
    row.episode = real;
    publish();

    // A stream (an HLS manifest) PLAYS, so it is queued; there is no file to
    // keep, so it skips the download and the space check (Chad, 2026-12-05).
    // Read off the FEED's episode, which is what the queue will play.
    const streamOnly = !!real && enclosureKind(real.enclosureUrl, real.liveStatus) === 'stream';
    if (streamOnly) row.enqueued = true; // no place to hold: it queues at once
    const facts: BatchRowFacts = {
      loaded: !!real,
      streamOnly,
      stored: !!real && downloadManager.isStored(real),
      queued: !!real && inQueue(real),
      queueFull: queueFullFor(row),
      room: 'unknown',
      downloadTried: false,
      enqueueTried: false,
    };
    // Asked per episode, once, and only when there is something to fetch: the
    // up-front check covered the TOTAL the feed stated, and this one is what
    // stops the run once instead of failing every row after the first refusal.
    // A slow row still running behind holds bytes that are not on disk yet, so
    // they are asked for too.
    if (real && !facts.stored && !streamOnly) {
      const size = downloadManager.sizeHint(real);
      facts.room = await downloadManager.roomFor(size ? size + bytesBehind() : size);
    }

    for (;;) {
      const h = halted();
      if (h) return h;
      // Removed by the listener while it was being worked on: what has
      // happened stays (a finished download, a queued episode), nothing more.
      if (skipped.has(row.key)) return null;
      const next = batchStep(facts);
      if (next === 'download' && real && loaded) {
        row.step = 'download';
        publish();
        // Already queued or running: the listener pressed this row's own ↓
        // first. The run waits for that download and never cancels it — STOP
        // stops the run, and the race below stops the WAIT.
        const theirs = ['queued', 'downloading'].includes(downloadManager.getEpisodeState(real).status);
        const dlKey = downloadManager.storedKeyFor(real);
        if (dlKey && !theirs) runKeys.add(dlKey);
        // The move-on signal: this download is slow and one more may start
        // beside it. Dropped when the download ends, whichever way.
        const watch = new AbortController();
        if (dlKey) {
          void downloadManager.whenSlowBeside(dlKey, watch.signal).then(() => {
            if (!watch.signal.aborted) row.markSlow();
          });
        }
        await Promise.race([downloadManager.download(real, loaded.podcast), stopped]);
        watch.abort();
        if (dlKey) runKeys.delete(dlKey);
        facts.downloadTried = true;
        facts.stored = downloadManager.isStored(real);
        // Refused by the STORE, not by the network: every later row would be
        // refused the same way after spending its file, so the run stops.
        facts.noSpace = !facts.stored && downloadManager.getEpisodeState(real).reason === 'no-space';
        // Asked again: a slow download can end many minutes later, and the
        // queue may have filled meanwhile.
        facts.queueFull = queueFullFor(row);
        continue;
      }
      if (next === 'enqueue' && real && loaded) {
        row.step = 'queue';
        publish();
        useApp.getState().enqueueEpisode(real, loaded.podcast);
        facts.enqueueTried = true;
        facts.queued = inQueue(real);
        if (facts.queued) row.enqueued = true;
        facts.queueFull = queueFullFor(row);
        continue;
      }
      if (next === 'remove') {
        const { saved } = removeNewEpisodeRow(owner, row.key);
        moved += 1;
        if (streamOnly) streamed += 1;
        removed.push(row.key);
        set({ moved, streamed, removed: [...removed], saveFailed: state.saveFailed || !saved });
        return null;
      }
      if (next === 'stop-queue-full') return 'queue-full';
      if (next === 'stop-no-room') {
        if (!state.noSpaceText) {
          set({
            noSpaceText: facts.noSpace
              ? downloadManager.getEpisodeState(real).error ?? null
              : await downloadManager.noSpaceText(real && downloadManager.sizeHint(real) ? downloadManager.sizeHint(real)! + bytesBehind() : null),
          });
        }
        return 'no-room';
      }
      // 'leave-*': this row stays on the list, and the run goes on.
      const why = next as keyof typeof MESSAGE;
      const own = why === 'leave-download-failed' && real
        ? downloadManager.getEpisodeState(real).error
        : undefined;
      failed.push({ key: row.key, title: row.title, message: own ?? MESSAGE[why] ?? MESSAGE['leave-download-failed'] });
      set({ failed: [...failed] });
      return null;
    }
  };

  try {
    for (let i = 0; i < work.length; i++) {
      if ((stop = halted())) break;
      const src = work[i];
      const key = epKey(src);
      if (skipped.has(key)) continue;
      let markSlow: () => void = () => {};
      const slow = new Promise<'slow'>((resolve) => { markSlow = () => resolve('slow'); });
      const row: RunRow = { i, key, title: src.title, episode: null, step: 'load', enqueued: false, slow, markSlow: () => markSlow() };
      current = row;
      publish();
      const task = workRow(row, src);
      const first = await Promise.race([task, row.slow, stopped.then(() => 'halt' as const)]);
      if (first === 'slow') {
        // Its download goes on; the run goes on to the next row.
        behind.set(row, task);
        void task.then((s) => {
          if (s && s !== 'stopped' && s !== 'account' && !rowStop) rowStop = s;
          behind.delete(row);
          publish();
        });
        continue;
      }
      // STOP ends the run at once, also while this row loads its feed: `over`
      // stops that row at its next check, whatever a later press does.
      if (first === 'halt') { stop = halted(); break; }
      if (first) { stop = first; break; }
    }
    // The rows left running behind: the run ends when the last one does. The
    // card shows the one that is left.
    while (behind.size) {
      current = behind.keys().next().value ?? null;
      publish();
      await Promise.race([...behind.values(), stopped]);
      if (stopAsked) await Promise.allSettled([...behind.values()]);
    }
    if (!stop) stop = halted();
    // The plan left rows out for want of queue room, and the queue is full
    // now: say so, as the run does when it reaches a full queue itself.
    if (!stop && overRoom > 0 && queueFull()) stop = 'queue-full';
  } finally {
    over = true;
    runKeys.clear();
    wakeOnStop = null;
    skipped.clear();
    busy = false;
    set({ phase: 'done', stop, currentKey: null, currentTitle: null, currentEpisode: null, step: null, besideTitle: null });
    if (viewers === 0) forgetNewEpisodesBatchResult();
  }
}
