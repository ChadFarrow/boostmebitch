// "Up Next" — the user-assembled listen queue, the first tab of /listen.
//
// ONE MOUNT: `<ListenPage>`, the route the dock points at. It was also inside
// <FullscreenPlayer> until 2026-09-19 ("I don't think the queue should be on
// the now playing page") and on the home page before the dock tab existed;
// docs/ui.md, "Where the panel lives", has both stories.
//
// `<ListenPage>` says something when the queue is EMPTY, not this list: a list
// under a heading is right to render nothing, and a page somebody navigated to
// is not. Watching the drain — the row you just finished leaving — is this
// tab's job now, and the drained episodes go to HISTORY (the second tab) once
// they were heard for a minute, which is where they can be boosted.

import { useState } from 'react';
import { queueCurrentAt, useApp } from '@/lib/store';
import { LISTEN_QUEUE_CAP, queueNextPlace, queuePlace, queueRowKey, syncPairOf } from '@/lib/util';
import { pairKey } from '@/lib/queue-sync';
import { loadQueueRows } from '@/lib/queue-sync-run';
import { useQueueSyncState } from '@/lib/use-nostr-sync';
import { fmtDuration } from '@/lib/format';
import type { QueueItem } from '@/lib/types';
import { ActionsMenu } from '../actions-menu';
import { PodcastCover } from '../podcast-cover';
import { PlayedMark } from './played-mark';

// A row's own controls. On a phone 44px high and a tenth of the screen wide, 32 to 44px: three
// at 44 leave a title 60px at 320. From sm: the 36px squares.
const CONTROL = 'inline-flex items-center justify-center min-h-[44px] w-[clamp(32px,10vw,44px)] sm:min-h-[36px] sm:w-auto sm:min-w-[36px] text-base text-muted active:bg-bone/10 [@media(hover:hover)]:hover:text-bone disabled:opacity-30 transition';

