'use client';

// "You left off at 27:25 on another device. Pick back up?" (alpha only; docs/nostr.md, "Now playing
// on another device"). The offer of `lib/now-sync-run.ts`, which makes it, drops it and acts on the
// answer: this file decides only WHEN it opens, and shows it.
//
// A POP-UP IN THE MIDDLE, IN FULL YELLOW (Chad, 2027-01-01, of a card on the player bar: "it needs
// to be a little more obvious because it blends in with the site"). It comes by itself, some
// seconds after the app opened, so it must not take a tap or a key that was meant for the page:
// - it opens only after `QUIET_MS` with no touch, no key and no scroll, and over no other window;
// - its buttons, Esc and the press beside it answer only after `ARM_MS`, and no button has focus.

import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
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
const BUSY = ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'keydown', 'wheel', 'scroll'] as const;
const none = () => null;

/** No window is open in which the person does something. The full-screen player is none: the pop-up
 *  opens over it (Chad, 2027-01-01: "it should just be like right in the middle of the screen"). */
const clear = () => document.visibilityState === 'visible'
  && !isAdminPath(location.pathname) && !/^\/settings(\/|$)/.test(location.pathname)
  && !document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player]), [role="menu"], dialog[open]');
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
  /** From the keyboard the focus must go on somewhere: the window gives it back, but when the app
   *  has just opened nothing had it. */
  const answer = (act: () => void) => (e: MouseEvent) => {
    if (!armed) return;
    act();
    if (e.detail !== 0) return;
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      ['[data-mini-player] button', 'nav[aria-label="Main"] a'].map((x) => document.querySelector<HTMLElement>(x)).find(Boolean)?.focus({ preventScroll: true });
    });
  };
  const button = 'w-full px-4 font-mono text-sm uppercase tracking-wider border-2 border-on-bolt transition active:translate-y-px focus-visible:!outline-on-bolt';
  return (
    <ModalShell
      onClose={keepMine}
      label={`Pick back up? ${episode.title}, ${podcast.title}. ${place}.`}
      dismissable={armed}
      clearsPlayer={false}
      focusCard
      className="!bg-bolt !border-bolt text-on-bolt w-full max-w-xs [@media(max-height:479px)]:max-w-lg p-5 flex flex-col !overflow-hidden shadow-2xl motion-safe:animate-pop"
    >
      <div data-other-device={shown.note.id} data-armed={armed} className="min-h-0 flex flex-col gap-4">
        {/* With large text this part scrolls, and the buttons stay in sight. */}
        <div className="min-h-0 overflow-y-auto overscroll-contain text-center [@media(max-height:479px)]:flex [@media(max-height:479px)]:items-center [@media(max-height:479px)]:gap-4 [@media(max-height:479px)]:text-left">
          <PodcastCover
            image={episode.image || podcast.image}
            artwork={podcast.artwork}
            title={podcast.title}
            w={640}
            className="aspect-square w-[min(100%,38dvh)] flex-shrink-0 mx-auto [@media(max-height:479px)]:mx-0 border-2 border-on-bolt object-cover"
          />
          <div className="min-w-0 mt-4 [@media(max-height:479px)]:mt-0">
            <p className="font-display text-xl leading-tight line-clamp-2 break-words">{episode.title}</p>
            <p className="mt-1 text-sm truncate">{podcast.title}</p>
            <p className="mt-2 text-[13px] font-bold text-balance">{place}</p>
          </div>
        </div>
        <div className="flex-shrink-0 flex flex-col gap-2 [@media(max-height:479px)]:flex-row">
          <button type="button" className={`${button} min-h-[52px] bg-on-bolt text-[rgb(var(--bolt))] font-bold`} onClick={answer(pickUp)} data-pick-up>Pick back up</button>
          <button type="button" className={`${button} min-h-[44px]`} onClick={answer(keepMine)} data-keep-mine>Cancel</button>
        </div>
      </div>
    </ModalShell>
  );
}
