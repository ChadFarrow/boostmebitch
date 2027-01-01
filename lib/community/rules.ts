// Pure rules for community playlists. Import-free on purpose: check:community
// loads this file under plain Node.

export const MIN_SONGS = 10;
export const MAX_SONGS = 500;
export const MAX_TITLE_LEN = 120;
export const MAX_DESCRIPTION_LEN = 1000;
/** The longest maker name: a label under the title, not a paragraph. */
export const MAX_OWNER_NAME_LEN = 64;
/**
 * The shortest side a cover link may have. Square art of 1400 to 3000 px is only
 * preferred (Chad, 2026-11-12): these feeds are not sent to Apple, whose directory
 * sets that rule, and apps crop or fit a cover that is not square. The feed names
 * the listener's link itself, so this site serves no listener's picture to apps.
 */
export const ART_MIN_PX = 300;
/** The longest art link or song `feedUrl` stored: the cap every sibling URL parameter carries. */
export const MAX_URL_LEN = 2048;
/**
 * The largest write body (POST and PUT) the routes read. A real 500-song playlist
 * (UUID feed guids, permalink item guids, a feed URL each) is about 120 KB; the
 * old 64 KB cap refused one of about 250 songs, far below MAX_SONGS.
 */
export const MAX_PLAYLIST_BODY_BYTES = 256 * 1024;

// The limits `parsePlaylistRemoteItems` enforces on a remote item.
const MAX_FEED_GUID_LEN = 120;
const MAX_ITEM_GUID_LEN = 2048;

export interface PlaylistSong { feedGuid: string; itemGuid: string; feedUrl?: string }
export interface PlaylistDraft {
  title: string;
  description: string;
  /**
   * Who made the playlist, as the maker typed it in the NAME box ('' for none).
   * Printed as the feed's `<itunes:author>` and shown under the title in the list
   * (Chad, 2026-11-16: "add a box for people to enter their name into and use that").
   */
  ownerName: string;
  artUrl: string | null;
  songs: PlaylistSong[];
}

export type DraftProblem =
  | { kind: 'title-missing' }
  | { kind: 'title-too-long' }
  | { kind: 'description-too-long' }
  | { kind: 'name-too-long' }
  | { kind: 'too-few-songs'; have: number }
  | { kind: 'too-many-songs'; have: number }
  | { kind: 'duplicate-song'; itemGuid: string }
  | { kind: 'bad-song'; index: number }
  | { kind: 'art-not-https' }
  /** Starts with https:// but is no usable address: no host, unparsable, or over MAX_URL_LEN. */
  | { kind: 'art-bad-link' }
  /** The field holds what looks like a secret key or an NWC string. The text is never echoed. */
  | { kind: 'secret'; field: 'title' | 'description' | 'name' };

const len = (s: string) => [...s].length;

/** A one-line name: control characters become spaces, runs of white space one space, ends trimmed. */
export function foldName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The longest Lightning address kept as a maker's ZAP hint (a lud06 LNURL runs long). */
export const MAX_MAKER_LN_LEN = 1024;

/**
 * The maker's Lightning address from their OWN kind:0, sent beside the draft on
 * PUBLISH and SAVE, stored as a HINT that lights the playlist's ZAP tile on a first
 * visit (Chad, 2026-11-25: "saved-address: yes"). It never pays: the payee is the
 * maker's live kind:0 (docs/money-boosts.md, "A HINT lights the tile").
 *
 * Three answers, and the difference is load-bearing: `undefined` = the client said
 * nothing (an older client, a guest key, a profile not loaded) — LEAVE the stored
 * value; `null` = clear it (the profile has no address, or the value is not one);
 * a string = store it. A lud16 (`name@domain`) or a lud06 (`lnurl1…`), at most
 * MAX_MAKER_LN_LEN; anything holding a secret key is dropped, never stored.
 */
export function cleanMakerLn(raw: unknown, holdsSecret: (text: string) => boolean): string | null | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  if (!v || v.length > MAX_MAKER_LN_LEN || holdsSecret(v)) return null;
  if (/^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v)) return v.toLowerCase();
  if (/^lnurl1[02-9ac-hj-np-z]+$/i.test(v)) return v.toLowerCase();
  return null;
}

/** What the client sends as `makerLn`: lud16 first, then lud06; no profile = say nothing. */
export function makerLnOf(profile: { lud16?: string; lud06?: string } | null | undefined): string | null | undefined {
  if (!profile) return undefined;
  return profile.lud16?.trim() || profile.lud06?.trim() || null;
}

