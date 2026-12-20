// ---------------------------------------------------------------------------
// Nostr-only playlists — the wire format, and what a reader trusts of it.
//
// DELIBERATELY IMPORT-FREE. `scripts/check-nostr-playlist.mjs` loads this module
// under plain Node (`node --experimental-strip-types`) to pin the real thing; a
// relative import (even a type-only one) would break that or invite a copy in
// the script. The helpers it needs from other modules (`textHoldsSecret`,
// `httpUrl`, `songIdsFit`) are PASSED IN as `ReadDeps`, and the check passes
// the shipping functions.
//
// A Nostr-only playlist is one addressable event at kind `NOSTR_PLAYLIST_KIND`
// (docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md). No
// database row, no feed route, no server per playlist: the relays hold it, and
// any app or script can write one, so every check a write route makes for an
// RSS playlist is made again HERE, at read time.
//
// Tag order IS the playlist order. A song is the favorites `i` tag (kind 10333,
// PC20-Nostr pc20-favorites.md): this module WRITES the show-first form that
// favorites writes today and READS both forms, told apart by POSITION 1's kind
// and the element count, never by position 1 alone.
// ---------------------------------------------------------------------------

/**
 * The event kind. ONE constant: a later change is this one line. It was 30333 until
 * 2026-12-20, when Chad moved it ("lets use 32333"): an open request in
 * nostr-protocol/registry-of-kinds (#3) claims 30333, and unrelated apps fill it on
 * the relays. An event at 30333 is at another address, so nothing here reads it.
 * 34139 is "Music Playlist" there (songs as `a` tags, a different model), 10333 is
 * PC20 favorites. The reasons: PC20-Nostr pc20-playlists.md, "Changes".
 */
export const NOSTR_PLAYLIST_KIND = 32333;

/**
 * PUBLISH refuses an unsigned event JSON over this many UTF-8 bytes — about 300
 * songs. Set by the remote-signer path, not by relays: a NIP-46 kind 24133
 * request carries the event NIP-44 padded and base64'd, and strfry's default
 * `maxEventSize` is 65,536. Measured in the spec: 320 songs is a ~55 KB request,
 * 330 is ~66 KB. One budget for every signer, so a playlist made with an
 * extension can still be edited from a bunker.
 */
export const NOSTR_PLAYLIST_MAX_BYTES = 37_000;

/** A reader takes at most this many `i` tags; the rest of the event is ignored. */
export const MAX_PLAYLIST_REFS = 5000;

/** The caps the RSS maker enforces (`lib/community/rules.ts`), enforced again on read. */
export const MAX_NOSTR_TITLE = 120;
export const MAX_NOSTR_DESCRIPTION = 1000;
export const MAX_NOSTR_MAKER = 64;
export const MAX_NOSTR_IMAGE = 2048;
/** A `d` is a random UUID when BMB writes it; another app's longer `d` is not ours to read. */
export const MAX_NOSTR_D = 100;

/** The moderation event: kind 30078 (NIP-78), one per moderator, this `d`. */
export const PLAYLIST_MODERATION_KIND = 30078;
export const PLAYLIST_MODERATION_D = 'boostmebitch:playlist-moderation';
/** Buddy reads this one TOO, so it can hide more than BMB does. */
export const BUDDY_PLAYLIST_MODERATION_D = 'boostmebuddy:playlist-moderation';
/**
 * The npubs (as hex) whose moderation event this site reads. PUBLIC by nature (an
 * npub is public); `ADMIN_NPUBS` is server-only, so the browser cannot read it.
 * Chad alone, as `ADMIN_NPUBS` on both sites (Chad, 2026-12-01: "admin is just
 * me"): npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7. With an
 * empty list nothing is hidden and "Everyone" and Featured do not show (spec,
 * "Moderation without the database").
 */
export const PLAYLIST_MODERATOR_PUBKEYS: readonly string[] = [
  'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788', // npub177fz5zkm…x0aaq7
];

