// Which search rows the DEMU search type keeps — the self-hosted half of the
// rule. The lane in `app/api/search/route.ts` applies the music half.
//
// IMPORT-FREE, not even `import type`: `npm run check:demu` loads this file
// under plain Node (`scripts/import-free.mjs`). That is why the closed-host
// test arrives as a PARAMETER rather than an import: `lib/moved-feeds.ts` stays
// the one list of closed hosts, and every caller passes its `closedService`.
//
// **What DeMu means here (Chad, 2026-11-15):** "anything that's self-hosted …
// on a user's own website or fountain.fm also counts … RSS Blue did until they
// went away, and PodHome would also count. Basically anything that's not
// Wavlake." And: "anything with a generator tag of Wavlake isn't on this list.
// So if it's a Wavlake generator tag, but it's hosted somewhere else, then that
// still gets removed."
//
// **Narrowed on 2026-12-01 (Chad):** "Fountain, wavlake, podhome and epoch
// always get removed" — no exception, also for a feed Homegrown Hits plays
// (`demuPlatformOf`). Podhome and Epoch Radio are hosting platforms, not a
// user's own site; Epoch Radio's feeds carry no generator, so its HOST finds them.
// Epoch has two hosts: epochradio.com, and since about 2026-12 feeds.epochmusic.xyz
// (epochradio.com/feed/… answers 301 there; Chad, 2026-12-12, saw two of the new
// address's feeds on /demu: "if music comes through and it doesn't have a
// generator tag, I guess we look up the URL where it's hosted").
//
// **Why the generator and never the host (for Wavlake).** Measured against Podcast Index's
// 8,671 music feeds: every feed on wavlake.com carries the Wavlake generator,
// and 5 Wavlake QA feeds carry it on a `run.app` host. A host test keeps those
// five. LNBeats, the site this copies, tested `!generator.includes('Wavlake')`
// (`thebells1111/lnbeats`, `src/components/Discover/Discover.svelte`); this
// test is the same, made case-insensitive.
//
// **Why a closed host is not DeMu.** RSS Blue closed in 2026 and answers 410
// for every feed, while Podcast Index still serves those records as healthy. A
// listener who finds one cannot play it or request it, and an artist who moved
// shows under the new feed. `closedService` already knows this (see
// `lib/moved-feeds.ts`).
//
// Design: docs/superpowers/specs/2026-11-15-demu-search-design.md.

/** The two fields of a Podcast Index feed record the rule reads. */
export interface DemuRow {
  /**
   * The feed's `<generator>`. BLANK passes: Podcast Index sends `""` for a feed
   * without one, and 190 DeMu feeds have none. ABSENT fails: PI always sends
   * the key and `buildPodcast` keeps it, so a row without it was built by
   * something that dropped the field, and passing it would call every Wavlake
   * album DeMu.
   */
  generator?: string;
  /** The feed URL. */
  url?: string;
}

/**
 * A feed Fountain made or hosts: generator Fountain, or a feed on fountain.fm.
 * Not DeMu since 2026-11-16 — Chad dropped Fountain from /demu ("Can we also hide
 * fountain hosted feeds?") and then from this search type ("Fountain needs removed
 * there too"). The host half is exact: `notfountain.fm.example.com` is not Fountain.
 */
export function isFountainFeed(row: DemuRow): boolean {
  return /^fountain\b/i.test((row.generator ?? '').trim()) || onHost(row.url, 'fountain.fm');
}

