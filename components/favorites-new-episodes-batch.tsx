'use client';

import { useEffect, useState } from 'react';
import type { Episode } from '@/lib/types';
import { fmtBytes } from '@/lib/format';
import { LISTEN_QUEUE_CAP } from '@/lib/util';
import { useApp } from '@/lib/store';
import { downloadManager } from '@/lib/downloads/download-manager';
import { NoSpaceLink } from '@/components/no-space-link';
import type { BatchLeftWhy, BatchPlan } from '@/lib/downloads/download-rules';
import { useDownloadsVersion } from '@/lib/downloads/use-downloads';
import {
  planNewEpisodesBatch, startNewEpisodesBatch, stopNewEpisodesBatch, useNewEpisodesBatch, viewNewEpisodesBatch,
} from '@/lib/new-episodes-batch';

/**
 * DOWNLOAD + QUEUE ALL — the control at the top of New › Episodes (Favorites ›
 * NEW EPISODES until layout E) (#793). Asked for from the installed Buddy app on Android: *"click a button
 * that would automate the download, add to queue, and remove from list in that
 * order for each episode."*
 *
 * **It is the second bulk download, and it carries the first one's two guards**
 * (docs/downloads.md, Chad's yes on 2026-12-05). Bulk download was left out
 * because it "spends the listener's data without a screen in front of them";
 * DOWNLOAD ALBUM answered that with the total on the control before the press
 * and a question before the spend, and so does this:
 *
 * - **The count and the size are on the button**, from the plan the press
 *   asks again (`planNewEpisodes`, whose cost is `albumPlan`'s). An episode
 *   already on the device costs nothing; a size no feed states shows as `+`.
 * - **The first press spends nothing.** It asks, with the size, and says the
 *   two things that are true of this press and no other: each row LEAVES the
 *   list, and the app must stay open (`lib/new-episodes-batch.ts`, "THE
 *   BACKGROUND").
 *
 * **A stream is queued, not downloaded** (Chad, 2026-12-05, on an HLS video
 * `<item>`: "you can queue it, but you can't download"). With one in the
 * list the button says both counts — `QUEUE ALL 35 · DOWNLOAD 34 · 1.1 GB` —
 * and the line under it says why they differ; a row the press leaves on the
 * list (live, nothing to load, the same file twice) is named there too, so
 * the count never disagrees with the list unexplained.
 *
 * The run lives in `lib/new-episodes-batch.ts`, so this control only renders
 * it — the progress, STOP, and the sentence it ends with.
 *
 * → docs/downloads.md, "Download + queue all (NEW EPISODES)"
 */
