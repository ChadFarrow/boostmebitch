'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { detailPathFor } from '@/lib/tabs';
import { rememberListPlace } from '@/lib/list-place';
import { PodcastResults } from '@/components/lists';
import { RowFooter } from '@/components/lists/moved-offer';
import { PhoneShort } from '@/components/phone-short';
import { useApp } from '@/lib/store';
import { playlistAuthor } from '@/lib/use-blocked';
import {
  MUSICL_PUBLISHER_URL,
  COMMUNITY_COLLECTION_URL,
  COMMUNITY_COLLECTION_TITLE,
  loadCollected,
  loadCollection,
  playlistTrackCounts,
  playlistsNotInPi,
  type CollectedRows,
} from '@/lib/playlist-collection';
import {
  COMMUNITY_PLAYLISTS_ON,
  COMMUNITY_PLAYLIST_APPS,
  COMMUNITY_PLAYLIST_SOURCES,
  communityIdFromFeedUrl,
} from '@/lib/curated-playlists';
import { useGuestKey } from '@/lib/community/use-guest-key';
import { YourPlaylists } from '@/components/community/your-playlists';
import { NostrPlaylistRows } from '@/components/community/nostr-playlist-rows';
import { NOSTR_PLAYLISTS_ON } from '@/lib/nostr-playlists-flag';
import { BRAND } from '@/lib/brand';
import { curatedSourceFor, feedUrlKey, groupCommunityRows, groupFound, isPlaylistMedium } from '@/lib/util';
import type { Podcast } from '@/lib/types';

/** Read by `<HomePage>`'s back control — see `showOrigin` in lib/store.ts. */
const PLAYLISTS_ORIGIN = { path: '/playlists', label: 'music playlists' };

/**
 * The collections this page shows, in order.
 *
 * Two, and they are separate SHAPES as well as separate headings: the first is
 * a real publisher feed, so a playlist added there appears the same day with no
 * deploy; the second is a curated URL list, because its playlists have other
 * authors and no publisher feed lists them together. Naming them here rather
 * than inlining two copies of the section is what stops the count line, the
 * shortfall line and the retry drifting apart between them — the fault this
 * module's own header records from when one file held two copies of the fetch.
 */
const SECTIONS: readonly { url: string; heading: string; blurb: string }[] = [
  // Community first, the curated music-show playlists below it (Chad, 2026-11-15).
  {
    url: COMMUNITY_COLLECTION_URL,
    heading: COMMUNITY_COLLECTION_TITLE,
    // "Listeners", never "other people": entry 2 of COMMUNITY_PLAYLIST_URLS is
    // ChadF's own, made on v4vmusic. The groups under it name the app each
    // playlist was made on (`communityGroups`), so the blurb need not, and it
    // stays true with the maker switch off, when only the outside apps show.
    blurb: 'Made by listeners, sorted by the app each one was made on.',
  },
  {
    url: MUSICL_PUBLISHER_URL,
    // Named for what it holds, never for its curator: "ChadF's music playlists"
    // read as a personal section of the owner's that every visitor sees (Chad,
    // 2026-12-14). The visitor's OWN playlists are "Your music playlists" at the
    // top; the credit for this list is in the blurb.
    heading: 'Curated music playlists',
    blurb: 'Songs played on Podcasting 2.0 music shows, a playlist per show, plus a few more. Picked by ChadF, and the list updates itself.',
  },
];

/**
 * One collection's rows, its count, and how much of it is missing.
 *
 * Held per section rather than merged into one list, because every number on
 * screen is a claim about a NAMED collection: merging them would let one feed's
 * outage print a short total over the other's complete one, with nothing saying
 * which half was short.
 */
