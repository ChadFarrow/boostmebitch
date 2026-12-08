'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { loadEpisodeFromFeed } from '@/lib/podcast-meta';
import { capDismissed, epKey } from '@/lib/util';
import { newEpisodesAskableOn, splitNewEpisodeRows, type NewPage } from '@/lib/tabs';
import {
  CHECK_MIN_MS, MAX_FEEDS, noteNewEpisodesDismissed, runNewEpisodesCheck, SETTLE_MS, watchNewEpisodesCheck,
  type NewEpisodesPhase,
} from '@/lib/new-episodes-check';
import { fmtDate, fmtDuration } from '@/lib/format';
import { PodcastCover } from './podcast-cover';
import { NoteQueueButton } from './note-queue-button';
import { DownloadButton } from './download-button';
import { PlayedMark } from './lists/played-mark';
import { CollapsibleHeading, useCollapsedGroups } from './lists/grouping';
import { NewEpisodesBatch } from './favorites-new-episodes-batch';
import {
  removeNewEpisodeRow, skipNewEpisodesBatchRows, useNewEpisodesBatch,
} from '@/lib/new-episodes-batch';
import type { Episode, FavoritePodcast, NewEpisodeMarks } from '@/lib/types';

/**
 * "New episodes" — what came out on your favorites since you last looked.
 *
 * **IT IS A SECTION, NOT A TAB.** `/favorites`' tab strip is `groupByMedium`'s
 * own output, and injecting a synthetic key would make it a hand-written list
 * again. It also stays out of `tab` / `sort` / `split`: those three describe
 * the LIBRARY, this describes the wire. A medium filter that hid a new episode
 * would be a filter hiding a notification, which is worse than a filter hiding
 * a row. It is always newest-first, because that is what "new" means.
 *
 * **ONE REQUEST ANSWERS BOTH QUESTIONS.** There is no "has this feed changed"
 * step: `/api/new-episodes` takes the feed ids and a `since` and returns the
 * records. See that route for why — the short version is that both caches
 * between this app and Podcast Index hold podcast records for seven days, so
 * any freshness field of ours would have reported "nothing new" confidently.
 *
 * **THE PASS IS SEVERAL REQUESTS, NEVER ONE BIGGER ONE.** The route's feed cap
 * guards an attacker-controlled list length, so a library past it is covered by
 * successive requests of `MAX_FEEDS`, in series, inside the same pass — see
 * `MAX_BATCHES`. Each request keeps its own `since`, its own `covered` set and
 * its own `truncated` flag, so a request that fails costs its own feeds and
 * nothing else.
 *
 * **A NEGATIVE CLAIM IS ONLY MADE WHEN IT IS EARNED.** "Nothing new" appears
 * only when every feed asked about came back covered. A feed PI could not be
 * asked about is named, never counted as quiet — the same rule
 * `<FavoritesSyncNotice>` follows one surface up, and the same one
 * `<FavoritesPage>`'s own header doc states about "Nothing saved yet."
 *
 * **THE LIST IS PERSISTED, AND THE MARKS DESCRIBE IT — not the other way
 * round.** The rows used to live only in React state while the marks went to
 * disk, which made the check consume the list instead of the reader. Three
 * shapes of the same bug, all reported as "I never see a new episode":
 *
 * 1. A visit inside the fifteen-minute throttle returned before `setRows`, so
 *    it painted an empty section over a full `bmb:newmarks` record.
 * 2. `advanceMarks` took the FETCHED rows, so a pass over a hundred shows
 *    marked several hundred episodes as seen and showed `FAV_NEW_CAP` of them.
 * 3. The "Nothing new" line required `deferred === 0`, which a one-request pass
 *    over a library larger than `MAX_FEEDS` could never reach — so the page
 *    said nothing at all about the shows it HAD checked.
 *
 * The rows now round-trip through `storage.newEpisodeMarks`, a pass MERGES into
 * that list rather than replacing it, and a mark may only describe a row the
 * merge kept. A row leaves by its show being unfavorited, by the reader
 * pressing CLEAR or a row's ✕, or by `FAV_NEW_CAP` pushing the oldest out.
 * NOT by age, since 2026-10-01 — see "A SHOW'S FIRST CHECK" below.
 *
 * **A SHOW'S FIRST CHECK SHOWS ITS LATEST EPISODE** (the owner's choice,
 * 2026-10-01). Before, a show with no mark showed only its last seven days, so
 * a monthly show was missing the first time — on a new device, most of the
 * library. Now every show not yet in `seeded` is asked once with
 * `/api/new-episodes?latest=1` (one row per feed); `selectLatestEpisodes` keeps
 * the newest row per show under 90 days.
 *
 * - A show with NO mark gets that first check ALONE, and `seedMarks` marks it
 *   at the newest date its feed has. Run together with the seven-day ask, a new
 *   device's daily shows filled the list and the ask came back truncated, so no
 *   mark moved and every pass flooded (measured 2026-10-01).
 * - A show that HAS a mark gets it ON TOP of its ordinary check — that is how a
 *   device with marks got the latest episodes once, by the owner's choice — and
 *   only the ordinary check moves its mark, because only that one honours
 *   truncation.
 *
 * Only a covered show is recorded in `seeded`, so a failed ask is retried.
 *
 * **THE TWO RULES MEET AT THE ORDER OF THE MARK UPDATE**, which is the one
 * thing neither feature can decide alone. Requests are independent, so marks
 * look like per-request work — but the list is CAPPED, so request 3's newer
 * rows can push request 1's out of it. Advancing per request would mark those
 * as seen and then drop them, which is bug 2 again by another route. So the
 * marks are computed ONCE, against the final list, and `truncated` is carried
 * per request through `advanceable`.
 */