export function NewEpisodesBatch({ rows, npub, page = 'podcasts' }: {
  rows: Episode[];
  npub: string | null;
  /** The page this control is on (PR 3b). A run belongs to the page it was
   *  started on, and the music page counts tracks, not episodes. */
  page?: 'podcasts' | 'music';
}) {
  useDownloadsVersion();
  const batch = useNewEpisodesBatch();
  const queueLength = useApp((s) => s.listenQueue.length);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  /** `refused` is a space refusal: it carries the link to the downloads. */
  const [refusedNoSpace, setRefusedNoSpace] = useState(false);
  // A finished run's sentence belongs to this visit: leaving the page forgets
  // it, and a run that ends while no section is on screen keeps none, so it
  // never sits over a list a later check refilled.
  useEffect(() => viewNewEpisodesBatch(), []);

  const mine = batch.owner === npub && (batch.page ?? 'podcasts') === page;
  const running = batch.phase === 'running' && mine;

  // BEFORE HYDRATION every episode reads as not downloaded, so the size would
  // count episodes already on the device and then correct itself — the album
  // control's rule. A failed read is the same claim made for longer.
  if (!downloadManager.ready() || downloadManager.readError()) return null;

  if (running) {
    const current = batch.currentEpisode;
    const dl = current ? downloadManager.getEpisodeState(current) : null;
    const pct = batch.step === 'download' && dl?.fraction != null ? Math.round(dl.fraction * 100) : null;
    const stepText =
      batch.step === 'download'
        ? dl?.status === 'queued' ? 'Waiting for another download' : 'Downloading'
        : batch.step === 'queue' ? 'Adding to the queue'
          : 'Loading';
    return (
      <div data-batch="running" className="card mb-2 p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          {/* `aria-live` so the count and the step are announced as they move.
              The PERCENT is outside it: it changes every few seconds, and a
              screen reader would read each one out. */}
          <div className="min-w-0 text-xs leading-snug">
            <div className="text-bone tabular-nums">
              <span aria-hidden>↓ </span>
              <span aria-live="polite">{Math.min(batch.index + 1, batch.total)} of {batch.total} · {stepText}</span>
              {pct !== null && <span aria-hidden> · {pct}%</span>}
            </div>
            <div className="text-muted truncate">{batch.currentTitle}</div>
            {/* A slow row the run left downloading while it went on. Without
                this line, that row sits on the list under a count that has
                moved past it, and reads as forgotten. */}
            {batch.besideTitle && (
              <div data-batch-beside className="text-muted line-clamp-2 break-words text-balance">Slow host, still downloading: {batch.besideTitle}</div>
            )}
          </div>
          {/* STOP, not CANCEL: the album control's two words. STOP halts a run
              and KEEPS what finished — and never cancels a download the
              listener started with a row's own ↓. */}
          <button type="button" onClick={stopNewEpisodesBatch} className="btn-mini flex-shrink-0 min-h-[32px] border-bone/40 text-bone">
            STOP
          </button>
        </div>
        <div aria-hidden className="h-1 bg-bone/15">
          <div
            className="h-1 bg-bone transition-[width] duration-300"
            style={{ width: `${batch.step === 'queue' ? 100 : pct ?? 0}%` }}
          />
        </div>
        <p className="text-[11px] text-muted">Keep the app open until it is done.</p>
      </div>
    );
  }

  // Against the queue as it is: the press takes the rows the queue has room
  // for, and the count and the size are for those rows only (#800).
  const plan = planNewEpisodesBatch(rows);
  const known = fmtBytes(plan.knownBytes);
  // `+` when some episodes state no size: the spend is larger than the number.
  const sizeText = known ? `${known}${plan.unknownSize ? '+' : ''}` : null;
  const count = plan.rows.length;
  const need = plan.fetch.length;
  // Streams go in the queue with no download, so what ends on the device is
  // the rows less the streams.
  const streams = plan.streams.length;
  const onDevice = count - streams;
  const eps = (n: number) => countWord(n, page);
  const streamWords = streams === 1 ? '1 stream goes' : `${streams} streams go`;
  // The run stops BEFORE the download that would not fit in the queue, so the
  // plan stops there too (`overRoom`), and the rows it leaves are worth a
  // sentence before the press.
  const room = Math.max(0, LISTEN_QUEUE_CAP - queueLength);

  const summary = batch.phase === 'done' && mine ? doneSentence(batch, page) : null;

  const control = count > 0 && (asking ? (
    <div data-batch="ask" className="card mb-2 p-3 flex flex-col gap-2">
      <p className="text-sm text-bone">
        {need === 0
          ? streams > 0
            ? `Add ${eps(count)} to the queue? There is nothing to download.`
            : `Add ${eps(count)} to the queue? ${count === 1 ? 'It is' : 'They are'} already on this device.`
          : need === count
            ? `Download ${eps(count)}${sizeText ? ` (${sizeText})` : ''} and add ${count === 1 ? 'it' : 'them'} to the queue?`
            : `Download ${eps(need)}${sizeText ? ` (${sizeText})` : ''} and add all ${count} to the queue?`}
      </p>
      <p className="text-[11px] leading-snug text-muted">
        {streams > 0 ? `${streamWords} in the queue with nothing to download. ` : ''}
        {(need > 0 || streams > 0) && plan.done > 0 ? `${plan.done} already on this device. ` : ''}
        {plan.unknownSize > 0 ? `${plan.unknownSize === need ? 'The feeds state no size for them' : `${plan.unknownSize} state no size`}. ` : ''}
        {plan.overRoom > 0 ? `The queue has room for ${room} more, so ${plan.overRoom} stay${plan.overRoom === 1 ? 's' : ''} on this list. ` : ''}
        Each one leaves this list when it is in the queue. Keep the app open until it is done.
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className="btn flex-1 text-xs"
          onClick={async () => {
            setAsking(false);
            const r = await startNewEpisodesBatch(npub, rows, page);
            // Every answer but 'started' is said: a press that does nothing and
            // says nothing reads as a broken button.
            if (r === 'no-room') {
              setRefused(await downloadManager.noSpaceText(plan.knownBytes, page === 'music' ? 'tracks' : need > 1 ? 'episodes' : 'episode'));
              setRefusedNoSpace(true);
            } else if (r === 'busy') {
              setRefused('Another DOWNLOAD + QUEUE ALL is still running — wait for it to finish.');
              setRefusedNoSpace(false);
            } else if (r === 'queue-full') {
              setRefused(`The queue is full (${LISTEN_QUEUE_CAP}) — play or remove an episode in Up Next to make room.`);
              setRefusedNoSpace(false);
            } else if (r === 'nothing') {
              setRefused('Nothing here can be downloaded or queued.');
              setRefusedNoSpace(false);
            }
          }}
        >
          {need === 0 ? 'ADD TO QUEUE' : 'DOWNLOAD + QUEUE'}
        </button>
        <button type="button" className="btn-ghost text-xs" onClick={() => setAsking(false)}>
          CANCEL
        </button>
      </div>
    </div>
  ) : (
    <button
      type="button"
      data-batch="button"
      onClick={() => { setRefused(null); setRefusedNoSpace(false); setAsking(true); }}
      // The visible words first (WCAG 2.5.3, label in name), so a voice-control
      // listener who says "download plus queue all" reaches it.
      aria-label={streams > 0
        ? `Queue all ${count}${onDevice > 0 ? `, download ${onDevice}` : ''}${sizeText ? `, ${sizeText}` : ''}`
        : `Download + queue all: ${eps(count)}${sizeText ? `, ${sizeText}` : ''}`}
      className="btn-ghost w-full mb-2 text-xs"
    >
      <span aria-hidden className="text-base leading-none">↓</span>
      {streams > 0 ? (
        <>
          <span>QUEUE ALL {count}</span>
          <span className="tabular-nums opacity-70">
            {onDevice > 0 ? `· DOWNLOAD ${onDevice}` : ''}{sizeText ? ` · ${sizeText}` : ''}
          </span>
        </>
      ) : (
        <>
          <span>DOWNLOAD + QUEUE ALL</span>
          <span className="tabular-nums opacity-70">· {count}{sizeText ? ` · ${sizeText}` : ''}</span>
        </>
      )}
    </button>
  ));

  // Why the button's numbers differ from the list's: the streams it queues
  // without a download, and the rows it leaves (`plan.left`). Under the
  // button, not in the question: it is true before any press.
  const leftLine = leftSentence(plan.left, rows, page);
  const notes = !asking && (leftLine || (control && streams > 0)) && (
    <p data-batch="notes" className="mb-2 -mt-1 text-[11px] leading-snug text-muted">
      {control && streams > 0 ? `${streamWords} in Up Next but ${streams === 1 ? 'does' : 'do'} not download. ` : ''}
      {leftLine}
    </p>
  );

  // Nothing the press could take, because the queue is full: say why there is
  // no button, rather than lose it without a word.
  const full = !control && batch.phase !== 'running' && plan.overRoom > 0 && (
    <p data-batch="full" className="mb-2 text-[11px] leading-snug text-muted">
      The queue is full ({LISTEN_QUEUE_CAP}). Play or remove an episode in Up Next to download + queue these.
    </p>
  );

  if (!summary && !control && !refused && !full && !notes) return null;
  return (
    <div data-batch-wrap>
      {summary && (
        <div data-batch="done" role="status" className="mb-2 text-xs leading-snug">
          <p className="text-bone">{summary.line}{summary.noSpace && <> <NoSpaceLink /></>}</p>
          {/* `text-stop`, not `text-red-400`: the theme token reads on the light
              theme's cream too (red-400 is about 2.6:1 there). */}
          {summary.fail && <p className="text-stop">{summary.fail}</p>}
        </div>
      )}
      {refused && <p role="alert" className="mb-2 text-[11px] leading-tight text-stop">{refused}{refusedNoSpace && <> <NoSpaceLink /></>}</p>}
      {control}
      {notes}
      {full}
    </div>
  );
}

