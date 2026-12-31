import { useApp } from './store';
import { storage } from './storage';
import {
  advanceMarks, capDismissed, epKey, failedPlaylistMark, mergeNewEpisodeRows,
  NEW_EPISODES_LATEST_MAX_FEEDS, NEW_EPISODES_MAX_FEEDS, NEW_PLAYLISTS_PER_PASS, nextPlaylistMark,
  notAPlaylistMark, playlistRefsToAsk, playlistsLeftOver, playlistsToCheck, pruneMarks, pruneNewRows, seedMarks,
  selectLatestEpisodes, selectNewEpisodes, selectPlaylistEpisodes, sinceForBatch, triedPlaylistMark,
} from './util';
import { readCappedJson } from './capped-body';
import { noteFetchedEpisodes } from './earlier-episodes';
import type { Episode, NewEpisodeMarks, PlaylistMark } from './types';

/**
 * The NEW EPISODES check pass — what came out on the favorites since the last
 * look — moved word for word out of `<FavoritesNewEpisodes>` (2026-12-05), so
 * the app can run it when it opens, not only when New opens (Chad: "whenever
 * someone opens the app, can we just check to see what's new").
 *
 * ONE PASS PER ACCOUNT, WHOEVER ASKS. The lock and the rows removed during a
 * pass were refs of ONE mount; with a second caller (`<NewCheckOnOpen>`), "open
 * the app, tap New while the pass runs" would have been two passes for one
 * account — twice the requests against the route's 30 a minute, and two writers
 * of one record. A section that mounts during a pass WATCHES it
 * (`watchNewEpisodesCheck`): it is painted with what the pass holds so far, and
 * then with every step, exactly as the mount that started it.
 *
 * The section still owns its state; the pass reaches it only through the sink
 * the section registers, so a pass started with no section on screen writes the
 * disk (and so the New badge, through `storage.newEpisodeMarks.subscribe`) and
 * paints nothing.
 */

export type NewEpisodesPhase = 'idle' | 'checking' | 'done' | 'failed';
type Progress = { done: number; total: number };
type Values = {
  record: NewEpisodeMarks;
  phase: NewEpisodesPhase;
  rows: Episode[];
  uncovered: number;
  deferred: number;
  checked: number;
  progress: Progress;
  marksSaved: boolean;
};
/** What a section hands the pass: one setter per piece of its state. */
export type NewEpisodesCheckSink = {
  setRecord: (v: NewEpisodeMarks) => void;
  setPhase: (v: NewEpisodesPhase) => void;
  setRows: (v: Episode[]) => void;
  setUncovered: (v: number) => void;
  setDeferred: (v: number) => void;
  setChecked: (v: number) => void;
  setProgress: (v: Progress) => void;
  setMarksSaved: (v: boolean) => void;
};
const SINK_OF: { [K in keyof Values]: keyof NewEpisodesCheckSink } = {
  record: 'setRecord', phase: 'setPhase', rows: 'setRows', uncovered: 'setUncovered',
  deferred: 'setDeferred', checked: 'setChecked', progress: 'setProgress', marksSaved: 'setMarksSaved',
};

/** The freshness check runs at most this often. `checkedAt` lives on disk, so
 *  this survives a reload and is shared across tabs — a tab-switcher costs
 *  nothing. */
export const CHECK_MIN_MS = 15 * 60 * 1000;
/**
 * One REQUEST's worth of feeds.
 *
 * The route caps at the same number and that cap is a SECURITY one — `feeds` is
 * attacker-controlled length, and every id past it is one more Podcast Index
 * call on our quota — so raising it there is not how a bigger library gets
 * covered. A library larger than this is covered by successive REQUESTS inside
 * one pass; see `MAX_BATCHES`.
 */
export const MAX_FEEDS = NEW_EPISODES_MAX_FEEDS;
/**
 * Requests one pass may issue, and they go out SEQUENTIALLY.
 *
 * `/api/new-episodes` allows 30 requests a minute per IP, a phone and a desktop
 * share one household IP, and each request is already a bounded fan-out of its
 * own upstream — so a pass may not spend that allowance in a parallel burst.
 * Five requests cover 500 shows, which is past any real library. A library
 * larger still is `deferred`, and the stalest-first order in `check` makes the
 * next pass cover the part this one did not.
 */
