'use client';
import { useEffect, useState, type RefObject } from 'react';

/**
 * "There is more below": a fade and a small MORE ▾ at the foot of a box that
 * scrolls, shown only while content sits under its bottom edge.
 *
 * WHY IT EXISTS. A list that scrolls inside a box and happens to end at a row
 * border reads as the whole list. On an iPhone in Brave the sign-in box ended
 * just under "Bunker URI", and "Continue with Google" — the one row for
 * somebody with no key — was below it with nothing to say so (Chad,
 * 2026-12-09: "Does this need to be cut off or can we show all the options?").
 * The account menu had the same shape on a short phone.
 *
 * `<ModalShell>` puts one on every modal card, and a scrolling dropdown adds
 * its own: render `<ScrollCue>` as the LAST child of the scrolling element and
 * pass that element's ref to `useScrollCue`.
 */
export function useScrollCue(ref: RefObject<HTMLElement | null>, active = true): { shown: boolean; bottom: number } {
  const [state, setState] = useState({ shown: false, bottom: 0 });
  // Recomputed on scroll, on a size change of the box or of any direct child,
  // and on any change to the content. The content check is not optional: a
  // box at its max height keeps its own size when a view swaps inside it
  // (the sign-in box's method list and its detail screens), so a
  // ResizeObserver on the box alone would leave the cue in its old state.
  useEffect(() => {
    if (!active) return;
    const box = ref.current;
    if (!box) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const shown = box.scrollHeight - box.clientHeight - box.scrollTop > 8;
        // A box with its own sticky footer (the boost modals' CANCEL / SEND)
        // keeps the cue ABOVE it: drawn over the footer, the fade dimmed the
        // SEND button.
        let bottom = 0;
        for (const child of Array.from(box.children)) {
          if (child.hasAttribute('data-scroll-cue')) continue;
          const st = getComputedStyle(child);
          if (st.position === 'sticky' && st.bottom !== 'auto') bottom = (child as HTMLElement).offsetHeight;
        }
        setState((s) => (s.shown === shown && s.bottom === bottom ? s : { shown, bottom }));
      });
    };
    const sizes = new ResizeObserver(check);
    const watchChildren = () => {
      sizes.disconnect();
      sizes.observe(box);
      for (const child of Array.from(box.children)) sizes.observe(child);
    };
    watchChildren();
    const content = new MutationObserver((records) => {
      if (records.some((r) => r.type === 'childList' && r.target === box)) watchChildren();
      check();
    });
    content.observe(box, { childList: true, subtree: true, characterData: true });
    box.addEventListener('scroll', check, { passive: true });
    check();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      content.disconnect();
      box.removeEventListener('scroll', check);
    };
  }, [ref, active]);
  return state;
}

/**
 * Sticky at the foot of its scrolling parent, and laid over the last 40px of
 * content (`-mt-10`), so it adds no height of its own. It takes no press and is
 * hidden from screen readers: the content is all there for them, and
 * "scroll" is the only thing it says. It is gone at the end of the scroll, so
 * the last row is never under it.
 */
export function ScrollCue({ shown, bottom = 0 }: { shown: boolean; bottom?: number }) {
  return (
    <div
      aria-hidden="true"
      data-scroll-cue={shown ? 'shown' : 'hidden'}
      style={bottom ? { bottom } : undefined}
      className={`pointer-events-none sticky bottom-0 -mt-10 h-10 shrink-0 flex items-end justify-center bg-gradient-to-t from-ink via-ink/85 to-ink/0 transition-opacity duration-150 motion-reduce:transition-none ${shown ? 'opacity-100' : 'opacity-0'}`}
    >
      <span className="pb-1 font-mono text-[11px] uppercase tracking-widest text-muted">more ▾</span>
    </div>
  );
}
