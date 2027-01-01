'use client';

// "You were listening to this on another device. Pick up where you left off?" (alpha only;
// docs/nostr.md, "Now playing on another device"). The question of `lib/now-sync-run.ts`, which
// makes it, drops it and acts on the answer: this file only shows it.
//
// A CARD AND NO WINDOW: it takes no focus and blocks nothing, and ▶ on the player bar under it is
// an answer too. It stands on the bar, whose height is measured, because the bar grows with the
// text. While the full-screen player is open the rest of the page is `inert`, so that player has
// a card of its own (`inPlayer`), under its top bar.

import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { PLACE_SYNC } from '@/lib/beta';
import { currentOffer, keepMine, pickUp, subscribeOffer, type Offer } from '@/lib/now-sync-run';
import { useApp } from '@/lib/store';
import { fmt, timeAgoWords } from '@/lib/format';
import { PodcastCover } from './podcast-cover';

const QUESTION = 'You were listening to this on another device. Pick up where you left off?';
const none = () => null;
/** The last question that was said: the card can move between its two places, and is heard once. */
let said = '';

/** The player bar's height while `on`, 0 with no bar. */
function useBarHeight(on: boolean): number {
  const hasBar = useApp((s) => !!s.current);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const bar = on && hasBar ? document.querySelector<HTMLElement>('[data-mini-player]') : null;
    if (!bar) { setHeight(0); return; }
    const measure = () => setHeight(bar.getBoundingClientRect().height);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(bar);
    return () => seen.disconnect();
  }, [on, hasBar]);
  return height;
}

const placeOf = (o: Offer) => (o.t > 0 ? `at ${fmt(o.t)}` : 'from the start');

export function OtherDeviceCard({ inPlayer = false }: { inPlayer?: boolean }) {
  const offer = useSyncExternalStore(subscribeOffer, currentOffer, none);
  const expanded = useApp((s) => s.playerExpanded);
  const shown = expanded === inPlayer ? offer : null;
  const barHeight = useBarHeight(!!shown && !inPlayer);
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (!shown) { setSpoken(''); return; }
    if (said === shown.note.id) return;
    said = shown.note.id;
    setSpoken(`${QUESTION} ${shown.item.episode.title}, ${shown.item.podcast.title}, ${placeOf(shown)}.`);
  }, [shown]);
  // "12 min ago" goes on while the card waits.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [shown]);

  if (!PLACE_SYNC) return null;
  /** The card goes with its buttons: a person on the keyboard goes on at the player, which can
   *  need this render to be there, or at the tab bar when this device plays nothing. */
  const answer = (act: () => void) => (e: MouseEvent) => {
    act();
    if (e.detail !== 0) return;
    requestAnimationFrame(() => {
      const to = inPlayer ? ['[data-fullscreen-player]'] : ['[data-mini-player] button', 'nav[aria-label="Main"] a'];
      to.map((x) => document.querySelector<HTMLElement>(x)).find(Boolean)?.focus({ preventScroll: true });
    });
  };
  const button = 'min-h-[44px] flex-1 basis-32 px-3';
  return (
    <>
      <p role="status" className="sr-only" data-other-device-said>{spoken}</p>
      {shown && (
        <div
          // Away while a menu is open: the header's own menu is in the page's layer, under this one,
          // and its last rows would lie behind the card. Under the line of a new bookmark (`z-20`).
          className={`pointer-events-none [body:has([role=menu])_&]:invisible ${inPlayer
            ? 'absolute inset-x-0 top-full z-[15] mt-2 px-3'
            : 'fixed inset-x-0 z-30 px-safe [--px-floor:0.75rem] sm:[--px-floor:1rem] pb-2 mx-auto max-w-7xl'}`}
          style={inPlayer ? undefined : { bottom: `calc(var(--dock-b) + ${barHeight}px)`, transform: 'translateY(var(--kb-inset, 0px))' }}
        >
          <section
            aria-label="From your other device"
            // Never over the header, whose height follows the text.
            style={inPlayer ? undefined : { maxHeight: `calc(100dvh - var(--dock-b) - ${barHeight}px - 5rem - env(safe-area-inset-top))` }}
            className={`pointer-events-auto flex flex-col border border-bolt/60 bg-ink p-3 shadow-2xl ${inPlayer
              // On the cover's half: the other one has the play buttons.
              ? 'max-h-[55dvh] sm:max-w-[min(28rem,calc(50vw-1.5rem))]' : 'sm:ml-auto sm:max-w-md'}`}
            data-other-device={shown.note.id}
          >
            {/* With large text this part scrolls, and the buttons stay in sight. */}
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              <p className="text-sm leading-snug">{QUESTION}</p>
              <div className="mt-3 flex items-center gap-3">
                <PodcastCover
                  image={shown.item.episode.image || shown.item.podcast.image}
                  artwork={shown.item.podcast.artwork}
                  title={shown.item.podcast.title}
                  className="w-12 h-12 flex-shrink-0 border border-bone/20 object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-display text-sm leading-tight line-clamp-2 break-words">{shown.item.episode.title}</p>
                  <p className="mt-0.5 text-xs text-muted truncate">{shown.item.podcast.title}</p>
                  <p className="mt-0.5 text-xs text-muted">{placeOf(shown)} · {timeAgoWords(shown.note.at)}</p>
                </div>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 flex-shrink-0">
              <button type="button" className={`btn-bolt ${button}`} onClick={answer(pickUp)} data-pick-up>Pick up</button>
              <button type="button" className={`btn-ghost ${button}`} onClick={answer(keepMine)} data-keep-mine>No thanks</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
