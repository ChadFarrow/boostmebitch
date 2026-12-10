'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Episode } from '@/lib/types';
import { fmtBytes } from '@/lib/format';
import { downloadManager } from '@/lib/downloads/download-manager';
import type { PlaylistSkipped } from '@/lib/downloads/download-rules';
import { useDownloadsVersion } from '@/lib/downloads/use-downloads';
import { NoSpaceLink } from './no-space-link';
import {
  PLAYLIST_READ_FRESH_MS,
  forgetPlaylistRead,
  playlistRead,
  playlistReadsVersion,
  readWholePlaylist,
  subscribePlaylistReads,
} from '@/lib/downloads/playlist-pages';

// Errors are `text-stop`, the theme token: `text-red-400` is about 2.6:1 on the
// light theme's cream (favorites-new-episodes-batch.tsx).

/** Bone, not `.btn-mini`'s muted text: that read as disabled on a real iPhone
 *  (the album shuffle's lesson). 44 px high, as the shuffle and repeat squares
 *  beside it. */
const BUTTON = 'btn-mini h-11 border-bone/60 text-bone';
/**
 * Every state of this control sits on the row of ⤮ SHUFFLE and ↻ REPEAT, to
 * their right, and takes the rest of that row (Chad, 2026-12-10: "Can the
 * download info just be to the right of that since there's empty space"). It
 * goes to a line of its own only when less than 12rem is left, which a 390 px
 * phone does not reach: the two 44 px squares leave about 230 px. Never
 * `basis-full` on this outer box, which forced the line break before.
 */
const ROW = 'flex min-w-[12rem] flex-1 flex-wrap items-center gap-2';

const tracksWord = (n: number) => (n === 1 ? '1 track' : `${n.toLocaleString()} tracks`);

/** "8 tracks are left out: 5 not in Podcast Index, 3 video." — or null. */
function skippedSentence(s: PlaylistSkipped): string | null {
  const parts = [
    s.missing && `${s.missing.toLocaleString()} not in Podcast Index`,
    s.unasked && `${s.unasked.toLocaleString()} could not be looked up`,
    s.video && `${s.video.toLocaleString()} video`,
    s.other && `${s.other.toLocaleString()} live or streamed`,
  ].filter(Boolean);
  const n = s.missing + s.unasked + s.video + s.other;
  if (!n) return null;
  return `${tracksWord(n)} ${n === 1 ? 'is' : 'are'} left out: ${parts.join(', ')}.`;
}

/**
 * DOWNLOAD PLAYLIST: every track of a `musicL` playlist in one decision (Chad,
 * 2026-12-10: "I should be able to download playlist also on boost me bitch").
 *
 * DOWNLOAD ALBUM's guards, unchanged: the count and the size before anything is
 * spent, a first press that only asks, STOP that keeps what finished, and each
 * track through the same `download()` and its gate as its own row's button.
 * Two things are new, because a playlist is not an album:
 *
 * - **It is paged.** The list on screen is often the first 50 rows, so when the
 *   list is not complete the press first READS the rest (`playlist-pages.ts`),
 *   and the question comes when the whole list is known. Until then the button
 *   states the server's track count, and nothing is downloaded.
 * - **Its tracks live in many feeds, and some cannot download.** A row Podcast
 *   Index could not resolve, or a video track, is left out and counted, and the
 *   question says how many (`playlistPlan`).
 *
 * → docs/downloads.md, "Downloading a playlist"
 */