/**
 * The moderators in effect: the constant, plus a test list that a DEV server may
 * name (`NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST`, comma separated hex), never a
 * production build: a test key must not moderate a live site.
 */
export function moderatorsFrom(constant: readonly string[], testList: string | undefined, nodeEnv: string | undefined): string[] {
  const out = new Set(constant.filter((k) => /^[0-9a-f]{64}$/.test(k)));
  if (nodeEnv !== 'production' && testList) {
    for (const k of testList.split(',')) { const h = k.trim().toLowerCase(); if (/^[0-9a-f]{64}$/.test(h)) out.add(h); }
  }
  return [...out];
}

/** The marker on an `a` tag that puts the playlist in Featured: `['a', addr, '', 'featured']`. */
export const FEATURED_MARKER = 'featured';

const SHOW_PREFIX = 'podcast:guid:';
const ITEM_PREFIX = 'podcast:item:guid:';

export interface NostrPlaylistSong {
  feedGuid: string;
  itemGuid: string;
}

/** What the maker hands the writer. `d` is the address; a new playlist gets a fresh UUID. */
export interface NostrPlaylistDraft {
  d: string;
  title: string;
  description: string;
  image: string | null;
  /** The MADE BY name the maker typed (empty: none). */
  maker: string;
  songs: NostrPlaylistSong[];
  /**
   * The hosted RSS feed this event mirrors (`['r', <url>]`), for a playlist
   * that exists in both forms. Absent on a Nostr-only playlist.
   */
  feed?: string | null;
}

/** The shape nostr-tools signs. Declared here so this leaf imports nothing. */
export interface PlaylistTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

/** The fields of a signed event a reader looks at. */
export interface PlaylistEventShape extends PlaylistTemplate {
  id: string;
  pubkey: string;
}

export interface ParsedNostrPlaylist {
  /** `32333:<pubkey>:<d>` — the NIP-01 address, the playlist's one identity. */
  address: string;
  pubkey: string;
  d: string;
  id: string;
  createdAt: number;
  title: string;
  description: string;
  /** Null when absent or not an http(s) URL within the cap. */
  image: string | null;
  maker: string;
  songs: NostrPlaylistSong[];
  /** A tombstone: the maker deleted it (or the newest version says so). */
  deleted: boolean;
  /** The `client` tag's app name, when there is one. */
  client: string | null;
  /**
   * The RSS feed the maker says this event mirrors (the first `r` tag), or null.
   * A CLAIM by whoever signed it: only a feed whose owner is this pubkey may be
   * treated as the same playlist.
   */
  feed: string | null;
}

/** What `parsePlaylistEvent` needs from modules this leaf may not import. */
export interface ReadDeps {
  /** `textHoldsSecret` (lib/nostr/npub-input.ts). */
  holdsSecret: (text: string) => boolean;
  /** `httpUrl` (lib/util.ts). */
  httpUrl: (url: string) => string | null;
  /** `songIdsFit` (lib/community/rules.ts). */
  songFits: (feedGuid: string, itemGuid: string) => boolean;
}

export function playlistAddress(pubkey: string, d: string): string {
  return `${NOSTR_PLAYLIST_KIND}:${pubkey}:${d}`;
}

/** The show-first song tag, the form favorites writes today. */
export function songTag(s: NostrPlaylistSong): string[] {
  return ['i', `${SHOW_PREFIX}${s.feedGuid}`, `${ITEM_PREFIX}${s.itemGuid}`];
}

/**
 * The song one `i` tag names, or null. Two forms are read:
 *   show-first    ['i', 'podcast:guid:F', 'podcast:item:guid:X']
 *   episode-first ['i', 'podcast:item:guid:X', <hint>, 'podcast:guid:F']
 * A legacy 2-element item tag names no feed, and a feed-only tag names no song:
 * both are ignored, as is anything else.
 */