/** `u` as an absolute http(s) link with a host, no longer than MAX_URL_LEN; else null. */
function linkOf(u: unknown, protocols: readonly string[]): string | null {
  if (typeof u !== 'string' || u.length > MAX_URL_LEN) return null;
  try {
    const x = new URL(u);
    return protocols.includes(x.protocol) && x.hostname !== '' && x.href.length <= MAX_URL_LEN ? x.href : null;
  } catch {
    return null;
  }
}
const songFeedUrl = (u: unknown) => linkOf(u, ['http:', 'https:']) ?? undefined;

/**
 * `holdsSecret` is `textHoldsSecret` (lib/nostr/npub-input.ts). It is a REQUIRED
 * parameter because this file must stay import-free: every caller — the maker,
 * both write routes, check:community — hands the one shared test in, and none
 * can forget it.
 */
export function validatePlaylistDraft(
  raw: unknown,
  holdsSecret: (text: string) => boolean,
): { ok: true; draft: PlaylistDraft } | { ok: false; problems: DraftProblem[] } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const problems: DraftProblem[] = [];

  const title = typeof o.title === 'string' ? o.title.trim() : '';
  const description = typeof o.description === 'string' ? o.description.trim() : '';
  // Absent (an older draft or client) is the same as an empty box: no name.
  const ownerName = foldName(o.ownerName);
  // First, so the maker names it before anything else: the playlist is public.
  if (holdsSecret(title)) problems.push({ kind: 'secret', field: 'title' });
  if (holdsSecret(description)) problems.push({ kind: 'secret', field: 'description' });
  if (holdsSecret(ownerName)) problems.push({ kind: 'secret', field: 'name' });
  if (!title) problems.push({ kind: 'title-missing' });
  else if (len(title) > MAX_TITLE_LEN) problems.push({ kind: 'title-too-long' });
  if (len(description) > MAX_DESCRIPTION_LEN) problems.push({ kind: 'description-too-long' });
  if (len(ownerName) > MAX_OWNER_NAME_LEN) problems.push({ kind: 'name-too-long' });

  const artRaw = typeof o.artUrl === 'string' ? o.artUrl.trim() : '';
  const artUrl = artRaw === '' ? null : artRaw;
  if (artUrl !== null) {
    if (!/^https:\/\//i.test(artUrl)) problems.push({ kind: 'art-not-https' });
    else if (!linkOf(artUrl, ['https:'])) problems.push({ kind: 'art-bad-link' });
  }

  const rawSongs = Array.isArray(o.songs) ? (o.songs as unknown[]) : [];
  const songs: PlaylistSong[] = [];
  const seen = new Set<string>();
  rawSongs.forEach((s, index) => {
    const r = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    const feedGuid = typeof r.feedGuid === 'string' ? r.feedGuid : '';
    const itemGuid = typeof r.itemGuid === 'string' ? r.itemGuid : '';
    if (!songIdsFit(feedGuid, itemGuid)) {
      problems.push({ kind: 'bad-song', index });
      return;
    }
    const key = `${feedGuid}\n${itemGuid}`;
    if (seen.has(key)) {
      problems.push({ kind: 'duplicate-song', itemGuid });
      return;
    }
    seen.add(key);
    const song: PlaylistSong = { feedGuid, itemGuid };
    // Kept as a hint only: what is STORED is the index's address (withIndexFeedUrls).
    const feedUrl = songFeedUrl(r.feedUrl);
    if (feedUrl) song.feedUrl = feedUrl;
    songs.push(song);
  });
  if (rawSongs.length > MAX_SONGS) problems.push({ kind: 'too-many-songs', have: rawSongs.length });
  else if (songs.length < MIN_SONGS) problems.push({ kind: 'too-few-songs', have: songs.length });

  if (problems.length) return { ok: false, problems };
  return { ok: true, draft: { title, description, ownerName, artUrl, songs } };
}

/** What `addSong` did. `'full'` is MAX_SONGS reached; `'already'` the same pair is in it. */
export type AddSongResult = 'added' | 'already' | 'full';

/**
 * Add one song to the END of a playlist's song list: the "+ PLAYLIST" control
 * beside the player's hearts, which collects into a draft on this device
 * (nothing is sent until the maker's PUBLISH or SAVE). A song is the PAIR
 * `feedGuid` + `itemGuid`, the key `validatePlaylistDraft` refuses a duplicate
 * on, so a song already in the list is never added twice and a draft never
 * grows past MAX_SONGS: either would make the next SAVE fail on a problem the
 * user did not cause in the maker. Returns a new array and never changes the one
 * passed in. Only the two guids are copied: a stored `feedUrl` is the index's,
 * never the client's (`withIndexFeedUrls`).
 */
