'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { rememberListPlace } from './list-place';
import { storage } from './storage';
import type { ShowOrigin } from './use-list-handoff';
import { nextHasPatched } from './view-history';

/** The artist page and the page with every followed artist (Music › Following). */
export const ARTIST_PATH = '/music/artist';
export const ARTISTS_PATH = '/music/artists';

/** An artist's page: named by the artist's own feed address, as `?publisher=` was. */
export function artistHref(feedUrl: string): string {
  return `${ARTIST_PATH}?feed=${encodeURIComponent(feedUrl)}`;
}

/**
 * A step from a Music page to a page UNDER it (Following → all artists → one
 * artist), and the way back.
 *
 * Two things a plain `<Link>` gets wrong:
 *
 * - **Back must step back.** A link to the page behind PUSHES it on top, and
 *   the browser's own Back then reopens the page just left (the zigzag
 *   `stepBackToOrigin` ends on the show pages). So the arriving page stamps its
 *   history entry with the page it came from (`bmbFrom`), and its back control
 *   steps back when the stamp is there. `history.state` survives a reload and a
 *   Back or Forward, so the answer does too.
 * - **A step must work offline without a page load.** The router prefetches one
 *   address; forty artists are forty addresses. A press goes to the bare path,
 *   which is prefetched once, and the arriving page writes its own query in. A
 *   document load instead would stop the music. With no prefetched copy the
 *   router does load the document, at the BARE path, so the step is kept for
 *   the tab (`storage.pageStep`), not only in a module variable: a page opened
 *   offline could then only say "This link names no artist" (`e2e:layout`
 *   section 8).
 *
 * The href stays real, so a new tab, a copied link and a reload work.
 */
const FIELD = 'bmbFrom';
type Step = { url: string; from: ShowOrigin };
/** The same step for a browser that blocks storage: enough while the page lives. */
let inMemory: Step | null = null;

const pathOf = (url: string) => url.split('?')[0];

/** Say where the step that starts now comes from. The page at `url` takes it (`useArrival`). */
export function putStep(url: string, from: ShowOrigin) {
  inMemory = { url, from: { path: from.path, label: from.label } };
  storage.pageStep.put(inMemory);
}

/** A plain press on a link, not one that asks for a new tab or a new window. */
export const plainPress = (e: React.MouseEvent) =>
  !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

function originIn(state: unknown): ShowOrigin | null {
  const o = (state as Record<string, unknown> | null)?.[FIELD] as Partial<ShowOrigin> | undefined;
  return o && typeof o.path === 'string' && /^\/(?![/\\])/.test(o.path) && typeof o.label === 'string'
    ? { path: o.path, label: o.label }
    : null;
}

/** `onClick` for a link to `url`, from the page `from`. `path` is prefetched. */
export function usePageStep(from: ShowOrigin, path: string) {
  const router = useRouter();
  useEffect(() => { router.prefetch(path); }, [router, path]);
  return useCallback((e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    if (!plainPress(e)) return;
    e.preventDefault();
    putStep(url, from);
    rememberListPlace();
    router.push(pathOf(url));
  }, [router, from]);
}

/**
 * The arriving half. `search` is null until the browser has said it (the page
 * is a static shell), then this entry's query. `back` is where the back control
 * goes and its `onClick`.
 */
export function useArrival(fallback: ShowOrigin): {
  search: string | null;
  origin: ShowOrigin;
  onBack: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  /** This entry was reached by a step, so the page of `origin` is right behind it. */
  arrived: boolean;
} {
  const [at, setAt] = useState<{ search: string; from: ShowOrigin | null } | null>(null);
  const router = useRouter();
  const read = useRef(false);
  useLayoutEffect(() => {
    // Once per mount: React's development double effect must not read a
    // consumed step as "none".
    if (read.current) return;
    read.current = true;
    // A step arrives at the bare path. An address with a query is a link, a
    // reload or a Back, and names its own page.
    const kept = storage.pageStep.take() ?? inMemory;
    inMemory = null;
    const step = kept && !window.location.search && pathOf(kept.url) === window.location.pathname ? kept : null;
    if (step) {
      // On a document load Next has not patched `history` yet: its fields are
      // carried by hand (lib/view-history.ts `write`).
      const own = nextHasPatched() ? {} : (window.history.state as object | null);
      window.history.replaceState({ ...own, [FIELD]: step.from }, '', step.url);
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    setAt({ search: window.location.search, from: step?.from ?? originIn(window.history.state) });
  }, []);
  const origin = at?.from ?? fallback;
  // The page behind, ready for a press with no connection.
  useEffect(() => { router.prefetch(origin.path); }, [router, origin.path]);
  const onBack = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!at?.from) return;
    e.preventDefault();
    window.history.back();
  };
  return { search: at?.search ?? null, origin, onBack, arrived: !!at?.from };
}
