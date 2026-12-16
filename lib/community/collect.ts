import { safeFetch } from '../safe-fetch';
import { readCappedJson, readCappedText } from '../capped-body';
import { serverUserAgent } from '../user-agent';
import { BRAND } from '../brand';
import { decodeXmlEntities, findTags, readAttr } from '../feed-xml';
import { mapLimit } from '../util';
import { createBoundedCache } from '../bounded-cache';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_PLAYLIST_URLS, communityFeedUrl } from '../curated-playlists';
import { reqOnce, type ReqLimits } from '../relay-req';
import { PLAYLIST_KIND, classifyPlaylist, newestVersions, playlistDeleted } from '../playlist-pointer';
import { PLAYLIST_FEED_MAX_BYTES, PLAYLIST_FEED_TIMEOUT_MS, readPlaylistFeed, readableFeedUrl, trustPlaylistPointer } from '../playlist-trust';
import { communityStoreConfigured, findPlaylistByGuid } from './store';
import { readCollectDecisions, type CollectDecisionRow } from './collect-decisions';
import {
  COLLECT_APP_LISTS, anyCollectOn, capCandidates, collectState, collectSwitches, isOwnFeedUrl,
  podpingCandidates, pointerSourceApp,
  type CollectCandidate, type CollectDecision, type CollectFeedAnswer, type CollectPointerTrust,
  type CollectSource, type CollectState, type CollectSwitches, type PodpingRowLike,
} from './collect-rules';

// SERVER-ONLY. The playlist COLLECTOR (docs/feeds.md, "Collected playlists"): the
// playlists that other apps make, from three sources, each behind its own server switch
// (lib/community/collect-rules.ts, which holds the rules):
//   COMMUNITY_COLLECT_LISTS    the lists that apps publish (`COLLECT_APP_LISTS`)
//   COMMUNITY_COLLECT_POINTERS kind 30333 pointer events on `COLLECT_RELAYS`
//   COMMUNITY_COLLECT_PODPING  musicL podpings in the podping viewer (PODPING_VIEWER_URL);
//                              a find shows only after a yes in /admin
// A switch that is off sends no request.
//
// EVERY FEED URL A SOURCE NAMES IS HOSTILE INPUT. It is read only through
// `readPlaylistFeed` / `trustPlaylistPointer` (lib/playlist-trust.ts: `safeFetch`, https
// only, 8 s, 4 MB). The sources themselves are operator config: the viewer and the
// relays are fixed addresses, and an app's list is read through `safeFetch` too.
//
// BOUNDED. A pointer can name any URL, and anyone can publish thousands: candidates are
// deduplicated and capped per host, per signer and in all BEFORE any read
// (`capCandidates`), the reads run `COLLECT_FANOUT` at a time, and a whole run stops
// starting reads at `RUN_BUDGET_MS`. A read the budget did not reach marks the run
// degraded. A verdict is kept `VERDICT_MS` per instance.
//
// A RUN IS KEPT PER INSTANCE (`SCAN_FRESH_MS`, `SCAN_DEGRADED_MS`): a reader never
// starts a scan per visit. The admin words are NOT part of it: `collectedPlaylists`
// reads them on every call, so a yes in /admin counts at once (the caller's own copy,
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

/** Candidates read per run, and per host and per signer. */
const CAPS = { total: 150, perHost: 20, perKey: 10 } as const;
/** Entries one app list may name. */
const LIST_MAX_ENTRIES = 300;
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
  lists: readonly { app: string; url: string }[];
  relays: readonly string[];
  /** The podping viewer's base URL (operator config), or null. */
  viewerUrl: string | null;
}

export function defaultCollectConfig(): CollectConfig {
  return {
    switches: collectSwitches(process.env),
    lists: COLLECT_APP_LISTS,
    relays: COLLECT_RELAYS,
    viewerUrl: (process.env.PODPING_VIEWER_URL ?? '').trim().replace(/\/+$/, '') || null,
  };
}

