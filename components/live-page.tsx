'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { fmtLiveTime } from '@/lib/format';
import { orderStations } from '@/lib/live-stations';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import {
  compareLiveShows, hasValueRecipients, isMusicMedium, isPlaylistMedium, liveShowToEpisode,
  favoriteShowTest, favoritesFirst, liveShowToPodcast, mergeUpcomingSeen, payableValue, showShareUrl,
} from '@/lib/util';
import type { LiveShow } from '@/lib/types';
import { AppHeader } from '@/components/app-header';
import { CopyLinkButton } from '@/components/copy-link-button';
import { FavHeart } from '@/components/fav-heart';
import { LiveBadge } from '@/components/live-badge';
import { LiveCard, LiveTabCount, LIVE_ACTION, LIVE_GRID, LIVE_PLAY, LIVE_TAB, LIVE_TABS } from '@/components/live-card';

/**
 * `/live` — everything on air, from both of this app's live sources.
 *
 * WHY THIS PAGE EXISTS. A `<podcast:liveItem>` used to be visible only after
 * you opened the show: `<EpisodeList>` renders the badge and polls
 * `/api/live-status` for one feed, so finding a live broadcast required already
 * knowing which show to look at. Nostr streams had the opposite treatment — a
 * discovery row on the home page. This gives podcast live items that same reach
 * and gives both sources one destination, reached from the dock.
 *
 * TWO SECTIONS NAMED FOR THEIR PROTOCOL — "Live on RSS" and "Live on Nostr" —
 * NOT ONE INTERLEAVED GRID. They are genuinely two different things and the
 * page says so once, in two headings, rather than badging every card with a
 * source. A `<podcast:liveItem>` has a feed, a value block, a `podcastGuid`, a
 * share URL and a ♡; a kind:30311 stream has an npub, an naddr and its own
 * `/stream/<naddr>` page. One card shape would be wrong for both, and "why does
 * this card have no heart" would have no answer on screen.
 *
 * The two headings are byte-identical in markup on purpose (`<h3>`, the same
 * animated dot, the same type), because siblings that look like siblings are
 * what makes the split read as a distinction rather than as a main list with an
 * appendix under it.
 *
 * `<NostrLiveStreams>` is RENDERED here rather than absorbed. Its two-source
 * union, its paint-first ordering and its per-card play semantics are each a
 * bug already paid for, and the comments recording them are worth more where
 * they are than merged into this file. Moving the row is a change of where it
 * mounts, not a rewrite.
 *
 * WHERE THE RSS ROWS COME FROM. Three rosters, because Podcast Index indexes
 * currently-broadcasting rows only and `/podcasts/bytag` has no "publishes live
 * items" tag — so there is no global list to ask for. PI's roster, the feeds
 * this server has watched go live recently, and the visitor's own favorites,
 * which this component sends as `?feeds=` in a second request, for the ones the
 * shared list does not name. The last one is why a show you follow shows its
 * schedule here, and it also repairs PI's false NEGATIVES for those feeds: a
 * favorited show that is live but missing from the roster is found by reading it
 * directly.
 *
 * NO PAGE-LEVEL "NOTHING IS LIVE". Each section makes only the claim its own
 * data supports: the RSS one says nothing is on air over RSS, and the Nostr
 * renders nothing when it has nothing (its existing rule). A combined claim
 * would need both sources settled, and the relays answer in tens of
 * milliseconds while the PI roster and its RSS pass do not — so the page would
 * announce an empty library over a request still in flight, which is the
 * `<FavoritesPage>` failure arriving on a new surface.
 */

// Same loop as `<NostrLiveStreams>` and `useLiveStatusPoll`: a 60 s interval
// plus visibilitychange/focus, gated on `document.hidden`, with a floor so a
// tab-flick storm cannot turn into a request storm. The route caches for 30 s,
// so the floor is comfortably above it either way.
const REFRESH_MS = 60_000;
const REFRESH_MIN_MS = 45_000;

/**
 * The shared list comes from the CDN AT ONCE, and past `FRESH_S` it is an old copy: the CDN
 * asks the route behind it, which takes 2 to 5 s, and has the new list after that
 * (`LIVE_SHOWS_CACHE`, app/api/live-shows/route.ts). `Age` says how old a copy is.
 *
 * So an old copy is only ever the first paint, and it may not claim everything:
 *  - A show ON AIR in a copy older than `FIRST_ON_AIR_S` is left out, and when no new list
 *    comes, one older than `KEPT_ON_AIR_S` leaves too. A schedule and a station are the
 *    same thing an hour later; "on air" is not.
 *  - **Past `PAYEE_MAX_S` a row names no payee, and its PLAY is closed** (`<ShowCard>`). PLAY
 *    hands the row to the player for the whole session, so an old `value` would be paid by
 *    every boost and streamed sat after it. The limit is `/api/feed`'s own (300 + 600 s), and
 *    it holds for a row that got old ON SCREEN too: each row carries when its list was made.
 *
 * The page asks again after `RENEW_WAIT_MS`, and once more after as long, that time at
 * `DIRECT`: an address with a copy of its own. While Podcast Index refuses or podping is
 * down the route answers `no-store`, so the CDN's copy never gets newer, and the short but
 * current answer reaches nobody through it.
 */
const FRESH_S = 30;
const RENEW_WAIT_MS = 5_000;
const FIRST_ON_AIR_S = 60 * 60;
const KEPT_ON_AIR_S = 5 * 60;
const PAYEE_MAX_S = 15 * 60;
const DIRECT = '?direct=1';

/** Read by `<HomePage>`'s back control — see `showOrigin` in lib/store.ts. */
const LIVE_ORIGIN = { path: '/live', label: 'live' };

type RssTab = 'live' | 'radio' | 'upcoming';

