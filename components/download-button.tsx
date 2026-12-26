'use client';
import { useCallback, useState } from 'react';
import type { Episode, Podcast } from '@/lib/types';
import { fmtBytes } from '@/lib/format';
import { downloadManager, type DownloadState } from '@/lib/downloads/download-manager';
import { savedWords } from '@/lib/downloads/download-rules';
import { useDownloadsVersion } from '@/lib/downloads/use-downloads';
import { NoSpaceLink } from '@/components/no-space-link';

/**
 * The download control. One button, six states, on every surface that lists an
 * episode.
 *
 * IT IS DELIBERATELY NOT MERGED INTO THE HEART, and that is a rule rather than a
 * layout choice. A tri-state heart — off / favorited / favorited-and-downloaded —
 * traps the favorite: there is no one-tap unfavorite left, and the control stops
 * working at all offline, when the favorites list cannot be published. They are
 * two independent facts about one episode and they get two controls.
 *
 * SIZES MATCH `<FavHeart>` because they share a cluster: 'sm' is the slim list-row
 * chip whose word collapses below sm:, 'md' matches `.btn-ghost`, 'tile' is the
 * `.tile` grid shape the action rows are built from. 'icon' is a glyph-only
 * square at every width, for the favorites page's new-episodes row.
 *
 * THE WORD DOES NOT CHANGE WITH STATE. Same layout rule as the heart, and the
 * same reason: this control sits in right-aligned clusters, so a word that grows
 * from DOWNLOAD to DOWNLOADING would shove BOOST and the heart sideways every
 * time somebody pressed it. State is carried by the glyph, the colour and the
 * progress fill — none of which changes the box — and the whole meaning is in
 * `aria-label`, which a screen reader announces on every change.
 *
 * A DOWNLOAD THE PAGE LOST comes back on open by itself (PR 4 of #821): as
 * `queued`, its fill at the saved share. In a browser with no Web Locks it is
 * `paused` instead — outlined, its fill standing still at the saved share, the
 * saved percent in the size's slot — and a press continues it. The still fill is
 * the one mark at 'icon' size, which has no size slot: without it a paused row
 * on /new looked like one never pressed. A failure with saved parts names them
 * in the label.
 *
 * → docs/downloads.md
 */

type Size = 'sm' | 'md' | 'tile' | 'icon';