/** "1 episode", "3 episodes" — or tracks, on For you's NEW TRACKS (PR 3b). */
function countWord(n: number, page: 'podcasts' | 'music'): string {
  const noun = page === 'music' ? 'track' : 'episode';
  return n === 1 ? `1 ${noun}` : `${n} ${noun}s`;
}

/** The one sentence a finished run ends with — what moved, and why it stopped. */
function doneSentence(b: ReturnType<typeof useNewEpisodesBatch>, page: 'podcasts' | 'music'): { line: string; fail: string | null; noSpace?: boolean } {
  const moved = countWord(b.moved, page);
  const added = `${moved} added to the queue.`;
  const fail = b.failed.length
    ? `${b.failed.length === 1 ? '1 could not be done and stays' : `${b.failed.length} could not be done and stay`} on the list: ${b.failed[0].message}`
    : null;
  switch (b.stop) {
    case 'stopped': return { line: `Stopped. ${added} The rest stay on the list.`, fail };
    case 'queue-full': return { line: `The queue is full (${LISTEN_QUEUE_CAP}). ${added} The rest stay on the list.`, fail };
    case 'no-room': return { line: `${b.noSpaceText ?? 'No space for the next episode. Remove a download, then retry.'} ${added}`, fail, noSpace: true };
    case 'account': return { line: `Stopped: the account changed. ${added}`, fail };
    default: {
      if (fail) return { line: `✓ ${added}`, fail };
      if (!b.streamed) return { line: `✓ ${moved} downloaded and added to the queue.`, fail: null };
      const files = b.moved - b.streamed;
      const streams = b.streamed === 1 ? '1 stream' : `${b.streamed} streams`;
      return files > 0
        ? { line: `✓ ${moved} added to the queue: ${files} downloaded, ${streams} with nothing to download.`, fail: null }
        : { line: `✓ ${moved} added to the queue. ${b.streamed === 1 ? 'It is a stream' : 'They are streams'}, with nothing to download.`, fail: null };
    }
  }
}

