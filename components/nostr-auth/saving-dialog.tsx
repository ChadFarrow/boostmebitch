'use client';

// "Still saving" — asked by sign-out when a save is still on its way
// (`savesPending`, lib/nostr/debounced-publish.ts): a list waiting out its 1.5 s,
// a publish running, or a signature the signer has not given yet. What is in
// flight belongs to the account that is leaving, so the user decides first
// (Chad, 2026-12-04: "maybe give them a warning or something").
//
//   Wait             — starts every waiting save now, and signs out when
//                      nothing is pending any more. A signer that never answers
//                      (an extension that hangs, an Amber or Clave request left
//                      unanswered) would hold this forever, so after SLOW_MS the
//                      card says so, and "Sign out anyway" stays live throughout.
//   Sign out anyway  — signs out now. Nothing is cancelled: a waiting mute
//                      publish still runs, is refused for the account that left,
//                      and stays saved on this device (#785).
//   × / Escape       — no sign-out. The save goes on by itself.
//
// With nothing pending, `check()` answers at once and draws nothing, so the
// ordinary sign-out stays one press.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ModalShell } from '../modal-shell';
import { flushScheduledSaves, savesPending, whenSavesSettled } from '@/lib/nostr/debounced-publish';

const SLOW_MS = 10_000;
const TITLE = 'Still saving';

type Phase = 'ask' | 'waiting' | 'slow';

export function useSavingCheck(): [() => Promise<boolean>, ReactNode] {
  const [phase, setPhase] = useState<Phase | null>(null);
  const resolver = useRef<((go: boolean) => void) | null>(null);

  const finish = useCallback((go: boolean) => {
    resolver.current?.(go);
    resolver.current = null;
    setPhase(null);
  }, []);

  /** `true`: sign out now. `false`: the user chose to stay signed in. */
  const check = useCallback((): Promise<boolean> => {
    if (!savesPending()) return Promise.resolve(true);
    resolver.current?.(false);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setPhase('ask');
    });
  }, []);

  const wait = useCallback(() => {
    const mine = resolver.current;
    if (!mine) return;
    setPhase('waiting');
    flushScheduledSaves();
    void whenSavesSettled().then(() => {
      // Only if this same ask is still open: × or "anyway" may have answered it.
      if (resolver.current === mine) finish(true);
    });
  }, [finish]);

  useEffect(() => {
    if (phase !== 'waiting') return;
    const t = setTimeout(() => setPhase('slow'), SLOW_MS);
    return () => clearTimeout(t);
  }, [phase]);

  const waiting = phase === 'waiting' || phase === 'slow';
  const element = phase ? (
    <ModalShell onClose={() => finish(false)} label={TITLE} closeButton className="w-full max-w-sm p-5">
      <h2 className="font-display text-xl mb-2 pr-6">{TITLE}</h2>
      <div className="text-sm text-bone/80 leading-relaxed space-y-2">
        <p>Your last change is not on your relays yet.</p>
        {waiting && (
          <p role="status">
            {phase === 'slow'
              ? 'Your signer has not answered yet. Check it, or sign out anyway.'
              : 'Saving. You are signed out when it is done.'}
          </p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 mt-5">
        <button type="button" onClick={() => finish(true)} className="btn-ghost">
          Sign out anyway
        </button>
        <button
          type="button"
          // The safe answer holds the focus, so a stray Enter waits rather
          // than leaving a save behind. It stays focusable while it waits
          // (aria-disabled, not disabled), so the focus is not dropped.
          autoFocus
          aria-disabled={waiting}
          onClick={waiting ? undefined : wait}
          className={waiting ? 'btn opacity-60 cursor-default' : 'btn'}
        >
          {waiting ? 'Saving…' : 'Wait'}
        </button>
      </div>
    </ModalShell>
  ) : null;

  return [check, element];
}
