import { readCappedJson } from '../capped-body';
import { BRAND } from '../brand';
import { mapLimit } from '../util';
import { createBoundedCache } from '../bounded-cache';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_PLAYLIST_URLS, MUSICL_PUBLISHER_URL, communityFeedUrl } from '../curated-playlists';
import { reqOnce, type ReqLimits } from '../relay-req';
import { PLAYLIST_KIND, classifyPlaylist, newestVersions, playlistDeleted, playlistGuidKey } from '../playlist-pointer';
import { PLAYLIST_FEED_TIMEOUT_MS, readPlaylistFeed, trustPlaylistPointer, type FeedHop } from '../playlist-trust';
import { communityStoreConfigured, findPlaylistByGuid } from './store';
import { readSavedLists, type SavedList } from './collect-lists';
import { COLLECT_APP_LISTS, MAX_MISSES, listDrop, type SavedFind, type SiteList } from './collect-list-rules';
import { readAllowedSites, readCollectDecisions, saveMakerDelete, tiePointer, type CollectDecisionRow } from './collect-decisions';
import {
  COLLECT_CAPS, allowedSiteFor, allowedSiteText, anyCollectOn, applyDeletes, capCandidates, collectOrder, collectState, collectSwitches, contestedGuids, effectiveDecision,
  hiddenElsewhere, isOwnFeedUrl, plainTitle, podpingCandidates, pointerEnded, pointerSourceApp, saneCreatedAt, storablePointerAddress, urlOnSite, withdrawnByMaker,
  type AllowedSite,
  type CollectCandidate, type CollectDecision, type CollectFeedAnswer, type CollectPointerTrust,
  type CollectSource, type CollectState, type CollectSwitches, type PodpingRowLike,
} from './collect-rules';

// SERVER-ONLY. The playlist COLLECTOR (docs/feeds.md, "Collected playlists"): the
// playlists that other apps make, from three sources, each behind its own server switch
// (lib/community/collect-rules.ts, which holds the rules):
//   COMMUNITY_COLLECT_LISTS    the lists of other sites, from the table that /admin's check
//                              writes (lib/community/collect-lists.ts): a scan asks no site
//   COMMUNITY_COLLECT_POINTERS kind 32333 pointer events on `COLLECT_RELAYS`
//   COMMUNITY_COLLECT_PODPING  musicL podpings in the podping viewer (PODPING_VIEWER_URL)
// A switch that is off sends no request. A find of any source shows only after a yes in
// /admin, or when its feed is on an allowed site there (Chad, 2026-12-18).
//
// EVERY FEED URL A SOURCE NAMES IS HOSTILE INPUT. It is read only through
// `readPlaylistFeed` / `trustPlaylistPointer` (lib/playlist-trust.ts: `safeFetch`, https
// only, 8 s, 4 MB). The sources themselves are operator config: the viewer and the
// relays are fixed addresses, and an app's list is read through `safeFetch` too.
//
// BOUNDED. A pointer can name any URL, and anyone can publish thousands: candidates are
// deduplicated and capped per host, per signer, per source and in all BEFORE any read
// (`capCandidates`, `COLLECT_CAPS`), in `collectOrder` (an admin's yes first, so a flood
// cannot evict it, and outside every cap but its own), the reads run `COLLECT_FANOUT` at a time, and a whole run stops
// starting reads at `RUN_BUDGET_MS`. A verdict is kept `VERDICT_MS` per instance (the
// store's GUID answer with it: a GUID our store gains later refuses the feed within that).
// A signed time outside the clock (`saneCreatedAt`) drops its own event only.
//
// DEGRADED means "what is missing may pass": a source that did not answer, a relay whose
// window was full or whose delete read did not finish, a cap that dropped a candidate, a
// read the budget did not reach, a store lookup that failed, or a throw. A failed store lookup is never a pass: the
// feed is `unreadable`. lib/playlist-trust.ts's own lookup fails closed too (Chad,
// 2026-12-17), but this module asks the store itself, before the trust rule, so a failed
// lookup also marks the scan degraded. Nothing here throws to a caller.
//
// A MAKER'S DELETE (Chad, 2026-12-19: a deleted pointer leaves by itself). A yes is tied to
// the address of the maker's pointer, and a tombstone or a kind 5 of that SAME KEY, at least
// as new as the approved version, ends it. A run asks the relays for those addresses BY NAME,
// so a flood of other events cannot push the delete out of a window. Silence is never a
// delete. The delete is SAVED (`settle`): the playlist stays off when that relay is down
// later, and a new pointer waits for a new yes. `official` feeds never end this way.
//
// CONTESTED GUIDS. Two outside feeds that claim one GUID both stay off until an admin
// says yes to one (`contestedGuids`): an attacker's own feed can carry another app's
// GUID and pass the trust rule. A GUID is compared in lower case everywhere (`guidKeyOf`).
//
// A RUN IS KEPT PER INSTANCE (`SCAN_FRESH_MS`, `SCAN_DEGRADED_MS`): a reader never
// starts a scan per visit. The admin words and the allowed sites are NOT part of it:
// `collectedPlaylists` reads them on every call, so a yes in /admin counts at once (the caller's own copy,
// such as List B's, is the caller's to drop).
//
// THE SEAM for List B (`/feeds/directory.opml`) and the /playlists page: `collectedPlaylists()`
// gives one entry per feed, `{ feedUrl, feedGuid, sourceApp, source, foundAt, title }`. Nothing
// here pings Podcast Index or podping about a collected feed.