export function addSong(
  songs: readonly PlaylistSong[],
  song: PlaylistSong,
): { songs: PlaylistSong[]; result: AddSongResult } {
  const r = addSongs(songs, [song]);
  return { songs: r.songs, result: r.result };
}

/** What `addSongs` did. `added` and `already` count songs; `room` is how many more the list could take. */
export interface AddSongsOutcome {
  songs: PlaylistSong[];
  result: AddSongResult;
  added: number;
  already: number;
  room: number;
}

/**
 * Add several songs (a whole album, Chad, 2026-12-03) to the END of a playlist's
 * song list, in the order given. The same pair rule as `addSong`: a song already in
 * the list is skipped and counted in `already`; a pair twice in `toAdd` goes in once.
 *
 * **All of them or none.** When the new songs do not all fit under MAX_SONGS the
 * answer is `'full'` and the list is unchanged: half an album is not what was asked
 * for, and nobody can see afterwards which half went in. `'already'`: every song was
 * in the list. Returns a new array and never changes the one passed in.
 */
export function addSongs(
  songs: readonly PlaylistSong[],
  toAdd: readonly PlaylistSong[],
): AddSongsOutcome {
  const key = (s: PlaylistSong) => `${s.feedGuid}\u0000${s.itemGuid}`;
  const held = new Set(songs.map(key));
  const picked = new Set<string>();
  const fresh: PlaylistSong[] = [];
  let already = 0;
  for (const s of toAdd) {
    const k = key(s);
    if (picked.has(k)) continue;
    picked.add(k);
    if (held.has(k)) { already += 1; continue; }
    fresh.push({ feedGuid: s.feedGuid, itemGuid: s.itemGuid });
  }
  const room = Math.max(0, MAX_SONGS - songs.length);
  const same = { songs: [...songs], added: 0, already, room };
  if (!fresh.length) return { ...same, result: 'already' };
  if (fresh.length > room) return { ...same, result: 'full' };
  return { songs: [...songs, ...fresh], result: 'added', added: fresh.length, already, room: room - fresh.length };
}

/** Can this pair be stored? `validatePlaylistDraft` refuses any other as `bad-song`. */
export function songIdsFit(feedGuid: string, itemGuid: string): boolean {
  return !!feedGuid && feedGuid.length <= MAX_FEED_GUID_LEN && !!itemGuid && itemGuid.length <= MAX_ITEM_GUID_LEN;
}

const nSongs = (n: number) => (n === 1 ? '1 song' : `${n} songs`);

/** The one line a person reads after a whole album was added (or was not). */
export function albumAddText(o: Pick<AddSongsOutcome, 'result' | 'added' | 'already' | 'room'>, wanted: number): string {
  if (o.result === 'already') {
    return o.already === 1 ? 'Nothing added: this song was already there' : `Nothing added: all ${o.already} songs were already there`;
  }
  if (o.result === 'full') {
    const more = wanted - o.already;
    return `Nothing added: a playlist holds up to ${MAX_SONGS} songs. This one has room for ${o.room}, and the album has ${more}${o.already ? ' more' : ''}`;
  }
  if (!o.already) return `Added ${nSongs(o.added)}`;
  return `Added ${nSongs(o.added)}, ${o.already} ${o.already === 1 ? 'was' : 'were'} already there`;
}

/**
 * The songs ANOTHER writer added to a draft slot the maker has open: the player's
 * "+ PLAYLIST" in this tab or in another one (`lib/community/local-drafts.ts`).
 * The maker holds the draft in React state and writes ALL of it after every
 * change, so a song added to the slot behind it is lost at its next write unless
 * it is taken in first (PR #673's review).
 *
 * `seen` is the slot's song list as the maker last LOADED or WROTE it, replaced
 * each time and never accumulated; `onDisk` is the slot now; `current` is what
 * the maker shows. A song counts only when it is on disk and in NEITHER list:
 * - not in `seen`, so a song the maker removed that is still on a stale disk
 *   (another tab, a write that did not land) does not come back;
 * - not in `current`, so a song is never doubled.
 * A song removed in the maker, written, and then added again by the sheet IS new:
 * `seen` was replaced by the write that removed it. Disk order, each pair once,
 * the two guids and a stored `feedUrl` copied as they are. Removals made
 * elsewhere are not followed: this only ever ADDS, so nothing on screen goes.
 */
