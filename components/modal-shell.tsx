'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { aboveKeyboardBox } from '@/lib/keyboard-inset';
import { lockScroll } from '@/lib/scroll-lock';
import { useModalHistory } from './use-modal-history';
import { ScrollCue, useScrollCue } from './scroll-cue';

/**
 * The one overlay every modal in this app renders through.
 *
 * WHY THIS EXISTS AS A COMPONENT. Six modals each hand-rolled the same
 * `portalTarget` state and the same overlay class string, and CLAUDE.md has to
 * spell out the geometry rule (`fixed inset-x-0 top-0 h-[100dvh]` + a card at
 * `max-h-full`) precisely because getting it wrong is easy and the symptom —
 * "the modal is cut off" — doesn't look like a CSS bug. Six copies had already
 * drifted: two z-indexes, two backdrop opacities, two centring idioms, and
 * `pb-28` on four of six. A rule the docs must repeat is a rule that gets
 * broken; a rule with one implementation can't be.
 *
 * WHAT IT OWNS, and why each piece is here rather than in each caller:
 *
 * - **Portal to `document.body`.** `app/layout.tsx` wraps page content in
 *   `relative z-0`, which creates a stacking context — a `fixed` overlay inside
 *   it can never rise above the body-level `<Player>`, whatever its z-index.
 *   The `mounted` gate keeps SSR (and hydration) rendering nothing, and is
 *   true from a later mount's FIRST render — see `useIsClient`.
 *
 * - **Dialog semantics.** `role="dialog"`, `aria-modal`, and a generated id
 *   wired to the title via `aria-labelledby`. The app had **zero** of these:
 *   a screen-reader user was never told a dialog had opened, on any surface,
 *   including the one that sends money.
 *
 * - **Escape.** Three of the six had it; the three that didn't were the boost
 *   modal, boost-all, and the zap dialog — i.e. exactly the payment surfaces.
 *
 * - **Focus trap, initial focus, and restore.** Tab used to walk straight out
 *   of an open modal into the page behind it, and closing left focus on
 *   `<body>` so the next Tab started from the top of the document.
 *
 * - **Scroll lock, refcounted — and it lives in `lib/scroll-lock.ts`, not
 *   here.** Only `<FullscreenPlayer>` locked the body, so the page scrolled
 *   behind every modal on iOS. The refcount matters because these genuinely
 *   stack (a boost modal opens over the fullscreen player): without it the
 *   first one to close restores scrolling while another is still open, and a
 *   naive save/restore of `overflow` would write back the *locked* value the
 *   outer modal had already set. That refcount was still only half the rule —
 *   `<FullscreenPlayer>` kept its OWN lock, outside this count, so the two
 *   could still release over each other. Both go through the shared module
 *   now, which is also where the reason `overflow: hidden` is not a lock on
 *   iOS is written down.
 *
 * - **A history entry while it is open** (`useModalHistory`,
 *   components/use-modal-history.ts). The browser's back button — and
 *   Android's — closes the modal through `onClose`, as Escape does, instead of
 *   stepping the page behind it; any other close steps back off the entry.
 *   With `dismissable={false}` a back press changes nothing. Every caller gets
 *   it, so a caller must not push its own entry for a modal.
 */