/** Where pointers are read. FIXED, never a relay an event names. Chad's own relays first. */
export const COLLECT_RELAYS: readonly string[] = ['wss://chadf.nostr1.com', 'wss://podtards.com', 'wss://relay.primal.net', 'wss://relay.damus.io', 'wss://nos.lol'];
/** relay.damus.io refuses a socket that names itself (lib/most-favorited-server.ts on ui-batch). */
const NO_UA_RELAYS = new Set(['wss://relay.damus.io']);
const relayHeaders = (url: string) => (NO_UA_RELAYS.has(url) ? undefined : { 'User-Agent': BRAND.userAgent });

/** What one relay may cost one query. */
const RELAY_LIMITS: ReqLimits = { waitMs: 8_000, maxEvents: 1_000, maxBytes: 4 * 1024 * 1024, maxMessageBytes: 64 * 1024 };
/** Events asked of one relay per kind. */
const RELAY_ASK = 1_000;

/** Podping finds kept per run. */
const PODPING_MAX = 100;
/** Feed reads at once. */
const COLLECT_FANOUT = 6;
/** One run, every read included; the admin route's `maxDuration` is 60 s. */
const RUN_BUDGET_MS = 40_000;

const SCAN_FRESH_MS = 10 * 60_000;
const SCAN_DEGRADED_MS = 2 * 60_000;
const VERDICT_MS = 10 * 60_000;

/** One viewer request. */
const VIEWER_WAIT_MS = 5_000;
const VIEWER_MAX_BYTES = 1024 * 1024;

/** Where the collector reads. Tests pass their own; the app uses `defaultCollectConfig()`. */
export interface CollectConfig {
  switches: CollectSwitches;
  /** The sites of /admin's check (`checkLists`). A scan reads what that check saved, never a site. */
  lists: readonly SiteList[];
  relays: readonly string[];
  /** The podping viewer's base URL (operator config), or null. */
  viewerUrl: string | null;
}

export function defaultCollectConfig(): CollectConfig {
  return {
    switches: collectSwitches(process.env),
    lists: COLLECT_APP_LISTS,
    relays: COLLECT_RELAYS,
    viewerUrl: (process.env.PODPING_VIEWER_URL ?? '').trim().replace(/(^|[^/])\/+$/, '$1') || null,
  };
}

/** One candidate, read and checked; the admin words are applied later (`judge`). */
interface CheckedFind {
  candidate: CollectCandidate;
  answer: CollectFeedAnswer;
  pointerTrust: CollectPointerTrust | null;
  storeUrlForGuid: string | null;
  storeLookupFailed: boolean;
  /** The feed's GUID in lower case (`guidKeyOf`): the pointer's verified claim, or the feed's channel GUID. */
  feedGuid: string | null;
  /** The address that answered, after the redirects; null when none did. */
  finalUrl: string | null;
}

/** One run of every source that is on. */
export interface CollectScan {
  finds: CheckedFind[];
  /** A source or a read did not answer: what is missing may pass. */
  degraded: boolean;
  /** The maker's deletes of the pointers that a yes is tied to: address to `created_at`. */
  deletes: ReadonlyMap<string, number>;
}

// ---- the sources --------------------------------------------------------------------

/** A saved read of a feed, as `collectState` reads a feed's answer. */
const savedAnswer = (f: SavedFind): NonNullable<CollectCandidate['saved']> => ({
  answer: f.read?.status === 200 && f.read.misses < MAX_MISSES ? { status: 200, facts: { keys: [], guid: f.read.guid, medium: f.read.medium } }
    : f.read?.status === 410 ? { status: 410, facts: null } : null,
  finalUrl: f.read?.finalUrl ?? null,
});

