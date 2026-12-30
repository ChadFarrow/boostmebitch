'use client';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { clearShowSelection, useApp } from '@/lib/store';
import { fmt, fmtBytes, timeAgo } from '@/lib/format';
import { downloadManager } from '@/lib/downloads/download-manager';
import { useDownloadsVersion } from '@/lib/downloads/use-downloads';
import { dbRowToEpisode, dbRowToPodcast, type DownloadRecord } from '@/lib/downloads/downloads-db';
import { estimateUsage } from '@/lib/downloads/downloads-cache';
import { canContinue, downloadGroupName, findDownloads, foundCount, savedWords, type FoundDownload } from '@/lib/downloads/download-rules';
import type { PartialRow } from '@/lib/downloads/downloads-parts';
import { PodcastCover } from '@/components/podcast-cover';
import { storage } from '@/lib/storage';
import { downloadSection } from '@/lib/util';
import { cachedPodcastByGuid, resolvePodcastByGuid } from '@/lib/podcast-meta';
import { filterFinds } from '@/lib/text-filter';
import { LibrarySearchBox, NothingFound, SEARCH_ROOM, useLibrarySearch } from '@/components/filter-box';
import type { FavoritePodcast } from '@/lib/types';

/**
 * The download library at `/downloads`.
 *
 * It is the only place the total size is visible, and the only way to reach a
 * download again without finding its episode — which is why "just the row
 * buttons" was not an option.
 *
 * PLAYING A ROW DOES NOT NAVIGATE. `<Player>` is mounted in the root layout, so
 * `play()` from here starts the audio in place and the mini-player appears over
 * this list. Opening the SHOW is the one thing that needs the handoff, and it is
 * the same one `<FavoritesPage>` documents: set the store, then `router.push('/')`
 * — never `router.push('/?podcast=…')`, because `<HomePage>`'s restore effect
 * early-returns whenever a selection is already set, so a visitor who opened any
 * show earlier in the session would land back on that one.
 *
 * A SHOW WITH TWO OR MORE DOWNLOADS IS ONE ENTRY THAT OPENS (`<ShowGroup>`).
 * Asked for from an iPhone after the first DOWNLOAD ALBUM put fourteen
 * Tinderbox rows on this page. `groupDownloads` (download-rules.ts, pinned by
 * check:downloads) decides the entries and both orders; this file only renders
 * them. A group starts CLOSED — that is the point of it.
 *
 * "NOT FINISHED" LISTS EVERY DOWNLOAD THAT WAS QUEUED AND HAS NOT ENDED (PR 4 of
 * #821), above the library: waiting, running, failed or paused, each with its
 * saved bytes. Those that were waiting or running when the page went away have
 * already started again by themselves (`reopen` in download-manager.ts); one
 * that failed in a way a restart cannot fix waits here for RETRY, which
 * continues from the saved bytes where it can. DELETE ALL takes these too.
 *
 * PODCASTS AND MUSIC ARE TWO SECTIONS (Chad, 2026-12-06): music is downloaded
 * to keep, a podcast episode to hear once. Each has its own DELETE, and the
 * "delete after playing" switch sits in Podcasts. `downloadSection`
 * (lib/util.ts, pinned by check:downloads) is that switch's own rule, so a row
 * under Podcasts is one the switch may remove and a row under Music one it
 * never does — a record with no medium is listed under Music.
 *
 * THE SEARCH BOX (Chad, 2026-12-30) narrows both sections and the unfinished list
 * (`findDownloads`). WHILE IT HOLDS WORDS, NO DELETE TAKES WHAT IT HIDES: DELETE ALL and a
 * section's DELETE are gone, a show found by some of its songs offers those songs only, and a
 * question that was open goes away when the words change.
 */

const DOWNLOADS_ORIGIN = { path: '/downloads', label: 'downloads' };

/**
 * The artist of a download, from what is on this device: its own record, the reader's
 * favorites, or the kept Podcast Index record of its feed. Never a request: this page works
 * offline. `undefined` for an older download whose feed none of them holds.
 */
export function downloadArtist(
  favorites: Record<string, FavoritePodcast>,
  r: Pick<DownloadRecord, 'feedAuthor' | 'feedGuid'>,
): string | undefined {
  if (r.feedAuthor || !r.feedGuid) return r.feedAuthor;
  return favorites[r.feedGuid]?.author ?? cachedPodcastByGuid(r.feedGuid)?.author;
}

