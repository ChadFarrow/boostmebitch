// The RULES of the playlist collector (lib/community/collect.ts), with no I/O: which
// found feed shows, which waits for /admin, which drops out (docs/feeds.md, "Collected
// playlists").
//
// An IMPORT-FREE LEAF: `check:collect` loads it under `node --experimental-strip-types`
// and drives the shipping functions. So it imports nothing, not even a type: the
// shapes it reads are written here, structurally.
//
// THREE SOURCES (plan "playlist directory", Chad 2026-12-16, question 4):
//   list    - the OPML file or publisher feed that an app publishes (`COLLECT_APP_LISTS`)
//   pointer - a kind 30333 pointer event that passes the trust rule
//   podping - a musicL podping in the podping viewer; shows ONLY after a yes in /admin
// Each has its own server switch, off when unset. A switch that is off sends nothing.
//
// THE FEED IS THE CHECK. A found feed shows only while it answers 200 with a channel
// `<podcast:medium>musicL</podcast:medium>` and a `<podcast:guid>`. A 410 drops it. A
// feed that did not answer is hidden, never "gone". A feed whose GUID this app's store
// holds under another feed URL is refused (a GUID is a claim, not a proof), whatever the
// source. An admin "no" hides a feed of any source.

/** Where a found feed came from. */
export type CollectSource = 'list' | 'pointer' | 'podping';

/**
 * The verdict on one found feed.
 * - `show`: it is in the collected list.
 * - `pending`: a podping find that passes every check and waits for a yes in /admin.
 * - `contested`: it passes every check, but another found feed (another URL) claims
 *   the same GUID; neither shows until an admin says yes to one (`contestedGuids`).
 * - `declined`: an admin said no.
 * - `refused`: the feed answered, but it is not a musicL playlist with a GUID, its key
 *   does not match (a pointer), or our store holds its GUID under another feed URL.
 * - `unreadable`: it did not answer (time limit, size limit, a refused address, a 5xx),
 *   or the store could not be asked about its GUID (fail closed).
 * - `gone`: it answered 410.
 */
export type CollectState = 'show' | 'pending' | 'contested' | 'declined' | 'refused' | 'unreadable' | 'gone';

/** What the feed said, as lib/playlist-trust.ts `readPlaylistFeed` answers. */
export type CollectFeedAnswer = {
  status: number;
  facts: { keys: readonly string[]; guid: string | null; medium: string | null } | null;
} | null;

/** The trust rule's verdict on a pointer (lib/playlist-pointer.ts `PointerTrust`). */
export type CollectPointerTrust = 'trusted' | 'refused' | 'unreadable' | 'deleted';

/** An admin's word on one feed URL (the `playlist_collect_decisions` table). */
export type CollectDecision = 'yes' | 'no';

export interface CollectStateInput {
  source: CollectSource;
  /** The feed's answer. For a pointer it is not read here: `pointerTrust` is. */
  answer: CollectFeedAnswer;
  /** A pointer's verdict from the trust rule; unused for the other sources. */
  pointerTrust?: CollectPointerTrust | null;
  /** The feed URL under which this app's store holds the feed's GUID, or null when it holds none. */
  storeUrlForGuid: string | null;
  /** The store could not be asked about the GUID: never a pass (`unreadable`). */
  storeLookupFailed?: boolean;
  /** Another found feed claims the same GUID (`contestedGuids`). */
  contested?: boolean;
  feedUrl: string;
  decision: CollectDecision | null;
}

/** The verdict on one found feed (see `CollectState`). */
export function collectState(i: CollectStateInput): CollectState {
  if (i.decision === 'no') return 'declined';
  if (i.storeLookupFailed) return 'unreadable';
  if (i.source === 'pointer') {
    const t = i.pointerTrust ?? 'unreadable';
    if (t === 'deleted') return 'gone';
    if (t !== 'trusted') return t;
  } else {
    const a = i.answer;
    if (!a) return 'unreadable';
    if (a.status === 410) return 'gone';
    if (a.status !== 200 || !a.facts) return 'unreadable';
    if (a.facts.medium !== 'musicL' || !a.facts.guid) return 'refused';
  }
  if (i.storeUrlForGuid !== null && i.storeUrlForGuid !== i.feedUrl) return 'refused';
  if (i.contested && i.decision !== 'yes') return 'contested';
  if (i.source === 'podping' && i.decision !== 'yes') return 'pending';
  return 'show';
}

