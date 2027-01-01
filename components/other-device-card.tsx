'use client';

// "You left off at 27:25 on another device. Pick back up?" (alpha only; docs/nostr.md, "Now playing
// on another device"). The offer of `lib/now-sync-run.ts`, which makes it, drops it and acts on the
// answer: this file decides only WHEN it opens, and shows it.
//
// A SMALL DARK WINDOW IN THE MIDDLE, WITH A YELLOW LINE (Chad, 2027-01-01). A card on the player bar
// blended in with the site, and a large yellow pop-up was "a bit large and in your face". It comes
// by itself, some seconds after the app opened, so it must not take a tap or a key that was meant
// for the page:
// - it opens only after `QUIET_MS` with no touch, no key and no wheel, and over no other window;
// - its buttons, Esc and the press beside it answer only after `ARM_MS`, and no button has focus.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PLACE_SYNC } from '@/lib/beta';
import { currentOffer, keepMine, openOffer, pickUp, subscribeOffer } from '@/lib/now-sync-run';
import { isAdminPath } from '@/lib/admin-sections';
import { raisesKeyboard } from '@/lib/keyboard-inset';
import { fmt } from '@/lib/format';
import { ModalShell } from './modal-shell';
import { PodcastCover } from './podcast-cover';

const QUIET_MS = 700;
/** …and with a text field in use: who stops to think goes on typing. The field of the home page has
 *  the focus from the start, so the focus alone says nothing. */
const TYPING_MS = 5000;
const ARM_MS = 600;
const BUSY = ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'keydown', 'wheel'] as const;
const none = () => null;

/** No window is open in which the person does something. The full-screen player is none: the pop-up
 *  opens over it (Chad, 2027-01-01: "it should just be like right in the middle of the screen"). */
const clear = () => document.visibilityState === 'visible'
  && !isAdminPath(location.pathname) && !/^\/settings(\/|$)/.test(location.pathname)
  && !document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player]), [role="menu"], dialog[open]')
  // Text that is not sent: a message in the chat of a live show, which PICK BACK UP would take away.
  && ![...document.querySelectorAll('textarea')].some((x) => x.value.trim());
/** How long the person must have left the page alone. */
const rest = () => (document.activeElement && raisesKeyboard(document.activeElement) ? TYPING_MS : QUIET_MS);

export function OtherDeviceCard() {
  const offer = useSyncExternalStore(subscribeOffer, currentOffer, none);
  const [openId, setOpenId] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const shown = offer && openId === offer.note.id ? offer : null;

  const busyAt = useRef(-Infinity);
  useEffect(() => {
    if (!PLACE_SYNC) return;
    const busy = () => { busyAt.current = performance.now(); };
    for (const type of BUSY) window.addEventListener(type, busy, { capture: true, passive: true });
    return () => { for (const type of BUSY) window.removeEventListener(type, busy, true); };
  }, []);

  useEffect(() => {
    setOpenId(null);
    if (!offer) return;
    const timer = setInterval(() => {
      if (performance.now() - busyAt.current < rest() || !clear()) return;
      clearInterval(timer);
      if (openOffer()) setOpenId(offer.note.id);
    }, 100);
    return () => clearInterval(timer);
  }, [offer]);

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setArmed(true), ARM_MS);
    return () => { clearTimeout(t); setArmed(false); };
  }, [shown]);

  if (!PLACE_SYNC || !shown) return null;
  const { episode, podcast } = shown.item;
  const place = shown.t > 0 ? `Left off at ${fmt(shown.t)} on another device` : 'Played on another device';
  const answer = (act: () => void) => () => { if (armed) act(); };
  return (
    <ModalShell
      onClose={keepMine}
      label={`Pick back up? ${episode.title}, ${podcast.title}. ${place}.`}
      dismissable={armed}
      clearsPlayer={false}
      focusCard
      className="!border-2 !border-bolt w-full max-w-sm p-4 flex flex-col !overflow-hidden shadow-2xl motion-safe:animate-pop"
    >
      <div data-other-device={shown.note.id} data-armed={armed} className="min-h-0 flex flex-col gap-4">
        {/* With large text each row wraps, and on a small phone held upright the art goes (its height
            is 23rem or less), so "Left off at" stays in sight. What is still too long scrolls. */}
        <div className="min-h-0 overflow-y-auto overscroll-contain flex flex-wrap items-center gap-3">
          <PodcastCover
            image={episode.image || podcast.image}
            artwork={podcast.artwork}
            title={podcast.title}
            w={320}
            className="w-[88px] portrait:w-[clamp(0px,calc((100dvh-23rem)*9),88px)] aspect-square overflow-hidden flex-shrink-0 object-cover"
          />
          <div className="min-w-0 flex-[1_1_9rem]">
            <p className="font-display text-lg leading-tight line-clamp-2 break-words">{episode.title}</p>
            <p className="mt-1 text-xs text-muted truncate">{podcast.title}</p>
            <p className="mt-1.5 text-[0.8125rem] leading-snug text-balance">{place}</p>
          </div>
        </div>
        <div className="flex-shrink-0 flex flex-wrap gap-2">
          <button type="button" className="btn-bolt min-h-[44px] flex-auto text-balance" onClick={answer(pickUp)} data-pick-up>Pick back up</button>
          <button type="button" className="btn-ghost min-h-[44px] flex-auto" onClick={answer(keepMine)} data-keep-mine>Cancel</button>
        </div>
      </div>
    </ModalShell>
  );
}