/** The feed address's host is `domain` or a subdomain of it — never a substring: `notpodhome.fm` and `podhome.fm.example.com` are not podhome.fm. */
function onHost(url: string | undefined, domain: string): boolean {
  let host = '';
  try {
    host = new URL(url ?? '').hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === domain || host.endsWith('.' + domain);
}

/** A platform whose feeds are never DeMu, whatever plays them (Chad, 2026-12-01). */
export type DemuPlatform = 'Wavlake' | 'Fountain' | 'Podhome' | 'Epoch Radio';

/**
 * The generator mark (`DemuAlbum.genMark`). `demuGenMark` in lib/demu-generators.ts
 * returns it; the type lives here because this file may not import (see the top).
 */
export type DemuGenMark = 'tool' | 'platform' | 'check';

/**
 * The platform that made or hosts a feed, when it is one Chad keeps off DeMu —
 * "Fountain, wavlake, podhome and epoch always get removed" (2026-12-01) — or
 * `null`. Each test is the one that finds that platform's feeds:
 *
 * - **Wavlake:** "wavlake" anywhere in the generator, never the host (above).
 * - **Fountain:** `isFountainFeed`, generator or host.
 * - **Podhome:** generator "Podhome …" (all 25 of PI's serve.podhome.fm music
 *   feeds say `Podhome (https://www.podhome.fm)`, 2026-12-01), or a feed on
 *   podhome.fm under any generator.
 * - **Epoch Radio:** a feed on epochradio.com or epochmusic.xyz (`isEpochRadioFeed`).
 *   HOST ONLY: its 131 feeds carry no generator (PI sends `""`), so no name can find
 *   them. epochmusic.xyz is the same platform at its new address:
 *   `epochradio.com/feed/abi-muir-anxious-in-a-good-way` answers 301 to
 *   `feeds.epochmusic.xyz/abi-muir.xml` (2026-12-12), and the feeds there carry no
 *   generator either (`julie-costello.xml`, `ainsleycostello.xml`, `abi-muir.xml`).
 */
export function demuPlatformOf(row: DemuRow): DemuPlatform | null {
  const g = (row.generator ?? '').trim();
  if (/wavlake/i.test(g)) return 'Wavlake';
  if (isFountainFeed(row)) return 'Fountain';
  if (/^podhome\b/i.test(g) || onHost(row.url, 'podhome.fm')) return 'Podhome';
  if (isEpochRadioFeed(row.url)) return 'Epoch Radio';
  return null;
}

/**
 * Whether one feed record is self-hosted by Chad's rule: not made or hosted by
 * Wavlake, Fountain, Podhome or Epoch Radio (`demuPlatformOf`), and not on a
 * closed host. A row with no `generator` field at all FAILS CLOSED (see
 * `DemuRow.generator`).
 *
 * This does NOT test the medium. The DEMU lane runs the music lanes, and
 * `matchesSearchType(p, 'demu')` applies the music test to byterm's rows.
 */
export function isDemuFeed(
  row: DemuRow,
  closedService: (url: string) => string | null,
): boolean {
  if (typeof row.generator !== 'string') return false;
  if (demuPlatformOf(row)) return false;
  return closedService(row.url ?? '') === null;
}

// ─── The /demu list ──────────────────────────────────────────────────────────
//
// Design: docs/superpowers/specs/2026-11-15-demu-page-design.md. The server
// builds the roster with `demuRosterRows`; the page sorts, groups, ages and
// filters it with the rest. All pure, all pinned by `check:demu`, which runs in
// New York time on purpose: every date here is the VIEWER'S local date, and a
// function that reads UTC fields puts a Sunday-evening track in next week.

/** One row of the /demu list — exactly what a row, the ♥ and `selectPodcast` need. */
export interface DemuAlbum {
  id: number;
  podcastGuid?: string;
  title: string;
  author?: string;
  image?: string;
  artwork?: string;
  url?: string;
  /**
   * Always `'music'`: the roster asks PI for that medium. REQUIRED, because
   * `<FavHeart>` writes `declaredMedium(podcast)` into the shared kind:10333
   * favorites event — a row without it saves a favorite with no medium,
   * publicly, with no undo.
   */
  medium: 'music';
  /** Unix seconds of the feed's newest track (PI's `newestItemPubdate`). */
  newestItemPubdate?: number;
  episodeCount?: number;
  /**
   * Unix seconds: when the album, or its newest track, was first SEEN, whatever date the
   * artist wrote on it (`demuNewness`, lib/demu-new.ts). Absent when it is not known.
   */
  seenAt?: number;
  /** How many tracks came at `seenAt`; absent when the whole album is new. */
  newTracks?: number;
  /**
   * What the feed's `generator` says about who made it (`demuGenMark`,
   * lib/demu-generators.ts): `tool` — a DeMu tool on Chad's list, proof the feed is
   * self-made; `platform` — a hosting platform; `check` — no tag, or one not on a
   * list yet. A MARK ONLY: it hides nothing and shows nothing by itself (Chad,
   * 2026-12-01). Optional because a cached answer from before the field has none.
   */
  genMark?: DemuGenMark;
  /**
   * NEVER SET since 2026-12-01: Chad's rule is now "no valueblock and it gets
   * removed", with no exception for Homegrown Hits or MSP, so no album without a
   * value block reaches the page. Before, a played or MSP feed was shown without
   * one and the page stamped it `NO VALUE BLOCK`; the field and that stamp stay
   * only until a UI change removes them both (`components/` is UI-batch work).
   */
  valueMissing?: true;
  /**
   * The app that made the feed, from its `generator`, or the Epoch Radio host
   * (`demuAppOf`): the page puts
   * that app's logo in the cover's top-left corner, LNBeats' idea — "just for at a
   * glance" (Chad, 2026-11-16). Optional only because a cached answer from before
   * the field existed has none; the page then draws no badge.
   */
  app?: DemuApp;
}

/** Every app with a badge; `self` is anything else (a house, drawn inline). */
export type DemuApp =
  | 'wavlake' | 'fountain' | 'msp' | 'mspclassic' | 'sovereign' | 'podhome' | 'epoch'
  | 'sunami' | 'musicindex' | 'demutemplate'
  | 'castopod' | 'powerpress' | 'indiesats' | 'peertube'
  | 'self';

/**
 * The apps drawn with NO picture of their own: the cover wears the yellow emu. Only
 * `self`, a custom generator or none (Chad, 2026-12-02: "if it's a custom generator,
 * maybe we just use the yellow emu. Some of the custom ones, the logos are kind of hard
 * to know what they even are."): no site icon on a cover any more. Every
 * tool we name has a logo (the DeMu template's is the avatar of its GitHub org,
 * github.com/de-mu, the DeMu emu in headphones). `check:demu` skips the picture test
 * for these and fails when one has a picture, which the page would never draw.
 */
export const DEMU_HOUSE_APPS: readonly DemuApp[] = ['self'];

/**
 * The apps whose picture has dark parts and so sits on a light circle, not an ink one
 * (Podhome's black bars, the DeMu template's dark grey emu): on a dark cover or page
 * an ink circle would swallow it.
 */
export const DEMU_LIGHT_BADGE_APPS: readonly DemuApp[] = ['podhome', 'demutemplate'];

/**
 * The badge words, for the tooltip and the screen reader. The pictures are
 * `public/demu-apps/<app>.png` (96 px), taken from each app's own site — see the
 * DeMu page section of docs/ui.md for where each came from. `check:demu` fails
 * when an app here has no picture.
 */
export const DEMU_APPS: Record<DemuApp, { label: string }> = {
  // Only the New music page shows it: /demu drops every Wavlake feed (`demuPlatformOf`).
  wavlake: { label: 'Wavlake' },
  fountain: { label: 'Fountain' },
  // Two Music Side Projects, two badges (Chad, 2026-12-07): `msp` is Chad's MSP 2.0,
  // `mspclassic` the original tool of Steven Bell (`isMspClassicGenerator`).
  msp: { label: 'Music Side Project 2.0' },
  mspclassic: { label: 'Music Side Project (classic)' },
  sovereign: { label: 'Sovereign Feeds' },
  podhome: { label: 'Podhome' },
  epoch: { label: 'Epoch Radio' },
  sunami: { label: 'Sunami' },
  musicindex: { label: 'Music Index Studio' },
  demutemplate: { label: 'DeMu template' },
  castopod: { label: 'Castopod' },
  powerpress: { label: 'PowerPress' },
  indiesats: { label: 'IndieSats' },
  peertube: { label: 'PeerTube' },
  self: { label: 'Self-hosted' },
};

/** "Made by MSP": "MSP" as a word, or "Music Side Project" — both spellings on the wire. */
export function isMspGenerator(generator: string | undefined): boolean {
  return /\bmsp\b|music side project/i.test(generator ?? '');
}

/**
 * Made by the CLASSIC Music Side Project Studio, Steven Bell's tool, before Chad's MSP
 * 2.0 took the name over on 2025-12-31 (Chad, 2026-12-07: "for the MSP logo, like stuff
 * that was done before I took over, I want to make sure it has the original logo. So if
 * anyone goes on the DeMu page and scrolls back, say, a year, it will have Stephen B's
 * logo"). The classic tool wrote ONE fixed text, `Music Side Project Studio`
 * (`createChannel.js` and `blankFeed.json` in github.com/thebells1111/msp-studio), and it
 * no longer changes. MSP 2.0 writes `MSP 2.0 - Music Side Project Studio` and may write
 * something else one day, so ONLY the classic text is classic and every other MSP
 * spelling keeps MSP 2.0's badge. The tag is the only proof there is: until 2026-01-18
 * (MSP-2.0 e3d557b) MSP 2.0 kept the tag of a feed it imported, so a few classic tags
 * may come from an MSP 2.0 save of that time; since then a save writes the 2.0 tag.
 */
export function isMspClassicGenerator(generator: string | undefined): boolean {
  return (generator ?? '').trim().toLowerCase() === 'music side project studio';
}

/**
 * Epoch's feed hosts: its old address and, since about 2026-12, its new one
 * (`epochradio.com/feed/…` answers 301 to `feeds.epochmusic.xyz/…`).
 */
const EPOCH_HOSTS: readonly string[] = ['epochradio.com', 'epochmusic.xyz'];

/** A feed on an Epoch host (`EPOCH_HOSTS`): the host or a subdomain of it, never a substring. */
export function isEpochRadioFeed(url: string | undefined): boolean {
  return EPOCH_HOSTS.some((domain) => onHost(url, domain));
}

/**
 * The badge of a feed with NO generator, read from the host where a tool keeps the
 * feeds it makes (Chad, 2026-12-12: "if music comes through and it doesn't have a
 * generator tag, I guess we look up the URL where it's hosted"). A generator, when
 * there is one, always wins: this is read only for a blank one. Only a host that
 * ONE tool owns and that we checked is here. Never a hosting company (JustCast,
 * Blubrry, FeedBurner, Podcast Index: Chad, 2026-12-01, they show the emu), and
 * never shared storage.
 *
 * - **indiesats.com** — IndieSats makes a feed from a Nostr key and serves it at
 *   `indiesats.com/api/feed?npub=…`. On 2026-12-12 PI held a blank generator for
 *   7942467 while the live feed said `<generator>IndieSats</generator>`.
 *
 * Epoch is not here: `isEpochRadioFeed` wins over every generator (see `demuAppOf`).
 */
const DEMU_HOST_APPS: readonly { domain: string; app: DemuApp }[] = [
  { domain: 'indiesats.com', app: 'indiesats' },
];

/**
 * Which badge a feed gets. A TOOL is matched by its `generator` NAME first:
 * Sovereign Feeds writes feeds that live on the artists' own sites, so a host
 * cannot name it. A host names a tool only when the generator is BLANK
 * (`DEMU_HOST_APPS`, after every name test). The one host match that wins over a
 * name is Epoch Radio (Chad, 2026-11-30: "give it a epoch radio badge"): its
 * feeds carry a blank `generator`, so no name can find them, and they read as
 * "Self-hosted". The host wins over a named tool. It is a badge only; since
 * 2026-12-01 the roster drops every Epoch Radio and Podhome feed before a badge
 * is set (Chad: "Fountain, wavlake, podhome and epoch always get removed" —
 * `demuPlatformOf`), so neither badge reaches /demu. They stay until Chad decides
 * whether they go. Only the exact
 * tool names count — `sovereign-music-feed-generator` is a different tool (13 feeds
 * on one artist's site, 2026-11-16) and gets the house like every other self-made feed.
 */
export function demuAppOf(generator: string | undefined, url?: string): DemuApp {
  if (isEpochRadioFeed(url)) return 'epoch';
  const g = (generator ?? '').trim();
  // The same test as `demuPlatformOf`'s Wavlake branch, so the badge and the rule agree.
  if (/wavlake/i.test(g)) return 'wavlake';
  if (/^fountain\b/i.test(g)) return 'fountain';
  if (isMspClassicGenerator(g)) return 'mspclassic';
  if (isMspGenerator(g)) return 'msp';
  if (/^sovereign feeds\b/i.test(g)) return 'sovereign';
  if (/^podhome\b/i.test(g)) return 'podhome';
  // The tools Chad wants shown (2026-12-02: "I want to highlight what people are
  // using, because that's PR for the tools"). Their words are the ones on
  // `DEMU_TOOL_GENERATORS` (lib/demu-generators.ts), plus Sunami, which is not on
  // that list: the badge is not the tool mark, and neither changes the other.
  if (/^sunami\b/i.test(g)) return 'sunami';
  if (/^music index studio\b/i.test(g)) return 'musicindex';
  if (/\bdemu open source template\b/i.test(g)) return 'demutemplate';
  // Public tools anyone can go and use (Chad, 2026-12-02: "if it's something like Music Side
  // Project or Sovereign Feeds that they can actually go to, I want to showcase those"; a custom
  // or private tool, or no tag, is the yellow emu): Castopod (open-source podcast host software),
  // PowerPress (Blubrry's WordPress plugin; NOT "Blubrry Account Management", their hosting),
  // IndieSats (a site that makes a feed from a Nostr key) and PeerTube, whose server writes
  // "Toraifōsu" before v7 and "PeerTube - <url>" after. Judged private, so the emu: Bobcat Feeder
  // has a public repo but no logo anywhere (a desktop tool of one artist), "sovereign-music-feed-generator"
  // (one site's own script), "Sats and Steel - Sir Libre", "LehmanCreations", "Them", "v4vmusic-com".
  if (/^castopod\b/i.test(g)) return 'castopod';
  if (/^blubrry powerpress\b/i.test(g)) return 'powerpress';
  if (/^indiesats\b/i.test(g)) return 'indiesats';
  if (/^(toraif[oō]su|peertube)(\s|-|$)/i.test(g)) return 'peertube';
  if (!g) {
    const byHost = DEMU_HOST_APPS.find((h) => onHost(url, h.domain));
    if (byHost) return byHost.app;
  }
  return 'self';
}

/**
 * Sites with a saved icon: `public/demu-hosts/<host>.png`, taken from the site itself
 * (sources in docs/ui.md). Chad, 2026-11-30: "could we pull some kind of art from those
 * domains? Maybe like the fave icon". **Since 2026-12-02 only the "Hosted on" list of
 * /demu/about draws them**: a cover wears a named tool's logo or the emu, never a site
 * icon (see `DEMU_HOUSE_APPS`). A fixed list and saved files, never a live fetch: a new
 * domain shows the emu until its icon is added here, and no listener's browser asks an
 * unknown host for a picture.
 * NO shared-storage host (S3, github.io, catbox…): its icon is the storage
 * company's, and its subdomains are strangers. The one kind that has an entry is a
 * bucket named for ONE artist's own site, with that site's icon (jimmiebratcher.s3…).
 * NO hosting company either (JustCast, Blubrry, Podcast Index) and no icon that a
 * hosting default or another site's page lent: an icon is added only when the site
 * itself serves it. NO hosting company either: JustCast,
 * Blubrry and Podcast Index were here until 2026-12-01, and their albums show the
 * emu (Chad: "we don't need host logos anymore"). `check:demu` pins list = files.
 */
export const DEMU_HOST_ICONS: readonly string[] = [
  '499reality.com',
  'ableandthewolf.com',
  'brashhabits.com',
  'cdn.kolomona.com',
  'cremroad.com',
  'cypherpunk.today',
  'doerfelverse.com',
  'falsefinish.club',
  'feed.bowlafterbowl.com',
  'feed.falsefinish.club',
  'feed.homegrownhits.xyz',
  'feeds.oldoakstudio.de',
  'gilligan.band',
  'haciendoelsueco.com',
  'headstarts.uk',
  'henrikflyman.com',
  'hogstory.net',
  'img.artificial-ryan.us',
  'indiesats.com',
  'jimmiebratcher.s3.us-west-1.amazonaws.com',
  'leuenbergmusic.com',
  'mmmusic.show',
  'music.behindthesch3m3s.com',
  'music.thinkandactlocally.com',
  'musicsideproject.com',
  'new.musicsideproject.com',
  'nogolopolis.com',
  'npub1fr5hvptm7t83xvczqd2mt5jrlrwcz0cexpgarjcygyuffar2e3psy8kc69.nsite.run',
  'pc2.basspistol.com',
  'phafe.com',
  'pirate.mxtthxw.art',
  'podtards.com',
  'rss.rollzmcguyver.com',
  'sirtjthewrathful.com',
  'thebearsnare.com',
  'zine.bitpunk.fm',
];

/** The saved-icon entry for a feed address: the EXACT host (lower case, one `www.` removed), never a suffix. */
export function demuHostIcon(url: string | undefined): string | undefined {
  let host = '';
  try {
    host = new URL(url ?? '').hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
  return DEMU_HOST_ICONS.includes(host) ? host : undefined;
}

/** The site a feed lives on: its host, lower case, one `www.` removed. `undefined` for an address that is no URL. */
export function demuSiteOf(url: string | undefined): string | undefined {
  try {
    return new URL(url ?? '').hostname.toLowerCase().replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}

/** The row of the tool table for a feed that names no tool of ours: its own tool, or written by hand. */
export const DEMU_OWN_TOOL_LABEL = 'Their own tool, or by hand';

/**
 * The numbers on /demu/about (Chad, 2026-12-02: "so many feeds from so many sites,
 * just to show how spread out it is", and "a breakdown about how many feeds are
 * hosted here and there"). A FEED, not an album: a row may be one single or ten
 * tracks, and Chad asked for the word that is true of both.
 *
 * - `sites`: distinct hosts of the feed addresses. A row with no readable address
 *   counts as a feed and on no site.
 * - `tools`: feeds per app that made them, most first (ties by name); `self` (a tool
 *   we do not name, or no tag) stands by its count too, under `DEMU_OWN_TOOL_LABEL`,
 *   though it is several tools (Chad, 2026-12-02).
 * - `hosts`: feeds per site, most first (ties by name); `icon` is the site's saved
 *   icon (`demuHostIcon`), whatever tool made the feeds.
 */
export interface DemuBreakdown {
  feeds: number;
  sites: number;
  tools: { app: DemuApp; label: string; feeds: number }[];
  hosts: { host: string; feeds: number; icon?: string }[];
}

export function demuBreakdown(albums: readonly DemuAlbum[]): DemuBreakdown {
  const byApp = new Map<DemuApp, number>();
  const byHost = new Map<string, { feeds: number; icon?: string }>();
  for (const a of albums) {
    const app: DemuApp = a.app && Object.hasOwn(DEMU_APPS, a.app) ? a.app : 'self';
    byApp.set(app, (byApp.get(app) ?? 0) + 1);
    const host = demuSiteOf(a.url);
    if (!host) continue;
    const held = byHost.get(host) ?? { feeds: 0 };
    held.feeds += 1;
    // From the address itself, whatever tool made the feed.
    const icon = demuHostIcon(a.url);
    if (icon) held.icon = icon;
    byHost.set(host, held);
  }
  const tools = [...byApp.entries()]
    .map(([app, feeds]) => ({ app, label: app === 'self' ? DEMU_OWN_TOOL_LABEL : DEMU_APPS[app].label, feeds }))
    .sort((x, y) => y.feeds - x.feeds || x.label.localeCompare(y.label));
  const hosts = [...byHost.entries()]
    .map(([host, v]) => ({ host, feeds: v.feeds, ...(v.icon ? { icon: v.icon } : {}) }))
    .sort((x, y) => y.feeds - x.feeds || x.host.localeCompare(y.host));
  return { feeds: albums.length, sites: hosts.length, tools, hosts };
}

/** The fields of one `/podcasts/bymedium?medium=music` row this file reads. */
export interface PiMusicRow extends DemuRow {
  id: number;
  podcastGuid?: string;
  title?: string;
  author?: string;
  image?: string;
  artwork?: string;
  dead?: number;
  newestItemPubdate?: number;
  episodeCount?: number;
}

/**
 * Podcast Index's music feeds → the /demu roster.
 *
 * Drops a feed PI marks `dead` (a listener who finds one cannot play or request
 * it — the reason closed hosts go, and `lib/moved-feeds.ts` skips dead rows the
 * same way), drops every row `isDemuFeed` refuses, and keeps ONE row per
 * `podcastGuid`: PI holds some albums twice under one guid (LNBeats kept a
 * `dupes.json` of them), and two rows would share one ♥. The newer
 * `newestItemPubdate` wins, ties to the higher `id`; rows without a guid are all
 * kept. Output order is not specified — the page sorts.
 *
 * `generator` is read here and NOT copied out: the page has no use for it.
 */
export function demuRosterRows(
  rows: readonly PiMusicRow[],
  closedService: (url: string) => string | null,
): DemuAlbum[] {
  const byGuid = new Map<string, DemuAlbum>();
  const noGuid: DemuAlbum[] = [];
  for (const row of rows) {
    // `isDemuFeed` drops Fountain, Podhome and Epoch Radio too (`demuPlatformOf`:
    // even the feeds Homegrown Hits plays), here, before `keepForDemu`.
    if (row.dead === 1 || !isDemuFeed(row, closedService)) continue;
    const a: DemuAlbum = {
      id: row.id,
      podcastGuid: row.podcastGuid || undefined,
      title: row.title ?? '',
      author: row.author || undefined,
      // Same two-source rule as `buildPodcast` in lib/pi.ts: PI maps
      // <image><url> to `image` and <itunes:image> to `artwork`, and they can
      // disagree; `artwork` is kept only as a second chance.
      image: row.image || row.artwork || undefined,
      artwork: row.artwork && row.artwork !== row.image ? row.artwork : undefined,
      url: row.url || undefined,
      medium: 'music',
      newestItemPubdate:
        typeof row.newestItemPubdate === 'number' && row.newestItemPubdate > 0 ? row.newestItemPubdate : undefined,
      episodeCount: typeof row.episodeCount === 'number' ? row.episodeCount : undefined,
      app: demuAppOf(row.generator, row.url),
    };
    if (!a.podcastGuid) {
      noGuid.push(a);
      continue;
    }
    const key = a.podcastGuid.toLowerCase();
    const held = byGuid.get(key);
    if (!held || isNewer(a, held)) byGuid.set(key, a);
  }
  return [...byGuid.values(), ...noGuid];
}

// ─── The New music list (Chad, 2026-12-08) ───────────────────────────────────
//
// "Since BMB has a DeMu button I want to have a page to show all new music also",
// "sorted new to old like the DeMu". Final rule: every host (Wavlake and Fountain
// too), only feeds with a value block, AI music stays, and only spam goes — the
// spam list is DeMu's (`DEMU_HIDE_LIST`, `DEMU_HIDE_AUTHORS` and the red X's of
// /admin; Chad: "Use the same spam list from the DeMu tab"). lib/pi.ts builds it
// (`getNewMusicRoster`) from the same Podcast Index answers as the DeMu roster.

/** The value rule, as one switch (bob, 2026-12-08): `false` lists every music feed that is not spam. */
export const NEW_MUSIC_NEEDS_VALUE = true;
/** At most this many albums in one answer: all ~8,700 music feeds would be ~3.6 MB of JSON. */
export const NEW_MUSIC_MAX = 1000;
/**
 * The value questions go only to this many of the newest candidates, so one refresh
 * asks a bounded number of Podcast Index calls. Room above `NEW_MUSIC_MAX` for the
 * feeds that turn out to have no value block, or to be spam.
 */
export const NEW_MUSIC_WINDOW = 1500;

/**
 * The New music rows from `/podcasts/bymedium?medium=music`: like `demuRosterRows`
 * but with NO platform rule — every host stays. A dead feed and a closed host go,
 * and one row per guid (the newer). A row with no `generator` field stays too: the
 * DeMu rule fails closed on it, this list has no rule to fail.
 *
 * The badge: a named app keeps its logo; the yellow emu (`self`) stays only on a
 * feed the DeMu rule keeps (`isDemuFeed`), so on this page too the emu means DeMu.
 * Any other feed has no badge.
 */
export function newMusicRows(
  rows: readonly PiMusicRow[],
  closedService: (url: string) => string | null,
): DemuAlbum[] {
  const byGuid = new Map<string, DemuAlbum>();
  const noGuid: DemuAlbum[] = [];
  for (const row of rows) {
    if (row.dead === 1 || closedService(row.url ?? '') !== null) continue;
    const named = demuAppOf(row.generator, row.url);
    const app = named !== 'self' || isDemuFeed(row, closedService) ? named : undefined;
    const a: DemuAlbum = {
      id: row.id,
      podcastGuid: row.podcastGuid || undefined,
      title: row.title ?? '',
      author: row.author || undefined,
      image: row.image || row.artwork || undefined,
      artwork: row.artwork && row.artwork !== row.image ? row.artwork : undefined,
      url: row.url || undefined,
      medium: 'music',
      newestItemPubdate:
        typeof row.newestItemPubdate === 'number' && row.newestItemPubdate > 0 ? row.newestItemPubdate : undefined,
      episodeCount: typeof row.episodeCount === 'number' ? row.episodeCount : undefined,
      ...(app ? { app } : {}),
    };
    if (!a.podcastGuid) {
      noGuid.push(a);
      continue;
    }
    const key = a.podcastGuid.toLowerCase();
    const held = byGuid.get(key);
    if (!held || isNewer(a, held)) byGuid.set(key, a);
  }
  return [...byGuid.values(), ...noGuid];
}

/** The newest `n` albums, newest first, by the DeMu order (`sortDemuAlbums`). */
export function newMusicWindow(albums: readonly DemuAlbum[], nowSec: number, n: number): DemuAlbum[] {
  return sortDemuAlbums(albums, nowSec).slice(0, n);
}

/**
 * The New music list with the DeMu roster folded in (Chad, 2026-12-16: "Why does DeMu
 * have newer music than the new tab?"). New's own dates are the newest track's, and
 * that hid three kinds of album that DeMu shows at the top:
 *
 * - a feed Podcast Index has not dated yet (`newestItemPubdate` 0): it sorted last and
 *   fell out of the window (Heart Fires Burn, 8159102);
 * - a new album whose tracks carry an older date (Bent Reality, Dec 1, seen Dec 15);
 * - an old album that got a new track (Strange Love, `newTracks`).
 *
 * So an album on both takes DeMu's `seenAt` and `newTracks`, matched by PI id, else by
 * guid (New keeps one row per guid, DeMu one per set of tracks). An album only on DeMu
 * JOINS: DeMu's rules (a value block, the same spam list) are New's rules plus the
 * self-hosted one, so it belongs on New too. Then newest first, at most `max`.
 * `added` names the albums that joined, for their generator texts (the tag X's).
 */
export function newMusicWithDemu(
  albums: readonly DemuAlbum[],
  demu: readonly DemuAlbum[],
  nowSec: number,
  max: number,
): { albums: DemuAlbum[]; added: number[] } {
  if (!demu.length) return { albums: sortDemuAlbums(albums, nowSec).slice(0, max), added: [] };
  const byId = new Map<number, DemuAlbum>();
  const byGuid = new Map<string, DemuAlbum>();
  for (const d of demu) {
    byId.set(d.id, d);
    const g = d.podcastGuid?.toLowerCase();
    if (g && !byGuid.has(g)) byGuid.set(g, d);
  }
  const used = new Set<number>();
  const out = albums.map((a) => {
    const d = byId.get(a.id) ?? (a.podcastGuid ? byGuid.get(a.podcastGuid.toLowerCase()) : undefined);
    if (!d) return a;
    used.add(d.id);
    if (typeof d.seenAt !== 'number') return a;
    return { ...a, seenAt: d.seenAt, ...(typeof d.newTracks === 'number' ? { newTracks: d.newTracks } : {}) };
  });
  const have = new Set(albums.flatMap((a) => (a.podcastGuid ? [a.podcastGuid.toLowerCase()] : [])));
  for (const d of demu) {
    if (used.has(d.id)) continue;
    const g = d.podcastGuid?.toLowerCase();
    if (g && have.has(g)) continue;
    out.push(d);
  }
  const kept = sortDemuAlbums(out, nowSec).slice(0, max);
  const own = new Set(albums.map((a) => a.id));
  return { albums: kept, added: kept.flatMap((a) => (own.has(a.id) ? [] : [a.id])) };
}

/**
 * What one `/api/new-music` request does (`getNewMusicRoster` in `lib/pi.ts`).
 * `builtAt` is null while this instance holds no list and the saved copy gave none
 * (lib/demu-copy.ts), so a deploy alone makes no instance cold. `otherDeploy`: the
 * list came from a copy that another deploy saved. It is served, and a rebuild is due
 * at any age, because a deploy is when Chad's rules change. A COLD request inside
 * `retryMs` of a failed rebuild is refused at once (`answered: false`), as a warm one already
 * was: without that, each load and each "try again" started a full rebuild
 * against a Podcast Index that was answering 429, and kept the shared key
 * limited for search and feeds too. A running rebuild is always joined.
 */
export type NewMusicStep = 'serve' | 'serve+rebuild' | 'build' | 'refuse';
export function newMusicStep(o: {
  now: number;
  builtAt: number | null;
  otherDeploy?: boolean;
  failedAt: number;
  inFlight: boolean;
  freshMs: number;
  retryMs: number;
}): NewMusicStep {
  const retryDue = o.now - o.failedAt > o.retryMs;
  if (o.builtAt !== null) {
    const due = o.otherDeploy || o.now - o.builtAt > o.freshMs;
    return due && !o.inFlight && retryDue ? 'serve+rebuild' : 'serve';
  }
  return o.inFlight || retryDue ? 'build' : 'refuse';
}

/**
 * A whole `/podcasts/bymedium?medium=music` answer → the roster, or `null` when
 * the answer READ NOTHING: no body, no `feeds` list, an empty list, or rows that
 * all fail (every row without `generator` fails closed, so a PI schema change
 * that drops the field lands here). `null` means "do not cache, say could not
 * load"; flattening it into `[]` cached six hours of "0 DeMu albums" over a
 * broken answer (final review, 2026-11-15). There are ~1,100 DeMu albums, so a
 * real answer with none is not a state worth trusting.
 */
export function demuRosterFromPi(
  data: unknown,
  closedService: (url: string) => string | null,
): DemuAlbum[] | null {
  const feeds = (data as { feeds?: unknown } | null)?.feeds;
  if (!Array.isArray(feeds) || feeds.length === 0) return null;
  const albums = demuRosterRows(feeds as PiMusicRow[], closedService);
  return albums.length ? albums : null;
}

// ─── What is NEW between two rebuilds (Chad, 2026-12-02) ─────────────────────
//
// "if this is just building a new list every hour, can't we just see what's
// new?" The whole music list is 9.9 MB and `bymedium` ignores `since`, so the
// roster is rebuilt every six hours. Between rebuilds lib/pi.ts asks Podcast
// Index for the feeds ADDED since a few hours ago (`/recent/newfeeds?since=`,
// 18 feeds per quarter hour, 21 KB on 2026-12-02), looks each new one up, and
// adds the music ones that pass the SAME rules (`demuRosterRows`, `keepForDemu`).
// An accelerator, never an authority: a feed that is not added now is added by
// the next rebuild. What it does NOT do, left to the rebuild: the older-copy rule
// (it needs the other albums' tracks), a cover borrowed from a track, and a feed
// whose medium or generator CHANGED (it is not new).

/** How far back the new-feed list reaches: a feed PI has not parsed yet is looked up again until it ages out. */
export const DEMU_DELTA_WINDOW_MS = 3 * 60 * 60_000;
/** The new-feed check runs when a request arrives and the last one is older than this. */
export const DEMU_DELTA_EVERY_MS = 5 * 60_000;
/** At most this many feeds are looked up in one check (PI answers one feed per call). */
export const DEMU_DELTA_MAX_LOOKUPS = 40;

/** One row of `/recent/newfeeds`: the fields the pick reads. */
export interface PiNewFeed {
  id?: unknown;
  url?: unknown;
  dead?: unknown;
  timeAdded?: unknown;
}

/**
 * The feed ids to look up: new, not dead, not already on the roster, and not
 * looked up for good (`done`). Newest first, at most `limit`. Anything that is
 * not a positive integer id is skipped, and a repeated id counts once.
 */
export function demuDeltaPick(
  feeds: readonly PiNewFeed[],
  rosterIds: ReadonlySet<number>,
  done: ReadonlyMap<number, number>,
  limit: number = DEMU_DELTA_MAX_LOOKUPS,
): number[] {
  const rows = feeds
    .map((f) => ({ id: Number(f?.id), added: Number(f?.timeAdded), dead: Number(f?.dead) === 1 }))
    .filter((f) => Number.isInteger(f.id) && f.id > 0 && !f.dead && !rosterIds.has(f.id) && !done.has(f.id));
  rows.sort((a, b) => (Number.isFinite(b.added) ? b.added : 0) - (Number.isFinite(a.added) ? a.added : 0));
  const out: number[] = [];
  for (const r of rows) {
    if (out.includes(r.id)) continue;
    out.push(r.id);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * One `/podcasts/byfeedid` feed → the row the roster rules read, or `null`:
 * `null` when PI has not parsed it yet (`lastParseTime` 0 or absent: its medium
 * is not known, so look again later) and `'other'` when it is parsed and is
 * not music. `newestItemPubdate` comes from the caller (the feed record has
 * none; its items do), else `lastUpdateTime`.
 */
export function demuRowFromPiFeed(feed: unknown, newestItemPubdate?: number): PiMusicRow | 'other' | null {
  const f = feed as Record<string, unknown> | null;
  const id = Number(f?.id);
  if (!f || !Number.isInteger(id) || id <= 0) return null;
  if (!(Number(f.lastParseTime) > 0)) return null;
  if (f.medium !== 'music') return 'other';
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const row: PiMusicRow = {
    id,
    podcastGuid: str(f.podcastGuid),
    title: str(f.title),
    author: str(f.author),
    image: str(f.image),
    artwork: str(f.artwork),
    url: str(f.url),
    // `generator` is ALWAYS a string for a PI feed (blank when it has none); a
    // record without the field fails closed in `isDemuFeed`, as in the rebuild.
    generator: typeof f.generator === 'string' ? f.generator : undefined,
    dead: Number(f.dead) === 1 ? 1 : 0,
    episodeCount: typeof f.episodeCount === 'number' ? f.episodeCount : undefined,
  };
  // The feed record has no newest-track date; the caller's (from the items) wins, else the time PI
  // last updated the feed, which for a feed that is new to PI is about when it was added.
  const when = typeof newestItemPubdate === 'number' && newestItemPubdate > 0 ? newestItemPubdate : Number(f.lastUpdateTime);
  if (Number.isFinite(when) && when > 0) row.newestItemPubdate = when;
  return row;
}

/**
 * The roster plus the albums the new-feed check found. An album whose id or
 * guid (lower-cased) is already on the roster is NOT added: a second row for one
 * guid is the rebuild's to settle (`demuRosterRows` keeps the newer), and a
 * check that replaced rows could move a listener's album under them.
 */
export function demuDeltaMerge(
  roster: readonly DemuAlbum[],
  found: readonly DemuAlbum[],
): { albums: DemuAlbum[]; added: number } {
  const ids = new Set(roster.map((a) => a.id));
  const guids = new Set(roster.map((a) => a.podcastGuid?.toLowerCase()).filter((g): g is string => !!g));
  const add: DemuAlbum[] = [];
  for (const a of found) {
    const g = a.podcastGuid?.toLowerCase();
    if (ids.has(a.id) || (g && guids.has(g))) continue;
    ids.add(a.id);
    if (g) guids.add(g);
    add.push(a);
  }
  return add.length ? { albums: [...roster, ...add], added: add.length } : { albums: roster as DemuAlbum[], added: 0 };
}

// ─── Chad's V4V rule: no <podcast:value>, not on /demu ───────────────────────
//
// Chad, 2026-11-16, about a radio station's archive on the list: "Remove
// anything that doesn't have <podcast:value>". It removes the radio stations
// and DJ-mix shows that declare `medium=music` without a value block (UXRZONE,
// Mixing Podcast Amsterdam, Techno Live Sets…) and the talk show filed as
// music (The Board Game Design Lab). It does NOT remove Radio 1 Timemachine,
// which has one — Chad was told, and chose this rule.
//
// `/podcasts/bymedium` rows carry no `value`, so the roster asks two sources:
// PI's static file of every feed with a value block (one fetch, no key, but
// days old), and for the feeds that file does not list — new releases mostly —
// the live `/podcasts/batch/byguid`, whose `valueBlock` is a JSON STRING or
// null. These functions decide; lib/pi.ts asks.
//
// **No exception since 2026-12-01** (Chad: "no valueblock and it gets
// removed"). Before, a feed Homegrown Hits plays or MSP made was shown without
// one, stamped NO VALUE BLOCK. And **a block on an ITEM counts**: both sources
// above are CHANNEL-level, and MOOKY pays from its track while they say none.
// So a feed they call valueless is asked a third time, per item — PI's
// `/episodes/byfeedid` carries each item's own `value` (`demuItemValueGaps`).
// Measured 2026-12-01 against each feed's own RSS, on the 94 candidates the
// channel sources call valueless: the two RSS-proven payers (MOOKY, Fiat Is
// Dead) both carry an item `value` in PI, no RSS "none" did, and 14 PI calls
// took 0.5 s where 94 RSS reads took 13.5 s — over the 8 s cold bound.

/** Whether one value block — an object (the static file) or a JSON string (the batch call) — names anyone to pay. */
export function hasValueBlock(raw: unknown): boolean {
  let v: unknown = raw;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return false; }
  }
  if (!v || typeof v !== 'object') return false;
  const block = v as { destinations?: unknown; recipients?: unknown };
  const named = (list: unknown) => Array.isArray(list) && list.length > 0;
  return named(block.destinations) || named(block.recipients);
}

/**
 * The guids (lower-cased) of roster albums the static value file does not list
 * — the ones to ask the batch call about. `skip` holds guids already decided
 * (hidden: out whatever they pay), which need no question.
 */
export function demuValueGaps(
  albums: readonly DemuAlbum[],
  valueIds: ReadonlySet<number>,
  skip: ReadonlySet<string> = new Set(),
): string[] {
  return albums
    .filter((a) => !valueIds.has(a.id) && a.podcastGuid && !skip.has(a.podcastGuid.toLowerCase()))
    .map((a) => (a.podcastGuid as string).toLowerCase());
}

/**
 * The albums whose value must be asked PER ITEM: neither channel source proved a
 * block (not in the static file, and the batch did not answer `true`), and the
 * album is not already decided by `skip` (lower-cased guids — a hidden feed).
 * A guid-less album is asked too: this question goes by PI id.
 */
export function demuItemValueGaps(
  albums: readonly DemuAlbum[],
  valueIds: ReadonlySet<number>,
  batch: ReadonlyMap<string, boolean>,
  skip: ReadonlySet<string> = new Set(),
): DemuAlbum[] {
  return albums.filter((a) => {
    const guid = a.podcastGuid?.toLowerCase();
    if (guid && skip.has(guid)) return false;
    return !valueIds.has(a.id) && !(guid && batch.get(guid) === true);
  });
}

/**
 * UNUSED since 2026-12-01: an MSP feed no longer skips the value rule, so the
 * roster does not ask which feeds MSP made. Kept, with its vectors, only because
 * `check:demu`'s import line sits next to a line PR #748 (the locked UI batch)
 * changes — delete both together after #748 lands.
 *
 * The lower-cased guids of the rows Music Side Project made — Chad, 2026-11-16:
 * "Any feed made by MSP gets shown", and "MSP or MSP 2.0 or MSP Studio would be
 * in the generator tag". On the wire that day: "Music Side Project Studio"
 * (221) and "MSP 2.0 - Music Side Project Studio" (101). "MSP" is matched as a
 * WORD, so a tool whose name only starts with those letters is not MSP.
 */
export function mspFeedGuids(rows: readonly PiMusicRow[]): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.podcastGuid && isMspGenerator(r.generator)) out.add(r.podcastGuid.toLowerCase());
  }
  return out;
}

