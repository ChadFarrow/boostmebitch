import {
  artCandidates, deletesAfterPlay, downloadFeedId, downloadParentFeed, episodeSound, mainFileIsVideo, ownFeedId, soundAlternates, soundMayDiffer, valueNotRead,
} from '../util';
import type { Episode, Podcast } from '../types';
import type { NoSpaceSubject } from './download-rules';
import { DOWNLOAD_GATE_TICK_MS, DownloadSlots, NOT_STARTED_NO_SPACE, albumPlan, blobMediaType, canContinue, dueOnOpen, isVideoEnclosure, openVerdict, orphanRuns, chaptersRequestUrl, downloadKey, isDownloadable, isQuotaError, newEpisodesBatchPlan, noSpaceMessage, playlistPlan, partialEndVerdict, transcriptRequestUrl } from './download-rules';
import type { AlbumPlan, AlbumTrackState, BatchPlan, PartialEnd, PlaylistPlan } from './download-rules';
import * as cache from './downloads-cache';
import { endOf } from './downloads-cache';
import * as db from './downloads-db';
import * as parts from './downloads-parts';
import type { DownloadRecord } from './downloads-db';
import type { PartialRow, RecordBase } from './downloads-parts';
import { loadItemValue, resolveEpisodeByGuid, warmEpisodeCache } from '../podcast-meta';

/**
 * The downloads engine: one module singleton, read through
 * `useSyncExternalStore`.
 *
 * NOT THE ZUSTAND STORE. `lib/store.ts` is documented as in-memory only and is
 * rebuilt on every reload and every Fast Refresh; a download is bytes on a disk
 * that outlive both. Keeping the two apart also means a download in flight is
 * not a render dependency of the player.
 *
 * ONE AT A TIME, DELIBERATELY. StableKraft runs three. This feature exists for a
 * connection too thin to stream on, and on that connection three parallel
 * downloads starve the episode the listener is currently playing — turning the
 * fix into the symptom. A queue, not a pool.
 *
 * UNLESS THE ONE RUNNING IS SLOW — then ONE more starts beside it, never a third
 * (`DownloadSlots` in download-rules.ts, where `check:downloads` drives it with
 * a fake clock). Chad, 2026-12-05: DOWNLOAD + QUEUE ALL took 14 of 34 episodes
 * and then sat behind one self-hosted show at 94 KB/s, its 222 MB file at 10-15%
 * with twenty episodes waiting — *"let's apply that fix where we just start
 * moving on to the next one also."* A download that brings in under 200 KB/s for
 * a whole 30 s window is slow; the next waiter then starts beside it. The slow
 * one keeps going and is never stopped or restarted. When it ends or speeds up,
 * the queue is one at a time again: what started beside it is judged on its own
 * window. The reasoning for each number is on its constant.
 *
 * What the exception costs, stated plainly: on a link that is ITSELF below
 * 200 KB/s, every download is slow, so after 30 s two run at once — one more
 * than the rule above allows, never three. That is the price of the fix Chad
 * approved; nothing here tries to tell a slow host from a slow link. Each holds
 * at most one part in memory (`PART_BYTES`) — two files at once only in a
 * browser that cannot keep a Blob in IndexedDB (`partsStoreMode`).
 *
 * A DOWNLOAD SURVIVES THE PAGE (PR 4 of #821). Chad, 2026-12-06: "A reload, a
 * reloaded app. When open backup should pick back up these downloads." Each one
 * writes a `partials` row when it is QUEUED, so on the next open every download
 * that was waiting or running starts again by itself, in the order pressed,
 * through this same queue (`reopen`) — and a proxied one continues from its
 * saved parts. Each run holds its slot and then the Web Lock `bmb-dl:<key>`,
 * so two tabs never download one file at once: the second gives its slot back,
 * waits, and then finds the record (`inTurn`). A browser with no Web Locks
 * starts nothing by itself (`openVerdict`'s `paused`). What each end keeps is
 * `partialEndVerdict`.
 */

/**
 * `paused`: a download that was waiting or running when the page went away, in
 * a browser with no Web Locks, where nothing starts by itself (`openVerdict`). A
 * press continues it. Every other browser restarts it instead.
 */
export type DownloadStatus = 'idle' | 'queued' | 'downloading' | 'downloaded' | 'error' | 'paused';

export interface DownloadState {
  status: DownloadStatus;
  /** 0..1 while downloading, when the host sent a `Content-Length` — and the
   *  saved share while one that came back waits for its turn. */
  fraction: number | null;
  /** Written to be shown to a person, not logged. */
  error?: string;
  /** Why it failed, where a surface or the batch must ACT on it: the device
   *  would not store it. Read this, never the words of `error`. */
  reason?: 'no-space';
  /** Bytes saved as parts that a press continues from (`error`, `paused`). */
  saved?: { bytes: number; total: number | null };
}

const IDLE: DownloadState = { status: 'idle', fraction: null };

/**
 * The storage surface, injected so `scripts/e2e-downloads.mjs` can drive the
 * engine against a fake — no Cache API, no IndexedDB, no network.
 *
 * **A `check:*` script cannot reach it**, and that is a property of this module
 * rather than an oversight: it imports `../util`, which plain Node cannot
 * resolve without an extension, so it will not load under
 * `--experimental-strip-types`. That is exactly why the decisions worth pinning
 * live in `download-rules.ts`, which is import-free, and why this file holds
 * orchestration only. Anything here that starts to look like a rule belongs
 * down there.
 */
export interface DownloadsBackend {
  downloadBytes: typeof cache.downloadBytes;
  deleteBytes: typeof cache.deleteBytes;
  getObjectUrl: typeof cache.getObjectUrl;
  clearAllBytes: typeof cache.clearAllBytes;
  downloadImage: typeof cache.downloadImage;
  getImageObjectUrl: typeof cache.getImageObjectUrl;
  deleteImage: typeof cache.deleteImage;
  cacheDoc: typeof cache.cacheDoc;
  deleteDocs: typeof cache.deleteDocs;
  requestPersistence: typeof cache.requestPersistence;
  hasRoomFor: typeof cache.hasRoomFor;
  estimateUsage: typeof cache.estimateUsage;
  putRecord: typeof db.putRecord;
  getAllRecords: typeof db.getAllRecords;
  deleteRecord: typeof db.deleteRecord;
  clearAllRecords: typeof db.clearAllRecords;
  getRecord: typeof db.getRecord;
  getPartsObjectUrl: typeof parts.getPartsObjectUrl;
  deleteParts: typeof parts.deleteParts;
  deleteRun: typeof parts.deleteRun;
  clearAllParts: typeof parts.clearAllParts;
  listPartRows: typeof parts.listPartRows;
  queuePartial: typeof parts.queuePartial;
  putPartial: typeof parts.putPartial;
  getPartial: typeof parts.getPartial;
  listPartials: typeof parts.listPartials;
  deletePartial: typeof parts.deletePartial;
}

const realBackend: DownloadsBackend = {
  downloadBytes: cache.downloadBytes,
  deleteBytes: cache.deleteBytes,
  getObjectUrl: cache.getObjectUrl,
  clearAllBytes: cache.clearAllBytes,
  downloadImage: cache.downloadImage,
  getImageObjectUrl: cache.getImageObjectUrl,
  deleteImage: cache.deleteImage,
  cacheDoc: cache.cacheDoc,
  deleteDocs: cache.deleteDocs,
  requestPersistence: cache.requestPersistence,
  hasRoomFor: cache.hasRoomFor,
  estimateUsage: cache.estimateUsage,
  putRecord: db.putRecord,
  getAllRecords: db.getAllRecords,
  deleteRecord: db.deleteRecord,
  clearAllRecords: db.clearAllRecords,
  getRecord: db.getRecord,
  getPartsObjectUrl: parts.getPartsObjectUrl,
  deleteParts: parts.deleteParts,
  deleteRun: parts.deleteRun,
  clearAllParts: parts.clearAllParts,
  listPartRows: parts.listPartRows,
  queuePartial: parts.queuePartial,
  putPartial: parts.putPartial,
  getPartial: parts.getPartial,
  listPartials: parts.listPartials,
  deletePartial: parts.deletePartial,
};

/**
 * How long after the first good library read the parts sweep runs: off the
 * path of the first play, and once per page load.
 */
const PARTS_SWEEP_DELAY_MS = 15_000;

/**
 * How long after a FAILED library read the manager reads again, one entry per
 * retry. After the last, a surface that mounts asks again, and so does
 * `/downloads`' TRY AGAIN (`readError`).
 */
const READ_RETRY_MS = [2_000, 10_000, 30_000] as const;

/** How long one feed read before a download may hold back the next one. */
const ASK_TURN_MS = 10_000;