/** The two states a `<podcast:liveItem>` can be in that this page renders,
 *  plus 24/7 — a SUBDIVISION of live for stations (`LiveShow.alwaysOn`). Same
 *  vocabulary, glyphs and order as the Nostr strip, deliberately. */
const RSS_TABS = [
  { key: 'live', label: 'Live', icon: '●' },
  { key: 'radio', label: '24/7', icon: '📻' },
  { key: 'upcoming', label: 'Upcoming', icon: '◷' },
] as const;

/**
 * How many favorited feeds to ask about per poll.
 *
 * The server caps this again and is the authority; this one keeps the URL
 * short. A library of 227 favorites would otherwise build a query string of
 * every id, which the server would truncate anyway.
 *
 * A slice rather than the whole list, because each feed costs the route an
 * 8 MB-capped RSS read (and now and then a Podcast Index lookup), and one request must not
 * turn a big library into a hundred of those. Which slice is the interesting
 * part — see `favIds`.
 */
const MAX_FAVORITE_FEEDS = 20;

const NostrLiveStreams = dynamic(
  () => import('@/components/nostr-live-streams').then((m) => m.NostrLiveStreams),
  { ssr: false },
);

type LoadState = 'loading' | 'ok' | 'failed';

interface LiveShowsResponse {
  items: LiveShow[];
  unverifiedFeeds: number;
  truncated: boolean;
  /** Rows Podcast Index sent for `/episodes/live`, before any filter of ours. */
  rosterRows?: number;
  /** Those rows after the `status` test alone — the first of the two filters.
   *  It is here so the two can be told apart from the response body: with
   *  `rosterKept: 0`, a non-zero `rosterStatus` means the clock rule dropped
   *  them and a zero means the `status` test did. Diagnostic only; nothing on
   *  this page renders it. */
  rosterStatus?: number;
  /** Those rows after `getGlobalLiveItemsDetailed`'s two filters. */
  rosterKept?: number;
  /** Distinct feeds those kept rows named — the global roster's real size. */
  rosterFeeds?: number;
  /** Whether the podping live list answered (`lib/podping-live.ts`). `'off'`
   *  when the deploy has no `PODPING_VIEWER_URL`. */
  podping?: 'ok' | 'off' | 'failed';
  /** Feeds that list added beyond Podcast Index's roster. Diagnostic only. */
  podpingFeeds?: number;
  /** Of the visitor's own feeds, the ones that Podcast Index could not be asked about. */
  notAsked?: number[];
}

/** A row, and when the answer that named it was made. */
type Row = LiveShow & { madeMs: number };

/** One answer of the route: when it was made, and whether the CDN may keep it. */
type Answer = Omit<LiveShowsResponse, 'items'> & { items: Row[]; madeMs: number; kept: boolean };

async function askLive(query: string): Promise<Answer> {
  const res = await fetch(`/api/live-shows${query}`);
  if (!res.ok) throw new Error(String(res.status));
  const json: LiveShowsResponse = await res.json();
  const madeMs = Date.now() - (Number(res.headers.get('age')) || 0) * 1000;
  return {
    ...json,
    items: json.items.map((s) => ({ ...s, madeMs })),
    madeMs,
    kept: !/no-store/.test(res.headers.get('cache-control') ?? ''),
  };
}

const olderThan = (a: { madeMs: number }, seconds: number) => Date.now() - a.madeMs > seconds * 1000;

/** Rows, less the shows on air that are too old to be called so. */
const claims = (rows: Row[], onAirMaxS: number) =>
  rows.filter((s) => s.liveStatus !== 'live' || s.alwaysOn || !olderThan(s, onAirMaxS));

/** The shared list again, until it is a new one; the newest answer when none came. */
async function renewed(shared: Answer, wanted: () => boolean): Promise<Answer> {
  let last = shared;
  for (const query of ['', DIRECT]) {
    if (!olderThan(last, FRESH_S)) break;
    await new Promise((r) => setTimeout(r, RENEW_WAIT_MS));
    if (!wanted()) break;
    // `DIRECT` has a copy of its own, which can be the older one.
    const next = await askLive(query).catch(() => last);
    if (next.madeMs > last.madeMs) last = next;
  }
  return last;
}