export function songFromTag(tag: string[]): NostrPlaylistSong | null {
  if (tag[0] !== 'i' || typeof tag[1] !== 'string') return null;
  const one = tag[1];
  if (one.startsWith(ITEM_PREFIX)) {
    const feed = tag[3];
    if (typeof feed !== 'string' || !feed.startsWith(SHOW_PREFIX)) return null;
    const itemGuid = one.slice(ITEM_PREFIX.length);
    const feedGuid = feed.slice(SHOW_PREFIX.length);
    return itemGuid && feedGuid ? { feedGuid, itemGuid } : null;
  }
  if (one.startsWith(SHOW_PREFIX)) {
    const two = tag[2];
    if (typeof two !== 'string' || !two.startsWith(ITEM_PREFIX)) return null;
    const feedGuid = one.slice(SHOW_PREFIX.length);
    const itemGuid = two.slice(ITEM_PREFIX.length);
    return itemGuid && feedGuid ? { feedGuid, itemGuid } : null;
  }
  return null;
}

/**
 * The songs of an event's tags, in tag order: at most `MAX_PLAYLIST_REFS` `i`
 * tags are READ (a song tag that does not parse still counts against the cap,
 * so a hostile event cannot make the reader walk past it), a pair that does not
 * fit (`songFits`) is dropped, and a repeat keeps its first place.
 */