/** The finds of the sites' lists that passed every check there (`listDrop`), from the table: no site and no feed is asked. */
function listCandidates(lists: readonly SavedList[]): CollectCandidate[] {
  return lists.flatMap((l) => l.finds.filter((f) => listDrop(f) === null).map((f): CollectCandidate => ({
    feedUrl: f.url, source: 'list', sourceApp: l.app, foundAt: f.foundAt, title: f.read?.title ?? f.title, saved: savedAnswer(f),
  })));
}

type RelayEvent = Awaited<ReturnType<typeof reqOnce>>['events'][number];

/** Addresses asked of a relay in one REQ. */
const ADDRESSES_PER_REQ = 100;

/** The deletes a relay holds for the pointers that a yes is tied to: their newest versions, and each author's kind 5. */
function askDeletes(url: string, addresses: readonly string[]) {
  const reqs: ReturnType<typeof reqOnce>[] = [];
  for (let i = 0; i < addresses.length; i += ADDRESSES_PER_REQ) {
    const part = new Set(addresses.slice(i, i + ADDRESSES_PER_REQ));
    const authors = [...new Set([...part].map((a) => a.split(':')[1]))];
    const ds = [...new Set([...part].map((a) => a.split(':').slice(2).join(':')))];
    const opts = { limits: RELAY_LIMITS, headers: relayHeaders(url) };
    reqs.push(
      reqOnce(url, { kinds: [PLAYLIST_KIND], authors, '#d': ds, limit: RELAY_ASK }, PLAYLIST_KIND, { ...opts, accept: (e) => part.has(classifyPlaylist(e).address ?? '') }),
      reqOnce(url, { kinds: [5], authors, '#a': [...part], limit: RELAY_ASK }, 5, { ...opts, accept: (e) => e.tags.some((t) => t[0] === 'a' && part.has(t[1])) }),
    );
  }
  return Promise.all(reqs);
}

/**
 * Every pointer on the relays, newest version per address, deletes applied; `cands` null
 * when no relay answered. `degraded` when a relay that answered may have held back a pointer
 * (its window was full) or a delete (its delete read did not finish). `approved` are the
 * addresses that a yes is tied to, with the delete saved for each (or null): `deletes` gives
 * back every one that its own key deleted, saved or seen now, whatever else did not answer.
 */
async function readPointers(relays: readonly string[], approved: ReadonlyMap<string, number | null>): Promise<{ cands: CollectCandidate[] | null; degraded: boolean; deletes: Map<string, number> }> {
  // A pointer deleted before is asked for too: announced again, it can be deleted again.
  const asked = [...approved.keys()];
  // FIRST, and alone: the general windows hold up to 2000 events of strangers per relay, and
  // each signature is checked on this one thread. Beside them, a flood used up the time limit
  // of this read before its answer was handled, and the delete was missed (measured on a busy Mac).
  const namedRuns = await Promise.all(relays.map((u) => askDeletes(u, asked)));
  const runs = await Promise.all(relays.map(async (u, i) => {
    const [lists, deletes] = await Promise.all([
      reqOnce(u, { kinds: [PLAYLIST_KIND], limit: RELAY_ASK }, PLAYLIST_KIND, { limits: RELAY_LIMITS, headers: relayHeaders(u) }),
      reqOnce(u, { kinds: [5], '#k': [String(PLAYLIST_KIND)], limit: RELAY_ASK }, 5, { limits: RELAY_LIMITS, headers: relayHeaders(u) }),
    ]);
    return { lists, deletes, named: namedRuns[i] };
  }));
  const degraded = runs.some((r) => !r.lists.eose || r.lists.events.length >= RELAY_ASK
    || (r.lists.events.length > 0 && (!r.deletes.eose || r.deletes.events.length >= RELAY_ASK))
    || r.named.some((n) => !n.eose || n.events.length >= RELAY_ASK));
  const events = new Map<string, RelayEvent>();
  const kind5s = new Map<string, RelayEvent>();
  // A signed `created_at` is any number its signer likes: one far outside the clock would
  // throw in `toISOString`, or win every newest-wins compare. It costs only its own event.
  const nowMs = Date.now();
  for (const r of runs) {
    for (const e of [r.lists, r.deletes, ...r.named].flatMap((x) => x.events)) {
      if (saneCreatedAt(e.created_at, nowMs)) (e.kind === 5 ? kind5s : events).set(e.id, e);
    }
  }
  // The newest kind 5 of an author for each of their addresses. `playlistDeleted` walks every
  // `a` tag of the deletes it gets: with all of them, one key that fills the relays' windows
  // with deletes would cost each pointer a walk of hundreds of thousands of tags.
  const deleteOf = new Map<string, RelayEvent>();
  for (const k of kind5s.values()) {
    for (const t of k.tags) {
      if (t[0] !== 'a' || typeof t[1] !== 'string' || !t[1].startsWith(`${PLAYLIST_KIND}:${k.pubkey}:`)) continue;
      const have = deleteOf.get(t[1]);
      if (!have || k.created_at > have.created_at) deleteOf.set(t[1], k);
    }
  }
  // What ends a yes: the address holds the key, so a kind 5 (above) and a tombstone both
  // come from the key that made the pointer. Every relay's tombstone counts, not only the
  // newest version: a maker who announced the playlist again did delete it before.
  const deletes = new Map<string, number>();
  const sawDelete = (address: string, at: number | null | undefined) => {
    if (typeof at === 'number' && at > (deletes.get(address) ?? -1)) deletes.set(address, at);
  };
  for (const [address, savedAt] of approved) {
    sawDelete(address, savedAt);
    sawDelete(address, deleteOf.get(address)?.created_at);
  }
  for (const ev of events.values()) {
    const c = classifyPlaylist(ev);
    if (c.form === 'tombstone' && c.address && approved.has(c.address)) sawDelete(c.address, ev.created_at);
  }
  if (!runs.some((r) => r.lists.eose)) return { cands: null, degraded: true, deletes };
  const out: CollectCandidate[] = [];
  for (const ev of newestVersions([...events.values()]).sort((a, b) => b.created_at - a.created_at)) {
    const c = classifyPlaylist(ev);
    const del = c.address ? deleteOf.get(c.address) : undefined;
    if (playlistDeleted(ev, del ? [del] : [])) continue;
    if (c.form !== 'pointer' || !c.feedUrl || !c.address || !storablePointerAddress(c.address)) continue;
    // A saved delete, when the relay that served it is silent: an old copy is not a new pointer.
    if (ev.created_at <= (deletes.get(c.address) ?? -1)) continue;
    out.push({
      feedUrl: c.feedUrl,
      source: 'pointer',
      sourceApp: pointerSourceApp(ev.tags),
      foundAt: new Date(ev.created_at * 1000).toISOString(),
      title: plainTitle(c.title),
      pubkey: ev.pubkey,
      feedGuid: c.feedGuid,
      pointer: { address: c.address, at: ev.created_at },
    });
  }
  return { cands: out, degraded, deletes };
}