export class DownloadManager {
  private backend: DownloadsBackend;
  private records = new Map<string, DownloadRecord>();
  /**
   * itemGuid -> key. The second-chance lookup, held in memory because it sits
   * in front of `el.src = …` and an IndexedDB round trip there would delay the
   * start of every episode, downloaded or not.
   */
  private byItemGuid = new Map<string, string>();
  private states = new Map<string, DownloadState>();
  private controllers = new Map<string, AbortController>();
  /** Downloads that were WAITING when one before them was refused for space:
   *  aborted unstarted, and shown as refused rather than cancelled. */
  private refusedForSpace = new Set<string>();
  /**
   * The promise of each download queued or running, by key. A second
   * `download()` of the same file returns THIS, so it resolves when the bytes
   * are stored (or not) — see `download`.
   */
  private inflight = new Map<string, Promise<boolean>>();
  private listeners = new Set<() => void>();
  private version = 0;
  private hydrated = false;
  private hydrating: Promise<void> | null = null;
  /**
   * The last IndexedDB read THREW, so the library in memory is not the library
   * on disk. See `readError`.
   */
  private readFailed = false;
  private readRetries = 0;
  private readRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Who may download now: one at a time, or two while every one running is
   *  slow. See the header, and `DownloadSlots`. */
  private slots = new DownloadSlots();
  /** A download waiting for its slot, by key: called when the gate starts it. */
  private waiters = new Map<string, () => void>();
  /** Asks the gate again while anything runs: a stalled download delivers no
   *  chunk, so no chunk can be what notices it is slow. */
  private gateTimer: ReturnType<typeof setInterval> | null = null;
  /** DOWNLOAD + QUEUE ALL waiting to go on to its next row (`whenSlowBeside`). */
  private roomWaiters = new Set<() => void>();
  private persistenceAsked = false;
  private partsSwept = false;
  /**
   * The `partials` rows this tab knows, by key: read once on open (`reopen`),
   * then kept by its own downloads — queued, each part, each end. "Not
   * finished" on `/downloads`, the saved bytes, and what a press continues from.
   */
  private partials = new Map<string, PartialRow>();
  /** Item guid -> what was queued for it in this tab: see `unfinishedKey`. */
  private queuedFor = new Map<string, RecordBase>();
  /** Feeds being asked for the audio file of a video, by the pressed episode's key. */
  private asks = new Map<string, Promise<Episode | null>>();
  private askTurn: Promise<unknown> = Promise.resolve();
  private reopened = false;

  constructor(backend: DownloadsBackend = realBackend) {
    this.backend = backend;
    // A page Chrome froze (Android, about a minute after it is hidden) and then
    // resumed brought in no bytes while it slept, which says nothing about any
    // host. NOT a long gap between ticks: a hidden tab's timers are slowed to
    // one a minute, so every gap would look like a freeze — and switching tabs
    // must not stop the queue or its slow-host rule.
    if (typeof document !== 'undefined') {
      document.addEventListener('resume', () => this.slots.restartWindows(Date.now()));
    }
  }