/**
 * Gives an album with NO cover — neither `image` nor `artwork` from Podcast
 * Index — the cover of its newest track, from `covers` (lower-cased guid →
 * URL, read by the refresh with `newestItemImage`). Crem Road, 2026-11-16: its
 * feeds name a cover per track only. An album with any cover of its own keeps it.
 */
export function withCoverFallback(
  albums: readonly DemuAlbum[],
  covers: ReadonlyMap<string, string>,
): DemuAlbum[] {
  return albums.map((a) => {
    if (a.image || a.artwork || !a.podcastGuid) return a;
    const url = covers.get(a.podcastGuid.toLowerCase());
    return url ? { ...a, image: url } : a;
  });
}

/**
 * UNUSED since 2026-12-01, for the reason on `mspFeedGuids`: no album without a
 * value block is shown now, so no stamp is left to check. Delete after #748.
 *
 * The NO VALUE BLOCK stamp, checked against each feed's own RSS. `rss` maps a
 * lower-cased guid to `true` (the RSS has a `<podcast:value>` somewhere — on an
 * item counts), `false` (read, and none), or `null`/absent (not read). The mark
 * stays only on `false`: PI's value data is channel-level, so MOOKY's item-level
 * block reads there as none, and an unreadable feed is "not known", never
 * "missing". Albums without the mark pass through unchanged.
 */