interface SectionState {
  playlists: Podcast[] | null;
  /**
   * How many entries the collection NAMES, which is not always how many
   * resolved. See `loadCollection`: a child Podcast Index cannot answer for and
   * whose RSS also fails to read is dropped, silently and on purpose, so one
   * dead entry does not cost the reader the others. Holding this is what stops
   * the count line stating the survivors as the whole.
   */
  listed: number;
  /**
   * Podcast Index was rate limiting, so these rows were read from the feeds'
   * own RSS. The list is COMPLETE and the documents are authoritative; what is
   * missing is PI's id and guid, so `<FavHeart>` offers only the device-only
   * favorite (filled when the feed URL is already a favorite) for one
   * load and the rows must not claim `NOT IN PI` about feeds nobody asked about.
   */
  noPi: boolean;
  loading: boolean;
  failed: boolean;
  /** Community only: the store of BMB-made playlists could not be read. */
  storeDown: boolean;
  /** Community only: this deploy has no store at all (`Collection.storeOff`). */
  storeOff: boolean;
  /** Community only: how many rows, from the front, came from the store (`Collection.stored`). */
  stored: number;
  /** Community only: the feeds their owner deleted (`Collection.gone`): not missing, not counted. */
  gone: readonly string[];
}

const INITIAL: SectionState = {
  playlists: null, listed: 0, noPi: false, loading: true, failed: false, storeDown: false, storeOff: false, stored: 0, gone: [],
};

/**
 * The curated playlist collections, as a page.
 *
 * Four states per section, and conflating any two of them reproduces a bug this
 * repo has already paid for twice (`<EmptyLibrary>`, and the favorites degraded
 * read): loading is not empty, a failed load is not "this collection lists
 * nothing", and no count may be printed over either — "0 playlists" above a load
 * error states as fact the very thing we just said we could not determine.
 *
 * `collected`: a source of the playlist search is on here (read by the server page). Off,
 * the page asks nothing about found playlists and draws nothing for them.
 */