export function songsFromTags(tags: string[][], songFits: ReadDeps['songFits']): NostrPlaylistSong[] {
  const out: NostrPlaylistSong[] = [];
  const seen = new Set<string>();
  let read = 0;
  for (const t of tags) {
    if (t[0] !== 'i') continue;
    if (read >= MAX_PLAYLIST_REFS) break;
    read += 1;
    const s = songFromTag(t);
    if (!s || !songFits(s.feedGuid, s.itemGuid)) continue;
    const k = `${s.feedGuid}\n${s.itemGuid}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

const firstValue = (tags: string[][], name: string): string | undefined => {
  const t = tags.find((x) => x[0] === name);
  return typeof t?.[1] === 'string' ? t[1] : undefined;
};

/**
 * The event template for a playlist. `client` is `clientTag()` (lib/brand.ts),
 * passed in because this leaf imports nothing. Empty optional fields write no tag.
 */
export function buildPlaylistTemplate(draft: NostrPlaylistDraft, createdAt: number, client: string[]): PlaylistTemplate {
  const title = draft.title.trim();
  const tags: string[][] = [['d', draft.d], ['title', title]];
  const description = draft.description.trim();
  if (description) tags.push(['description', description]);
  if (draft.image) tags.push(['image', draft.image]);
  const maker = draft.maker.trim();
  if (maker) tags.push(['maker', maker]);
  if (draft.feed) tags.push(['r', draft.feed]);
  for (const s of draft.songs) tags.push(songTag(s));
  tags.push(client);
  tags.push(['alt', `Music playlist: ${title}`]);
  return { kind: NOSTR_PLAYLIST_KIND, created_at: createdAt, tags, content: '' };
}

/**
 * The tombstone that deletes a playlist: a newer version at the same address
 * with no songs, an empty title and `['deleted','1']`. A relay that ignores
 * NIP-09 still serves it, because a relay keeps only the newest version of an
 * address. The kind 5 that follows is built by the browser module.
 */
export function buildTombstoneTemplate(d: string, createdAt: number, client: string[]): PlaylistTemplate {
  return {
    kind: NOSTR_PLAYLIST_KIND,
    created_at: createdAt,
    tags: [['d', d], ['title', ''], ['deleted', '1'], client, ['alt', 'Deleted music playlist']],
    content: '',
  };
}

/**
 * What a POINTER names (PC20-Nostr `pc20-playlists.md`, "The event"): the playlist
 * that a `musicL` RSS feed IS. No songs: the feed has them, and when the two
 * disagree the feed wins.
 */
export interface PointerDraft {
  /** The address: the stored playlist's row id, so every SAVE lands on ONE address. */
  d: string;
  title: string;
  /** The feed's cover (https), or null for none. */
  image: string | null;
  /** The feed URL (`r`). */
  feedUrl: string;
  /** The feed's `<podcast:guid>`, as the store saved it. `pointerGuidId` writes it. */
  feedGuid: string;
}

/**
 * A pointer's GUID identifier, in LOWER CASE whatever the caller holds (spec, "Who
 * writes"): a relay matches `#i` exactly, so a GUID in capitals is a playlist that a
 * lookup never finds.
 */
const pointerGuidId = (feedGuid: string) => `${SHOW_PREFIX}${feedGuid.toLowerCase()}`;

/**
 * The pointer form of a playlist hosted as RSS (the `NOSTR_PLAYLIST_POINTERS_ON`
 * switch). It has no song tags, so it has no size limit: a playlist of any length
 * gets one, where the full copy stops at `NOSTR_PLAYLIST_MAX_BYTES`. `client` is
 * `clientTag()` (lib/brand.ts), passed in because this leaf imports nothing.
 */
export function buildPointerTemplate(p: PointerDraft, createdAt: number, client: string[]): PlaylistTemplate {
  const title = foldLine(p.title);
  const tags: string[][] = [['d', p.d], ['title', title]];
  if (p.image) tags.push(['image', p.image]);
  tags.push(['r', p.feedUrl]);
  tags.push(['i', pointerGuidId(p.feedGuid)]);
  tags.push(client);
  tags.push(['alt', `Music playlist: ${title}`]);
  return { kind: NOSTR_PLAYLIST_KIND, created_at: createdAt, tags, content: '' };
}

/**
 * True when `newest` (the newest version at the address) is already the pointer
 * `p` would send: a pointer with the same `r`, the same feed GUID tag, the same
 * title, and no song tag. An unchanged SAVE then sends nothing (spec, "Who
 * writes"). The full copy of the alpha switch (every song plus `r`, no GUID tag)
 * is NOT current: the next SAVE replaces it, changed or not.
 */
export function pointerIsCurrent(newest: { tags: string[][] } | null, p: PointerDraft): boolean {
  if (!newest || !Array.isArray(newest.tags)) return false;
  const tags = newest.tags;
  if (tags.some((t) => t[0] === 'deleted')) return false;
  if (firstValue(tags, 'r') !== p.feedUrl) return false;
  if (firstValue(tags, 'title') !== foldLine(p.title)) return false;
  const guids = tags.filter((t) => t[0] === 'i' && t.length === 2);
  if (guids.length !== 1 || guids[0][1] !== pointerGuidId(p.feedGuid)) return false;
  return !tags.some((t) => t[0] === 'i' && t.length > 2);
}

/** UTF-8 bytes of the unsigned event JSON — what the byte budget measures. */
export function playlistTemplateBytes(t: PlaylistTemplate): number {
  return new TextEncoder().encode(JSON.stringify(t)).length;
}

export function overBudget(t: PlaylistTemplate): boolean {
  return playlistTemplateBytes(t) > NOSTR_PLAYLIST_MAX_BYTES;
}

/**
 * What the maker validated (`validatePlaylistDraft`'s draft, lib/community/rules.ts),
 * by shape: this leaf imports nothing.
 */
export interface MakerDraftLike {
  title: string;
  description: string;
  artUrl: string | null;
  ownerName: string;
  songs: ReadonlyArray<{ feedGuid: string; itemGuid: string }>;
}

/** The leaf's draft from the maker's, at address `d`, with the RSS feed it mirrors (if any). */
export function nostrDraftFrom(d: string, draft: MakerDraftLike, feed: string | null = null): NostrPlaylistDraft {
  return {
    d,
    title: draft.title,
    description: draft.description,
    image: draft.artUrl || null,
    maker: draft.ownerName,
    songs: draft.songs.map((x) => ({ feedGuid: x.feedGuid, itemGuid: x.itemGuid })),
    feed,
  };
}

/**
 * True when `draft` fits one event, as a publish would build it: the check that
 * runs BEFORE the signer is asked. A 36-character `d` is the size every address
 * this app writes has (a UUID), and `created_at` is a 10-digit time.
 */
export function nostrDraftFits(draft: MakerDraftLike, client: string[], feed: string | null = null): boolean {
  return !overBudget(buildPlaylistTemplate(nostrDraftFrom('00000000-0000-0000-0000-000000000000', draft, feed), 1_765_700_000, client));
}

/**
 * A `created_at` for a new version: now, but always after the version it
 * replaces, so a device whose clock is slow still writes the NEWER version.
 */
export function nextCreatedAt(nowSec: number, base: number | null): number {
  return base !== null && base >= nowSec ? base + 1 : nowSec;
}

/**
 * One line of text: every run of control characters (a newline, CR, NEL, the
 * Unicode line and paragraph separators) becomes one space, then trimmed.
 */
export function foldLine(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
}

/**
 * Whether a relay hint may be opened. An naddr is made by anyone, and its hints
 * make every visitor's browser open a socket to them, so a hint that names this
 * machine or the visitor's own network is refused: a loopback, private,
 * link-local or CGNAT IP literal, `localhost`, `*.localhost`, `*.local`. It
 * judges the host STRING only (no DNS), so a public name that resolves to a
 * private address still passes; the browser's own rules are the rest.
 */
export function relayHintAllowed(url: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ''); } catch { return false; }
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host === 'local' || host.endsWith('.local')) return false;
  if (host.startsWith('[')) {
    const h = host.slice(1, -1);
    return !(h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:'));
  }
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  return true;
}