export function QueueList() {
  const queue = useApp((s) => s.listenQueue);
  const current = useApp((s) => s.current);
  const isPlaying = useApp((s) => s.isPlaying);
  const saved = useApp((s) => s.listenQueueSaved);
  const togglePlay = useApp((s) => s.togglePlay);
  const playFromQueue = useApp((s) => s.playFromQueue);
  const removeFromQueue = useApp((s) => s.removeFromQueue);
  const moveQueueItem = useApp((s) => s.moveQueueItem);
  const queueItemNext = useApp((s) => s.queueItemNext);
  const currentAt = useApp(queueCurrentAt);
  const clearQueue = useApp((s) => s.clearQueue);
  const { state, status } = useQueueSyncState(useApp((s) => s.identity?.npub));
  const [confirmClear, setConfirmClear] = useState(false);

  // No empty state, deliberately: the panel does not render at all when the
  // queue is empty, so it can never make an emptiness claim over data that has
  // not answered. There is nothing to wait for here — the queue is local — but
  // rendering "nothing queued" under a heading is still worse than rendering
  // nothing at all, on either of the two surfaces this mounts on.
  if (!queue.length) return null;

  // Only while the queue is synced: else every row is on this device only.
  const staysHere = (item: QueueItem) => { const p = syncPairOf(item); return state !== 'off' && (!p || status.unknown.has(pairKey(p))); };
  // What plays is first (#1064), so the arrows do not put a row above it.
  const topIsTaken = isPlaying && currentAt === 0;
  const nextWords = currentAt >= 0 ? 'Play next' : 'Move to top';
  const playingAt = current ? queuePlace(queue, current.episode, current.podcast) : -1;

  return (
    // No top rule: `<ListenPage>`'s tab strip draws the line and the count.
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-[11px] uppercase tracking-widest text-muted">
          {queue.length}{queue.length > LISTEN_QUEUE_CAP ? '' : ` of ${LISTEN_QUEUE_CAP}`} · in play order
        </p>
        {/* An inline two-press confirm, the same shape <DownloadsPage>'s DELETE
            ALL uses and for the same reasons: this is the one control here that
            destroys everything, up to fifty items with no undo, and a native
            dialog in the installed PWA is a system sheet over the app. It also
            settles `.btn-mini`, whose own note justifies being under 44px on
            the grounds that these "carry confirmations behind them". */}
        <button
          type="button"
          onClick={() => { if (confirmClear) { clearQueue(); setConfirmClear(false); } else setConfirmClear(true); }}
          onBlur={() => setConfirmClear(false)}
          className={`btn-mini ${confirmClear ? 'border-nostr/60 text-nostr' : ''}`}
          aria-label={!confirmClear ? 'Clear the queue' : state === 'off' ? 'Confirm clearing the queue' : 'Confirm clear on all devices: the queue'}
        >
          {!confirmClear ? 'CLEAR' : state === 'off' ? 'REALLY CLEAR?' : 'CLEAR ON ALL DEVICES?'}
        </button>
      </div>

      {/* A write that did not reach disk holds for the session and is gone on
          the next load, which reads as the app forgetting the queue rather than
          as a full store. Saying so is the same rule the favorites and mutes
          notices follow: a guard that withholds must not do it silently. */}
      {!saved && (
        <p className="text-[11px] text-muted mb-2">
          Held for this session only — device storage is full or blocked.
        </p>
      )}

      {queue.some(staysHere) && (
        <p className="text-[11px] text-muted mb-2">“This device only”: your other devices may not find that show, so it is not synced.</p>
      )}

      {/* Not height-capped: this has ONE mount, the /listen route, so the page
          scrolls — an inner 320px scroll box on a page of its own hid most of
          the queue on desktop. */}
      <ul className="space-y-1 text-sm sm:space-y-0.5">
        {queue.map((item, i) => {
          const active = i === playingAt;
          const pair = syncPairOf(item);
          const stays = staysHere(item);
          const { unresolved } = item.episode;
          const loading = !!unresolved && !!pair && status.loading.has(pairKey(pair));
          const { title } = item.episode;
          const moves = [
            { step: -1, glyph: '↑', word: 'up', off: i === 0 || (i === 1 && topIsTaken) },
            { step: 1, glyph: '↓', word: 'down', off: i === queue.length - 1 || (i === 0 && topIsTaken) },
          ] as const;
          return (
            // The ACTIVE tint is on the <li>, not the tap target: the controls
            // are siblings of that button, so a tint on it stopped short of them.
            // `-mx-2 pr-2` keeps the content where the button's `-mx-2` held it.
            // On a phone with large text the controls WRAP under the words: `basis-[9.5rem]`
            // is what the words need, and beside the controls the title had 0px at 320px and 200%.
            <li key={queueRowKey(item)} className={`flex flex-wrap sm:flex-nowrap items-center gap-x-1 -mx-2 pr-2 transition ${active ? 'bg-bolt/10' : ''}`}>
              {/* The row's tap target is a real <button> and the controls
                  are its SIBLINGS — a button may not contain a button, and a
                  row whose only handler sits on the <li> cannot be reached from
                  a keyboard. */}
              {unresolved ? (
                // Another device queued it, and its feed did not answer here (or does not hold
                // it). The row stays: only the listener takes an episode off the queue.
                <div data-queue-unloaded={loading ? 'loading' : unresolved} className="flex-1 basis-[9.5rem] sm:basis-0 min-w-0 flex flex-wrap sm:flex-nowrap items-center gap-x-2 gap-y-1.5 sm:gap-3 py-1.5 px-2 sm:py-2.5 text-muted">
                  <span className="tabular-nums w-5 flex-shrink-0 text-right sm:w-7 sm:text-base">{i + 1}</span>
                  <span className="w-9 h-9 sm:w-14 sm:h-14 border border-bone/20 flex-shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-3 sm:line-clamp-2 break-words leading-tight sm:font-display sm:text-base">{item.episode.title}</span>
                    <span className="block text-xs sm:text-sm sm:mt-0.5" role="status">{loading ? 'Loading…' : unresolved === 'not-found' ? 'Not found.' : 'Could not load.'}</span>
                    {item.podcast.title && <span className="block truncate text-xs sm:text-sm">{item.podcast.title}</span>}
                  </span>
                  {!loading && (
                    // Under the words on a phone, from the title's left edge (number, cover, two gaps).
                    <button type="button" onClick={() => void loadQueueRows(true)} className="btn-ghost text-[11px] py-1 px-2 min-h-[36px] ml-[4.5rem] basis-[calc(100%-4.5rem)] sm:ml-0 sm:basis-auto sm:min-h-6 flex-shrink-0" aria-label={`Retry loading episode ${i + 1}`}>
                      RETRY
                    </button>
                  )}
                </div>
              ) : (
              <button
                type="button"
                onClick={() => {
                  // The active row TOGGLES: it pauses while playing and resumes
                  // while paused. Re-selecting the current item writes
                  // `isPlaying: true` over `true` and re-runs neither of the
                  // player's effects, so the press would be a silent no-op —
                  // the same trap the album tracklist below documents.
                  if (active) togglePlay();
                  else playFromQueue(i);
                }}
                className={`flex-1 basis-[9.5rem] sm:basis-0 min-w-0 flex items-center gap-2 sm:gap-3 text-left transition py-1.5 px-2 sm:py-2.5 ${
                  active ? 'text-bolt' : 'text-bone/80 hover:bg-bone/5'
                }`}
                // The name says what the press DOES, so it reads the same two
                // facts as the glyph below. It read `active` alone, and a
                // reload leaves the queue head active and PAUSED: a screen
                // reader heard "Pause" on a row whose press starts playback.
                // Found on a Pixel 6, 2026-09-21.
                aria-label={
                  active && isPlaying ? `Pause ${item.episode.title}`
                    : active ? `Resume ${item.episode.title}`
                      : `Play ${item.episode.title}`
                }
              >
                <span className="text-muted tabular-nums w-5 flex-shrink-0 text-right sm:w-7 sm:text-base">
                  {active && isPlaying ? '❚❚' : i + 1}
                </span>
                <PodcastCover
                  image={item.episode.image ?? item.podcast.image}
                  artwork={item.podcast.artwork}
                  title={item.podcast.title}
                  seed={item.podcast.podcastGuid ?? String(item.podcast.id)}
                  className="w-9 h-9 sm:w-14 sm:h-14 border border-bone/20 flex-shrink-0 text-xs"
                />
                <span className="min-w-0 flex-1">
                  {/* TWO LINES, the episode rows' rule (`line-clamp-2 break-words`), and THREE
                      on a phone, where the controls leave 100 to 170px: one
                      line cut "#217 - Lee Cronin - AI Will N…" on a phone, and the
                      title is how you tell which episode to boost or play. No
                      `block` beside the clamp — it overrides the clamp's display. */}
                  <span className="line-clamp-3 sm:line-clamp-2 break-words leading-tight sm:font-display sm:text-base">{item.episode.title}</span>
                  {/* The show, on every row. The queue mixes them, so a title
                      alone does not say what you are about to hear. */}
                  {/* The show truncates and the PLAYED mark does not, or a long
                      show name cuts the mark off on a phone. */}
                  <span className="flex min-w-0 items-baseline gap-1 text-xs text-muted sm:text-sm sm:mt-0.5">
                    <span className="truncate">{item.podcast.title}</span>
                    <span className="hidden sm:inline"><PlayedMark episode={item.episode} podcast={item.podcast} /></span>
                  </span>
                  {/* On a phone the length and the mark have this line, or they take the
                      width that the title and the show need. */}
                  <span data-queue-length className="flex flex-wrap gap-x-1 text-xs text-muted tabular-nums sm:hidden">
                    {item.episode.duration ? <span>{fmtDuration(item.episode.duration)}</span> : null}
                    <PlayedMark episode={item.episode} podcast={item.podcast} bare={!item.episode.duration} />
                  </span>
                  {/* A line of its own: beside the show, a phone cut the show's name away. */}
                  {state !== 'off' && item.via && <span data-queue-via className="block whitespace-normal break-words text-xs text-muted">Added from {item.via}</span>}
                  {stays && <span data-queue-here className="block text-xs text-muted">This device only</span>}
                </span>
                {item.episode.duration ? (
                  <span className="hidden sm:inline text-muted tabular-nums text-sm flex-shrink-0">
                    {fmtDuration(item.episode.duration)}
                  </span>
                ) : null}
              </button>
              )}

              <div className="ml-auto flex items-center flex-shrink-0">
                {/* One press in place of many arrows (#1064). Its words are true in both cases:
                    under the queue's item that is in the player, else at the top. */}
                <button
                  type="button"
                  data-queue-next
                  onClick={() => queueItemNext(i)}
                  disabled={queueNextPlace(i, currentAt) === null}
                  className={`${CONTROL} gap-1.5 sm:text-xs`}
                  aria-label={`${nextWords}: ${title}`}
                  title={nextWords}
                >
                  <svg viewBox="0 0 12 12" className="w-4 h-4 sm:w-3.5 sm:h-3.5" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden>
                    <path d="M1.5 1h9M6 11.5V3.5M3 6.5l3-3 3 3" />
                  </svg>
                  <span className="hidden lg:inline whitespace-nowrap">{nextWords}</span>
                </button>
                {/* The arrows: on the row from sm:, behind the ⋯ on a phone, where four buttons
                    and the length left a title 38px (Chad, 2026-12-26). */}
                {moves.map(({ step, glyph, word, off }) => (
                  <button key={word} type="button" onClick={() => moveQueueItem(i, step)} disabled={off} className={`${CONTROL} hidden sm:inline-flex`} aria-label={`Move ${title} ${word}`}>
                    {glyph}
                  </button>
                ))}
                <ActionsMenu
                  quiet
                  label={`More actions for ${title}`}
                  menuLabel={`Actions for ${title}`}
                  className={`${CONTROL} sm:hidden`}
                  tiles={moves.map(({ step, glyph, word, off }) => (
                    <button key={word} type="button" onClick={() => moveQueueItem(i, step)} disabled={off} className="tile disabled:opacity-30" aria-label={`Move ${title} ${word}`}>
                      <span aria-hidden className="text-base leading-none">{glyph}</span>
                      {word}
                    </button>
                  ))}
                  // The menu stays open for a second step and may cover the row, so it says where the row is.
                  // On the row that plays both tiles are grey, and the row under it has no UP: this says why.
                  rows={() => <p role="status" className="px-1 py-1 text-xs text-muted">Place {i + 1} of {queue.length}{topIsTaken && i < 2 && queue.length > 1 && '. What plays now stays first.'}</p>}
                />
                <button type="button" onClick={() => removeFromQueue(item.episode, item.podcast)} className={CONTROL} aria-label={`Remove ${title} from the queue`}>
                  ✕
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