  // --- the useSyncExternalStore surface -------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    // Hydrating on first subscribe rather than at module load keeps IndexedDB
    // off the critical path of a cold page, and means nothing runs on a server
    // render. After a failed read, a surface mounting later asks again — but
    // not while a timed retry is already due (`READ_RETRY_MS`).
    if (!this.hydrated || (this.readFailed && !this.readRetryTimer)) void this.hydrate();
    return () => { this.listeners.delete(fn); };
  };

  getVersion = (): number => this.version;

  private bump() {
    this.version += 1;
    for (const fn of this.listeners) fn();
  }

  /**
   * False until the IndexedDB read has landed.
   *
   * A surface MUST gate its empty copy on this. `<FavoritesPage>` shipped saying
   * "Nothing saved yet." over a full library because it had no in-flight state,
   * and it self-corrected a moment later, which is what made it worse: the
   * listener sees a claim that their library is empty and then watches it fill.
   */
  ready = (): boolean => this.hydrated;

  /**
   * True when the read THREW: `ready()` is true so nothing hangs, but the list
   * in memory is not the list on disk, so no surface may say "nothing
   * downloaded" and no control may offer to download what may already be there.
   *
   * Full-code review 2026-11-19: a failed read used to be treated as an empty
   * library, for the life of the tab — every download hidden until a reload,
   * under "Nothing downloaded yet". It retries now (`READ_RETRY_MS`, then on the
   * next surface that mounts, and on `/downloads`' TRY AGAIN).
   */
  readError = (): boolean => this.readFailed;

  /** `/downloads`' TRY AGAIN: read now, ahead of any timed retry. */
  retryRead = (): Promise<void> => {
    if (this.readRetryTimer) { clearTimeout(this.readRetryTimer); this.readRetryTimer = null; }
    return this.hydrate();
  };

  async hydrate(): Promise<void> {
    if (this.hydrated && !this.readFailed) return;
    if (this.hydrating) return this.hydrating;
    this.hydrating = (async () => {
      let ok = false;
      try {
        // MERGED into what is in memory, never replacing it: a download that
        // finished while the read was failing is real, and is already there.
        for (const r of await this.backend.getAllRecords()) this.remember(r);
        ok = true;
      } catch {
        // No IndexedDB, a blocked upgrade, or a transient failure. NOT an empty
        // library: `readError()` says so, and a retry is scheduled.
      }
      this.readFailed = !ok;
      if (ok) {
        this.readRetries = 0;
      } else if (typeof window !== 'undefined' && !this.readRetryTimer && this.readRetries < READ_RETRY_MS.length) {
        this.readRetryTimer = setTimeout(() => {
          this.readRetryTimer = null;
          void this.hydrate();
        }, READ_RETRY_MS[this.readRetries++]);
      }
      this.hydrated = true;
      this.hydrating = null;
      this.bump();
      if (ok) void this.upgradeLegacyIds();
      if (ok) void this.reopen();
      if (ok) this.scheduleSweep();
    })();
    return this.hydrating;
  }

  /**
   * Once per page load, after a GOOD library read: delete the parts of every
   * run that no record names and that has been quiet for an hour
   * (`orphanRuns`) — a download the page lost in the middle (a crash, a tab the
   * phone closed), or the losing run of two tabs that downloaded one file.
   *
   * The records are read FRESH from disk here, never taken from memory: another
   * tab may have finished a download since this one hydrated, and its run is
   * named only by a record this tab has not seen. After a failed read nothing
   * runs, because every run would look unnamed. A failure deletes nothing and
   * is not retried until the next load.
   */
  private scheduleSweep(): void {
    if (this.partsSwept || typeof window === 'undefined') return;
    this.partsSwept = true;
    setTimeout(() => { void this.sweepParts(); }, PARTS_SWEEP_DELAY_MS);
  }

  private async sweepParts(): Promise<void> {
    try {
      const rows = await this.backend.listPartRows();
      if (!rows.length) return;
      // A run is live while a record OR a `partials` row names it: the saved
      // parts of a download that waits for RETRY, or for the next open, are
      // not orphans. A row that cannot be read deletes nothing (the throw).
      const live = [
        ...(await this.backend.getAllRecords()).map((r) => r.partsRun),
        ...(await this.backend.listPartials()).map((r) => r.run),
      ].filter((run): run is string => typeof run === 'string');
      for (const o of orphanRuns(rows, live, Date.now())) {
        // This tab's own download of the file writes a part at least every
        // PART_MAX_AGE_MS, so `orphanRuns` already spares it; the check is
        // cheap and does not rest on the clock.
        if (this.controllers.has(o.key)) continue;
        await this.backend.deleteRun(o.key, o.run);
      }
    } catch {
      // A parts database that will not open, or a read that fails: delete nothing.
    }
  }

  /**
   * Once per page load, after a GOOD library read: the downloads the page lost.
   *
   * Every `partials` row is a download that was queued and has not ended. A row
   * that was waiting or running, or failed on the connection, starts again NOW,
   * by itself, in the order pressed (`dueOnOpen`), through `enqueue` — the same
   * queue, room check and refusals as a press. Nothing else spends data. A
   * failure that waits for RETRY shows its sentence and its saved bytes; with no
   * Web Locks nothing starts and the row waits for a tap (`paused`); a row
   * untouched for `PARTIAL_KEEP_MS` goes with its parts (`openVerdict`).
   *
   * Once per load and never in a loop: a restart that fails on the connection
   * waits for the NEXT open. A row whose record exists is the page going away
   * between the record's write and the row's delete: only the row goes (and a
   * run the record does not name).
   */
  private async reopen(): Promise<void> {
    if (this.reopened || typeof window === 'undefined') return;
    this.reopened = true;
    let rows: PartialRow[];
    try {
      rows = await this.backend.listPartials();
    } catch {
      return; // A parts database that will not open: nothing to bring back.
    }
    const now = Date.now();
    const locks = hasWebLocks();
    const kept: PartialRow[] = [];
    for (const row of rows) {
      if (!row || typeof row.key !== 'string' || !row.record?.enclosureUrl) continue;
      // Disk is a second parse site: the rule RETRY applies (`resume`) applies
      // here too, so a rule made stricter later is not bypassed by a saved row.
      if (!isDownloadable(row.record.enclosureUrl)) {
        await this.backend.deleteParts(row.key).catch(() => {});
        continue;
      }
      // Pressed again while this read was on its way: the press owns it now.
      if (this.inflight.has(row.key)) continue;
      const record = this.records.get(row.key);
      if (record) {
        await this.backend.deletePartial(row.key).catch(() => {});
        if (row.run && row.run !== record.partsRun) await this.backend.deleteRun(row.key, row.run).catch(() => {});
        continue;
      }
      if (openVerdict(row, now, locks) === 'expired') {
        await this.backend.deleteParts(row.key).catch(() => {});
        continue;
      }
      kept.push(row);
    }
    for (const row of kept) {
      this.partials.set(row.key, row);
      if (row.record.itemGuid) this.queuedFor.set(row.record.itemGuid, row.record);
      const verdict = openVerdict(row, now, locks);
      if (verdict === 'failed') {
        this.states.set(row.key, {
          status: 'error', fraction: null,
          error: row.error || 'Download failed — tap to retry.',
          ...(row.reason === 'no-space' ? { reason: 'no-space' as const } : {}),
          ...savedState(row),
        });
      } else if (verdict === 'paused') {
        this.states.set(row.key, { status: 'paused', fraction: savedFraction(row), ...savedState(row) });
      }
    }
    this.bump();
    for (const key of dueOnOpen(kept, now, locks)) {
      const row = this.partials.get(key);
      if (!row || this.inflight.has(key) || this.records.has(key)) continue;
      // Counted BEFORE it starts, so a page that closes again mid-file still
      // counts this open (`MAX_RESTARTS`). Each `enqueue` asks for its slot
      // before any await, so this await does not change the order.
      const counted: PartialRow = { ...row, restarts: (row.restarts ?? 0) + 1 };
      this.partials.set(key, counted);
      await this.backend.putPartial(counted).catch(() => {});
      if (!this.inflight.has(key) && !this.records.has(key)) void this.enqueue(key, counted.record, true);
    }
  }

  /**
   * Give a record written before `episodeId` existed its real Podcast Index id.
   *
   * Those records rebuild under `-fnvHash(guid)` (`downloadEpisodeId`), which is
   * the id the RSS path gives an episode PI has not indexed — right for those,
   * and wrong for a PI episode, whose time splits and boostagram `itemID` key off
   * PI's id. Only the few days #389 was live (from 2026-09-12) wrote such
   * records, so this asks PI by guid, once per load, for those only.
   *
   * Best effort, and every way it fails leaves the record exactly as it was:
   * offline, a PI miss, a "could not ask", or an answer from a DIFFERENT feed
   * than the record names — a guid is not unique across feeds, so a PI record
   * whose `feedId` disagrees is not this episode. Warm first, then resolve, the
   * same order CLAUDE.md asks of any list resolution.
   */
  private async upgradeLegacyIds(): Promise<void> {
    const legacy = [...this.records.values()].filter(
      (r) => r.episodeId === undefined && !!r.feedGuid && !!r.itemGuid,
    );
    if (!legacy.length) return;
    await warmEpisodeCache(legacy.map((r) => ({ feedGuid: r.feedGuid!, itemGuid: r.itemGuid! })))
      .catch(() => {});
    let changed = false;
    for (const r of legacy) {
      const ep = await resolveEpisodeByGuid(r.feedGuid!, r.itemGuid!).catch(() => null);
      if (!ep || !Number.isInteger(ep.id) || ep.id <= 0) continue;
      if (r.feedId && ep.feedId && ep.feedId !== r.feedId) continue;
      // Deleted while we were asking: writing it back would resurrect a record
      // whose bytes are already gone.
      if (this.records.get(r.key) !== r) continue;
      const next: DownloadRecord = { ...r, episodeId: ep.id };
      try {
        await this.backend.putRecord(next);
      } catch {
        continue;
      }
      const now = this.records.get(r.key);
      if (now === r) {
        this.remember(next);
        changed = true;
      } else if (!now) {
        // Removed during the write. The put above re-created it on disk, so
        // take it back out rather than leave an orphan record.
        await this.backend.deleteRecord(r.key).catch(() => {});
      } else {
        // Removed AND downloaded again during the write: the put above
        // overwrote the fresh record with the stale one, so restore it.
        await this.backend.putRecord(now).catch(() => {});
      }
    }
    if (changed) this.bump();
  }

  // --- reading ---------------------------------------------------------------

  /** The FILE a download of this episode is: `episodeSound`, so an item whose main file is a
   *  video is saved as its audio file when it has one (Homegrown Hits 164: 235 MB, not
   *  7.5 GB). With none, the video itself, and then its picture plays from the device. */
  keyFor(episode: Episode | null | undefined): string | null {
    return episode ? downloadKey(episodeSound(episode).source) : null;
  }

  /** The feed's stated size of that file: what a press on DOWNLOAD costs. */
  sizeHint(episode: Episode): number | undefined {
    return episodeSound(episode).length || undefined;
  }

  /** Would a press save the audio file of a video? */
  takesSound(episode: Episode): boolean {
    return episodeSound(episode).source !== episode.enclosureUrl;
  }

  /** Is this a video item whose copy on the device is its SOUND? False until hydrated, and
   *  for a video that was downloaded before its audio file was taken. */
  holdsSound(episode: Episode): boolean {
    if (!mainFileIsVideo(episode)) return false;
    const r = this.recordFor(episode);
    return !!r && !isVideoEnclosure(r.enclosureUrl, r.enclosureType);
  }

  canDownload(episode: Episode | null | undefined): boolean {
    if (!episode) return false;
    // The library could not be read, so this may already be on disk — and a
    // store that refuses a read is unlikely to take a write (`readError`).
    if (this.readFailed) return false;
    return isDownloadable(episode.enclosureUrl, episode.liveStatus);
  }

  getState(key: string | null | undefined): DownloadState {
    if (!key) return IDLE;
    const live = this.states.get(key);
    if (live) return live;
    return this.records.has(key) ? { status: 'downloaded', fraction: 1 } : IDLE;
  }

  /**
   * The key this episode's download is actually FILED UNDER, which is not
   * always the key its current `enclosureUrl` derives.
   *
   * Every episode-shaped question has to ask it this way. `recordFor` falls
   * back to the item guid precisely because an episode object is enriched in
   * place — `syncSelectedPodcast` and the `/api/feed` backfill both do it — so
   * the same episode can arrive with a new URL and therefore a new derived key.
   * `localKeyFor` already went through `recordFor`; `getEpisodeState` and
   * `download` went through `keyFor` alone, and the two answers disagreed on
   * exactly the case the fallback exists for: `<Player>` played the local bytes
   * while the button rendered `idle`, and a press downloaded the same audio a
   * second time under a second key. That is the failure `downloadKey`'s
   * idempotence rule is written against — the listener pays for the file again,
   * on the connection they downloaded it to avoid.
   *
   * Falls back to the derived key when nothing is stored, so a first download
   * is filed under the URL it was actually fetched from.
   *
   * Public because a SURFACE needs it too, not only this class: a control that
   * reads `getEpisodeState` and then acts on `keyFor` is holding a status and a
   * key that can name two different records, so its ✓ removes nothing. The one
   * answer feeds both.
   */
  storedKeyFor(episode: Episode | null | undefined): string | null {
    if (!episode) return null;
    return this.recordFor(episode)?.key ?? this.unfinishedKey(episode) ?? this.keyFor(episode);
  }

  /**
   * The key of a download of this item that waits, runs, failed or is paused. The derived
   * key alone misses a video's: a surface can hold Podcast Index's episode, which names no
   * audio file, while the press downloads the MP3 that the feed names — and its button then
   * showed no percent, no cancel and no error (review of #1034). So: what was queued last
   * for the item guid, the sound file's key, then the video's own (a download from before
   * its audio file was taken). One that runs goes before one that stopped, and of those
   * only one that a press goes on with (`goesOnWith`): the button, STOP and the cost all
   * read this key, and it must be the one that `download` works on.
   */
  private unfinishedKey(episode: Episode): string | null {
    const queued = episode.guid ? this.queuedFor.get(episode.guid) : undefined;
    const own = this.keyFor(episode);
    const found = [queued && sameFeed(queued, episode) ? queued.key : null, own, downloadKey(episode.enclosureUrl)]
      .filter((key): key is string => !!key && (this.states.has(key) || this.partials.has(key)));
    return found.find((key) => this.inflight.has(key) || this.asks.has(key))
      ?? found.find((key) => key === own || this.goesOnWith(key, episode)) ?? null;
  }

  /**
   * The record of a stopped download of ANOTHER file of the item, when a press goes on with
   * it: the item's video, with saved bytes; or the audio file of this video, while the
   * episode's feed is not read. Else null, and the press takes the file that the episode
   * names NOW: a feed that moved its file would otherwise be asked for the old, dead address
   * at every press (review of #1034).
   */
  private goesOnWith(key: string, episode: Episode): RecordBase | null {
    const queued = episode.guid ? this.queuedFor.get(episode.guid) : undefined;
    const row = this.partials.get(key);
    const record = row?.record ?? (queued?.key === key ? queued : undefined);
    // Two feeds can list one file: the row of the other feed names ITS show, and who is paid.
    if (!record || !sameFeed(record, episode)) return null;
    const video = downloadKey(episode.enclosureUrl);
    if (key === video) return canContinue(row) ? record : null;
    const unread = episode.alternateEnclosures === undefined && valueNotRead(episode);
    return unread && !!record.mainFile && downloadKey(record.mainFile.url) === video ? record : null;
  }

  getEpisodeState(episode: Episode | null | undefined): DownloadState {
    return this.getState(this.storedKeyFor(episode));
  }

  /** Newest first — the order `/downloads` renders. */
  listDownloads(): DownloadRecord[] {
    return [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * A blob URL for a download's stored cover, or `null`.
   *
   * **The caller owns revoking it**, same as `objectUrlFor`. Used by
   * `/downloads`, which is the one surface that has to render art with no
   * network — every other cover in the app goes through `/api/art`.
   */
  async coverUrlFor(key: string): Promise<string | null> {
    return this.backend.getImageObjectUrl(key);
  }

  /** What is actually stored for this key, or `null` if nothing is. */
  recordSize(key: string): number | null {
    return this.records.get(key)?.sizeBytes ?? null;
  }

  /** What the library holds: every stored file, and the saved parts of every
   *  download not finished — the browser counts both. */
  totalBytes(): number {
    let total = 0;
    for (const r of this.records.values()) total += r.sizeBytes || 0;
    for (const p of this.partials.values()) total += p.heldBytes || 0;
    return total;
  }

  /**
   * The downloads that were queued and have not ended — waiting, running,
   * failed or paused — oldest press first: "Not finished" on `/downloads`. A
   * row's live state is `getState(row.key)`.
   */
  listUnfinished(): PartialRow[] {
    return [...this.partials.values()]
      .filter((p) => !this.records.has(p.key))
      .sort((a, b) => a.queuedAt - b.queuedAt);
  }

  // --- writing ---------------------------------------------------------------

  async download(pressed: Episode, podcast?: Podcast | null): Promise<boolean> {
    if (!this.canDownload(pressed)) return false;
    // Hydrate FIRST, and unlike the play path this one may wait. `subscribe`
    // kicks hydration when the button mounts, but a press landing before that
    // read returns sees an empty `records` and starts fetching a file already
    // on disk. Nothing here is on a user-gesture deadline — `el.src` is what
    // has to stay synchronous, and that is `localKeyFor`'s job, not this one.
    await this.hydrate();

    const episode = await this.withSoundFile(pressed, podcast);
    if (!episode) return false; // cancelled meanwhile

    // `storedKeyFor`, not `keyFor` — see the note on it. An episode whose
    // enclosure URL moved is already downloaded under the old key, and asking
    // the URL alone would fetch the whole file again.
    let key = this.storedKeyFor(episode);
    const own = this.keyFor(episode);
    if (!key || !own) return false;
    if (this.records.has(key)) return true;
    if (key !== own && !this.inflight.has(key)) {
      const other = this.goesOnWith(key, episode);
      if (other) return this.enqueue(key, other, false);
      key = own;
    }
    this.dropReplaced(own, episode);
    return this.enqueue(key, recordBase(key, episode, podcast ?? null), false);
  }

  /**
   * The stopped rows of the item that this press replaces: another file of it, with no saved
   * bytes to go on with. A row that stays starts again at the next open (`openVerdict`), so
   * the big video came after all, beside its MP3 (review of #1034).
   */
  private dropReplaced(own: string, episode: Episode) {
    const video = downloadKey(episode.enclosureUrl);
    for (const row of [...this.partials.values()]) {
      const { key, record } = row;
      if (key === own || (key !== video && (!episode.guid || record.itemGuid !== episode.guid))) continue;
      if (this.inflight.has(key) || this.records.has(key) || canContinue(row) || !sameFeed(record, episode)) continue;
      void this.dropRow(row).catch(() => {}); // it stays then, under "Not finished"
    }
  }

  /**
   * One stopped row away, and never a file. This tab's memory does not see another tab, which
   * can have started the row again, or finished it: so the disk is asked inside the file's
   * lock, and only the row as this tab knows it goes. Nobody pressed DELETE here (`remove`).
   */
  private async dropRow({ key, updatedAt }: PartialRow): Promise<void> {
    await this.underLock(key, async () => {
      const [record, row] = await Promise.all([this.backend.getRecord(key), this.backend.getPartial(key)]);
      if (record || this.inflight.has(key) || (row && row.updatedAt !== updatedAt)) return;
      await this.backend.deleteParts(key);
      this.partials.delete(key);
      this.setState(key, null);
    });
  }

  /**
   * The episode with its audio file, for a video whose alternates nobody read: Podcast Index
   * does not index them. Its feed is asked first; no answer leaves the file that the button
   * named. It reads as queued meanwhile, and a cancel is honoured (null). ONE feed at a time:
   * DOWNLOAD ALBUM presses every row at once. A cancelled or slow read does not hold the next.
   */
  private withSoundFile(pressed: Episode, podcast?: Podcast | null): Promise<Episode | null> {
    const key = this.keyFor(pressed);
    if (!key || !soundMayDiffer(pressed) || pressed.alternateEnclosures !== undefined || !valueNotRead(pressed)
      || this.recordFor(pressed)) return Promise.resolve(pressed);
    const running = this.asks.get(key);
    if (running) return running;
    // Under way. After a failure the feed is asked again: a retry that did not ask would
    // take the video, or the old address of a file that moved.
    const known = this.unfinishedKey(pressed);
    if (known && this.inflight.has(known)) return Promise.resolve(pressed);
    const controller = new AbortController();
    const { signal } = controller;
    this.controllers.set(key, controller);
    const before = this.states.get(key) ?? null;
    this.setState(key, { status: 'queued', fraction: null });
    let next = () => {};
    const freed = new Promise<void>((resolve) => { next = resolve; });
    const ask = this.askTurn.then(async () => {
      setTimeout(next, ASK_TURN_MS);
      const r = signal.aborted ? null : await loadItemValue(pressed, podcast);
      if (signal.aborted) return null;
      done();
      // An empty list is an answer too: this feed names no audio file (any more).
      return r?.read ? { ...pressed, alternateEnclosures: soundAlternates(r.alternateEnclosures) } : pressed;
    });
    const done = () => {
      if (this.asks.get(key) !== ask) return;
      this.asks.delete(key);
      this.controllers.delete(key);
      this.setState(key, signal.aborted ? before : null);
    };
    signal.addEventListener('abort', () => { done(); next(); });
    this.askTurn = Promise.race([ask, freed]).catch(() => {});
    this.asks.set(key, ask);
    return ask;
  }

  /**
   * RETRY on a "Not finished" row of `/downloads`, which holds no episode: the
   * row's own record, from its saved bytes where it can. The same queue as a
   * press.
   */
  async resume(key: string): Promise<boolean> {
    await this.hydrate();
    if (this.records.has(key)) return true;
    const row = this.partials.get(key);
    if (this.readFailed || !row || !isDownloadable(row.record.enclosureUrl)) return false;
    return this.enqueue(key, row.record, false);
  }

  /**
   * ONE download per key in flight: a second press, a restart and DOWNLOAD
   * ALBUM all get the promise of the one already queued or running.
   *
   * It answered `true` at once once, which read as "stored" to a caller that
   * awaits it. DOWNLOAD + QUEUE ALL (#793) does: it removes a row only once the
   * episode is on the device, so a row whose own ↓ was pressed first would have
   * left the list with its bytes still arriving — or never arriving, if that
   * download then failed.
   */
  private enqueue(key: string, base: RecordBase, restart: boolean): Promise<boolean> {
    const pending = this.inflight.get(key);
    if (pending) return pending;
    if (base.itemGuid) this.queuedFor.set(base.itemGuid, base);
    const run = this.fetchInto(key, base, restart);
    this.inflight.set(key, run);
    const done = () => { if (this.inflight.get(key) === run) this.inflight.delete(key); };
    run.then(done, done);
    return run;
  }

  private async fetchInto(key: string, base: RecordBase, restart: boolean): Promise<boolean> {
    // Created BEFORE the queue slot is asked for, so cancelling something that
    // is still waiting is honoured and never issues a fetch.
    const controller = new AbortController();
    const { signal } = controller;
    this.controllers.set(key, controller);
    this.setState(key, { status: 'queued', fraction: savedFraction(this.partials.get(key)) });
    // THE PLACE IN LINE IS TAKEN HERE, BEFORE ANY AWAIT. The awaits that follow
    // (the row's write, the lock, two reads) do not finish in the order they
    // began: asked after them, three downloads restarted on open began A, C, B
    // (`e2e:dlrestart` section 1, 2026-12-06). `inTurn` reads the rejection of a
    // cancel while waiting.
    const turn = this.acquire(key, signal);
    turn.catch(() => {});
    // The row, before the first byte: a reload while this waits brings it back.
    await this.writeQueued(key, base, restart);
    try {
      return await this.inTurn(key, signal, turn, () => this.runHeld(key, base, restart, signal));
    } catch (e) {
      // Only the wait for ANOTHER TAB's lock ends here (`inTurn` and `runHeld`
      // settle every other end). The row and its parts are that tab's: nothing
      // is deleted.
      if (this.refusedForSpace.has(key)) {
        this.setState(key, { status: 'error', fraction: null, error: NOT_STARTED_NO_SPACE, reason: 'no-space' });
        return false;
      }
      if (!isAbort(e)) this.setState(key, { status: 'error', fraction: null, error: messageFor(e) });
      else {
        // Cancelled while the other tab works on it: this tab forgets the row
        // (no "Not finished" ghost here), and the disk keeps it for that tab.
        this.partials.delete(key);
        this.setState(key, null);
      }
      return false;
    } finally {
      this.refusedForSpace.delete(key);
      this.controllers.delete(key);
    }
  }

  /**
   * The download, with its slot and its lock held (`inTurn`). Never throws:
   * every end is settled here, while no other tab can start this file
   * (`settle`), and before `inTurn` gives the slot to the next download.
   */
  private async runHeld(key: string, base: RecordBase, restart: boolean, signal: AbortSignal): Promise<boolean> {
    try {
      // Another tab may have finished this file while this one waited for its
      // lock: its record is on disk, and the bytes are not fetched again.
      const onDisk = await this.backend.getRecord(key).catch(() => null);
      if (onDisk) {
        this.remember(onDisk);
        this.partials.delete(key);
        await this.backend.deletePartial(key).catch(() => {});
        this.setState(key, null);
        return true;
      }
      // The row as it is NOW: another tab may have saved more of it, or
      // cancelled it. A restart goes on only while its row does; a press writes
      // its row again.
      const row = await this.backend.getPartial(key).catch(() => undefined);
      if (row) this.partials.set(key, row);
      else if (row === null && restart) {
        this.partials.delete(key);
        this.setState(key, null);
        return false;
      } else if (row === null) await this.writeQueued(key, base, false);
      if (signal.aborted) throw abortError();
      this.setState(key, { status: 'downloading', fraction: savedFraction(this.partials.get(key)) });
      await this.run(key, base, signal);
      return true;
    } catch (e) {
      // AWAITED, so the slot goes to the next download only once this one is
      // settled: `inTurn` gives it back when this returns, and the next waiter
      // started before a no-space refusal could refuse it (`refuseWaiting`).
      return await this.settle(key, e, signal);
    }
  }

  /**
   * A download that did not end stored: the row and the saved parts by its end
   * (`partialEndVerdict`), and the state a surface reads.
   */
  private async settle(key: string, e: unknown, signal: AbortSignal): Promise<false> {
    const end = endOf(e, signal);
    if (end === 'cancel') {
      if (this.refusedForSpace.delete(key)) {
        // Refused unstarted, for the room the one before it could not get.
        const kept = await this.settleRow(key, 'no-space', NOT_STARTED_NO_SPACE, 'no-space');
        this.setState(key, { status: 'error', fraction: null, error: NOT_STARTED_NO_SPACE, reason: 'no-space', ...savedState(kept) });
        return false;
      }
      // The user cancelled: nothing is kept, and nothing starts again. Not an
      // error state — back to idle, so the button reads as something they can
      // press again.
      this.partials.delete(key);
      await this.backend.deleteParts(key).catch(() => {});
      this.setState(key, null);
      return false;
    }
    const noSpace = end === 'no-space';
    // Before any await: every download still waiting is refused unstarted now,
    // while this one still holds its slot.
    if (noSpace) this.refuseWaiting(key);
    const error = messageFor(e);
    const kept = await this.settleRow(key, end, error, noSpace ? 'no-space' : undefined);
    this.setState(key, { status: 'error', fraction: null, error, ...(noSpace ? { reason: 'no-space' as const } : {}), ...savedState(kept) });
    return false;
  }

  /**
   * Apply `partialEndVerdict` to this download's row: delete the saved parts
   * a retry cannot use, and delete the row or keep it as failed. Returns the
   * row it kept. `downloadBytes` already deleted its own run when it kept
   * nothing (and told `partials`); this is the same rule, for a row it never
   * saw (refused before a byte, a memory-mode download, a run from a reload).
   */
  private async settleRow(key: string, end: PartialEnd, error: string, reason?: 'no-space'): Promise<PartialRow | null> {
    const row = this.partials.get(key);
    if (!row) return null;
    const verdict = partialEndVerdict(end, canContinue(row));
    if (!verdict.keepParts && row.run) await this.backend.deleteRun(key, row.run).catch(() => {});
    if (!verdict.keepRow) {
      this.partials.delete(key);
      await this.backend.deletePartial(key).catch(() => {});
      return null;
    }
    const next: PartialRow = {
      ...row, state: 'failed', end, error, reason, updatedAt: Date.now(),
      ...(verdict.keepParts ? {} : { run: undefined, heldBytes: 0 }),
    };
    this.partials.set(key, next);
    await this.backend.putPartial(next).catch(() => {});
    return next;
  }

  /** The `'queued'` row (`queuePartial`), best effort: with no row on disk the
   *  download still runs; only a reload would not bring it back. A press starts
   *  the restart count again (`restarts: 0`); a restart keeps it. */
  private async writeQueued(key: string, base: RecordBase, restart: boolean): Promise<void> {
    const now = Date.now();
    const fresh: PartialRow = {
      key, record: base, state: 'queued', queuedAt: now, updatedAt: now, heldBytes: 0,
      ...(restart ? {} : { restarts: 0 }),
    };
    try {
      this.partials.set(key, await this.backend.queuePartial(fresh));
    } catch {
      if (!this.partials.has(key)) this.partials.set(key, fresh);
    }
  }

  /**
   * Run `fn` holding this download's SLOT and the Web Lock `bmb-dl:<key>`,
   * which every tab of this origin holds while it downloads that file.
   *
   * The slot comes first (`turn`, asked before any await), so downloads start
   * in the order pressed. Then the lock, `ifAvailable`: free in all but one
   * case. Held, another tab downloads this file, so this one GIVES ITS SLOT
   * BACK — the next download goes — and waits for the lock (shown queued), then
   * asks for a slot again and finds that tab's record (`runHeld`), or its saved
   * parts if that tab was closed. `signal` drops either wait. With no Web Locks,
   * or a lock manager that refuses before it runs `fn`, `fn` runs at once: no
   * worse than before locks.
   *
   * It gives back only a slot it got (a release by a waiter would hand the
   * running download's slot to the next one: two at once), and only once `fn`
   * has settled.
   */
  private async inTurn(key: string, signal: AbortSignal, turn: Promise<void>, fn: () => Promise<boolean>): Promise<boolean> {
    let holding = false;
    try {
      try {
        await turn;
        holding = true;
      } catch (e) {
        // Cancelled, or refused for space, while it waited for its slot.
        return await this.settleIfFree(key, e, signal);
      }
      if (!hasWebLocks()) return await fn();
      const name = `bmb-dl:${key}`;
      let ran = false;
      let free: { done: boolean } | null;
      try {
        free = await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
          if (!lock) return null;
          ran = true;
          return { done: await fn() };
        });
      } catch (e) {
        if (ran) throw e;
        return await fn();
      }
      if (free) return free.done;
      // Another tab downloads this file. The slot goes to the next download
      // while this one waits for that tab.
      this.release(key);
      holding = false;
      return await navigator.locks.request(name, { signal }, async () => {
        try {
          await this.acquire(key, signal);
          holding = true;
        } catch (e) {
          return this.settle(key, e, signal);
        }
        return fn();
      });
    } finally {
      if (holding) this.release(key);
    }
  }

  /**
   * `settle` for a download that ended before it held its lock: cancelled, or
   * refused for space, while it waited for its slot. Every delete of a download
   * happens inside its lock, so it takes the lock when it is free. Held, another
   * tab downloads this file, and the row and its parts are that tab's: this tab
   * only forgets it.
   */
  private async settleIfFree(key: string, e: unknown, signal: AbortSignal): Promise<false> {
    if (!hasWebLocks()) return this.settle(key, e, signal);
    let settled: false | null;
    try {
      settled = await navigator.locks.request(`bmb-dl:${key}`, { ifAvailable: true }, (lock) => (lock ? this.settle(key, e, signal) : null));
    } catch {
      return this.settle(key, e, signal); // a lock manager that refuses: as with no locks
    }
    if (settled === false) return false;
    const refused = this.refusedForSpace.delete(key);
    this.partials.delete(key);
    this.setState(key, refused ? { status: 'error', fraction: null, error: NOT_STARTED_NO_SPACE, reason: 'no-space' } : null);
    return false;
  }

  private async run(key: string, base: RecordBase, signal: AbortSignal): Promise<void> {
    const stored = await this.backend.downloadBytes(key, {
      sourceUrl: base.enclosureUrl,
      enclosureType: base.enclosureType,
      // The feed's own `<enclosure length>`, which is a HINT: absent or plainly
      // wrong on plenty of feeds. It buys a room check BEFORE the request goes
      // out; `downloadBytes` re-runs it against the length the response states
      // (`statedDownloadBytes`) when the headers arrive, still ahead of the body.
      expectedBytes: base.enclosureLength ?? null,
      signal,
      onProgress: (p) => this.setState(key, { status: 'downloading', fraction: p.fraction }),
      // The slow-host meter. Every chunk, and nothing but a number: no render.
      onBytes: (n) => this.slots.bytes(key, n, Date.now()),
      // The row to continue from, and to keep up to date with every part.
      partial: this.partials.get(key) ?? null,
      onPartial: (row) => { this.partials.set(key, row); },
    });

    const record: DownloadRecord = {
      ...base,
      sizeBytes: stored.sizeBytes,
      createdAt: Date.now(),
      // Where the bytes are: parts in IndexedDB, or (absent) one Cache API entry.
      ...(stored.store === 'parts' ? { store: 'parts' as const, partsRun: stored.partsRun, storedType: stored.storedType } : {}),
    };

    try {
      await this.backend.putRecord(record);
    } catch (e) {
      // Only THIS run's bytes: another run of the same file (another tab's) is
      // not this failure's to delete.
      await (stored.store === 'parts' && stored.partsRun
        ? this.backend.deleteRun(key, stored.partsRun)
        : this.backend.deleteBytes(key)
      ).catch(() => {});
      // The record is the second store, and it can be the one refused.
      if (isQuotaError((e as { name?: unknown } | null)?.name)) {
        throw new cache.DownloadRefused(noSpaceMessage(await this.backend.estimateUsage().catch(() => null), stored.sizeBytes), 'no-space');
      }
      throw e;
    }
    this.remember(record);
    // The record names the parts now: only the row goes.
    this.partials.delete(key);
    await this.backend.deletePartial(key).catch(() => {});
    this.setState(key, null);

    if (signal.aborted || !this.records.has(key)) return;

    // Chapters, the transcript and the cover are EXTRAS: each is fetched after
    // the audio is already stored and the record already written, so a failure
    // here cannot turn a successful download into a failed one. They are also
    // small — kilobytes against a hundred-odd megabytes — which is why they are
    // taken unconditionally rather than behind a setting. From the RECORD: a
    // restart on open has no episode, only what the press decided.
    const docs = await Promise.all(
      [chaptersRequestUrl(record.chaptersUrl), transcriptRequestUrl(record.transcriptUrl, record.transcriptType)]
        .filter((u): u is string => !!u)
        .map((u) => this.backend.cacheDoc(u)),
    );
    const docKeys = docs.filter((u): u is string => !!u);
    if (docKeys.length && !signal.aborted && this.records.has(key)) {
      record.docKeys = docKeys;
      await this.backend.putRecord(record).catch(() => {});
      this.remember(record);
    }

    // Art is a nicety and never blocks the download reporting success.
    //
    // It MUST be the `/api/art` copy, which is same-origin: a cross-origin image
    // fetch yields an opaque response, and an opaque response can never become a
    // blob URL — it would store bytes that read back empty. EVERY proxied
    // candidate, in order, not just the first. The raw URLs between them are
    // dropped here because a cross-origin image fetch is opaque and would store
    // bytes that read back empty.
    const proxied = artCandidates(record.image, record.feedImage, 640)
      .filter((u) => u.startsWith('/api/art'));
    if (proxied.length) void this.backend.downloadImage(key, proxied);

    // Asked once, lazily, after something is actually worth persisting.
    if (!this.persistenceAsked) {
      this.persistenceAsked = true;
      void this.backend.requestPersistence();
    }
  }

  async cancel(key: string): Promise<void> {
    this.controllers.get(key)?.abort();
  }

  /**
   * The device refused to store `failedKey`: every download still WAITING for
   * its turn would spend its whole file to be refused the same way, so each is
   * refused now, unstarted (`NOT_STARTED_NO_SPACE`). One already running goes
   * on: it may be smaller, or a delete may make room before it ends. A press
   * after this — RETRY, a ↓ — starts as any press does: nothing is blocked.
   */
  private refuseWaiting(failedKey: string) {
    for (const [k, controller] of this.controllers) {
      if (k === failedKey || this.states.get(k)?.status !== 'queued') continue;
      // One that still waits for its feed (`withSoundFile`) has no run that would say it.
      const asking = this.asks.has(k);
      if (!asking) this.refusedForSpace.add(k);
      controller.abort();
      if (asking) this.setState(k, { status: 'error', fraction: null, error: NOT_STARTED_NO_SPACE, reason: 'no-space' });
    }
  }

  /** The no-space sentence for `bytes` with this browser's numbers, for a
   *  refusal made before anything is fetched (DOWNLOAD + QUEUE ALL). */
  async noSpaceText(bytes: number | null | undefined, subject: NoSpaceSubject = 'episode'): Promise<string> {
    return noSpaceMessage(await this.backend.estimateUsage().catch(() => null), bytes, subject);
  }

  // --- albums ----------------------------------------------------------------

  /**
   * What DOWNLOAD ALBUM would fetch right now, and what it would cost.
   *
   * The control renders this and `downloadAlbum` asks it again at the moment of
   * the press, so the number the listener agreed to and the list that is
   * queued come from ONE function — see `albumPlan` in download-rules.ts.
   *
   * Each track is judged by `getEpisodeState`, which goes through
   * `storedKeyFor`: a track whose URL moved since it was downloaded is still
   * `'done'`, and is not charged or fetched again.
   */
  planAlbum(episodes: Episode[]): AlbumPlan {
    return albumPlan(episodes.map((e) => ({
      url: episodeSound(e).source,
      liveStatus: e.liveStatus,
      ...this.trackCost(e),
      state: this.albumTrackState(e),
    })));
  }

  /**
   * What a press on this episode would fetch: the whole file, or — when saved
   * parts can be continued — the rest of the total the host stated (`held`,
   * `albumPlan`).
   */
  private trackCost(e: Episode): { bytes: number | undefined; held: number } {
    const key = this.storedKeyFor(e);
    const row = key ? this.partials.get(key) : undefined;
    if (row && canContinue(row)) return { bytes: row.total ?? this.sizeHint(e), held: row.heldBytes };
    return { bytes: this.sizeHint(e), held: 0 };
  }

  /**
   * What DOWNLOAD + QUEUE ALL on NEW EPISODES would work on and download right
   * now (#793) — `newEpisodesBatchPlan`, which takes its cost from
   * `albumPlan`. The control renders it and the press asks it again, as the
   * album control does.
   */
  planNewEpisodes(
    episodes: Episode[],
    room: number = Infinity,
    queued: (e: Episode) => boolean = () => false,
  ): BatchPlan {
    return newEpisodesBatchPlan(episodes.map((e) => ({
      guid: e.guid,
      url: episodeSound(e).source,
      liveStatus: e.liveStatus,
      ...this.trackCost(e),
      state: this.albumTrackState(e),
      queued: queued(e),
    })), room);
  }

  /**
   * The room check `downloadAlbum` runs before anything is queued, for a
   * caller that queues its own downloads one by one (DOWNLOAD + QUEUE ALL).
   * `'unknown'` allows, for the reason on `roomVerdict`.
   */
  roomFor(bytes: number | null | undefined): Promise<'yes' | 'no' | 'unknown'> {
    return this.backend.hasRoomFor(bytes).catch(() => 'unknown' as const);
  }

  /** True when this episode's bytes are on the device. */
  isStored(episode: Episode | null | undefined): boolean {
    return this.getEpisodeState(episode).status === 'downloaded';
  }

  /** A download that came back on open is queued or downloading: `active`. A
   *  failed or paused one is `none`, charged at the rest (`trackCost`). */
  private albumTrackState(episode: Episode): AlbumTrackState {
    const status = this.getEpisodeState(episode).status;
    if (status === 'downloaded') return 'done';
    if (status === 'queued' || status === 'downloading') return 'active';
    return 'none';
  }

  /**
   * Queue every track of an album that is not already on the device.
   *
   * **NOT A NEW PATH.** Each track goes through `download()` exactly as a press
   * on its own button would, so the queue still runs ONE at a time, every
   * per-track refusal still applies, and a failure lands on the same record the
   * row's own button reads. This method adds two things and no more:
   *
   * - **One room check for the WHOLE album, before anything is queued.** Each
   *   `download()` checks its own file, which alone would let an album that
   *   cannot fit download seven tracks of twelve and then refuse — spending the
   *   data and leaving no album. `'unknown'` still allows, for the reason on
   *   `roomVerdict`.
   * - **The plan is asked again here**, not taken from the caller, so a track
   *   that finished while the confirmation was on screen is not queued twice.
   *
   * Hydrates first for the same reason `download()` does: a press that lands
   * before the IndexedDB read would see every track as not downloaded.
   */
  async downloadAlbum(episodes: Episode[], podcast?: Podcast | null): Promise<'queued' | 'no-room' | 'nothing'> {
    await this.hydrate();
    return this.queuePlan(episodes, this.planAlbum(episodes), podcast);
  }

  /**
   * What DOWNLOAD PLAYLIST would fetch right now, what it would cost, and which
   * rows it leaves out — `playlistPlan`, which takes its cost from `albumPlan`.
   * The control renders it and `downloadPlaylist` asks it again at the press.
   */
  planPlaylist(episodes: Episode[]): PlaylistPlan {
    return playlistPlan(episodes.map((e) => ({
      url: episodeSound(e).source,
      type: episodeSound(e).type,
      unresolved: e.unresolved,
      liveStatus: e.liveStatus,
      // `planAlbum`'s cost: the rest of a file whose saved parts a press
      // continues, never its whole size again.
      ...this.trackCost(e),
      state: this.albumTrackState(e),
    })));
  }

  /**
   * Queue every track of a playlist that can download and is not on the device:
   * `downloadAlbum` with the playlist's plan.
   *
   * **No show is handed to `download()`.** The playlist is the CONTAINER, never
   * the parent of its tracks. `parentFeed` falls back to the show's guid for a
   * track that states none, and on a playlist that fallback would record the
   * playlist's guid, title, art and medium as facts about the track. With no
   * show, such a track keeps no guid at all, and every other track keeps its own.
   */
  async downloadPlaylist(episodes: Episode[]): Promise<'queued' | 'no-room' | 'nothing'> {
    await this.hydrate();
    return this.queuePlan(episodes, this.planPlaylist(episodes), null);
  }

  private async queuePlan(
    episodes: Episode[],
    plan: AlbumPlan,
    podcast?: Podcast | null,
  ): Promise<'queued' | 'no-room' | 'nothing'> {
    if (!plan.fetch.length) return 'nothing';
    if (plan.knownBytes > 0 && (await this.backend.hasRoomFor(plan.knownBytes)) === 'no') return 'no-room';
    // Not awaited: each resolves only when its own download does, and the
    // gate — not this loop — is what keeps them one at a time (two while the
    // one running is slow).
    for (const i of plan.fetch) void this.download(episodes[i], podcast);
    return 'queued';
  }

  /**
   * Stop every track of this album that is still waiting or downloading.
   *
   * What is already stored STAYS. Cancelling is "stop spending", not "undo":
   * a track that finished is something the listener now has, and deleting it
   * is a separate decision with its own control on every row.
   */
  cancelAlbum(episodes: Episode[]): void {
    for (const e of episodes) {
      if (this.albumTrackState(e) !== 'active') continue;
      const key = this.storedKeyFor(e);
      if (key) void this.cancel(key);
    }
  }

  async remove(key: string): Promise<void> {
    this.controllers.get(key)?.abort();
    // Read BEFORE forgetting — `forget` is what drops the record holding them.
    const docKeys = this.records.get(key)?.docKeys ?? [];
    this.forget(key);
    // A "Not finished" row too: its saved parts go with `deleteParts`.
    this.partials.delete(key);
    this.setState(key, null);
    // INSIDE THE FILE'S LOCK, like a download's own ends. Outside it, DELETE of
    // a "Not finished" row while another tab wrote that file was lost: the
    // writer wrote its row and its record anyway, and the whole file stayed
    // (`e2e:dlrestart` 3b, 2026-12-06); on a file of more parts, the parts
    // written before it go from under the record (#825 review). A WAITING
    // lock: this tab's own download, aborted above, gives it back once it has
    // settled; another tab's, once that download ends — and then its file goes
    // too, because DELETE was pressed.
    await this.underLock(key, () => Promise.all([
      this.backend.deleteRecord(key).catch(() => {}),
      this.backend.deleteBytes(key).catch(() => {}),
      this.backend.deleteParts(key).catch(() => {}),
      this.backend.deleteImage(key).catch(() => {}),
      // Not ref-counted. Two episodes sharing a chapters URL is not a thing
      // feeds do, and the cost of being wrong is one re-fetch of a few
      // kilobytes — where ref-counting would be a second bookkeeping structure
      // to keep in step with the first.
      this.backend.deleteDocs(docKeys).catch(() => {}),
    ]));
    this.bump();
  }

  /** `fn` holding the file's Web Lock, waiting for it; at once with no Web
   *  Locks or a lock manager that refuses before it runs `fn`. */
  private async underLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (!hasWebLocks()) return fn();
    let ran = false;
    try {
      return await navigator.locks.request(`bmb-dl:${key}`, () => {
        ran = true;
        return fn();
      });
    } catch (e) {
      if (ran) throw e;
      return fn();
    }
  }

  /**
   * The download "delete after playing" may remove once this episode ends, or
   * null. Decided from the RECORD, never from the show the player holds:
   * `/downloads` rebuilds that show with no medium, so it cannot tell an album
   * track from a podcast episode. See `deletesAfterPlay`.
   */
  deletableAfterPlay(episode: Episode | null | undefined): string | null {
    if (!episode || !this.hydrated) return null;
    const record = this.recordFor(episode);
    return record && deletesAfterPlay(record.feedMedium) ? record.key : null;
  }

  /**
   * The parent feed's medium as this episode's download RECORD saved it, or
   * `undefined` when there is no record, the record does not know (`''`, or a
   * record from before `feedMedium`), or hydration has not landed. For the
   * same reason as `deletableAfterPlay`: the show `/downloads` rebuilds has no
   * medium. `speedKeyFor` (lib/store.ts) asks it.
   */
  /**
   * Is this episode's download stored as parts? `<Player>` asks it when a local
   * source fails to play: a parts download then streams instead, once
   * (`src.localfail`), and an old one shows the error as before.
   */
  storedAsParts(episode: Episode | null | undefined): boolean {
    if (!episode || !this.hydrated) return false;
    return this.recordFor(episode)?.store === 'parts';
  }

  feedMediumFor(episode: Episode | null | undefined): string | undefined {
    if (!episode || !this.hydrated) return undefined;
    return this.recordFor(episode)?.feedMedium || undefined;
  }

  /**
   * DELETE ALL. Not under the files' locks: it clears every store at once, and
   * it cannot know which files another tab is writing. Such a file then reads as
   * evicted in that tab (`forgetEvicted`: its record names parts that are gone),
   * so no wrong byte plays, and a press downloads it again.
   */
  async clearAll(): Promise<void> {
    for (const c of this.controllers.values()) c.abort();
    this.records.clear();
    this.byItemGuid.clear();
    this.states.clear();
    this.partials.clear();
    await Promise.all([
      this.backend.clearAllRecords().catch(() => {}),
      this.backend.clearAllBytes().catch(() => {}),
      this.backend.clearAllParts().catch(() => {}),
    ]);
    this.bump();
  }

  /**
   * The eviction self-heal. iOS drops an origin's storage under pressure with no
   * notification, so a record whose bytes are gone is an ordinary state, not a
   * bug. Forget it and let the caller stream.
   */
  async forgetEvicted(key: string): Promise<void> {
    const run = this.records.get(key)?.partsRun;
    this.forget(key);
    this.states.delete(key);
    await Promise.all([
      this.backend.deleteRecord(key).catch(() => {}),
      // A parts download whose parts are not the whole file is evicted too:
      // what is left of ITS run can never play, so it goes with the record.
      // Only its run — another tab may be writing a new run of the same file
      // right now, and the sweep takes any run nobody finishes.
      run ? this.backend.deleteRun(key, run).catch(() => {}) : Promise.resolve(),
    ]);
    this.bump();
  }

  /**
   * Which stored record, if any, holds this episode's bytes. Synchronous, once
   * hydrated.
   *
   * TWO LOOKUPS, and the second is the one that is easy to leave out.
   * `<Player>`'s src effect documents the case in its own comment: an episode
   * object can be **enriched in place** and arrive with a NEW `enclosureUrl` on
   * the same id — a feed moving CDN, or gaining an analytics wrapper. A
   * URL-derived key alone reads that as a different episode and streams over a
   * download the listener already has.
   */
  private recordFor(episode: Episode): DownloadRecord | null {
    // The video's own key too: it was downloaded before its audio file was taken, and an
    // item with no guid has no other way to it.
    for (const key of [this.keyFor(episode), downloadKey(episode.enclosureUrl)]) {
      const byKey = key ? this.records.get(key) : undefined;
      if (byKey) return byKey;
    }
    if (!episode.guid) return null;
    const viaGuid = this.byItemGuid.get(episode.guid);
    if (!viaGuid) return null;
    const rec = this.records.get(viaGuid);
    return rec && sameFeed(rec, episode) ? rec : null;
  }

  /**
   * Is there a download for this episode? Answered **synchronously**, so the
   * player can keep its source assignment on the same tick as the tap.
   *
   * Three values, and the third is the point:
   * - a `string` — the record key. Local bytes exist; resolving them is async.
   * - `null` — definitely not downloaded.
   * - `undefined` — **not known yet**, because hydration has not landed. The
   *   caller must not read this as "no", which is the same mistake
   *   `<FavoritesPage>` made about an empty library.
   *
   * WHY THIS EXISTS RATHER THAN JUST AWAITING `resolveSource`. iOS ties
   * `play()` to the user gesture, and an `await` over real I/O can lose it, so
   * an episode with no download must reach `el.src = …` without one. Keeping
   * that path synchronous means this feature cannot regress ordinary playback
   * for someone who has never pressed download.
   */
  localKeyFor(episode: Episode | null | undefined): string | null | undefined {
    if (!episode) return null;
    if (!this.hydrated) return undefined;
    return this.recordFor(episode)?.key ?? null;
  }

  /**
   * The blob URL for a stored download, or `null` if its bytes are gone.
   *
   * Takes the KEY rather than the episode, because the caller has already
   * decided there is something to fetch — see {@link localKeyFor}.
   *
   * **The caller owns revoking the URL.**
   */
  async objectUrlFor(key: string): Promise<string | null> {
    const record = this.records.get(key);
    let url: string | null;
    try {
      // A record says where its bytes are: parts in IndexedDB, or (no `store`)
      // one Cache API entry, as every download before parts.
      url = record?.store === 'parts'
        ? (record.partsRun
          // Filtered again here: a record is data on disk, whoever wrote it.
          ? await this.backend.getPartsObjectUrl(key, record.partsRun, record.sizeBytes, blobMediaType(record.storedType, record.enclosureType))
          : null)
        // Filtered too: an entry from before #824 keeps its host's raw type.
        : await this.backend.getObjectUrl(key, record?.enclosureType);
    } catch {
      // The store could not be READ (a parts database that will not open). That
      // is not an eviction: stream, and keep the record for the next play.
      return null;
    }
    if (url) return url;
    // The bytes are confirmed absent: iOS evicted them. Forget the record and
    // let the caller stream, which is what they had before pressing download.
    await this.forgetEvicted(key);
    return null;
  }

  /**
   * The blob URL for this episode's local bytes, or `null` — awaiting hydration
   * first. For a caller that is not on the playback critical path.
   */
  async resolveSource(episode: Episode | null | undefined): Promise<string | null> {
    if (!episode) return null;
    await this.hydrate();
    const record = this.recordFor(episode);
    return record ? this.objectUrlFor(record.key) : null;
  }

  // --- the queue: one at a time, two while the one running is slow ---------

  /**
   * A waiter that is CANCELLED leaves the line at once and rejects with an
   * abort. It used to wait for its turn and only then see the abort, so a
   * cancel behind a long download did nothing for minutes: the row read
   * "queued", a second ↓ was told a download was already on its way, and
   * DOWNLOAD + QUEUE ALL's STOP (#793) waited for somebody else's episode.
   *
   * The KEY is the gate's name for this download. `download()` already lets one
   * download per key into flight (`inflight`), so it is never in the gate twice.
   */
  private acquire(key: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        // Already started: the download itself sees the abort, and its
        // `finally` gives the slot back. Only a waiter leaves the line here.
        if (!this.waiters.delete(key)) return;
        this.startAll(this.slots.leave(key, Date.now()));
        reject(abortError());
      };
      this.waiters.set(key, () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
      signal.addEventListener('abort', onAbort, { once: true });
      this.startAll(this.slots.ask(key, Date.now()));
    });
  }

  private release(key: string) {
    this.startAll(this.slots.leave(key, Date.now()));
  }

  /** Start what the gate let in, then keep its timer running while anything
   *  runs — and stop it when nothing does. */
  private startAll(keys: string[]) {
    for (const k of keys) {
      const start = this.waiters.get(k);
      this.waiters.delete(k);
      start?.();
    }
    if (this.slots.active > 0 && !this.gateTimer) {
      this.gateTimer = setInterval(() => this.startAll(this.slots.tick(Date.now())), DOWNLOAD_GATE_TICK_MS);
    } else if (this.slots.active === 0 && this.gateTimer) {
      clearInterval(this.gateTimer);
      this.gateTimer = null;
    }
    this.wakeRoomWaiters();
  }

  /**
   * Resolves when the download filed under `key` RUNS, is SLOW, and one more
   * would start at once beside it. DOWNLOAD + QUEUE ALL races its row's
   * download against this, so a slow row no longer holds the rest of the list:
   * the run goes on to the next row, and the slow one finishes on its own.
   *
   * `signal` drops the wait, and the promise then resolves too — the caller
   * reads its own signal to tell the two apart.
   */
  whenSlowBeside(key: string, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.roomWaiters.delete(check);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const check = () => {
        const now = Date.now();
        if (this.slots.isSlow(key, now) && this.slots.roomBeside(now)) done();
      };
      if (signal.aborted) { resolve(); return; }
      this.roomWaiters.add(check);
      signal.addEventListener('abort', done, { once: true });
      check();
    });
  }

  private wakeRoomWaiters() {
    for (const check of [...this.roomWaiters]) check();
  }

  /**
   * The ONE place a record enters memory, so `records` and `byItemGuid` cannot
   * drift. A guid map built anywhere else is a lookup that answers correctly
   * until the day something is removed.
   */
  private remember(r: DownloadRecord) {
    this.records.set(r.key, r);
    if (r.itemGuid) this.byItemGuid.set(r.itemGuid, r.key);
  }

  /** ...and the one place it leaves. */
  private forget(key: string) {
    const r = this.records.get(key);
    // Only drop the guid entry if it still points HERE. Two records can share an
    // item guid when a feed's enclosure URL moved and both copies were kept;
    // deleting the older must not unhook the newer.
    if (r?.itemGuid && this.byItemGuid.get(r.itemGuid) === key) {
      this.byItemGuid.delete(r.itemGuid);
    }
    this.records.delete(key);
  }

  private setState(key: string, state: DownloadState | null) {
    if (state) this.states.set(key, state);
    else this.states.delete(key);
    this.bump();
  }
}