export function PlaylistsPage({ collected = false }: { collected?: boolean }) {
  const [sections, setSections] = useState<readonly SectionState[]>(
    () => SECTIONS.map(() => INITIAL),
  );
  /**
   * feed URL → deduped track count, filled in after the rows paint.
   *
   * One map for the whole page, keyed by feed URL, so a playlist listed by both
   * collections is counted once. A row missing from this map renders NO count,
   * which covers both "still asking" and "never got an answer". Those are the
   * same thing on screen and deliberately so: the alternative is a number we did
   * not learn.
   */
  const [counts, setCounts] = useState<Record<string, number>>({});
  /**
   * feed URL -> the keys its `<podcast:txt purpose="npub">` names as its maker,
   * from the same `/api/playlist-counts` answers as `counts`. A curated row that
   * names the signed-in key is listed under "Your music playlists" too (Chad,
   * 2026-12-14: the Nate Johnivan playlist, made by a script, is his).
   */
  const [makers, setMakers] = useState<Record<string, string[]>>({});
  /** Count requests still out: "Your music playlists" says "none yet" only after them. */
  const [countsOut, setCountsOut] = useState(0);
  const selectPodcast = useApp((s) => s.selectPodcast);
  const setShowOrigin = useApp((s) => s.setShowOrigin);
  const identity = useApp((s) => s.identity);
  const blocked = useApp((s) => s.mutedPubkeys);
  // The guest key's public half (never made here): a playlist made with no account is still editable.
  const guest = useGuestKey();
  const router = useRouter();

  const patch = useCallback((i: number, next: Partial<SectionState>) => {
    setSections((prev) => prev.map((s, j) => (j === i ? { ...s, ...next } : s)));
  }, []);

  const load = useCallback(async (i: number) => {
    patch(i, { loading: true, failed: false });
    // The rows BMB hosts paint as soon as the store answers, under the
    // "loading playlists…" count, and only into an EMPTY section: on a retry the
    // rows already on screen stay until the whole collection is back.
    const collection = await loadCollection(SECTIONS[i].url, (stored) => {
      setSections((prev) => prev.map((st, j) => (j === i && st.playlists === null ? { ...st, playlists: stored, stored: stored.length } : st)));
    });
    if (!collection) {
      // Keep whatever is already on screen. A retry that fails must not empty a
      // list the visitor can still read.
      patch(i, { loading: false, failed: true });
      return;
    }
    patch(i, {
      loading: false,
      playlists: collection.feeds,
      listed: collection.listed,
      noPi: collection.couldNotAskPi,
      storeDown: collection.storeDown === true,
      storeOff: collection.storeOff === true,
      stored: collection.stored ?? 0,
      gone: collection.gone ?? [],
    });
  }, [patch]);

  useEffect(() => { SECTIONS.forEach((_, i) => void load(i)); }, [load]);

  /** The found playlists (docs/feeds.md, "Collected playlists"): null until they answer, `failed` when they did not. */
  const [found, setFound] = useState<CollectedRows | 'failed' | null>(null);
  const loadFound = useCallback(async () => {
    setFound(null);
    const got = await loadCollected();
    setFound(got ?? 'failed');
  }, []);
  useEffect(() => { if (collected) void loadFound(); }, [collected, loadFound]);
  /**
   * The found rows that no section lists already, grouped by the app or site they come
   * from. A playlist is the same one by its feed address or by its GUID.
   */
  const foundGroups = useMemo(() => {
    // Not before the sections: a found row that a section lists would show, then go.
    if (!found || found === 'failed' || sections.some((x) => x.loading)) return [];
    return groupFound(
      found.rows.map(({ feed, from }) => ({ item: feed, from, url: feed.url, guid: feed.podcastGuid })),
      sections.flatMap((s) => s.playlists ?? []).map((p) => ({ url: p.url, guid: p.podcastGuid })),
    ).map(({ from, items }) => ({ from, feeds: items }));
  }, [found, sections]);

  /**
   * Track counts, AFTER the collections have painted: one `/api/playlist-counts`
   * request per section (`playlistTrackCounts`), never one per row.
   *
   * Deliberately not folded into `/api/publisher`: that route answers for any
   * publisher feed and would then read every child's RSS to serve a number only
   * this page shows. Deliberately not awaited before painting either — a count
   * is an annotation, and holding the covers back for it would trade the whole
   * page against a line of small text.
   *
   * **It used to be one `/api/playlist` request per row, capped at 12 for the
   * page**, because each spent the 30-per-minute allowance the visitor's next
   * TAP on a row needs (and a Podcast Index lookup). The page has 25 rows, so 13
   * printed no count, the whole Community section among them (Chad, 2026-11-28:
   * "some of the playlist on this page, don't have the number of tracks
   * listed"). The count route has its own allowance and asks PI nothing, so
   * there is no cap: every playlist row is asked about.
   *
   * **Per SECTION, so the request is the same for every viewer.** Sections land
   * in any order (and the stored rows paint before the curated half), so a page-
   * wide "everything not asked yet" would be a different set on every load and
   * a different cache entry. Within a section the set is fixed by its data: the
   * stored rows, then the rest of the section when it lands.
   *
   * **The dependency is a STRING.** `sections` is a new array on every `patch`,
   * and mount produces four of them, so depending on it would re-run this on
   * every arriving answer. `countKey` changes only when a section's set of
   * countable URLs does, and `askedRef` stops a re-run re-asking about a URL that
   * section already asked about, without making `counts` a dependency.
   *
   * Gated on `isPlaylistMedium` because a publisher feed may list albums, and
   * "tracks" is the wrong noun for one.
   */
  const countKey = useMemo(
    () => JSON.stringify([...sections.map((s) => s.playlists ?? []), foundGroups.flatMap((g) => g.feeds)].map((list) => [...new Set(
      list
        .filter((p) => p.url && isPlaylistMedium(p))
        .map((p) => p.url!),
    )])),
    [sections, foundGroups],
  );
  const askedRef = useRef<Set<string>[]>([...SECTIONS, null].map(() => new Set()));
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    // Cancellation is the PAGE's unmount, not this effect's cleanup: a re-run
    // for the rest of a section must not drop an answer an earlier run asked for.
    (JSON.parse(countKey) as string[][]).forEach((urls, i) => {
      const asked = askedRef.current[i];
      const fresh = urls.filter((u) => !asked.has(u));
      if (!fresh.length) return;
      for (const u of fresh) asked.add(u);
      setCountsOut((n) => n + 1);
      void playlistTrackCounts(fresh).then((got) => {
        if (!aliveRef.current) return;
        setCountsOut((n) => n - 1);
        if (Object.keys(got.counts).length) setCounts((prev) => ({ ...prev, ...got.counts }));
        if (Object.keys(got.makers).length) setMakers((prev) => ({ ...prev, ...got.makers }));
      });
    });
  }, [countKey]);

  /**
   * The playlists made on BMB that Podcast Index ANSWERED "not found" for, by
   * their id in our store. Only these rows print `NOT IN PI` (Chad, 2026-11-18:
   * "my playlist need a not on PI badge").
   *
   * A stored row is built from our own database, so its `isPreview` is no answer
   * from PI, and an id missing from this set renders NO stamp: "still asking",
   * "could not ask" and "PI holds it" all look the same, because the stamp is a
   * claim and only the first answer below may make it. ONE batch request for all
   * of them (`playlistsNotInPi`), asked again only when the set of stored rows
   * changes. Keyed by id, never by row, so the same playlist listed again under
   * the curated section (ChadF's publisher feed names some of them) gets the same stamp.
   */
  /**
   * The curated rows whose feed names the SIGNED-IN key as its maker (`makers`),
   * once each by `feedUrlKey`. Only the account, never the guest key: a feed
   * names a person's npub, and a browser key is nobody's. They stay in their own
   * section too, as the store's rows stay in Community.
   */
  const pubkey = identity?.pubkey ?? null;
  /** Made by somebody blocked here: our store's own word, or the key the feed names. */
  const isBlockedPlaylist = (p: Podcast) => blocked.has(playlistAuthor(p)?.pubkey ?? '')
    || (!!p.url && Object.hasOwn(makers, p.url) && makers[p.url].some((k) => blocked.has(k)));
  const curatedMine = useMemo(() => {
    if (!pubkey) return [];
    const seen = new Set<string>();
    const out: Podcast[] = [];
    for (const s of sections) {
      for (const p of s.playlists ?? []) {
        const key = feedUrlKey(p.url);
        if (!p.url || !key || seen.has(key) || communityIdFromFeedUrl(p.url)) continue;
        // Own keys only: a row URL such as `constructor` must not read Object.prototype.
        if (!Object.hasOwn(makers, p.url) || !makers[p.url].includes(pubkey)) continue;
        seen.add(key);
        out.push(p);
      }
    }
    return out;
  }, [sections, makers, pubkey]);
  // Signed in, a curated row of the visitor's may still arrive: a section or a count request is out.
  const curatedPending = !!pubkey && (sections.some((s) => s.loading) || countsOut > 0);

  const communityState = sections[SECTIONS.findIndex((x) => x.url === COMMUNITY_COLLECTION_URL)];
  const [notInPi, setNotInPi] = useState<ReadonlySet<string>>(() => new Set());
  const ownKey = useMemo(
    () => (communityState.playlists ?? [])
      .map((p) => [communityIdFromFeedUrl(p.url), p.podcastGuid] as const)
      .filter((pair): pair is readonly [string, string] => !!pair[0] && !!pair[1])
      .map(([id, guid]) => `${id} ${guid}`)
      .sort()
      .join('\n'),
    [communityState.playlists],
  );
  useEffect(() => {
    if (!ownKey) return;
    let live = true;
    const pairs = ownKey.split('\n').map((line) => line.split(' ') as [string, string]);
    void playlistsNotInPi(pairs.map(([, guid]) => guid)).then((missing) => {
      if (!live || !missing) return;
      setNotInPi(new Set(pairs.filter(([, guid]) => missing.has(guid)).map(([id]) => id)));
    });
    return () => { live = false; };
  }, [ownKey]);

  /**
   * Open a playlist: set the store, THEN navigate to `/`.
   *
   * Never `router.push('/?podcast=…')`. The show view is `<HomePage>` state and
   * the Zustand store is module-level, so this is a handoff rather than a
   * navigation with a payload — `<HomePage>`'s restore effect early-returns on
   * an existing selection, so a visitor who had opened any show earlier would
   * have their param silently ignored and land back on that show.
   */
  function openPlaylist(p: Podcast) {
    selectPodcast(p);
    // AFTER selectPodcast, never before: that action clears `showOrigin` so an
    // ordinary selection resets it without knowing the field exists. This is
    // what makes the show page offer "← back to music playlists" rather than a
    // results list the visitor never saw.
    setShowOrigin(PLAYLISTS_ORIGIN);
    // Under the Music tab (`detailPathFor`, lib/tabs.ts): `/music/view`.
    // Back returns here at this place (lib/list-place.ts).
    rememberListPlace();
    router.push(detailPathFor(PLAYLISTS_ORIGIN.path));
  }

  /**
   * One list of playlist rows. Both sections render through it, and the
   * Community section once per group (`communityGroups`), so the stamp, EDIT,
   * count and credit rules cannot drift apart between them.
   */
  function rowList(feeds: Podcast[], state: SectionState, credit: boolean) {
    return (
      <PodcastResults
        feeds={feeds}
        selected={null}
        onSelect={openPlaylist}
        // A playlist from our own store stamps only on PI's own answer
        // (`notInPi` above), never on `isPreview`, which for it says
        // nothing about PI.
        piUnasked={(p) => {
          const own = communityIdFromFeedUrl(p.url);
          return own ? !notInPi.has(own) : state.noPi;
        }}
        action={(p) => {
          const id = communityIdFromFeedUrl(p.url);
          const maker = p.nostrNpubs?.[0]?.pubkey;
          // Mine: made under the signed-in account, or under the guest key this browser keeps.
          if (!id || !maker || (maker !== identity?.pubkey && maker !== guest?.pubkey)) return null;
          return (
            <Link href={`/playlists/make?id=${id}`} className="btn-mini" data-edit-playlist aria-label={`Edit ${p.title}`}>
              EDIT
            </Link>
          );
        }}
        meta={(p) => {
          const n = p.url ? counts[p.url] : undefined;
          if (n === undefined) return null;
          return n === 1 ? '1 track' : `${n.toLocaleString()} tracks`;
        }}
        // The credit of a playlist made on another site, and the way to
        // its page there (`COMMUNITY_PLAYLIST_SOURCES`). Under the row,
        // never in it: the row is a <button>, and a link inside a button
        // is invalid and unreachable by keyboard.
        footer={credit ? (p) => {
          const src = curatedSourceFor(p.url, COMMUNITY_PLAYLIST_SOURCES);
          if (!src) return null;
          return (
            <RowFooter flush>
              <a
                href={src.href}
                target="_blank"
                rel="noopener noreferrer"
                data-playlist-source
                aria-label={`${p.title}: ${src.text} (opens in a new tab)`}
                className="inline-flex items-center min-h-[24px] underline decoration-muted/50 underline-offset-2 hover:text-bone"
              >
                {src.text} ↗
              </a>
            </RowFooter>
          );
        } : undefined}
      />
    );
  }

  /**
   * The Community section's rows, in one group per app they were made on (Chad,
   * 2026-12-04: "sort that between the boost me bitch playlist and the V for V
   * music playlist. Just so people know"): this app first, then each app of
   * `COMMUNITY_PLAYLIST_APPS`, each with a link to where a listener makes one.
   *
   * **Every number is a claim about ONE group.** The store and the curated list
   * fail apart (`storeDown`, the curated half's shortfall), so each group carries
   * its own count and its own shortfall, never one total over both: a merged
   * "5 of 22" says nothing about WHICH app's playlists are missing.
   *
   * **This app's group exists only with the maker on**: off, the store is not
   * read and `/playlists/make` is a 404, so the group and its link would offer
   * nothing.
   *
   * A plain function, never a component declared in here: a component made anew
   * on every render would remount every row, and their covers, each time.
   */
  function communityGroups(i: number, state: SectionState, rows: Podcast[]) {
    // The store's rows by the store's own word (`stored`), never by their URL.
    const mine = new Set(rows.slice(0, state.stored));
    // Grouped WITH the blocked people's rows, which leave after: an app's shortfall
    // ("2 more couldn't be loaded") is a claim about the load, never about a block.
    const all = groupCommunityRows(rows, COMMUNITY_PLAYLIST_APPS, (p) => mine.has(p), state.gone);
    const g = {
      stored: all.stored.filter((p) => !isBlockedPlaylist(p)),
      apps: all.apps.map((a) => {
        const shown = a.rows.filter((p) => !isBlockedPlaylist(p));
        return { ...a, rows: shown, listed: a.listed - (a.rows.length - shown.length) };
      }),
      other: all.other.filter((p) => !isBlockedPlaylist(p)),
    };
    const makeLink = 'inline-flex items-center min-h-[24px] underline decoration-muted/50 underline-offset-2 hover:text-bone';
    return (
      <>
        {COMMUNITY_PLAYLISTS_ON && (
          <div className="mt-6" data-playlist-app="here">
            <h3 className="font-display text-base">Made on {BRAND.displayName}</h3>
            <p className="text-xs text-muted">
              <Link href="/playlists/make?new=1" data-make-playlist className={makeLink}>
                Make your own on {BRAND.displayName}
              </Link>
            </p>
            {/* No store on this deploy (alpha until its database is set): say so,
                never "0 playlists". The maker still opens, and says the same. */}
            {!state.loading && state.storeOff && (
              <p className="text-xs text-muted mt-3 mb-3 px-1" data-testid="store-off">
                Saving playlists is off on this site for now, so none show here.
              </p>
            )}

            {(state.loading || (!state.failed && !state.storeDown && !state.storeOff)) && (
              <div className="text-[11px] uppercase tracking-widest text-muted mt-3 mb-2 px-1">
                {state.loading ? 'loading playlists…' : `${g.stored.length} ${g.stored.length === 1 ? 'playlist' : 'playlists'}`}
              </div>
            )}

            {/* The store half is missing: say WHICH half, not "1 more". */}
            {!state.loading && !state.failed && state.storeDown && (
              <p className="text-xs text-muted mt-3 mb-3 px-1 flex flex-wrap items-center gap-3" data-testid="store-down">
                <span>Music playlists made on {BRAND.displayName} couldn&apos;t be loaded just now.</span>
                <button type="button" onClick={() => void load(i)} className="btn-ghost btn-compact">
                  ↻ RETRY
                </button>
              </p>
            )}

            {g.stored.length > 0 && rowList(g.stored, state, false)}
          </div>
        )}

        {g.apps.map(({ app, rows: appRows, listed }) => {
          const short = Math.max(0, listed - appRows.length);
          return (
            <div key={app.id} className="mt-6" data-playlist-app={app.id}>
              <h3 className="font-display text-base">Made on {app.name}</h3>
              <p className="text-xs text-muted">
                <a
                  href={app.makeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-make-playlist
                  aria-label={`Make your own on ${app.name} (opens in a new tab)`}
                  className={makeLink}
                >
                  Make your own on {app.name} ↗
                </a>
              </p>
              {/* No count over a group with no rows and a shortfall: "0 of 17"
                  above "17 more couldn't be loaded" says one thing twice. */}
              {(state.loading || (!state.failed && (appRows.length > 0 || short === 0))) && (
                <div className="text-[11px] uppercase tracking-widest text-muted mt-3 mb-2 px-1">
                  {state.loading
                    ? 'loading playlists…'
                    : short > 0
                      ? `${appRows.length} of ${listed} playlists`
                      : `${appRows.length} ${appRows.length === 1 ? 'playlist' : 'playlists'}`}
                </div>
              )}
              {!state.loading && !state.failed && short > 0 && (
                <p className={`text-xs text-muted mb-3 px-1 flex flex-wrap items-center gap-3 ${appRows.length ? '' : 'mt-3'}`}>
                  <span>
                    {!appRows.length
                      ? listed === 1
                        ? "This playlist couldn't be loaded just now"
                        : `These ${listed} playlists couldn't be loaded just now`
                      : short === 1
                        ? "1 more couldn't be loaded just now"
                        : `${short} more couldn't be loaded just now`}
                  </span>
                  <button type="button" onClick={() => void load(i)} className="btn-ghost btn-compact">
                    ↻ RETRY
                  </button>
                </p>
              )}
              {appRows.length > 0 && rowList(appRows, state, true)}
            </div>
          );
        })}

        {/* A row no app's list names (Podcast Index answered with a URL that
            matches none). Shown, never dropped, and never under an app's
            "Made on" heading, which would be a claim about where it was made. */}
        {g.other.length > 0 && (
          <div className="mt-6" data-playlist-app="other">
            <h3 className="font-display text-base mb-2">Other music playlists</h3>
            {rowList(g.other, state, true)}
          </div>
        )}

        {/* The playlists that the search found and Chad lets show, under the app or the
            site each one comes from: an address, never a name that its maker wrote. */}
        {found && found !== 'failed' && foundGroups.map(({ from, feeds }) => (
          <div key={`found-${from}`} className="mt-6" data-playlist-app="found">
            <h3 className="font-display text-base break-words">From {from}</h3>
            <div className="text-[11px] uppercase tracking-widest text-muted mt-3 mb-2 px-1">
              {feeds.length} {feeds.length === 1 ? 'playlist' : 'playlists'}
            </div>
            {rowList(feeds, { ...INITIAL, noPi: found.couldNotAskPi }, false)}
          </div>
        ))}
        {collected && (found === 'failed' || (found && found.rows.length < found.listed)) && (
          <p className="text-xs text-muted mt-6 px-1 flex flex-wrap items-center gap-3" data-testid="found-short">
            <span>{found === 'failed' ? 'Music playlists from other apps' : 'Some music playlists from other apps'} couldn&apos;t be loaded just now.</span>
            <button type="button" onClick={() => void loadFound()} className="btn-ghost btn-compact">↻ RETRY</button>
          </p>
        )}
      </>
    );
  }

  return (
    <>
      {/* The switch's word under the Music tab (UI review, 2026-12-08); the
          line under it still says MUSIC playlists (docs/ui.md). */}
      {/* The button is for EVERY visitor: it stood on Home, went with Home's playlist
          section in layout B, and then a person who had a playlist or a draft had only
          a small link far down the page (Chad, 2026-12-19). Signed out the maker asks. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="headline text-3xl sm:text-4xl">playlists<span className="text-bolt">.</span></h1>
        {COMMUNITY_PLAYLISTS_ON && (
          <Link href="/playlists/make?new=1" data-make-new className="btn-bolt-soft btn-compact min-h-[44px] sm:min-h-0">+ MAKE MUSIC PLAYLIST</Link>
        )}
      </div>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-bone/80">
        <PhoneShort phone="Music playlists that pay artists.">
          Curated Podcasting 2.0 music playlists. Every track lives in its own artist&apos;s feed, so a
          boost pays the artist, not the list.
        </PhoneShort>
      </p>

      {/* The visitor's own playlists FIRST, then Community, then the curated list (Chad,
          2026-11-25). Nothing while the maker is off: nobody can have made one. */}
      {COMMUNITY_PLAYLISTS_ON && (
        <YourPlaylists onOpen={openPlaylist} curated={curatedMine} curatedCounts={counts} curatedPending={curatedPending} />
      )}

      {/* Nostr-only playlists (kind 32333), read from the relays. Nothing while the
          switch is off: the deploy neither reads nor writes the kind. */}
      {NOSTR_PLAYLISTS_ON && <NostrPlaylistRows onOpen={openPlaylist} />}

      {SECTIONS.map((section, i) => {
        const state = sections[i];
        const loaded = state.playlists ?? [];
        const rows = loaded.filter((p) => !isBlockedPlaylist(p));
        // Never negative: `listed` is 0 before the first successful load, and an
        // older deploy of the route reports it as the row count rather than as 0.
        // Counted on what LOADED: a blocked maker's row is not "couldn't be loaded".
        const missing = Math.max(0, state.listed - loaded.length);
        if (section.url === COMMUNITY_COLLECTION_URL) {
          return (
            <section key={section.url} className="mt-8">
              <h2 className="font-display text-lg">{section.heading}</h2>
              <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">{section.blurb}</p>
              {/* The whole collection failed: one line for the section, above the
                  groups, and any rows a failed retry leaves stay readable below. */}
              {state.failed && (
                <p className="text-sm pt-4 px-1 flex flex-wrap items-center gap-3">
                  <span className="text-muted">couldn&apos;t load these — check your connection</span>
                  <button type="button" onClick={() => void load(i)} className="btn-ghost btn-compact">
                    ↻ RETRY
                  </button>
                </p>
              )}
              {communityGroups(i, state, loaded)}
            </section>
          );
        }
        return (
          <section key={section.url} className="mt-8">
            <h2 className="font-display text-lg">{section.heading}</h2>
            <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">{section.blurb}</p>

            {/* The count states what is on screen, and only once it is known. It
                is suppressed while loading and suppressed on a failure, for the
                reason the publisher aside on `/` suppresses it: a number over an
                error is a claim about the collection, and the error says we have
                none. */}
            {(state.loading || !state.failed) && (
              <div className="text-[11px] uppercase tracking-widest text-muted mt-4 mb-2 px-1">
                {state.loading
                  ? 'loading playlists…'
                  : missing > 0
                    ? `${rows.length} of ${rows.length + missing} playlists`
                    : `${rows.length} playlists`}
              </div>
            )}

            {/* A partial collection says so, in the same breath as the count.
                `/api/publisher` drops a child it can neither find in Podcast
                Index nor read from RSS, which is right — one dead entry must not
                cost the reader the other nine — but the survivors are then
                indistinguishable from the whole, and this line would otherwise
                print a short number as a fact about the collection. Reported
                2026-08-29 as "4 playlists" over a collection of eleven, while
                Podcast Index was rate limiting.
                It is not the load ERROR: the fetch succeeded and the rows below
                are real, so this sits quietly under the count rather than
                replacing the list, and it offers the same retry because the
                usual cause is transient. */}
            {!state.loading && !state.failed && missing > 0 && (
              <p className="text-xs text-muted mb-3 px-1 flex flex-wrap items-center gap-3">
                <span>
                  {missing === 1
                    ? "1 more couldn't be loaded just now"
                    : `${missing} more couldn't be loaded just now`}
                </span>
                <button type="button" onClick={() => void load(i)} className="btn-ghost btn-compact">
                  ↻ RETRY
                </button>
              </p>
            )}

            {/* Above the list, not instead of it: a retry that fails still
                leaves the previously loaded rows readable underneath. */}
            {state.failed && (
              <p className="text-sm py-4 px-1 flex flex-wrap items-center gap-3">
                <span className="text-muted">couldn&apos;t load these — check your connection</span>
                <button type="button" onClick={() => void load(i)} className="btn-ghost btn-compact">
                  ↻ RETRY
                </button>
              </p>
            )}

            {state.loading && !rows.length ? null : rows.length ? (
              rowList(rows, state, false)
            ) : state.failed || state.listed > 0 ? null : (
              // **Gated on `listed`, never on how many rows rendered.**
              // "Nothing" is a claim about the COLLECTION; `rows.length === 0`
              // is a fact about what we resolved, and the two part company
              // exactly when the page is least able to tell. With Podcast Index
              // rate limiting and the RSS repair also failing this printed
              // "this collection lists nothing" directly under "0 of 11
              // playlists" and "11 more couldn't be loaded just now" — three
              // lines, two contradicting the third, and the confident one
              // wrong. With `listed > 0` the shortfall line already carries the
              // story and its own retry.
              <p className="text-muted text-sm py-4 px-1">this collection lists nothing</p>
            )}
          </section>
        );
      })}
    </>
  );
}