// One shared depth. `<Player>` is z-30 and `<FullscreenPlayer>` is z-50, and a
// modal must clear BOTH — `walletOpen` was lifted into the store specifically so
// any surface could open the wallet modal, and at its old z-40 the first
// surface to do so from the fullscreen player would have rendered it
// underneath, invisible.
const OVERLAY_Z = 'z-[60]';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export interface ModalShellProps {
  /** Invoked by Escape and by a backdrop click. */
  onClose: () => void;
  /**
   * Accessible name for the dialog. Rendered nowhere — callers keep their own
   * visible heading — but wired through `aria-labelledby` so assistive tech
   * announces what opened rather than just "dialog".
   */
  label: string;
  /** The card. Sized by the caller; this component owns only the box round it. */
  children: ReactNode;
  /** Extra classes for the card wrapper (width, etc.). */
  className?: string;
  /**
   * Set while a modal is mid-flight on something the user shouldn't be able to
   * walk away from by accident — an in-progress payment. Suppresses Escape and
   * backdrop-click; the × close button (below) stays in charge.
   */
  dismissable?: boolean;
  /**
   * Render the × in the card's top-right corner, calling `onClose`.
   *
   * One button, because six modals each drew their own and two of them had
   * drifted under WCAG 2.5.8's 24×24 floor (an ~11px-wide glyph with no
   * padding). It is a 44x44 box whose right edge is on the content's right
   * edge (`--modal-pad`, default 1.25rem for `p-5`), centred on the first row;
   * the reasons are at the button.
   *
   * **Not gated on `dismissable`.** That flag stops an ACCIDENTAL exit — a
   * stray Escape or backdrop tap mid-payment. The × is a deliberate one, and
   * every modal that had its own kept it live during a send; the running send
   * reports its own results.
   *
   * It is the card's first child, so it is the first stop of Tab. Initial
   * focus lands on it only when the dialog was opened from the keyboard; a
   * pointer or touch open focuses the card, or iOS draws the focus ring round
   * the × on every open (see the initial focus effect and `lastInput`).
   */
  closeButton?: boolean;
  /**
   * Leave room at the bottom for the fixed mini-player bar so a centred card
   * doesn't sit on top of it. Default on; `<SignInModal>` and `<WalletModal>`
   * were the two that had drifted without it.
   *
   * IT IS THE FIRST ROOM A TALL CARD TAKES BACK. The room is a spacer under
   * the card that shrinks before the card does, so a card that fits sits
   * exactly where it did, and a card taller than the screen grows over the
   * dimmed player instead of scrolling. It was fixed padding (`pb-28`), and on
   * an iPhone in Brave the sign-in card stopped 112px above the toolbar with
   * "Continue with Google" cut in half under its edge (Chad, 2026-12-09). The
   * player under the backdrop cannot be pressed anyway: the overlay is
   * `z-[60]` and covers it.
   */
  clearsPlayer?: boolean;
  /**
   * The dialog opened BY ITSELF, with no press: the card takes the focus and no control does, so
   * an Enter or a Space that was meant for the page answers nothing. One Tab reaches the first.
   */
  focusCard?: boolean;
  /**
   * While a phone's keyboard is up, the card has only the part of the screen above it, and
   * scrolls inside itself. For a window whose point is typing: give its
   * buttons a sticky foot, and they stay in reach.
   */
  aboveKeyboard?: boolean;
}

// `false` on the server and while hydrating, `true` from the first render of a
// modal mounted after that. It replaces a `useState(false)` flipped in an
// effect, which kept SSR rendering nothing too but put the portal — and any
// `autoFocus` inside it — one render AFTER the press that opened the modal,
// outside the press's own event. iOS raises the keyboard only for a focus made
// inside that event, so the GIF picker's search box got a caret and no keyboard
// (Chad, 2026-11-21: "yes, open the keyboard on the phone too"). A caller that
// opens with `flushSync` now commits the whole card inside its click handler.
// HOW THE LAST PRESS WAS MADE, from real input events: a keydown says
// keyboard, a pointerdown / touchstart / mousedown says pointer. The initial
// focus effect reads it to tell a keyboard open from a tap.
//
// It used to ask whether the OPENER matched `:focus-visible`, and on an iPhone
// that answer is wrong. A tap focuses no button in Safari, so the "opener" is
// whatever already held focus, and `<FullscreenPlayer>` puts focus on its own
// root by script when it opens (`usePlayerDialog`). iOS matches
// `:focus-visible` on a script focus that follows a tap, so every BOOST tapped
// from the player read as a keyboard open, and the × took focus and its bolt
// ring (Chad, beta, 2026-12-15: "The x is off center", the day after #917).
// Measured in Chrome by holding focus on a `:focus-visible` control and
// tapping BOOST with its `mousedown` default prevented, as Safari does.
//
// Installed when this module loads, in capture phase, so the press that opens
// a modal is recorded before any modal mounts. `null` (no press yet: an open
// from script, such as a sign-in callback) counts as a pointer: focus goes to
// the card, which draws nothing, and one Tab reaches the ×.
let lastInput: 'keyboard' | 'pointer' | null = null;
if (typeof window !== 'undefined') {
  const opts = { capture: true, passive: true } as const;
  window.addEventListener('keydown', () => { lastInput = 'keyboard'; }, opts);
  for (const type of ['pointerdown', 'touchstart', 'mousedown'] as const) {
    window.addEventListener(type, () => { lastInput = 'pointer'; }, opts);
  }
}

