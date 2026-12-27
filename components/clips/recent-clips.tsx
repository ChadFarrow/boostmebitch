'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchRecentClips } from '@/lib/community/clip-client';
import type { StoredClip } from '@/lib/community/clip-rules';
import { CLIPS_CHANGED } from './episode-clips';
import { useClipMakers } from './clip-maker';
import { ClipRow } from './clip-row';
import { resolveClipEpisode } from './use-clip-play';
import { useUnblockedClips } from '@/lib/use-blocked';

/**
 * Every public clip, newest first, a page at a time: `/clips` and Podcasts › Clips. ▶ plays a
 * clip in place: the press looks its episode up (one read, at the press, never one per row on
 * load); the rest of the row opens the clip's page. `showEpisode` names the episode too.
 */
export function RecentClips({ showEpisode = false }: { showEpisode?: boolean }) {
  const [clips, setClips] = useState<StoredClip[] | null>(null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Counts first-page reads: a page asked for under an older list must not land on a new one.
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    const read = () => {
      const n = ++seq.current;
      void fetchRecentClips().then((r) => {
        if (!live || n !== seq.current) return;
        setBusy(false);
        setFailed(!r);
        if (r) { setClips(r.clips); setMore(r.more); }
      });
    };
    read();
    window.addEventListener(CLIPS_CHANGED, read);
    return () => { live = false; window.removeEventListener(CLIPS_CHANGED, read); };
  }, []);

  const showMore = async () => {
    const last = clips?.[clips.length - 1];
    if (!last || busy) return;
    const n = seq.current;
    setBusy(true);
    const r = await fetchRecentClips(last.id);
    if (n !== seq.current) return;
    setBusy(false);
    setFailed(!r);
    if (!r) return;
    setClips((held) => {
      const have = new Set((held ?? []).map((c) => c.id));
      return [...(held ?? []), ...r.clips.filter((c) => !have.has(c.id))];
    });
    setMore(r.more);
  };

  // At render, never at the read: SHOW MORE pages from the last clip READ.
  const shown = useUnblockedClips(clips) ?? [];
  const makers = useClipMakers(useMemo(() => (clips ?? []).map((c) => c.ownerPubkey), [clips]));

  if (clips === null) {
    return failed
      ? <p className="text-sm" role="alert">The clips could not be loaded. Check the connection and open this page again.</p>
      : <p className="text-sm text-muted" role="status">Loading clips…</p>;
  }
  if (clips.length === 0) return <p className="text-sm text-muted">No clips yet.</p>;
  return (
    <>
      {shown.length === 0 && <p className="text-sm text-muted" data-clips-all-blocked>The clips here are from people you muted.</p>}
      <ul className="flex flex-col divide-y divide-bone/10">
        {shown.map((c) => (
          <ClipRow key={c.id} clip={c} makers={makers} where="all" showEpisode={showEpisode} resolve={() => resolveClipEpisode(c)} />
        ))}
      </ul>
      {failed && <p className="text-sm mt-3" role="alert">The clips could not be loaded. Check the connection and try again.</p>}
      {more && (
        <button type="button" className="btn-ghost min-h-11 mt-3" disabled={busy} aria-busy={busy} onClick={() => void showMore()} data-clips-more>
          {busy ? 'LOADING…' : 'SHOW MORE'}
        </button>
      )}
    </>
  );
}