/**
 * The admin word that counts for a find NOW. A no counts whatever the feed says: hiding
 * is always safe. A YES COUNTS ONLY FOR THE GUID IT WAS GIVEN TO (`word.feedGuid`, the
 * GUID the server's own scan read when the admin pressed SHOW): a yes is what wins a
 * contest, so a feed that kept its yes after it changed its `<podcast:guid>` to another
 * app's playlist would show under that GUID and hold the real one off (found in review,
 * 2026-12-17). A changed GUID, or a yes saved with none, is no word at all: the find
 * waits for an admin again. Compared in lower case, like every playlist GUID.
 */
export function effectiveDecision(
  word: { decision: CollectDecision; feedGuid: string | null } | undefined,
  currentGuid: string | null,
): CollectDecision | null {
  if (!word) return null;
  if (word.decision === 'no') return 'no';
  if (!word.feedGuid || !currentGuid) return null;
  return word.feedGuid.toLowerCase() === currentGuid.toLowerCase() ? 'yes' : null;
}

/**
 * The GUIDs that two or more found feeds (different URLs) claim. Our store's claim is
 * `storeUrlForGuid`'s; this is the claim BETWEEN outside feeds: an attacker's own feed
 * can name the attacker's key, carry another app's playlist GUID and pass the trust
 * rule, so a GUID with two URLs shows neither until an admin picks (a yes). Pass the
 * finds that pass every other check; one URL from two sources is one claim. Two
 * spellings that differ only in case are one GUID (Chad, 2026-12-16), and the set
 * holds each in lower case: ask it with a lower-case GUID.
 */
export function contestedGuids(finds: readonly { feedUrl: string; feedGuid: string | null }[]): Set<string> {
  const urls = new Map<string, Set<string>>();
  for (const f of finds) {
    if (!f.feedGuid) continue;
    const key = f.feedGuid.toLowerCase();
    const set = urls.get(key) ?? new Set<string>();
    set.add(f.feedUrl);
    urls.set(key, set);
  }
  return new Set([...urls].filter(([, set]) => set.size > 1).map(([guid]) => guid));
}

/** One feed a source named, before the feed is read. */
export interface CollectCandidate {
  feedUrl: string;
  source: CollectSource;
  /** The app the source names: the list's app, a pointer's `client` tag, or `podping`. */
  sourceApp: string;
  /** When this app found it (ISO): the podping, the pointer's version, the list read. */
  foundAt: string;
  /** The title the source gives, if any; the feed's own title is List B's to read. */
  title: string | null;
  /** A pointer's signer. */
  pubkey?: string;
  /** A pointer's `i` GUID. */
  feedGuid?: string | null;
}

/** An `https` URL of at most 2048 characters: the only kind a found feed may be. */
export function collectableUrl(url: unknown): url is string {
  // Printable ASCII only: a bidi or control character (or any non-ASCII) lets one URL on
  // /admin look like another. A feed URL in the wild is percent-encoded ASCII.
  if (typeof url !== 'string' || url.length > 2048 || /[^\x21-\x7e]/.test(url)) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** The hosts of this app's own feeds, on both brands. Their playlists are listed already. */
const OWN_FEED_HOSTS = new Set(['boostmebitch.com', 'www.boostmebitch.com', 'boostmebuddy.com', 'www.boostmebuddy.com']);

/**
 * True for a feed this app serves (`/feeds/...` on either brand, or on `feedOrigin`). The
 * store lists those already, so no source adds them again, and a pointer to one is the
 * maker's own (lib/nostr/playlists.ts sends it).
 */
export function isOwnFeedUrl(url: string, feedOrigin: string): boolean {
  try {
    const u = new URL(url);
    const own = OWN_FEED_HOSTS.has(u.hostname.toLowerCase()) || u.origin === new URL(feedOrigin).origin;
    return own && u.pathname.startsWith('/feeds/');
  } catch {
    return false;
  }
}

/** Format and bidi characters a title must not carry onto /admin (DeMu's `demuPlainText` set, plus C1). */
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A source's title as /admin may show it: no control, format or bidi character, at most 200; '' is null. */
export function plainTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(UNSAFE_TEXT, '').trim().slice(0, 200);
  return t || null;
}

