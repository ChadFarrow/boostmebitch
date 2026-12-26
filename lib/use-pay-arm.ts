'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * How long a sheet's pay button stays disarmed after the sheet first paints.
 *
 * THE BUG IT STOPS. A sheet that OPENS PAYABLE — an amount already in the
 * field and a wallet connected — puts a live pay button under the finger that
 * opened it. The saved default amount made the single BOOST sheet one of them
 * (Chad, 2026-12-16: "This wasn't an issue until I added the default amount
 * b/c before you had to enter an amount to be able to send a boost"). Its SEND
 * sits at the bottom right of the card — on a phone, where a track row's
 * BOOST, or the fullscreen player's, can be. One tap opened the sheet and the
 * next tap of the same finger paid (Chad, iPhone, 2026-12-16: "I accidentally
 * clicked boost without filling anything out"). At 390 x 844 the album page's
 * second row BOOST lies inside SEND, and rows scroll, so no footer layout
 * keeps SEND away from every opener. The guard is time, not place, and the
 * default amount stays.
 *
 * EVERY SHEET THAT PAYS uses it (Chad, 2026-12-16: "Like the delay idea"):
 * the single BOOST sheet, BOOST ALL (which opens at 100 sats per track with
 * no saved default at all) and the zap dialog (a note's ⚡, a community
 * playlist's ZAP through `MakerZap`, and a clip maker's ZAP through
 * `ClipZap`) — the only callers of
 * `sendBoost` and `sendZap` in `components/`. A new pay sheet uses it too.
 *
 * WHY 700 MS. A double tap's second touch comes within about 300 ms, and a
 * second tap that "lands as the sheet opens" is the same finger a moment
 * later. Somebody who reads the sheet and decides to pay takes longer than
 * this to find SEND. Counted from the sheet's first frame, not from the tap
 * that opened it: the sheet is a `dynamic()` chunk, and on a slow phone the
 * tap and the sheet can be a second apart.
 *
 * A HIDDEN PAGE DRAWS NO FRAMES. There a frame-only clock leaves SEND
 * disabled until the page shows again, or for good in a page that never does
 * (headless Chrome after a freeze reports `hidden` and runs no rAF at all:
 * e2e:unconfirmed found it). So a sheet that mounts in a page that is not
 * `visible` starts the clock at the mount, and the first frame, when it
 * comes, starts it again. A VISIBLE page never uses the mount time: a main
 * thread blocked between the mount and the first paint would arm SEND before
 * the sheet is on screen, which is the bug this stops.
 */
export const PAY_ARM_MS = 700;

/**
 * `armed` turns true PAY_ARM_MS after the first frame the caller paints in
 * (or after the mount, in a page that is not visible).
 *
 * `active` false holds it disarmed and starts no clock; the clock starts at
 * the first frame after it turns true. For a sheet whose pay button appears
 * LATER than the sheet, so the window counts from the button, not from a sheet
 * that has been open for seconds: BOOST ALL renders BOOST N TRACKS only once
 * the splits are read, and the playlist ZAP opens the zap dialog before the
 * maker's Lightning address is read, its Send appearing when the address does.
 * Until then the pay button renders `disabled`, so a stray tap is dropped by
 * the browser and the button shows it is not ready yet.
 *
 * `payee` names whom the button pays. When it changes, the button is disarmed in
 * the same render and the clock starts again: a podcaster can correct the songs of
 * an episode while the sheet is open (docs/feeds.md, "A late correction"), and a
 * finger on its way to SEND read the old name. A change to "no song" counts too.
 *
 * `allows(event)` is the second check, made where the payment starts. A tap
 * queued behind a busy main thread can be dispatched after the button has
 * re-enabled, so it is judged by WHEN IT HAPPENED (`event.timeStamp`, on the
 * same clock as the frame time) rather than when its handler runs. A
 * timeStamp of 0 or on another clock (an old engine's epoch milliseconds) is
 * far from the frame time and passes: this check may fail open, never shut,
 * because a SEND that never fires is the other way to break a payment.
 */
export function usePayArm(ms: number = PAY_ARM_MS, active: boolean = true, payee: string = ''): {
  armed: boolean;
  allows: (event?: { timeStamp?: number } | null) => boolean;
} {
  const [armedFor, setArmedFor] = useState<string | null>(null);
  const armed = active && armedFor === payee;
  const shownAt = useRef<number | null>(null);

  useEffect(() => {
    shownAt.current = null;
    setArmedFor(null);
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (at: number) => {
      shownAt.current = at;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => setArmedFor(payee), ms);
    };
    // Only a page that is not visible starts from the mount: it draws no
    // frame to start from (see PAY_ARM_MS).
    if (document.visibilityState !== 'visible') start(performance.now());
    // The frame this callback runs in is the first one that shows the sheet:
    // its timestamp is the moment a finger could first see SEND. If it comes
    // after `armed` (the page was hidden), `allows` still holds a press until
    // `ms` after this frame.
    const frame = requestAnimationFrame(start);
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [ms, active, payee]);

  const allows = useCallback((event?: { timeStamp?: number } | null) => {
    if (!armed || shownAt.current === null) return false;
    const at = event?.timeStamp;
    if (typeof at === 'number' && at > 0 && at - shownAt.current < ms) return false;
    return true;
  }, [armed, ms]);

  return { armed, allows };
}
