'use client';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  fetchNostrLiveEvents,
  resolveStreamV4V,
  shapeLiveStreams,
  streamAddrOf,
  streamBlockKey,
  streamHostPubkey,
  liveHostShareUrl,
  streamToEpisode,
  streamToPodcast,
  streamNaddr,
  type NostrLiveStream,
  type StreamV4V,
} from '@/lib/nostr/live-streams';
import { fetchProfilesFor, indexedLiveStreams, LIVE_STREAM_RELAYS, shortNpub } from '@/lib/nostr';
import { keepNewestVersions } from '@/lib/nostr/live-versions';
import { nip19, type Event } from 'nostr-tools';
import { FEED_FANOUT, hasValueRecipients, mapLimit } from '@/lib/util';
import { storage } from '@/lib/storage';
import { useApp } from '@/lib/store';
import type { Episode, Podcast } from '@/lib/types';
// DEFERRED. It is already rendered conditionally at the site below, so its code
// was in the bundle for a modal most readers never open — `dynamic()` makes the
// download match that condition. `.then((m) => m.BoostModal)` because it is a
// NAMED export and a `dynamic()` resolving the wrong shape renders nothing and
// throws no error.
const BoostModal = dynamic(
  () => import('./boost-modal').then((m) => m.BoostModal),
  { ssr: false },
);
import { BlockButton } from './block-button';
import { LiveCard, LIVE_ACTION, LIVE_GRID, LIVE_PLAY } from './live-card';
import { CopyLinkButton } from './copy-link-button';
import { fmtLiveTime } from '@/lib/format';
import type { ProfileMetadata } from '@/lib/nostr/auth';

interface ResolvedStream {
  stream: NostrLiveStream;
  profile: ProfileMetadata | null;
  /** The whole V4V read, not a bare block — see `StreamV4V`. A row that holds
   *  only the block cannot tell "this host takes no boosts" from "we could not
   *  reach the host's kind:0", and both hide BOOST here. */
  v4v: StreamV4V | null;
}

/** One V4V read belongs to one broadcast AND the payees it names: a later version of
 *  the same event can name a host or a split that the first one did not. */
const v4vKey = (s: NostrLiveStream) => JSON.stringify([streamAddrOf(s.rawEvent), s.payees]);

/** Asks for one stream's payees while the page is open and no read could tell. */
const V4V_ASKS = 6;

type StreamFilter = 'live' | 'radio' | 'upcoming';

// Perpetual "24/7" radio-style streams (24/7 Vapor Funk Radio, 24/7 Chiptune…)
// have no distinct NIP-53 field, so detect them by the title convention. Splits
// the always-on stations out of the genuinely-live-event row.
function is247(stream: NostrLiveStream): boolean {
  return /\b24\s*[/\-]\s*7\b/i.test(stream.title ?? '');
}