/** A day of clock skew: a signed time further ahead is refused (it would win every newest-wins compare). */
const AHEAD_MS = 86_400_000;

/**
 * True for a time a source may stamp a find with: a finite millisecond count, not before
 * 1970 and not more than a day ahead of `nowMs`. A signed event's `created_at` is any
 * number its signer likes: `new Date(1e16).toISOString()` THROWS, and a year 10000 date
 * prints as `+010000-…`, which a timestamp column may refuse.
 */
export function saneTime(ms: unknown, nowMs: number): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= nowMs + AHEAD_MS;
}

/** `saneTime` for a Nostr `created_at` (seconds, an integer). */
export function saneCreatedAt(createdAt: unknown, nowMs: number): createdAt is number {
  return Number.isSafeInteger(createdAt) && saneTime((createdAt as number) * 1000, nowMs);
}

export interface CandidateCaps {
  /** Candidates kept in all. */
  total: number;
  /** Candidates kept for one host: one host cannot fill the run. */
  perHost: number;
  /** Candidates kept for one signer (pointers): one key cannot fill the run. */
  perKey: number;
  /** Candidates kept per source: one source (a flood of pointers) cannot fill the run. */
  perSource: Readonly<Record<CollectSource, number>>;
}

/** The collector's caps (lib/community/collect.ts). The source caps add up to `total`, so no source evicts another. */
export const COLLECT_CAPS: CandidateCaps = {
  total: 150,
  perHost: 20,
  perKey: 10,
  perSource: { list: 50, pointer: 60, podping: 40 },
};

/**
 * The candidates worth a feed read, in order: an `https` URL, not excluded, the first of
 * each URL (of each URL and signer, for a pointer), at most `perHost` per host, `perKey`
 * per signer, `perSource` per source and `total` in all. A pointer names any URL it
 * likes, and each read costs up to 8 s and 4 MB, so this runs BEFORE any read. A pointer
 * is kept per signer because anyone can point at a real feed: a stranger's newer pointer
 * to it must not take the maker's place. `capped` counts what a CAP dropped (not a
 * repeat, a bad URL or an excluded one): the caller marks the run degraded, because a
 * capped find may be a real one.
 */
export function capCandidates(
  cands: readonly CollectCandidate[],
  caps: CandidateCaps,
  excluded: (url: string) => boolean,
): { kept: CollectCandidate[]; capped: number } {
  const kept: CollectCandidate[] = [];
  let capped = 0;
  const seen = new Set<string>();
  const count = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  const hosts = new Map<string, number>();
  const keys = new Map<string, number>();
  const sources = new Map<string, number>();
  for (const c of cands) {
    const id = c.pubkey ? `${c.feedUrl} ${c.pubkey}` : c.feedUrl;
    if (!collectableUrl(c.feedUrl) || seen.has(id) || excluded(c.feedUrl)) continue;
    seen.add(id);
    const host = new URL(c.feedUrl).hostname.toLowerCase();
    if (kept.length >= caps.total || count(hosts, host) >= caps.perHost
      || (c.pubkey && count(keys, c.pubkey) >= caps.perKey) || count(sources, c.source) >= caps.perSource[c.source]) {
      capped++;
      continue;
    }
    hosts.set(host, count(hosts, host) + 1);
    if (c.pubkey) keys.set(c.pubkey, count(keys, c.pubkey) + 1);
    sources.set(c.source, count(sources, c.source) + 1);
    kept.push(c);
  }
  return { kept, capped };
}

/**
 * The order candidates are capped in: what an admin said yes to first (a flood cannot
 * evict it), then the apps' lists, then pointers (anyone can publish thousands), then
 * new podping finds.
 */
export function collectOrder(g: {
  approved: readonly CollectCandidate[];
  lists: readonly CollectCandidate[];
  pointers: readonly CollectCandidate[];
  podpings: readonly CollectCandidate[];
}): CollectCandidate[] {
  return [...g.approved, ...g.lists, ...g.pointers, ...g.podpings];
}

/** One row of the podping viewer's `/api/podpings` (ChadFarrow/msp-podping-service). */
export interface PodpingRowLike {
  ts?: unknown;
  /** The medium the SIGNER declared (`pp_<medium>_<reason>`). */
  medium?: unknown;
  iris?: unknown;
  /** Podcast Index's record of one iri, or null when PI does not hold it (a NEW feed). */
  feed?: { iri?: unknown; medium?: unknown; title?: unknown } | null;
}