/**
 * The item's OWN parent feed, never the guid of whatever feed listed it — and
 * whether the feed we were handed is that parent at all.
 *
 * A `musicL` playlist lists tracks that live in hundreds of other feeds, so the
 * container's guid is a fact about the playlist and not about the track — and
 * this is the guid a boost from `/downloads` resolves its payee against. The
 * discriminator is the item's own `podcastGuid`, and it refuses NARROWLY: both
 * guids must be present and disagree before the container's is withheld. Same
 * rule and same reasoning as `<FavEpisodeHeart>`.
 *
 * **THE GUID WAS NEVER THE WHOLE RULE.** The title and the art are facts about
 * the parent feed too, and this returned only the guid — so a track downloaded
 * from a playlist kept its own `feedGuid` while recording the PLAYLIST's title
 * and cover as its show's. `dbRowToPodcast` hands that object to
 * `selectPodcast`, so the mixed-provenance feed is what `/` then renders. The
 * comment here already claimed the withholding; only the guid ever did it.
 * `<FavEpisodeHeart>` is the reference (`components/fav-heart.tsx`), and it
 * withholds `url`, `title`, `image` and `medium` on the same test.
 *
 * **AND THE GUID FALLBACK WAS WRONG ON A PLAYLIST.** A track that names no
 * `podcastGuid` took the container's, so a row's own DOWNLOAD on a `musicL`
 * page — the `⋯` menu's tile, the fullscreen player's — recorded the PLAYLIST
 * as the track's feed, with its title, cover and medium, and a boost from
 * `/downloads` then asked the playlist who the track pays (nobody). The rule is
 * `downloadParentFeed` (`lib/util.ts`, pinned by `check:downloads`): a list
 * medium is never the parent. It lives there, not here, because this module
 * cannot load under the check scripts' plain Node.
 */