/** One GET of the podping viewer (operator config): JSON, or null. */
async function viewerGet(base: string, path: string): Promise<unknown> {
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { Accept: 'application/json', 'User-Agent': BRAND.userAgent },
      signal: AbortSignal.timeout(VIEWER_WAIT_MS),
      redirect: 'error',
      cache: 'no-store',
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return await readCappedJson(res, VIEWER_MAX_BYTES);
  } catch {
    return null;
  }
}

const rowsOf = (j: unknown): PodpingRowLike[] | null => {
  const p = (j as { podpings?: unknown } | null)?.podpings;
  return Array.isArray(p) ? (p as PodpingRowLike[]) : null;
};

/**
 * The musicL feeds of recent podpings: the viewer's medium filter (feeds Podcast Index
 * knows as musicL), the MSP pusher's own account (`/api/config`), and the newest page of
 * every medium, where the signer's declared medium finds the feeds PI does not hold.
 * Null when the viewer answered none of them.
 */
async function readPodpings(base: string): Promise<CollectCandidate[] | null> {
  const config = await viewerGet(base, '/api/config');
  const msp = (config as { mspAccount?: unknown } | null)?.mspAccount;
  const paths = ['/api/podpings?medium=musicL&limit=200', '/api/podpings?limit=200'];
  if (typeof msp === 'string' && /^[a-z0-9.-]{3,16}$/.test(msp)) paths.push(`/api/podpings?signer=${encodeURIComponent(msp)}&limit=200`);
  const pages = (await Promise.all(paths.map((p) => viewerGet(base, p)))).map(rowsOf);
  if (pages.every((p) => p === null)) return null;
  return podpingCandidates(pages.flatMap((p) => p ?? []), PODPING_MAX);
}

// ---- the checks ---------------------------------------------------------------------

const verdicts = createBoundedCache<Omit<CheckedFind, 'candidate'>>({ maxAgeMs: VERDICT_MS, maxEntries: 1_000 });

/**
 * A find's GUID as every later step compares it: the store's question, the contest and the
 * answer. Lower case, once, here: a copy of a stored GUID in capitals asked the store for a
 * GUID it does not hold, and showed as a new playlist.
 */
const guidKeyOf = (guid: string | null | undefined): string | null => (guid ? playlistGuidKey(guid) : null);

