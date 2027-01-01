'use client';
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';

/** A finger that stays longer than this holds the picture (the phone's own menu for it), it does not tap. */
const HELD_MS = 500;
/** A pointer that ends further away than this dragged. */
const MOVED_PX = 10;
/** How long the sign stays after a press, before it fades. */
const SIGN_MS = 700;

/**
 * A press on the big cover does what ▶ / ❚❚ does (Chad, 2027-01-01; docs/ui.md, "A press on the big
 * cover"): the same `togglePlay`, so nothing new starts or pays.
 *
 * - **The picture is the content, so no sign at rest.** A mouse gets the video stage's sign on hover; a
 *   press shows it for a moment, which is all that a phone gets. It is the glyph of the ▶ / ❚❚ button,
 *   so the two never disagree.
 * - **A plain `<div>`, out of the accessibility tree, where a ▶ button is on the same screen**: a second
 *   "Pause" beside it would be a stop that does nothing new. Not a button with `tabIndex={-1}`: a mouse
 *   press would focus that one, and `usePlayerHotkeys` gives every key to a focused button, so the
 *   arrows stopped skipping after a press on the picture.
 * - **`sole`: a Nostr live stream as sound has no ▶ button on this screen.** There it is a real button
 *   with a name, a tab stop and the app's focus ring, and it
 *   keeps its ▶ while it is paused: nothing else on the screen says that a press plays.
 * - **A scroll or a flick of the pager makes no click**, by the browser's own rules. The two tests below
 *   are for what does: a long hold on an iPhone, and a drag that ends on the picture. A press that
 *   closes an open menu only closes it.
 */
export function CoverTap({ isPlaying, onToggle, sole, children }: {
  isPlaying: boolean;
  onToggle: () => void;
  /** No other play button is on this screen. */
  sole: boolean;
  children: ReactNode;
}) {
  const [sign, setSign] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const down = useRef<{ x: number; y: number; at: number; finger: boolean; menu: boolean } | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const onPointerDown = (e: PointerEvent) => {
    down.current = {
      x: e.clientX, y: e.clientY, at: e.timeStamp, finger: e.pointerType !== 'mouse',
      // Looked at here: the `mousedown` that follows closes it before the click.
      menu: !!document.querySelector('[role="menu"]'),
    };
  };
  const onClick = (e: MouseEvent) => {
    const d = down.current;
    down.current = null;
    // `detail` 0 is a key or a screen reader, and has no pointer.
    if (d && e.detail > 0) {
      if (d.menu || Math.hypot(e.clientX - d.x, e.clientY - d.y) > MOVED_PX) return;
      if (d.finger && e.timeStamp - d.at > HELD_MS) return;
    }
    onToggle();
    setSign(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSign(false), SIGN_MS);
  };

  const Box = sole ? 'button' : 'div';
  return (
    <Box
      {...(sole ? { type: 'button' as const, 'aria-label': isPlaying ? 'Pause' : 'Play' } : { 'aria-hidden': true })}
      data-cover-tap
      onPointerDown={onPointerDown}
      onClick={onClick}
      // `touch-manipulation`: two quick taps are play and pause, not a zoom.
      className="group/cover relative block w-full h-full rounded-xl cursor-pointer touch-manipulation [-webkit-tap-highlight-color:transparent]"
    >
      {children}
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <span
          data-cover-sign
          className={`flex items-center justify-center w-16 h-16 rounded-full bg-ink/55 text-bone text-2xl backdrop-blur-sm transition-opacity duration-200 ${
            sign || (sole && !isPlaying) ? 'opacity-100' : 'opacity-0 [@media(hover:hover)]:group-hover/cover:opacity-100'
          }`}
        >
          {isPlaying ? '❚❚' : '▶'}
        </span>
      </span>
    </Box>
  );
}
