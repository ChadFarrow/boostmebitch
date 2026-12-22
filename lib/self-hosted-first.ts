// One album, two copies: which one does a list show?
//
// Chad, 2026-12-21: "if we find two copies of something we show the self hosted one over
// Wavlake". StableKraft has the same rule (stablekraft-app PR #380,
// `lib/catalog/self-hosted-first.ts`); this is that rule on Podcast Index rows.
//
// Same album = the same artist and the same title (case and outer spaces do not matter). A
// title that is equal only without "(Single)", "EP" and punctuation counts too, but only
// with the same number of songs and half of the song titles in common: the single "X" of an
// album "X" is a release of its own.
//
// The self-hosted copy takes the place only when it is CONFIRMED (the artist and the place
// of the feed are in lib/self-hosted-artists.ts, and on a shared host the payees too) and
// USABLE: songs with audio, a value block that can be paid, not fewer songs than on Wavlake.
// A confirmed copy that is not usable waits out of the list, and Wavlake's is shown. A pair
// that nobody confirmed, and a pair with a feed that could not be read, stay two rows.
//
// Hidden means "not in a list". A direct link, a favorite, a playlist, a boost and a Nostr
// reference to the hidden copy never ask this rule, and pay that copy's own splits.
//
// The song count and the value block are not in a search result, so `copyCandidates` names
// the few feeds that must be read (lib/one-copy.ts reads them): none for almost every list.
//
// IMPORT-FREE, not even `import type`: `npm run check:twocopies` loads this file under
// plain Node (`scripts/import-free.mjs`). So the artists come in as an argument.

/** What the rule reads of a list's row: Podcast Index's record, in our `Podcast` spelling. */
export interface ListedAlbum {
  id: number;
  title: string;
  author?: string;
  url?: string;
  medium?: string;
}

/** `SelfHostedArtist`, written out, because this file may not import. */
interface ConfirmedArtist {
  artist: string;
  from: string;
  pays?: readonly string[];
}

export interface CopyPayee {
  address: string;
  type: string;
  split: number;
}

/** What one feed says about itself, as the parsers of lib/pi.ts read it. */
export interface CopyFeed {
  /** The channel's value block. */
  channel: readonly CopyPayee[] | null;
  /** Each item, with its OWN value block. */
  songs: readonly { title: string; audioUrl: string; value: readonly CopyPayee[] | null }[];
  /** A `<podcast:valueTimeSplit>` stands anywhere in the feed. */
  timeSplits: boolean;
  /** The feed itself could not be read; the songs are Podcast Index's. */
  gone?: boolean;
}

/** The part of a feed that the rule compares: small, so it can be saved. */
export interface CopyFacts {
  /** Unix ms of the read. */
  at: number;
  /** The title of each song with audio. */
  songs: string[];
  /** The channel's block, or every song's own, names somebody who can be paid. */
  payable: boolean;
  /** Each different value block of the feed: a boost can pay a song's own one. */
  blocks: CopyPayee[][];
  timeSplits: boolean;
  /** `CopyFeed.gone`: this copy can give way, and never hides one that has songs. */
  gone: boolean;
}

/** A feed with more songs, or more different blocks, than this is not compared. No album is near it. */
const SONGS_MAX = 500;
const BLOCKS_MAX = 50;
const TITLE_MAX = 200;
const PAYEE_MAX = 200;

/** Facts older than this are not used: the host may be gone, and the album with it. */
export const COPY_FACTS_KEEP_MS = 24 * 60 * 60_000;
/** Feeds whose facts are kept, the newest reads first. The 13 artists have about 90 in pairs. */
export const COPY_FACTS_MAX = 300;

const nameKey = (s: string | undefined) => (s || '').toLowerCase().trim();
/** An album without an artist counts under its title, as in StableKraft. */
const artistKey = (r: ListedAlbum) => nameKey(r.author || r.title);