/**
 * The version an edit was made against, kept in a draft's `expectedUpdatedAt`
 * (a string field the RSS maker fills with an ISO time): `nostr:<created_at>:<id>`.
 * Anything else is no base.
 */
export function encodeBase(createdAt: number, id: string): string {
  return `nostr:${createdAt}:${id}`;
}

export function decodeBase(s: string | null | undefined): { createdAt: number; id: string } | null {
  const m = typeof s === 'string' ? /^nostr:(\d{1,12}):([0-9a-f]{64})$/.exec(s) : null;
  return m ? { createdAt: Number(m[1]), id: m[2] } : null;
}

/**
 * A signed event as a playlist a reader may show, or null to refuse it whole:
 * the wrong kind, no `d` (or one past `MAX_NOSTR_D`), a title, description or
 * maker name past its cap, or a secret key or NWC string anywhere in that text
 * (a published event cannot be called back, so it is never rendered either). An
 * image that is not http(s) or is past its cap is DROPPED, not refused.
 * The signature is the pool's job (nostr-tools verifies every event it delivers).
 */
function feedOf(raw: string | undefined, deps: ReadDeps): string | null {
  const href = raw && raw.length <= MAX_NOSTR_IMAGE ? deps.httpUrl(raw) : null;
  return href && href.length <= MAX_NOSTR_IMAGE ? href : null;
}