/** The feed URL under which the store holds `guid` (null: none), or `failed` when it could not be asked. */
async function storeUrlFor(guid: string | null): Promise<{ url: string | null; failed: boolean }> {
  if (!guid || !communityStoreConfigured()) return { url: null, failed: false };
  try {
    const row = await findPlaylistByGuid(guid);
    return { url: row ? communityFeedUrl(row.id) : null, failed: false };
  } catch {
    return { url: null, failed: true };
  }
}

/**
 * Read by the trust rule: a pointer. Not one made from a saved yes: that names no signer,
 * and Chad's yes, bound to the URL and the GUID, is what the rule would give.
 */
const byPointer = (c: CollectCandidate) => c.source === 'pointer' && !c.approved;

async function check(c: CollectCandidate): Promise<Omit<CheckedFind, 'candidate'>> {
  const key = `${byPointer(c) ? 'pointer' : 'feed'}|${c.feedUrl}|${c.pubkey ?? ''}|${c.feedGuid ?? ''}`;
  const hit = verdicts.get(key, Date.now());
  if (hit) return hit.value;
  if (c.saved) {
    const guid = guidKeyOf(c.saved.answer?.facts?.guid);
    const store = await storeUrlFor(guid);
    // Not kept: the table has the read, and the next check may change it.
    return { answer: c.saved.answer, pointerTrust: null, storeUrlForGuid: store.url, storeLookupFailed: store.failed, feedGuid: guid, finalUrl: c.saved.finalUrl };
  }
  let v: Omit<CheckedFind, 'candidate'>;
  const hops: FeedHop[] = [];
  const finalUrl = () => hops.at(-1)?.to ?? c.feedUrl;
  if (byPointer(c)) {
    const guid = guidKeyOf(c.feedGuid);
    // The store's claim first, asked here so a failed lookup is never a pass; then the trust rule.
    const store = await storeUrlFor(guid);
    const claimed = store.url !== null && store.url !== c.feedUrl;
    const t: CollectPointerTrust | null = store.failed ? null
      : claimed || !c.pubkey ? 'refused'
      : await trustPlaylistPointer({ pubkey: c.pubkey, feedUrl: c.feedUrl, feedGuid: guid }, hops);
    v = { answer: null, pointerTrust: t, storeUrlForGuid: store.url, storeLookupFailed: store.failed, feedGuid: guid, finalUrl: t === 'trusted' ? finalUrl() : null };
  } else {
    const answer = await readPlaylistFeed(c.feedUrl, hops);
    const guid = guidKeyOf(answer?.facts?.guid);
    const store = await storeUrlFor(guid);
    v = { answer, pointerTrust: null, storeUrlForGuid: store.url, storeLookupFailed: store.failed, feedGuid: guid, finalUrl: answer ? finalUrl() : null };
  }
  // Only a verdict the feed and the store gave is kept: "could not ask" is asked again next run.
  const unreadable = v.storeLookupFailed
    || (byPointer(c) ? v.pointerTrust === 'unreadable' : !v.answer || (v.answer.status !== 200 && v.answer.status !== 410));
  if (!unreadable) verdicts.set(key, v, Date.now());
  return v;
}

const curated = new Set(COMMUNITY_PLAYLIST_URLS);
const excluded = (url: string) => curated.has(url) || isOwnFeedUrl(url, COMMUNITY_FEED_ORIGIN);

/** Chad's own playlist repository, the branch that his publisher feed is on. */
const CHAD_PLAYLISTS: AllowedSite = (() => {
  const u = new URL(MUSICL_PUBLISHER_URL);
  return { host: u.hostname, path: u.pathname.split('/').slice(0, 6).join('/') };
})();

/**
 * An official playlist: one in Chad's own repository, on the curated list, or served by this
 * app. No Nostr delete ever ends its yes (Chad, 2026-12-19). /playlists lists those from his
 * publisher feed, the code and the store, and none of the three reads a pointer; this covers
 * one of his playlists that only the collector names.
 */
const official = (url: string) => excluded(url) || urlOnSite(url, CHAD_PLAYLISTS);

/**
 * One run of every source `config` turns on, with every candidate read and checked.
 * Uncached: the app goes through `collectedPlaylists` / `collectAdminList`.
 */