export function DownloadButton({
  episode,
  podcast,
  size = 'sm',
  resolve,
}: {
  episode: Episode;
  podcast?: Podcast | null;
  size?: Size;
  /**
   * For a surface holding Podcast Index's record rather than the feed's: the
   * press loads the real episode first and downloads THAT. The record carries
   * no value block and not the `id` the feed lists it under, and a download
   * keeps the episode it was given — so downloading the record would later
   * play and stream-pay from the wrong one. The state is still read from
   * `episode`: the manager finds the download by its file, else by the item guid
   * (`unfinishedKey`), because the feed can name an audio file that the record does not.
   */
  resolve?: () => Promise<{ episode: Episode; podcast: Podcast } | null>;
}) {
  // The version is a re-render trigger; everything below is read fresh off the
  // manager, which is the source of truth for both memory and disk.
  useDownloadsVersion();

  // `storedKeyFor`, never `keyFor`: this key is what CANCEL and REMOVE act on,
  // and it has to name the same record `getEpisodeState` just read. An episode
  // enriched in place with a new enclosure URL derives a different key from the
  // one its download is filed under, so the two would disagree and ✓ would
  // remove nothing.
  const managed = downloadManager.getEpisodeState(episode);
  const key = downloadManager.storedKeyFor(episode);
  // `resolve`'s own two states. The manager has not heard of the episode yet
  // while the feed loads, and a failed load is not a download failure it could
  // record, so both live here and are shown through the same states.
  const [resolving, setResolving] = useState(false);
  const [resolveFailed, setResolveFailed] = useState(false);
  const state =
    managed.status === 'idle' && resolving ? { ...managed, status: 'queued' as const }
      : managed.status === 'idle' && resolveFailed
        ? { ...managed, status: 'error' as const, error: 'Could not load this episode. Press to try again.' }
        : managed;

  const onClick = useCallback(
    (e: React.MouseEvent) => {
      // Rows that embed this are themselves clickable — they play the episode —
      // so the press must not bubble into one.
      e.stopPropagation();
      e.preventDefault();
      if (!key) return;
      // Shown as queued, but there is nothing in the manager to cancel yet.
      if (resolving) return;
      switch (state.status) {
        case 'queued':
        case 'downloading':
          void downloadManager.cancel(key);
          return;
        case 'downloaded':
          void downloadManager.remove(key);
          return;
        default:
          if (!resolve) {
            void downloadManager.download(episode, podcast);
            return;
          }
          setResolving(true);
          setResolveFailed(false);
          void resolve()
            .catch(() => null)
            .then((real) => {
              if (real) void downloadManager.download(real.episode, real.podcast);
              else setResolveFailed(true);
            })
            .finally(() => setResolving(false));
      }
    },
    [key, state.status, episode, podcast, resolve, resolving],
  );

  // No URL, an HLS manifest, or a live item. `<FavEpisodeHeart>` is under the
  // same rule for a different reason: a control that cannot do its job is worse
  // than an absent one, because pressing it teaches the listener nothing.
  if (!downloadManager.canDownload(episode)) return null;

  // `sizeText`, not `size` — the prop is called `size` and shadowing it here
  // silently turned every `size === 'sm'` test below into a string comparison.
  const stored = key ? downloadManager.recordSize(key) : null;
  const sizeText = fmtBytes(stored ?? downloadManager.sizeHint(episode));
  const saved = state.saved ? savedWords(state.saved.bytes, state.saved.total) : null;
  const { glyph, label, tone } = present(state.status, state.fraction, episode.title, sizeText, saved, downloadManager.takesSound(episode));
  const pct = state.fraction === null ? null : Math.round(state.fraction * 100);

  /**
   * ONE FIXED-WIDTH SLOT holding the size before the press and the percentage
   * during it. Both are about six characters, so reserving the width once means
   * the control never changes size — which is the layout rule <FavHeart>
   * documents, and this is the version of it that still tells the listener how
   * much data they are about to spend. Measured 2026-09-09: Homegrown Hits
   * episodes run 160-190 MB, so "before the press" is not a nicety.
   *
   * Empty when the feed states no size, because both sources routinely say `0`
   * and "0 MB" beside a 160 MB file is worse than silence. A PAUSED download
   * (no Web Locks: it waits for a tap) shows its saved share in the same slot.
   */
  const meta =
    state.status === 'downloading' && pct !== null ? `${pct}%`
      : state.status === 'queued' ? '···'
        : state.status === 'paused' && pct !== null ? `${pct}%`
          : sizeText ?? '';

  // 'icon' sits in a ROW of fixed controls (Favorites › NEW EPISODES), where a
  // message stacked under a 36px button widened the controls column to 22ch and
  // crushed the row's title to "A fee…" on a phone (#795 review). So at 'icon'
  // the wrapper is `contents`: the button and the message become the ROW's own
  // flex items, and the message takes a full line under the row (`basis-full
  // order-last`). The row must be `flex-wrap` for that.
  const icon = size === 'icon';
  return (
    <span className={icon ? 'contents' : 'inline-flex flex-col items-stretch gap-1'}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        // `relative overflow-hidden` is what lets the progress fill live inside
        // the button without being able to change its size.
        className={`relative overflow-hidden ${classesFor(size, tone)}`}
      >
        {/* PROGRESS IS A BACKGROUND, NOT A NUMBER IN THE LABEL. A percentage in
            the text would resize this control ~20 times per download, and it is
            the last item in a right-aligned row. The width is the only thing
            that animates, and width on an absolutely-positioned child moves
            nothing around it. `aria-hidden` because the label already says it. */}
        {pct !== null && (state.status === 'downloading' || state.status === 'queued' || state.status === 'paused') && (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 bg-bone/20 transition-[width] duration-300"
            style={{ width: `${pct}%` }}
          />
        )}
        {/* FIXED-WIDTH GLYPH BOX, for the reason spelled out on <FavHeart>: the
            glyphs are not the same width and none of them is in JetBrains Mono,
            so each falls back per glyph. Without the box, every state change
            resizes the chip. */}
        <span
          className={`relative inline-block w-[0.9em] text-center leading-none ${
            size === 'sm' || size === 'icon' ? 'text-base' : 'text-lg'
          } ${state.status === 'downloading' || state.status === 'queued' ? 'animate-bolt' : ''}`}
        >
          {glyph}
        </span>
        {/* 'sm' collapses to the glyph below sm:. Its one consumer, the
            episode row, shows it from lg: only now — below that DOWNLOAD is a
            'tile' in the row's `⋯` menu, as it is in the fullscreen player's —
            but a list row on a phone has no width for the word, so the collapse
            stays for the next one. The aria-label above carries the full
            meaning, so nothing is lost. */}
        {size === 'icon' ? null : (
          <span className={`relative ${size === 'sm' ? 'hidden sm:inline' : undefined}`}>
            DOWNLOAD
          </span>
        )}
        {/* `.tile` is 52px tall and already stacks a glyph over a word, so the
            third line goes only on the inline sizes; at 'tile' the size stays in
            the accessible name. `tabular-nums` and a reserved width are what
            make "162 MB" and "47%" occupy the same box.
            5.5ch DOES NOT HOLD SIX tracked characters, so on 'sm' and 'md' a
            size wraps to two lines — and on the desktop list chip that second
            line IS its height (26px, no `py`), which is why it stays. */}
        {size !== 'tile' && size !== 'icon' && meta && (
          <span
            aria-hidden
            className={`relative w-[5.5ch] text-right tabular-nums opacity-70 ${size === 'sm' ? 'hidden sm:inline-block' : 'inline-block'}`}
          >
            {meta}
          </span>
        )}
      </button>
      {/* A GUARD THAT WITHHOLDS MUST SAY SO. `title` is not an answer on a
          phone, and a red glyph alone says something went wrong without saying
          what — "no space" and "this host does not allow downloads" need
          different things from the listener. The message wraps under the chip
          rather than inside it, so it cannot resize the control. */}
      {/* RETRY IS A WORD, NOT ONLY THE "!". Chad, 2026-12-05: a download
          stopped with a red message and he found no way to start it again —
          the "!" retries on a press, but nothing on it says so. RETRY runs the
          SAME press as the "!" (`onClick`), so a surface that downloads the
          feed's episode (`resolve`) still does, never Podcast Index's record.
          Every error red here is the `stop` token, never `red-400`: red-400 is
          about 2.6:1 on the light theme's cream, so RETRY and its message read
          as pale pink there (the batch summary above them already used `stop`). */}
      {state.status === 'error' && state.error && (
        <span
          // 'icon' (the NEW EPISODES row): one full line under the row, RETRY at
          // its end. The chip sizes: the 22ch column it always had, with RETRY
          // under the message, so the control's cluster keeps its width.
          className={`flex gap-1.5 text-[11px] leading-tight text-stop ${icon ? 'basis-full order-last items-start justify-end text-right' : 'flex-col items-start max-w-[22ch]'}`}
        >
          <span role="alert">{state.error}{state.reason === 'no-space' && <> <NoSpaceLink /></>}</span>
          <button
            type="button"
            onClick={onClick}
            data-download-retry
            aria-label={saved ? `Retry the download of ${episode.title}, ${saved}` : `Retry the download of ${episode.title}`}
            className="flex-shrink-0 min-h-[24px] min-w-[24px] px-1.5 border border-stop/60 font-mono uppercase tracking-wider text-stop [@media(hover:hover)]:hover:bg-stop/10"
          >
            RETRY
          </button>
        </span>
      )}
    </span>
  );
}