export function parsePlaylistEvent(ev: PlaylistEventShape, deps: ReadDeps): ParsedNostrPlaylist | null {
  if (!ev || ev.kind !== NOSTR_PLAYLIST_KIND || !Array.isArray(ev.tags)) return null;
  if (typeof ev.pubkey !== 'string' || typeof ev.id !== 'string') return null;
  const d = firstValue(ev.tags, 'd');
  if (!d || d.length > MAX_NOSTR_D) return null;
  // One-line fields are folded: a newline in a title reached a boost note's
  // "Heard on" line as a line of its own.
  const title = foldLine(firstValue(ev.tags, 'title') ?? '');
  const description = (firstValue(ev.tags, 'description') ?? '').trim();
  const maker = foldLine(firstValue(ev.tags, 'maker') ?? '');
  // Code points, as the maker counts them (`len` in lib/community/rules.ts): in
  // UTF-16 units 1000 emoji were a description the maker sent and no reader took.
  const cp = (x: string) => [...x].length;
  if (cp(title) > MAX_NOSTR_TITLE || cp(description) > MAX_NOSTR_DESCRIPTION || cp(maker) > MAX_NOSTR_MAKER) return null;
  if (deps.holdsSecret(title) || deps.holdsSecret(description) || deps.holdsSecret(maker)) return null;
  const rawImage = firstValue(ev.tags, 'image');
  const href = rawImage && rawImage.length <= MAX_NOSTR_IMAGE ? deps.httpUrl(rawImage) : null;
  const image = href && href.length <= MAX_NOSTR_IMAGE ? href : null;
  const deleted = ev.tags.some((t) => t[0] === 'deleted' && t[1] === '1');
  return {
    address: playlistAddress(ev.pubkey, d),
    pubkey: ev.pubkey,
    d,
    id: ev.id,
    createdAt: ev.created_at,
    title,
    description,
    image,
    maker,
    songs: deleted ? [] : songsFromTags(ev.tags, deps.songFits),
    deleted,
    client: firstValue(ev.tags, 'client') ?? null,
    feed: feedOf(firstValue(ev.tags, 'r'), deps),
  };
}

/** NIP-01 replaceable order: the later `created_at`; on a tie, the LOWEST id. */
export function newerThan(a: { created_at: number; id: string }, b: { created_at: number; id: string } | null): boolean {
  if (!b) return true;
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id < b.id;
}

/** The newest version among events of ONE address (the caller filtered by author and `d`). */
/**
 * A relay scan's playlists: per address, the NEWEST version only (an older one is
 * what the maker replaced, whatever it says), parsed by the reader's rules; a
 * tombstone, a version the maker's kind 5 covers, and a version the reader
 * refuses are left out. Newest first.
 */
export function playlistsFromScan(
  events: PlaylistEventShape[],
  kind5s: { kind: number; pubkey: string; created_at: number; tags: string[][] }[],
  deps: ReadDeps,
): ParsedNostrPlaylist[] {
  const byAddress = new Map<string, PlaylistEventShape>();
  for (const e of events) {
    if (!e || e.kind !== NOSTR_PLAYLIST_KIND || !Array.isArray(e.tags) || typeof e.pubkey !== 'string') continue;
    const d = firstValue(e.tags, 'd');
    if (!d) continue;
    const k = playlistAddress(e.pubkey, d);
    if (newerThan(e, byAddress.get(k) ?? null)) byAddress.set(k, e);
  }
  const out: ParsedNostrPlaylist[] = [];
  for (const [address, e] of byAddress) {
    const pl = parsePlaylistEvent(e, deps);
    if (!pl || pl.deleted || deletedByKind5(e, address, kind5s)) continue;
    out.push(pl);
  }
  return out.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
}

export function newestPlaylistEvent<T extends { created_at: number; id: string }>(events: T[]): T | null {
  let best: T | null = null;
  for (const e of events) if (newerThan(e, best)) best = e;
  return best;
}

/**
 * True when a NIP-09 kind 5 from the maker names this address and is at least
 * as new as the newest version found: a relay that honoured the delete dropped
 * the tombstone, and one that missed both still serves the old version.
 */
export function deletedByKind5(
  newest: { pubkey: string; created_at: number },
  address: string,
  kind5s: { kind: number; pubkey: string; created_at: number; tags: string[][] }[],
): boolean {
  return kind5s.some((e) => e.kind === 5 && e.pubkey === newest.pubkey && e.created_at >= newest.created_at
    && e.tags.some((t) => t[0] === 'a' && t[1] === address));
}