export function confirmValueMissing(
  albums: readonly DemuAlbum[],
  rss: ReadonlyMap<string, boolean | null>,
): DemuAlbum[] {
  return albums.map((a) => {
    if (!a.valueMissing) return a;
    if (a.podcastGuid && rss.get(a.podcastGuid.toLowerCase()) === false) return a;
    const rest: DemuAlbum = { ...a };
    delete rest.valueMissing;
    return rest;
  });
}

/**
 * What /demu shows, in Chad's order:
 * 1. **A value block, always** (Chad, 2026-12-01: "no valueblock and it gets
 *    removed") — on the channel or on an item, `keepWithValue`. No exception:
 *    a feed Homegrown Hits plays and a feed MSP made need one too. Before
 *    2026-12-01 both were shown without one; Phase 2 (MSP) was the one album that
 *    left with the change, MOOKY (played) left with Podhome.
 * 2. **On the hide list** (`hidden`, `hiddenAuthors`) — never shown, with no
 *    exception. Until 2026-12-01 a feed Homegrown Hits plays was beyond the hide
 *    list's reach (Chad, 2026-11-16); Chad, 2026-12-01: "hh remove the rule". It
 *    saved no album that day (530 before and after).
 * Every album here already passed `demuRosterRows` (music, not Wavlake, Fountain,
 * Podhome or Epoch Radio, not a closed host, not dead).
 */
