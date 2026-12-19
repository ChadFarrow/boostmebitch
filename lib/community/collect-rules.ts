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
//   podping - a musicL podping in the podping viewer
// Each has its own server switch, off when unset. A switch that is off sends nothing.
//
// NOTHING SHOWS BY ITSELF (Chad, 2026-12-18). A find of any source waits for a yes in
// /admin, unless its feed is on an ALLOWED SITE (`AllowedSite`, /admin's list): then it
// shows at once. An allowed site replaces the yes and nothing else: every check below
// still holds, and a GUID contest still needs a yes.
//
// THE FEED IS THE CHECK. A found feed shows only while it answers 200 with a channel
// `<podcast:medium>musicL</podcast:medium>` and a `<podcast:guid>`. A 410 drops it. A
// feed that did not answer is hidden, never "gone". A feed whose GUID this app's store
// holds under another feed URL is refused (a GUID is a claim, not a proof), whatever the
// source. An admin "no" hides a feed of any source.
//
// A MAKER CAN TAKE A PLAYLIST BACK (Chad, 2026-12-19). When the maker deletes the pointer
// that a yes is tied to, the yes ends and the playlist leaves by itself. Only a signed
// event of the pointer's OWN KEY is a delete; silence never is. Announced again, it waits
// for a new yes, unless its site is allowed: the allowed site is the yes. An official playlist of Chad's never leaves this way (`applyDeletes`).

/** Where a found feed came from. */
export type CollectSource = 'list' | 'pointer' | 'podping';

/**
 * The verdict on one found feed.
 * - `show`: it is in the collected list.
 * - `pending`: it passes every check and waits for a yes in /admin.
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
  /** The feed's first address AND its last one are on an allowed site (`allowedSiteFor`). */
  allowed: boolean;
  /** An admin hid this playlist under another URL (`hiddenElsewhere`): `allowed` does not count. */
  hiddenElsewhere?: boolean;
  /** Its maker deleted it after a yes and has not announced it again (`withdrawnByMaker`): `allowed` does not count either. */
  withdrawn?: boolean;
}