export function PlaylistDownload({
  episodes,
  feedUrl,
  nextOffset,
  total,
}: {
  /** The rows loaded so far, in display order. */
  episodes: Episode[];
  feedUrl: string;
  /** The server's next page; null when the list holds every page. */
  nextOffset: number | null;
  /** Distinct tracks in the whole playlist, as the server counts them. */
  total: number;
}) {
  useDownloadsVersion();
  useSyncExternalStore(subscribePlaylistReads, playlistReadsVersion, () => 0);
  // The listener pressed and waits for the question. Kept while the rest of the
  // list is read, so the question opens by itself when the read ends.
  const [asked, setAsked] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const complete = nextOffset == null;
  // The list on screen loaded its last page while a read ran: the control now
  // uses those rows, so the read only spends requests.
  useEffect(() => {
    if (complete && playlistRead(feedUrl)?.status === 'reading') forgetPlaylistRead(feedUrl);
  }, [complete, feedUrl]);

  // Before the IndexedDB read lands, every track reads as not downloaded — the
  // album control's reason.
  if (!downloadManager.ready()) return null;

  const read = playlistRead(feedUrl);
  // The list on screen when it holds every page (it is the freshest copy), else
  // a finished read of the rest.
  const tracks: Episode[] | null = complete ? episodes : read?.status === 'ready' ? read.tracks : null;
  if ((tracks ? tracks.length : total) < 2) return null;

  const seed = { episodes, nextOffset, total };
  const startRead = () => { setRefused(null); setAsked(true); readWholePlaylist(feedUrl, seed); };
  const cancel = () => { setAsked(false); if (!complete) forgetPlaylistRead(feedUrl); };

  if (!complete && read?.status === 'reading') {
    return (
      <span className={ROW}>
        <span role="status" className="text-xs text-bone tabular-nums">
          Reading the playlist: {read.tracks.length.toLocaleString()} of {tracksWord(read.total)}…
        </span>
        <button type="button" className="btn-mini" onClick={cancel}>CANCEL</button>
      </span>
    );
  }

  if (!complete && read?.status === 'failed') {
    return (
      <span className={ROW}>
        <span role="alert" className="basis-full text-xs text-stop">
          Could not read the whole playlist ({read.tracks.length.toLocaleString()} of {tracksWord(read.total)}). Nothing was downloaded.
        </span>
        <button type="button" className="btn-mini border-bone text-bone" onClick={startRead}>TRY AGAIN</button>
        <button type="button" className="btn-mini" onClick={cancel}>CANCEL</button>
      </span>
    );
  }

  if (!tracks) {
    const label = `Download this playlist, ${tracksWord(total)}. The size is stated before anything downloads.`;
    return (
      <button type="button" className={BUTTON} aria-label={label} title={label} onClick={startRead}>
        <span aria-hidden>↓</span>
        DOWNLOAD PLAYLIST
        <span className="tabular-nums opacity-70">{total.toLocaleString()} {total === 1 ? 'TRACK' : 'TRACKS'}</span>
      </button>
    );
  }

  const plan = downloadManager.planPlaylist(tracks);
  const skipped = skippedSentence(plan.skipped);
  const known = fmtBytes(plan.knownBytes);
  const sizeText = known ? `${known}${plan.unknownSize ? '+' : ''}` : null;

  const failed = tracks
    .map((e) => downloadManager.getEpisodeState(e))
    .filter((s) => s.status === 'error');
  const failure = failed.length > 0 && (
    <p role="alert" className="basis-full text-[11px] leading-tight text-stop">
      {tracksWord(failed.length)} could not download
      {failed[0].error ? `: ${failed[0].error}` : '.'}
      {/* From the typed reason, never the words: the way to make room. */}
      {failed[0].reason === 'no-space' && <> <NoSpaceLink /></>}
    </p>
  );

  if (plan.total === 0) {
    return asked ? (
      <span className={ROW}>
        <span role="status" className="text-xs text-muted">No track of this playlist can download. {skipped}</span>
        <button type="button" className="btn-mini" onClick={() => setAsked(false)}>OK</button>
      </span>
    ) : null;
  }

  if (plan.done === plan.total) {
    return (
      <span className={`${ROW} text-[11px] font-mono uppercase tracking-wider text-muted`}>
        ✓ All {plan.total.toLocaleString()} tracks downloaded
        {skipped && <span className="normal-case tracking-normal font-sans">{skipped}</span>}
      </span>
    );
  }

  if (plan.active > 0) {
    return (
      <span className={ROW}>
        <span aria-live="polite" className="text-[11px] font-mono uppercase tracking-wider text-bone/80 tabular-nums">
          <span aria-hidden className="animate-bolt">↓</span> Playlist: {plan.done.toLocaleString()} of {plan.total.toLocaleString()} downloaded
        </span>
        <button
          type="button"
          className="btn-mini"
          onClick={() => downloadManager.cancelAlbum(tracks)}
          title="Stop downloading this playlist. Tracks already downloaded stay."
        >
          STOP
        </button>
        {failure}
      </span>
    );
  }

  const count = plan.fetch.length;
  const tracksText = tracksWord(count);

  if (asked) {
    return (
      <span className={ROW}>
        <span role="status" className="basis-full text-xs text-bone">
          Download {plan.done > 0 ? `the ${tracksText} not on this device` : tracksText}
          {sizeText ? ` (${sizeText})` : ''}?
          {plan.unknownSize > 0 && (
            <span className="text-muted">
              {' '}{plan.unknownSize === count ? 'Podcast Index gives no size for them.' : `Podcast Index gives no size for ${tracksWord(plan.unknownSize)}.`}
            </span>
          )}
          {skipped && <span className="text-muted"> {skipped}</span>}
          <span className="text-muted"> Keep the app open until it is done.</span>
        </span>
        <button
          type="button"
          className="btn-mini border-bone text-bone"
          onClick={async () => {
            setAsked(false);
            const r = await downloadManager.downloadPlaylist(tracks);
            // The same sentence, numbers and way out as every other refusal
            // for space (`noSpaceMessage`), for the tracks this press fetches.
            if (r === 'no-room') setRefused(await downloadManager.noSpaceText(plan.knownBytes, 'tracks'));
          }}
        >
          DOWNLOAD
        </button>
        <button type="button" className="btn-mini" onClick={() => setAsked(false)}>CANCEL</button>
      </span>
    );
  }

  const label = `Download ${plan.done > 0 ? `the ${tracksText} of this playlist not on this device` : `this playlist, ${tracksText}`}`
    + `${sizeText ? `, ${sizeText}` : ''}`;
  return (
    <span className={ROW}>
      <button
        type="button"
        className={BUTTON}
        aria-label={label}
        title={label}
        onClick={() => {
          // A list read long ago may not be the playlist now: read it again,
          // unless its downloads still run.
          if (!complete && read?.status === 'ready' && Date.now() - read.readAt > PLAYLIST_READ_FRESH_MS) {
            forgetPlaylistRead(feedUrl);
            startRead();
            return;
          }
          setRefused(null);
          setAsked(true);
        }}
      >
        <span aria-hidden>↓</span>
        {plan.done > 0 ? `DOWNLOAD ${count.toLocaleString()} MORE` : 'DOWNLOAD PLAYLIST'}
        {sizeText && <span className="tabular-nums opacity-70">{sizeText}</span>}
      </button>
      {refused && (
        <p role="alert" className="basis-full text-[11px] leading-tight text-stop">{refused} <NoSpaceLink /></p>
      )}
      {failure}
    </span>
  );
}