export function keepForDemu(
  albums: readonly DemuAlbum[],
  rule: {
    valueIds: ReadonlySet<number>;
    batch: ReadonlyMap<string, boolean>;
    /** PI id → whether an ITEM of the feed has a value block (`demuItemValueGaps`). */
    items?: ReadonlyMap<number, boolean>;
    hidden: ReadonlySet<string>;
    /** Exact author names (after a trim) hidden like a guid — LNBeats' allowFeed(). */
    hiddenAuthors?: ReadonlySet<string>;
  },
): DemuAlbum[] {
  return keepWithValue(albums, rule.valueIds, rule.batch, rule.items).filter((a) => {
    const guid = a.podcastGuid?.toLowerCase();
    if (guid && rule.hidden.has(guid)) return false;
    return !(a.author && rule.hiddenAuthors?.has(a.author.trim()));
  });
}

/**
 * The albums with a value block: listed in the static file, answered `true` by
 * the batch call (keyed by lower-cased guid), or — the item-level case — `true`
 * in `items` (keyed by PI id). An album nobody answered for is NOT kept — the
 * rule keeps proven value blocks only.
 */
export function keepWithValue(
  albums: readonly DemuAlbum[],
  valueIds: ReadonlySet<number>,
  batch: ReadonlyMap<string, boolean>,
  items: ReadonlyMap<number, boolean> = new Map(),
): DemuAlbum[] {
  return albums.filter((a) =>
    valueIds.has(a.id)
    || (!!a.podcastGuid && batch.get(a.podcastGuid.toLowerCase()) === true)
    || items.get(a.id) === true);
}