/** The verdict on one found feed (see `CollectState`). */
export function collectState(i: CollectStateInput): CollectState {
  // Before the no: anyone can point at a hidden feed, and a pointer that the feed does not
  // name must never be its row in /admin. SHOW would tie the yes to that stranger, whose
  // delete then took the playlist off (security review of #947, 2026-12-19). The HIDE itself
  // stays listed from the saved word.
  if (i.source === 'pointer' && i.pointerTrust !== 'trusted') {
    return i.pointerTrust === 'deleted' ? 'gone' : i.pointerTrust ?? 'unreadable';
  }
  if (i.decision === 'no') return 'declined';
  if (i.storeLookupFailed) return 'unreadable';
  if (i.source !== 'pointer') {
    const a = i.answer;
    if (!a) return 'unreadable';
    if (a.status === 410) return 'gone';
    if (a.status !== 200 || !a.facts) return 'unreadable';
    if (a.facts.medium !== 'musicL' || !a.facts.guid) return 'refused';
  }
  if (i.storeUrlForGuid !== null && i.storeUrlForGuid !== i.feedUrl) return 'refused';
  if (i.contested && i.decision !== 'yes') return 'contested';
  if (i.decision !== 'yes' && (!i.allowed || i.hiddenElsewhere || i.withdrawn)) return 'pending';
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
 * A yes whose pointer its maker deleted is no word either (`pointerEnded`).
 */
export function effectiveDecision(
  word: ({ decision: CollectDecision; feedGuid: string | null } & PointerTie) | undefined,
  currentGuid: string | null,
): CollectDecision | null {
  if (!word) return null;
  if (word.decision === 'no') return 'no';
  if (pointerEnded(word)) return null;
  if (!word.feedGuid || !currentGuid) return null;
  return word.feedGuid.toLowerCase() === currentGuid.toLowerCase() ? 'yes' : null;
}

/** The Nostr pointer a yes is tied to. Unset on a word with none, and on a word saved before this rule. */
export interface PointerTie {
  /** `30333:<pubkey>:<d>` of the pointer: the only key whose delete counts. */
  pointerAddress?: string | null;
  /**
   * The `created_at` (seconds) of the version that was there when the admin said yes; a
   * delete counts from this time on. A yes on a find with no pointer, given after a yes that
   * had one, keeps that address; after a delete it counts from just after that delete.
   */
  pointerAt?: number | null;
  /** The `created_at` (seconds) of the maker's delete, once one was seen. */
  pointerDeletedAt?: number | null;
}

/**
 * True when the maker deleted the pointer of this yes. The delete counts when it is at
 * least as new as the version the admin said yes to: an older one was there before the
 * maker announced the playlist again and the admin said yes again.
 */
export function pointerEnded(word: PointerTie): boolean {
  return !!word.pointerAddress && typeof word.pointerAt === 'number'
    && typeof word.pointerDeletedAt === 'number' && word.pointerDeletedAt >= word.pointerAt;
}

/**
 * The words with the deletes a run saw (`seen`: address to `created_at`, signed by that
 * address's own key, lib/community/collect.ts) written into them, and the words that end
 * NOW, for the database: a delete must hold when the relay that served it is silent later,
 * and when a new pointer takes the tombstone's place. `official` names a feed that never
 * ends this way. Only what `seen` holds ends a yes: a relay that said nothing changes nothing.
 */
export function applyDeletes<T extends { feedUrl: string; decision: CollectDecision } & PointerTie>(
  words: readonly T[],
  seen: ReadonlyMap<string, number>,
  official: (feedUrl: string) => boolean,
): { words: T[]; ended: T[] } {
  const ended: T[] = [];
  const out = words.map((w) => {
    if (w.decision !== 'yes' || !w.pointerAddress) return w;
    if (official(w.feedUrl)) return w.pointerDeletedAt == null ? w : { ...w, pointerDeletedAt: null };
    const at = seen.get(w.pointerAddress);
    // A newer delete over an ended yes is kept too: the maker announced it again (an allowed
    // site showed it) and deleted it again.
    if (at === undefined || (w.pointerDeletedAt != null && w.pointerDeletedAt >= at)) return w;
    const next = { ...w, pointerDeletedAt: at };
    if (!pointerEnded(next)) return w;
    ended.push(next);
    return next;
  });
  return { words: out, ended };
}

/**
 * True when a yes for this playlist ended with its maker's delete (`pointerEnded`): the
 * same address in any spelling, or the same GUID under another one. `announcedAt` is the
 * `created_at` of a pointer the feed names: one newer than the delete is the maker's new
 * announcement, so on an allowed site the playlist comes back by itself (Chad, 2026-12-19:
 * the allowed site is the approval). An old pointer, a podping or a list does not do that.
 */
export function withdrawnByMaker(
  feedUrl: string,
  guid: string | null,
  words: readonly ({ feedUrl: string; decision: CollectDecision; feedGuid: string | null } & PointerTie)[],
  announcedAt: number | null = null,
): boolean {
  const key = addressKey(feedUrl);
  return words.some((w) => w.decision === 'yes' && pointerEnded(w) && !(announcedAt !== null && announcedAt > w.pointerDeletedAt!)
    && ((!!guid && w.feedGuid?.toLowerCase() === guid.toLowerCase()) || addressKey(w.feedUrl) === key));
}

/**
 * True for a pointer address a yes can be tied to, so stored and asked of a relay: at most
 * 600 characters, no control character, and text that has a UTF-8 form. A
 * pointer with any other `d` is dropped: its delete could never be matched again.
 */
export function storablePointerAddress(address: string): boolean {
  if (address.length > 600 || /[\u0000-\u001f\u007f]/.test(address)) return false;
  try {
    encodeURIComponent(address);
    return true;
  } catch {
    return false;
  }
}

/** One address for its spellings: the host's case, the default port and a `#` name no other feed. */
function addressKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

/**
 * True when an admin hid this playlist under ANOTHER URL: a saved no with the same GUID, or
 * with the same address in another spelling. A no is saved under the exact URL, so on an
 * allowed site `f.xml?1` was a new find with no word, and it showed (found in review,
 * 2026-12-18). Such a find waits for a yes: it is not hidden, because the no may be on a
 * hostile copy of it. GUIDs are compared in lower case.
 */
export function hiddenElsewhere(
  feedUrl: string,
  guid: string | null,
  words: readonly { feedUrl: string; decision: CollectDecision; feedGuid: string | null }[],
): boolean {
  const key = addressKey(feedUrl);
  return words.some((w) => w.decision === 'no' && w.feedUrl !== feedUrl
    && ((!!guid && w.feedGuid?.toLowerCase() === guid.toLowerCase()) || addressKey(w.feedUrl) === key));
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

/**
 * A site whose playlists show with no yes (Chad, 2026-12-18: "for playlist imports can I
 * whitelisted domains?"): a host, and a path prefix or `''` for the whole host.
 */
export interface AllowedSite {
  /** Lower case, as `URL.hostname` gives it. No port, no wildcard. */
  host: string;
  /** `''`, or `/a/b` with no slash at the end. */
  path: string;
}

/** The most entries the list holds. */
export const ALLOWED_SITES_MAX = 200;

/**
 * A path whose segments a server may read in another way than this module does: an
 * escaped slash, backslash, dot or percent sign, or two dots left after `new URL` has
 * resolved the real ones. `/ChadFarrow/..%2Fevil/f.xml` starts with the segment
 * `ChadFarrow` and a server that decodes it serves `/evil/f.xml`.
 */
const UNCLEAR_PATH = /%(?:2f|5c|2e|25)|\.\./i;

/**
 * An entry as Chad types it (`example.com`, `example.com/lists/`, or the whole `https`
 * address), or why it is not one. An address, never a pattern: no wildcard, port, user
 * name, query or IP address.
 */
export function parseAllowedSite(raw: unknown): { site: AllowedSite } | { error: string } {
  const bad = (error: string) => ({ error });
  if (typeof raw !== 'string' || !raw.trim()) return bad('Type a site, for example example.com/playlists/.');
  const text = raw.trim();
  if (text.length > 1024) return bad('That address is too long.');
  if (/[^\x21-\x7e]/.test(text)) return bad('Use plain letters only, with no spaces.');
  if (text.includes('*')) return bad('No * here. Add each host by its own name.');
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'https') return bad('Only https addresses are read.');
  let u: URL;
  try {
    u = new URL(scheme ? text : `https://${text}`);
  } catch {
    return bad('That is not a site address.');
  }
  if (u.port || u.username || u.password) return bad('Give the site with no port and no user name.');
  if (u.search || u.hash) return bad('Give the site with no ? and no #.');
  const host = u.hostname.toLowerCase();
  // Two labels or more, the last one not a number: an IP address is not a site.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(host) || host.length > 253) {
    return bad('That is not a site address.');
  }
  const path = u.pathname.replace(/\/+$/, '');
  if (path.includes('//') || UNCLEAR_PATH.test(path)) return bad('That path is not clear. Copy it from the address of a playlist feed.');
  if (path.length > 512) return bad('That path is too long.');
  return { site: { host, path } };
}