export async function collectScan(config: CollectConfig, decisions: readonly CollectDecisionRow[], sites: readonly AllowedSite[] = [], saved: readonly SavedList[] = []): Promise<CollectScan> {
  const deadline = Date.now() + RUN_BUDGET_MS;
  const s = config.switches;
  let degraded = false;
  const lists = s.lists ? listCandidates(saved) : [];
  // A playlist Chad said yes to keeps its saved read too, whatever it says now.
  const savedReads = new Map(s.lists ? saved.flatMap((l) => l.finds.filter((f) => f.read).map((f) => [f.url, savedAnswer(f)] as const)) : []);
  const tied = new Map(decisions.filter((d) => d.decision === 'yes' && d.pointerAddress && !official(d.feedUrl))
    .map((d) => [d.pointerAddress as string, pointerEnded(d) ? d.pointerDeletedAt ?? null : null]));
  const [pointerRun, podpings] = await Promise.all([
    s.pointers ? readPointers(config.relays, tied).catch(() => null) : Promise.resolve({ cands: [], degraded: false, deletes: new Map<string, number>() }),
    s.podping && config.viewerUrl ? readPodpings(config.viewerUrl) : Promise.resolve(s.podping ? null : []),
  ]);
  const pointers = pointerRun?.cands ?? null;
  const deletes: ReadonlyMap<string, number> = pointerRun?.deletes ?? new Map<string, number>();
  if (pointers === null || pointerRun?.degraded || podpings === null) degraded = true;
  // Every yes is a candidate of its own, while its source is on: no flood of pointers or
  // podpings can keep it from the read, and it stays when its source names it no more (the
  // viewer's window moved on, the app's list dropped it, no relay answered). It goes off
  // with a HIDE, a 410, a changed GUID, or its maker's signed delete.
  const named = new Map([...lists, ...(podpings ?? [])].map((c) => [c.feedUrl, c]));
  const sourceOn: Record<CollectSource, boolean> = { list: s.lists, pointer: s.pointers, podping: s.podping };
  const approved: CollectCandidate[] = applyDeletes(decisions, deletes, official).words.filter((d) => d.decision === 'yes' && !pointerEnded(d) && sourceOn[d.source]).map((d) => ({
    feedUrl: d.feedUrl, source: d.source, sourceApp: named.get(d.feedUrl)?.sourceApp ?? (d.source === 'pointer' ? 'nostr' : d.source),
    foundAt: d.foundAt ?? d.decidedAt, title: plainTitle(d.title), approved: true,
    // With no saved read it does not show until the next check. Read here, a visitor would ask the site.
    ...(d.source === 'list' ? { saved: savedReads.get(d.feedUrl) ?? { answer: null, finalUrl: null } } : {}),
  }));
  const trusted = (url: string) => sites.some((s) => urlOnSite(url, s));
  const { kept: candidates, capped } = capCandidates(
    collectOrder({ approved, lists, pointers: pointers ?? [], podpings: podpings ?? [] }, trusted),
    COLLECT_CAPS,
    excluded,
    trusted,
  );
  // A capped find may be a real one: the answer must say it may be short.
  if (capped > 0) degraded = true;
  const checked = await mapLimit(candidates, COLLECT_FANOUT, async (c) => {
    if (deadline - Date.now() < PLAYLIST_FEED_TIMEOUT_MS + 1_000) return null;
    try {
      return { candidate: c, ...(await check(c)) };
    } catch {
      return null;
    }
  });
  const finds = checked.filter((x): x is CheckedFind => x !== null);
  if (finds.length < checked.length || finds.some((f) => f.storeLookupFailed)) degraded = true;
  return { finds, degraded, deletes };
}

/** One found feed with its verdict, as /admin shows it. */
export interface CollectFind {
  feedUrl: string;
  feedGuid: string | null;
  source: CollectSource;
  sourceApp: string;
  foundAt: string;
  title: string | null;
  /** `withdrawn` is a row of `collectAdminList` only: the maker deleted it, and nothing names it now. */
  state: CollectState | 'withdrawn';
  decision: CollectDecision | null;
  /** The allowed site it is on (`allowedSiteText`), or null. */
  site: string | null;
  /** A word whose feed no source names now: a HIDE, listed so it can come off, or a `withdrawn` one. */
  orphan: boolean;
  /** The pointer a yes on this row is tied to, or null. */
  pointer: { address: string; at: number } | null;
  /** A yes was given, and then the maker deleted the pointer. It waits for a new yes. */
  withdrawn: boolean;
}

/** States that pass every check but the admin's word. */
const PASSING: ReadonlySet<CollectState> = new Set(['show', 'pending']);

/** How far a find got: it shows, it waits for an admin, or it dropped out. */
const rank = (s: CollectFind['state']) => (s === 'show' ? 0 : s === 'pending' || s === 'contested' || s === 'declined' ? 1 : 2);