export function songsAddedElsewhere(
  seen: readonly PlaylistSong[],
  onDisk: readonly PlaylistSong[],
  current: readonly PlaylistSong[],
): PlaylistSong[] {
  const key = (s: PlaylistSong) => `${s.feedGuid}\u0000${s.itemGuid}`;
  const known = new Set([...seen.map(key), ...current.map(key)]);
  const out: PlaylistSong[] = [];
  for (const s of onDisk) {
    const k = key(s);
    if (known.has(k)) continue;
    known.add(k);
    out.push(typeof s.feedUrl === 'string'
      ? { feedGuid: s.feedGuid, itemGuid: s.itemGuid, feedUrl: s.feedUrl }
      : { feedGuid: s.feedGuid, itemGuid: s.itemGuid });
  }
  return out;
}

/**
 * The songs as they are STORED and published. A song's `feedUrl` is the one
 * `urlFor` answers — what Podcast Index holds for its feed (`verifySongs`), or for
 * a song an edit kept, what was stored when it was checked — never the client's:
 * the public feed hands it to every app as the address of the ARTIST's feed, so a
 * client-chosen one would point listeners anywhere. None, a non-http(s) link or
 * one over MAX_URL_LEN gives no `feedUrl` (it is optional in a remoteItem). Only
 * the two guids and that URL are copied.
 */
export function withIndexFeedUrls(
  songs: readonly PlaylistSong[],
  urlFor: (song: PlaylistSong) => string | undefined,
): PlaylistSong[] {
  return songs.map((s) => {
    const feedUrl = songFeedUrl(urlFor(s));
    return feedUrl ? { feedGuid: s.feedGuid, itemGuid: s.itemGuid, feedUrl } : { feedGuid: s.feedGuid, itemGuid: s.itemGuid };
  });
}

export type ArtRefusal = 'not-image' | 'format' | 'too-small';

/** A cover link is a PNG or JPEG whose shortest side is at least ART_MIN_PX. Any shape and transparency pass. */
export function artVerdict(meta: {
  format?: string;
  width?: number;
  height?: number;
}): { ok: true } | { ok: false; reason: ArtRefusal } {
  const { format, width, height } = meta;
  if (!format || !width || !height) return { ok: false, reason: 'not-image' };
  if (format !== 'jpeg' && format !== 'png') return { ok: false, reason: 'format' };
  if (Math.min(width, height) < ART_MIN_PX) return { ok: false, reason: 'too-small' };
  return { ok: true };
}

// ---- an uploaded cover (the UPLOAD button, lib/community/blossom.ts) --------

/**
 * The Blossom server an uploaded cover goes to when the user names none of their
 * own (kind:10063), or when none of theirs takes it. No trailing slash.
 */
export const ART_UPLOAD_SERVER = 'https://blossom.primal.net';

/** The kind of a user's Blossom server list (BUD-03). */
export const BLOSSOM_SERVER_LIST_KIND = 10063;

/** How many of the user's own servers an upload tries before the default. */
export const MAX_USER_BLOSSOM_SERVERS = 3;

/**
 * The user's Blossom servers from a kind:10063's tags, in THEIR order (BUD-03:
 * the first is the most trusted), normalised to `https://host[/path]` with no
 * trailing slash. Third-party text, so: `https:` only (the upload carries a
 * signed authorization, and a plain-http server hands it to the network), no
 * credentials in the URL, query and fragment dropped, duplicates dropped, at
 * most MAX_USER_BLOSSOM_SERVERS. Anything else is skipped, never repaired.
 */
export function blossomServersFromTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (out.length >= MAX_USER_BLOSSOM_SERVERS) break;
    if (!Array.isArray(t) || t[0] !== 'server' || typeof t[1] !== 'string') continue;
    let u: URL;
    try {
      u = new URL(t[1].trim());
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) continue;
    const base = `https://${u.host}${u.pathname.replace(/(^|[^/])\/+$/, '$1')}`;
    if (!out.includes(base)) out.push(base);
  }
  return out;
}

/** Where an upload is tried, in order: the user's own servers, then the default once. */
export function artUploadServers(userServers: readonly string[]): string[] {
  const out = userServers.filter((s, i) => userServers.indexOf(s) === i);
  if (!out.includes(ART_UPLOAD_SERVER)) out.push(ART_UPLOAD_SERVER);
  return out;
}

/**
 * The longest side an uploaded cover keeps. The cover route serves 1400 px, and
 * the art check reads at most `MAX_ART_PIXELS` (25 MP): a 48 MP phone photo is
 * over that, so it must shrink in the browser or the check refuses it.
 */