/**
 * The download state as a few words for a line of text, or nothing when there
 * is no download. For a surface that shows the state without the control — the
 * episode row on a phone, where DOWNLOAD is inside its `⋯` menu and a download
 * running for minutes would otherwise show progress nowhere. Reads the manager
 * exactly as the button does, and says nothing about an idle episode: a mark on
 * every row would be noise.
 */
export function DownloadMark({ episode, className = '' }: { episode: Episode; className?: string }) {
  useDownloadsVersion();
  if (!downloadManager.canDownload(episode)) return null;
  const state = downloadManager.getEpisodeState(episode);
  const pct = state.fraction === null ? null : Math.round(state.fraction * 100);
  const text =
    state.status === 'downloaded' ? '✓ downloaded'
      : state.status === 'downloading' ? (pct === null ? '↓ downloading' : `↓ ${pct}%`)
        : state.status === 'queued' ? '↓ waiting'
          : state.status === 'paused' ? (pct === null ? '↓ paused' : `↓ paused at ${pct}%`)
            : state.status === 'error' ? '! download failed'
              : null;
  if (!text) return null;
  return (
    <span className={`whitespace-nowrap tabular-nums ${state.status === 'error' ? 'text-stop' : 'text-bone/80'} ${className}`}>
      · {text}
    </span>
  );
}

type Tone = 'idle' | 'busy' | 'done' | 'error';