type Phase = NewEpisodesPhase;

/**
 * **ONE RECORD, TWO PAGES** (PR 3b; Chad, Telegram 368, 2026-12-08: "new tracks
 * of favorited MUSIC albums move from Podcasts to Music > For you"). The rows
 * stay one `bmb:newmarks` list, filled by one check, and each page paints its
 * half of it (`splitNewEpisodeRows`, lib/tabs.ts: by the medium of the
 * favorite a row's `feedId` names). `rows` below is the WHOLE list; `painted`
 * is this page's half, and everything the reader can press — the count, ✕,
 * CLEAR, DOWNLOAD + QUEUE ALL — takes `painted` only, so CLEAR on Podcasts
 * never empties For you. The check's own lines (checking, failed, could not
 * check, not checked yet) are about the one pass, so both pages say them.
 */
const PAGE_WORDS: Record<NewPage, {
  heading: string; listId: string; foldKey: string; checking: string; failed: string;
  shows: (n: number) => string; row: string;
}> = {
  podcasts: {
    heading: 'NEW EPISODES', listId: 'fav-new-list', foldKey: 'favpage:new',
    checking: 'checking your shows for new episodes…', failed: 'Could not check for new episodes.',
    shows: (n) => (n === 1 ? 'show' : 'shows'), row: 'new episodes',
  },
  music: {
    heading: 'NEW TRACKS', listId: 'fav-new-tracks', foldKey: 'favpage:new-tracks',
    checking: 'checking your albums for new tracks…', failed: 'Could not check for new tracks.',
    // The pass covers the whole library, so its counts are favorites, not albums.
    shows: (n) => (n === 1 ? 'favorite' : 'favorites'), row: 'new tracks',
  },
};