export function NostrLiveStreams() {
  const [allResolved, setResolved] = useState<ResolvedStream[]>([]);
  // A blocked host's broadcast is not listed, and neither is one a blocked key
  // published for somebody else. Filtered at render, so a block (and an unblock)
  // shows at once, and the resolved row is still there for the unblock.
  const blocked = useApp((s) => s.mutedPubkeys);
  const resolved = useMemo(
    () => allResolved.filter(({ stream }) => !blocked.has(streamHostPubkey(stream)) && !blocked.has(stream.pubkey)),
    [allResolved, blocked],
  );
  const [loading, setLoading] = useState(true);
  // Said out loud: a failed relay pass and "nobody is live" rendered the same
  // nothing, with no way to retry. Every peer surface offers ↻ RETRY.
  const [failed, setFailed] = useState(false);
  const [boostTarget, setBoostTarget] = useState<{ episode: Episode; podcast: Podcast } | null>(null);
  const play = useApp((s) => s.play);
  const router = useRouter();
  const mountedRef = useRef(true);
  const lastLoadRef = useRef(0);
  // Every kind:30311 event either pass has seen, keyed by NIP-33 address.
  //
  // The union is by ADDRESS, not by event id, and that is the difference from
  // the note feeds. A note is immutable, so unioning by id is right there; a
  // live activity is REPLACEABLE, so the index and the relays routinely hold
  // two versions of one broadcast and an id union would render the same show
  // twice — once as it was an hour ago and once as it is now. `shapeLiveStreams`
  // keeps the newest per address, so re-shaping the accumulated set is what
  // makes a second source additive instead of duplicative.
  //
  // It holds `ended` versions too, and it must: the index serves the newest
  // LIVE version of a broadcast, so the relays' `ended` version is the only
  // thing that can take it off the screen — and only if it is in this map when
  // the newest version is chosen (`keepNewestVersions`).
  const seenRef = useRef<Map<string, Event>>(new Map());
  // V4V blocks already resolved, by `v4vKey`. `resolveStreamV4V` costs a
  // relay round trip per payee, so re-running it on every commit
  // would pay the whole bill again — and the early paint below would blank a
  // boost button that was working a moment ago.
  const valueRef = useRef<Map<string, StreamV4V | null>>(new Map());
  // How often each one was asked, for the reads that could not tell.
  const asksRef = useRef<Map<string, number>>(new Map());
  // Which group the single row shows. Falls back to the first non-empty group
  // (see `active` below) when the selected one has nothing.
  const [filter, setFilter] = useState<StreamFilter>('live');

  useEffect(() => {
    mountedRef.current = true;
    load();
    // Refetch is gated on visibility + a minimum interval. fetchNostrLiveEvents
    // is a kind:30311 querySync across ~12 relays; polling it every 60 s and on
    // every window.focus regardless of whether the tab is even visible (or
    // anything changed) was pure waste. Skip while backgrounded; on the
    // interval tick / focus / becoming-visible, only reload if it's been a
    // while since the last one.
    const REFRESH_MIN_MS = 45_000;
    const maybeLoad = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (Date.now() - lastLoadRef.current < REFRESH_MIN_MS) return;
      load();
    };
    const timer = setInterval(maybeLoad, 60_000);
    document.addEventListener('visibilitychange', maybeLoad);
    window.addEventListener('focus', maybeLoad);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', maybeLoad);
      window.removeEventListener('focus', maybeLoad);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Merge one source's VERSIONS into what is on screen, and resolve it. Raw
   *  events, never shaped rows: a shaped list has already dropped the `ended`
   *  versions this merge exists to see. */
  async function commit(events: Event[]) {
    if (!events.length || !mountedRef.current) return;
    keepNewestVersions(seenRef.current, events);
    const merged = shapeLiveStreams([...seenRef.current.values()]);

    // PAINT FIRST, with whatever is already known, and enrich underneath.
    //
    // This is the whole point of reading the index. It answers in tens of
    // milliseconds, and everything below this line is relay traffic:
    // `resolveStreamV4V` fetches a profile per zap-split recipient and
    // deliberately retries cached misses, so a row of 23 streams is dozens of
    // round trips. Resolving before painting spent the index's entire advantage
    // and then some — measured at 7.3s to first row against a 56ms index
    // response. A card renders from the event itself; the profile is a nicer
    // name and avatar, and `v4v` only gates the BOOST button.
    const paint = () => merged.map((stream) => ({
      stream,
      profile: storage.profile.get(stream.pubkey) ?? null,
      v4v: valueRef.current.get(v4vKey(stream)) ?? null,
    }));
    setResolved(paint());
    // `loading` means "nothing to show yet", not "a fetch is running" — the
    // same rule `useNostrFeed` follows.
    setLoading(false);

    // Host profiles: name, avatar, LN address. The index pass has already put
    // the ones it carried into `storage.profile`, so this only chases whatever
    // it did not know about.
    //
    // ONE batched query, never a `fetchProfile` per host. `fetchProfile` opens
    // a subscription per relay — that per-relay accounting is what its
    // `trustworthy` flag is for — so a row of twenty-odd streams was ~5x that
    // many concurrent REQs across five sockets. Relays cap subscriptions per
    // connection and drop the overflow silently, so the hosts that lost the
    // race did not resolve late, they did not resolve at all, and this `await`
    // then sat on the slowest of them: a bare npub where a name should be, for
    // the full window, on the first thing the home page paints.
    // `fetchProfilesFor` serves cached hits and cached misses without touching
    // the network, so passing the whole list every time costs nothing.
    //
    // Asked against LIVE_STREAM_RELAYS rather than the defaults, because that
    // is where these particular kind:0s are: a zap.stream or nostr.wine host
    // need not publish a profile to a podcast listener's relay set, and
    // `resolveStreamV4V` already falls back to exactly this union one pubkey at
    // a time. Costs no new sockets — the kind:30311 query that produced these
    // streams opened them a moment ago and the shared pool keeps them warm.
    await fetchProfilesFor([...new Set(merged.map((s) => s.pubkey))], LIVE_STREAM_RELAYS);
    if (!mountedRef.current) return;
    setResolved(paint());

    // Then V4V, which is the expensive half. Only for streams whose block we
    // have not resolved yet — a second commit from the slower source must not
    // re-pay for the ones the first already answered. A read that could not tell
    // is no answer, so the next refreshes ask again, up to V4V_ASKS in all.
    const pending = merged.filter((s) => {
      const key = v4vKey(s);
      const asks = asksRef.current.get(key) ?? 0;
      if (valueRef.current.get(key)?.trustworthy || asks >= V4V_ASKS) return false;
      asksRef.current.set(key, asks + 1);
      return true;
    });

    // The payees of the splits first, in ONE query for the whole row.
    // `resolveStreamV4V` resolves each of `stream.payees` to an lnaddress
    // through its kind:0, one pubkey at a time — and this loop runs it across
    // every stream at once, so a row where several broadcasts carry splits was
    // dozens of single-author lookups, each fanning out per relay. They are all
    // known here, before any of them is needed. What is left for the per-pubkey
    // path afterwards is the case it genuinely exists for: a recipient carrying
    // its own relay hint, and a cached MISS, which that function deliberately
    // retries because an lud16 is what gates the BOOST button. A stream with one
    // payee goes there too: with nothing in the cache, that read waits for the
    // newest kind:0, and this one stops at the first one of each author.
    const payees = [...new Set(pending.flatMap((s) => (s.payees.length > 1 ? s.payees.map((p) => p.pubkey) : [])))];
    if (payees.length) await fetchProfilesFor(payees, LIVE_STREAM_RELAYS);

    // BOUNDED, because `pending` is however many broadcasts the relays are
    // carrying and this runs on a 60-second interval. The `fetchProfilesFor`
    // call above removes the common case, but what is left — a recipient with
    // its own relay hint, and a cached MISS that `resolveStreamV4V` retries on
    // purpose because an lud16 gates the BOOST button — still opens relay
    // subscriptions per call. Relays cap subscriptions per connection and drop
    // the overflow SILENTLY, so an unbounded start is a row of streams whose
    // splits never resolve, with nothing on screen saying so.
    //
    // `FEED_FANOUT`, not `PI_FANOUT`: nothing here touches Podcast Index. The
    // two constants answer different questions and the one in play is the bound
    // on our own connections.
    await mapLimit(pending, FEED_FANOUT, async (stream) => {
      const read = await resolveStreamV4V(stream);
      // Two passes can ask for one stream at once: an answer stays.
      if (!valueRef.current.get(v4vKey(stream))?.trustworthy) valueRef.current.set(v4vKey(stream), read);
    });

    if (!mountedRef.current) return;
    setResolved(paint());
  }

  async function load() {
    lastLoadRef.current = Date.now(); // stamp at entry so overlapping triggers debounce

    // The two passes run TOGETHER, and the index never replaces the relays.
    // It holds what it has seen since it was deployed; the relays hold whatever
    // each of them kept, and only they carry a broadcast published in the
    // seconds since the last index write. Awaiting the index first would make a
    // merely-slow index worse than none, and letting it substitute for the
    // relay pass would drop streams it has not crawled.
    const indexPass = indexedLiveStreams()
      .then((streams) => (streams ? commit(streams.map((s) => s.rawEvent)) : undefined))
      .catch(() => { /* the index is never a reason to fail this row */ });

    try {
      await commit(await fetchNostrLiveEvents());
      if (mountedRef.current) setFailed(false);
    } catch {
      // What is already on screen stays (stale beats blank); when nothing is,
      // the render below says so and offers a retry.
      if (mountedRef.current) setFailed(true);
    } finally {
      await indexPass;
      if (mountedRef.current) setLoading(false);
    }
  }

  if (loading && !resolved.length) {
    return (
      <section>
        <h3 className="font-display text-lg mb-3 text-bone/70">
          <span className="text-nostr animate-bolt">●</span> Live on Nostr
        </h3>
        <div className={LIVE_GRID}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 card animate-pulse opacity-40" />
          ))}
        </div>
      </section>
    );
  }

  if (!resolved.length) {
    if (!failed) return null;
    return (
      <section>
        <h3 className="font-display text-lg mb-3 text-bone/70">
          <span className="text-nostr animate-bolt">●</span> Live on Nostr
        </h3>
        <div className="card p-3 text-sm flex items-center justify-between gap-3 flex-wrap">
          <span className="text-muted">Couldn&apos;t reach the live-stream relays just now.</span>
          <button type="button" onClick={() => load()} className="btn-ghost text-xs">
            ↻ RETRY
          </button>
        </div>
      </section>
    );
  }

  // Split into their own rows so live streams aren't buried behind a long list
  // of upcoming ones, and so perpetual 24/7 stations don't crowd out genuine
  // live events. (shapeLiveStreams already sorts upcoming-soonest /
  // live-newest within each group.)
  const live = resolved.filter((r) => r.stream.status === 'live' && !is247(r.stream));
  const radio = resolved.filter((r) => r.stream.status === 'live' && is247(r.stream));
  const upcoming = resolved.filter((r) => r.stream.status === 'planned');

  const renderCard = ({ stream, profile, v4v }: ResolvedStream) => {
    // Play instantly (the card already has the resolved data); a card click
    // (expand) also navigates to the dedicated /stream/<naddr> page so the URL
    // reflects it and a refresh restores the stream. The PLAY button stays in
    // the mini-bar (no navigation).
    const start = (expand: boolean) => {
      play(streamToEpisode(stream, v4v), streamToPodcast(stream, profile));
      if (expand) router.push(`/stream/${streamNaddr(stream.pubkey, stream.dTag)}`);
    };
    return (
      <StreamCard
        key={stream.id}
        stream={stream}
        profile={profile}
        v4v={v4v}
        onPlay={() => start(false)}
        onOpen={() => start(true)}
        onBoost={() => {
          const podcast = streamToPodcast(stream, profile);
          podcast.value = v4v?.value ?? null;
          setBoostTarget({ episode: streamToEpisode(stream, v4v), podcast });
        }}
      />
    );
  };

  // Only offer tabs that have streams; keep them in a stable order. The active
  // tab falls back to the first available when the selected group is empty
  // (e.g. `filter` defaults to 'live' but there are only upcoming streams).
  const tabs = (
    [
      { key: 'live', label: 'Live', icon: '●', items: live },
      { key: 'radio', label: '24/7', icon: '📻', items: radio },
      { key: 'upcoming', label: 'Upcoming', icon: '◷', items: upcoming },
    ] as const
    // Live and Upcoming are the two states every broadcast is in, so they stay
    // on screen with a count of 0 rather than vanishing — a hidden tab and a
    // tab reading `0` look the same from the reader's side only if you already
    // know the tab exists. 24/7 is a SUBDIVISION of live rather than a state of
    // its own, so it earns its place only when something is in it. The RSS
    // strip on `/live` follows the same rule for the same reason; this section
    // renders nothing at all when every group is empty, so a row of zeroes is
    // never what greets anybody.
  ).filter((t) => t.items.length > 0 || t.key !== 'radio');
  const active = tabs.find((t) => t.key === filter) ?? tabs[0];

  return (
    <section>
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <h3 className="font-display text-lg flex items-center gap-2">
          <span className="text-nostr animate-bolt text-sm">●</span>
          Live on Nostr
        </h3>
        {/* One row, tab-selected — saves the vertical space of stacked sections. */}
        <div className="inline-flex gap-1">
          {tabs.map((t) => {
            const on = active.key === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setFilter(t.key)}
                aria-pressed={on}
                className={`btn-ghost hit-44 !px-2.5 !py-1 text-xs ${on ? '!border-nostr text-nostr' : 'text-muted'}`}
              >
                <span aria-hidden className="mr-1">{t.icon}</span>
                {/* Full colour: see the RSS chips in live-page.tsx. */}
                {t.label} <span>{t.items.length}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* A GRID, NOT A RAIL, AND THE REASON CHANGED RATHER THAN BEING FORGOTTEN.
          This was a horizontal `overflow-x-auto` row for as long as it was ONE
          section of the home page, competing with a search box and a feed —
          there, hiding cards off the side was the right trade. It now lives on
          `/live`, whose entire job is listing what is on, beside a section of
          `<podcast:liveItem>` rows in a grid. Two containers for the same kind
          of object read as two different kinds of thing, which is how this was
          reported: "one is a list and one is a row".

          Deleted with the rail: `overscroll-x-contain` (there is no sideways
          gesture left to contain, so it guarded nothing) and
          `useHorizontalWheelScroll` (it existed because a mouse has no sideways
          wheel and the off-screen cards were otherwise unreachable — a grid
          leaves nothing off-screen). The hook itself stays; `<Podroll>` is
          still a rail and still needs it. */}
      <div className={LIVE_GRID}>{active.items.map(renderCard)}</div>

      {boostTarget && (
        <BoostModal
          episode={boostTarget.episode}
          podcast={boostTarget.podcast}
          onClose={() => setBoostTarget(null)}
        />
      )}
    </section>
  );
}