export function LivePage() {
  const [data, setData] = useState<Answer | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  /** An old copy is on screen and the new list is on its way. */
  const [renewing, setRenewing] = useState(false);
  /** RETRY was pressed and has no answer yet. */
  const [retrying, setRetrying] = useState(false);
  /**
   * Upcoming items gathered across polls, keyed by feed and item.
   *
   * The rotating slice below means one response describes only the feeds it
   * happened to ask about, so replacing the list each time would make Upcoming
   * flicker between disjoint sets and never show more than one slice at once.
   * A schedule is stable for days, which is exactly what makes accumulating it
   * safe — and is why only PENDING is accumulated. Live is taken fresh from
   * every response, because "on air" is the one thing that is not stable and a
   * remembered live row would be the forgotten-flag bug all over again.
   *
   * Entries are replaced per feed rather than merged, so a show removed from
   * its own feed disappears the next time that feed is polled.
   */
  const [upcomingSeen, setUpcomingSeen] = useState<Record<number, Row[]>>({});
  const lastLoadRef = useRef(0);
  /** The load that may draw: a newer one, or leaving the page, ends the older one. */
  const runRef = useRef(0);
  /** The newest shared list so far. `null`: nothing is up, so an old copy may be painted. */
  const sharedRef = useRef<Answer | null>(null);
  /** The address to ask next: `DIRECT` while the CDN's own copy does not get newer. */
  const addressRef = useRef('');
  /** What the visitor's own feeds last said, and which feeds that was, kept while a new
   *  answer is on its way. */
  const mineRef = useRef<{ feeds: Set<number>; items: Row[] }>({ feeds: new Set(), items: [] });
  /** The feeds an OLD copy named: the next list replaces their rows, also with nothing. */
  const oldFeedsRef = useRef<number[]>([]);
  /** The tab this load landed on (`landed`, below). */
  const landedRef = useRef<RssTab | null>(null);
  /** The card at the top of the screen, and where it stood before the rows changed. */
  const anchorRef = useRef<{ card: Element; top: number } | null>(null);
  /**
   * `null` until the reader picks one, so the default can follow the content
   * without overriding a choice they made.
   */
  const [rssTab, setRssTab] = useState<RssTab | null>(null);

  /**
   * Every favorited feed that could plausibly carry a live item, newest first.
   *
   * TWO FILTERS, AND THE SECOND IS THE ONE THAT MAKES THIS AFFORDABLE.
   *
   * `id` is 0 until this device has resolved the guid through Podcast Index, so
   * an unresolved favorite has no feed id to look up and is dropped rather than
   * sent as a zero the route would reject. Favorites work signed out, so none
   * of this is gated on `identity`.
   *
   * Then: **a music album never publishes a `<podcast:liveItem>`.** A library
   * this app is built for is mostly albums and tracks, so filtering by medium
   * typically removes the large majority of a big list before anything is
   * asked about — turning "check my favorites" from a hundred feed reads into a
   * handful. `medium` is absent when unknown, and unknown is KEPT: absent means
   * "not resolved yet", never "not a podcast", and dropping those would quietly
   * exclude every favorite PI has not answered for.
   */
  // The map is selected and the string derived from it in a memo, NOT derived
  // inside the selector: a selector runs on every store write, and <Player> in
  // the root layout writes `positionSec` once a second while audio plays. The
  // returned string compared equal so nothing re-rendered, but the
  // values→filter→sort→map→join ran at 1 Hz for the life of the page, scaling
  // with the library. The map's identity changes only when a favorite does.
  const favorites = useApp((s) => s.favorites);
  const favIdList = useMemo(
    () =>
      Object.values(favorites)
        .filter((f) => f.id > 0)
        .filter((f) => !f.medium || !(isMusicMedium(f) || isPlaylistMedium(f)))
        .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
        .map((f) => f.id)
        .join(','),
    [favorites],
  );

  /** Every favorite, for `favoritesFirst` — guids and resolved feed ids, any
   *  medium (sorting costs nothing, unlike the reads `favIdList` sends). */
  const favGuids = useMemo(() => new Set(Object.keys(favorites)), [favorites]);
  const favIds = useMemo(
    () => new Set(Object.values(favorites).map((f) => f.id).filter((id) => id > 0)),
    [favorites],
  );

  const identity = useApp((s) => s.identity);
  const boostsTick = useApp((s) => s.boostsTick);

  /**
   * Shows this device has actually boosted, newest first.
   *
   * A stronger signal than a favorite, and free: `bmb:boosts:<npub>` is already
   * on the device, already newest-first and already capped. Somebody who sent
   * sats to a show was listening to it, which is a better predictor of caring
   * when it next goes live than a heart pressed once — and the two lists
   * overlap less than you would think, because boosting does not favorite.
   *
   * Re-read whenever a boost is sent or the identity changes, the same shape
   * `<GlobalNostrFeed>` uses. Per-npub isolation is `storage.boosts`' job.
   *
   * The global version of this list — every show ANYONE has boosted — is public
   * data the read index already holds: boost notes carry
   * `['i', 'podcast:guid:<uuid>']` and `ingest.ts` indexes that tag. It would
   * need a "distinct recently-referenced guids" query, which does not exist
   * (`notesByIdentifier` answers the opposite question), and `services/nostr-
   * index` does not deploy on merge. Named in docs/feeds.md rather than built
   * here.
   */
  const boostIdList = useMemo(
    () =>
      storage.boosts
        .get(identity?.npub)
        .map((b) => b.podcastId)
        .filter((id): id is number => typeof id === 'number' && id > 0)
        .join(','),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [identity?.npub, boostsTick],
  );

  /**
   * The two lists unioned, favorites first, deduped.
   *
   * Favorites lead because a heart is a statement about the future — "tell me
   * when this is on" — where a boost is a record of the past. Both are the same
   * kind of claim once they reach the route: feed ids to go and read.
   */
  const favPool = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of [...favIdList.split(','), ...boostIdList.split(',')]) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out.join(',');
  }, [favIdList, boostIdList]);

  /**
   * Which slice of that pool this poll asks about.
   *
   * A library bigger than one request can carry would otherwise mean the same
   * twenty feeds are checked forever and everything past them is permanently
   * invisible — which is the complaint this exists to answer. The cursor
   * advances each poll, so a list of any size is fully covered within a few
   * minutes of the page being open, at a constant cost per request.
   *
   * It rides in a ref rather than state: advancing it must not itself trigger
   * a render, and `load` reads it at call time.
   */
  const cursorRef = useRef(0);

  /**
   * The pool, held for `load` to read at call time.
   *
   * Deliberately NOT a dependency of `load`. The slice this poll asks for
   * depends on the cursor, which every poll advances — so computing it during
   * render would make `load` a new function each time, and the effect below
   * would tear down and rebuild the interval and both listeners on every tick.
   * Reading it here keeps `load` stable for the life of the component.
   */
  const favPoolRef = useRef(favPool);
  favPoolRef.current = favPool;

  /**
   * Pool feeds the LAST response found on air, re-asked on every poll.
   *
   * The rotation alone made a live favorite blink. Live is taken fresh from
   * each response (see `upcomingSeen`), and a response only describes the
   * slice it asked for — so with a pool of three windows, a show broadcasting
   * the whole time was on the page for one poll in three. Reported as
   * *"Homegrown Hits isn't showing up in the live tab but it's live when I
   * search for it"*: the show page reads the feed directly, this page reads it
   * one minute in N.
   *
   * Pinning keeps "live is only what the latest response said" true, because a
   * pinned feed IS in the latest response. It leaves the moment a response
   * that asked about it carries no live row for it, so a finished broadcast
   * costs one extra read, never a stale row.
   */
  const liveFavRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    lastLoadRef.current = Date.now();
    const run = ++runRef.current;
    const wanted = () => run === runRef.current;

    /** The rows of a shared list and of the visitor's own feeds, as old as they are now. */
    const rowsOf = (shared: Answer, onAirMaxS: number) => {
      const mine = mineRef.current;
      const listed = claims(shared.items, onAirMaxS);
      const entries = new Set(listed.filter((s) => s.ownRank !== undefined).map((s) => s.feedId));
      // A feed of the visitor's own that was just read speaks for itself over an old copy.
      const rows = olderThan(shared, FRESH_S)
        ? listed.filter((s) => entries.has(s.feedId) || !mine.feeds.has(s.feedId))
        : listed;
      const inShared = new Set(rows.map((s) => s.feedId));
      return { inShared, items: [...rows, ...claims(mine.items, KEPT_ON_AIR_S).filter((s) => !inShared.has(s.feedId))] };
    };

    // Drawn again before anything is asked: a row that got old on screen (the page was in the
    // background) closes its PLAY now, not when the answer comes.
    const onScreen = sharedRef.current;
    setData((d) => d && { ...d });
    // Nothing on screen that can be played: paint what there is, old or new. Else the rows
    // there are newer than an old copy, and the new list is waited for.
    const first = !onScreen || olderThan(onScreen, PAYEE_MAX_S);

    /** Put one state of the page up: the shared list, and what the visitor's own feeds said. */
    const draw = (shared: Answer, asked: number[], onAirMaxS: number) => {
      const old = olderThan(shared, FRESH_S);
      const { inShared, items } = rowsOf(shared, onAirMaxS);
      // Every feed this answer describes — asked about, or carrying any
      // row — gets its upcoming list REPLACED, including with nothing. An
      // append here added a roster show again on every poll (3, 6, 9 on
      // production, 2026-11-14). See `mergeUpcomingSeen`.
      // An entry of Chad's list (no guid) is left out: its feed did not say that row, so it
      // neither replaces the feed's schedule nor pins the feed below. A feed's own station
      // that stands in an entry's place (`ownRank` and a guid) counts.
      const said = items.filter((s) => s.ownRank === undefined || !!s.guid);
      const replaced = [...asked, ...oldFeedsRef.current];
      oldFeedsRef.current = old ? shared.items.map((s) => s.feedId) : [];
      setUpcomingSeen((prev) => mergeUpcomingSeen(prev, replaced, said));
      // Re-pin from what this answer said about the feeds it describes.
      const liveNow = new Set(
        said.filter((s) => s.liveStatus === 'live').map((s) => String(s.feedId)),
      );
      const pool = new Set(favPoolRef.current.split(','));
      for (const id of new Set([...asked, ...inShared].map(String))) {
        if (liveNow.has(id) && pool.has(id)) liveFavRef.current.add(id);
        else liveFavRef.current.delete(id);
      }
      const cards = window.scrollY > 0 ? [...document.querySelectorAll('main article')] : [];
      const card = cards.find((a) => a.getBoundingClientRect().bottom > 0);
      anchorRef.current = card ? { card, top: card.getBoundingClientRect().top } : null;
      // The tab of the first paint holds, but an old copy has no say in where a reader who
      // has not moved yet lands: it knows nothing of a show that began since.
      if (!first || (!old && sharedRef.current !== shared && !window.scrollY)) landedRef.current = null;
      sharedRef.current = shared;
      setData({ ...shared, items });
    };

    try {
      let shared = await askLive(addressRef.current);
      if (!wanted()) return;
      const wasOld = olderThan(shared, FRESH_S);
      const newList = async () => {
        if (!wasOld) return;
        const next = await renewed(shared, wanted);
        if (!wanted()) return;
        shared = next;
        // An answer the CDN may not keep, or none: its copy stays as old as it is.
        addressRef.current = next.kept && !olderThan(next, FRESH_S) ? '' : DIRECT;
      };
      if (!wasOld && shared.kept) addressRef.current = '';
      // Never an older list than the one on screen.
      const newer = (a: Answer) => (onScreen && onScreen.madeMs > a.madeMs ? onScreen : a);
      // The longer limit is for a list this page did not have yet. While the route fails, the CDN
      // gives the same copy at each poll, and it may not bring back a show on air that left.
      // `Age` is in whole seconds, so two reads of one copy differ a little.
      const known = !!onScreen && shared.madeMs < onScreen.madeMs + 10_000;
      let onAirMaxS = first && !known ? FIRST_ON_AIR_S : KEPT_ON_AIR_S;
      if (first) {
        shared = newer(shared);
        draw(shared, [], onAirMaxS);
      } else {
        await newList();
        if (!wanted()) return;
        shared = newer(shared);
      }

      // The visitor's own feeds, less those a new shared list just described: asking for these
      // again would read each feed twice. An old list describes nobody.
      const described = new Set(
        olderThan(shared, FRESH_S) ? [] : shared.items.map((s) => String(s.feedId)),
      );
      const all = favPoolRef.current.split(',').filter((id) => id && !described.has(id));
      // A pinned feed that left the pool (un-favorited) is not asked about.
      const inPool = new Set(all);
      const pinned = [...liveFavRef.current]
        .filter((id) => inPool.has(id))
        .slice(0, MAX_FAVORITE_FEEDS);
      const pinnedSet = new Set(pinned);
      const rest = all.filter((id) => !pinnedSet.has(id));
      const slots = MAX_FAVORITE_FEEDS - pinned.length;
      // Wrapped so the window is contiguous around the end of the list.
      const rotating =
        rest.length <= slots
          ? rest
          : [...rest, ...rest].slice(cursorRef.current % rest.length, (cursorRef.current % rest.length) + slots);
      const asked = [...pinned, ...rotating];
      let mineFailed = false;
      /** Asked for, and the route could not ask Podcast Index about them (`notAsked`). */
      let unheard = new Set<number>();
      let mineCame = !asked.length;
      const ownFeeds = async () => {
        if (!asked.length) {
          mineRef.current = { feeds: new Set(), items: [] };
          return;
        }
        try {
          const { items, notAsked = [] } = await askLive(`?feeds=${asked.join(',')}&only=feeds`);
          if (!wanted()) return;
          // This answer says nothing about those: what they said last time stays.
          unheard = new Set(notAsked);
          mineRef.current = {
            feeds: new Set(asked.map(Number).filter((id) => !unheard.has(id))),
            items: [...items, ...mineRef.current.items.filter((s) => unheard.has(s.feedId))],
          };
          mineCame = true;
          // Advance to the next window for the poll after this one — by the
          // rotating slots actually used, so pinned feeds do not skip anybody.
          cursorRef.current += rotating.length;
        } catch {
          // The rows these feeds gave last time stay, and the page says that it could not ask.
          mineFailed = true;
        }
      };
      const drawMine = () => {
        if (wanted()) draw(shared, mineFailed ? [] : asked.map(Number).filter((id) => !unheard.has(id)), onAirMaxS);
      };
      if (first && wasOld) {
        // Side by side, each drawn when it comes: a slow feed of the visitor's own must not
        // keep an ended show on screen.
        setRenewing(true);
        const oldRows = shared.items;
        await Promise.all([
          ownFeeds().then(drawMine),
          newList().then(() => {
            if (!wanted()) return;
            setRenewing(false);
            onAirMaxS = KEPT_ON_AIR_S;
            // What the old copy said of the feeds that still have to answer stays until they do,
            // and so does what it said of a feed that nobody could ask about.
            const { feeds, items } = mineRef.current;
            if (mineCame || !items.length) {
              const waiting = mineCame ? unheard : new Set(asked.map(Number));
              const kept = oldRows.filter((s) => s.guid && waiting.has(s.feedId) && !items.some((i) => i.feedId === s.feedId));
              mineRef.current = { feeds: mineCame ? feeds : new Set(), items: [...items, ...kept] };
            }
            draw(shared, [], onAirMaxS);
          }),
        ]);
      } else {
        await ownFeeds();
        drawMine();
      }
      if (!wanted()) return;
      setState(mineFailed || unheard.size || olderThan(shared, KEPT_ON_AIR_S) ? 'failed' : 'ok');
    } catch {
      if (!wanted()) return;
      // Keep whatever we already painted. A retry that fails must not empty a
      // section — the rows on screen were true when they arrived, and the
      // common failure here is a PI 429 that clears within the minute. A show on air is
      // the exception: past `KEPT_ON_AIR_S` nobody knows that it still is.
      const last = sharedRef.current;
      if (last) setData({ ...last, items: rowsOf(last, KEPT_ON_AIR_S).items });
      setState('failed');
    } finally {
      if (wanted()) setRenewing(false);
    }
  }, []);

  function retry() {
    if (retrying) return;
    setRetrying(true);
    void load().finally(() => setRetrying(false));
  }

  // Rows that came in above the card at the top of the screen push it down. Put it back
  // where it stood. Safari has no scroll anchoring of its own, and a browser that has one
  // did it already, so the difference is 0 there.
  useLayoutEffect(() => {
    const at = anchorRef.current;
    anchorRef.current = null;
    if (!at?.card.isConnected) return;
    const moved = at.card.getBoundingClientRect().top - at.top;
    if (Math.abs(moved) > 1) window.scrollBy({ top: moved, behavior: 'instant' });
  }, [data]);

  useEffect(() => {
    void load();
    const maybeLoad = () => {
      if (document.hidden) return;
      if (Date.now() - lastLoadRef.current < REFRESH_MIN_MS) return;
      void load();
    };
    const timer = setInterval(maybeLoad, REFRESH_MS);
    document.addEventListener('visibilitychange', maybeLoad);
    window.addEventListener('focus', maybeLoad);
    return () => {
      runRef.current += 1;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', maybeLoad);
      window.removeEventListener('focus', maybeLoad);
    };
  }, [load]);

  const items = data?.items ?? [];
  // Live: only ever what the latest response said. Upcoming: everything seen
  // across the rotation, soonest first.
  //
  // A 24/7 station is live too, but it is not a show on air. Measured
  // 2026-11-14: nineteen stations and no broadcast, and the Live tab said 19.
  // They get their own tab so `● LIVE` keeps meaning "somebody started a show".
  //
  // The visitor's own favorites lead each list (`favoritesFirst`). They only
  // move up: every visitor gets the same rows.
  const onAir = favoritesFirst(
    items.filter((s) => s.liveStatus === 'live' && !s.alwaysOn).sort(compareLiveShows), favGuids, favIds,
  );
  // The 24/7 tab has its own order (`orderStations`): Chad's pinned entry, the visitor's
  // favorites, the rest of his list, then the newest start first.
  const stations = orderStations(
    items.filter((s) => s.liveStatus === 'live' && s.alwaysOn), favoriteShowTest(favGuids, favIds),
  );
  const upcoming = favoritesFirst(
    Object.values(upcomingSeen)
      .flat()
      .sort((a, b) => (a.liveStartTime ?? 0) - (b.liveStartTime ?? 0)),
    favGuids, favIds,
  );
  const unverified = data?.unverifiedFeeds ?? 0;

  /**
   * The global roster named nobody, so this page cannot speak for the world.
   *
   * MEASURED, not hypothetical. On 2026-09-14, with three podping shows on air,
   * `/api/live-shows` answered `rosterFeeds: 0` — and the section said "Nothing
   * is broadcasting on RSS right now." over a reader's own favorites, which
   * were the only reason any row appeared at all. A visitor with no favorites
   * got the sentence and an empty grid.
   *
   * That sentence is a CLAIM ABOUT THE WORLD, and this is the `<FavoritesPage>`
   * failure arriving on a new surface: a surface may only say "there is
   * nothing" once a read that could have found something has answered. Podcast
   * Index holds the only global list of live items, so when it names no feed,
   * the honest statement is about our REACH, which is what the Upcoming caption
   * has always said and Live never did.
   *
   * `undefined` is NOT blind. An older deploy sends no such field, and a
   * `?? 0` there would make every one of those responses claim blindness — so
   * the test is an explicit `=== 0`, and an absent field keeps the old wording.
   */
  //
  // The podping list is a second global list. When it answered, the page is
  // not blind even if Podcast Index named nobody: a show that went live sent
  // a podping, and that list would hold it.
  const rosterBlind = data?.rosterFeeds === 0 && data?.podping !== 'ok';

  /**
   * Land on content, without hiding the state.
   *
   * Opening on an empty Live tab while four shows sit one press away is a bad
   * first screen, and defaulting to Upcoming instead would normally cost the
   * reader the answer to "is anything on right now". It does not here, because
   * the `● LIVE 0` tab is still on screen saying exactly that — in less space
   * than the sentence would take. An explicit choice always wins.
   */
  //
  // Stations come LAST in that order: a show starting tonight is more news than
  // a channel that is always on, so 24/7 is the landing tab only when it is the
  // only content there is. A press on 24/7 is honoured until the tab empties
  // and disappears, and then the default takes over again.
  const rssDefault: RssTab =
    onAir.length > 0 ? 'live'
      : upcoming.length > 0 ? 'upcoming'
        : stations.length > 0 ? 'radio'
          : 'live';
  // While the page loads, the tab it landed on stays while it has a row: a favorite that the
  // second answer finds on air shows as `● LIVE 1`, and does not swap the list under a
  // finger. The next poll lands again.
  const counts: Record<RssTab, number> = { live: onAir.length, radio: stations.length, upcoming: upcoming.length };
  if (!landedRef.current || !counts[landedRef.current]) landedRef.current = counts[rssDefault] ? rssDefault : null;
  const landed = landedRef.current ?? rssDefault;
  const rssActive: RssTab =
    rssTab === 'radio' && stations.length === 0 ? landed : rssTab ?? landed;

  // A heading over nothing is its own small lie — it says "here is the RSS
  // list" and then shows blank. The groups inside already refuse to speak when
  // the route has not answered, so the SECTION has to make the same decision
  // one level up, or it renders an orphan title over the gap where the list
  // would be. Failed with nothing in hand is the case: the banner above
  // already says why, and repeating it as an empty section adds no information.
  const rssSpeaks = state !== 'failed' || items.length > 0;
  // An old copy cannot say that nothing is on.
  const groupState: LoadState = renewing && state === 'ok' ? 'loading' : state;

  return (
    <>
      <AppHeader />
      {/* No bottom padding: the layout footer is the one clearance for the
          mini-player and the dock — see docs/ui.md's dock section. A second
          one here made /live scroll with nothing on air. */}
      <main className="max-w-7xl mx-auto px-safe pt-8">
        {/* The tab's word and the yellow dot, as on every other tab. */}
        <h1 className="headline text-2xl sm:text-3xl mb-1">live<span className="text-bolt">.</span></h1>
        <p className="text-muted text-sm mb-2">
          Podcast shows broadcasting right now, and live streams on Nostr.
        </p>
        {/* Always there, so the list does not move when the line comes or goes. */}
        <p role="status" className="text-muted text-xs h-4 mb-2">
          {renewing ? 'Checking for new shows…' : ''}
        </p>

        {/* Degraded, and said out loud. A guard that silently withholds is
            indistinguishable from a broken one, so this sits ABOVE the
            sections where no fold can hide it. */}
        {state === 'failed' && (
          <div className="card p-3 mb-6 text-sm flex items-center justify-between gap-3 flex-wrap">
            <span className="text-muted">
              Couldn&apos;t check what&apos;s on air just now — this list may be short or stale.
              {data && olderThan(data, PAYEE_MAX_S) && ' PLAY is off until a check works.'}
            </span>
            <button type="button" onClick={retry} aria-disabled={retrying} className="btn-ghost text-xs aria-disabled:opacity-50">
              {retrying ? 'CHECKING…' : '↻ RETRY'}
            </button>
          </div>
        )}

        {/* Section one. The heading matches `<NostrLiveStreams>`'s markup
            exactly — same level, same dot, same type — because the whole point
            of naming them by protocol is that the reader can see they are
            siblings rather than a list and a footnote. */}
        {/* `list-panel`: from `lg:` both sections sit on one solid panel, off
            the photo (globals.css, UI review finding 9). The title stays on it. */}
        <div className="list-panel">
        {rssSpeaks && (
        <section className="mb-10">
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            {/* The heading matches `<NostrLiveStreams>`'s markup exactly — same
                level, same dot, same type — because the whole point of naming
                them by protocol is that the reader can see they are siblings
                rather than a list and a footnote. */}
            <h3 className="font-display text-lg flex items-center gap-2">
              <span className="text-nostr animate-bolt text-sm">●</span>
              Live on RSS
            </h3>
            {/* LIVE AND UPCOMING ALWAYS. This section makes a claim the Nostr
                one does not: "nothing is broadcasting on RSS right now" is a
                statement about the world, and hiding the tab that carries it
                would take it off the page exactly when it is true. A count of 0
                on a visible tab says the same thing in less space. 24/7 is a
                subdivision of live, not a state, so — as on the Nostr strip —
                it appears only when a station is in it. */}
            <div className={LIVE_TABS}>
              {RSS_TABS.filter((t) => t.key !== 'radio' || stations.length > 0).map((t) => {
                const on = rssActive === t.key;
                const count = counts[t.key];
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setRssTab(t.key)}
                    aria-pressed={on}
                    className={`${LIVE_TAB} ${on ? '!border-nostr text-nostr' : 'text-muted'}`}
                  >
                    <span aria-hidden className="mr-1">{t.icon}</span>
                    {t.label}<LiveTabCount tab={t.key} count={count} of="show" />
                  </button>
                );
              })}
            </div>
          </div>

          {rssActive === 'live' ? (
            <ShowGroup
              shows={onAir}
              onOld={load}
              state={groupState}
              // The one place this page may say a list is empty. It is scoped
              // to RSS, and only spoken once the route has answered — see
              // ShowGroup. Which sentence it is depends on whether the global
              // roster answered at all: see `rosterBlind`.
              emptyLine={
                rosterBlind
                  ? 'No global list of live shows answered just now, so this only covers ' +
                    'the shows you have favorited or boosted.'
                  : 'Nothing is broadcasting on RSS right now.'
              }
              caption={
                rosterBlind && onAir.length > 0
                  ? 'No global list of live shows answered just now. These are from the shows ' +
                    'you have favorited or boosted, so others may be on air too.'
                  : undefined
              }
            />
          ) : rssActive === 'radio' ? (
            <ShowGroup
              shows={stations}
              onOld={load}
              state={groupState}
              // Never shown: the tab exists only while a station is in it.
              emptyLine={null}
              caption="Stations that broadcast around the clock. Some play recorded shows between live ones."
            />
          ) : (
            <ShowGroup
              shows={upcoming}
              onOld={load}
              state={groupState}
              // "That we can see", never "nothing is scheduled". This list is
              // what Podcast Index's live list and the shows you have
              // favorited or boosted carry — an empty one is a statement about
              // our reach, not about the world.
              emptyLine="Nothing scheduled that we can see."
              caption={
                favPool
                  ? 'Scheduled broadcasts we can find: shows on Podcast Index\'s live list, plus ' +
                    'the shows you have favorited or boosted. Your favorites come first.'
                  : 'Scheduled broadcasts we can find on Podcast Index\'s live list. Favorite a ' +
                    'show and its schedule shows up here too, at the top.'
              }
            />
          )}

          {/* Inside the section, because both describe THIS list. Between the
              two sections they sit directly above "Live on Nostr" and read as
              a caveat about the streams, which they are not. */}
          {unverified > 0 && (
            <p className="text-muted text-xs">
              {unverified === 1 ? '1 show could' : `${unverified} shows could`} not be checked
              against {unverified === 1 ? 'its' : 'their'} own feed just now, so{' '}
              {unverified === 1 ? 'it' : 'they'} may have finished.
            </p>
          )}

          {data?.truncated && (
            <p className="text-muted text-xs mt-1">
              More shows have live items than this page checks at once — the ones on air are
              checked first, newest broadcast before oldest.
            </p>
          )}
        </section>
        )}

        <div className="pt-4">
          <NostrLiveStreams />
        </div>
        </div>
      </main>
    </>
  );
}

