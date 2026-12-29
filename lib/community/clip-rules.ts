// The pure rules of a listener clip (docs/superpowers/specs/2026-12-12-clips-design.md).
//
// A CLIP IS A REFERENCE, NOT AUDIO (Chad, 2026-12-12: "The clips are played from the actual
// episode and not a separate thing that we host"). A row names the episode by its OWN feed
// GUID and item GUID, the enclosure it was made against, and a start and an end; playback
// seeks the episode's own audio. Nothing here or in the routes stores or serves audio bytes.
//
// IMPORT-FREE: scripts/check-clips.mjs loads this file under `--experimental-strip-types`,
// and the routes, the store and the clip sheet all validate through the SAME function, so
// what the sheet allows is what the server stores. `holdsSecret` is handed in (the routes
// and the sheet pass `textHoldsSecret`), for the same reason `validatePlaylistDraft` takes it.

/** Shortest clip, in seconds. */
export const CLIP_MIN_SEC = 1;
/** Longest clip, in seconds (PI Robot's cap; the soundbite tag recommends 15–120 s). */
export const CLIP_MAX_SEC = 300;
/**
 * Latest time a clip may name, in seconds (about 115 days). Far past any episode; it keeps a
 * hostile 1e9 out of `numeric(10,2)`, which would answer 500 instead of 400.
 */
export const CLIP_TIME_MAX_SEC = 10_000_000;
/** The length a new clip starts with when the sheet opens. */
export const CLIP_DEFAULT_SEC = 30;
/** Longest title, in characters (code points). */
export const CLIP_TITLE_MAX = 100;
/** Longest maker name, in characters. */
export const CLIP_NAME_MAX = 80;
/** Longest stored transcript excerpt of the clip's range. */
export const CLIP_TRANSCRIPT_MAX = 2000;
/** Longest stored title in the snapshot (episode or show). */
export const CLIP_SNAPSHOT_TEXT_MAX = 300;
/** Longest URL kept (enclosure, art). */
export const CLIP_URL_MAX = 2048;
/** Longest guid kept. */
export const CLIP_GUID_MAX = 512;
/** The request body cap of a clip write. */
export const MAX_CLIP_BODY_BYTES = 16_384;
/** A clip id: 10 characters of [0-9a-z], made on the server. `/clip/<id>` is permanent. */
export const CLIP_ID_RE = /^[0-9a-z]{10}$/;
export const CLIP_ID_LEN = 10;

export type ClipVisibility = 'public' | 'link';

/** Which of the episode's files a video clip was made from: its main file, or the video
 *  `<podcast:alternateEnclosure>` beside an audio one. */
export type ClipVideoFile = 'main' | 'alternate';

/** The tag of a VIDEO clip (Chad, 2026-12-28: "if you're ... clipping video, I feel like we could
 *  tag that somehow when we make the clip"). The start and the end are times of THIS file. */
export interface ClipVideo {
  file: ClipVideoFile;
  /** As the server read it for the episode at the save, never as the request says. */
  url: string;
  type?: string;
}

/** What the clip page shows even after the episode leaves its feed. */
export interface ClipSnapshot {
  episodeTitle: string;
  showTitle: string;
  episodeArt?: string;
  showArt?: string;
  /** The show's own RSS address, as Podcast Index lists it: the clips feed names the show with
   *  it (`<source url>`). Absent on a clip saved before 2026-12-19. */
  feedUrl?: string;
  /** Unix seconds. */
  pubDate?: number;
  /** Only on a clip made while the picture was on. */
  video?: ClipVideo;
  /**
   * Not stored any more: the server keeps only what Podcast Index gives (a guest could
   * otherwise put words in a real show's mouth), and the clip page reads the episode's live
   * transcript. Kept so a row written before that still reads.
   */
  transcript?: string;
}

