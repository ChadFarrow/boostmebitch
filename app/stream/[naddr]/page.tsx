'use client';
import { useEffect, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { nip19 } from 'nostr-tools';
import {
  fetchLiveStreamByAddr,
  resolveStreamV4VRetrying,
  streamToEpisode,
  streamToPodcast,
  fetchProfile,
  streamIdOf,
} from '@/lib/nostr';
import { streamHostPubkey } from '@/lib/nostr/live-streams';
import { useApp } from '@/lib/store';
import { NostrAuth } from '@/components/nostr-auth';
import { BlockedNotice } from '@/components/block-button';
import { useBlocked } from '@/lib/use-blocked';
import { leavePlayerPage } from '@/components/player/use-player-history';

// Dedicated standalone page for a single Nostr live stream. Renders ONLY a
// loading / not-found state — the app-global <Player> (mounted in the root
// layout) shows the fullscreen player on top once we set `current`. No browse
// header or feeds mount here, so nothing main-page-related loads.
export default function StreamPage() {
  const params = useParams();
  const router = useRouter();
  const naddr = Array.isArray(params.naddr) ? params.naddr[0] : (params.naddr ?? '');
  const playFromLink = useApp((s) => s.playFromLink);
  const setPlayerExpanded = useApp((s) => s.setPlayerExpanded);
  const playerExpanded = useApp((s) => s.playerExpanded);

  const [status, setStatus] = useState<'loading' | 'open' | 'notfound'>('loading');
  // Who the stream is by, known once it is read: the host it names and the key that
  // published it, which can be a streaming service's own. A block on either one hides it,
  // as on /live.
  const [by, setBy] = useState({ host: '', publisher: '' });
  const hostBlocked = useBlocked(by.host);
  const publisherBlocked = useBlocked(by.publisher);
  const blocked = hostBlocked || publisherBlocked;
  const wasOpen = useRef(false);
  /** This page's own path, held from its first render — `leavePlayerPage` acts
   *  only while it is the address. The router's, not `window.location`: on a
   *  client navigation the address changes AFTER the new page first renders. */
  const pathname = usePathname();
  const ownPath = useRef(pathname);

  // Decode the naddr, fetch the stream, open the player. Enrich (host name +
  // boost value) in the background — episode.id is stable so the video/hls
  // don't restart.
  useEffect(() => {
    let decoded: ReturnType<typeof nip19.decode> | null = null;
    try { decoded = nip19.decode(naddr); } catch { /* malformed */ }
    if (!decoded || decoded.type !== 'naddr' || decoded.data.kind !== 30311) {
      setStatus('notfound');
      return;
    }
    const { pubkey, identifier, relays } = decoded.data;
    // Fast-path: a card click already played this stream (current matches), so
    // just open the player — no re-fetch. On a cold refresh `current` is null,
    // so this is skipped and the full fetch below restores the stream.
    const loaded = useApp.getState().current?.episode;
    if (loaded?.guid === streamIdOf(pubkey, identifier)) {
      const host = loaded.liveHostPubkey ?? pubkey;
      setBy({ host, publisher: pubkey });
      if (useApp.getState().isMuted(host) || useApp.getState().isMuted(pubkey)) return;
      setPlayerExpanded(true);
      setStatus('open');
      return;
    }
    let cancelled = false;
    (async () => {
      // Retry before giving up: on a COLD load (fresh Firefox private window,
      // no warm DNS/TLS/WebSocket to the host relay like fountain.fm) the first
      // query can time out before the slow relay responds. A second/third
      // attempt reuses the now-warm connection and finds it.
      let stream = null as Awaited<ReturnType<typeof fetchLiveStreamByAddr>>;
      for (let attempt = 0; attempt < 3 && !stream && !cancelled; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 800));
        stream = await fetchLiveStreamByAddr(pubkey, identifier, relays ?? []);
      }
      if (cancelled) return;
      if (!stream) { setStatus('notfound'); return; }
      const host = streamHostPubkey(stream);
      setBy({ host, publisher: stream.pubkey });
      if (useApp.getState().isMuted(host) || useApp.getState().isMuted(stream.pubkey)) return;
      playFromLink(streamToEpisode(stream, null), streamToPodcast(stream, null));
      setPlayerExpanded(true);
      setStatus('open');
      // The two reads are INDEPENDENT and must not be awaited together. The
      // V4V half retries while it cannot tell (see resolveStreamV4VRetrying),
      // so a degraded relay set can hold it for seconds — and the host's name
      // has no reason to wait behind a boost question. Painting twice is what
      // this effect already does; `episode.id` is stable, so neither repaint
      // restarts the video or the hls.js attachment.
      const [profile, v4v] = await Promise.all([
        fetchProfile(stream.pubkey).catch(() => null).then((p) => {
          if (!cancelled && useApp.getState().current?.episode.guid === stream.id) {
            playFromLink(streamToEpisode(stream, null), streamToPodcast(stream, p));
          }
          return p;
        }),
        resolveStreamV4VRetrying(stream, { cancelled: () => cancelled }),
      ]);
      if (!cancelled && useApp.getState().current?.episode.guid === stream.id) {
        playFromLink(streamToEpisode(stream, v4v), streamToPodcast(stream, profile));
      }
    })();
    return () => { cancelled = true; };
    // `blocked`: UNMUTE runs the read again, and a block stops one still running.
  }, [naddr, blocked, playFromLink, setPlayerExpanded]);

  // When the user collapses the fullscreen player (← back / ✕), leave this
  // standalone page and go home — the stream keeps playing in the mini-bar
  // (the Player lives in the layout, so it survives the navigation).
  //
  // Through `leavePlayerPage`, never a bare `router.push('/')` (#556): the open
  // player is a history entry now, so a push here leaves this page behind home
  // and the back button loops between them. See use-player-history.ts.
  useEffect(() => {
    if (playerExpanded) wasOpen.current = true;
    else if (wasOpen.current) leavePlayerPage(router, ownPath.current);
  }, [playerExpanded, router]);

  return (
    <>
      {/* Mounts the Nostr session logic (identity hydration from the cached
          login + the sign-in modal) on this standalone route, where the home
          page and its <NostrAuth> aren't present — otherwise you can't be
          recognized as signed in, nor sign in, without backing out to home.
          The visible button is hidden; the fullscreen player's own "Sign in"
          button opens the (portal'd) modal, and the modal renders to <body>
          regardless of this wrapper's display:none. */}
      <div className="hidden">
        <NostrAuth />
      </div>
      <div
        className="fixed inset-0 z-40 bg-ink flex flex-col items-center justify-center gap-3 text-muted"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
      {blocked ? (
        <>
          <BlockedNotice pubkey={hostBlocked ? by.host : by.publisher} who="HOST">You muted this host, so their broadcast is hidden in this app.</BlockedNotice>
          <button onClick={() => router.push('/')} className="btn-ghost">← Go home</button>
        </>
      ) : status === 'notfound' ? (
        <>
          <span className="text-sm">Stream not found or ended.</span>
          <button onClick={() => router.push('/')} className="btn-ghost">← Go home</button>
        </>
      ) : (
        <>
          <span className="text-nostr animate-bolt text-3xl">●</span>
          <span className="text-sm font-mono uppercase tracking-widest">Loading live stream…</span>
        </>
      )}
      </div>
    </>
  );
}