/** `rows` as the entries that `words` find; every entry with no words. */
export function useFoundDownloads(rows: DownloadRecord[], words: string): FoundDownload<DownloadRecord>[] {
  const favorites = useApp((s) => s.favorites);
  return findDownloads(rows, (...texts) => filterFinds(words, ...texts), (r) => (words ? downloadArtist(favorites, r) : undefined));
}

export function DownloadsPage() {
  useDownloadsVersion();
  const router = useRouter();
  const play = useApp((s) => s.play);
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const currentEpisode = useApp((s) => s.current?.episode);

  const ready = downloadManager.ready();
  // The read THREW: `rows` is what is in memory, not what is on disk.
  const readError = ready && downloadManager.readError();
  const rows = downloadManager.listDownloads();
  const unfinished = downloadManager.listUnfinished();
  const total = downloadManager.totalBytes();
  const currentKey = downloadManager.storedKeyFor(currentEpisode);
  const podcastRows = rows.filter((r) => downloadSection(r.feedMedium) === 'podcasts');
  const musicRows = rows.filter((r) => downloadSection(r.feedMedium) === 'music');
  const favorites = useApp((s) => s.favorites);
  const search = useLibrarySearch(DOWNLOADS_ORIGIN.path, rows.length + unfinished.length);
  const { words, searching } = search;
  const podcastsFound = useFoundDownloads(podcastRows, words);
  const musicFound = useFoundDownloads(musicRows, words);
  const unfinishedFound = words
    ? unfinished.filter((p) => filterFinds(words, p.record.title, p.record.feedTitle, downloadArtist(favorites, p.record)))
    : unfinished;
  const found = foundCount(podcastsFound) + foundCount(musicFound) + unfinishedFound.length;
  // A section may say it is empty only once the read answered.
  const readOk = ready && !readError;

  const [quota, setQuota] = useState<{ usage: number; quota: number } | null>(null);
  const refreshQuota = useCallback(() => { void estimateUsage().then(setQuota); }, []);
  // Re-read whenever the library changes, so deleting something is reflected in
  // the device figure rather than only in our own total.
  useEffect(refreshQuota, [refreshQuota, rows.length, unfinished.length]);

  const [confirmClear, setConfirmClear] = useState(false);
  // An open "REALLY DELETE ALL?" does not wait behind a search.
  if (searching && confirmClear) setConfirmClear(false);

  const covers = useDownloadCovers(rows);

  async function openShow(r: DownloadRecord) {
    // A record whose own feed id is not known — a playlist track, whose row
    // never carried one — opens its show by guid, as `/favorites` does. Never
    // by the id such a record stored before 2026-12-10, which was the
    // PLAYLIST's (`downloadFeedId`). Offline or unresolved, the record's own
    // show goes up and `<EpisodeList>` says what it could not load.
    const own = dbRowToPodcast(r);
    const podcast = own.id > 0 || !r.feedGuid
      ? own
      : (await resolvePodcastByGuid(r.feedGuid).catch(() => null)) ?? own;
    selectPodcast(podcast);
    search.keep();
    // AFTER selectPodcast — that action clears `showOrigin`, so setting it first
    // would be undone without the caller knowing the field exists.
    setShowOrigin(DOWNLOADS_ORIGIN);
    router.push('/');
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="headline text-2xl sm:text-5xl">Downloads</h1>
          <p className="mt-1 font-mono text-xs text-muted">
            {/* AN EMPTY LIBRARY IS A CLAIM, and it may only be made once the read
                has answered. <FavoritesPage> shipped saying "Nothing saved yet."
                over a full library because it had no in-flight state, and it
                self-corrected a moment later — which is what made it worse. */}
            {!ready
              ? 'Reading your downloads…'
              : readError && rows.length === 0
                ? 'Couldn’t read your downloads'
              : rows.length === 0 && unfinished.length === 0
                ? 'Nothing downloaded yet'
                // "downloads", not "episodes": an album's are tracks. The size
                // counts the saved parts of those not finished: the browser does.
                // With only unfinished rows that saved nothing (a direct download
                // starts again from 0), there is no size to give: no "—".
                : [
                  rows.length ? `${rows.length} download${rows.length === 1 ? '' : 's'}` : null,
                  unfinished.length ? `${unfinished.length} not finished` : null,
                  rows.length ? fmtBytes(total) ?? '—' : fmtBytes(total),
                ].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* The store outlives a route change on purpose, so a plain link Home
              would re-open whatever show this visitor had open last. */}
          <Link href="/" onClick={clearShowSelection} className="btn-ghost text-xs">
            ← HOME
          </Link>
          {/* Not while the read failed: ALL would include downloads nobody can see. */}
          {/* Nor while a search hides some of them. */}
          {ready && !readError && !searching && (rows.length > 0 || unfinished.length > 0) && (
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => (confirmClear ? void downloadManager.clearAll().then(() => setConfirmClear(false)) : setConfirmClear(true))}
            >
              {/* An inline two-press confirm rather than window.confirm: this is
                  the one control here that destroys everything, and a native
                  dialog in the installed PWA is a system sheet over the app. */}
              {confirmClear ? 'REALLY DELETE ALL?' : 'DELETE ALL'}
            </button>
          )}
        </div>
      </header>

      <LibrarySearchBox search={search} what="downloads" found={found} />

      <div className={`space-y-6 ${searching ? SEARCH_ROOM : ''}`}>
      {words && found === 0 && <NothingFound search={search} count={rows.length + unfinished.length} what="downloads" />}

      {/* The quota is the BROWSER'S LIMIT for this site, not free space (Chad,
          2026-12-05: "699 MB of 123 GB used" read as 122 GB free). No web API
          reports free disk space, and the disk can fill long before the limit,
          so the line names the number for what it is. */}
      {quota && !searching && (
        <p data-storage-line className="font-mono text-[11px] text-muted">
          {fmtBytes(quota.usage) ?? '0 B'} stored by this site. This browser lets it keep up to {fmtBytes(quota.quota) ?? '—'}; the device can fill up first.
        </p>
      )}

      {readError && <DownloadsReadError />}

      {ready && !readError && rows.length === 0 && unfinished.length === 0 && (
        <p className="max-w-prose text-sm text-muted">
          Press <span className="font-mono">DOWNLOAD</span> on any episode to keep it here. A
          downloaded episode plays without using data, which is what this is for on a slow or
          metered connection.
        </p>
      )}

      {unfinishedFound.length > 0 && (
        <section aria-labelledby="dl-unfinished" className="space-y-2">
          <h2 id="dl-unfinished" className="font-mono text-xs uppercase tracking-wider text-muted">
            Not finished
          </h2>
          <ul className="space-y-2 lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-3 lg:items-start">
            {unfinishedFound.map((p) => <UnfinishedRow key={p.key} row={p} />)}
          </ul>
        </section>
      )}

      {/* Podcasts always renders: it holds the switch, which a listener sets
          before anything is downloaded. Music renders only with rows. Its
          "none" line shows only beside music: an empty library is said once,
          by the line under the page's heading. */}
      <DownloadSectionBlock
        id="podcasts"
        title="Podcasts"
        noun="podcast"
        rows={podcastRows}
        found={podcastsFound}
        words={words}
        empty={readOk && podcastRows.length === 0 && musicRows.length > 0 ? 'No podcast episodes downloaded.' : null}
        covers={covers}
        currentKey={currentKey}
        onPlay={play}
        onShow={openShow}
        canDelete={readOk}
      >
        <DeleteAfterPlaySwitch />
      </DownloadSectionBlock>

      {musicRows.length > 0 && (
        <DownloadSectionBlock
          id="music"
          title="Music"
          noun="music"
          rows={musicRows}
          found={musicFound}
          words={words}
          empty={null}
          covers={covers}
          currentKey={currentKey}
          onPlay={play}
          onShow={openShow}
          canDelete={readOk}
        />
      )}

      {ready && rows.length > 0 && !searching && (
        // Eviction is expected rather than exceptional, and saying so here is
        // cheaper than a support conversation. iOS drops an origin's storage
        // under pressure without telling anyone; `requestPersistence()` asks not
        // to be and Safari does not grant it.
        <p className="max-w-prose font-mono text-[11px] leading-relaxed text-muted">
          On iPhone and iPad the browser can remove downloads to free space. If one disappears,
          the episode simply streams again the next time you play it.
        </p>
      )}
      </div>
    </div>
  );
}