export interface ClipDraft {
  feedGuid: string;
  itemGuid: string;
  /** Podcast Index ids, for lookups only — never the clip's identity. */
  feedId?: number;
  itemId?: number;
  enclosureUrl: string;
  /** The episode's duration at save time; null when the player did not know it. */
  durationSec: number | null;
  startSec: number;
  endSec: number;
  title: string;
  visibility: ClipVisibility;
  ownerName: string;
  snapshot: ClipSnapshot;
  /** "Hide my name" (Chad, 2026-12-17: "Yes hide my name"): the public reads show no name,
   *  no profile and no owner key (`publicClip`). The server keeps the key, so only the
   *  owner can still change or delete the clip. Absent is false. */
  hideName?: boolean;
  /** The request's word that the picture was on, and of which file. It is not stored: the
   *  server looks the file up and writes `snapshot.video` (`POST /api/clips`). */
  video?: ClipVideoFile;
}

export interface StoredClip extends ClipDraft {
  id: string;
  ownerPubkey: string;
  createdAt: string;
  updatedAt: string;
}

export type ClipProblem =
  | 'feed-guid' | 'item-guid' | 'enclosure'
  | 'start' | 'end' | 'too-short' | 'too-long' | 'past-end'
  | 'title-empty' | 'title-long' | 'title-secret' | 'name-secret' | 'link-gone' | 'snapshot'
  /** The server: Podcast Index does not list this feed guid + item guid pair. */
  | 'episode';

/** The fields an owner may change after saving. `hideName` absent KEEPS the stored value: a
 *  default of false would show a hidden name again on any other SAVE. */
export type ClipPatch = Pick<ClipDraft, 'startSec' | 'endSec' | 'title' | 'visibility' | 'ownerName'> & { hideName?: boolean };

const len = (s: string) => [...s].length;
/** A letter, digit, punctuation mark or symbol (an emoji is a symbol): what a reader can see. */
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * Whether a folded title has a character a reader can see. Spaces fold away in `foldLine`,
 * but a zero-width space or joiner (U+200B, U+200D) is not white space there, so a title of
 * those alone would pass a plain emptiness test and show as nothing on the clip page.
 */
export function clipTitleShows(title: string): boolean {
  return VISIBLE_RE.test(title);
}
const clip = (s: string, n: number) => [...s].slice(0, n).join('');

/** One line: control characters become spaces, runs of white space one space, ends trimmed. */
export function foldLine(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** An `https:` URL of sane length, else undefined. Never `http:`, never another scheme. */
function httpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > CLIP_URL_MAX) return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** An `http:` or `https:` URL (an enclosure may still be plain http). */
function mediaUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > CLIP_URL_MAX) return undefined;
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password
      ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

const guid = (raw: unknown): string => {
  const g = foldLine(raw);
  return g && len(g) <= CLIP_GUID_MAX ? g : '';
};

/** Seconds to two decimals; NaN for anything that is not a finite number. */
const sec = (raw: unknown): number =>
  typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw * 100) / 100 : NaN;

const posInt = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;

/**
 * Checks the times of a clip. `durationSec` null or 0 means the player did not know the
 * length yet (metadata not loaded): the end-of-episode check is skipped then, the cap
 * still holds. The end may sit up to 1 s past the duration (a floored position).
 */
export function clipTimeProblems(startSec: number, endSec: number, durationSec: number | null): ClipProblem[] {
  const out: ClipProblem[] = [];
  if (!Number.isFinite(startSec) || startSec < 0 || startSec > CLIP_TIME_MAX_SEC) out.push('start');
  if (!Number.isFinite(endSec) || endSec <= startSec || endSec > CLIP_TIME_MAX_SEC) out.push('end');
  if (!out.length) {
    const length = endSec - startSec;
    if (length < CLIP_MIN_SEC) out.push('too-short');
    if (length > CLIP_MAX_SEC) out.push('too-long');
    if (durationSec && durationSec > 0 && endSec > durationSec + 1) out.push('past-end');
  }
  return out;
}

const videoFile = (raw: unknown): ClipVideoFile | undefined =>
  raw === 'main' || raw === 'alternate' ? raw : undefined;

function cleanVideo(raw: unknown): ClipVideo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const file = videoFile(r.file);
  const url = mediaUrl(r.url);
  if (!file || !url) return undefined;
  const type = clip(foldLine(r.type), 100);
  return type ? { file, url, type } : { file, url };
}