const MAX_BATCHES = 5;
/**
 * First-check requests (`?latest=1`) one pass may issue, in the same series.
 * Each names `NEW_EPISODES_LATEST_MAX_FEEDS` shows, so ten cover 240 — a
 * 221-show library in one pass — and a pass stays at 15 requests at most
 * against the route's 30 a minute. A larger library is seeded over the next
 * passes; nothing is lost, only later.
 */
const MAX_SEED_BATCHES = 10;
/**
 * How long the ask set must hold still before the first check.
 *
 * `favorites` is replaced WHOLESALE on every mutation, and a cold hydration
 * resolves each show's Podcast Index id one at a time — so the askable list goes
 * 0, 1, 2, … 213 as a series of new objects. Without a settle window the first
 * check ran against whichever prefix existed on the mount tick, stamped
 * `checkedAt`, and every later pass was then refused by the throttle below: the
 * user was told "Nothing new" about a library the app had asked about three
 * shows of. It self-corrected fifteen minutes later, which is what made it worse.
 */
export const SETTLE_MS = 1200;

// React 19 double-invokes effects in development. Without this the check
// fires twice on every mount and the second one is refused by the throttle,
// which looks like the throttle working when it is really hiding a bug.
//
// KEYED BY ACCOUNT, not a boolean: a pass is a minute of sequential requests,
// and a boolean left true by account A's pass refused account B's first check
// after a switch.
const running = new Set<string>();
/**
 * Rows the reader removed WHILE a pass was running — by ✕ or by CLEAR.
 *
 * A pass copies `stored.rows` when it starts, merges into that copy, paints it
 * after every request and writes it back at the end. So a row removed during
 * the pass came straight back, painted by the next request and written to
 * disk by the last one. Every paint and the final write filter through this
 * set; the pass empties it when it starts and when it settles.
 */
const passDismissed = new Map<string, Set<string>>();
/** The sections on screen, by account (`npub ?? ':guest'`). */
const sinks = new Map<string, Set<NewEpisodesCheckSink>>();
/** What the running pass has painted so far, by account: replayed to a section
 *  that starts watching mid-pass. Dropped when the pass settles. */
const live = new Map<string, Partial<Values>>();

function send<K extends keyof Values>(key: string, k: K, v: Values[K]): void {
  const snap = live.get(key);
  if (snap) snap[k] = v;
  for (const s of sinks.get(key) ?? []) (s[SINK_OF[k]] as (x: Values[K]) => void)(v);
}

function outlet(key: string) {
  const to = <K extends keyof Values>(k: K) => (v: Values[K]) => send(key, k, v);
  return {
    setRecord: to('record'), setPhase: to('phase'), setRows: to('rows'), setUncovered: to('uncovered'),
    setDeferred: to('deferred'), setChecked: to('checked'), setProgress: to('progress'),
    setMarksSaved: to('marksSaved'),
    /** `setProgress((p) => ({ done: p.done + n, total: p.total }))`, as the
     *  section wrote it, against what the pass has sent. */
    addProgress: (n: number) => {
      const p = live.get(key)?.progress ?? { done: 0, total: 0 };
      send(key, 'progress', { done: p.done + n, total: p.total });
    },
  };
}

/**
 * A section's mount: paint `npub`'s passes into `sink` until the returned
 * function runs. A pass already running is replayed into it at once.
 */
export function watchNewEpisodesCheck(npub: string | null, sink: NewEpisodesCheckSink): () => void {
  const key = npub ?? ':guest';
  let set = sinks.get(key);
  if (!set) sinks.set(key, (set = new Set()));
  set.add(sink);
  const snap = live.get(key);
  if (snap) {
    for (const k of Object.keys(snap) as (keyof Values)[]) {
      (sink[SINK_OF[k]] as (x: unknown) => void)(snap[k]);
    }
  }
  return () => {
    set.delete(sink);
    if (!set.size) sinks.delete(key);
  };
}

/** ✕, CLEAR and DOWNLOAD + QUEUE ALL: rows a running pass must not paint back. */
export function noteNewEpisodesDismissed(npub: string | null, keys: Iterable<string>): void {
  const set = passDismissed.get(npub ?? ':guest');
  if (set) for (const k of keys) set.add(k);
}

type PlaylistRef = { feedGuid: string; itemGuid: string };