/**
 * The one "couldn't read" line, with its retry: here and on a Saved page's
 * DOWNLOADED list (components/saved-page.tsx). A read that failed is not an
 * empty library (docs/downloads.md).
 */
export function DownloadsReadError() {
  return (
    <p role="status" className="max-w-prose text-sm text-muted flex flex-wrap items-center gap-x-3 gap-y-2">
      <span>
        This device&apos;s download storage did not answer, so downloads you have may be
        missing from this list. They are not deleted.
      </span>
      <button type="button" className="btn-ghost btn-compact" onClick={() => void downloadManager.retryRead()}>
        ↻ TRY AGAIN
      </button>
    </p>
  );
}

/**
 * DELETE AFTER PLAYING, under the Podcasts downloads: here and on Podcasts ›
 * Saved › downloaded. One copy, so the two cannot read the setting differently.
 *
 * Off by default: a download is something the listener chose to keep, so
 * deleting one is only ever their decision (docs/downloads.md, "Delete after
 * playing"). Read after mount: storage is browser-only and the server render
 * must not claim a state. The control renders what READS BACK, never what was
 * asked for — a write that did not reach disk must not show as ON.
 */
export function DeleteAfterPlaySwitch() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { setOn(storage.deleteAfterPlay.get()); }, []);
  if (on === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => {
          storage.deleteAfterPlay.set(!on);
          setOn(storage.deleteAfterPlay.get());
        }}
        // `hover:bg-bone` when ON: iOS keeps `:hover` after a tap, and
        // .btn-ghost's `hover:bg-bone/5` then blanked the fill under
        // `text-ink` — dark on dark until the next tap elsewhere.
        className={`btn-ghost text-xs ${on ? 'bg-bone text-ink hover:bg-bone' : ''}`}
      >
        DELETE AFTER PLAYING: {on ? 'ON' : 'OFF'}
      </button>
      <span className="font-mono text-[11px] text-muted">
        An episode&apos;s download is removed when it plays to the end. Music is never removed.
      </span>
    </div>
  );
}

