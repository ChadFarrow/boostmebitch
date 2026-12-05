'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useOnline } from '@/lib/use-online';
import { useArtistFollows } from '@/lib/use-artist-follows';

/**
 * How long the app waits after it opens, or comes back to the front, before it
 * asks. Longer than both sections' settle windows (1200 ms and 2500 ms), so a
 * cold hydration's run of `favorites` replacements yields ONE check, against
 * the settled library, and the page's own first requests go first.
 */
const OPEN_SETTLE_MS = 3000;

/**
 * THE NEW CHECKS, WHEN THE APP OPENS — not only when New opens.
 *
 * Chad, 2026-12-05: "whenever someone opens the app, can we just check to see
 * what's new and then put a notification there?" The New tab's number
 * (`useNewCounts`) reads what the last pass left on this device, so until now
 * it moved only after a visit to New. This runs the same two passes, word for
 * word (`lib/new-episodes-check.ts`, `lib/new-music-check.ts`), from the
 * layout, so the number is current on every route.
 *
 * NOTHING NEW ABOUT WHAT IS ASKED. Each pass keeps its own throttle (15 min for
 * episodes, 60 min for music, `CHECK_MIN_MS`), its own record of when it last
 * asked, and its own ceilings; a pass that is not due returns without a
 * request. One pass per account runs at a time, whoever asks, so this and an
 * open New page never ask twice: the page watches the pass this started.
 *
 * WHEN IT ASKS: once the library is settled (signed in, after the relay read,
 * as the sections wait), `OPEN_SETTLE_MS` after the app opens, again when the
 * app comes back to the front (`visibilitychange`; a phone app is resumed far
 * more often than it is opened), and when the ask set changes. Episodes first,
 * then music, one after the other: two passes at once on a phone's first
 * seconds would compete with the page for the radio.
 *
 * WHEN IT DOES NOT: the menu's "New count on the tab" switch is off (the check
 * exists only to feed the number; New still checks when it opens); the browser
 * says it is offline (`useOnline`, a weak signal — a captive portal reads as
 * online, and the pass's own failure handling covers that); the page is
 * hidden when the timer fires.
 *
 * The passes are loaded with `import()`, so the layout's first load carries
 * this component and not the two modules.
 */
export function NewCheckOnOpen() {
  const on = useApp((s) => s.newBadge);
  const npub = useApp((s) => s.identity?.npub ?? null);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const favorites = useApp((s) => s.favorites);
  const follows = useArtistFollows(npub);
  const online = useOnline();
  // Bumped when the app comes back to the front: re-arms the timer below.
  const [wake, setWake] = useState(0);

  /** Everything either pass could ask about. `favorites` is replaced on every
   *  heart, so the effect watches this key, not the object. */
  const askKey = useMemo(
    () =>
      [
        ...Object.values(favorites).map((f) => `${f.id}|${f.podcastGuid}|${f.medium ?? ''}|${f.url ?? ''}`),
        ...Object.keys(follows).map((g) => `follow|${g}`),
      ].sort().join(','),
    [favorites, follows],
  );

  // The sections' rule: a signed-in library is not settled until the relay
  // read lands ('idle' counts — every signed-in load passes through it).
  // Signed out, the local cache IS the library.
  const hydrating = !!npub && (favoritesSync === 'idle' || favoritesSync === 'loading');

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') setWake((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  useEffect(() => {
    if (!on || !online || hydrating || !askKey) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      if (cancelled || document.hidden) return;
      try {
        const [episodes, music] = await Promise.all([
          import('@/lib/new-episodes-check'),
          import('@/lib/new-music-check'),
        ]);
        if (cancelled) return;
        await episodes.runNewEpisodesCheck(npub, false);
        if (cancelled) return;
        await music.runNewMusicCheck(npub, false);
      } catch {
        // A chunk that did not load, or a pass that threw: the number stays
        // what the last pass left, and New's own check still runs there.
      }
    }, OPEN_SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [on, online, hydrating, askKey, npub, wake]);

  return null;
}