function ShowGroup({
  heading,
  shows,
  onOld,
  state,
  emptyLine,
  caption,
}: {
  /** A sub-heading inside a protocol section. Omitted for the section's own
   *  primary list, which the section heading already names. */
  heading?: string;
  shows: Row[];
  /** A PLAY press on a row that got too old since it was drawn: ask again. */
  onOld: () => void;
  state: LoadState;
  /** What to say when the route answered and this group is genuinely empty.
   *  `null` renders nothing — right for Upcoming, where silence is not a claim
   *  anybody is waiting on. */
  emptyLine: string | null;
  caption?: string;
}) {
  // Three ways to have no rows, and only ONE of them is a claim.
  //
  // `loading` with nothing in hand is skeletons, also while the second answer or the new
  // list behind an old copy is on its way. `failed` with nothing in hand
  // renders NOTHING — the degraded banner above the sections is the honest
  // answer, and saying "no shows are on air" over a request that never landed
  // is the `<FavoritesPage>` failure exactly: it withholds while asserting the
  // opposite, and it self-corrects, so nobody presses a second time.
  //
  // Only `ok` may speak. This was written the obvious way first — a single
  // `unsettled` flag that folded `failed` in with `ok` — and running the app
  // with no Podcast Index credentials is what showed it, because that is the
  // one configuration where the route always fails.
  const canClaimEmpty = state === 'ok';
  const showSkeletons = !shows.length && state === 'loading';

  if (!showSkeletons && !shows.length && !(canClaimEmpty && emptyLine)) return null;

  return (
    <div className="mb-6">
      {heading && <h4 className="font-display text-sm text-muted mb-1">{heading}</h4>}
      {caption && <p className="text-muted text-xs mb-3 max-w-2xl">{caption}</p>}

      {showSkeletons ? (
        <div className={LIVE_GRID}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="card h-28 animate-pulse opacity-40" />
          ))}
        </div>
      ) : shows.length ? (
        <div className={LIVE_GRID}>
          {shows.map((s) => (
            // Keyed by guid where the publisher gave one, because the id a row
            // carries can legitimately change between polls: a verified row is
            // the RSS item, an unverified one is Podcast Index's record.
            // An entry of Chad's own list has no guid, so its feed id and name.
            <ShowCard key={s.guid ?? `${s.feedId}:${s.title}`} show={s} onOld={onOld} />
          ))}
        </div>
      ) : (
        <p className="text-muted text-sm">{emptyLine}</p>
      )}
    </div>
  );
}

