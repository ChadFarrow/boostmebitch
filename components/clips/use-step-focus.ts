import { useEffect, useRef, type MutableRefObject } from 'react';

/**
 * A step that takes the pressed button away leaves the focus on the page's body, so a keyboard
 * or a screen reader starts at the top again. Give the ref to what each step shows: when `step`
 * changes and nothing has the focus, that element gets it. Nothing is taken from a field in use.
 */
export function useStepFocus(step: string): MutableRefObject<HTMLElement | null> {
  const to = useRef<HTMLElement | null>(null);
  const before = useRef(step);
  useEffect(() => {
    if (before.current === step) return;
    before.current = step;
    if (!document.activeElement || document.activeElement === document.body) to.current?.focus({ preventScroll: true });
  }, [step]);
  return to;
}