function cleanSnapshot(raw: unknown): ClipSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const episodeTitle = clip(foldLine(r.episodeTitle), CLIP_SNAPSHOT_TEXT_MAX);
  const showTitle = clip(foldLine(r.showTitle), CLIP_SNAPSHOT_TEXT_MAX);
  if (!episodeTitle) return null;
  const out: ClipSnapshot = { episodeTitle, showTitle };
  const episodeArt = httpsUrl(r.episodeArt);
  if (episodeArt) out.episodeArt = episodeArt;
  const showArt = httpsUrl(r.showArt);
  if (showArt) out.showArt = showArt;
  const feedUrl = mediaUrl(r.feedUrl);
  if (feedUrl) out.feedUrl = feedUrl;
  const pubDate = posInt(r.pubDate);
  if (pubDate) out.pubDate = pubDate;
  const transcript = clip(foldLine(r.transcript), CLIP_TRANSCRIPT_MAX);
  if (transcript) out.transcript = transcript;
  const video = cleanVideo(r.video);
  if (video) out.video = video;
  return out;
}

/**
 * Validates a clip draft from the network or the sheet. Every string is folded to one line
 * and cut to its cap; art links must be `https:`. A title or name that holds what looks like
 * a secret key is refused, never stored: a public clip page would publish it.
 */
export function validateClipDraft(
  raw: unknown,
  holdsSecret: (text: string) => boolean,
): { ok: true; draft: ClipDraft } | { ok: false; problems: ClipProblem[] } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const problems: ClipProblem[] = [];
  const feedGuid = guid(r.feedGuid);
  if (!feedGuid) problems.push('feed-guid');
  const itemGuid = guid(r.itemGuid);
  if (!itemGuid) problems.push('item-guid');
  const enclosureUrl = mediaUrl(r.enclosureUrl);
  if (!enclosureUrl) problems.push('enclosure');
  const durationRaw = sec(r.durationSec);
  const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 && durationRaw <= CLIP_TIME_MAX_SEC ? durationRaw : null;
  const startSec = sec(r.startSec);
  const endSec = sec(r.endSec);
  problems.push(...clipTimeProblems(startSec, endSec, durationSec));
  const patch = validateClipFields(r, holdsSecret);
  if (!patch.ok) problems.push(...patch.problems);
  const snapshot = cleanSnapshot(r.snapshot);
  if (!snapshot) problems.push('snapshot');
  if (problems.length || !patch.ok || !snapshot || !enclosureUrl) return { ok: false, problems };
  const draft: ClipDraft = {
    feedGuid, itemGuid, enclosureUrl, durationSec, startSec, endSec,
    title: patch.fields.title, visibility: patch.fields.visibility, ownerName: patch.fields.ownerName,
    snapshot,
  };
  const feedId = posInt(r.feedId);
  if (feedId) draft.feedId = feedId;
  const itemId = posInt(r.itemId);
  if (itemId) draft.itemId = itemId;
  // Only a literal true hides: a string "false" or 1 from a hostile client changes nothing.
  if (r.hideName === true) draft.hideName = true;
  const video = videoFile(r.video);
  if (video) draft.video = video;
  return { ok: true, draft };
}

/** The title, visibility and name rules alone (a SAVE of an existing clip uses them too). */
export function validateClipFields(
  r: Record<string, unknown>,
  holdsSecret: (text: string) => boolean,
): { ok: true; fields: { title: string; visibility: ClipVisibility; ownerName: string } } | { ok: false; problems: ClipProblem[] } {
  const problems: ClipProblem[] = [];
  const title = foldLine(r.title);
  // EVERY NEW SAVE NEEDS A TITLE (Chad, 2026-12-16: "for clips in alpha require a title").
  // The sheet, POST and PUT all read this one rule, so an old tab that still sends "" is
  // refused too. A row saved before keeps its empty title; `clipDisplayTitle` names it.
  if (!clipTitleShows(title)) problems.push('title-empty');
  if (len(title) > CLIP_TITLE_MAX) problems.push('title-long');
  if (title && holdsSecret(title)) problems.push('title-secret');
  const ownerName = clip(foldLine(r.ownerName), CLIP_NAME_MAX);
  if (ownerName && holdsSecret(ownerName)) problems.push('name-secret');
  // EVERY clip is public (Chad, 2026-12-12: "remove the selector from public / link only …
  // Any clip that's made is saved to the site"). A request that still asks for link-only (a
  // tab opened before the change) is REFUSED, never quietly published: that person chose
  // "only people with the link", and a public list would show the title and their name.
  if (r.visibility === 'link') problems.push('link-gone');
  if (problems.length) return { ok: false, problems };
  return { ok: true, fields: { title, visibility: 'public', ownerName } };
}

