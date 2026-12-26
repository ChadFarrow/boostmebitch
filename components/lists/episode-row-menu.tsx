'use client';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { Episode, Podcast } from '@/lib/types';
import { downloadManager } from '@/lib/downloads/download-manager';
import { useAnchoredMenu } from '../use-anchored-menu';
import { FavEpisodeHeart, canFavoriteEpisode, useEpisodeFavorited } from '../fav-heart';
import { SaveToPlaylistButton, SaveToPlaylistSheet, targetFromEpisode, type SaveTarget } from '../community/save-to-playlist';
import { DownloadButton, DownloadMark } from '../download-button';
import { QueueButton, canQueueEpisode, useEpisodeQueued } from '../queue-button';
import { canResume } from '@/lib/resume-position';
import { PlayedButton } from './played-mark';

/**
 * The episode row's `⋯`, at every width — QUEUE, FAV, DOWNLOAD and PLAYED, as the same
 * `.tile`s the episode page's action row draws, in a menu.
 *
 * WHY A MENU. On one line the title column paid for every button: ⚡,
 * DOWNLOAD and ♡ at 44px each left it 108px at 390px ("Episode 459 ..."), and
 * from sm: the words took it to 2px at 640. Only BOOST stays on the row —
 * on desktop too, where the row is the phone's by request (docs/ui.md).
 *
 * THE TILES ARE THE SHARED CONTROLS, not menu items that re-implement them.
 * `<FavEpisodeHeart>` carries the container-is-not-the-parent rule and the
 * favorites sync; `<DownloadButton>` the five states and the error sentence;
 * `<QueueButton>` the cap. A second copy of any of them in menu-item form is
 * exactly where those would drift.
 *
 * IT CLOSES AFTER A PRESS. It used to stay open so the tile's own state change
 * was the confirmation; the row's date line now says every one of them
 * (`<EpisodeRowMarks>`, `<PlayedMark>`), so an open menu only covered the
 * answer. The close is a CAPTURE listener because every tile stops its own
 * click's propagation, and it skips a disabled tile — QUEUE at the cap fires no
 * click and keeps the menu open over the reason. **The close is DEFERRED to a
 * task, never called in place**: React 19 flushes a click's update in a
 * microtask, and on a real tap the stack empties between the capture and
 * bubble listeners — so an immediate close unmounted the tile before its own
 * onClick ran, and every tile closed the menu having done nothing. A microtask
 * is too early for the same reason. A script-dispatched click does not show
 * it (the stack never empties), which is why it passed a jsdom test and
 * failed on the phone. The work a tile starts lives
 * outside it (download manager, store, favorites sync), so unmounting it
 * cancels nothing.
 *
 * ITS CLICKS STOP AT THE MENU. React propagates a synthetic event through a
 * PORTAL to the component that rendered it, so a press on the menu's padding
 * would reach the row's `<li onClick>` and open the episode. The tiles stop
 * their own; the container stops the rest.
 */
export function EpisodeRowMenu({
  episode,
  podcast,
  className = '',
}: {
  episode: Episode;
  podcast?: Podcast | null;
  /** On the trigger. */
  className?: string;
}) {
  const { open, setOpen, close, triggerRef, menuRef, at } = useAnchoredMenu();
  // "+ PLAYLIST"'s sheet outlives the menu, which closes on the press that opens it.
  const [saveTarget, setSaveTarget] = useState<SaveTarget | null>(null);
  // NO TRIGGER WHEN THE MENU WOULD BE EMPTY — a `⋯` that opens onto nothing is
  // a dead control. Asked through each control's own refusal, never a copy of
  // it: an unresolved playlist row has no enclosure, so QUEUE and DOWNLOAD
  // refuse it, while its heart may still render off the remote item's guids.
  if (
    !canQueueEpisode(episode, podcast) &&
    !canFavoriteEpisode(episode, podcast) &&
    !downloadManager.canDownload(episode) &&
    !(podcast && canResume(episode, podcast))
  ) return null;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={(ev) => {
          ev.stopPropagation();
          setOpen((v) => !v);
        }}
        // BOOST's height beside it — 44px below sm:, `.btn-bolt`'s 38px from
        // sm: — and narrower than it, because this is the lesser control.
        className={`hit-44 inline-flex items-center justify-center w-9 min-h-[44px] sm:min-h-[38px] flex-shrink-0 border transition ${
          open ? 'border-bone bg-bone/5 text-bone' : 'border-bone/40 text-bone/70 hover:border-bone hover:text-bone'
        } ${className}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${episode.title}`}
        title="More actions"
      >
        <span aria-hidden className="text-lg leading-none">⋯</span>
      </button>
      {open && at && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${episode.title}`}
          onClick={(ev) => ev.stopPropagation()}
          onClickCapture={(ev) => {
            if ((ev.target as HTMLElement).closest('button:not(:disabled)')) setTimeout(close, 0);
          }}
          // TWO COLUMNS: four tiles in a row leave each ~50px of the 224px
          // inside, and DOWNLOAD's word needs ~53px. 2 × 2 reads as a block.
          className="fixed w-60 max-w-[calc(100vw-1rem)] card bg-ink p-2 z-40 shadow-xl grid grid-cols-2 gap-2"
          style={{ top: at.top, bottom: at.bottom, right: at.right }}
        >
          {/* The episode page's order: QUEUE first, beside what plays. */}
          <QueueButton episode={episode} podcast={podcast} size="tile" />
          <FavEpisodeHeart episode={episode} podcast={podcast} size="tile" />
          <SaveToPlaylistButton target={targetFromEpisode(episode, podcast)} size="tile" onOpen={setSaveTarget} />
          <DownloadButton episode={episode} podcast={podcast} size="tile" />
          <PlayedButton episode={episode} podcast={podcast} />
        </div>,
        document.body,
      )}
      {saveTarget && <SaveToPlaylistSheet target={saveTarget} onClose={() => setSaveTarget(null)} />}
    </>
  );
}

/**
 * What the `⋯` menu hides, said on the row's date line: favorited, queued,
 * downloaded or downloading. Without it a phone showed the state of none of
 * the three until the menu was opened, and a download running for minutes
 * showed its progress nowhere. Each reads the SAME expression as its control.
 * Nothing for an episode in none of those states — a mark on every row would
 * be noise.
 */
export function EpisodeRowMarks({ episode, podcast }: { episode: Episode; podcast?: Podcast | null }) {
  const fav = useEpisodeFavorited(episode);
  const queued = useEpisodeQueued(episode, podcast);
  return (
    <>
      {fav && (
        <span className="text-nostr whitespace-nowrap">
          <span aria-hidden>· ♥</span>
          <span className="sr-only">favorited</span>
        </span>
      )}
      {queued && <span className="text-bone/80 whitespace-nowrap">· in queue</span>}
      <DownloadMark episode={episode} />
    </>
  );
}