/**
 * Sets each album's `genMark` from its PI row's `generator`, read through `markOf`
 * (`demuGenMark`, passed in because this file may not import). An album whose
 * row is not in `rows` keeps no mark.
 */
export function withGenMarks(
  albums: readonly DemuAlbum[],
  rows: readonly PiMusicRow[],
  markOf: (generator: string) => DemuGenMark,
): DemuAlbum[] {
  const generatorOf = new Map(rows.map((r) => [r.id, r.generator]));
  return albums.map((a) => {
    const g = generatorOf.get(a.id);
    return typeof g === 'string' ? { ...a, genMark: markOf(g) } : a;
  });
}

function isNewer(a: DemuAlbum, b: DemuAlbum): boolean {
  const da = a.newestItemPubdate ?? 0;
  const db = b.newestItemPubdate ?? 0;
  return da !== db ? da > db : a.id > b.id;
}

/**
 * The word "test" in the title or the author — a WORD, so "Latest Hits",
 * "Contest" and "Testament" do not count. Such a feed is never hidden as a
 * copy (`demuCopiesToHide`): "keep any feeds that say test, because some people
 * need those for testing out apps, and Boost Me Bitch is one of those apps"
 * (Chad, 2026-11-17).
 */
export function saysTest(album: { title?: string; author?: string }): boolean {
  return /\btest\b/i.test(album.title ?? '') || /\btest\b/i.test(album.author ?? '');
}

