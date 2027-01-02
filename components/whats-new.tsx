'use client';
import { useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { usePathname } from 'next/navigation';
import { storage } from '@/lib/storage';
import { whatsNewDecision, whatsNewSkipsRoute, type WhatsNewEntry } from '@/lib/whats-new';
import { ModalShell } from './modal-shell';

/**
 * The "What's new" note (lib/whats-new.ts holds the entries and the rule).
 * Mounted once in app/layout.tsx, beside <NewCheckOnOpen>, so it can open on
 * any route.
 *
 * It waits before it opens, and it never opens over another dialog: a sign-in
 * return, the first-favorite prompt or a deep link's own modal wins, and the
 * note waits until that closes. It gives up for this load after `GIVE_UP_MS`
 * and asks again on the next load (nothing is stored until it is closed).
 *
 * It stores its id when it CLOSES, on every close path (the button, Escape, a
 * backdrop tap, the Back button — all reach `onClose` through <ModalShell>).
 * A reload while it is open shows it again: it was not read.
 *
 * Docs: docs/ui.md ("The What's new note").
 */

/** How long after the app opens the note waits, so the page paints first. */
const FIRST_LOOK_MS = 1500;
/** How often it looks again while another dialog is open. */
const RETRY_MS = 1000;
/** After this long with another dialog open, it waits for the next load. */
const GIVE_UP_MS = 60_000;

/** Another modal is open. The closed fullscreen player stays in the DOM but
 *  drops `aria-modal`; `:not([data-fullscreen-player])` keeps it out anyway
 *  (docs/claude-reference/ui-conventions.md). */
export function otherDialogOpen(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])') !== null;
}

export function WhatsNew() {
  const pathname = usePathname() ?? '/';
  const skip = whatsNewSkipsRoute(pathname);
  const [entry, setEntry] = useState<WhatsNewEntry | null>(null);

  useEffect(() => {
    if (skip || entry) return;
    const decision = whatsNewDecision(storage.whatsNew.get(), storage.hasPastUse());
    if (decision.kind === 'stamp') {
      storage.whatsNew.set(decision.id);
      return;
    }
    if (decision.kind !== 'show') return;
    const started = Date.now();
    let timer = window.setTimeout(function look() {
      if (otherDialogOpen()) {
        if (Date.now() - started < GIVE_UP_MS) timer = window.setTimeout(look, RETRY_MS);
        return;
      }
      // In the page before this timer ends: the settings question (`site-settings.tsx`) looks the
      // same way on a timer of its own, and two that end together would both see no dialog.
      flushSync(() => setEntry(decision.entry));
    }, FIRST_LOOK_MS);
    return () => window.clearTimeout(timer);
  }, [skip, entry]);

  const close = useCallback(() => {
    if (entry) storage.whatsNew.set(entry.id);
    setEntry(null);
  }, [entry]);

  if (!entry || skip) return null;
  return (
    <ModalShell onClose={close} label={entry.title} className="w-full max-w-sm p-5">
      <div data-whats-new={entry.id}>
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-bolt">What&apos;s new</p>
        <h2 className="font-display text-2xl leading-tight mt-1">{entry.title}</h2>
        <ul className="mt-3 space-y-2 text-base leading-snug text-bone/90">
          {entry.lines.map((line) => (
            <li key={line} className="flex gap-2">
              <span aria-hidden="true" className="text-bolt shrink-0">•</span>
              <span>{line}</span>
            </li>
          ))}
        </ul>
        <button type="button" onClick={close} className="btn-bolt w-full min-h-11 mt-5">
          Got it
        </button>
      </div>
    </ModalShell>
  );
}