export interface PlaylistModeration {
  /** Makers whose every playlist hides. */
  banned: Set<string>;
  /** Addresses hidden one by one. */
  hidden: Set<string>;
  /** Addresses in Featured, in tag order (first moderator first), each once. */
  featured: string[];
}

export const EMPTY_MODERATION: PlaylistModeration = { banned: new Set(), hidden: new Set(), featured: [] };

const PUBKEY_RE = /^[0-9a-f]{64}$/;
const ADDRESS_RE = new RegExp(`^${NOSTR_PLAYLIST_KIND}:[0-9a-f]{64}:.{1,${MAX_NOSTR_D}}$`);

/**
 * The union of the moderators' lists. Only events from `moderators` (hex) with
 * one of `dTags` count, and only each moderator's NEWEST event per `d`: an older
 * version is what the moderator replaced. Two moderators are unioned, so one
 * cannot overwrite the other's list. A hidden address never shows in Featured.
 */
export function parseModeration(
  events: PlaylistEventShape[],
  moderators: string[],
  dTags: string[],
): PlaylistModeration {
  const allowed = new Set(moderators);
  const newest = new Map<string, PlaylistEventShape>();
  for (const e of events) {
    if (!e || e.kind !== PLAYLIST_MODERATION_KIND || !allowed.has(e.pubkey) || !Array.isArray(e.tags)) continue;
    const d = firstValue(e.tags, 'd');
    if (!d || !dTags.includes(d)) continue;
    const k = `${e.pubkey}\n${d}`;
    if (newerThan(e, newest.get(k) ?? null)) newest.set(k, e);
  }
  const banned = new Set<string>();
  const hidden = new Set<string>();
  const featured: string[] = [];
  for (const e of newest.values()) {
    for (const t of e.tags) {
      if (t[0] === 'p' && typeof t[1] === 'string' && PUBKEY_RE.test(t[1])) banned.add(t[1]);
      else if (t[0] === 'a' && typeof t[1] === 'string' && ADDRESS_RE.test(t[1])) {
        if (t[3] === FEATURED_MARKER) { if (!featured.includes(t[1])) featured.push(t[1]); }
        else hidden.add(t[1]);
      }
    }
  }
  return { banned, hidden, featured: featured.filter((a) => !hidden.has(a) && !banned.has(a.split(':')[1])) };
}

/** True when this site hides the playlist (its maker is banned, or it is hidden). */
export function moderationHides(mod: PlaylistModeration, address: string, pubkey: string): boolean {
  return mod.banned.has(pubkey) || mod.hidden.has(address);
}

export type ModerationAction =
  | { op: 'ban' | 'unban'; pubkey: string }
  | { op: 'hide' | 'unhide' | 'feature' | 'unfeature'; address: string };

/**
 * A moderator's tags after one change. Every tag it does not manage is kept as
 * it was (another tool may write there too), and no change adds a duplicate.
 */
export function moderationTagsAfter(tags: string[][], action: ModerationAction): string[][] {
  const isFeatured = (t: string[]) => t[0] === 'a' && t[3] === FEATURED_MARKER;
  switch (action.op) {
    case 'ban':
      return tags.some((t) => t[0] === 'p' && t[1] === action.pubkey) ? tags : [...tags, ['p', action.pubkey]];
    case 'unban':
      return tags.filter((t) => !(t[0] === 'p' && t[1] === action.pubkey));
    case 'hide':
      return tags.some((t) => t[0] === 'a' && t[1] === action.address && !isFeatured(t)) ? tags : [...tags, ['a', action.address]];
    case 'unhide':
      return tags.filter((t) => !(t[0] === 'a' && t[1] === action.address && !isFeatured(t)));
    case 'feature':
      return tags.some((t) => isFeatured(t) && t[1] === action.address) ? tags : [...tags, ['a', action.address, '', FEATURED_MARKER]];
    case 'unfeature':
      return tags.filter((t) => !(isFeatured(t) && t[1] === action.address));
  }
}
