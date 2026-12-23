'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { nip19 } from 'nostr-tools';
import {
  fetchLatestStreamByPubkey,
  resolveStreamV4VRetrying,
  streamToEpisode,
  streamToPodcast,
  fetchProfile,
  type NostrLiveStream,
} from '@/lib/nostr';
import type { ProfileMetadata } from '@/lib/nostr/auth';
import { useApp } from '@/lib/store';
import { NostrAuth } from '@/components/nostr-auth';
import { leavePlayerPage } from '@/components/player/use-player-history';
import { Avatar } from '@/components/avatar';
import { BlockedNotice } from '@/components/block-button';
import { useBlocked } from '@/lib/use-blocked';
import { fmtLiveTime } from '@/lib/format';

// Permanent per-host live link: `/live/<npub>`. Unlike `/stream/<naddr>` (which
// pins one broadcast by its dTag), this resolves the host's *current* stream at
// click time, so the URL a show puts in its bio stays valid across broadcasts —
// each new stream gets a fresh dTag, but the host's npub never changes.
//
// When the host is live we open the app-global <Player> (mounted in the root
// layout) on top, same as the /stream route. When they aren't, we render a
// clean "not live" placeholder with their name/avatar (and a "next up" time if
// a stream is scheduled) instead of opening anything.
export default function LivePage() {
  const params = useParams();
  const router = useRouter();
  const npub = Array.isArray(params.npub) ? params.npub[0] : (params.npub ?? '');
  const playFromLink = useApp((s) => s.playFromLink);
  const setPlayerExpanded = useApp((s) => s.setPlayerExpanded);
  const playerExpanded = useApp((s) => s.playerExpanded);

  // `unreachable`: no read could be believed, so the page cannot say whether the
  // host is live — never `offline`, which is a claim (see below).
  const [status, setStatus] = useState<'loading' | 'open' | 'offline' | 'unreachable' | 'notfound'>('loading');
  // Bumped by "Try again" to run the lookup once more.
  const [attempt, setAttempt] = useState(0);
  // The host's stream (when planned, drives the "next up" hint) + profile for
  // the offline placeholder.
  const [host, setHost] = useState<{ profile: ProfileMetadata | null; stream: NostrLiveStream | null }>({
    profile: null,
    stream: null,
  });
  const wasOpen = useRef(false);
  /** This page's own path, held from its first render — `leavePlayerPage` acts
   *  only while it is the address. The router's, not `window.location`: on a
   *  client navigation the address changes AFTER the new page first renders. */
  const pathname = usePathname();
  const ownPath = useRef(pathname);

  const pubkey = useMemo(() => {
    try {
      const decoded = nip19.decode(npub);
      if (decoded.type === 'npub') return decoded.data;
    } catch { /* malformed */ }
    return '';
  }, [npub]);
  const blocked = useBlocked(pubkey);

  useEffect(() => {
    if (!pubkey) { setStatus('notfound'); return; }
    // Nothing of a blocked host is read or played, UNMUTE runs this again.
    if (blocked) return;

    setStatus('loading');
    let cancelled = false;
    (async () => {
      // Host profile and stream in parallel; the profile is needed whether or
      // not they're live (placeholder + player podcast stub).
      const profilePromise = fetchProfile(pubkey).catch(() => null);

      // Retry before giving up: a cold load (no warm WS to the host relay like
      // fountain.fm) can time out on the first query — a second/third attempt
      // reuses the now-warm connection. Same pattern as the /stream route.
      //
      // "Not live" needs ONE read that can be believed (full-code review
      // 2026-11-19). `fetchLatestStreamByPubkey` used to answer null for a read
      // that reached no relay as well as for an empty one, and three of those
      // put "isn't live right now" over a host who was on air.
      let stream: NostrLiveStream | null = null;
      let believed = false;
      for (let i = 0; i < 3 && !cancelled; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 800));
        const read = await fetchLatestStreamByPubkey(pubkey);
        // Keep what a read found, even an untrusted one: a planned stream in
        // hand is still the "next up" hint.
        // One that a blocked key published for this host is hidden here as on /live.
        if (read.stream && !useApp.getState().isMuted(read.stream.pubkey)) stream = read.stream;
        believed ||= read.trustworthy;
        if (stream?.status === 'live') break; // live now — stop early
      }
      if (cancelled) return;

      const profile = await profilePromise;
      if (cancelled) return;
      setHost({ profile, stream });

      if (stream?.status === 'live' && stream.streamUrl) {
        playFromLink(streamToEpisode(stream, null), streamToPodcast(stream, profile));
        setPlayerExpanded(true);
        setStatus('open');
        // Enrich boost value in the background — episode.id is stable so the
        // video/hls don't restart.
        //
        // REPAINT ON EVERY ANSWER, not only on a block. The old guard was
        // `if (value && …)`, so a read that found no payee left the episode in
        // its first-paint state — which now means `liveValueState: 'pending'`,
        // and BOOST would sit under "Checking for a value block…" for the rest
        // of the broadcast. A settled read is worth painting whatever it says.
        const v4v = await resolveStreamV4VRetrying(stream, { cancelled: () => cancelled });
        // Not after a block of the publisher during that read: this would start it again.
        // (A block of the host cancels the read.)
        if (!cancelled && useApp.getState().current?.episode.guid === stream.id && !useApp.getState().isMuted(stream.pubkey)) {
          playFromLink(streamToEpisode(stream, v4v), streamToPodcast(stream, profile));
        }
      } else {
        setStatus(believed ? 'offline' : 'unreachable');
      }
    })();
    return () => { cancelled = true; };
  }, [pubkey, blocked, playFromLink, setPlayerExpanded, attempt]);

  // When the user collapses the fullscreen player, leave this page and go home —
  // the stream keeps playing in the mini-bar (the Player lives in the layout).
  //
  // Through `leavePlayerPage`, never a bare `router.push('/')` (#556): the open
  // player is a history entry now, so a push here leaves this page behind home
  // and the back button loops between them. See use-player-history.ts.
  useEffect(() => {
    if (playerExpanded) wasOpen.current = true;
    else if (wasOpen.current) leavePlayerPage(router, ownPath.current);
  }, [playerExpanded, router]);

  const displayName =
    host.profile?.display_name ?? host.profile?.name ?? (npub ? npub.slice(0, 12) + '…' : 'this host');

  return (
    <>
      {/* Mounts the Nostr session logic (identity hydration + sign-in modal) on
          this standalone route where the home page's <NostrAuth> isn't present.
          Hidden; the player's own "Sign in" button opens the portal'd modal. */}
      <div className="hidden">
        <NostrAuth />
      </div>
      <div
        className="fixed inset-0 z-40 bg-ink flex flex-col items-center justify-center gap-4 text-muted px-6 text-center"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        {blocked ? (
          <>
            <BlockedNotice pubkey={pubkey} who="HOST">You muted this host, so their broadcast is hidden in this app.</BlockedNotice>
            <button onClick={() => router.push('/')} className="btn-ghost">← Go home</button>
          </>
        ) : status === 'notfound' ? (
          <>
            <span className="text-sm">That host link isn&apos;t valid.</span>
            <button onClick={() => router.push('/')} className="btn-ghost">← Go home</button>
          </>
        ) : status === 'unreachable' ? (
          <>
            <Avatar
              pubkey={host.stream?.pubkey ?? ''}
              picture={host.profile?.picture}
              name={displayName}
              className="w-16 h-16 rounded-full"
            />
            <div className="flex flex-col gap-1" role="status">
              <span className="font-display text-lg text-bone">{displayName}</span>
              <span className="text-sm">
                Couldn&apos;t reach the Nostr relays, so we can&apos;t tell whether they&apos;re live.
              </span>
            </div>
            <button onClick={() => setAttempt((n) => n + 1)} className="btn-ghost mt-1">↻ Try again</button>
            <button onClick={() => router.push('/')} className="btn-ghost">← Browse shows</button>
          </>
        ) : status === 'offline' ? (
          <>
            <Avatar
              pubkey={host.stream?.pubkey ?? ''}
              picture={host.profile?.picture}
              name={displayName}
              className="w-16 h-16 rounded-full"
            />
            <div className="flex flex-col gap-1">
              <span className="font-display text-lg text-bone">{displayName}</span>
              <span className="text-sm">isn&apos;t live right now.</span>
            </div>
            {host.stream?.status === 'planned' && host.stream.startsAt != null && (
              <span className="text-xs text-bolt font-mono">
                Next: {host.stream.title} — starts {fmtLiveTime(host.stream.startsAt)}
              </span>
            )}
            <button onClick={() => router.push('/')} className="btn-ghost mt-1">← Browse shows</button>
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
