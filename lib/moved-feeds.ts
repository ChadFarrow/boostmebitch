// Following a favorite whose feed host closed.
//
// IMPORT-FREE, not even `import type`: `npm run check:moved` loads this file
// under plain Node (`scripts/import-free.mjs`). The record shapes below are
// local structural types for that reason.
//
// **Measured 2026-11-14 (Chad: "a lot of cover art is missing" on
// /favorites).** 33 of 468 favorites had no cover that loaded, and 32 were on
// RSS Blue, which closed ("RSS Blue is now part of Fountain"). Every
// `feeds.rssblue.com/<slug>` feed and every `media.rssblue.com` file — covers
// AND audio, also behind `op3.dev/e,pg=…/` — answers 410. Podcast Index still
// serves the old records as healthy (`dead: 0`, `lastHttpStatus: 200`, last
// crawl 2025-08-07), and `/podcasts/byguid` returns the dead copy even where a
// live one carries the SAME guid (Worried: dead 7101864, live Fountain
// 7520866 — only `/search/bytitle` shows it). Three more albums moved to a NEW
// guid (Prosperous Soul's Mr. Videoman, Runaway Train, Keep Searching).
//
// **Why a list of closed hosts and not a probe.** PI's own fields call these
// feeds alive, and crawl age does not separate them: 14 LIVE feeds on the same
// list were last crawled more than 180 days ago (wavlake, doerfelverse,
// behindthesch3m3s), next to the RSS Blue ones at 331–464 days. A probe would
// put a third-party fetch behind each of ~231 resolves to find fifteen. A
// host list costs nothing for a healthy feed. Adding the next closed host is
// one entry here plus its measurement.
//
// Design: docs/superpowers/specs/2026-11-14-moved-feeds-design.md.
//
// **The other half (2026-11-30, issue #708): a feed that MOVED with a 301 and
// whose old entry still answers.** Local Bitcoiners left Fountain for Podhome
// on 2026-11-25 with a 301 and kept its guid. Podhome had submitted the new
// address, so Podcast Index holds two entries under one guid, and
// `/podcasts/byguid` keeps answering the OLD one (7683299): PI crawls it
// THROUGH the redirect (`lastHttpStatus` 200) but stopped updating it, so every
// episode carries the show cover while the new entry (8129640) carries the
// per-episode art. No host here closed, so `CLOSED_HOSTS` cannot see it; the
// redirect is the evidence. `permanentMoveTarget` reads it off a feed read the
// server already makes, and `pickMovedEntry` decides whether the entry at the
// new address may stand in. Same rule as OnlyBoosts (ReedBTC/onlyboosts
// 1c3f76c0, `enrich.moved_entry`).
//
// **And a third (2026-12-20): an album whose feed got a NEW guid**, named by its
// old one in the time splits of old music shows. See `RENUMBERED_ALBUMS`.

export const CLOSED_HOSTS: readonly { name: string; hosts: readonly string[]; since: string }[] = [
  { name: 'RSS Blue', hosts: ['feeds.rssblue.com', 'media.rssblue.com'], since: '2026-11-14' },
];

/**
 * The closed service a URL belongs to, or null.
 *
 * Matches the URL's own host EXACTLY, and a closed host that appears as a
 * whole PATH SEGMENT — that is how an analytics prefix carries the real file
 * (`op3.dev/e,pg=…/media.rssblue.com/…`, `podtrac.com/…/redirect.mp3/
 * media.rssblue.com/…`), and every RSS Blue enclosure went through op3. Never a
 * substring: `media.rssblue.com.evil.example` is somebody else's host.
 */
export function closedService(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const segments = u.pathname.toLowerCase().split('/');
  for (const svc of CLOSED_HOSTS) {
    for (const h of svc.hosts) {
      if (host === h || segments.includes(h)) return svc.name;
    }
  }
  return null;
}

/**
 * Whether an item (an `Episode`, or a cached `FavoriteEpisode`) lives on a
 * closed host — its audio, its cover or its feed's cover. Any one is enough:
 * a cached favorite may hold only the cover, and every RSS Blue file is gone.
 */
export function itemOnClosedHost(item: { enclosureUrl?: string; image?: string; feedImage?: string }): boolean {
  return !!(closedService(item.enclosureUrl) || closedService(item.image) || closedService(item.feedImage));
}