function parentFeed(
  episode: Episode,
  podcast: Podcast | null,
): { feedGuid: string | undefined; containerIsParent: boolean } {
  return downloadParentFeed(episode, podcast);
}

/** An item guid is not unique across feeds: does this record's feed agree with the episode's?
 *  Both sides through the own-feed rule: a row or a record from before 2026-12-10 can carry
 *  the PLAYLIST's id, which says nothing about the item. */
function sameFeed(rec: RecordBase, episode: Episode): boolean {
  const epFeed = ownFeedId(episode);
  const recFeed = downloadFeedId(rec);
  if (epFeed && recFeed && recFeed !== epFeed) return false;
  return !(episode.podcastGuid && rec.feedGuid && rec.feedGuid !== episode.podcastGuid);
}

/**
 * What the record of this download will say, decided at the press (`RecordBase`):
 * a restart on open writes exactly this, with no episode and no container.
 */
function recordBase(key: string, episode: Episode, podcast: Podcast | null): RecordBase {
  const { feedGuid, containerIsParent } = parentFeed(episode, podcast);
  const file = episodeSound(episode);
  return {
    key,
    enclosureUrl: file.source,
    enclosureType: file.type,
    ...(file.source !== episode.enclosureUrl
      ? { mainFile: { url: episode.enclosureUrl, type: episode.enclosureType, length: episode.enclosureLength } }
      : {}),
    itemGuid: episode.guid,
    feedGuid,
    // The item's OWN feed id, never the playlist's: a list feed's id is never
    // the id of what it lists (`ownFeedId`). Absent when not known.
    feedId: ownFeedId(episode, podcast) || undefined,
    // The id it is listed under, so playback from disk keys the same splits and
    // the same boostagram `itemID` as playback from the feed.
    episodeId: episode.id,
    title: episode.title,
    // The container's title and art are withheld unless it really is the
    // parent — see `parentFeed`. `episode.*` first either way.
    feedTitle: episode.feedTitle ?? (containerIsParent ? podcast?.title : undefined),
    // Same rule: a playlist's author is not its track's artist.
    feedAuthor: containerIsParent ? podcast?.author || undefined : undefined,
    image: episode.image,
    feedImage: episode.feedImage
      ?? (containerIsParent ? podcast?.image ?? podcast?.artwork : undefined),
    // Same rule: a playlist's medium is not its track's. Unknown stays
    // absent, and "delete after playing" keeps an unknown file.
    feedMedium: containerIsParent && podcast ? podcast.medium ?? '' : undefined,
    duration: episode.duration,
    datePublished: episode.datePublished,
    enclosureLength: file.length || undefined,
    chaptersUrl: episode.chaptersUrl,
    transcriptUrl: episode.transcriptUrl,
    transcriptType: episode.transcriptType,
  };
}

/** Web Locks: Safari 15.4+, Chrome 69+, Firefox 96+, and a secure context only
 *  (none over plain `http://`, so a phone test at a LAN address has none). */
function hasWebLocks(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
}

/** The saved share of a row's file, for the fill of one that waits to go on —
 *  only when it goes on from there: a direct download starts again from 0. */
function savedFraction(row: PartialRow | null | undefined): number | null {
  if (!row || !canContinue(row)) return null;
  return Math.min(1, row.heldBytes / (row.total as number));
}

/** `{ saved }` for a state, when a press would continue from saved parts. */
function savedState(row: PartialRow | null | undefined): { saved?: DownloadState['saved'] } {
  return row && canContinue(row) ? { saved: { bytes: row.heldBytes, total: row.total ?? null } } : {};
}

function abortError(): DOMException {
  return new DOMException('cancelled', 'AbortError');
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}

function messageFor(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return 'Download failed — tap to retry.';
}

export const downloadManager = new DownloadManager();