/**
 * The musicL feeds that podping rows name, newest first, one per URL. A row counts when
 * its signer declared `musicL`, or when Podcast Index knows its feed as `musicL`. The
 * viewer's `feed` object is null for a feed that PI does not hold, and those are the new
 * feeds, so the declared medium is read too. Each `iris` entry counts, not only `feed`.
 */
export function podpingCandidates(rows: readonly PodpingRowLike[], max: number, nowMs: number = Date.now()): CollectCandidate[] {
  const out: CollectCandidate[] = [];
  const seen = new Set<string>();
  const sorted = [...rows].sort((a, b) => String(b.ts ?? '').localeCompare(String(a.ts ?? '')));
  for (const r of sorted) {
    const feed = r.feed && typeof r.feed === 'object' ? r.feed : null;
    if (r.medium !== 'musicL' && feed?.medium !== 'musicL') continue;
    const ms = typeof r.ts === 'string' ? Date.parse(r.ts) : NaN;
    const at = saneTime(ms, nowMs) ? new Date(ms).toISOString() : null;
    if (!at || !Array.isArray(r.iris)) continue;
    for (const iri of r.iris) {
      if (out.length >= max) return out;
      if (!collectableUrl(iri) || seen.has(iri)) continue;
      seen.add(iri);
      const title = feed?.iri === iri ? plainTitle(feed.title) : null;
      out.push({ feedUrl: iri, source: 'podping', sourceApp: 'podping', foundAt: at, title });
    }
  }
  return out;
}

/**
 * The app a pointer names in its `client` tag: printable, at most 64 characters, else
 * `nostr`. It is the signer's claim, shown as a group name, never a link.
 */
export function pointerSourceApp(tags: readonly (readonly string[])[]): string {
  const t = tags.find((x) => x[0] === 'client' && typeof x[1] === 'string');
  const name = (t?.[1] ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 64);
  return name || 'nostr';
}

/** The server switches, one per source. Each is on only for the exact value `on`. */
export interface CollectSwitches {
  lists: boolean;
  pointers: boolean;
  podping: boolean;
}

export function collectSwitches(env: Readonly<Record<string, string | undefined>>): CollectSwitches {
  return {
    lists: env.COMMUNITY_COLLECT_LISTS === 'on',
    pointers: env.COMMUNITY_COLLECT_POINTERS === 'on',
    podping: env.COMMUNITY_COLLECT_PODPING === 'on',
  };
}

export const anyCollectOn = (s: CollectSwitches) => s.lists || s.pointers || s.podping;

/**
 * Whether /admin has the Found tab and its route: a source is on, or this is the beta
 * site (Chad, 2026-12-18: the approval screen on beta before any source is on). It turns
 * no source on: with every switch off the tab reads the saved words only, and says so.
 */
export const foundTabOn = (s: CollectSwitches, beta: boolean) => beta || anyCollectOn(s);

/**
 * The lists that apps publish: an OPML file (`<outline xmlUrl>`) or a publisher feed
 * (`<podcast:remoteItem medium="musicL" feedUrl>`). ONLY what an app publishes for
 * everyone: BMB never reads an app's internal API (plan, "Collect everyone's playlists").
 * Empty on 2026-12-16: v4vmusic.com publishes none (measured, lib/curated-playlists.ts)
 * and podtunes.app's two charts are curated already. An entry is a code change.
 */
export const COLLECT_APP_LISTS: readonly { app: string; url: string }[] = [];

/**
 * The table of admin words. Made by the first word in /admin (a signed admin write),
 * never by a public read. `scripts/community-schema.sql` carries the same text for a
 * manual run, and `check:collect` holds the two equal.
 */
export const COLLECT_DECISIONS_SCHEMA = `
create table if not exists playlist_collect_decisions (
  feed_url text primary key check (char_length(feed_url) between 1 and 2048),
  decision text not null check (decision in ('yes', 'no')),
  source text not null check (source in ('list', 'pointer', 'podping')),
  title text not null default '',
  found_at timestamptz,
  decided_by text not null,
  decided_at timestamptz not null default now()
);
alter table playlist_collect_decisions add column if not exists feed_guid text
  check (feed_guid is null or char_length(feed_guid) between 1 and 200);
`;