/**
 * Whether a saved song cannot play because its host closed: the rule of
 * `itemOnClosedHost`, but a song whose FILE is known and on an open host plays, and an
 * album that moved can still name its old cover. Add songs leaves these out.
 */
export function songCannotPlay(item: { enclosureUrl?: string; image?: string; feedImage?: string }): boolean {
  return item.enclosureUrl ? !!closedService(item.enclosureUrl) : itemOnClosedHost(item);
}

/** Lower-case, `&` → `and`, every non-alphanumeric run → one space, trimmed.
 *  `Mr. Videoman` and `Mr Videoman` are the same album on two hosts. */
export function normTitle(s: string | null | undefined): string {
  return (s ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The fields of a RAW Podcast Index feed record these decisions read. */
export interface RawFeed {
  id?: number;
  podcastGuid?: string;
  url?: string;
  title?: string;
  author?: string;
  dead?: number;
  lastCrawlTime?: number;
  /** The HTTP status of PI's last crawl of this entry. */
  lastHttpStatus?: number;
}

/** The redirect statuses that MOVE a feed. A 302/303/307 is a host serving its
 *  feed from somewhere else today (Libsyn's `destinations` URLs, a CDN), not a
 *  new address for the show. */
export const PERMANENT_REDIRECTS: readonly number[] = [301, 308];

/** One redirect a fetch followed: the 3xx status and where it pointed. */
export interface RedirectHop {
  status: number;
  to: string;
}

/**
 * Where a feed read LANDED, when it moved there for good; else null.
 *
 * A move only when ALL THREE hold: at least one redirect, EVERY hop permanent
 * (one 302 anywhere in the chain is a host serving its feed, not a move), and
 * the last hop answered 2xx (`landedOk`) — a 301 to a 404 is not a new home.
 * A chain that ends where it started moved nowhere.
 */
export function permanentMoveTarget(
  start: string,
  hops: readonly RedirectHop[],
  landedOk: boolean,
): string | null {
  if (!landedOk || hops.length === 0) return null;
  if (!hops.every((h) => PERMANENT_REDIRECTS.includes(h.status))) return null;
  const to = hops[hops.length - 1].to;
  return to && to !== start ? to : null;
}

/**
 * The Podcast Index entry at a feed's NEW address that may stand in for the
 * entry `/podcasts/byguid` answered, or null.
 *
 * Followed with no press, so every condition is a refusal:
 *
 * - a DIFFERENT entry (the same id is PI having updated the entry in place);
 * - the SAME `podcastGuid`, and the old one has one. A redirect that lands on
 *   another guid is a different show to PI, and possibly somebody else's feed:
 *   never taken here;
 * - it ANSWERS: PI's last crawl got a 2xx or 3xx (`lastHttpStatus`). PI keeps a
 *   feed that has been 404 for a year with `dead: 0`, so `dead` alone is not
 *   the test, and a missing status is not an answer;
 * - not marked dead, and not on a closed host.
 *
 * Payment does not change with it: the payee is read from the RSS, and the old
 * address already redirects to this same document.
 */
export function pickMovedEntry<F extends RawFeed>(old: RawFeed, cand: F | null | undefined): F | null {
  if (!cand || typeof cand !== 'object') return null;
  if (typeof cand.id !== 'number' || typeof old.id !== 'number' || cand.id === old.id) return null;
  if (!old.podcastGuid || cand.podcastGuid !== old.podcastGuid) return null;
  if (cand.dead === 1 || closedService(cand.url)) return null;
  const status = cand.lastHttpStatus;
  if (typeof status !== 'number' || status < 200 || status >= 400) return null;
  return cand;
}

/**
 * The live copy of a dead feed that carries the SAME guid, or null.
 *
 * This one is followed with NO press — its cover, its audio and, by Chad's
 * choice (2026-11-14), its value block. So a guid alone is not enough: Podcast
 * Index holds copycat feeds that reuse another feed's guid, and one would
 * collect the boosts. The author must match too (both copies of Worried say
 * "Suzanne Santo"); a dead record with no author has no twin.
 *
 * **And it must be the ONLY such copy.** A scraped copycat copies the guid and
 * the author with the rest of the RSS, and a publisher can push
 * `lastCrawlTime` with a podping, so with two candidates nothing here tells the
 * real one apart. Ambiguous → follow none; the row keeps today's dead state
 * rather than paying a guess (final review, 2026-11-14).
 */
export function pickLiveTwin<F extends RawFeed>(dead: RawFeed, feeds: readonly F[]): F | null {
  const author = normTitle(dead.author);
  if (!dead.podcastGuid || !author) return null;
  let only: F | null = null;
  for (const f of feeds) {
    if (f.podcastGuid !== dead.podcastGuid) continue;
    if (f.id === undefined || f.id === dead.id) continue;
    if (f.dead === 1 || closedService(f.url)) continue;
    if (normTitle(f.author) !== author) continue;
    if (only && only.id !== f.id) return null;
    only = f;
  }
  return only;
}

/**
 * An album whose feed has a NEW `<podcast:guid>`, for a `valueTimeSplit` that
 * still names the old one.
 *
 * **Measured 2026-12-20.** A music show writes each song as a feed guid plus an
 * item guid, once, when the episode goes out. When the album's feed later got
 * another guid, Podcast Index holds nothing under the old one, so the song has no
 * feed URL, no payee and no title: a boost pressed during it, BOOST ALL and
 * streaming all paid the SHOW. "Rule The World" in Homegrown Hits 132 is one.
 * 26 of the 27 old guids found that day answered nothing, over 93 windows in
 * 78 episodes. The ITEM guids did not change.
 *
 * **A table in this repo, and nothing read at run time decides a row.** It says
 * who gets paid, so each row was checked by hand against our own sources (below)
 * and a change to it is a reviewed commit. https://musicindex.org/?browse=guid-pairs
 * lists such pairs and is where the search started; the app never asks it. A
 * lookup by item guid alone is not an option either: Podcast Index has none, and
 * an item guid can be copied into anybody's feed, which would then be paid.
 *
 * **What every row had to show:**
 * - Podcast Index holds nothing under `old`, and one live feed under `now`.
 * - Every item guid the shows name under `old` is in that feed's own RSS, and in
 *   no other feed Podcast Index lists for that artist or title.
 * - A show's own chapter, at the second the window starts, names that song. The
 *   show wrote it when the episode aired, so a later copy cannot have made it.
 * - Where there is more, the row says so. `address` is the strongest: the spec
 *   makes a feed guid the UUID v5 of the feed's address, so the hash proves the
 *   old guid was made from the artist's own address (`check:moved` recomputes it).
 *
 * **Left out on purpose:** CityBeach's `9dd3d9f3…` is his publisher feed today and
 * the publisher walk already pays the song; "Utah Snow" `9a586e61…` has no feed at
 * Podcast Index under either guid.
 *
 * **The runtime still asks** ({@link isRenumberedAlbum}, `resolveOneSplit`): the
 * feed under `now` must carry the row's artist, and the item must be in its RSS.
 * Otherwise the window pays the show, as it does for any song nobody can place.
 */
export interface RenumberedAlbum {
  old: string;
  now: string;
  /** The author Podcast Index has for the feed: what the runtime compares. */
  artist: string;
  album: string;
  /** The address, with no scheme, whose UUID v5 is `old`. */
  address?: string;
}

export const RENUMBERED_ALBUMS: readonly RenumberedAlbum[] = [
  // The old guid is the UUID v5 of the artist's own feed address.
  { old: 'b318b6bb-efaf-59c9-8a41-fba1448475c2', now: 'd518a5ad-4df1-413e-a4a4-f2c7e146e650', artist: 'Fletcher and Blaney', album: 'Everything Is Lit',
    address: 'hogstory.net/uploads/everything_is_lit_feed.xml' },
  { old: '31b7a861-a636-501c-b29a-4100231145f0', now: '62d41c72-d06c-49e4-bb1f-e59f32c3a397', artist: 'Fletcher and Blaney', album: 'Everything Is Lit Remixes',
    address: 'www.hogstory.net/uploads/everythingislitremixes/everything_is_lit_remixes_feed.xml' },
  { old: '3b20c1d7-6000-570f-8748-a4aab5a43921', now: '8b41f7f4-2cc3-5a03-90f5-6c54e92bc96b', artist: 'ovvrdos', album: 'ovvr not unndr',
    address: 'music.behindthesch3m3s.com/wp-content/uploads/OVVRDOS/ovvr_not_under.xml' },
  { old: 'd46367eb-be3c-548a-9c27-fbf1dcf27f30', now: 'acddbb03-064b-5098-87ca-9b146beb12e8', artist: 'Able and The Wolf', album: 'Stay Awhile',
    address: 'ableandthewolf.com/static/media/feed.641a097a1d0c967f4eee.xml' },
  { old: '38f290e4-e6d6-52d0-a52b-9fd9948e7dc8', now: 'b30ef461-c527-55cf-9009-a8e9ddcd8aa8', artist: 'inc mo', album: 'Fall Apart',
    address: 'wavlake.com/feed/9a3fd8f6-c587-410c-a616-f0c8572f91f3' },
  { old: '5d7cffa8-35b5-5e3a-8368-15accda89feb', now: '1da64be7-c0d0-58ef-a4f7-a1646a51a4c3', artist: 'Absolut Absolem', album: 'You\'re All I Need To Get By (Instrumental)',
    address: 'wavlake.com/feed/86e3a839-fde1-46e0-aebc-0be9651d573b' },
  { old: '6783ed8f-08da-5d80-bf8a-815eb3cd89f2', now: '7073ecc7-24c8-5767-a8ae-b75d7e32b2df', artist: 'Will Mack', album: 'Imaginary Friends',
    address: 'wavlake.com/feed/943c4343-adae-4302-a9cc-6734f6e7e538' },
  { old: 'd4173781-d8ad-5ee6-af5d-28f84726bf55', now: 'c59cad2b-1733-5806-83ad-3c53bbda4630', artist: 'Ainsley Costello', album: 'Two Ships',
    address: 'wavlake.com/feed/e5c8aedd-13a1-449c-aaa8-13cfbfbbac97' },
  // A show wrote the old guid and the album's address (`feedUrl`) in one tag.
  { old: '75b2ec36-bf48-5950-a104-b77cafc8356b', now: 'b62cd990-782c-59b2-b894-be436e0d1774', artist: 'The Doerfels', album: 'Them' },
  { old: '5a95f9d8-35e3-51f5-a269-ba1df36b4bd8', now: 'a1077af6-602b-5daf-957b-68a65a03cad1', artist: 'The Doerfels', album: 'Bloodshot Lies - The Album' },
  { old: '192526ec-7468-43fb-b8d1-de60793f7620', now: '351f57f2-79ba-5d30-a247-0f1680352e1f', artist: 'Øystein Berge', album: 'Jesse EP' },
  // The item guid, and the show's own chapter naming that song at that second.
  { old: '01128ba4-19c4-53d4-b209-d4a7ece8b889', now: '2b05d37c-fac5-5ae3-a5ad-3a9662038487', artist: 'Elijah Lied', album: 'Kill The MF Beat - Single' },
  { old: '902ae9db-c74b-5fd4-bcf1-d206c19479b4', now: '64645682-dbe0-5bc0-b52b-9f662d0b38d9', artist: 'Elijah Lied', album: 'M0mma(take one) - Single' },
  { old: 'd6fe0d1c-bd8d-552b-ac66-cce620391810', now: 'ff59d578-2f7f-56e4-b38d-b0c0f3ab799c', artist: 'Elijah Lied', album: 'Through The Mic - Single' },
  { old: '6fde038d-3585-5d28-93e5-aabe48fd7fa6', now: '25f3e971-453c-507a-97e8-800f38f56415', artist: 'Elijah Lied', album: 'all in a day' },
  { old: 'f002a096-086e-48bb-8672-036b717d80ee', now: '04e812f9-1993-5aa1-9ab5-a9cf0cd81e82', artist: 'Fable', album: 'Trickster' },
  { old: '659f95a4-1291-5e03-ab86-2deac518f652', now: 'd518a5ad-4df1-413e-a4a4-f2c7e146e650', artist: 'Fletcher and Blaney', album: 'Everything Is Lit' },
  { old: 'd2d47563-f238-5501-a3e5-537e33917926', now: 'd9bdd845-750f-5cc3-a3cd-36edcde2671a', artist: 'Frankie Peroni', album: 'Seaforth Road' },
  { old: 'c4390153-0a19-5d75-8b14-9ac5af76dbd5', now: 'd9bdd845-750f-5cc3-a3cd-36edcde2671a', artist: 'Frankie Peroni', album: 'Seaforth Road' },
  { old: '87750227-32d0-5154-8944-a6c65cf57157', now: '7b2228f8-9963-483d-8741-1b6f37f830c4', artist: 'Frankie Peroni', album: 'Singles' },
  { old: 'e03f8daf-edcf-508f-bb68-332b02e82caf', now: '7b2228f8-9963-483d-8741-1b6f37f830c4', artist: 'Frankie Peroni', album: 'Singles' },
  { old: '385c4956-1e53-57b2-bf8f-977f737cc401', now: 'cfcabfcf-fdf1-556b-8955-94d48dbb6dcb', artist: 'Nathan Abbott', album: 'Good Enough (Single)' },
  { old: 'e4ce7211-2982-5d6e-a20d-9ddd46bb893b', now: 'b62cd990-782c-59b2-b894-be436e0d1774', artist: 'The Doerfels', album: 'Them' },
  { old: 'a0e2112b-1972-4ae2-84b5-c70df89bd909', now: '0653114c-dd08-5f36-863d-009d56bccb8d', artist: 'Tso Big', album: 'Beach Trash' },
  { old: 'b1d0471d-c9dc-4dfe-8c66-1593143c8142', now: '8b41f7f4-2cc3-5a03-90f5-6c54e92bc96b', artist: 'ovvrdos', album: 'ovvr not unndr' },
];

const renumberedByOld = new Map(RENUMBERED_ALBUMS.map((r) => [r.old, r]));

/** The row for a feed guid a show wrote, or null. */
export function renumberedAlbum(feedGuid: string | null | undefined): RenumberedAlbum | null {
  return renumberedByOld.get(feedGuid?.trim().toLowerCase() ?? '') ?? null;
}

/**
 * Whether the record Podcast Index answered for `row.now` is still that artist's
 * album: that guid, that author, alive, not on a closed host.
 *
 * The author for the reason `pickLiveTwin` has one: Podcast Index holds copycat
 * feeds that reuse another feed's guid, and this one is about to be paid with no
 * press on its name. The title is not asked, because an album may be renamed.
 */
export function isRenumberedAlbum(row: RenumberedAlbum, feed: RawFeed | null | undefined): boolean {
  if (!feed || feed.podcastGuid !== row.now) return false;
  if (feed.dead === 1 || closedService(feed.url)) return false;
  const artist = normTitle(feed.author);
  return !!artist && artist === normTitle(row.artist);
}

/** At most this many copies are offered on one row. */
export const MAX_CANDIDATES = 3;

/**
 * Copies on a NEW guid that may be the dead album: same normalized title AND
 * same normalized artist, on a live host. These are only OFFERED — a title
 * alone matches strangers ("Runaway Train" has four unrelated feeds), and a
 * REPLACE changes a shared list and, through the new feed, who a boost pays.
 * A same-guid copy is never a candidate: `pickLiveTwin` already followed it.
 */
export function movedCandidates<F extends RawFeed>(dead: RawFeed, feeds: readonly F[]): F[] {
  const title = normTitle(dead.title);
  const author = normTitle(dead.author);
  if (!title || !author) return [];
  const out: F[] = [];
  const seen = new Set<number>();
  for (const f of feeds) {
    if (out.length >= MAX_CANDIDATES) break;
    if (f.id === undefined || f.id === dead.id || seen.has(f.id)) continue;
    if (!f.podcastGuid || f.podcastGuid === dead.podcastGuid) continue;
    if (f.dead === 1 || closedService(f.url)) continue;
    if (normTitle(f.title) !== title || normTitle(f.author) !== author) continue;
    seen.add(f.id);
    out.push(f);
  }
  return out;
}

/**
 * Old favorited tracks against a new album's items, by normalized title, one
 * to one in order. An old track with no title, or no match, is `unmatched` —
 * and an unmatched track STAYS on the list: losing a favorite is worse than
 * keeping a dead one.
 */
export function matchTracks(
  oldItems: readonly { itemGuid: string; title?: string }[],
  newItems: readonly { guid: string; title?: string }[],
): { moves: { oldItemGuid: string; newItemGuid: string }[]; unmatched: string[] } {
  const used = new Set<string>();
  const moves: { oldItemGuid: string; newItemGuid: string }[] = [];
  const unmatched: string[] = [];
  for (const o of oldItems) {
    const t = normTitle(o.title);
    const hit = t ? newItems.find((n) => !used.has(n.guid) && normTitle(n.title) === t) : undefined;
    if (hit) {
      used.add(hit.guid);
      moves.push({ oldItemGuid: o.itemGuid, newItemGuid: hit.guid });
    } else {
      unmatched.push(o.itemGuid);
    }
  }
  return { moves, unmatched };
}

/**
 * What a favorites row on a closed host shows under itself, once `/api/moved`
 * answered.
 *
 * - `'offer'` — copies to REPLACE it with (`offeredCount` is how many THIS row
 *   can use: every copy for an album row, only copies holding the track for a
 *   track row).
 * - `'gone'` — the host closed and no copy exists that this row can use: the
 *   label "RSS Blue closed — no copy found" and a REMOVE (Chad, 2026-11-14).
 *   Without it the row was a letter tile whose audio failed with no reason.
 * - null — no answer yet, "could not ask", or not on a closed host. Never
 *   "gone" on a missing answer: that would tell the user a copy does not exist
 *   when we only failed to ask.
 */
export function movedFooterKind(
  answer: { service: string | null; candidates: readonly unknown[] } | null,
  offeredCount: number,
): 'offer' | 'gone' | null {
  if (!answer?.service) return null;
  return offeredCount > 0 ? 'offer' : 'gone';
}

export interface SwapInput {
  /** `'feed'` for an album row (the album and its favorited tracks), or the
   *  one track a track row stands for. */
  scope: 'feed' | { itemGuid: string };
  /** The dead album's own favorite, when it is one. */
  feedFav: { carried?: boolean } | null;
  /** The new album is already a favorite. */
  newFeedIsFav: boolean;
  /** Every favorited track under the dead album's guid. */
  oldItems: readonly { itemGuid: string; title?: string; carried?: boolean }[];
  newItems: readonly { guid: string; title?: string }[];
  /** Every favorited item guid, to avoid adding one twice. */
  favItemGuids: ReadonlySet<string>;
}

export interface SwapPlan {
  removeFeed: boolean;
  addFeed: boolean;
  /** `addNew: false` when the new track is already a favorite: the old one
   *  still goes, nothing is added twice. */
  moves: { oldItemGuid: string; newItemGuid: string; addNew: boolean }[];
  unmatched: string[];
}

/**
 * What one REPLACE does, decided before anything is written.
 *
 * A CARRIED entry is never in the plan: it lives in the half this device does
 * not publish (`localFavoriteEntries` skips it), so removing it locally would
 * change nothing on the wire and come back on the next hydrate.
 */
export function planSwap(input: SwapInput): SwapPlan {
  const { scope, feedFav, newFeedIsFav, newItems, favItemGuids } = input;
  const own = input.oldItems.filter((o) => !o.carried);
  const inScope = scope === 'feed' ? own : own.filter((o) => o.itemGuid === scope.itemGuid);
  const { moves, unmatched } = matchTracks(inScope, newItems);
  const feedSwap = scope === 'feed' && !!feedFav && !feedFav.carried;
  return {
    removeFeed: feedSwap,
    addFeed: feedSwap && !newFeedIsFav,
    moves: moves.map((m) => ({ ...m, addNew: !favItemGuids.has(m.newItemGuid) })),
    unmatched,
  };
}

/**
 * A favorites row after Podcast Index answered for it: the FRESH row, with
 * three things kept from the row painted this cycle.
 *
 * - `medium`: a resolved one wins; PI not reporting one must not blank the hint
 *   another app put on the wire.
 * - `addedAt`: a real one is kept, so a backfill does not bubble the row to the
 *   top; a placeholder's 0 is not inherited.
 * - `carried`: set by the paint loop THIS cycle, so it is not stale. The merge
 *   used to rebuild the row without it, which made a row the device must not
 *   publish look like its own until the next hydrate. Re-resolving rows on a
 *   closed host sends more rows through here, which is why it is pinned now.
 *
 * **Null when there is no painted row.** The paint loop gives every entry a row,
 * so an absent one LEFT the store after the paint — a heart, or a REPLACE on
 * exactly the closed-host rows that are being re-resolved. Returning the fresh
 * row re-added it with a new `addedAt`, and the next sync republished it. The
 * caller skips a null.
 */
export function mergeResolvedRow<T extends { addedAt: number; medium?: string; carried?: boolean }>(
  prev: T | undefined,
  fresh: T,
): T | null {
  if (!prev) return null;
  return {
    ...fresh,
    medium: fresh.medium ?? prev.medium,
    addedAt: prev.addedAt ? prev.addedAt : fresh.addedAt,
    carried: prev.carried,
  };
}