type Play = ReturnType<typeof useApp.getState>['play'];

/**
 * One section of the library — Podcasts or Music: a heading with the count and
 * size, its own DELETE, what the caller puts under the heading (the Podcasts
 * switch), then the rows, grouped by show as everywhere on this page.
 *
 * **Its DELETE asks first**, the way a `<ShowGroup>`'s does and for its reason:
 * one press removes many files. The answer names the count (`DELETE 9`), so it
 * is never mistaken for the DELETE of a row beside it. It takes this section's
 * FINISHED downloads only, each by key — the call a row's DELETE makes. The
 * "Not finished" list keeps its own controls, and the top DELETE ALL still
 * takes everything. Hidden while the read failed (`canDelete`), as DELETE ALL
 * is: it would take downloads nobody can see.
 *
 * **With words in the search box it lists what they found, all of it, and has no DELETE**: a
 * press there would take the downloads that the search hides. With nothing found it is not drawn.
 *
 * A Saved page's DOWNLOADED list draws its side's section with this too
 * (components/saved-page.tsx), so the two pages group and delete alike.
 */
export function DownloadSectionBlock({
  id,
  title,
  noun,
  rows,
  found,
  words,
  empty,
  covers,
  currentKey,
  onPlay,
  onShow,
  canDelete,
  children,
}: {
  id: 'podcasts' | 'music';
  title: string;
  /** The word in "Delete 9 <noun> downloads". */
  noun: string;
  rows: DownloadRecord[];
  /** `useFoundDownloads(rows, words)`: the entries to draw. */
  found: FoundDownload<DownloadRecord>[];
  words: string;
  /** The line shown when the section has no rows, or null for none. */
  empty: string | null;
  covers: Record<string, string>;
  currentKey: string | null;
  onPlay: Play;
  onShow: (r: DownloadRecord) => void;
  canDelete: boolean;
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const headingId = useId();
  const shown = found.flatMap((f) => (f.item.kind === 'one' ? [f.item.record] : f.item.records));
  const size = fmtBytes(shown.reduce((n, r) => n + (r.sizeBytes || 0), 0));
  const showDelete = canDelete && rows.length > 0 && !words;
  if (words && asking) setAsking(false);
  if (words && shown.length === 0) return null;
  return (
    <section aria-labelledby={headingId} data-dl-section={id} data-dl-count={shown.length} className="space-y-3">
      <div className="flex items-center justify-between gap-3 border-b border-line pb-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <h2 id={headingId} className="font-display text-xl">{title}</h2>
          {rows.length > 0 && (
            // The size is the number read before pressing DELETE: it wraps
            // under the title on a narrow screen rather than being cut.
            <span className="whitespace-nowrap font-mono text-xs text-muted">
              {[`${words ? `${shown.length} of ` : ''}${rows.length} download${rows.length === 1 ? '' : 's'}`, size].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
        {showDelete && (
          <button
            type="button"
            data-dl-section-delete
            onClick={() => setAsking(true)}
            className="btn-ghost flex-shrink-0 text-[11px] sm:text-xs"
            aria-label={`Delete all ${rows.length} ${noun} downloads`}
          >
            DELETE
          </button>
        )}
      </div>
      {showDelete && asking && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="basis-full text-xs text-bone">
            Delete {rows.length} {noun} download{rows.length === 1 ? '' : 's'}{size ? ` (${size})` : ''}? They stream again when you play them.
          </span>
          <button
            type="button"
            data-dl-section-confirm
            className="btn-mini border-bone text-bone"
            onClick={() => {
              setAsking(false);
              // By KEY, each one — the same call a row's DELETE makes.
              void Promise.all(rows.map((r) => downloadManager.remove(r.key)));
            }}
          >
            DELETE {rows.length}
          </button>
          <button type="button" data-dl-section-cancel className="btn-mini" onClick={() => setAsking(false)}>
            CANCEL
          </button>
        </div>
      )}
      {!words && children}
      {rows.length === 0 && empty && <p className="font-mono text-[11px] text-muted">{empty}</p>}
      {found.length > 0 && (
        <DownloadEntries found={found} words={words} covers={covers} currentKey={currentKey} onPlay={onPlay} onShow={onShow} />
      )}
    </section>
  );
}

/** The entries of a section: a row for a download on its own, one that opens for a show. */
export function DownloadEntries({ found, words, covers, currentKey, onPlay, onShow }: {
  found: FoundDownload<DownloadRecord>[];
  words: string;
  covers: Record<string, string>;
  currentKey: string | null;
  onPlay: Play;
  onShow: (r: DownloadRecord) => void;
}) {
  const favorites = useApp((s) => s.favorites);
  return (
    // Two columns from lg:, `items-start` so an opened <ShowGroup> grows
    // alone instead of stretching the card beside it.
    <ul className="space-y-2 lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-3 lg:items-start">
      {found.map(({ item, all, by }) => {
        // Found by the artist, whom the entry does not name: say it, or it reads as a mistake.
        const artist = by === 'artist' ? all.map((r) => downloadArtist(favorites, r)).find(Boolean) : undefined;
        return item.kind === 'one' ? (
          <DownloadRow
            key={item.record.key}
            r={item.record}
            cover={covers[item.record.key]}
            isCurrent={currentKey === item.record.key}
            onPlay={onPlay}
            onShow={onShow}
            artist={artist}
          />
        ) : (
          <ShowGroup
            key={item.id}
            records={item.records}
            all={all}
            foundBySong={by === 'song' ? words : null}
            words={words}
            artist={artist}
            covers={covers}
            currentKey={currentKey}
            onPlay={onPlay}
            onShow={onShow}
          />
        );
      })}
    </ul>
  );
}

/**
 * One download that is not finished. It has no bytes to play yet, so the row is
 * not a play control; it says where the download is, and offers the one thing
 * that fits: CANCEL while it waits or runs, RETRY (from the saved bytes where it
 * can) and DELETE once it failed or waits for a tap.
 *
 * The status is a line of its own under the title, never beside the buttons: a
 * failure's sentence runs to two lines on a phone, and it must not squeeze the
 * title or move the buttons. The saved bytes are a line of their own too: on the
 * show's line they were cut to "4.5 MB of…" at 390 px, and they are what RETRY
 * and CONTINUE keep.
 */
function UnfinishedRow({ row }: { row: PartialRow }) {
  const r = row.record;
  const state = downloadManager.getState(row.key);
  const pct = state.fraction === null ? null : Math.round(state.fraction * 100);
  const saved = canContinue(row) ? savedWords(row.heldBytes, row.total) : null;
  const active = state.status === 'queued' || state.status === 'downloading';
  const failed = state.status === 'error';
  const status =
    state.status === 'downloading' ? (pct === null ? 'Downloading' : `Downloading, ${pct}%`)
      : state.status === 'queued' ? 'Waiting for its turn'
        : state.status === 'paused' ? 'Stopped when the page closed. Press CONTINUE.'
          : failed ? state.error ?? 'Download failed.'
            : 'Not started.';
  return (
    <li data-unfinished={row.key} className="card flex items-center gap-3 p-3 lg:p-4">
      <PodcastCover
        image={r.image}
        artwork={r.feedImage}
        title={r.title}
        seed={r.key}
        className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
        w={160}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm sm:text-base">{r.title}</span>
        {r.feedTitle && (
          <span className="block truncate font-mono text-[11px] sm:text-xs text-muted">{r.feedTitle}</span>
        )}
        {saved && (
          <span data-unfinished-saved className="block font-mono text-[11px] sm:text-xs text-muted">{saved}</span>
        )}
        <span data-unfinished-status className={`block text-[11px] sm:text-xs leading-snug ${failed ? 'text-stop' : 'text-bone/80'}`}>
          {status}
        </span>
      </span>
      <div className="flex flex-shrink-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
        {active ? (
          <button
            type="button"
            onClick={() => void downloadManager.cancel(row.key)}
            className="btn-ghost text-[11px] sm:text-xs"
            aria-label={`Cancel the download of ${r.title}`}
          >
            CANCEL
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => void downloadManager.resume(row.key)}
              className="btn-ghost text-[11px] sm:text-xs"
              aria-label={`${state.status === 'paused' ? 'Continue' : 'Retry'} the download of ${r.title}${saved ? `, ${saved}` : ''}`}
            >
              {state.status === 'paused' ? 'CONTINUE' : 'RETRY'}
            </button>
            <button
              type="button"
              onClick={() => void downloadManager.remove(row.key)}
              className="btn-ghost text-[11px] sm:text-xs"
              aria-label={`Delete the download of ${r.title}`}
            >
              DELETE
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/**
 * One download. On its own it is a card with SHOW and DELETE; inside a
 * `<ShowGroup>` (`nested`) it drops the card, the show's name and SHOW, which
 * the group already carries once — and the title gets that width back.
 */
export function DownloadRow({
  r,
  cover,
  isCurrent,
  onPlay,
  onShow,
  nested = false,
  artist,
}: {
  r: DownloadRecord;
  cover: string | undefined;
  isCurrent: boolean;
  onPlay: Play;
  onShow: (r: DownloadRecord) => void;
  nested?: boolean;
  /** Said on a row that a search found by its artist. */
  artist?: string;
}) {
  return (
    <li
      className={
        nested
          ? `flex flex-wrap items-center gap-x-3 gap-y-2 py-2 pl-2 border-l-2 ${isCurrent ? 'border-bolt' : 'border-transparent'}`
          : `card flex flex-wrap items-center gap-x-3 gap-y-2 p-3 lg:p-4 ${isCurrent ? 'border-bolt/60' : ''}`
      }
    >
      <button
        type="button"
        onClick={() => onPlay(dbRowToEpisode(r), dbRowToPodcast(r))}
        // It wraps at large text, as the album's head below does: beside the buttons the name was gone.
        className="flex min-w-[8.5rem] flex-1 items-center gap-3 text-left"
        aria-label={`Play ${r.title}`}
      >
        {/* THE STORED COVER IS PASSED ALONE, with no `artwork` beside it.
            This is the one surface that has to paint with no connection, so
            nothing on the network stands behind the stored bytes. With no
            download the normal pair is passed — PI's
            `image` and `artwork` often disagree, and the ladder needs both. */}
        <PodcastCover
          image={cover ?? r.image}
          artwork={cover ? undefined : r.feedImage}
          title={r.title}
          seed={r.key}
          className={`${nested ? 'w-10 h-10 sm:w-12 sm:h-12' : 'w-12 h-12 sm:w-14 sm:h-14'} flex-shrink-0`}
          w={160}
        />
        <span className="min-w-0">
          <span className="block truncate text-sm sm:text-base">{r.title}</span>
          <span className="block truncate font-mono text-[11px] sm:text-xs text-muted">
            {[nested ? null : r.feedTitle, fmtBytes(r.sizeBytes), r.duration ? fmt(r.duration) : null, timeAgo(r.createdAt / 1000)]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {artist && <FoundArtist name={artist} />}
          {/* A line of its own: on a phone it pushed the length and the age off the one above. */}
          {r.mainFile && <span className="block font-mono text-[11px] sm:text-xs text-muted">audio only</span>}
        </span>
      </button>
      <div className="ml-auto flex flex-shrink-0 items-center gap-2">
        {!nested && r.feedGuid && (
          <button type="button" onClick={() => onShow(r)} className="btn-ghost text-[11px] sm:text-xs">
            SHOW
          </button>
        )}
        {/* DELETE IS BY KEY, and that is not a detail. A download whose feed
            moved its enclosure URL and which carries no item guid is orphaned —
            nothing can match it to an episode any more — so deleting it from a
            row is the only way those bytes ever come back. Every row inside a
            group keeps its own, for the same reason. */}
        <button
          type="button"
          onClick={() => void downloadManager.remove(r.key)}
          className="btn-ghost text-[11px] sm:text-xs"
          aria-label={`Delete the download of ${r.title}`}
        >
          DELETE
        </button>
      </div>
    </li>
  );
}

/**
 * A show's downloads as one entry: its name, how many, how much, and a press
 * that opens it.
 *
 * **It starts CLOSED**, which is the whole request — fourteen rows reading
 * "Tinderbox" were pushing every other download off a phone screen. The state
 * is not persisted: a group re-closes on the next visit, and the page opens on
 * one line per show every time.
 *
 * **The group's DELETE asks first, in a sentence with the count and the size.**
 * A row's DELETE removes one file and does not ask; this removes a whole album
 * with one press, so it takes the same two-step shape as DOWNLOAD ALBUM on the
 * way in, and CANCEL means the same thing it means there: nothing has happened.
 *
 * **Found by one of its songs, it opens by itself and holds the found songs only** (`foundBySong`),
 * and so does its DELETE, which then says "1 of 14". The reader can close it; other words
 * open it again, and with the box empty it is as it was before.
 *
 * **The border marks the group holding what is playing**, so a closed group
 * still says where the current track is. Inside, the row carries it.
 */
function ShowGroup({
  records,
  all,
  foundBySong,
  words,
  artist,
  covers,
  currentKey,
  onPlay,
  onShow,
}: {
  /** The downloads this entry shows, and the only ones its DELETE takes. */
  records: DownloadRecord[];
  /** Every download of the show. */
  all: DownloadRecord[];
  /** The words that found some of its songs and not the show itself, else null. */
  foundBySong: string | null;
  words: string;
  artist?: string;
  covers: Record<string, string>;
  currentKey: string | null;
  onPlay: Play;
  onShow: (r: DownloadRecord) => void;
}) {
  const [openByHand, setOpenByHand] = useState(false);
  /** The words at which the reader closed what a search had opened. */
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const open = foundBySong === null ? openByHand : closedAt !== foundBySong;
  const [asking, setAsking] = useState(false);
  // Other words or other songs: an open question was about the old ones.
  const about = [words, ...records.map((r) => r.key)].join('\n');
  const [askedAt, setAskedAt] = useState(about);
  if (askedAt !== about) { setAskedAt(about); setAsking(false); }
  const listId = useId();
  const first = all[0];
  const name = downloadGroupName(all);
  const size = fmtBytes(records.reduce((n, r) => n + (r.sizeBytes || 0), 0));
  const some = records.length < all.length;
  const ofAll = some ? `${records.length} of ${all.length}` : `${records.length}`;
  // "found", not "downloaded": five letters more ran under SHOW at 375px.
  const count = `${ofAll} ${some ? 'found' : 'downloaded'}`;
  const holdsCurrent = all.some((r) => r.key === currentKey);
  // The stored cover of any member: an album's tracks share their art, and a
  // group must paint offline exactly as its rows do.
  const cover = all.map((r) => covers[r.key]).find(Boolean);

  return (
    <li className={`card p-3 lg:p-4 ${holdsCurrent ? 'border-bolt/60' : ''}`}>
      {/* It wraps: with large text, or on a 320px phone, SHOW and DELETE take a line of their own.
          On one line the name was gone and the number ran under SHOW. */}
      <div data-group-head className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          onClick={() => (foundBySong === null ? setOpenByHand(!open) : setClosedAt(open ? foundBySong : null))}
          aria-expanded={open}
          aria-controls={listId}
          className="flex min-w-[8.5rem] flex-1 items-center gap-3 text-left"
        >
          <PodcastCover
            image={cover ?? first.feedImage ?? first.image}
            artwork={cover ? undefined : first.image}
            title={name}
            seed={first.feedGuid ?? first.key}
            className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0"
            w={160}
          />
          <span className="min-w-0">
            {/* The disclosure arrow LEADS the name, the way a <details> summary
                draws it. At the end of the line it took a column of its own out
                of ~115px, and the size below was what paid for it. */}
            <span className="flex min-w-0 items-baseline gap-1.5 text-sm sm:text-base">
              <span aria-hidden className="flex-shrink-0 font-mono text-muted">{open ? '▾' : '▸'}</span>
              <span className="truncate">{name}</span>
            </span>
            {/* WRAPS, NOT TRUNCATES — the episode row's rule, for its reason: a
                truncate here ate "17 MB" at 390px, and the size is the number
                someone reads before pressing DELETE on a whole album. */}
            <span className="flex flex-wrap gap-x-2 font-mono text-[11px] sm:text-xs text-muted">
              <span data-group-count>{count}</span>
              {size && <span className="whitespace-nowrap">{size}</span>}
            </span>
            {artist && <FoundArtist name={artist} />}
          </span>
        </button>
        <div className="ml-auto flex flex-shrink-0 items-center gap-2">
          {first.feedGuid && (
            <button type="button" onClick={() => onShow(first)} className="btn-ghost text-[11px] sm:text-xs">
              SHOW
            </button>
          )}
          <button
            type="button"
            onClick={() => setAsking(true)}
            className="btn-ghost text-[11px] sm:text-xs"
            aria-label={some ? `Delete the ${records.length} found of ${all.length} downloads of ${name}` : `Delete all ${records.length} downloads of ${name}`}
          >
            DELETE
          </button>
        </div>
      </div>
      {asking && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="basis-full text-xs text-bone">
            Delete {ofAll} downloads{size ? ` (${size})` : ''}? {records.length === 1 ? 'It streams again when you play it.' : 'They stream again when you play them.'}
          </span>
          <button
            type="button"
            className="btn-mini border-bone text-bone"
            onClick={() => {
              setAsking(false);
              // By KEY, each one — the same call a row's DELETE makes.
              void Promise.all(records.map((r) => downloadManager.remove(r.key)));
            }}
          >
            {/* "DELETE 14", not "DELETE". With the question open, three buttons
                on this screen would otherwise read DELETE — this one, the
                group's own, and the next row's — and the one that removes an
                album is the one that must not be mistaken. */}
            DELETE {records.length}
          </button>
          <button type="button" className="btn-mini" onClick={() => setAsking(false)}>
            CANCEL
          </button>
        </div>
      )}
      {open && (
        <ul id={listId} className="mt-3 border-t border-bone/10 pt-1">
          {records.map((r) => (
            <DownloadRow
              key={r.key}
              r={r}
              cover={covers[r.key]}
              isCurrent={currentKey === r.key}
              onPlay={onPlay}
              onShow={onShow}
              nested
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function FoundArtist({ name }: { name: string }) {
  return <span data-found-artist className="block truncate font-mono text-[11px] sm:text-xs text-muted">by {name}</span>;
}

/**
 * The covers of `rows`, as blob URLs made from the bytes stored with each
 * download, keyed by record key. Shared by `/downloads` and the DOWNLOADED
 * sections of the Saved pages (`components/saved-page.tsx`), which must paint
 * the same art with no network.
 */
export function useDownloadCovers(rows: readonly DownloadRecord[]): Record<string, string> {
  /**
   * Covers rendered from the bytes stored with each download.
   *
   * `/downloads` is the ONE surface that has to paint art with no network —
   * everywhere else a cover goes through `/api/art`, which is a request. The
   * blob URLs are revoked when the set changes and on unmount; a leaked one pins
   * its image for the life of the document.
   *
   * A miss just leaves `<PodcastCover>` to its normal ladder, which is right:
   * with a connection it fetches, and without one it falls through to the
   * generated placeholder rather than a broken image.
   */
  const [covers, setCovers] = useState<Record<string, string>>({});
  const keys = rows.map((r) => r.key).join('\u0000');
  useEffect(() => {
    let cancelled = false;
    const made: string[] = [];
    void Promise.all(
      keys.split('\u0000').filter(Boolean).map(async (k) => {
        const url = await downloadManager.coverUrlFor(k);
        if (url) made.push(url);
        return [k, url] as const;
      }),
    ).then((pairs) => {
      if (cancelled) {
        made.forEach((u) => URL.revokeObjectURL(u));
        return;
      }
      setCovers(Object.fromEntries(pairs.filter((p): p is readonly [string, string] => !!p[1])));
    });
    return () => {
      cancelled = true;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [keys]);
  return covers;
}