/** The title without punctuation and without the words "single" and "EP"; '' when nothing is left. */
function looseTitle(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/['’‘`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(?:single|ep)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isWavlakeUrl(url: string | undefined): boolean {
  if (!url || !URL.canParse(url)) return false;
  return /^(?:.+\.)?wavlake\.com$/.test(new URL(url).hostname);
}

/** The entry that names this artist at this place, whoever the feed pays. */
function entryFor(r: ListedAlbum, artists: readonly ConfirmedArtist[]): ConfirmedArtist | undefined {
  const key = artistKey(r);
  const named = artists.filter((a) => nameKey(a.artist) === key);
  if (!named.length || !r.url || !URL.canParse(r.url)) return undefined;
  const { href, pathname } = new URL(r.url); // `..` and an upper-case host are resolved here.
  if (/%(?:2f|5c)/i.test(pathname)) return undefined; // An encoded slash is not.
  return named.find((a) => href.startsWith(a.from));
}

/** Wavlake's and the confirmed artists' music rows, by artist. */
function groups(rows: readonly ListedAlbum[], artists: readonly ConfirmedArtist[]) {
  const names = new Set(artists.map((a) => nameKey(a.artist)));
  const out = new Map<string, { wavlake: ListedAlbum[]; other: { row: ListedAlbum; entry: ConfirmedArtist }[] }>();
  for (const row of rows) {
    const key = artistKey(row);
    if (!names.has(key) || !nameKey(row.title) || row.medium?.toLowerCase() !== 'music') continue;
    const group = out.get(key) ?? { wavlake: [], other: [] };
    if (isWavlakeUrl(row.url)) group.wavlake.push(row);
    else {
      const entry = entryFor(row, artists);
      if (entry) group.other.push({ row, entry });
    }
    out.set(key, group);
  }
  return [...out.values()].filter((g) => g.wavlake.length && g.other.length);
}

const likeTitles = (a: ListedAlbum, b: ListedAlbum) =>
  nameKey(a.title) === nameKey(b.title) || (looseTitle(a.title) !== '' && looseTitle(a.title) === looseTitle(b.title));

/** The rows whose feeds decide something in this list. Empty for a list with no pair of a listed artist. */
export function copyCandidates<T extends ListedAlbum>(rows: readonly T[], artists: readonly ConfirmedArtist[]): T[] {
  const out = new Set<ListedAlbum>();
  for (const { wavlake, other } of groups(rows, artists)) {
    for (const w of wavlake) {
      for (const { row } of other) if (likeTitles(w, row)) out.add(w).add(row);
    }
  }
  return [...out] as T[];
}

/** Nodes that closed all their channels: a keysend to one finds no route. Read on 2026-12-21. */
const CLOSED_NODES = new Set([
  '030a58b8653d32b99200a2334cfe913e51dc7d155aa0116c176657a4f1722677a3', // getalby.com, since 2026-06
  '036057de949c308f3f0116a3b993d4cf3de35dc312f11c961ac4f81ac78512fd7e', // WavlakeA, Wavlake's first node
]);

const weight = (p: CopyPayee) => (Number.isFinite(p.split) && p.split > 0 ? p.split : 0);
const canBePaid = (block: readonly CopyPayee[] | null) =>
  !!block?.some((p) => weight(p) > 0 && p.address.trim() !== '' && !CLOSED_NODES.has(p.address.trim().toLowerCase()));

/** The facts of one feed, or `null` when it is too large to be an album. */
export function copyFacts(feed: CopyFeed, at: number): CopyFacts | null {
  if (feed.songs.length > SONGS_MAX) return null;
  const songs = new Map<string, CopyFeed['songs'][number]>();
  for (const s of feed.songs) if (s.audioUrl) songs.set(JSON.stringify([s.audioUrl, s.title]), s);
  const list = [...songs.values()];
  const blocks = new Map<string, CopyPayee[]>();
  for (const block of [feed.channel, ...feed.songs.map((s) => s.value)]) {
    if (!block?.length) continue;
    const rows = block.map(({ address, type, split }) => ({ address, type, split }));
    blocks.set(JSON.stringify(rows), rows);
  }
  if (blocks.size > BLOCKS_MAX) return null;
  // The facts are kept, so nothing in them may be of any length.
  const tooLarge = (b: CopyPayee[]) => b.length > BLOCKS_MAX || b.some((p) => p.address.length + p.type.length > PAYEE_MAX);
  if ([...blocks.values()].some(tooLarge)) return null;
  return {
    at,
    songs: list.map((s) => s.title.slice(0, TITLE_MAX)),
    payable: canBePaid(feed.channel) || (list.length > 0 && list.every((s) => canBePaid(s.value))),
    blocks: [...blocks.values()],
    timeSplits: feed.timeSplits,
    gone: feed.gone === true,
  };
}

/** Is every row of the block a listed Lightning Address, with more than half for the artist? */
function paysOnly(block: readonly CopyPayee[], pays: readonly string[]): boolean {
  let total = 0;
  let toArtist = 0;
  for (const p of block) {
    const address = p.address.trim().toLowerCase();
    if (p.type !== 'lnaddress' || !pays.includes(address)) return false;
    total += weight(p);
    if (address === pays[0]) toArtist += weight(p);
  }
  return toArtist * 2 > total;
}

/** On a shared host the payees name the artist. A time split pays a feed that this does not read. */
const isConfirmed = (f: CopyFacts, entry: ConfirmedArtist) =>
  !entry.pays || (!f.timeSplits && f.blocks.length > 0 && f.blocks.every((b) => paysOnly(b, entry.pays!)));

interface Copy {
  row: ListedAlbum;
  songCount: number;
  songKeys: Set<string>;
  usable: boolean;
  gone: boolean;
}

function toCopy(row: ListedAlbum, facts: CopyFacts): Copy {
  // On a live album one copy can write "Sala (Live)" and the other "Sala": the album title says it already.
  const live = /\blive\b/.test(looseTitle(row.title));
  const key = (title: string) => (live ? looseTitle(title).replace(/\s*\blive\b/g, '').trim() : looseTitle(title));
  return {
    row,
    songCount: facts.songs.length,
    songKeys: new Set(facts.songs.map(key).filter(Boolean)),
    usable: facts.songs.length > 0 && facts.payable,
    gone: facts.gone,
  };
}

/** Most songs first; the id breaks a tie, so the answer never depends on the order of the rows. */
const mostSongsFirst = (a: Copy, b: Copy) => b.songCount - a.songCount || a.row.id - b.row.id;

function sameSongs(a: Copy, b: Copy): boolean {
  if (a.songCount === 0 || a.songCount !== b.songCount) return false;
  const shared = [...a.songKeys].filter((k) => b.songKeys.has(k)).length;
  return shared > 0 && shared * 2 >= a.songKeys.size;
}

const sameAlbum = (a: Copy, b: Copy) =>
  likeTitles(a.row, b.row) && (nameKey(a.row.title) === nameKey(b.row.title) || sameSongs(a, b));

/** Podcast Index numbers its feeds in the order it adds them. A row it does not hold (below 0) has no age. */
const isOlder = (a: Copy, b: Copy) => a.row.id > 0 && b.row.id > 0 && a.row.id < b.row.id;

/** Hidden copy's id -> the id of the copy that is shown in its place. `facts` is by feed URL. */
export function supersededCopies(
  rows: readonly ListedAlbum[],
  facts: ReadonlyMap<string, CopyFacts | null>,
  artists: readonly ConfirmedArtist[],
): Map<number, number> {
  const hidden = new Map<number, number>();
  const read = (row: ListedAlbum) => (row.url ? facts.get(row.url) ?? null : null);
  for (const { wavlake, other } of groups(rows, artists)) {
    const confirmed = other.flatMap(({ row, entry }) => {
      const f = read(row);
      return f && isConfirmed(f, entry) ? [toCopy(row, f)] : [];
    });
    const theirs = wavlake.flatMap((row) => {
      const f = read(row);
      return f ? [toCopy(row, f)] : [];
    });
    for (const w of theirs.sort(mostSongsFirst)) {
      const copies = confirmed.filter((s) => sameAlbum(w, s)).sort(mostSongsFirst);
      const shown = copies.find((s) => s.usable && s.songCount >= w.songCount);
      if (shown) {
        hidden.set(w.row.id, shown.row.id);
      } else if (w.songCount > 0) {
        for (const s of copies) {
          // Nothing confirms the Wavlake side, so one that came later hides nothing: anyone could
          // publish it. Nor does one whose feed is gone hide a copy with songs. Both rows stay.
          if (!hidden.has(s.row.id) && isOlder(w, s) && !(w.gone && s.songCount > 0)) hidden.set(s.row.id, w.row.id);
        }
      }
    }
  }
  return hidden;
}

/**
 * The list with one row per album. The shown copy takes the better of the two places, so a
 * cut to N rows after this cannot drop the album. A hidden copy goes only when the shown one
 * is in the same list. The very same array when nothing is hidden.
 */
export function oneRowPerAlbum<T extends { id: number }>(rows: readonly T[], hidden: ReadonlyMap<number, number>): readonly T[] {
  if (!hidden.size) return rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Set<T>();
  for (const row of rows) {
    let shown = row;
    // A copy that is shown for one can itself be hidden for another; it never goes in a circle.
    for (let i = 0; i < hidden.size; i++) {
      const next = byId.get(hidden.get(shown.id) ?? NaN);
      if (!next) break;
      shown = next;
    }
    out.add(shown);
  }
  return [...out];
}

// ── The saved copy of the facts (lib/one-copy.ts holds the store) ────────────

const isPayee = (v: unknown): v is CopyPayee => {
  const p = v as CopyPayee | null;
  return !!p && typeof p === 'object' && typeof p.address === 'string' && typeof p.type === 'string' && typeof p.split === 'number';
};

function isFacts(v: unknown, now: number): v is CopyFacts {
  const f = v as CopyFacts | null;
  return !!f && typeof f === 'object'
    && typeof f.at === 'number' && f.at <= now + 60_000 && now - f.at < COPY_FACTS_KEEP_MS
    && Array.isArray(f.songs) && f.songs.every((s) => typeof s === 'string')
    && typeof f.payable === 'boolean' && typeof f.timeSplits === 'boolean' && typeof f.gone === 'boolean'
    && Array.isArray(f.blocks) && f.blocks.every((b) => Array.isArray(b) && b.every(isPayee));
}

/** A stored value -> the facts by feed URL. An entry this code did not write whole is dropped: it is read again. */
export function parseCopyFacts(raw: unknown, now: number): Record<string, CopyFacts> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, CopyFacts] => isFacts(e[1], now)));
}

/** Several copies of the facts as one: the newest read of each feed, none too old, at most `COPY_FACTS_MAX`. */
export function keepCopyFacts(all: readonly Readonly<Record<string, CopyFacts>>[], now: number): Record<string, CopyFacts> {
  const best = new Map<string, CopyFacts>();
  for (const [url, f] of all.flatMap((r) => Object.entries(r))) {
    if (now - f.at < COPY_FACTS_KEEP_MS && f.at > (best.get(url)?.at ?? 0)) best.set(url, f);
  }
  return Object.fromEntries([...best].sort((a, b) => b[1].at - a[1].at).slice(0, COPY_FACTS_MAX));
}