export const ART_UPLOAD_MAX_PX = 3000;

/**
 * The size a picked picture is re-encoded at: the longest side at most
 * ART_UPLOAD_MAX_PX, never enlarged. `null` when the shortest side, AFTER the
 * shrink, is under ART_MIN_PX — the art check would refuse that upload, and the
 * user would learn it only at PUBLISH, with a file already on a public server.
 */
export function artUploadSize(width: number, height: number): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, ART_UPLOAD_MAX_PX / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (Math.min(w, h) < ART_MIN_PX) return null;
  return { width: w, height: h };
}

/**
 * The cover link for a finished upload, REBUILT from the hash we computed, never
 * read from the server's answer: BUD-01 says `<server>/<sha256>` serves the blob,
 * and the answer is third-party data. `null` unless the answer names that same
 * hash, so a server that stored something else is not given a playlist's cover.
 */
export function uploadedArtUrl(server: string, sha256: string, answer: unknown): string | null {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (!answer || typeof answer !== 'object') return null;
  const got = (answer as { sha256?: unknown }).sha256;
  if (typeof got !== 'string' || got.toLowerCase() !== sha256) return null;
  return `${server}/${sha256}.jpg`;
}

/**
 * Which picture `/api/playlist-cover` makes for a playlist BMB does not host,
 * when the feed's own cover fails. A v4vmusic.com playlist uses its FIRST
 * song's art, because that is what v4vmusic itself shows for a playlist (Chad,
 * 2026-11-15: "so we match their style"); every other host gets the 2 x 2 grid
 * of the first four songs, BMB's own no-art cover. The host is matched exactly
 * or as a subdomain, never as a substring: `v4vmusic.com.example` is not it.
 */
export function coverStyleFor(feedUrl: string): 'first-song' | 'grid' {
  let host: string;
  try {
    host = new URL(feedUrl).hostname.toLowerCase();
  } catch {
    return 'grid';
  }
  return host === 'v4vmusic.com' || host.endsWith('.v4vmusic.com') ? 'first-song' : 'grid';
}