export function FavoritesNewEpisodes({ page = 'podcasts', onOpen }: { page?: NewPage; onOpen?: (e: Episode) => void }) {
  const words = PAGE_WORDS[page];
  const favorites = useApp((s) => s.favorites);
  const identity = useApp((s) => s.identity);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [rows, setRows] = useState<Episode[]>([]);
  const [uncovered, setUncovered] = useState(0);
  /** Askable shows this pass deliberately did not ask about, because the library
   *  is larger than `MAX_FEEDS × MAX_BATCHES`. A DIFFERENT claim from
   *  `uncovered`: nothing failed, we just have not got to them. Counted before
   *  the throttle can return, so a throttled pass cannot say "nothing new" over
   *  them either. */
  const [deferred, setDeferred] = useState(0);
  /** How many shows the last pass DID ask about. The counterpart to `deferred`,
   *  and what lets the "nothing new" line name its own scope instead of
   *  withholding the result entirely. Only a library past
   *  `MAX_FEEDS × MAX_BATCHES` can now make the two disagree, but that is the
   *  case the line exists for. */
  const [checked, setChecked] = useState(0);
  /** Feeds asked about so far, out of the feeds this pass will ask about. A pass
   *  over a large library is several requests in series, so "checking…" alone
   *  sits there for seconds with nothing saying it is moving.
   *
   *  NOT the same number as `checked`, though both count feeds: this one moves
   *  DURING a pass and resets at the next one, while `checked` is the settled
   *  scope of the pass that produced what is on screen. A throttled pass writes
   *  `checked` and issues no request at all. */
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [record, setRecord] = useState<NewEpisodeMarks>({ checkedAt: 0, marks: {} });
  const [marksSaved, setMarksSaved] = useState(true);
  const [collapsed, toggleCollapsed] = useCollapsedGroups();

  useEffect(() => setMounted(true), []);

  const npub = identity?.npub ?? null;

  /**
   * PAINT WHAT THIS DEVICE ALREADY FOUND, before any request.
   *
   * Not folded into `check`: that one runs behind `SETTLE_MS` and can return
   * early at the throttle, and both delays are reasons the reader sees an empty
   * section over a full record. Keyed on `npub` alone, so an account switch
   * repaints and nothing else re-runs it — a check that has already landed
   * holds rows at least as fresh as the disk it just wrote.
   */
  useEffect(() => {
    const stored = storage.newEpisodeMarks.get(npub);
    setRecord(stored);
    setRows(stored.rows ?? []);
  }, [npub]);

  /**
   * WATCH THIS ACCOUNT'S PASS, whoever started it (`lib/new-episodes-check.ts`).
   * AFTER the paint above, so a pass that is already running paints over the
   * disk with what it holds so far. Re-keyed on `npub`, so an account switch
   * stops painting A's pass here.
   */
  useEffect(
    () => watchNewEpisodesCheck(npub, {
      setRecord, setPhase, setRows, setUncovered, setDeferred, setChecked, setProgress, setMarksSaved,
    }),
    [npub],
  );

  /**
   * A STABLE key over the ASK SET, never the `favorites` object.
   *
   * The store replaces `favorites` wholesale on every mutation
   * (`{ ...s.favorites, [guid]: p }`), so a `check` that depended on the object
   * was a new function on every heart toggle — and this section renders on
   * `/favorites`, which is where hearts get toggled. The effect below then
   * re-ran each time. Only the set of feed ids we would ask about can change
   * the answer, so that is what the effect watches.
   */
  const askKey = useMemo(
    () =>
      Object.values(favorites)
        // `id` is 0 until this device resolves one — the same filter
        // `<LivePage>`'s `favIdList` makes, and for the same reason: a feed with
        // no PI id cannot be asked about.
        .filter((f) => f.id > 0)
        .map((f) => f.id)
        .sort((a, b) => a - b)
        .join(','),
    [favorites],
  );

  /**
   * The SHOW's title by PI feed id, from the reader's own favorites.
   *
   * A row cannot name its show on its own: Podcast Index's episode records on
   * this path carry no `feedTitle` (measured 2026-09-21 on a Pixel 6 — none of
   * four rows had one), so every row lost the show from its second line AND
   * from the open control's accessible name, and the line opened on a bare
   * "·". Every row's feed was asked about because it is a favorite, so the
   * title is already in memory; no second request can do better.
   */
  const feedTitles = useMemo(() => {
    const m = new Map<number, string>();
    for (const f of Object.values(favorites)) if (f.id > 0 && f.title) m.set(f.id, f.title);
    return m;
  }, [favorites]);
  const showTitle = (e: Episode) => e.feedTitle || feedTitles.get(e.feedId ?? 0);
  /** This page's half of the list — the only rows it paints, counts or presses on. */
  const painted = useMemo(() => splitNewEpisodeRows(rows, favorites)[page], [rows, favorites, page]);
  /**
   * The row's feed as the favorites store knows it, for the PLAYED mark. The
   * mark's key is the feed guid, and these records often carry none — without
   * the favorite's guid the key falls back to `feed:<id>` and never matches
   * the one the player wrote from the feed's own episode.
   */
  const feedsById = useMemo(() => {
    const m = new Map<number, FavoritePodcast>();
    for (const f of Object.values(favorites)) if (f.id > 0) m.set(f.id, f);
    return m;
  }, [favorites]);
  // Joined from the parts that EXIST, so a missing one never leaves a dangling
  // separator at either end.
  //
  // The show gets a line of its own: sharing one `truncate` line with the date
  // and duration cut "Millennial Media Offensive" to "Millennial Media Of…".
  const dateLine = (e: Episode) =>
    [
      e.datePublished ? fmtDate(e.datePublished) : null,
      e.duration ? fmtDuration(e.duration) : null,
    ].filter(Boolean).join(' · ');

  // Reads the live store rather than closing over `favorites`, so it is stable
  // for a given account. `askKey` is what re-arms the effect below.
  const check = useCallback((force: boolean) => runNewEpisodesCheck(npub, force), [npub]);

  /**
   * "I have seen these" — the one control that retires a row early.
   *
   * It clears the ROWS and leaves the MARKS exactly where they are, which is
   * what makes it stick: the marks are already past these episodes, so the next
   * pass does not fetch them again. Clearing the marks as well would re-offer
   * the whole seven-day window on the next check, which is the opposite of what
   * the press asked for.
   *
   * The section needs it more since 2026-10-01: rows no longer age out, so
   * this, `dismissRow` (the same press for one row), an unfavorite and the cap
   * are the only things that retire one. Without it the reader would have no
   * way to say "done".
   */
  const clearRows = useCallback(() => {
    // Everything THIS PAGE paints, never the other page's rows: the list on disk
    // is shared, and CLEAR on Podcasts emptying For you was the PR 3b trap.
    const keys = painted.map((e) => epKey(e));
    const gone = new Set(keys);
    // For a pass that is still running. See `dismissed`.
    noteNewEpisodesDismissed(npub, keys);
    // And for a DOWNLOAD + QUEUE ALL that is running: CLEAR is "not these".
    skipNewEpisodesBatchRows(keys);
    const stored = storage.newEpisodeMarks.get(npub);
    const prev = stored.dismissed ?? [];
    const next = {
      ...stored,
      rows: (stored.rows ?? []).filter((r) => !gone.has(epKey(r))),
      dismissed: capDismissed([...prev, ...keys]),
    };
    setMarksSaved(storage.newEpisodeMarks.set(npub, next));
    setRecord(next);
    setRows((list) => list.filter((r) => !gone.has(epKey(r))));
  }, [npub, painted]);

  /**
   * CLEAR for ONE row — the ✕ on each row.
   *
   * Same rule as CLEAR: the row goes and the MARKS stay, so the next pass does
   * not fetch it again. It filters the list on DISK, not the list in state,
   * because a pass may have written a newer list since this render. By
   * `epKey`, the same key the rows render under.
   */
  const dismissRow = useCallback((e: Episode) => {
    const k = epKey(e);
    noteNewEpisodesDismissed(npub, [k]);
    skipNewEpisodesBatchRows([k]);
    // The one disk write for a row leaving the list — DOWNLOAD + QUEUE ALL
    // makes the same one (`removeNewEpisodeRow`).
    const { record: next, saved } = removeNewEpisodeRow(npub, k);
    setMarksSaved(saved);
    setRecord(next);
    setRows((list) => list.filter((r) => epKey(r) !== k));
  }, [npub]);

  /**
   * DOWNLOAD + QUEUE ALL removes rows from DISK as each one reaches the queue
   * (`lib/new-episodes-batch.ts`); this takes them off the screen and into
   * `dismissed`, so a pass running meanwhile does not paint them back. Only for
   * the account the run belongs to.
   */
  const batch = useNewEpisodesBatch();
  useEffect(() => {
    if (batch.owner !== npub || !batch.removed.length) return;
    const gone = new Set(batch.removed);
    noteNewEpisodesDismissed(npub, gone);
    setRows((list) => (list.some((r) => gone.has(epKey(r))) ? list.filter((r) => !gone.has(epKey(r))) : list));
    setRecord(storage.newEpisodeMarks.get(npub));
    if (batch.saveFailed) setMarksSaved(false);
  }, [batch.removed, batch.owner, batch.saveFailed, npub]);

  // A SIGNED-IN library is not settled until the relay read lands. A pass
  // against the cached subset stamps `checkedAt`, and the throttle then refused
  // the check that the widened `askKey` asked for — so shows arriving with the
  // read went unasked for fifteen minutes under "Nothing new since …". 'idle'
  // counts: hydration waits for the NIP-65 write set, and every signed-in load
  // leaves it ('off' included). Signed out, the local cache IS the library.
  const hydrating = !!npub && (favoritesSync === 'idle' || favoritesSync === 'loading');

  useEffect(() => {
    if (!mounted || !askKey || hydrating) return;
    // A SETTLE WINDOW, not a plain call. Each change to the ask set restarts it,
    // so a cold hydration's run of `favorites` replacements produces ONE check,
    // against the settled library. See `SETTLE_MS`.
    const t = setTimeout(() => void check(false), SETTLE_MS);
    return () => clearTimeout(t);
  }, [mounted, askKey, check, hydrating]);

  // NOT gated on being signed in. `identityKey` gives `:guest` for a null npub,
  // exactly as `bmb:favorites` and `bmb:listen_queue` do — so a signed-out
  // reader with favorites gets the same marks, in the same place, and gating
  // here would have been the one surface on this page that disagreed.
  //
  // It DOES hide when nothing can be asked about: a favorite whose `id` is
  // still 0 has no PI feed id, and a heading over an empty list is a claim
  // about somebody's shows that no request was made to earn.
  if (!mounted) return null;
  // `newEpisodesAskableOn` is the one rule, per page: the badge reads it too,
  // so the dock never counts rows this section is hiding.
  if (!newEpisodesAskableOn(favorites, page)) return null;

  const key = words.foldKey;
  const isCollapsed = collapsed.has(key);
  const stale = Date.now() - record.checkedAt >= CHECK_MIN_MS;
  const when = record.checkedAt ? fmtDate(Math.floor(record.checkedAt / 1000)) : null;

  return (
    <section className="mb-4">
      <CollapsibleHeading
        label={
          <span className="flex items-center gap-2">
            <span>{words.heading}</span>
            {painted.length > 0 && <span className="text-bolt">{painted.length}</span>}
            {phase === 'checking' && (
              <span className="text-muted normal-case">
                {progress.total > MAX_FEEDS
                  ? `checking ${progress.done}/${progress.total}…`
                  : 'checking…'}
              </span>
            )}
          </span>
        }
        collapsed={isCollapsed}
        onToggle={() => toggleCollapsed(key)}
        controls={words.listId}
        className="mb-2"
      />

      {/* The wrapper ALWAYS renders, and only its contents are dropped. An
          `aria-controls` pointing at an unmounted element is a dangling IDREF in
          exactly the collapsed state where `aria-expanded="false"` makes the
          reference matter. `<Favorites>` keeps its `<ul>` `hidden` rather than
          unrendered for this reason and `<FeedSection>` keeps the wrapper; this
          was the one folding surface doing neither. Rows still unmount, which is
          what the fold is for. */}
      <div id={words.listId} hidden={isCollapsed}>
        {!isCollapsed && (
          <>
          {/* Every state is named, because the wrong one is a claim about
                somebody's shows that the app had not earned. */}
            {phase === 'checking' && painted.length === 0 && (
              <p className="text-muted text-sm py-3">{words.checking}</p>
            )}

            {phase === 'failed' && (
              <p className="text-nostr text-sm py-3">
                {words.failed}{' '}
                <button type="button" onClick={() => void check(true)} className="underline">
                  try again
                </button>
              </p>
            )}

            {/* NOT "nothing new" — this names how many shows a request was made
                for and did not come back. The two are different claims and only
                one of them is true here. */}
            {phase === 'done' && uncovered > 0 && (
              <p className="text-muted text-sm py-3">
                Could not check {uncovered} of your {words.shows(uncovered)}.{' '}
                <button type="button" onClick={() => void check(true)} className="underline">
                  try again
                </button>
              </p>
            )}

            {/* THE RESULT COMES FIRST, then the caveat about its scope.
                `deferred` used to suppress this line outright, on the reading
                that a negative claim over an unasked show is unearned. The
                claim was right and the remedy was wrong: back when a pass was
                ONE request, a 219-show library could never reach
                `deferred === 0`, so it got the caveat alone with nothing said
                about the hundred shows that WERE checked. That is not a
                withheld claim, it is a blank section — which is what the reader
                reports as the feature not working.

                A pass now covers `MAX_FEEDS × MAX_BATCHES`, so `deferred` is 0
                for any real library and this reads "Nothing new since …". The
                scoped form is what a library past that ceiling gets, and it is
                still earned: "Nothing new from the 500 shows checked". */}
            {phase === 'done' && painted.length === 0 && uncovered === 0 && (
              <p className="text-muted text-sm py-3">
                {deferred > 0
                  ? `Nothing new from the ${checked} ${words.shows(checked)} checked.`
                  : `Nothing new${when ? ` since ${when}` : ''}.`}{' '}
                {deferred === 0 && stale && (
                  <button type="button" onClick={() => void check(true)} className="underline">
                    check again
                  </button>
                )}
              </p>
            )}

            {/* A THIRD claim, and it is not a failure: the library is larger
                than a whole pass (`MAX_FEEDS × MAX_BATCHES`), so these shows
                were not asked about at all. Saying "could not check" would
                blame Podcast Index for a cap of ours. The check-the-rest press
                makes real progress, because the ask list is ordered
                stalest-mark-first — the shows just covered now sort last. It
                carries the only press worth offering while `deferred` stands,
                which is why the line above withholds its own. */}
            {phase === 'done' && deferred > 0 && (
              <p className="text-muted text-sm py-3">
                {deferred} more {words.shows(deferred)} {deferred === 1 ? 'has' : 'have'} not been checked yet.{' '}
                <button type="button" onClick={() => void check(true)} className="underline">
                  check the rest
                </button>
              </p>
            )}

            {!marksSaved && (
              <p className="text-muted text-[11px] pb-2">
                This device could not remember what it showed you — these may come back.
              </p>
            )}

            {/* DOWNLOAD + QUEUE ALL sits at the TOP of the list (Chad, 2026-12-05):
                the reader presses it after removing what they do not want, and
                a list longer than one screen would put a bottom control out of
                sight. It renders its own progress and its closing sentence, and
                nothing while the downloads library is unread. */}
            {/* EVERY row is on screen, so the press takes the whole list (Chad,
                2026-12-05: "it might as well just load the whole list since
                that's on one page now"). It was a page of 12 behind SHOW MORE;
                each row's cover is `loading="lazy"` (`<PodcastCover>`), so a
                row below the fold costs its markup and no artwork bytes, and
                the list is capped at `FAV_NEW_CAP` rows on disk. */}
            {/* `painted`, never `rows`: the press takes only what this page
                shows, so QUEUE ALL on Podcasts never queues a track (PR 3b). */}
            <NewEpisodesBatch rows={painted} npub={npub} page={page} />

            {painted.length > 0 && (
              // A grid from md: — the rows are fixed-height cards, so they tile.
              <ul className="space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2">
                {painted.map((e) => (
                  // `epKey`, NOT `guid ?? id`. A feed can publish `<guid></guid>`
                  // and `extractText` returns `''` for it, which `??` keeps — so
                  // every such episode of one feed shared the key `<feedId>:`.
                  // That is a React duplicate key: wrong row reused, wrong row
                  // dropped. `epKey` exists for this and three other
                  // queue surfaces already import it.
                  // `flex-wrap` for the download error alone: `<DownloadButton
                  // size="icon">` puts its message on a full line of its own
                  // under the row, so a failed row keeps its title's width.
                  <li key={epKey(e)} className="card flex flex-wrap items-center gap-2 p-3 lg:p-4">
                    {/* BOTH SLOTS, never one `||` over the two. `<PodcastCover>`'s
                        `onError` ladder is four rungs and it can only fall
                        through to a source it was handed, so collapsing them
                        threw the feed's art away the moment the episode carried
                        an `image` at all — and an episode image that 404s is
                        exactly when the feed's would have worked.
                        `<EpisodeList>` pairs the same two fields on the same
                        data shape. */}
                    {/* THE ROW OPENS THE EPISODE, and the cover and the text are
                        one control rather than two: they name one destination,
                        and a screen reader should hear one link to it, not two.
                        Its text content IS the accessible name — the title, the
                        show and the date — which is why it carries no
                        `aria-label`. The queue control stays a SIBLING: a button
                        may not contain a button, the rule every episode row in
                        this app already follows.

                        `onOpen` is the page's, not this component's: the handoff
                        is `selectPodcast` → `setShowOrigin` → `router.push('/')`
                        and it has to stay in one place. Without it — a surface
                        that renders this section and passes nothing — the row is
                        a plain `<div>` and reads as text, rather than a control
                        that looks live and does nothing. */}
                    {onOpen ? (
                      <button
                        type="button"
                        onClick={() => onOpen(e)}
                        className="min-w-0 flex-1 flex items-center gap-3 text-left"
                      >
                        <PodcastCover
                          image={e.image}
                          artwork={e.feedImage}
                          title={showTitle(e)}
                          seed={String(e.feedId)}
                          className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
                        />
                        <span className="min-w-0 flex-1 block">
                          {/* No `block` beside `line-clamp-2`: Tailwind emits `block` after the
                              clamp, so its display wins and the title ran to five lines. */}
                          <span className="text-sm sm:text-base font-display leading-tight line-clamp-2 break-words">{e.title}</span>
                          {showTitle(e) && (
                            <span className="text-[11px] sm:text-xs text-muted line-clamp-2 break-words sm:mt-0.5">{showTitle(e)}</span>
                          )}
                          <span className="flex min-w-0 items-baseline gap-1 text-[11px] sm:text-xs text-muted">
                            {/* The date truncates and the mark does not: on a phone one
                                truncating line cut "✓ PLAYED" off entirely. */}
                            <span className="truncate">{dateLine(e)}</span>
                            {feedsById.get(e.feedId ?? 0) && (
                              <PlayedMark episode={e} podcast={feedsById.get(e.feedId ?? 0)!} />
                            )}
                          </span>
                        </span>
                      </button>
                    ) : (
                      <>
                        <PodcastCover
                          image={e.image}
                          artwork={e.feedImage}
                          title={showTitle(e)}
                          seed={String(e.feedId)}
                          className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm sm:text-base font-display leading-tight line-clamp-2 break-words">{e.title}</div>
                          {showTitle(e) && (
                            <div className="text-[11px] sm:text-xs text-muted line-clamp-2 break-words sm:mt-0.5">{showTitle(e)}</div>
                          )}
                          <div className="flex min-w-0 items-baseline gap-1 text-[11px] sm:text-xs text-muted">
                            {/* The date truncates and the mark does not: on a phone one
                                truncating line cut "✓ PLAYED" off entirely. */}
                            <span className="truncate">{dateLine(e)}</span>
                            {feedsById.get(e.feedId ?? 0) && (
                              <PlayedMark episode={e} podcast={feedsById.get(e.feedId ?? 0)!} />
                            )}
                          </div>
                        </div>
                      </>
                    )}
                    {/* `<NoteQueueButton>`, NOT `<QueueButton>`, and the reason
                        is money. These rows are Podcast Index's indexed record,
                        which carries no per-item value block, no
                        `valueTimeSplits` and no `alternateEnclosures` — all of
                        which `/api/feed` merges from the publisher's own RSS.
                        On a music feed per-track splits are the normal case, so
                        queueing the PI record would stream a track to the ALBUM
                        instead of to the artist, silently, days later, out of a
                        queue. So the press round-trips through
                        `loadEpisodeFromFeed` first, exactly as the note card's
                        own queue control does.

                        NO GUID, NO CONTROL. That round trip is a lookup BY guid,
                        so a row without one can never succeed — it used to send
                        `''` and land on RETRY for ever. `<FavEpisodeHeart>` makes
                        the same refusal for the same reason: offering a control
                        that cannot work is worse than not offering it. */}
                    {e.guid ? (
                      <NoteQueueButton
                        episode={e}
                        compact
                        onQueue={async () => {
                          const loaded = await loadEpisodeFromFeed(e.feedId, e.guid!);
                          if (!loaded?.episode) return false;
                          return useApp.getState().enqueueEpisode(loaded.episode, loaded.podcast);
                        }}
                      />
                    ) : null}
                    {/* DOWNLOAD goes through the same round trip as QUEUE, for
                        the same reason: a download keeps the episode it was
                        handed, and PI's record would later play without its
                        value block. Same guid rule too. */}
                    {e.guid ? (
                      <DownloadButton
                        episode={e}
                        size="icon"
                        resolve={async () => {
                          const loaded = await loadEpisodeFromFeed(e.feedId, e.guid!);
                          return loaded?.episode ? { episode: loaded.episode, podcast: loaded.podcast } : null;
                        }}
                      />
                    ) : null}
                    {/* ✕ removes this row and nothing else — `dismissRow`.
                        Last in the row, after QUEUE and DOWNLOAD, so a thumb reaching for
                        QUEUE does not land on it. 36px square: past WCAG
                        2.5.8's 24px floor, and the title keeps the width. The
                        label names the episode, because a screen reader hears
                        every row's ✕ out of context. */}
                    <button
                      type="button"
                      onClick={() => dismissRow(e)}
                      className="btn-ghost w-9 h-9 p-0 flex-shrink-0 inline-flex items-center justify-center"
                      title={`Remove from ${words.row}`}
                      aria-label={`Remove ${e.title} from ${words.row}`}
                    >
                      <span aria-hidden>✕</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {/* CLEAR only while there is a list. It is the reader's half of the
                bargain the persisted list makes: rows now stay until somebody
                says otherwise, so somebody needs a way to say it. A plain
                `.btn-ghost`, the cluster rule the favorites controls follow. */}
            {painted.length > 0 && (
              <div className="flex gap-2 mt-2">
                <button
                  type="button"
                  onClick={clearRows}
                  // For you has two CLEARs (tracks, albums): the name says which.
                  // The visible word first (WCAG 2.5.3, label in name).
                  aria-label={`Clear ${words.row}`}
                  className="btn-ghost text-xs w-full md:w-auto md:px-8"
                >
                  CLEAR
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