/**
 * GitHub's raw host, and the hosts that serve git content in the same way. A PATH THERE
 * DOES NOT NAME WHO WROTE THE FILE: a git host serves the commits of a FORK through the
 * parent repository, with no merge. Measured on 2026-12-18 with a pull request of a public
 * repository: `raw.githubusercontent.com/<owner>/<repo>/<ref>/<file>` answers 200 with the
 * stranger's file for a `<ref>` of the commit (4 hex characters are enough), `pull/<n>/head`,
 * `refs/pull/<n>/head`, `<any text>-1-g<commit>` (also behind `refs/heads/`), and
 * `<no such branch>/x-1-g<commit>`. `<ref>` is a git revision, so no list of bad spellings
 * is complete. But a branch that EXISTS is matched first, and what follows is a path in it
 * (`refs/heads/main/x-1-g<commit>` is a 404). So a path entry on raw.githubusercontent.com
 * counts only when it names the repository AND the branch. The others were not measured:
 * a path entry there never counts.
 */
const GITHUB_RAW = 'raw.githubusercontent.com';
const GIT_HOSTS: ReadonlySet<string> = new Set([
  GITHUB_RAW, 'gist.githubusercontent.com', 'github.com', 'gitlab.com', 'codeberg.org', 'bitbucket.org',
  'cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net', 'raw.githack.com', 'rawcdn.githack.com', 'cdn.statically.io',
]);
/** `/<owner>/<repo>/refs/heads/<branch>`, with anything after it. */
const BRANCH_PATH = /^\/[^/]+\/[^/]+\/refs\/heads\/[^/]+(?:\/|$)/;