/** One candidate, read and checked; the admin words are applied later (`judge`). */
interface CheckedFind {
  candidate: CollectCandidate;
  answer: CollectFeedAnswer;
  pointerTrust: CollectPointerTrust | null;
  storeUrlForGuid: string | null;
  /** The feed's GUID: the pointer's verified claim, or the feed's channel GUID. */
  feedGuid: string | null;
}

/** One run of every source that is on. */
export interface CollectScan {
  finds: CheckedFind[];
  /** A source or a read did not answer: what is missing may pass. */
  degraded: boolean;
}

// ---- the sources --------------------------------------------------------------------

/** An app's published list: its feeds, or null when it could not be read. */
async function readAppList(list: { app: string; url: string }, foundAt: string): Promise<CollectCandidate[] | null> {
  if (!readableFeedUrl(list.url)) return null;
  try {
    const hops: { status: number; to: string }[] = [];
    const res = await safeFetch(list.url, {
      headers: { 'User-Agent': serverUserAgent(), Accept: 'text/x-opml, application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(PLAYLIST_FEED_TIMEOUT_MS),
    }, hops);
    if (res.status !== 200 || hops.some((h) => !readableFeedUrl(h.to))) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const xml = await readCappedText(res, PLAYLIST_FEED_MAX_BYTES);
    const out: CollectCandidate[] = [];
    const add = (raw: string | undefined, title: string | undefined) => {
      if (!raw || out.length >= LIST_MAX_ENTRIES) return;
      const t = title ? decodeXmlEntities(title).trim().slice(0, 200) : '';
      out.push({ feedUrl: decodeXmlEntities(raw).trim(), source: 'list', sourceApp: list.app, foundAt, title: t || null });
    };
    // OPML: every outline with an xmlUrl. `readAttr`, never a bare regex (check:feedxml).
    for (const { attrs } of findTags(xml, 'outline', { max: LIST_MAX_ENTRIES })) {
      add(readAttr(attrs, 'xmlUrl'), readAttr(attrs, 'text') ?? readAttr(attrs, 'title'));
    }
    // A publisher feed: every musicL remoteItem.
    for (const { attrs } of findTags(xml, 'podcast:remoteItem', { max: LIST_MAX_ENTRIES })) {
      if (readAttr(attrs, 'medium') === 'musicL') add(readAttr(attrs, 'feedUrl'), readAttr(attrs, 'title'));
    }
    return out;
  } catch {
    return null;
  }
}

/** Every pointer on the relays, newest version per address, deletes applied; null when no relay answered. */
async function readPointers(relays: readonly string[]): Promise<CollectCandidate[] | null> {
  const runs = await Promise.all(relays.map(async (u) => {
    const [lists, deletes] = await Promise.all([
      reqOnce(u, { kinds: [PLAYLIST_KIND], limit: RELAY_ASK }, PLAYLIST_KIND, { limits: RELAY_LIMITS, headers: relayHeaders(u) }),
      reqOnce(u, { kinds: [5], '#k': [String(PLAYLIST_KIND)], limit: RELAY_ASK }, 5, { limits: RELAY_LIMITS, headers: relayHeaders(u) }),
    ]);
    return { lists, deletes };
  }));
  if (!runs.some((r) => r.lists.eose)) return null;
  const events = new Map<string, (typeof runs)[number]['lists']['events'][number]>();
  const kind5s = new Map<string, (typeof runs)[number]['deletes']['events'][number]>();
  for (const r of runs) {
    for (const e of r.lists.events) events.set(e.id, e);
    for (const e of r.deletes.events) kind5s.set(e.id, e);
  }
  const deletes = [...kind5s.values()];
  const out: CollectCandidate[] = [];
  for (const ev of newestVersions([...events.values()]).sort((a, b) => b.created_at - a.created_at)) {
    if (playlistDeleted(ev, deletes)) continue;
    const c = classifyPlaylist(ev);
    if (c.form !== 'pointer' || !c.feedUrl) continue;
    out.push({
      feedUrl: c.feedUrl,
      source: 'pointer',
      sourceApp: pointerSourceApp(ev.tags),
      foundAt: new Date(ev.created_at * 1000).toISOString(),
      title: c.title.slice(0, 200) || null,
      pubkey: ev.pubkey,
      feedGuid: c.feedGuid,
    });
  }
  return out;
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

/** The feed URL under which the store holds `guid`, or null. */
async function storeUrlFor(guid: string | null): Promise<string | null> {
  if (!guid || !communityStoreConfigured()) return null;
  try {
    const row = await findPlaylistByGuid(guid);
    return row ? communityFeedUrl(row.id) : null;
  } catch {
    return null;
  }
}

async function check(c: CollectCandidate): Promise<Omit<CheckedFind, 'candidate'>> {
  const key = `${c.source}|${c.feedUrl}|${c.pubkey ?? ''}|${c.feedGuid ?? ''}`;
  const hit = verdicts.get(key, Date.now());
  if (hit) return hit.value;
  let v: Omit<CheckedFind, 'candidate'>;
  if (c.source === 'pointer') {
    // The trust rule, with this app's GUID claims, is lib/playlist-trust.ts's own.
    const t = c.pubkey ? await trustPlaylistPointer({ pubkey: c.pubkey, feedUrl: c.feedUrl, feedGuid: c.feedGuid ?? null }) : 'refused';
    v = { answer: null, pointerTrust: t, storeUrlForGuid: null, feedGuid: c.feedGuid ?? null };
  } else {
    const answer = await readPlaylistFeed(c.feedUrl);
    const guid = answer?.facts?.guid ?? null;
    v = { answer, pointerTrust: null, storeUrlForGuid: await storeUrlFor(guid), feedGuid: guid };
  }
  const unreadable = c.source === 'pointer' ? v.pointerTrust === 'unreadable' : !v.answer || (v.answer.status !== 200 && v.answer.status !== 410);
  if (!unreadable) verdicts.set(key, v, Date.now());
  return v;
}

const curated = new Set(COMMUNITY_PLAYLIST_URLS);
const excluded = (url: string) => curated.has(url) || isOwnFeedUrl(url, COMMUNITY_FEED_ORIGIN);

/**
 * One run of every source `config` turns on, with every candidate read and checked.
 * Uncached: the app goes through `collectedPlaylists` / `collectAdminList`.
 */
export async function collectScan(config: CollectConfig, decisions: readonly CollectDecisionRow[]): Promise<CollectScan> {
  const deadline = Date.now() + RUN_BUDGET_MS;
  const now = new Date().toISOString();
  const s = config.switches;
  let degraded = false;
  const lists = s.lists ? await Promise.all(config.lists.map((l) => readAppList(l, now))) : [];
  const [pointers, podpings] = await Promise.all([
    s.pointers ? readPointers(config.relays) : Promise.resolve([]),
    s.podping && config.viewerUrl ? readPodpings(config.viewerUrl) : Promise.resolve(s.podping ? null : []),
  ]);
  if (lists.some((l) => l === null) || pointers === null || podpings === null) degraded = true;
  // A podping find with a yes stays a candidate after it leaves the viewer's window.
  const approved: CollectCandidate[] = s.podping
    ? decisions.filter((d) => d.source === 'podping' && d.decision === 'yes').map((d) => ({
      feedUrl: d.feedUrl, source: 'podping', sourceApp: 'podping', foundAt: d.foundAt ?? d.decidedAt, title: d.title || null,
    }))
    : [];
  const candidates = capCandidates(
    [...lists.flatMap((l) => l ?? []), ...(pointers ?? []), ...approved, ...(podpings ?? [])],
    CAPS,
    excluded,
  );
  const checked = await mapLimit(candidates, COLLECT_FANOUT, async (c) => {
    if (deadline - Date.now() < PLAYLIST_FEED_TIMEOUT_MS + 1_000) return null;
    return { candidate: c, ...(await check(c)) };
  });
  if (checked.some((x) => x === null)) degraded = true;
  return { finds: checked.filter((x): x is CheckedFind => x !== null), degraded };
}

/** One found feed with its verdict, as /admin shows it. */
export interface CollectFind {
  feedUrl: string;
  feedGuid: string | null;
  source: CollectSource;
  sourceApp: string;
  foundAt: string;
  title: string | null;
  state: CollectState;
  decision: CollectDecision | null;
}

/** The scan's finds with the admin words applied, one per feed URL (the first source wins). */
export function judge(scan: CollectScan, decisions: readonly CollectDecisionRow[]): CollectFind[] {
  const words = new Map(decisions.map((d) => [d.feedUrl, d.decision]));
  const out: CollectFind[] = [];
  const shown = new Set<string>();
  for (const f of scan.finds) {
    const c = f.candidate;
    const decision = words.get(c.feedUrl) ?? null;
    const state = collectState({
      source: c.source, answer: f.answer, pointerTrust: f.pointerTrust,
      storeUrlForGuid: f.storeUrlForGuid, feedUrl: c.feedUrl, decision,
    });
    out.push({ feedUrl: c.feedUrl, feedGuid: f.feedGuid, source: c.source, sourceApp: c.sourceApp, foundAt: c.foundAt, title: c.title, state, decision });
    if (state === 'show') shown.add(c.feedUrl);
  }
  // A feed that one source shows is not also listed as another source's leftover.
  const seen = new Set<string>();
  return out.filter((f) => {
    if (shown.has(f.feedUrl) && f.state !== 'show') return false;
    if (seen.has(f.feedUrl)) return false;
    seen.add(f.feedUrl);
    return true;
  });
}

// ---- the cached run, and the two readers ----------------------------------------------

/** One run per config: a run of one config is never another's answer. */
let memo: { key: string; at: number; value: CollectScan } | null = null;
let inFlight: { key: string; run: Promise<CollectScan> } | null = null;

async function cachedScan(config: CollectConfig, decisions: readonly CollectDecisionRow[]): Promise<CollectScan> {
  const key = JSON.stringify(config);
  const now = Date.now();
  if (memo && memo.key === key && now - memo.at < (memo.value.degraded ? SCAN_DEGRADED_MS : SCAN_FRESH_MS)) return memo.value;
  if (inFlight?.key !== key) {
    const run = collectScan(config, decisions)
      .then((value) => {
        memo = { key, at: Date.now(), value };
        return value;
      })
      .finally(() => { if (inFlight?.run === run) inFlight = null; });
    inFlight = { key, run };
  }
  return inFlight.run;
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
 * when every switch is off. The admin words are read on each call; when they cannot be
 * read, NOTHING is shown (a "no" must never be skipped) and the answer is degraded.
 * Never throws.
 */
export async function collectedPlaylists(config: CollectConfig = defaultCollectConfig()): Promise<{ playlists: CollectedPlaylist[]; degraded: boolean }> {
  if (!anyCollectOn(config.switches)) return { playlists: [], degraded: false };
  let decisions: CollectDecisionRow[];
  try {
    decisions = await readCollectDecisions();
  } catch {
    return { playlists: [], degraded: true };
  }
  const scan = await cachedScan(config, decisions);
  const playlists = judge(scan, decisions)
    .filter((f): f is CollectFind & { feedGuid: string } => f.state === 'show' && !!f.feedGuid)
    .map(({ feedUrl, feedGuid, source, sourceApp, foundAt, title }) => ({ feedUrl, feedGuid, source, sourceApp, foundAt, title }));
  return { playlists, degraded: scan.degraded };
}

/** The states /admin lists: a find it can show, hide or let through. */
const ADMIN_STATES: ReadonlySet<CollectState> = new Set(['show', 'pending', 'declined']);

/**
 * Every find /admin can act on: shown, waiting for a yes, or declined. THROWS when the
 * admin words cannot be read: /admin must say so, never draw a word it did not read.
 */
export async function collectAdminList(config: CollectConfig = defaultCollectConfig()): Promise<{ finds: CollectFind[]; degraded: boolean }> {
  const decisions = await readCollectDecisions();
  const scan = await cachedScan(config, decisions);
  return { finds: judge(scan, decisions).filter((f) => ADMIN_STATES.has(f.state)), degraded: scan.degraded };
}