function StreamCard({
  stream,
  profile,
  v4v,
  onPlay,
  onOpen,
  onBoost,
}: {
  stream: NostrLiveStream;
  profile: ProfileMetadata | null;
  v4v: StreamV4V | null;
  onPlay: () => void;
  onOpen: () => void;
  onBoost: () => void;
}) {
  const current = useApp((s) => s.current);
  const isPlaying = useApp((s) => s.isPlaying);
  const togglePlay = useApp((s) => s.togglePlay);
  const isCurrentStream =
    current?.episode.guid === stream.id;
  // Only playable streams (live, with a URL) open the fullscreen player on a
  // card click; an upcoming/URL-less card click does nothing.
  const playable = stream.status !== 'planned' && !!stream.streamUrl;

  const displayName =
    profile?.display_name ?? profile?.name ?? stream.npub.slice(0, 12) + '…';
  // The name and the key of BLOCK belong to ONE person: `displayName` is the
  // publisher's, which for a streaming service's broadcast is not the host.
  const blockKey = streamBlockKey(stream);
  const blockProfile = blockKey === stream.pubkey ? profile : storage.profile.get(blockKey);
  const blockName =
    blockProfile?.display_name?.trim() || blockProfile?.name?.trim() || shortNpub(nip19.npubEncode(blockKey));
  return (
    <LiveCard
      // BOTH SLOTS, never one `??` expression over the two. `<PodcastCover>`'s
      // onError ladder is what turns a dead URL into a picture, and it can only
      // fall through to a source it was actually handed — so
      // `stream.image ?? profile?.picture` threw the host's avatar away the
      // moment the event carried an `image` tag at all, and a thumbnail that
      // 404s, is blocked, or is a format the browser refuses left the card with
      // nothing but the initial tile. A stream's thumbnail is generated at the
      // broadcast, so it is exactly the kind of URL that is missing early and
      // fine later; the host's avatar is the stable one behind it. This is the
      // same rule the RSS section beside it already keeps.
      image={stream.image}
      artwork={profile?.picture}
      title={stream.title}
      seed={stream.id}
      // Art is a control only where there is something to open. An upcoming or
      // URL-less card is not one and must not take focus on the way to the
      // buttons that do work — the rule the old hand-rolled header followed,
      // now the shell's.
      onArtClick={playable ? onOpen : undefined}
      artLabel={playable ? `Open ${stream.title}` : undefined}
      badges={
        <>
          {stream.status === 'live' ? (
            // The dot pulses, the word stays: see <LiveBadge>.
            <span className="stamp shrink-0 whitespace-nowrap text-nostr border-nostr/60 bg-nostr/10">
              <span aria-hidden className="animate-bolt">●</span> LIVE
            </span>
          ) : (
            <span className="stamp shrink-0 whitespace-nowrap text-bolt border-bolt/60">UPCOMING</span>
          )}
          {stream.currentViewers != null && stream.currentViewers > 0 && (
            <span className="text-[11px] text-muted font-mono">{stream.currentViewers} 👁</span>
          )}
        </>
      }
      heading={
        playable ? (
          <button
            type="button"
            onClick={onOpen}
            className="block text-left w-full truncate font-medium hover:text-bolt transition"
            title={`Open ${stream.title}`}
          >
            {stream.title}
          </button>
        ) : (
          <p className="truncate font-medium" title={stream.title}>{stream.title}</p>
        )
      }
      sub={<p className="text-muted text-xs truncate">by {displayName}</p>}
      meta={
        stream.startsAt != null ? (
          <p className={`text-xs font-mono ${stream.status === 'planned' ? 'text-bolt' : 'text-nostr'}`}>
            {stream.status === 'planned' ? 'starts' : 'started'} {fmtLiveTime(stream.startsAt)}
          </p>
        ) : undefined
      }
      extra={
        stream.hashtags.length > 0 ? (
          <div className="flex flex-wrap gap-1 mt-1">
            {stream.hashtags.slice(0, 3).map((tag) => (
              <span key={tag} className="text-[11px] text-muted font-mono bg-bone/5 px-1 rounded">
                #{tag}
              </span>
            ))}
          </div>
        ) : undefined
      }
      actions={
        <>
          {/* **Only the PAUSE case toggles.** A control drawing ❚❚ has to pause,
              and `onPlay()` there writes `isPlaying: true` over `true` — a silent
              no-op, since neither of the player's effects re-runs. But RESUME
              must NOT toggle: `onPlay()` is `play(streamToEpisode(stream, …))`,
              rebuilt from the newest kind:30311, and `togglePlay()` replays
              whatever `current.episode.enclosureUrl` was seeded with. A host who
              restarts mid-broadcast republishes the event with a new `streaming`
              tag, so the card refreshes while `current` does not, and resuming
              through the toggle re-sources a dead URL. Sending everything except
              the pause down `onPlay()` costs nothing — it is the same live edge
              either way — and removes the question. */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (isCurrentStream && isPlaying) togglePlay();
              else onPlay();
            }}
            // A stream we are PLAYING stays pressable whatever the event now
            // says. `stream.status` and `stream.streamUrl` are live-refreshed, so
            // a host republishing without a `streaming` tag mid-broadcast would
            // otherwise disable the only control that can stop the audio — while
            // it renders ❚❚ and keeps playing.
            disabled={(stream.status === 'planned' || !stream.streamUrl) && !(isCurrentStream && isPlaying)}
            className={LIVE_PLAY}
            title={
              isCurrentStream && isPlaying
                ? 'Pause'
                : stream.status === 'planned'
                ? "Stream hasn't started yet"
                : !stream.streamUrl
                ? 'No stream URL'
                : isCurrentStream
                ? 'Resume'
                : 'Play stream'
            }
            // REQUIRED, like the BOOST button below: `title` is not an accessible
            // name, so without this the name is the text content — which read
            // "❚❚ PLAY", announcing a pause control as "play".
            aria-label={
              isCurrentStream && isPlaying ? 'Pause' : isCurrentStream ? 'Resume' : 'Play stream'
            }
          >
            {/* The WORD moves with the glyph. It read "❚❚ PLAY" — the icon said
                pause and the label said play, on the same control, which is the
                lie this branch exists to remove. Same vocabulary as
                <EpisodeDetailView>: PAUSE / RESUME / PLAY. */}
            {isCurrentStream && isPlaying ? '❚❚ PAUSE' : isCurrentStream ? '▶ RESUME' : '▶ PLAY'}
          </button>
          {/* hasValueRecipients, not a bare truthiness check: resolveStreamV4V can
              return a block with an empty `recipients` array, which opened the
              boost modal with nobody to pay. */}
          {hasValueRecipients(v4v?.value) && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onBoost(); }}
              // 44 x 44 below sm:, the row's height there (LIVE_PLAY).
              className="btn-bolt text-xs py-1 px-2 shrink-0 flex items-center justify-center gap-1 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0"
              title="Boost this stream"
              // REQUIRED, not decorative — `title` is not an accessible name, so
              // without this the button reads as unlabelled and its only content
              // is an emoji whose announced name is "high voltage". Same rule
              // player.tsx and lists.tsx already spell out for their own buttons.
              aria-label="Boost this stream"
            >
              ⚡
            </button>
          )}
          {/* SHARE, as the RSS card beside it has (Chad, 2026-11-26: "no share
              here" on /live). The host's permanent `/live/<npub>`, the link the
              fullscreen player's chat pane hands out — `liveHostShareUrl`. An
              upcoming card shares too: the link is the host's, not the
              broadcast's, so it works once the show starts. */}
          <CopyLinkButton
            url={liveHostShareUrl(streamHostPubkey(stream))}
            title="Copy link to this stream"
            className={LIVE_ACTION}
          />
          <BlockButton pubkey={blockKey} name={blockName} className={LIVE_ACTION}>
            <span aria-hidden>⊖</span>
          </BlockButton>
        </>
      }
    />
  );
}