/**
 * Why an entry would let in nothing (`GIT_HOSTS`), or null when it works. Asked when an
 * entry is added; an entry saved before this rule stays listed, with this text, and can go.
 */
export function allowedSiteProblem(site: AllowedSite): string | null {
  if (!site.path || !GIT_HOSTS.has(site.host)) return null;
  if (site.host !== GITHUB_RAW) return `A stranger can publish under any path on ${site.host}. Press SHOW on each playlist instead.`;
  return BRANCH_PATH.test(site.path) ? null
    : `A stranger can publish under that path. Name the repository and the branch: ${siteExample(site.host)}`;
}

/** An example of an entry with a path, for /admin; null on a host where no path helps. */
export function siteExample(host: string): string | null {
  if (host === GITHUB_RAW) return `${host}/owner/repository/refs/heads/main/`;
  return GIT_HOSTS.has(host) ? null : `${host}/your-name/`;
}

/** An entry as /admin prints it. */
export const allowedSiteText = (s: AllowedSite) => `${s.host}${s.path}/`;

/**
 * True when `url` is on `site`: the same host EXACTLY (a subdomain only when it is its
 * own entry), the https port, and the path prefix by WHOLE segments (`/Chad` is not
 * `/ChadFarrow`). Case counts in a path. No address is on a path entry that does not say
 * who publishes there (`allowedSiteProblem`), also when it was saved before that rule.
 */
export function urlOnSite(url: string | null, site: AllowedSite): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hostname.toLowerCase() !== site.host) return false;
  if (!site.path) return true;
  if (allowedSiteProblem(site)) return false;
  return !UNCLEAR_PATH.test(u.pathname) && (u.pathname === site.path || u.pathname.startsWith(`${site.path}/`));
}

/**
 * The entry that lets a feed in, or null. BOTH addresses count: the one the source named
 * and the one that answered after the redirects. A feed on an allowed site that now
 * redirects elsewhere is served by somebody else. `finalUrl` null: the feed was not read.
 */
export function allowedSiteFor(feedUrl: string, finalUrl: string | null, sites: readonly AllowedSite[]): AllowedSite | null {
  const first = sites.find((s) => urlOnSite(feedUrl, s));
  return first && sites.some((s) => urlOnSite(finalUrl, s)) ? first : null;
}

/** Hosts where anybody can publish a feed: an entry with no path lets every one of them in. */
const SHARED_HOSTS: ReadonlySet<string> = new Set([
  ...GIT_HOSTS, 'github.io',
  'storage.googleapis.com', 's3.amazonaws.com', 'dl.dropboxusercontent.com',
  'feeds.rssblue.com', 'serve.podhome.fm', 'feeds.podhome.fm', 'feeds.buzzsprout.com', 'feeds.transistor.fm', 'feeds.megaphone.fm',
  'feeds.simplecast.com', 'feeds.captivate.fm', 'feeds.castos.com', 'feeds.libsyn.com', 'feeds.acast.com', 'feeds.fountain.fm', 'feeds.fireside.fm',
  'feeds.redcircle.com', 'feeds.podcastmirror.com', 'anchor.fm', 'media.rss.com', 'rss.com', 'wavlake.com', 'www.wavlake.com',
]);

/** True for a host where anybody can publish (`SHARED_HOSTS`; the list is not complete, so /admin asks about every entry with no path). */
export const sharedHost = (host: string) => SHARED_HOSTS.has(host);

/**
 * The site a found playlist came from, for a listener: its host, and on a shared host the
 * first part of its path too (`raw.githubusercontent.com/ChadFarrow`). From the address of
 * the feed, never from a name that a signer wrote.
 */
