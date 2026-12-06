'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { useOnline } from '@/lib/use-online';
import { useArtistFollows } from '@/lib/use-artist-follows';
// Static: the barrel is in the layout already (`<AuthControl>`). A dynamic
// `import()` of it here measured +2 kB on every route's first load.
import { favoritesShowsResolved } from '@/lib/nostr';

/**
 * How long the app waits after it opens, comes back to the front, or signs in,
 * before it asks. Longer than both sections' settle windows (1200 ms and
 * 2500 ms), so a run of `favorites` replacements yields ONE check, against the
 * settled library, and the page's own first requests go first.
 *
 * WHILE A SIGNED-IN CYCLE RUNS, it counts from that START, not from the last
 * change to the ask set: the cycle's own changes (the paint, then the resolved
 * shows) are what `favoritesShowsResolved` already waits for, and re-arming on
 * them put a second 3 s after the shows landed (measured on a real 457-entry
 * list, cold: shows at 4.8 s, the check at 7.8 s). With no cycle running, an
 * ask-set change is a heart or an import, and the 3 s count from the last one.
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
 * WHEN IT ASKS: once the library is settled — signed in, after the relay read
 * AND after Podcast Index resolves the SHOWS this device had not cached
 * (`favoritesShowsResolved`; 'ok' comes before that resolution, so the sections'
 * 'idle'/'loading' gate alone let a pass ask about the cached shows only and
 * throttle the rest for 15 minutes), but NOT after the saved tracks resolve:
 * no pass reads a track, and waiting for them held the check until a tap on
 * New ran it (Chad, 2026-12-05) — `OPEN_SETTLE_MS` after the app opens or
 * signs in, again when the app comes back to the front (`visibilitychange`; a
 * phone app is resumed far more often than it is opened), and when the ask set
 * changes (3 s after the last change, but while a signed-in cycle runs only
 * what is left of 3 s since its start: see `OPEN_SETTLE_MS`). Episodes first,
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
  // When the app opened, came back to the front, or changed account: the start
  // `OPEN_SETTLE_MS` counts from while a cycle runs. Set by the effect declared
  // BEFORE the timer's, so the same commit reads the new value; 0 is "not yet",
  // read as now, never as long ago.
  const startedAt = useRef(0);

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
    startedAt.current = Date.now();
  }, [npub, wake]);

  useEffect(() => {
    if (!on || !online || hydrating || !askKey) return;
    let cancelled = false;
    const cycle = npub ? favoritesShowsResolved(npub) : null;
    const delay = cycle
      ? Math.max(0, OPEN_SETTLE_MS - (Date.now() - (startedAt.current || Date.now())))
      : OPEN_SETTLE_MS;
    const t = setTimeout(async () => {
      if (cancelled || document.hidden) return;
      try {
        const [episodes, music] = await Promise.all([
          import('@/lib/new-episodes-check'),
          import('@/lib/new-music-check'),
        ]);
        if (cancelled) return;
        // A hydration still resolving SHOWS widens the library when they land:
        // wait for that half only (never the tracks after it). If it changes
        // `favorites`, the ask key moves, this run is cancelled and the next
        // one asks 3 s later; if it changes nothing, this run asks now. It
        // never rejects, and settles on every way the cycle ends.
        const shows = npub ? favoritesShowsResolved(npub) : null;
        if (shows) {
          await shows;
          if (cancelled || document.hidden) return;
        }
        await episodes.runNewEpisodesCheck(npub, false);
        if (cancelled) return;
        await music.runNewMusicCheck(npub, false);
      } catch {
        // A chunk that did not load, or a pass that threw: the number stays
        // what the last pass left, and New's own check still runs there.
      }
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [on, online, hydrating, askKey, npub, wake]);

  return null;
}