const noSubscribe = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

/** `aboveKeyboardBox()`, kept current. Measured a frame late: see rule 4 in lib/keyboard-inset.ts. */
function useAboveKeyboard(active: boolean): { top: number; height: number } | null {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = aboveKeyboardBox();
        setBox((b) => (b?.top === next?.top && b?.height === next?.height ? b : next));
      });
    };
    schedule();
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
    };
  }, [active]);
  // The card is shorter now: what is typed in may have gone under its edge.
  const height = box?.height;
  useEffect(() => {
    if (height) document.activeElement?.scrollIntoView({ block: 'nearest' });
  }, [height]);
  return active ? box : null;
}

export function ModalShell({
  onClose,
  label,
  children,
  className = '',
  dismissable = true,
  clearsPlayer = true,
  closeButton = false,
  focusCard = false,
  aboveKeyboard = false,
}: ModalShellProps) {
  const mounted = useIsClient();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const labelId = useId();
  const keyboardBox = useAboveKeyboard(mounted && aboveKeyboard);
  // Where focus goes back to on close. Read in the FIRST render, before the
  // card commits: an `autoFocus` inside it takes focus during that commit, so
  // an effect would read the card's own control.
  const [returnFocus] = useState<HTMLElement | null>(() =>
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null));

  useEffect(() => {
    if (!mounted) return;
    return lockScroll();
  }, [mounted]);

  useModalHistory(mounted, onClose, dismissable);

  // The "more" cue at the card's foot (components/scroll-cue.tsx): a card
  // that ends exactly at a row border reads as all there is.
  const cue = useScrollCue(cardRef, mounted);

  // Move focus into the dialog once it exists. Prefer the first focusable
  // control; fall back to the card itself (which carries tabIndex={-1}) so
  // focus is at least inside the trap rather than left on the trigger behind it.
  //
  // UNLESS a control inside already holds it. React's `autoFocus` focuses its
  // element while the card commits, BEFORE this effect runs, so moving focus
  // here silently overrode every `autoFocus` in a modal: the GIF picker's
  // search box carried one from the start and the cursor still landed on the
  // picker's own Close button (Chad, 2026-11-21: "so I can start typing in the
  // search right away"). A caller that wants the cursor somewhere says so with
  // `autoFocus`; the first-focusable rule is only the default.
  useEffect(() => {
    if (!mounted) return;
    const card = cardRef.current;
    if (!card) return;
    // NOT ON THE SHELL'S OWN ×, unless the dialog was opened from the
    // keyboard. The × is the card's first child, so the default put focus on
    // it, and iOS Safari paints `:focus-visible` on a script focus that follows
    // a tap (a tap focuses no button, so nothing tells WebKit a pointer was
    // used). Every open of the BOOST sheet on an iPhone drew the bolt ring round
    // the × (Chad, 2026-12-15: "the x in the upper right needs fixed").
    // Headless Chrome does not paint it after a click, which is why no
    // screenshot here ever showed it. The card holds focus instead (it is
    // `tabIndex={-1}` and draws no outline), so Escape and the Tab trap still
    // have focus inside the dialog, and one Tab reaches the ×. A dialog opened
    // by a key press (`lastInput`, above) puts focus on the ×, with its ring.
    const held = document.activeElement;
    if (!(held && held !== card && card.contains(held))) {
      const first = card.querySelector<HTMLElement>(FOCUSABLE);
      const skipX = first?.hasAttribute('data-modal-close') && lastInput !== 'keyboard';
      (first && !skipX && !focusCard ? first : card).focus({ preventScroll: true });
    }
  }, [mounted, focusCard]);

  // Hand focus back when the dialog closes. The "was focus inside us" test is
  // made in a LAYOUT cleanup: React runs it BEFORE it takes the card out, and a
  // passive cleanup AFTER, when the focused control is gone and
  // `document.activeElement` is <body>. The restore sat in a passive cleanup,
  // so the test always failed and nothing was ever restored: after the GIF
  // picker closed, focus sat on <body>, outside the boost modal's key handler,
  // so Escape no longer closed it and Tab walked the page behind
  // (`e2e:gifgrid` 2f, 2026-11-21).
  //
  // The restore itself waits for a microtask, after the whole commit:
  // - StrictMode (dev) runs a mount's effects twice, with a simulated unmount
  //   between, and the card is still there afterwards. Restoring then moved
  //   focus out of a modal that stays open, and the re-run initial-focus
  //   effect put it on the first control, not the `autoFocus` one.
  // - The same commit can still remove `back` after this cleanup runs (a GIF
  //   pick turns the picker's button into its preview).
  useLayoutEffect(() => {
    if (!mounted) return;
    const card = cardRef.current;
    if (!card) return;
    return () => {
      // Restore focus only if it was inside us — if something else had taken
      // it, yanking it back is the more surprising move.
      const active = document.activeElement;
      if (!active || !card.contains(active)) return;
      queueMicrotask(() => {
        if (card.isConnected) return; // not closed: StrictMode's re-run
        // Something focused since (a modal opened in the same press) wins.
        const now = document.activeElement;
        if (now && now !== document.body) return;
        const back = returnFocus;
        if (back && back.isConnected) {
          back.focus({ preventScroll: true });
          if (document.activeElement === back) return;
        }
        // `back` is gone, disabled, or never had focus (Safari does not focus
        // a clicked button): land on the modal under us, if there is one, so
        // its Escape and its Tab trap still have focus to work with.
        const under = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).at(-1);
        under?.focus({ preventScroll: true });
      });
    };
  }, [mounted, returnFocus]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) {
        e.stopPropagation();
        // Handled: a document listener (the fullscreen player's Escape,
        // `usePlayerDialog`) sees `defaultPrevented` and leaves the layer
        // under this one open. stopPropagation stops React's bubbling only.
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const card = cardRef.current;
      if (!card) return;
      const items = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (items.length === 0) {
        // Nothing focusable inside — keep Tab from escaping to the page behind.
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      // The card itself holds focus after a pointer open (see the initial
      // focus effect): Shift+Tab from it would leave the dialog for the page.
      if (e.shiftKey && (document.activeElement === first || document.activeElement === card)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [onClose, dismissable],
  );

  if (!mounted) return null;

  return createPortal(
    // Height is the *dynamic* viewport, never `inset-0`. A fixed inset-0
    // element sizes to iOS Safari's LARGE (toolbar-hidden) viewport, so the box
    // ends up taller than what you can actually see; centring a tall card in it
    // then pushes the card's header off the top of the screen, which reads as
    // "the modal is cut off" with the body visible and the title gone.
    //
    // The BLOCK-axis padding is `max(1rem, env(safe-area-inset-*))`, not the
    // plain `p-4` the inline axis keeps, and that is the same class of bug one
    // step further on. `viewportFit: 'cover'` (app/layout.tsx) means this box
    // starts at the PHYSICAL top of the screen, so 16px of padding put a card
    // that reaches `max-h-full` under the notch / Dynamic Island — its header,
    // which is the part naming what the modal is about. The boost modal is the
    // money surface here, so "which show am I paying" going under the island is
    // not cosmetic.
    //
    // `max()` rather than adding the inset: 1rem is already enough on every
    // device with no inset, and summing would push the card down a further
    // notch's worth on the phones that do have one, for nothing.
    //
    // The bottom follows the same rule. The room `clearsPlayer` keeps for the
    // mini-player is NOT padding: it is the `::after` spacer, a flex item under
    // the card with a shrink factor of 999, so it gives up its height before
    // the card gives up any. Its height is 7rem minus the bottom padding, so
    // a card that fits is centred exactly where the old `pb-28` (7rem) put it,
    // and a tall card spends the spacer first. A pseudo-element, not a child,
    // so a press on it still has the overlay as its target and closes.
    <div
      className={`fixed inset-x-0 top-0 h-[100dvh] ${OVERLAY_Z} bg-ink/85 backdrop-blur-sm flex flex-col items-center justify-center p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] ${clearsPlayer ? "after:content-[''] after:block after:shrink-[999] after:h-[calc(7rem-max(1rem,env(safe-area-inset-bottom)))]" : ''}`}
      // Padding, not a shorter overlay: the page behind stays dimmed while the keyboard moves. The
      // keyboard covers the home bar, so no bottom inset is paid above it.
      style={keyboardBox ? {
        paddingTop: `calc(${keyboardBox.top}px + max(1rem, env(safe-area-inset-top)))`,
        paddingBottom: `calc(100dvh - ${keyboardBox.top + keyboardBox.height}px + 0.5rem)`,
      } : undefined}
      // A backdrop click closes, but only when the press STARTED on the
      // backdrop. Without the target check, dragging to select text inside the
      // card and releasing outside it would close the modal mid-sentence.
      onMouseDown={(e) => {
        if (dismissable && e.target === e.currentTarget) onClose();
      }}
      onKeyDown={onKeyDown}
    >
      {/* Visually hidden but NOT aria-hidden — this is the string
          `aria-labelledby` resolves to, so it has to stay in the accessibility
          tree. The caller renders its own visible heading. */}
      <span id={labelId} className="sr-only">{label}</span>
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        tabIndex={-1}
        // max-h-full, never a vh value: this resolves against the overlay's
        // content box, so it spends exactly what the padding above leaves. A
        // `max-h-[92vh]` is measured against the viewport instead and overflows
        // the box meant to hold it — measured at 390x844, the card ran
        // -14 -> 762 inside a 16 -> 732 padding box.
        // `overscroll-contain`: a swipe that runs past the end of this card
        // otherwise chains outward to the document, and on iOS that drags the
        // whole fixed layer — this overlay included — off the screen. The lock
        // in lib/scroll-lock.ts is what makes that impossible; this stops the
        // gesture from ever reaching the document. Containing at the overlay
        // boundary covers every nested list inside it, because chaining walks
        // outward to the nearest scrollable ancestor and stops here.
        className={`card bg-ink relative max-h-full overflow-y-auto overscroll-contain outline-none ${className}`}
      >
        {closeButton && (
          // ON THE CONTENT'S EDGE, NOT IN THE CARD'S CORNER. The box is 44x44
          // (Apple's tap target); its right edge sits at `--modal-pad` from
          // the card's padding edge, which is where every row of a `p-5` sheet
          // ends, and the glyph is pushed to that edge (`justify-end`), so the
          // × ends where the split rows and the inputs end. Its centre is
          // `--modal-pad` + 13px down: the middle of the first row, a `.stamp`
          // badge (22.5px, 2px down in its line) or a `text-xl` title.
          // At `top-0 right-0` it sat 20px right of the rows and 11px above
          // the badge, jammed into the card's corner (Chad, iPhone, beta,
          // 2026-12-15: "The x is off center").
          //
          // A sheet whose rows sit at another inset says so on the card:
          // `[--modal-pad:1rem]` for `p-4`. `absolute` measures from the
          // padding box, which ends before a `scrollbar-gutter`, so the gutter
          // needs no term here.
          //
          // The focus ring goes round the GLYPH, not the box: round the box it
          // was a 44px square with the × in its right corner. The glyph span
          // carries the global ring's colour, width and 2px offset, with 4px
          // of padding the `-mr-1` gives back, so the ink stays on the edge.
          // It shows for the keyboard only: see the initial focus effect and
          // `lastInput`.
          <button
            type="button"
            onClick={onClose}
            data-modal-close=""
            className="group absolute right-[var(--modal-pad,1.25rem)] top-[calc(var(--modal-pad,1.25rem)-9px)] w-11 h-11 flex items-center justify-end text-muted hover:text-bone text-lg leading-none z-10 focus-visible:outline-none"
            aria-label="Close"
          >
            <span
              aria-hidden
              data-modal-close-glyph=""
              className="px-1 -mr-1 py-0.5 group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-bolt"
            >
              ×
            </span>
          </button>
        )}
        {children}
        <ScrollCue shown={cue.shown} bottom={cue.bottom} />
      </div>
    </div>,
    document.body,
  );
}