export function siteLabel(feedUrl: string): string {
  try {
    const u = new URL(feedUrl);
    const first = u.pathname.split('/')[1] ?? '';
    return sharedHost(u.hostname) && u.pathname.split('/').length > 2 ? `${u.hostname}/${first.slice(0, 60)}` : u.hostname;
  } catch {
    return '';
  }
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
  /** A pointer's address and `created_at` (seconds): what a yes is tied to. */
  pointer?: { address: string; at: number };
  /**
   * Made from a saved yes, whatever its source: read by its FEED (a pointer too), outside
   * the host, signer, source and total caps, at most `CandidateCaps.approved` of them.
   */
  approved?: true;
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
  /** Finds with a saved yes, kept beside the rest: a flood of other finds cannot take their place. */
  approved: number;
  /** Other candidates kept in all. */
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
  approved: 200,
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
 * capped find may be a real one. `trusted` (an allowed site) lifts the per-host cap only:
 * one site can hold more than 20 playlists. The per-signer cap stays, because before the read
 * the address is only what the signer says, and the name of an allowed site is public: one
 * free key could take every pointer place with addresses that do not exist (found in review,
 * 2026-12-18). A candidate made from a yes (`approved`) counts in no cap but its own.
 */
export function capCandidates(
  cands: readonly CollectCandidate[],
  caps: CandidateCaps,
  excluded: (url: string) => boolean,
  trusted: (url: string) => boolean = () => false,
): { kept: CollectCandidate[]; capped: number } {
  const kept: CollectCandidate[] = [];
  let capped = 0;
  const seen = new Set<string>();
  const count = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  const hosts = new Map<string, number>();
  const keys = new Map<string, number>();
  const sources = new Map<string, number>();
  let yeses = 0;
  for (const c of cands) {
    const id = c.pubkey ? `${c.feedUrl} ${c.pubkey}` : c.feedUrl;
    if (!collectableUrl(c.feedUrl) || seen.has(id) || excluded(c.feedUrl)) continue;
    seen.add(id);
    if (c.approved) {
      if (yeses >= caps.approved) { capped++; continue; }
      yeses++;
      kept.push(c);
      continue;
    }
    const host = new URL(c.feedUrl).hostname.toLowerCase();
    const free = trusted(c.feedUrl);
    if (kept.length - yeses >= caps.total || count(sources, c.source) >= caps.perSource[c.source]
      || (!free && count(hosts, host) >= caps.perHost) || (c.pubkey && count(keys, c.pubkey) >= caps.perKey)) {
      capped++;
      continue;
    }
    if (!free) hosts.set(host, count(hosts, host) + 1);
    if (c.pubkey) keys.set(c.pubkey, count(keys, c.pubkey) + 1);
    sources.set(c.source, count(sources, c.source) + 1);
    kept.push(c);
  }
  return { kept, capped };
}

/**
 * The order candidates are capped in: what an admin said yes to first (a flood cannot
 * evict it), then the finds on an allowed site, then the apps' lists, then pointers
 * (anyone can publish thousands), then new podping finds.
 */
export function collectOrder(g: {
  approved: readonly CollectCandidate[];
  lists: readonly CollectCandidate[];
  pointers: readonly CollectCandidate[];
  podpings: readonly CollectCandidate[];
}, trusted: (url: string) => boolean = () => false): CollectCandidate[] {
  const rest = [...g.lists, ...g.pointers, ...g.podpings];
  return [...g.approved, ...rest.filter((c) => trusted(c.feedUrl)), ...rest.filter((c) => !trusted(c.feedUrl))];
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
alter table playlist_collect_decisions add column if not exists pointer_address text
  check (pointer_address is null or char_length(pointer_address) between 1 and 600);
alter table playlist_collect_decisions add column if not exists pointer_at bigint;
alter table playlist_collect_decisions add column if not exists pointer_deleted_at bigint;
`;

/**
 * The allowed sites, a table of its own. Made by the first entry that Chad adds (a signed
 * admin write), as the words' table is, with the same text in
 * `scripts/community-schema.sql` (`check:collect`).
 */
export const COLLECT_SITES_SCHEMA = `
create table if not exists playlist_collect_sites (
  host text not null check (char_length(host) between 1 and 253),
  path text not null default '' check (char_length(path) <= 512),
  added_by text not null,
  added_at timestamptz not null default now(),
  primary key (host, path)
);
`;