/** The scan's finds with the admin words and the allowed sites applied, one per feed URL (the furthest state, then the first source). */
export function judge(scan: CollectScan, saved: readonly CollectDecisionRow[], sites: readonly AllowedSite[] = []): CollectFind[] {
  const decisions = applyDeletes(saved, scan.deletes, official).words;
  const words = new Map(decisions.map((d) => [d.feedUrl, d]));
  const withdrawn = (f: CheckedFind, announcedAt: number | null = null) => !official(f.candidate.feedUrl)
    && withdrawnByMaker(f.candidate.feedUrl, f.feedGuid, decisions, announcedAt);
  const siteOf = (f: CheckedFind) => allowedSiteFor(f.candidate.feedUrl, f.finalUrl, sites);
  const stateOf = (f: CheckedFind, contested: boolean, decision: CollectDecision | null) => collectState({
    source: byPointer(f.candidate) ? 'pointer' : 'list', answer: f.answer, pointerTrust: f.pointerTrust, storeUrlForGuid: f.storeUrlForGuid,
    storeLookupFailed: f.storeLookupFailed, contested, feedUrl: f.candidate.feedUrl, decision, allowed: siteOf(f) !== null,
    hiddenElsewhere: siteOf(f) !== null && hiddenElsewhere(f.candidate.feedUrl, f.feedGuid, decisions),
    withdrawn: withdrawn(f, f.pointerTrust === 'trusted' ? f.candidate.pointer?.at ?? null : null),
  });
  // A pointer's yes stands for the trust rule only while it counts: taken off, ended by its
  // maker, or given to another GUID, that read drops out, and the pointer itself is judged by the rule.
  const finds = scan.finds.filter((f) => !(f.candidate.approved && f.candidate.source === 'pointer')
    || effectiveDecision(words.get(f.candidate.feedUrl), f.feedGuid) === 'yes');
  // Pass 1, with no word: which finds pass every check, so their GUID claims count.
  const contested = contestedGuids(finds
    .filter((f) => PASSING.has(stateOf(f, false, null)))
    .map((f) => ({ feedUrl: f.candidate.feedUrl, feedGuid: f.feedGuid })));
  const out: CollectFind[] = [];
  const fromYes = new Set<CollectFind>();
  for (const f of finds) {
    const c = f.candidate;
    const decision = effectiveDecision(words.get(c.feedUrl), f.feedGuid);
    const state = stateOf(f, !!f.feedGuid && contested.has(f.feedGuid), decision);
    const site = siteOf(f);
    out.push({ feedUrl: c.feedUrl, feedGuid: f.feedGuid, source: c.source, sourceApp: c.sourceApp, foundAt: c.foundAt, title: c.title, state, decision, site: site && allowedSiteText(site), orphan: false,
      pointer: c.pointer ?? null, withdrawn: decision === null && withdrawn(f) });
    if (c.approved) fromYes.add(out[out.length - 1]);
  }
  // One row per feed: the one that gets furthest. A stranger's newer pointer to a feed is
  // refused, and must not stand in front of the maker's, which shows or waits for a word.
  // At the same state the maker's pointer wins over the row of a saved yes: it names its app.
  const best = new Map<string, CollectFind>();
  for (const f of [...out].sort((a, b) => Number(fromYes.has(a)) - Number(fromYes.has(b)))) {
    const have = best.get(f.feedUrl);
    if (!have || rank(f.state) < rank(have.state)) best.set(f.feedUrl, f);
  }
  return out.filter((f) => best.get(f.feedUrl) === f);
}

// ---- the cached run, and the two readers ----------------------------------------------

/** One run per config: a run of one config is never another's answer. */
let memo: { key: string; at: number; value: CollectScan } | null = null;
let inFlight: { key: string; run: Promise<CollectScan> } | null = null;

async function cachedScan(config: CollectConfig, decisions: readonly CollectDecisionRow[], sites: readonly AllowedSite[], saved: readonly SavedList[]): Promise<CollectScan> {
  // With the time of each site's last good read: a check in /admin counts at once, on every instance.
  const key = JSON.stringify([config, saved.map((l) => [l.app, l.okAt, l.triedAt])]);
  const now = Date.now();
  if (memo && memo.key === key && now - memo.at < (memo.value.degraded ? SCAN_DEGRADED_MS : SCAN_FRESH_MS)) return memo.value;
  if (inFlight?.key !== key) {
    const run = collectScan(config, decisions, sites, saved)
      .catch((): CollectScan => ({ finds: [], degraded: true, deletes: new Map() }))
      .then((value) => {
        memo = { key, at: Date.now(), value };
        return value;
      })
      .finally(() => { if (inFlight?.run === run) inFlight = null; });
    inFlight = { key, run };
  }
  return inFlight.run;
}