export interface StoredPlaylist extends PlaylistDraft {
  id: string;
  ownerPubkey: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * True when two stored versions of a playlist say the same thing in its feed: the
 * title, description, maker name, cover link, and the songs in order with the feed
 * each one names. The PUT route answers it as `changed`, so a SAVE that changes
 * none of them sends no kind 32333 pointer (PC20-Nostr `pc20-playlists.md`, "Who
 * writes": a save that changes nothing sends nothing). The feed's `<pubDate>` moves
 * on every SAVE, so it is not the test.
 */
export function sameFeedContent(a: PlaylistDraft, b: PlaylistDraft): boolean {
  if (a.title !== b.title || a.description !== b.description || (a.ownerName || '') !== (b.ownerName || '')) return false;
  if ((a.artUrl ?? null) !== (b.artUrl ?? null) || a.songs.length !== b.songs.length) return false;
  return a.songs.every((s, i) => {
    const t = b.songs[i];
    return s.feedGuid === t.feedGuid && s.itemGuid === t.itemGuid && (s.feedUrl ?? '') === (t.feedUrl ?? '');
  });
}

export interface CommunityPlaylistSummary {
  id: string;
  title: string;
  description: string;
  feedUrl: string;
  podcastGuid: string;
  ownerPubkey: string;
  ownerNpub: string;
  ownerName: string | null;
  coverUrl: string;
  songCount: number;
  createdAt: string;
  updatedAt: string;
}

/** The feed origin of the production deploys (the default of `COMMUNITY_FEED_ORIGIN`). */
export const PRODUCTION_FEED_ORIGIN = 'https://www.boostmebuddy.com';

/**
 * Where `lib/community/archive-notify.ts` may send `GITHUB_ARCHIVE_TOKEN`, or null
 * for nowhere. GitHub's API, on a server whose feeds are the real ones; or the
 * LOOPBACK stub a test names in `PLAYLIST_ARCHIVE_API`. An override that is set
 * and is anything else is null, never GitHub: a typo in a test's env must not
 * send a real dispatch, and the variable must not be a way to mail the token to
 * another host (`http://127.0.0.1.nip.io`, `http://localhost@evil.example`).
 */
export function archiveDispatchBase(override: string | undefined, feedOrigin: string): string | null {
  if (override) return loopbackOrigin(override);
  return feedOrigin === PRODUCTION_FEED_ORIGIN ? 'https://api.github.com' : null;
}

/** The origin of a test stub: `http:` on a loopback NAME OR ADDRESS, no userinfo. Else null. */
function loopbackOrigin(raw: string): string | null {
  try {
    const u = new URL(raw);
    const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    return u.protocol === 'http:' && loopback && !u.username && !u.password ? u.origin : null;
  } catch {
    return null;
  }
}

/** The Podcast Index API that `lib/community/pi-notify.ts` writes to. */
export const PI_API_BASE = 'https://api.podcastindex.org/api/1.0';

/** What `piNotifyBase` reads; the server passes `process.env` and `COMMUNITY_FEED_ORIGIN`. */
export interface PiNotifyEnv {
  /** `COMMUNITY_PI_NOTIFY`: only the exact value `on` turns it on. */
  notify: string | undefined;
  /** `PI_NOTIFY_API`: a test's loopback stub. */
  override: string | undefined;
  /** `VERCEL_ENV`: production, preview or development; unset off Vercel. */
  vercelEnv: string | undefined;
  /** `VERCEL_GIT_COMMIT_REF`: the branch the deploy was built from. */
  gitRef: string | undefined;
  feedOrigin: string;
}

/**
 * Where `lib/community/pi-notify.ts` may send a playlist feed, or null for nowhere.
 * A feed added to Podcast Index stays there for good (PI has no delete), so this
 * says yes only on a deploy that serves the REAL feeds:
 *
 * - `COMMUNITY_PI_NOTIFY=on`, and
 * - the feed origin is `https://www.boostmebuddy.com`, and
 * - Vercel production, or the `beta` branch's preview (the maker runs on
 *   beta too, and beta writes the same database production's feeds read). A PR
 *   preview is a preview too, so the branch is named; off Vercel (`next dev`,
 *   `next start`) there is no `VERCEL_ENV`, so a laptop with the real database
 *   and the switch in `.env.local` still sends nothing.
 *
 * A test's `PI_NOTIFY_API` replaces all three of the last checks, and only a
 * loopback stub is accepted there. An override that is set and is anything else
 * is null, NEVER the real API: a typo in a test's env must not become a real
 * submission (`docs/feeds.md`, "Podcast Index").
 */
export function piNotifyBase(env: PiNotifyEnv): string | null {
  if (env.notify !== 'on') return null;
  if (env.override) {
    const o = loopbackOrigin(env.override);
    return o ? `${o}/api/1.0` : null;
  }
  if (env.feedOrigin !== PRODUCTION_FEED_ORIGIN) return null;
  const deployed = env.vercelEnv === 'production' || (env.vercelEnv === 'preview' && env.gitRef === 'beta');
  return deployed ? PI_API_BASE : null;
}

/** What every playlist podping asks for. Every community playlist is `<podcast:medium>musicL`. */
export const PODPING_MEDIUM = 'musicL';
/** The podping reason: the feed changed. A deleted feed uses it too; an app that reads it finds the 410. */
export const PODPING_REASON = 'update';

/** What `podpingEndpoint` reads. It never sees the token: only whether one is set. */
export interface PodpingEnv {
  /**
   * `COMMUNITY_PODPING`: the podping's OWN switch (Chad, 2026-12-16), apart from
   * `COMMUNITY_PI_NOTIFY`, which no longer turns the podping on or off.
   */
  podping: string | undefined;
  /** `PODPING_ENDPOINT_URL`: Chad's msp-podping-service pusher. */
  endpoint: string | undefined;
  /** Is `PODPING_BEARER_TOKEN` set? (The value is read only where the request is made.) */
  hasToken: boolean;
  vercelEnv: string | undefined;
  gitRef: string | undefined;
  feedOrigin: string;
}

/**
 * Where `lib/community/podping-notify.ts` may send a podping, or null for nowhere.
 * A podping is written to the Hive blockchain, so it is public and permanent, and
 * the request carries a bearer token. So, in the same order as `piNotifyBase`:
 *
 * - `COMMUNITY_PODPING=on`, its own switch (the Podcast Index notice stays off), and
 * - the endpoint and the token are both set, and
 * - the endpoint is `https:` with no userinfo (the token rides in a header), and
 * - the feed origin is `https://www.boostmebuddy.com`, and
 * - Vercel production, or the preview of the `beta` or `alpha` branch (Chad, 2026-12-19:
 *   "for any playlist creation or update across all versions"; all of them write the one
 *   real store); a PR preview and a laptop with the real values in `.env.local` send
 *   nothing. `piNotifyBase` still leaves alpha out.
 *
 * A test's endpoint on a loopback address (`http://127.0.0.1:<port>`) skips the
 * last two checks: nothing leaves the machine. Anything else that is not https is
 * null, NEVER sent as written.
 */
export function podpingEndpoint(env: PodpingEnv): string | null {
  if (env.podping !== 'on' || !env.endpoint || !env.hasToken) return null;
  let u: URL;
  try {
    u = new URL(env.endpoint);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  if (loopback) return u.protocol === 'http:' ? u.origin + u.pathname : null;
  if (u.protocol !== 'https:') return null;
  if (env.feedOrigin !== PRODUCTION_FEED_ORIGIN) return null;
  const deployed = env.vercelEnv === 'production'
    || (env.vercelEnv === 'preview' && (env.gitRef === 'beta' || env.gitRef === 'alpha'));
  return deployed ? u.origin + u.pathname : null;
}

/**
 * The pusher request for one feed: `GET <endpoint>?url=<feed>&reason=update&medium=musicL`.
 * `detailed_response=true` makes the pusher answer `{ message: "enqueued" | "duplicate" }`
 * instead of an empty 200. Null when the feed is not an http(s) URL.
 */
export function podpingRequestUrl(endpoint: string, feedUrl: string): string | null {
  let feed: URL;
  let u: URL;
  try {
    feed = new URL(feedUrl);
    u = new URL(endpoint);
  } catch {
    return null;
  }
  if (feed.protocol !== 'https:' && feed.protocol !== 'http:') return null;
  u.search = new URLSearchParams({
    url: feed.href, reason: PODPING_REASON, medium: PODPING_MEDIUM, detailed_response: 'true',
  }).toString();
  return u.href;
}


// ── Podcast Index notices (lib/community/pi-notify.ts) ───────────────────────

/**
 * PI's own add form. A person adds a feed there by hand; it has a captcha, so no
 * server, script or agent sends it. /admin links it for each playlist Podcast Index
 * does not list yet (docs/feeds.md, "Podcast Index").
 */
export const PI_ADD_FORM = 'https://podcastindex.org/add';

/** One notice (two keyless `hub/pubnotify`) per feed in this window; one podping too (`podpingAllowed`). */
export const PI_NOTICE_THROTTLE_MS = 10 * 60_000;
/** At most this many of ONE owner's playlists get their FIRST notice in a day. */
export const PI_NOTICE_OWNER_DAILY = 5;
/** At most this many playlists, over all makers, get their FIRST notice in a day. */
export const PI_NOTICE_GLOBAL_DAILY = 30;
/** The day the two caps count over. */
export const PI_NOTICE_DAY_MS = 24 * 60 * 60_000;
/** The wait before the second `hub/pubnotify` (MSP sends a second one too; our feed is `no-cache`). */
export const PI_SECOND_NOTIFY_MS = 15_000;

/** What `piNoticeAllowed` reads about one playlist; the server reads it from the store. */
export interface PiNoticeFacts {
  /** The owner is in `community_bans` now. */
  banned: boolean;
  /** Songs stored (each was checked against Podcast Index when it was saved). */
  songCount: number;
  /** The store holds this feed's Podcast Index id (`pi_feed_id`). */
  inIndex: boolean;
  /** A notice was sent for this playlist before (`pi_first_notified_at`). */
  notifiedBefore: boolean;
  /** When the last notice went (`pi_notified_at`, ms), or null for never. */
  lastNotifiedAt: number | null;
  /** This owner's playlists whose FIRST notice went in the last `PI_NOTICE_DAY_MS`. */
  ownerFirstToday: number;
  /** All playlists whose FIRST notice went in the last `PI_NOTICE_DAY_MS`. */
  allFirstToday: number;
  now: number;
}

export type PiNoticeRefusal = 'unknown' | 'banned' | 'too-few-songs' | 'throttled' | 'owner-cap' | 'global-cap';
export type PiNoticeVerdict = { send: true; first: boolean } | { send: false; reason: PiNoticeRefusal };

/**
 * May a publish or SAVE send its notice (one keyless `hub/pubnotify` and its second
 * one)? A notice can add the feed to Podcast Index for good (PI has no delete), and it
 * needs no key, so a maker
 * could otherwise use this site to put junk feeds there. So:
 *
 * - not when the owner is banned, nor with fewer than `MIN_SONGS` songs;
 * - one per feed per `PI_NOTICE_THROTTLE_MS` (a timestamp in the future counts as
 *   recent: the safe direction for a clock that is ahead);
 * - a FIRST notice (never notified, and not known to be in the index) counts
 *   against two caps a day: `PI_NOTICE_OWNER_DAILY` for the owner and
 *   `PI_NOTICE_GLOBAL_DAILY` over all makers. A later notice for the same feed does
 *   not count: it is a feed PI was already told about.
 *
 * Anything that is not a finite number or a boolean answers `unknown`: no notice.
 * Guests (a browser key) follow the same rules: the global cap is the real guard,
 * because a guest key costs nothing to make.
 */
export function piNoticeAllowed(f: PiNoticeFacts): PiNoticeVerdict {
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  if (!num(f.now) || !num(f.songCount) || !num(f.ownerFirstToday) || !num(f.allFirstToday)
    || (f.lastNotifiedAt !== null && !num(f.lastNotifiedAt))
    || typeof f.banned !== 'boolean' || typeof f.inIndex !== 'boolean' || typeof f.notifiedBefore !== 'boolean') {
    return { send: false, reason: 'unknown' };
  }
  if (f.banned) return { send: false, reason: 'banned' };
  if (f.songCount < MIN_SONGS) return { send: false, reason: 'too-few-songs' };
  if (f.lastNotifiedAt !== null && f.now - f.lastNotifiedAt < PI_NOTICE_THROTTLE_MS) {
    return { send: false, reason: 'throttled' };
  }
  const first = !f.notifiedBefore && !f.inIndex;
  if (first && f.ownerFirstToday >= PI_NOTICE_OWNER_DAILY) return { send: false, reason: 'owner-cap' };
  if (first && f.allFirstToday >= PI_NOTICE_GLOBAL_DAILY) return { send: false, reason: 'global-cap' };
  return { send: true, first };
}

/**
 * May a publish or SAVE send its podping? The same guards as the Podcast Index notice
 * (`piNoticeAllowed`), on the podping's OWN state (`podping_at`, `podping_first_at`), so
 * the two switches never move each other's throttle or caps: not banned, `MIN_SONGS`
 * songs, one podping per feed per `PI_NOTICE_THROTTLE_MS` (10 minutes, Chad, 2026-12-16),
 * and a FIRST podping counts against `PI_NOTICE_OWNER_DAILY` and `PI_NOTICE_GLOBAL_DAILY`.
 * A podping is public and permanent (Hive), so a maker must not be able to use this site
 * to podping junk any more than to submit it. `inIndex` means nothing to a podping.
 *
 * A DELETE's podping does not ask: a delete happens once, and the apps must read the 410.
 * It goes only for a feed that had a podping before (`podping_first_at`, pi-notify.ts).
 */
export function podpingAllowed(f: Omit<PiNoticeFacts, 'inIndex'>): PiNoticeVerdict {
  return piNoticeAllowed({ ...f, inIndex: false });
}

/**
 * How long a SAVE inside the 10 minutes waits before its late podping: to the end of the
 * window, and a second more. Never longer than that (a last podping in the future is a
 * clock that is ahead), so the wait always fits the route's `maxDuration`.
 */
export function latePodpingWaitMs(lastPodpingAt: number, now: number): number {
  return Math.min(Math.max(lastPodpingAt + PI_NOTICE_THROTTLE_MS - now, 0), PI_NOTICE_THROTTLE_MS) + 1_000;
}

/**
 * The wait before the second `hub/pubnotify`: `PI_SECOND_NOTIFY_MS`, or a test's
 * `PI_NOTIFY_SETTLE_MS` (whole ms, 0 to `PI_SECOND_NOTIFY_MS`) when the notices go
 * to a loopback stub. On the real API the variable is ignored.
 */
export function piSecondNotifyMs(raw: string | undefined, toStub: boolean): number {
  if (!toStub || raw === undefined || !/^\d{1,6}$/.test(raw)) return PI_SECOND_NOTIFY_MS;
  return Math.min(Number(raw), PI_SECOND_NOTIFY_MS);
}

/**
 * The feed id in a Podcast Index lookup answer (`podcasts/byguid`, `podcasts/byfeedurl`),
 * or null. PI answers a guid it does not hold with `feed: []`, a URL with a 400, and
 * either may carry `feed` as an object or an array. Only a positive whole number is an id.
 */
export function piFeedIdFrom(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const feed = (body as { feed?: unknown }).feed;
  const one = Array.isArray(feed) ? feed[0] : feed;
  const id = one && typeof one === 'object' ? (one as { id?: unknown }).id : undefined;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}