// Case, Unicode compatibility forms (NFKC) and punctuation do not tell two
// names apart; letters in any script do (`\p{L}`), so a Cyrillic title is not
// blank — a Latin-only `[^a-z0-9]` emptied Iggy's and Skyline's titles.
export const looseName = (s: string | undefined): string =>
  (s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The albums the copy rule must read the tracks of (`demuCopiesToHide`): an
 * album with a track count that another album shares AND the same artist,
 * title or cover as it. A copy has the same tracks, so the same count; every
 * copy measured on 2026-11-17 also kept its artist, title and cover. The
 * filter is what keeps the rule to two or three Podcast Index calls: 321 of
 * 665 albums, 796 of 4,790 tracks that day. An album with no tracks is never
 * a candidate.
 */
export function demuCopyCandidates(albums: readonly DemuAlbum[]): DemuAlbum[] {
  const keysOf = (a: DemuAlbum): string[] => {
    const n = a.episodeCount ?? 0;
    if (n <= 0) return [];
    const author = looseName(a.author);
    const title = looseName(a.title);
    return [
      author ? `${n}|a|${author}` : '',
      title ? `${n}|t|${title}` : '',
      a.image ? `${n}|i|${a.image}` : '',
    ].filter(Boolean);
  };
  const count = new Map<string, number>();
  for (const a of albums) for (const k of new Set(keysOf(a))) count.set(k, (count.get(k) ?? 0) + 1);
  return albums.filter((a) => keysOf(a).some((k) => (count.get(k) ?? 0) > 1));
}

/**
 * The ids of the albums that are an older COPY of another album on the list
 * (Chad, 2026-11-17: "what we're presenting [is] what we believe is the
 * current version" — self-publishers put out copies "as they're learning and
 * fixing"). Music shows pick songs to play from /demu, so a copy is a second
 * row for the same songs.
 *
 * - **A copy has the SAME SET of tracks** — the same audio URLs, in any order.
 *   One shared track is NOT a copy: an album contains its singles (18 Doerfels
 *   and CityBeach feeds share audio that way, every one a real release), and a
 *   per-artist feed is a subset of its catalog (Crem Road).
 * - **The newest copy stays** — the later newest track, ties to the higher PI
 *   id (`isNewer`, the roster's own rule for two rows of one guid). Drop BTC:
 *   three feeds, one MP3; 8084510 stays.
 * - **Never hidden:** a feed that `saysTest`. Until 2026-12-01 a copy Homegrown
 *   Hits plays was never hidden either; Chad, 2026-12-01: "hh remove the rule".
 * - **A feed whose tracks were not read is never a copy.** `tracks` maps an
 *   album id to its audio URLs; an absent id, or an empty list, has no set to
 *   compare, so a failed read hides nothing.
 */
export function demuCopiesToHide(
  albums: readonly DemuAlbum[],
  tracks: ReadonlyMap<number, readonly string[]>,
): Set<number> {
  const groups = new Map<string, DemuAlbum[]>();
  for (const a of albums) {
    const urls = tracks.get(a.id);
    if (!urls) continue;
    const set = [...new Set(urls.map((u) => u.trim()).filter(Boolean))].sort();
    if (!set.length) continue;
    const key = set.join('\n');
    const g = groups.get(key);
    if (g) g.push(a);
    else groups.set(key, [a]);
  }
  const hide = new Set<number>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const newest = g.reduce((best, a) => (isNewer(a, best) ? a : best));
    for (const a of g) {
      if (a === newest || saysTest(a)) continue;
      hide.add(a.id);
    }
  }
  return hide;
}