/**
 * Writes what a run learned about the yeses: the makers' deletes, and the pointer of a yes
 * that had none. The answer of this call does not need the write (`judge` applies the same
 * deletes), so a failed one is tried again by the next call. Never throws.
 */
async function settle(scan: CollectScan, decisions: readonly CollectDecisionRow[]): Promise<void> {
  const { words, ended } = applyDeletes(decisions, scan.deletes, official);
  const writes: Promise<void>[] = ended.map((w) => saveMakerDelete(w));
  const free = new Map(words.filter((w) => w.decision === 'yes' && !w.pointerAddress && !official(w.feedUrl)).map((w) => [w.feedUrl, w]));
  for (const f of scan.finds) {
    const { feedUrl, pointer } = f.candidate;
    const w = free.get(feedUrl);
    if (!w || !pointer || !f.feedGuid || f.pointerTrust !== 'trusted' || effectiveDecision(w, f.feedGuid) !== 'yes') continue;
    free.delete(feedUrl);
    writes.push(tiePointer(feedUrl, f.feedGuid, pointer));
  }
  const failed = (await Promise.allSettled(writes)).filter((r) => r.status === 'rejected').length;
  if (failed) console.warn(`[collect] ${failed} of ${writes.length} pointer writes did not save; the next call tries again`);
}

/** One collected playlist: the List B entry (plan: feed URL + feed GUID + source app + date found). */
export interface CollectedPlaylist {
  feedUrl: string;
  feedGuid: string;
  source: CollectSource;
  sourceApp: string;
  foundAt: string;
  title: string | null;
}

/**
 * Every collected playlist that shows now, one per feed URL. Empty, with no request,
 * when every switch is off. The admin words and the allowed sites are read on each call; when they cannot be
 * read, NOTHING is shown (a "no" must never be skipped) and the answer is degraded.
 * Never throws.
 */
export async function collectedPlaylists(config: CollectConfig = defaultCollectConfig()): Promise<{ playlists: CollectedPlaylist[]; degraded: boolean }> {
  if (!anyCollectOn(config.switches)) return { playlists: [], degraded: false };
  try {
    const [decisions, sites, saved] = await Promise.all([readCollectDecisions(), readAllowedSites(), config.switches.lists ? readSavedLists() : []]);
    const scan = await cachedScan(config, decisions, sites, saved);
    await settle(scan, decisions);
    const playlists = judge(scan, decisions, sites)
      .filter((f): f is CollectFind & { feedGuid: string } => f.state === 'show' && !!f.feedGuid)
      .map(({ feedUrl, feedGuid, source, sourceApp, foundAt, title }) => ({ feedUrl, feedGuid, source, sourceApp, foundAt, title }));
    return { playlists, degraded: scan.degraded };
  } catch {
    // The words could not be read (or anything else threw): a no must never be skipped.
    return { playlists: [], degraded: true };
  }
}

/** The states /admin lists: a find it can show, hide or let through. */
const ADMIN_STATES: ReadonlySet<CollectFind['state']> = new Set(['show', 'pending', 'contested', 'declined']);

/**
 * Every find /admin can act on: shown, waiting for a yes, contested, or declined, then
 * each HIDE that no source names now (`orphan`), so it can come off, and each yes that its
 * maker ended and nothing names now (`withdrawn`), so Chad sees why it left. THROWS when the
 * admin words cannot be read: /admin must say so, never draw a word it did not read.
 */
export async function collectAdminList(config: CollectConfig = defaultCollectConfig()): Promise<{ finds: CollectFind[]; sites: AllowedSite[]; lists: SavedList[]; degraded: boolean }> {
  const [decisions, sites, saved] = await Promise.all([readCollectDecisions(), readAllowedSites(), config.switches.lists ? readSavedLists() : []]);
  const scan = await cachedScan(config, decisions, sites, saved);
  await settle(scan, decisions);
  const finds = judge(scan, decisions, sites).filter((f) => ADMIN_STATES.has(f.state));
  const listed = new Set(finds.map((f) => f.feedUrl));
  for (const d of applyDeletes(decisions, scan.deletes, official).words) {
    const ended = d.decision === 'yes' && pointerEnded(d);
    if ((d.decision !== 'no' && !ended) || listed.has(d.feedUrl)) continue;
    finds.push({
      feedUrl: d.feedUrl, feedGuid: null, source: d.source, sourceApp: d.source, foundAt: d.foundAt ?? d.decidedAt,
      title: d.title || null, state: ended ? 'withdrawn' : 'declined', decision: d.decision, site: null, orphan: true,
      pointer: null, withdrawn: ended,
    });
  }
  return { finds, sites, lists: saved, degraded: scan.degraded };
}