function present(
  status: DownloadState['status'],
  fraction: number | null,
  title: string,
  sizeText: string | null,
  /** "104 MB of 222 MB saved", when a press continues from saved parts. */
  saved: string | null,
  /** A video, of which the press saves the audio file. */
  soundOnly: boolean,
): { glyph: string; label: string; tone: Tone } {
  switch (status) {
    case 'paused':
      // A download the page lost, in a browser that starts nothing by itself
      // (no Web Locks): outlined like an idle one, because nothing is moving.
      return {
        glyph: '↓',
        label: saved ? `Continue the download of ${title}, ${saved}` : `Continue the download of ${title}`,
        tone: 'idle',
      };
    case 'queued':
      return { glyph: '⋯', label: `Cancel the queued download of ${title}`, tone: 'busy' };
    case 'downloading': {
      const pct = fraction === null ? null : Math.round(fraction * 100);
      return {
        glyph: '↓',
        // The percentage lives HERE rather than in the visible word, so it is
        // announced without being able to resize anything.
        label: pct === null ? `Downloading ${title}. Press to cancel.` : `Downloading ${title}, ${pct}%. Press to cancel.`,
        tone: 'busy',
      };
    }
    case 'downloaded':
      return { glyph: '✓', label: `Remove the download of ${title}`, tone: 'done' };
    case 'error':
      return {
        glyph: '!',
        // The saved bytes are in the name: a press continues from them.
        label: saved ? `Download of ${title} failed, ${saved}. Press to try again.` : `Download of ${title} failed. Press to try again.`,
        tone: 'error',
      };
    default:
      // The size is in the accessible name at EVERY size, including 'tile'
      // where there is no room to show it — a `title` tooltip is not an answer
      // on a phone, and this is the moment somebody decides to spend 160 MB.
      return {
        glyph: '↓',
        label: sizeText
          ? `Download ${soundOnly ? `the audio of ${title}` : title} to play without a connection. ${sizeText}.`
          : `Download ${title} to play without a connection`,
        tone: 'idle',
      };
  }
}

/**
 * DOWNLOADED IS A FILL, NOT A BRIGHTER BORDER. A bone border over the idle
 * bone/40 one was too faint to read at a glance, so a saved episode looked
 * like one that was not. Inverted rather than a new hue: magenta is the
 * heart's ON colour in the same cluster and yellow means BOOST, so either
 * would say something false — and `bone`/`ink` swap with the theme, so the
 * inversion holds in light mode too. A background changes no box size.
 */
const DONE = 'border-bone bg-bone text-ink [@media(hover:hover)]:hover:border-bone [@media(hover:hover)]:hover:bg-bone/85';

function classesFor(size: Size, tone: Tone): string {
  if (size === 'tile') {
    // `.tile` already carries the idle border and text colour, so only the
    // non-idle states layer anything on — the same construction as <FavHeart>'s
    // tile branch, which is why these two sit level in an action row.
    const tile =
      tone === 'error'
        ? 'border-stop/60 text-stop [@media(hover:hover)]:hover:border-stop [@media(hover:hover)]:hover:bg-stop/10'
        : tone === 'done'
          ? DONE
          : tone === 'busy'
            ? 'border-bone text-bone [@media(hover:hover)]:hover:border-bone [@media(hover:hover)]:hover:bg-bone/10'
            : '';
    return `tile ${tile}`;
  }

  const colour =
    tone === 'error'
      ? 'border-stop/60 text-stop [@media(hover:hover)]:hover:bg-stop/10'
      : tone === 'done'
        ? DONE
        : tone === 'busy'
          ? 'border-bone text-bone [@media(hover:hover)]:hover:bg-bone/10'
          : 'border-bone/40 text-bone/70 [@media(hover:hover)]:hover:border-bone [@media(hover:hover)]:hover:text-bone';

  // Touch target comes from min-h/min-w rather than padding, so the desktop chip
  // stays slim while the mobile one clears WCAG 2.5.8's 24px floor with room to
  // spare — same construction as <FavHeart>'s 'sm'.
  return `inline-flex items-center justify-center font-mono uppercase tracking-wider border transition active:translate-y-px flex-shrink-0 ${
    size === 'md'
      ? 'gap-1.5 px-2.5 py-2 text-sm sm:gap-2 sm:px-4'
      : size === 'icon'
        // The glyph alone in a 36px square, the size of the ✕ it sits beside
        // on the new-episodes row. The size and the meaning are in the label.
        ? 'w-9 h-9 p-0'
        : 'gap-1.5 px-3 text-xs leading-none min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0'
  } ${colour}`;
}