/**
 * From this Monday on, `seenAt` places an album (Chad, 2026-12-03: "anything new needs to
 * be at the top"). Before it the song date does, as it always did: the eight weekly
 * headings of launch day are in it, and the years below them stay as they were.
 */
export const DEMU_SEEN_FROM = Date.UTC(2026, 9, 12) / 1000;
/** A row says what was new this long. */
const DEMU_NEW_LABEL_FOR = 14 * 86_400;

/** When something new last came to the album, in the time `seenAt` places albums; else `undefined`. */
function newSince(a: DemuAlbum, nowSec: number): number | undefined {
  const at = a.seenAt;
  return typeof at === 'number' && at >= DEMU_SEEN_FROM ? Math.min(at, nowSec) : undefined;
}

/**
 * The one date a row is placed by, headed by and shows: when something new came, else the
 * newest song's date. A FUTURE song date on an album whose music was seen long ago is not
 * a date it came, so the row stands where it was seen. An answer from before `seenAt`
 * existed (a CDN copy lives a week) falls back to the song date, whatever it is.
 */
export function demuOrderSec(a: DemuAlbum, nowSec: number): number | undefined {
  const at = newSince(a, nowSec);
  if (at !== undefined) return at;
  const song = a.newestItemPubdate;
  return song !== undefined && song > nowSec && typeof a.seenAt === 'number' ? Math.min(song, a.seenAt) : song;
}

/** Why a row is near the top: `new`, `1 new track`, `3 new tracks`; '' after two weeks. */
export function demuNewLabel(a: DemuAlbum, nowSec: number): string {
  const at = newSince(a, nowSec);
  if (at === undefined || nowSec - at >= DEMU_NEW_LABEL_FOR) return '';
  if (typeof a.newTracks !== 'number') return 'new';
  return a.newTracks === 1 ? '1 new track' : `${a.newTracks} new tracks`;
}

/**
 * Newest first, by `demuOrderSec`. A FUTURE date sorts as `nowSec` — a scheduled or wrong
 * date must not hold the top of the list for weeks — ties go to the newer song, then to
 * the higher `id`, and a row with no date goes last.
 */
export function sortDemuAlbums(albums: readonly DemuAlbum[], nowSec: number): DemuAlbum[] {
  const capped = (sec: number | undefined) => (sec === undefined ? -Infinity : Math.min(sec, nowSec));
  return [...albums].sort((a, b) => {
    for (const [ka, kb] of [
      [capped(demuOrderSec(a, nowSec)), capped(demuOrderSec(b, nowSec))],
      [capped(a.newestItemPubdate), capped(b.newestItemPubdate)],
    ]) {
      if (ka !== kb) return kb > ka ? 1 : -1;
    }
    return b.id - a.id;
  });
}

/** One heading of the /demu list and the rows under it. */
export interface DemuGroup {
  key: string;
  label: string;
  albums: DemuAlbum[];
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_MS = 86_400_000;
/** This week plus the seven before it. */
const WEEKLY_GROUPS = 8;
/** Months before the weekly window; anything older goes to its year. */
const MONTHLY_GROUPS = 12;

/** Local midnight of the day `d` falls on. */
function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Local Monday 00:00 of the week `d` falls in (weeks run Monday to Sunday). */
function mondayOf(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
}

/**
 * Whole local calendar days from `a` to `b`. `Math.round`, not `floor`: a DST
 * change makes one day 23 or 25 hours long, and it is still one day.
 */
function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
}

const monthDay = (d: Date) => `${MON[d.getMonth()]} ${d.getDate()}`;

/** The heading a row with this date falls under, relative to `now`. */
function groupOf(sec: number | undefined, now: Date): { key: string; label: string } {
  if (sec === undefined) return { key: 'none', label: 'No date' };
  const d = new Date(Math.min(sec * 1000, now.getTime()));
  const thisMonday = mondayOf(now);
  const monday = mondayOf(d);
  const weeksAgo = Math.round(daysBetween(monday, thisMonday) / 7);
  if (weeksAgo < WEEKLY_GROUPS) {
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    const range = monday.getMonth() === sunday.getMonth()
      ? `${monthDay(monday)}–${sunday.getDate()}`
      : `${monthDay(monday)}–${monthDay(sunday)}`;
    if (weeksAgo === 0) return { key: 'w0', label: `This week · ${range}` };
    if (weeksAgo === 1) return { key: 'w1', label: `Last week · ${range}` };
    return { key: `w${weeksAgo}`, label: `Week of ${monthDay(monday)}` };
  }
  const windowStart = new Date(
    thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - 7 * (WEEKLY_GROUPS - 1),
  );
  const monthsBack = (windowStart.getFullYear() - d.getFullYear()) * 12 + windowStart.getMonth() - d.getMonth();
  if (monthsBack < MONTHLY_GROUPS) {
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return { key: `m${d.getFullYear()}-${mm}`, label: `${MONTH[d.getMonth()]} ${d.getFullYear()}` };
  }
  return { key: `y${d.getFullYear()}`, label: String(d.getFullYear()) };
}

/**
 * An ALREADY SORTED list (`sortDemuAlbums`) cut into headings: the 8 most
 * recent weeks, then the 12 months before them, then years, then `No date`. A heading
 * reads the date that placed the row (`demuOrderSec`). Consecutive rows that share a heading share a group, so an empty heading is
 * never produced.
 */
export function demuGroups(sorted: readonly DemuAlbum[], now: Date): DemuGroup[] {
  const out: DemuGroup[] = [];
  const nowSec = Math.floor(now.getTime() / 1000);
  for (const a of sorted) {
    const g = groupOf(demuOrderSec(a, nowSec), now);
    const last = out[out.length - 1];
    if (last && last.key === g.key) last.albums.push(a);
    else out.push({ ...g, albums: [a] });
  }
  return out;
}

/** How old a row's date (`demuOrderSec`) is: `upcoming`, `today`, `3 days`, `2 weeks`, `2 months`, `1 year`. */
export function demuAge(sec: number | undefined, now: Date): string {
  if (sec === undefined) return '';
  if (sec * 1000 > now.getTime()) return 'upcoming';
  const d = daysBetween(new Date(sec * 1000), now);
  if (d <= 0) return 'today';
  if (d === 1) return '1 day';
  if (d < 14) return `${d} days`;
  if (d < 60) return `${Math.floor(d / 7)} weeks`;
  if (d < 365) return `${Math.floor(d / 30)} months`;
  const y = Math.floor(d / 365);
  return y === 1 ? '1 year' : `${y} years`;
}

/** `Nov 14` in the current year, `Jun 1, 2024` in any other. */
export function demuDateLabel(sec: number | undefined, now: Date): string {
  if (sec === undefined) return '';
  const d = new Date(sec * 1000);
  return d.getFullYear() === now.getFullYear() ? monthDay(d) : `${monthDay(d)}, ${d.getFullYear()}`;
}

/** The /demu search: a trimmed, case-insensitive match on title or artist. An empty query matches. */
export function matchesDemuQuery(album: { title?: string; author?: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (album.title ?? '').toLowerCase().includes(q) || (album.author ?? '').toLowerCase().includes(q);
}