/** What a playlist's feed lists now; null for a feed that is no podcast
 *  playlist; 'down' when its host did not answer (our route's 502). Throws when
 *  WE could not ask: no network, or a 429 of our own. */
async function readPlaylistRefs(url: string): Promise<PlaylistRef[] | null | 'down'> {
  const res = await fetch(`/api/new-episodes/playlist?url=${encodeURIComponent(url)}`);
  if (res.status === 502) return 'down';
  if (!res.ok) throw new Error(String(res.status));
  const data = (await readCappedJson(res)) as { playlist?: unknown; refs?: unknown };
  if (data.playlist === false) return null;
  if (!Array.isArray(data.refs)) throw new Error('no refs');
  return (data.refs as [string, string][]).map(([feedGuid, itemGuid]) => ({ feedGuid, itemGuid }));
}

/** The episodes of these references, from Podcast Index. Straight to the batch
 *  route, never through `lib/podcast-meta.ts`: its cache holds a "not found" for
 *  the life of the tab, and a playlist can name an episode before the crawl. */
async function lookUpRefs(refs: PlaylistRef[]): Promise<Record<string, Episode | null>> {
  if (!refs.length) return {};
  const res = await fetch('/api/episode-by-guid/batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refs }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const { episodes } = (await readCappedJson(res)) as { episodes?: Record<string, Episode | null> };
  if (!episodes || typeof episodes !== 'object') throw new Error('no episodes');
  return episodes;
}

/**
 * Run the pass for `npub` (null = signed out, `:guest`). `force` skips the
 * throttle (`CHECK_MIN_MS`). A second call while a pass for the same account
 * runs returns at once: the caller's section is already watching it.
 */
export async function runNewEpisodesCheck(npub: string | null, force: boolean): Promise<void> {
    const runKey = npub ?? ':guest';
    if (running.has(runKey)) return;
    const out = outlet(runKey);
    /**
     * THE PASS WRITES ITS OWN ACCOUNT'S DISK, AND PAINTS ONLY ITS OWN ACCOUNT.
     * The storage writes below use the captured `npub` and were always right;
     * the state setters were not — an account switch mid-pass painted A's new
     * episodes into B's section, and they sat there until B's next pass.
     * Since the pass moved here, `out` paints only the sections watching THIS
     * account (`watchNewEpisodesCheck`), which is what `onScreen()` checked.
     */
    const stored = storage.newEpisodeMarks.get(npub);
    out.setRecord(stored);

    const favs = useApp.getState().favorites;
    const askable = Object.values(favs).filter((f) => f.id > 0);
    if (!askable.length) { out.setPhase('done'); return; }

    /**
     * STALEST MARK FIRST, then slice.
     *
     * The slice used to be over `Object.values` insertion order, so a library
     * over the pass ceiling had the same arbitrary shows checked on every pass
     * and the rest were never asked about at all. Ordering by mark makes the
     * truncation self-correcting: a feed just covered has the newest mark and
     * goes to the back, so the tail of a library past `MAX_FEEDS × MAX_BATCHES`
     * is covered by the next pass and stays covered. A feed with NO mark sorts
     * first, which is right — it is the one we know least about.
     */
    const ordered = [...askable].sort(
      (a, b) => (stored.marks[a.podcastGuid] ?? 0) - (stored.marks[b.podcastGuid] ?? 0),
    );
    const asked = ordered.slice(0, MAX_FEEDS * MAX_BATCHES);
    // BEFORE the throttle can return, so a throttled pass cannot claim "nothing
    // new" over a tail it never asked about. These two need no request.
    const listMarks: Record<string, PlaylistMark> = { ...stored.playlists };
    // The last pass's own number, as `uncovered` is: worked out again here, the
    // three lists that a pass of 12 left were forgotten by a reload.
    const listsLeft = stored.listsLeft ?? 0;
    out.setDeferred(askable.length - asked.length + listsLeft);
    out.setChecked(asked.length - listsLeft);

    if (!force && Date.now() - stored.checkedAt < CHECK_MIN_MS) {
      // Inside the throttle: repaint the stored list AND the stored outcome.
      // The outcome half is what a failed pass needs: `checkedAt` is stamped on
      // a total failure too (the backoff below), so a reload inside the window
      // arrived here with `uncovered` at its initial 0 and said "Nothing new
      // since …" about shows no request had come back for.
      // REPAINT, not `setPhase` alone — leaving `rows` at its mount value was
      // the whole first bug. A visit two minutes after a check found a full
      // record on disk, returned here, and rendered an empty section, so the
      // list was only ever visible in the single render that followed a check.
      out.setRows(stored.rows ?? []);
      out.setUncovered(stored.uncovered ?? 0);
      out.setPhase(stored.failed ? 'failed' : 'done');
      return;
    }

    running.add(runKey);
    const dismissed = new Set<string>();
    passDismissed.set(runKey, dismissed);
    // What a section that opens mid-pass is painted with first.
    live.set(runKey, {
      record: stored, deferred: askable.length - asked.length + listsLeft, checked: asked.length - listsLeft,
    });
    const persistedDismissed = new Set(stored.dismissed ?? []);
    const dismissedSet = () => {
      if (!dismissed.size) return persistedDismissed.size ? persistedDismissed : undefined;
      if (!persistedDismissed.size) return dismissed;
      const u = new Set(persistedDismissed);
      for (const k of dismissed) u.add(k);
      return u;
    };
    const keep = (list: Episode[]) =>
      dismissed.size ? list.filter((e) => !dismissed.has(epKey(e))) : list;
    // Shows never asked for their latest episode — see "A SHOW'S FIRST CHECK".
    // Within `asked`, so the pass ceiling bounds these requests too.
    const seededBefore = stored.seeded ?? {};
    const toSeed = asked
      .filter((f) => !(f.podcastGuid in seededBefore))
      .slice(0, NEW_EPISODES_LATEST_MAX_FEEDS * MAX_SEED_BATCHES);
    /**
     * THE ORDINARY CHECK IS ONLY FOR SHOWS WITH A MARK (or already seeded). A
     * show with neither gets the first check ALONE: run together, the
     * seven-day ask for a new device's daily news shows filled every place on
     * the list and came back truncated, so no mark moved and the next pass
     * flooded again (measured 2026-10-01). `seedMarks` gives it a mark instead.
     */
    const ordinary = asked.filter(
      (f) => f.podcastGuid in stored.marks || f.podcastGuid in seededBefore,
    );
    out.setPhase('checking');
    out.setProgress({ done: 0, total: ordinary.length + toSeed.length });

    const guidByFeedId: Record<number, string> = {};
    for (const f of asked) guidByFeedId[f.id] = f.podcastGuid;

    /**
     * ONE PASS, SEVERAL REQUESTS — never one bigger request.
     *
     * The route's `MAX_FEEDS` is a security cap on an attacker-controlled list
     * length, so the way to cover 217 shows is 3 requests of 100, not 1 request
     * of 217. They run SEQUENTIALLY: the route allows 30 requests a minute per
     * IP, a phone and a desktop share one household IP, and each request is
     * already a bounded fan-out of its own upstream.
     */
    const batches: (typeof asked)[] = [];
    for (let i = 0; i < ordinary.length; i += MAX_FEEDS) batches.push(ordinary.slice(i, i + MAX_FEEDS));

    /**
     * THE LIST, accumulated across every request of the pass.
     *
     * It starts from what is already on disk, because a pass ADDS to the list
     * rather than replacing it, and it is what `advanceMarks` is handed below
     * — a mark may only describe a row the merge kept.
     */
    let merged = stored.rows ?? [];
    const coveredIds: number[] = [];
    /**
     * The guids a mark may advance over, collected per request.
     *
     * A request's `truncated` flag describes THAT request: PI's `max` is
     * global across the chunk, so what it dropped lies between the mark and
     * what it returned. Its feeds therefore stay out of this list and their
     * marks hold, while the other requests' feeds settle normally. Collecting
     * them rather than advancing per request is what lets the marks be
     * computed once, against the FINAL list — see below.
     */
    const advanceable: string[] = [];
    /** Every row the answers held, for EARLIER (`noteFetchedEpisodes`). */
    const fetched: Episode[] = [];
    // Whether ANY request answered. It is what separates "we checked and there
    // is nothing" from "we could not check" — a pass where every request failed
    // is the `failed` phase, and a pass where one of three failed is a `done`
    // phase carrying an `uncovered` count.
    let answered = false;

    try {
      for (const batch of batches) {
        const guids = batch.map((f) => f.podcastGuid);
        // Per BATCH, not per pass. `sinceForBatch` returns the oldest mark in
        // the set, so one floor over the whole library would ask every request
        // for the least-recently-checked show's window.
        const since = sinceForBatch(stored.marks, guids, Date.now());
        try {
          const res = await fetch(
            `/api/new-episodes?feeds=${batch.map((f) => f.id).join(',')}&since=${since}`,
          );
          if (!res.ok) throw new Error(String(res.status));
          // Capped like every other read in this app (CLAUDE.md): it is our own
          // route, but the bound should be asserted here, not inherited.
          const data = (await readCappedJson(res)) as {
            episodes?: unknown; covered?: unknown; truncated?: unknown;
          };
          const episodes: Episode[] = Array.isArray(data.episodes) ? data.episodes : [];
          const covered: number[] = Array.isArray(data.covered) ? data.covered : [];
          const truncated = !!data.truncated;
          answered = true;
          fetched.push(...episodes);
          coveredIds.push(...covered);
          if (!truncated) {
            advanceable.push(...covered.map((id) => guidByFeedId[id]).filter(Boolean));
          }

          // Selected against `stored.marks` — the marks as the pass STARTED —
          // and merged into what the earlier requests found. Both halves
          // matter: selecting against a running `marks` would empty the list as
          // it filled, and replacing rather than merging would make request 3
          // delete what request 1 found.
          merged = mergeNewEpisodeRows(
            merged,
            selectNewEpisodes(episodes, stored.marks, guidByFeedId, Date.now()),
            dismissedSet(),
          );
          // Paint what the pass holds so far, before the next request goes out.
          out.setRows(keep(merged));
        } catch {
          // This request's feeds stay OUT of `covered`, exactly as a chunk the
          // route could not ask about does. A request that failed is not a set
          // of shows with nothing new, and the next request still goes out.
        }
        out.addProgress(batch.length);
      }

      /**
       * A SHOW'S FIRST CHECK — its latest episode, once per show per device.
       *
       * After the ordinary requests, so their rows paint first, and in the same
       * series (the route's 30-a-minute allowance). It ADDS to the list and
       * never moves a mark: the marks below still advance only for feeds an
       * ordinary request covered. A request that fails leaves its shows out of
       * `seeded`, so the next pass asks them again.
       */
      const seeded = { ...seededBefore };
      // The raw answers, for `seedMarks` — the newest date a feed has, whether
      // or not its row is shown.
      const seedEpisodes: Episode[] = [];
      const seedCovered: string[] = [];
      for (let i = 0; i < toSeed.length; i += NEW_EPISODES_LATEST_MAX_FEEDS) {
        const batch = toSeed.slice(i, i + NEW_EPISODES_LATEST_MAX_FEEDS);
        try {
          const res = await fetch(`/api/new-episodes?feeds=${batch.map((f) => f.id).join(',')}&latest=1`);
          if (!res.ok) throw new Error(String(res.status));
          const data = (await readCappedJson(res)) as { episodes?: unknown; covered?: unknown };
          const episodes: Episode[] = Array.isArray(data.episodes) ? data.episodes : [];
          const covered: number[] = Array.isArray(data.covered) ? data.covered : [];
          const nowSec = Math.floor(Date.now() / 1000);
          answered = true;
          seedEpisodes.push(...episodes);
          fetched.push(...episodes);
          for (const id of covered) {
            const g = guidByFeedId[id];
            if (!g) continue;
            seeded[g] = nowSec;
            seedCovered.push(g);
          }
          merged = mergeNewEpisodeRows(
            merged,
            selectLatestEpisodes(episodes, guidByFeedId, Date.now()),
            dismissedSet(),
          );
          out.setRows(keep(merged));
        } catch {
          // Not recorded in `seeded`: asked again next pass. A show that was
          // ONLY in this request counts as uncovered below.
        }
        out.addProgress(batch.length);
      }

      /**
       * THE PLAYLISTS (`podcastL`), last: Podcast Index has no episode for one,
       * so the pass reads the feed itself (docs/feeds.md, "New episodes of a
       * favorited podcast playlist"). After the first checks, because an empty
       * answer there is what tells a playlist that is filed as a `podcast`. One
       * at a time: the hosts are often small, and every read is one of the 30 a
       * minute that the household has.
       */
      const nowSec = Math.floor(Date.now() / 1000);
      const { ask: lists, waiting } = playlistsToCheck(
        asked, { marks: seedMarks(stored.marks, seedEpisodes, seedCovered, guidByFeedId), seeded, playlists: listMarks }, nowSec, force,
      );
      const left = playlistsLeftOver(lists, listMarks, nowSec, CHECK_MIN_MS / 1000);
      out.setDeferred(askable.length - asked.length + left);
      out.setChecked(asked.length - left);
      const listFailed = new Set<string>(waiting.map((f) => f.podcastGuid));
      /** The marks of the lists that were read, once the final list is known. */
      const settleLists: ((kept: (e: Episode) => boolean) => void)[] = [];
      for (const f of lists.slice(0, NEW_PLAYLISTS_PER_PASS)) {
        const guid = f.podcastGuid;
        const mark = listMarks[guid];
        const first = mark?.seen === undefined;
        try {
          const refs = await readPlaylistRefs(f.url!);
          if (refs === 'down') {
            listFailed.add(guid);
            listMarks[guid] = failedPlaylistMark(f.medium, mark, nowSec);
            continue;
          }
          if (!refs) { listMarks[guid] = notAPlaylistMark(mark, nowSec); continue; }
          const ask = playlistRefsToAsk(refs, mark);
          const answers = await lookUpRefs(ask);
          // A first check that is missing an answer could miss the latest
          // episode, and it settles the whole list. So it is asked again.
          if (first && ask.some((r) => !(`${r.feedGuid}:${r.itemGuid}` in answers))) throw new Error('not all answered');
          answered = true;
          const offered = selectPlaylistEpisodes(ask, answers, guid, first, Date.now());
          // One row per episode: a followed show's own row, or another
          // playlist's, is on the list already and stays as it is.
          const have = new Set(merged.map(epKey));
          merged = mergeNewEpisodeRows(merged, offered.filter((e) => !have.has(epKey(e))), dismissedSet());
          out.setRows(keep(merged));
          settleLists.push((kept) => {
            listMarks[guid] = nextPlaylistMark(mark, refs, ask, answers, offered, kept, nowSec);
          });
          if (ask.some((r) => !(`${r.feedGuid}:${r.itemGuid}` in answers))) listFailed.add(guid);
        } catch {
          // Never the feed's host here, so its wait does not start.
          listFailed.add(guid);
          listMarks[guid] = triedPlaylistMark(mark, nowSec);
        }
      }
      {
        const onList = new Set(merged.map(epKey));
        const gone = dismissedSet();
        for (const settle of settleLists) settle((e) => onList.has(epKey(e)) || !!gone?.has(epKey(e)));
      }

      // Against the feeds ASKED ABOUT. The library's tail beyond the pass
      // ceiling is `deferred`, counted above — folding the two together was how
      // a 227-favorite library got told "Nothing new" about 127 shows no
      // request was ever made for.
      // A show is covered by the request that was ITS check: the ordinary one
      // when it had a mark, the first check when that was all it got. Counting
      // a first-check answer for a show whose ordinary check failed would let
      // "Nothing new" be said about it.
      const ordinaryCovered = new Set(coveredIds.map((id) => guidByFeedId[id]));
      const firstCovered = new Set(seedCovered);
      const isOrdinary = new Set(ordinary.map((f) => f.podcastGuid));
      const uncoveredCount = asked.filter((f) =>
        listFailed.has(f.podcastGuid) || (isOrdinary.has(f.podcastGuid)
          ? !ordinaryCovered.has(f.podcastGuid)
          : !firstCovered.has(f.podcastGuid))).length;
      out.setUncovered(uncoveredCount);

      /**
       * MARKS ONCE, OVER THE FINAL LIST — not once per request.
       *
       * Two rules meet here and only this order satisfies both. A mark may
       * only describe a row on the list, and the list is capped: request 3's
       * newer rows can push request 1's out of it. Advancing per request would
       * therefore mark request 1's rows as seen and then drop them, which is
       * the silent consumption this whole file exists to prevent. `truncated`
       * is still honoured per request, through `advanceable`.
       */
      // A playlist's row says nothing about how far its SHOW was checked.
      let marks = advanceMarks(stored.marks, merged.filter((e) => !e.viaPlaylist), advanceable, guidByFeedId, false);
      // Then a show the first check covered and that had NO mark gets one: the
      // newest date its feed has. A show with a mark is untouched — see seedMarks.
      marks = seedMarks(marks, seedEpisodes, seedCovered, guidByFeedId);
      let nextSeeded = seeded;
      let nextLists = listMarks;

      // RE-READ WHAT WAS REMOVED, FROM DISK, before the list is written back.
      // `dismissed` holds only what THIS mount removed, and two other writers
      // remove rows while a pass runs: DOWNLOAD + QUEUE ALL (#793), which keeps
      // going when the reader leaves the page, and a pass started by a mount
      // that has since gone. Without this the write below put their rows back.
      // NEW MUSIC re-reads its dismissed keys at the end of a pass the same way.
      for (const k of storage.newEpisodeMarks.get(npub).dismissed ?? []) dismissed.add(k);

      // The marks above see the UNFILTERED list, and that is deliberate: a row
      // the reader dismissed was shown to them, so its mark must move past it or
      // the next pass fetches it again. Only the rows drop it.
      let nextRows = keep(merged);
      if (answered) {
        /**
         * PRUNING IS A DELETION, so it needs a favorites list worth deleting
         * against. Before this gate it ran against whatever snapshot the pass
         * happened to see, and the pre-hydration snapshot is the cached subset —
         * so a mark for a show still favorited was dropped, and this key's own
         * doc says what that costs: "it re-announces a week of episodes as new."
         *
         * 'idle' and 'loading' both mean a read may still widen the list. For a
         * signed-OUT reader the local cache IS the whole truth and 'idle' is the
         * resting state, so that one prunes. 'degraded' does not: a half this
         * signer could not open is a shorter list for a reason that has nothing
         * to do with what is favorited. Skipping the prune costs only dead
         * weight, which `pruneMarks`' own cap already bounds.
         */
        const sync = useApp.getState().favoritesSync;
        if (!npub || sync === 'ok' || sync === 'off') {
          marks = pruneMarks(marks, Object.keys(favs));
          // Same gate, same reason: a re-favorited show is asked again.
          nextSeeded = pruneMarks(nextSeeded, Object.keys(favs));
          // The rows get the same gate for the same reason, and they need it
          // MORE than the marks do: a stale mark is dead weight the cap bounds,
          // while a row for an unfavorited show is a row on screen that the
          // reader cannot get rid of.
          nextRows = pruneNewRows(nextRows, Object.values(favs).map((f) => f.id), Object.keys(favs));
          nextLists = Object.fromEntries(Object.entries(nextLists).filter(([g]) => g in favs));
          out.setRows(nextRows);
        }
      }

      // STAMP `checkedAt` EVEN WHEN EVERY REQUEST FAILED, with the marks
      // untouched. The throttle reads that value, so leaving it alone meant a
      // failed check armed nothing: with Podcast Index down, every heart toggle
      // issued a fresh pass, no backoff. Bulk-editing twenty favorites during an
      // outage was twenty passes. `running` guards concurrent runs, never
      // sequential ones, and "try again" below ignores the throttle.
      //
      // Do NOT drop `safeSet`'s answer. Marks held only in the memory mirror
      // work all session and are gone on the next load, so the same episodes
      // come back announced as new — which reads as the feature being broken,
      // never as a storage fault.
      //
      // The OUTCOME rides with the stamp, for the throttle's repaint above.
      const allDismissed = dismissedSet();
      const next = {
        checkedAt: Date.now(), marks, rows: nextRows,
        uncovered: uncoveredCount, failed: !answered,
        dismissed: allDismissed?.size ? capDismissed([...allDismissed]) : undefined,
        seeded: nextSeeded,
        playlists: nextLists,
        listsLeft: left,
      };
      const saved = storage.newEpisodeMarks.set(npub, next);
      out.setMarksSaved(saved);
      // After the marks: this one is a cache, and it must not take their room.
      noteFetchedEpisodes(npub, fetched);
      out.setRecord(next);
      // Keep whatever is painted on a total failure. A failed check is not an
      // empty library.
      out.setPhase(answered ? 'done' : 'failed');
    } finally {
      running.delete(runKey);
      passDismissed.delete(runKey);
      live.delete(runKey);
    }
}