/** The "Clipped by" credit of a clip. */
export interface MakerCredit {
  name: string;
  /** True only when the name is the maker key's own kind:0 profile. */
  verified: boolean;
}

/**
 * Who made a clip (Chad, 2026-12-12: "if they're signed in with Nostr, they can use that to
 * claim it, or just type their name in so they get credit"). The server cannot tell a guest
 * key from an account key, and `ownerName` is whatever the saving browser sent: a guest can
 * type any name. So the credit is VERIFIED only when the clip's own signing key has a kind:0
 * profile with a name, and that profile's name is the one shown (never `ownerName`, which
 * could say "Chad" over a stranger's key). With no such profile, a typed name is shown, with
 * `verified: false`: no link and no ZAP. With neither, no credit. `profile` is what the relays
 * gave for `ownerPubkey`.
 */
export function makerCredit(
  profile: { name?: string; display_name?: string } | null | undefined,
  ownerName: string,
): MakerCredit | null {
  const own = clip(foldLine(profile?.display_name) || foldLine(profile?.name), CLIP_NAME_MAX);
  if (own) return { name: own, verified: true };
  const typed = clip(foldLine(ownerName), CLIP_NAME_MAX);
  return typed ? { name: typed, verified: false } : null;
}

const HEX64 = /^[0-9a-f]{64}$/;
const lnText = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/**
 * Whether the clip page shows ⚡ ZAP for its maker (Chad, 2026-12-12: "if they have a Nostr
 * account on the main site, when someone is playing the clip back, let's go ahead and add a zap
 * button"). All of these, or no button:
 *  - the credit is VERIFIED (`makerCredit`): the maker KEY's own kind:0 names it. A typed name
 *    gets no ZAP, and a guest key has no kind:0 (nothing in this app publishes one for it);
 *  - that kind:0 names a Lightning address (`lud16` or `lud06`). It LIGHTS the button and never
 *    names the payee: the press reads the relays again (docs/money-boosts.md, "A clip maker's
 *    ZAP");
 *  - the viewer is not the maker: neither their account nor the guest key this browser holds.
 *    `guestKnown` false (that key is still being read) shows nothing, so the button does not
 *    flash on the maker's own page.
 * Never lit by a degraded read, unlike the playlist tile: most clips are made with a guest key,
 * so "could not read" would put ZAP beside a typed name.
 */
export function clipZapShown(args: {
  ownerPubkey: string;
  ownerName: string;
  profile: { name?: string; display_name?: string; lud16?: string; lud06?: string } | null | undefined;
  viewerPubkey: string | null | undefined;
  guestPubkey: string | null | undefined;
  guestKnown: boolean;
}): boolean {
  if (!HEX64.test(args.ownerPubkey) || !args.guestKnown) return false;
  if (args.viewerPubkey === args.ownerPubkey || args.guestPubkey === args.ownerPubkey) return false;
  if (!makerCredit(args.profile, args.ownerName)?.verified) return false;
  return lnText(args.profile?.lud16) || lnText(args.profile?.lud06);
}

/** Validates an owner's SAVE: new times and fields, checked against the stored duration. */
export function validateClipPatch(
  raw: unknown,
  durationSec: number | null,
  holdsSecret: (text: string) => boolean,
): { ok: true; patch: ClipPatch } | { ok: false; problems: ClipProblem[] } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const startSec = sec(r.startSec);
  const endSec = sec(r.endSec);
  const problems = clipTimeProblems(startSec, endSec, durationSec);
  const f = validateClipFields(r, holdsSecret);
  if (!f.ok) problems.push(...f.problems);
  if (problems.length || !f.ok) return { ok: false, problems };
  const patch: ClipPatch = { startSec, endSec, ...f.fields };
  if (typeof r.hideName === 'boolean') patch.hideName = r.hideName;
  return { ok: true, patch };
}