/** The rows DOWNLOAD + QUEUE ALL leaves on the list, said in one sentence: by
 *  title when there is one, by reason when there are more. */
function leftSentence(left: BatchPlan['left'], rows: Episode[], page: 'podcasts' | 'music'): string | null {
  const noun = page === 'music' ? 'track' : 'episode';
  if (!left.length) return null;
  if (left.length === 1) {
    const { index, why } = left[0];
    const reason = why === 'live' ? 'it is live'
      : why === 'same-file' ? `it is the same file as another ${noun} here`
        : 'it cannot be loaded from its feed';
    return `“${rows[index]?.title ?? `One ${noun}`}” stays on this list: ${reason}.`;
  }
  const n = (why: BatchLeftWhy) => left.filter((l) => l.why === why).length;
  const live = n('live');
  const same = n('same-file');
  const none = n('unplayable');
  const parts = [
    live ? `${live} ${live === 1 ? 'is' : 'are'} live` : '',
    none ? `${none} cannot be loaded from ${none === 1 ? 'its feed' : 'their feeds'}` : '',
    same ? `${same} ${same === 1 ? 'is the same file' : 'are the same files'} as another ${noun} here` : '',
  ].filter(Boolean);
  return `${left.length} stay on this list: ${parts.join(', ')}.`;
}