function ShowCard({ show: row, onOld }: { show: Row; onOld: () => void }) {
  const router = useRouter();
  const play = useApp((s) => s.play);
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const current = useApp((s) => s.current);
  const isPlaying = useApp((s) => s.isPlaying);

  // Past `PAYEE_MAX_S` the row may not say who is paid, and cannot be played.
  const closed = olderThan(row, PAYEE_MAX_S);
  const show: Row = closed ? { ...row, value: null, valueUnread: true } : row;
  const episode = liveShowToEpisode(show);
  const podcast = liveShowToPodcast(show);
  const pending = show.liveStatus === 'pending';
  const playable = !pending && !!show.enclosureUrl && !closed;
  // A station of Chad's own list has no guid: its stream address is its name.
  const isCurrent = !!current && (show.guid
    ? current.episode.guid === show.guid
    : !!show.alwaysOn && !current.episode.guid && current.episode.enclosureUrl === show.enclosureUrl);
  // A station with no feed has no show page to open.
  const hasShow = show.feedId > 0;

  // `payableValue` rather than `episode.value ?? podcast.value`: one expression
  // decides who a boost pays, everywhere. It falls through to the feed's own
  // block here, which is correct — for a live item the container IS the parent.
  const boostable = hasValueRecipients(payableValue(episode, podcast));

  /**
   * Open the show. Store first, then navigate — never `/?podcast=<guid>`.
   *
   * `<HomePage>`'s restore effect early-returns whenever a selection already
   * exists, and the store is module-level, so a URL handoff is silently ignored
   * for anyone who opened a show earlier in the session.
   */
  function openShow() {
    selectPodcast(podcast);
    // AFTER selectPodcast — that action clears `showOrigin`, so setting it
    // first would set a field the next line wipes.
    setShowOrigin(LIVE_ORIGIN);
    router.push('/');
  }

  /**
   * ▶ PLAY and the art: play the broadcast AND open its show — the hand-off
   * above, so the address becomes the show's own (`/?podcast=<guid>`, written
   * by `<HomePage>`'s mirror through `viewUrl`, the same param `showShareUrl`
   * writes) and Back returns here.
   *
   * Chad, 2026-12-02, listening to MMO live: "When you bring up a live to
   * listen to, instead of the URL having boostmebitch.com/live, can it have
   * the actual page like the share button on the page has?" PLAY used to
   * leave the address on `/live`, so a copy or a reload of it lost the show.
   * A Nostr card already works this way: it opens `/stream/<naddr>`.
   *
   * `play` first, in the same press: the element starts inside the click,
   * and `router.push` is a transition that renders after it. The player is
   * NOT expanded here — a view pushed onto `/` above the player's own history
   * entry is the known gap in docs/ui.md, and the mini-bar opens it.
   */
  function playAndOpen() {
    if (!playable) return;
    // Old since it was drawn, for example after the computer slept with the page in view.
    if (olderThan(row, PAYEE_MAX_S)) return onOld();
    play(episode, podcast);
    if (hasShow) openShow();
  }

  return (
    <LiveCard
      image={show.image}
      artwork={show.feedImage}
      title={show.feedTitle ?? show.title}
      seed={show.podcastGuid ?? String(show.feedId)}
      onArtClick={playable ? playAndOpen : undefined}
      artLabel={playable ? `Play ${show.title}` : undefined}
      badges={
        <>
          <LiveBadge status={show.liveStatus} />
          {!show.verified && (
            <span
              className="stamp shrink-0 whitespace-nowrap text-muted border-line"
              title="This show's own feed did not answer, so this is Podcast Index's word alone."
            >
              UNCHECKED
            </span>
          )}
        </>
      }
      heading={
        /* The SHOW is the primary line. On a directory the reader is scanning
           for the show; on the show's own page the episode is the subject. */
        hasShow ? (
          <button
            type="button"
            onClick={openShow}
            className="block text-left w-full truncate font-medium hover:text-bolt transition"
            title={`Open ${show.feedTitle ?? show.title}`}
          >
            {show.feedTitle ?? show.title}
          </button>
        ) : (
          <p className="truncate font-medium" title={show.title}>{show.title}</p>
        )
      }
      sub={
        show.feedTitle && show.title !== show.feedTitle ? (
          <p className="text-muted text-xs truncate">{show.title}</p>
        ) : undefined
      }
      meta={
        // Not on a station: "started" months ago reads as broken (Chad, 2026-12-22).
        show.liveStartTime != null && !show.alwaysOn ? (
          <p className={`text-xs font-mono ${pending ? 'text-bolt' : 'text-nostr'}`}>
            {pending ? 'starts' : 'started'} {fmtLiveTime(show.liveStartTime)}
          </p>
        ) : undefined
      }
      actions={
        <>
          <button
            type="button"
            onClick={playAndOpen}
            disabled={!playable}
            className={LIVE_PLAY}
            title={pending ? 'Not started yet' : closed ? 'Checking this show first' : undefined}
          >
            {isCurrent && isPlaying ? '❚❚ PLAYING' : '▶ PLAY'}
          </button>
          {/* Both self-gate on a missing podcastGuid and render nothing, which
              is what an unverified row needs: a dead control is worse than no
              control. There is deliberately NO boost button here — a live music
              show's payee moves per track, and only the player follows it. */}
          <FavHeart podcast={podcast} size="sm" nameTarget />
          <CopyLinkButton
            url={showShareUrl({ podcastGuid: show.podcastGuid })}
            title="Copy link to this show"
            className={LIVE_ACTION}
          />
          {boostable && <span className="stamp text-bolt border-bolt/60">V4V</span>}
        </>
      }
    />
  );
}