/**
 * A clip as a PUBLIC read gives it (every list, `GET /api/clips/<id>`, the `/clip/<id>` page).
 * With "hide my name" on, no name and no owner key: then the page shows no credit, reads no
 * profile, links no npub and shows no ZAP, exactly as for a guest clip with no name (Chad,
 * 2026-12-17). The flag itself is dropped from every public copy, so a reader cannot tell a
 * hidden name from an empty one. Only the owner's own reads (`?mine=1`, the answers to their
 * POST and PUT) and the admin's list keep the key, the name and the flag.
 */
export function publicClip<C extends StoredClip>(c: C): C {
  const { hideName, ...rest } = c;
  return (hideName ? { ...rest, ownerPubkey: '', ownerName: '' } : rest) as C;
}

/** `0:54`, `12:04`, `1:02:03`. */
export function clipTimeLabel(totalSec: number): string {
  const t = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A typed time in seconds: `5:45`, `1:02:03`, or digits alone, read as on a microwave (Chad, 2026-12-29):
 *  the last two are the seconds, so `200` is 2:00 and `14512` is 1:45:12. One or two digits are seconds,
 *  also over 59 (`90` is 1:30). Null for anything else. */
export function parseClipTime(text: string): number | null {
  const colons = text.replace(/^(\d{1,2})(\d\d)$/, '$1:$2').replace(/^(\d{1,4})(\d\d)(\d\d)$/, '$1:$2:$3');
  const m = /^(?:(?:(\d{1,4}):)?(\d{1,5}):)?(\d{1,2})$/.exec(colons);
  if (!m) return null;
  const [h, min, s] = [m[1], m[2], m[3]].map((x) => (x === undefined ? null : Number(x)));
  if (min !== null && s! > 59) return null;
  if (h !== null && (m[2].length > 2 || min! > 59)) return null;
  const sec = (h ?? 0) * 3600 + (min ?? 0) * 60 + s!;
  return sec <= CLIP_TIME_MAX_SEC ? sec : null;
}

/** A clip's times in words, "12:34 to 13:32", as the RSS feed and the note on Nostr say them. */
export function clipRangeLabel(startSec: number, endSec: number): string {
  return `${clipTimeLabel(startSec)} to ${clipTimeLabel(endSec)}`;
}

/**
 * The name a clip shows: its title, else "(Clip) <episode title>". A title is required since
 * 2026-12-16 (`title-empty`); the fallback stays for the rows saved before, which keep "".
 */
export function clipDisplayTitle(c: { title: string; snapshot: Pick<ClipSnapshot, 'episodeTitle'> }): string {
  return clipTitleShows(c.title) ? c.title : `(Clip) ${c.snapshot.episodeTitle}`;
}

/** One clip as the public RSS feed lists it (`buildClipsFeedXml`, lib/community/feed-doc.ts). */
export interface ClipFeedEntry {
  id: string;
  title: string;
  /** Plain text: the episode, the show, the times and the maker. */
  description: string;
  makerName: string;
  makerNpub: string;
  feedGuid: string;
  itemGuid: string;
  feedUrl?: string;
  episodeTitle: string;
  showTitle: string;
  art?: string;
  /** The episode's own file at the clip's range, as a W3C media fragment. Never a cut file. */
  audioUrl: string;
  audioType: string;
  startSec: number;
  durationSec: number;
  createdAt: string;
}

/** The MIME type an `<enclosure>` must carry. The store keeps no type, so it is read off the
 *  file name; a tracker prefix keeps the name, and no known ending is MP3, as most are. */
function audioTypeOf(url: string): string {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (/\.(m4a|m4b|aac)$/.test(path)) return 'audio/mp4';
  if (/\.(ogg|oga|opus)$/.test(path)) return 'audio/ogg';
  if (/\.(mp4|m4v)$/.test(path)) return 'video/mp4';
  return 'audio/mpeg';
}

/** The file that the clip's times belong to: the video of a video clip, else the enclosure.
 *  The two can be different cuts. */
const clipFile = (c: Pick<StoredClip, 'enclosureUrl' | 'snapshot'>): string => c.snapshot.video?.url ?? c.enclosureUrl;

/** The episode file at the clip's range (`#t=<start>,<end>`). A player that does not know the
 *  fragment plays the whole episode; a server never receives it. */
export function clipAudioUrl(c: Pick<StoredClip, 'enclosureUrl' | 'startSec' | 'endSec' | 'snapshot'>): string {
  return `${clipFile(c).split('#')[0]}#t=${c.startSec},${c.endSec}`;
}

/**
 * Text that stays text in a reader that takes it for HTML, as RSS apps take `<description>`, and
 * in one that decodes it twice. The XML escape alone does not do that: a maker named
 * `Chad <a href=…>free sats</a><!--` put a live link in the item, and the open comment hid
 * the text after it. Both brackets become ‹ ›, and an `&` that starts an
 * escape of one gets a space; any other `&` stays. First out: U+FFFE, U+FFFF and half of a
 * surrogate pair, which `escapeXml` deletes later (`&\uFFFElt;` would close up into an escape), and the marks that
 * turn the direction of text, which print the words after a name backwards.
 */
const inertText = (s: string): string =>
  s.replace(/[\uFFFE\uFFFF\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uD800-\uDFFF]/gu, '').replace(/</g, '‹').replace(/>/g, '›').replace(/&(?=#|lt|gt|amp)/gi, '& ');

/**
 * A clip as the feed lists it. Takes the PUBLIC copy only (`publicClip`), so a "hide my name"
 * clip arrives with no name and no key and its entry has neither. `npubOf` is handed in, for
 * this file's import-free rule.
 *
 * THE NAME IS WHAT THE SAVING BROWSER SENT (`makerCredit`): the server cannot tell a guest from
 * an account, so the maker's npub, the key that signed the save, goes beside it for a reader
 * that wants to check. The words do not say that the name is only typed (Chad, 2026-12-19).
 */
export function clipFeedEntry(c: StoredClip, npubOf: (pubkey: string) => string): ClipFeedEntry {
  const s = c.snapshot;
  const makerName = inertText(clip(foldLine(c.ownerName), CLIP_NAME_MAX));
  const from = inertText(s.showTitle ? `From "${s.episodeTitle}", ${s.showTitle}` : `From "${s.episodeTitle}"`);
  const times = clipRangeLabel(c.startSec, c.endSec);
  const entry: ClipFeedEntry = {
    id: c.id,
    title: inertText(clipDisplayTitle(c)),
    description: `${from}, ${times}.${makerName ? ` Clipped by ${makerName}.` : ''}`,
    makerName,
    makerNpub: HEX64.test(c.ownerPubkey) ? npubOf(c.ownerPubkey) : '',
    feedGuid: c.feedGuid,
    itemGuid: c.itemGuid,
    episodeTitle: s.episodeTitle,
    showTitle: s.showTitle,
    audioUrl: clipAudioUrl(c),
    audioType: s.video ? /^video\/[\w.+-]+/i.exec(s.video.type ?? '')?.[0] ?? 'video/mp4' : audioTypeOf(c.enclosureUrl),
    startSec: c.startSec,
    durationSec: Math.round((c.endSec - c.startSec) * 100) / 100,
    createdAt: c.createdAt,
  };
  if (s.feedUrl) entry.feedUrl = s.feedUrl;
  const art = s.episodeArt ?? s.showArt;
  if (art) entry.art = art;
  return entry;
}

/** The one line a problem shows in the sheet. */
export function clipProblemLine(p: ClipProblem): string {
  switch (p) {
    case 'start': return 'The start must be a time in the episode.';
    case 'end': return 'The end must come after the start.';
    case 'too-short': return `A clip is at least ${CLIP_MIN_SEC} second long.`;
    case 'too-long': return `A clip is at most ${CLIP_MAX_SEC / 60} minutes long.`;
    case 'past-end': return 'The end is past the end of the episode.';
    case 'title-empty': return 'Give the clip a title.';
    case 'title-long': return `The title is at most ${CLIP_TITLE_MAX} characters.`;
    case 'title-secret': return 'The title looks like a secret key. Remove it: a clip is public.';
    case 'name-secret': return 'The name looks like a secret key. Remove it: a clip is public.';
    case 'link-gone': return 'Clips are always public now. Reload the page, then save again.';
    case 'feed-guid':
    case 'item-guid':
    case 'enclosure':
    case 'snapshot':
      return 'This episode cannot be clipped.';
    case 'episode':
      return 'Podcast Index does not list this episode yet, so it cannot be clipped.';
  }
}

/** Lower-case base-36 id from random bytes (rejection sampling keeps it uniform). */
export function clipIdFrom(bytes: Uint8Array): string | null {
  const abc = '0123456789abcdefghijklmnopqrstuvwxyz';
  let out = '';
  for (const b of bytes) {
    if (b >= 252) continue; // 252 = 7 * 36: keeps every letter equally likely
    out += abc[b % 36];
    if (out.length === CLIP_ID_LEN) return out;
  }
  return null;
}

/** A transcript cue as the clip rules read it (structurally `TranscriptCue`). */
export interface ClipCue {
  startTime: number;
  endTime?: number;
  text: string;
}

/** Where cue `i` ends: its own end, else the next cue's start, else 5 s on. */
export function cueEnd(cues: readonly ClipCue[], i: number): number {
  return cues[i].endTime ?? cues[i + 1]?.startTime ?? cues[i].startTime + 5;
}

/**
 * The transcript LINES of [startSec, endSec): every cue that overlaps it, whole and in
 * order. A cue with no end runs to the next cue's start (measured in the FULL list), so a
 * cue that began before the clip and runs into it is in. Never capped and never cut: the
 * clip page shows them as lines that follow playback (Chad, 2026-12-17: "can it follow the
 * transcript when it plays?"), and a 2,000-character cut ended a fast talker's 186 s clip
 * mid-word. `CLIP_TRANSCRIPT_MAX` caps only a STORED snapshot excerpt (`coerceSnapshot`).
 */
export function cuesOfRange<C extends ClipCue>(cues: readonly C[] | null | undefined, startSec: number, endSec: number): C[] {
  if (!cues?.length) return [];
  const out: C[] = [];
  for (let i = 0; i < cues.length; i++) {
    if (cueEnd(cues, i) > startSec && cues[i].startTime < endSec) out.push(cues[i]);
  }
  return out;
}

/** A transcript with no times is one cue at 0 with no end (`parseTranscript`). */
export const untimed = (cues: readonly ClipCue[]): boolean => cues.length === 1 && cues[0].startTime === 0 && cues[0].endTime == null;

/**
 * The same lines for a video of the clip, one at a time and in seconds from its start: `said` is
 * where the words of a line end, and it stays until `to`. A short pause keeps the line, because a
 * change for half a second is only a flicker. A file with no times (`untimed`) has nothing to follow.
 * CAPPED, because each frame of the video reads them: people say 5 words in a second, a hostile feed any number.
 */
export function clipSpoken(cues: readonly ClipCue[] | null | undefined, startSec: number, endSec: number): { from: number; said: number; to: number; text: string }[] {
  if (!cues || untimed(cues)) return [];
  const all: { from: number; end: number; text: string }[] = [];
  for (let i = 0; i < cues.length && all.length < 1000; i += 1) {
    const end = cueEnd(cues, i);
    if (end > startSec && cues[i].startTime < endSec) all.push({ from: cues[i].startTime - startSec, end: end - startSec, text: cues[i].text.slice(0, 2000) });
  }
  all.sort((a, b) => a.from - b.from);
  return all.map(({ from, end, text }, i) => {
    const next = all[i + 1]?.from ?? endSec - startSec;
    return { from, said: Math.min(end, next), to: next - end < 3 ? next : end, text };
  });
}
