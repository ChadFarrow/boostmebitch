'use client';
import { useEffect, useMemo } from 'react';
import { lookForLateFix } from '@/lib/late-fix';
import { useApp } from '@/lib/store';
import { epKey, valueNotRead, windowsKey } from '@/lib/util';

/** How often a page that plays looks at the clock. `lookForLateFix` decides whether it is time to ask. */
const LOOK_EVERY_MS = 30_000;

/**
 * When the player looks for a late correction of the item it holds (`lib/late-fix.ts`): once
 * its feed is read, at a play or a pause, while it plays, when the page comes to the front,
 * and when something else changes its windows. Each of these asks only when the last answer is
 * 5 minutes old, so together they cost what the timer alone does.
 */
export function useLateFix(): void {
  const item = useApp((s) => (s.current && !valueNotRead(s.current.episode) ? `${s.current.episode.feedId} ${epKey(s.current.episode)}` : null));
  const windows = useApp((s) => s.current?.episode.valueTimeSplits);
  const key = useMemo(() => windowsKey(windows), [windows]);
  const isPlaying = useApp((s) => s.isPlaying);
  useEffect(() => { if (item) void lookForLateFix(); }, [item, key, isPlaying]);
  useEffect(() => {
    if (!item) return;
    const timer = isPlaying ? setInterval(() => { void lookForLateFix(); }, LOOK_EVERY_MS) : undefined;
    const onShow = () => { if (document.visibilityState === 'visible') void lookForLateFix(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onShow); };
  }, [item, isPlaying]);
}
