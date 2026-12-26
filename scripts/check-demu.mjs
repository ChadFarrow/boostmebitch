// Pins lib/demu.ts — which search rows the DEMU type keeps. See
// docs/superpowers/specs/2026-11-15-demu-search-design.md.
//
// Listeners use DEMU to check that a song is self-hosted before they request
// it on Homegrown Hits, a show that plays only DeMu. Both failure directions
// answer that check wrongly and nothing on screen says so:
//
//   OVER-ACCEPT  A Wavlake album answers "yes, DeMu", and the request goes to a
//                show that cannot play it.
//
//   UNDER-ACCEPT A self-hosted album answers "not DeMu", and the artist loses
//                the request.
//
// `naive()` is the HOST test — "not on wavlake.com" — because it is the obvious
// build and it is wrong: Wavlake's QA feeds live on a `run.app` host and carry
// the Wavlake generator (8097582 below), and a closed host such as RSS Blue is
// not wavlake.com either. Chad's rule tests the generator, not the host.
//
// FIXTURES COME FROM THE WIRE: every row below is Podcast Index's own record
// (`/podcasts/byfeedid`, 2026-11-15), cut to the two fields the rule reads.
// Longy is the reference artist: he has the same album, Katherines Wheel, on
// Wavlake (6443203) and self-hosted on headstarts.uk (7287540).

import {
  isDemuFeed, demuRosterRows, demuRosterFromPi, DEMU_SEEN_FROM, demuNewLabel, demuOrderSec, sortDemuAlbums, demuGroups, demuAge, demuDateLabel, matchesDemuQuery,
  hasValueBlock, demuValueGaps, keepWithValue, keepForDemu, mspFeedGuids, confirmValueMissing,
  demuAppOf, DEMU_APPS, DEMU_HOST_ICONS, DEMU_HOUSE_APPS, demuHostIcon, demuBreakdown, demuSiteOf, withCoverFallback, saysTest, demuCopyCandidates, demuCopiesToHide,
  demuDeltaPick, demuRowFromPiFeed, demuDeltaMerge, DEMU_DELTA_EVERY_MS, DEMU_DELTA_WINDOW_MS, DEMU_DELTA_MAX_LOOKUPS,
  newMusicRows, newMusicWindow, NEW_MUSIC_NEEDS_VALUE, NEW_MUSIC_MAX, NEW_MUSIC_WINDOW, newMusicStep, newMusicWithDemu,
} from '../lib/demu.ts';
import { DEMU_HIDE_LIST, DEMU_HIDE_AUTHORS } from '../lib/demu-hide-list.ts';
import { DEMU_HOLIDAYS, thanksgivingDay, easterSunday, laborDay, demuHolidayOn, demuHolidayFor } from '../lib/demu-holiday.ts';
import { feedHasValueTag, newestItemImage } from '../lib/feed-xml.ts';
import { closedService } from '../lib/moved-feeds.ts';
import { demuPlatformOf, demuItemValueGaps, withGenMarks } from '../lib/demu.ts';
import { DEMU_TOOL_GENERATORS, DEMU_PLATFORM_GENERATORS, demuGenMark, generatorMatches } from '../lib/demu-generators.ts';
import { SEARCH_TYPES, parseSearchType, matchesSearchType, mergeSearchLanes } from '../lib/util.ts';
import { replayVectors } from './replay-vectors.mjs';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

// The /demu list groups and ages rows in the VIEWER'S local time, so the
// vectors below run in a fixed zone whose day differs from UTC's for five
// hours of every day. Set here, not before the imports: ES imports run first,
// and none of the imported modules creates a `Date` while it loads. Node
// re-reads `TZ` on the next `Date` operation.
process.env.TZ = 'America/New_York';

let failures = 0;
const fail = (msg) => { console.error('  ✗ ' + msg); failures++; };
const ok = (msg) => console.log('  ok    ' + msg);

const naive = (row) => !String(row.url ?? '').includes('wavlake.com');

const ROWS = {
  wavlakeAlbum: { id: 7146493, generator: 'Wavlake', url: 'https://wavlake.com/feed/music/4403575a-c0b8-48df-8738-285ee6c826d7' },
  wheelOnWavlake: { id: 6443203, generator: 'Wavlake', url: 'https://www.wavlake.com/feed/10b82d0f-f893-49c1-b1e2-55e97fe32465' },
  wavlakeQa: { id: 8097582, generator: 'Wavlake', url: 'https://feeds-qa-854568123236.us-central1.run.app/v1/album/naddr1qqjrxdmpxdjnswfj95mxzvrx956rwef595ursdek95ckvwpcxs6rvcmxxcurxq3q8zpx0p6v9qhl2ftq4r3449q9lz6l882zdf4qx7g4nucahuzy4ukqxpqqqzz4kelytds' },
  wheelOnMsp: { id: 7287540, generator: 'Music Side Project Studio', url: 'https://headstarts.uk/msp/longy/Katherines Wheel/katherines wheel.xml' },
  worriedOnFountain: { id: 7520866, generator: 'Fountain', url: 'https://feeds.fountain.fm/aCFEYwJijoBbZSUP32JA' },
  blankGenerator: { id: 46385, generator: '', url: 'https://feed.justcast.com/shows/dennis-cartier-cartieradio-by-dennis-cartier/audioposts.rss' },
  worriedOnRssBlue: { id: 7101864, generator: 'RSS Blue v1.21.3', url: 'https://feeds.rssblue.com/worried' },
};

const vectors = [
  { label: 'Wavlake album on wavlake.com (7146493)', args: [ROWS.wavlakeAlbum], expect: false, alsoNaive: true },
  { label: 'Katherines Wheel, Wavlake copy (6443203)', args: [ROWS.wheelOnWavlake], expect: false, alsoNaive: true },
  { label: 'Wavlake QA feed on run.app (8097582)', args: [ROWS.wavlakeQa], expect: false },
  { label: 'Katherines Wheel, MSP copy on headstarts.uk (7287540)', args: [ROWS.wheelOnMsp], expect: true, alsoNaive: true },
  // Fountain is not DeMu since 2026-11-16 (Chad: "Fountain needs removed there too",
  // after /demu dropped it): by generator, or by a feed on fountain.fm.
  { label: 'Worried on Fountain (7520866)', args: [ROWS.worriedOnFountain], expect: false },
  // NOT FROM THE WIRE: the host half of the rule, and a look-alike host that is not Fountain.
  { label: 'a feed on fountain.fm under another generator', args: [{ id: 1, generator: 'Something Else', url: 'https://feeds.fountain.fm/abc' }], expect: false },
  { label: 'a look-alike host is not fountain.fm', args: [{ id: 2, generator: '', url: 'https://notfountain.fm.example.com/x.xml' }], expect: true, alsoNaive: true },
  { label: 'Cartieradio, blank generator (46385)', args: [ROWS.blankGenerator], expect: true, alsoNaive: true },
  { label: 'Worried on RSS Blue, a closed host (7101864)', args: [ROWS.worriedOnRssBlue], expect: false },
  // Podhome and Epoch Radio are not DeMu since 2026-12-01 (Chad: "Fountain, wavlake,
  // podhome and epoch always get removed"), on /demu and in the DEMU search type alike.
  // Wire: PI's own rows that day. MOOKY is a feed Homegrown Hits plays — still out.
  { label: 'MOOKY on Podhome (7744401)', args: [{ id: 7744401, generator: 'Podhome (https://www.podhome.fm)', url: 'https://serve.podhome.fm/rss/d8048c29-bb4f-4d44-8b26-90551b6d6688' }], expect: false },
  { label: "I Won't Be Late on Epoch Radio, blank generator (7329185)", args: [{ id: 7329185, generator: '', url: 'https://epochradio.com/feed/ben-ginder-group-i-won-39-t-be-late' }], expect: false },
  // NOT FROM THE WIRE: the host half of the Podhome rule, and look-alike hosts.
  { label: 'a feed on podhome.fm under another generator', args: [{ id: 3, generator: 'Something Else', url: 'https://serve.podhome.fm/rss/x' }], expect: false },
  { label: 'a look-alike host is not epochradio.com', args: [{ id: 4, generator: '', url: 'https://notepochradio.com/feed/x' }], expect: true, alsoNaive: true },
  // Epoch's NEW address (Chad, 2026-12-12): epochradio.com/feed/… answers 301 to
  // feeds.epochmusic.xyz/…. Wire: PI 8150406 and 8149954, on prod /demu that day.
  { label: 'DJ Momma TEST on feeds.epochmusic.xyz, blank generator (8150406)', args: [{ id: 8150406, generator: '', url: 'https://feeds.epochmusic.xyz/julie-costello.xml' }], expect: false },
  { label: 'Ainsley Costello on feeds.epochmusic.xyz, blank generator (8149954)', args: [{ id: 8149954, generator: '', url: 'https://feeds.epochmusic.xyz/ainsleycostello.xml' }], expect: false },
  { label: 'a look-alike host is not epochmusic.xyz', args: [{ id: 5, generator: '', url: 'https://notepochmusic.xyz/x.xml' }], expect: true, alsoNaive: true },
  // NOT FROM THE WIRE — a contract vector. PI always sends `generator`, as ""
  // when the feed has none (Cartieradio above), and `buildPodcast` keeps it.
  // An ABSENT field therefore means the wiring broke (a refactor, a slimmer
  // projection, a lane that builds rows another way), and "absent passes"
  // would turn every Wavlake album into DeMu with nothing on screen to say so.
  // Absent FAILS CLOSED: DEMU goes empty, loudly, instead.
  { label: 'generator field absent (broken wiring) fails closed', args: [{ id: 0, url: ROWS.worriedOnFountain.url }], expect: false },
];

const call = (impl, v) => {
  try {
    return impl === 'real' ? isDemuFeed(v.args[0], closedService) : naive(v.args[0]);
  } catch (e) {
    return `threw ${(e && e.message) || e}`;
  }
};

console.log('isDemuFeed — the shipping answer:');
for (const v of vectors) {
  const got = call('real', v);
  if (got !== v.expect) fail(`"${v.label}" — expected ${v.expect}, got ${got}`);
  else ok(v.label);
}

console.log('\nThe replay against naive():');
replayVectors({ vectors, invoke: call, fail });

// ── The platforms that are never DeMu (Chad, 2026-12-01) ──────────────────────
// "Fountain, wavlake, podhome and epoch always get removed". `naive()` is the
// SUBSTRING host test — the obvious build — which a look-alike host fools both
// ways, and which cannot see a Podhome feed on another host by its generator.
{
  const naivePlatform = (row) => {
    const u = String(row.url ?? '').toLowerCase();
    if (/wavlake/i.test(row.generator ?? '')) return 'Wavlake';
    if (u.includes('fountain.fm')) return 'Fountain';
    if (u.includes('podhome.fm')) return 'Podhome';
    if (u.includes('epochradio.com')) return 'Epoch Radio';
    return null;
  };
  const pv = [
    // Wire (PI, 2026-12-01).
    { label: 'MOOKY: Podhome generator on serve.podhome.fm', args: [{ generator: 'Podhome (https://www.podhome.fm)', url: 'https://serve.podhome.fm/rss/d8048c29-bb4f-4d44-8b26-90551b6d6688' }], expect: 'Podhome', alsoNaive: true },
    { label: 'Epoch Radio: blank generator on epochradio.com', args: [{ generator: '', url: 'https://epochradio.com/feed/oceanfront-belief' }], expect: 'Epoch Radio', alsoNaive: true },
    { label: 'Worried on Fountain', args: [ROWS.worriedOnFountain], expect: 'Fountain', alsoNaive: true },
    { label: 'Wavlake QA feed on run.app', args: [ROWS.wavlakeQa], expect: 'Wavlake', alsoNaive: true },
    { label: 'Katherines Wheel on headstarts.uk (MSP)', args: [ROWS.wheelOnMsp], expect: null, alsoNaive: true },
    { label: 'Fiat Is Dead on catbox (Sovereign Feeds)', args: [{ generator: 'Sovereign Feeds', url: 'https://files.catbox.moe/lmpxe8.xml' }], expect: null, alsoNaive: true },
    // NOT FROM THE WIRE: decoys.
    { label: 'Podhome generator on another host', args: [{ generator: 'Podhome (https://www.podhome.fm)', url: 'https://example.com/a.xml' }], expect: 'Podhome' },
    { label: 'a subdomain of epochradio.com', args: [{ generator: '', url: 'https://feeds.epochradio.com/x' }], expect: 'Epoch Radio', alsoNaive: true },
    { label: 'notepochradio.com is not Epoch Radio', args: [{ generator: '', url: 'https://notepochradio.com/feed/x' }], expect: null },
    { label: 'epochradio.com.example.org is not Epoch Radio', args: [{ generator: '', url: 'https://epochradio.com.example.org/feed/x' }], expect: null },
    { label: 'podhome.fm.example.com is not Podhome', args: [{ generator: 'Sovereign Feeds', url: 'https://podhome.fm.example.com/a.xml' }], expect: null },
    { label: 'a path that names epochradio.com is not Epoch Radio', args: [{ generator: '', url: 'https://artist.example/mirror/epochradio.com/feed.xml' }], expect: null },
    { label: '"Podhomer" is not the Podhome generator', args: [{ generator: 'Podhomer 2', url: 'https://example.com/a.xml' }], expect: null, alsoNaive: true },
    // Epoch's new address (Chad, 2026-12-12). Wire: PI 8150406; the rest are decoys.
    { label: 'Epoch: blank generator on feeds.epochmusic.xyz (8150406)', args: [{ generator: '', url: 'https://feeds.epochmusic.xyz/julie-costello.xml' }], expect: 'Epoch Radio' },
    { label: 'Epoch: the bare epochmusic.xyz host, any case', args: [{ generator: '', url: 'https://EpochMusic.XYZ/x.xml' }], expect: 'Epoch Radio' },
    { label: 'Epoch: a named generator on epochmusic.xyz is still Epoch', args: [{ generator: 'Sovereign Feeds', url: 'https://feeds.epochmusic.xyz/x.xml' }], expect: 'Epoch Radio' },
    { label: 'notepochmusic.xyz is not Epoch', args: [{ generator: '', url: 'https://notepochmusic.xyz/x.xml' }], expect: null, alsoNaive: true },
    { label: 'epochmusic.xyz.example.org is not Epoch', args: [{ generator: '', url: 'https://epochmusic.xyz.example.org/x.xml' }], expect: null, alsoNaive: true },
    { label: 'a path that names epochmusic.xyz is not Epoch', args: [{ generator: '', url: 'https://artist.example/mirror/feeds.epochmusic.xyz/x.xml' }], expect: null, alsoNaive: true },
  ];
  const callPlatform = (impl, v) => {
    try { return JSON.stringify(impl === 'real' ? demuPlatformOf(v.args[0]) : naivePlatform(v.args[0])); } catch (e) { return `threw ${(e && e.message) || e}`; }
  };
  console.log('\ndemuPlatformOf — the shipping answer:');
  for (const v of pv) {
    const got = callPlatform('real', v);
    if (got !== JSON.stringify(v.expect)) fail(`"${v.label}" — expected ${v.expect}, got ${got}`);
    else ok(v.label);
  }
  console.log('\ndemuPlatformOf — the replay against naive():');
  replayVectors({ vectors: pv, invoke: callPlatform, fail });
}

// ── The selector: the menu entry, the allowlist, the music half ──────────────
// `lib/util.ts` may not import `lib/demu.ts` (type-only imports there), so the
// lane is composed in the route. The composition below is the route's, over
// the real functions: filter both lanes with the rule, then the shared join.
console.log('\nThe DEMU selector type:');
{
  const MENU = { type: 'demu', label: 'DEMU', noun: 'DeMu albums', placeholder: 'search self-hosted music…' };
  const at = SEARCH_TYPES.findIndex((s) => s.type === 'demu');
  if (JSON.stringify(SEARCH_TYPES[at]) !== JSON.stringify(MENU)) fail(`menu entry is ${JSON.stringify(SEARCH_TYPES[at])}`);
  else ok('the menu entry reads DEMU / DeMu albums / search self-hosted music…');
  if (at !== SEARCH_TYPES.findIndex((s) => s.type === 'music') + 1) fail(`DEMU sits at ${at}, not directly after MUSIC`);
  else ok('DEMU sits directly after MUSIC');

  if (parseSearchType('demu') !== 'demu') fail(`parseSearchType('demu') is ${parseSearchType('demu')}`);
  else ok("parseSearchType('demu') is 'demu'");
  if (parseSearchType('DEMU') !== 'demu') fail(`parseSearchType('DEMU') is ${parseSearchType('DEMU')}`);
  else ok("parseSearchType('DEMU') is 'demu'");

  if (matchesSearchType({ medium: 'music' }, 'demu') !== true) fail('a music row does not match demu');
  else ok('a music row matches demu');
  // "Longy - Everything" (7696544) is Longy's publisher feed, not an album. It
  // is under DEMU only once its feed has said it publishes music (the route's
  // `withPublisherMediums`; Chad, 2026-11-16: "demu publisher should be in music
  // and demu"). Unread, it stays in the PODCASTS residual bucket.
  if (matchesSearchType({ medium: 'publisher' }, 'demu') !== false) fail('an unread publisher row matches demu');
  else ok('an unread publisher row does not match demu');
  if (matchesSearchType({ medium: 'publisher', publisherMediums: ['music'] }, 'demu') !== true) fail('a publisher of music does not match demu');
  else ok('a publisher of music matches demu');

  const music = [
    ROWS.wavlakeAlbum, ROWS.wheelOnWavlake, ROWS.wavlakeQa, ROWS.wheelOnMsp,
    ROWS.worriedOnFountain, ROWS.blankGenerator, ROWS.worriedOnRssBlue,
  ].map((r) => ({ ...r, medium: 'music' }));
  const byterm = [
    { id: 7696544, medium: 'publisher', generator: 'MSP 2.0 - Music Side Project Studio', url: 'https://headstarts.uk/msp/publisher-feeds/longy-everything-publisher-feed.xml' },
    { ...ROWS.worriedOnFountain, medium: 'music' },
    { ...ROWS.wheelOnMsp, medium: 'music' },
  ];
  const keep = (f) => isDemuFeed(f, closedService);
  const ids = mergeSearchLanes(music.filter(keep), byterm.filter(keep), 'demu', 50).map((f) => f.id);
  if (JSON.stringify(ids) !== JSON.stringify([7287540, 46385])) fail(`the DEMU lane returned ${JSON.stringify(ids)}`);
  else ok('the DEMU lane keeps 7287540, 46385: Wavlake, Fountain, RSS Blue and the unread publisher feed out, the repeat deduped');

  // The same lane once both publisher feeds were read. Longy's is self-hosted
  // and stays; DJ Yo!'s (8096868, PI's record per #587: generator "Fountain",
  // 46 `music` children) is MUSIC but not DeMu, so `isDemuFeed` drops it.
  const read = [
    { ...byterm[0], publisherMediums: ['music'] },
    { id: 8096868, medium: 'publisher', generator: 'Fountain', url: 'https://feeds.fountain.fm/RUasFqfffS7e3HGkHo24', publisherMediums: ['music'] },
    ...byterm.slice(1),
  ];
  const readIds = mergeSearchLanes(music.filter(keep), read.filter(keep), 'demu', 50).map((f) => f.id);
  if (JSON.stringify(readIds) !== JSON.stringify([7287540, 46385, 7696544])) fail(`the DEMU lane with read publishers returned ${JSON.stringify(readIds)}`);
  else ok('a read DeMu publisher (7696544) joins the DEMU lane; a Fountain publisher (8096868) does not');
}

// ── The /demu list: roster rows, order, groups, ages, dates, search ──────────
// `now` is a Sunday evening in New York, 02:00 MONDAY in UTC — so a function
// that reads UTC fields puts "now" in the next week, which is exactly the
// mistake the group and age vectors exist to catch.
const now = new Date(2026, 10, 15, 21, 0);
const nowSec = Math.floor(now.getTime() / 1000);
const t = (y, m, d, h = 12, min = 0) => Math.floor(new Date(y, m - 1, d, h, min).getTime() / 1000);
const album = (id, newestItemPubdate, extra = {}) => ({ id, title: `a${id}`, medium: 'music', newestItemPubdate, ...extra });

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// naive() for groups: the same bands, read in UTC.
function naiveGroup(sec) {
  if (sec == null) return 'No date';
  const day = (x) => new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
  const monday = (x) => { const y = day(x); y.setUTCDate(y.getUTCDate() - ((y.getUTCDay() + 6) % 7)); return y; };
  const d = new Date(Math.min(sec, nowSec) * 1000);
  const w = Math.round((monday(now) - monday(d)) / (7 * 864e5));
  const md = (x) => `${MON[x.getUTCMonth()]} ${x.getUTCDate()}`;
  if (w < 8) {
    const s = monday(d);
    const e = new Date(s); e.setUTCDate(s.getUTCDate() + 6);
    const range = s.getUTCMonth() === e.getUTCMonth() ? `${md(s)}–${e.getUTCDate()}` : `${md(s)}–${md(e)}`;
    return w === 0 ? `This week · ${range}` : w === 1 ? `Last week · ${range}` : `Week of ${md(s)}`;
  }
  const start = monday(now); start.setUTCDate(start.getUTCDate() - 49);
  const diff = (start.getUTCFullYear() - d.getUTCFullYear()) * 12 + start.getUTCMonth() - d.getUTCMonth();
  return diff <= 11 ? `${MONTH[d.getUTCMonth()]} ${d.getUTCFullYear()}` : String(d.getUTCFullYear());
}
// naive() for ages: hours inside a day, the way `timeAgo` reads.
function naiveAge(sec) {
  const diff = nowSec - sec;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  const d = Math.floor(diff / 86400);
  if (d === 1) return '1 day';
  if (d < 14) return `${d} days`;
  if (d < 60) return `${Math.floor(d / 7)} weeks`;
  if (d < 365) return `${Math.floor(d / 30)} months`;
  const y = Math.floor(d / 365);
  return y === 1 ? '1 year' : `${y} years`;
}
const naiveDate = (sec) => { const d = new Date(sec * 1000); return `${MON[d.getMonth()]} ${d.getDate()}`; };
const naiveSort = (albums) => [...albums].sort((a, b) => (b.newestItemPubdate ?? 0) - (a.newestItemPubdate ?? 0));
const naiveQuery = (a, q) => (a.title ?? '').includes(q) || (a.author ?? '').includes(q);
const naiveRoster = (rows) => rows.filter((r) => !/wavlake/i.test(r.generator ?? ''));

// The `lemons` pair is a REAL duplicate guid (LNBeats' updateMusicFiles/dupes.json
// lists 7560785 "lemons" and 7216161 "Lemons" under it). Their URLs, generators and
// dates here are stand-ins; the guid, ids and titles are the wire's. The generator is
// a blank stand-in since 2026-11-16, when Fountain left /demu: on Fountain both rows
// would drop as Fountain and the pair would test nothing.
const LEMONS = '27bc3c57-6b47-5029-873d-9876c7ba2f1e';
const ROSTER_IN = [
  ...Object.values(ROWS),
  { id: 7560785, podcastGuid: LEMONS, title: 'lemons', generator: '', url: 'https://example.com/lemons-1.xml', newestItemPubdate: 200 },
  { id: 7216161, podcastGuid: LEMONS, title: 'Lemons', generator: '', url: 'https://example.com/lemons-2.xml', newestItemPubdate: 100 },
  { ...ROWS.worriedOnFountain, id: 1, dead: 1 },
];

const listVectors = [
  // groups
  { kind: 'group', label: 'Sunday morning is this week', args: [t(2026, 11, 15, 10)], expect: 'This week · Nov 9–15' },
  { kind: 'group', label: 'Monday 00:30 is this week', args: [t(2026, 11, 9, 0, 30)], expect: 'This week · Nov 9–15' },
  { kind: 'group', label: 'Sunday 23:30 is last week', args: [t(2026, 11, 8, 23, 30)], expect: 'Last week · Nov 2–8' },
  { kind: 'group', label: 'Monday 03:00 UTC is still Sunday in New York', args: [Date.UTC(2026, 10, 9, 3) / 1000], expect: 'Last week · Nov 2–8' },
  { kind: 'group', label: 'the DST day (Nov 1) stays in its week', args: [t(2026, 11, 1)], expect: 'Week of Oct 26', alsoNaive: true },
  { kind: 'group', label: 'Monday after DST is last week', args: [t(2026, 11, 2, 0, 30)], expect: 'Last week · Nov 2–8' },
  { kind: 'group', label: 'the 8th weekly group', args: [t(2026, 9, 21)], expect: 'Week of Sep 21' },
  { kind: 'group', label: 'one day past the weekly window is a month', args: [t(2026, 9, 20)], expect: 'September 2026', alsoNaive: true },
  { kind: 'group', label: 'the 12th month back', args: [t(2025, 10, 5)], expect: 'October 2025', alsoNaive: true },
  { kind: 'group', label: 'past the 12 months is a year', args: [t(2025, 9, 30)], expect: '2025', alsoNaive: true },
  { kind: 'group', label: 'an old album is its year', args: [t(2024, 6, 1)], expect: '2024', alsoNaive: true },
  { kind: 'group', label: 'no date is the last group', args: [undefined], expect: 'No date', alsoNaive: true },
  { kind: 'group', label: 'a future date counts as now', args: [t(2026, 11, 20)], expect: 'This week · Nov 9–15' },
  // ages
  { kind: 'age', label: 'earlier today', args: [t(2026, 11, 15, 10)], expect: 'today' },
  { kind: 'age', label: 'last night is 1 day', args: [t(2026, 11, 14, 23)], expect: '1 day' },
  { kind: 'age', label: '3 days', args: [t(2026, 11, 12)], expect: '3 days', alsoNaive: true },
  { kind: 'age', label: '13 days', args: [t(2026, 11, 2)], expect: '13 days', alsoNaive: true },
  { kind: 'age', label: '16 days is 2 weeks', args: [t(2026, 10, 30)], expect: '2 weeks', alsoNaive: true },
  { kind: 'age', label: '75 days is 2 months', args: [t(2026, 9, 1)], expect: '2 months', alsoNaive: true },
  { kind: 'age', label: '370 days is 1 year', args: [t(2025, 11, 10)], expect: '1 year', alsoNaive: true },
  { kind: 'age', label: '897 days is 2 years', args: [t(2024, 6, 1)], expect: '2 years', alsoNaive: true },
  { kind: 'age', label: 'a future date is upcoming', args: [t(2026, 11, 20)], expect: 'upcoming' },
  // dates
  { kind: 'date', label: 'this year: month and day', args: [t(2026, 11, 14)], expect: 'Nov 14', alsoNaive: true },
  { kind: 'date', label: 'another year: with the year', args: [t(2024, 6, 1)], expect: 'Jun 1, 2024' },
  // sort
  {
    kind: 'sort',
    label: 'future as now, ties by id desc, no date last',
    args: [[album(1, t(2026, 11, 1)), album(2, t(2026, 11, 20)), album(3, undefined), album(4, t(2026, 11, 14)), album(5, t(2026, 11, 14))]],
    expect: [2, 5, 4, 1, 3],
  },
  // search
  { kind: 'query', label: 'artist, padded', args: [{ title: 'Katherines Wheel', author: 'Longy' }, ' longy '], expect: true },
  { kind: 'query', label: 'title, other case', args: [{ title: 'Katherines Wheel', author: 'Longy' }, 'WHEEL'], expect: true },
  { kind: 'query', label: 'no match', args: [{ title: 'Katherines Wheel', author: 'Longy' }, 'wavlake'], expect: false, alsoNaive: true },
  { kind: 'query', label: 'an empty query matches', args: [{ title: 'Katherines Wheel', author: 'Longy' }, ''], expect: true, alsoNaive: true },
  // roster
  {
    kind: 'roster',
    label: 'roster drops Wavlake, Fountain, closed, dead and the older duplicate guid',
    args: [ROSTER_IN],
    // 7520866 (Worried, on Fountain) left with Chad's option B, 2026-11-16.
    expect: { ids: [46385, 7287540, 7560785], allMusic: true, generatorKeys: 0 },
  },
];

const runList = (impl, v) => {
  const real = impl === 'real';
  switch (v.kind) {
    case 'group':
      return real ? demuGroups([album(9, v.args[0])], now)[0]?.label : naiveGroup(v.args[0]);
    case 'age': return real ? demuAge(v.args[0], now) : naiveAge(v.args[0]);
    case 'date': return real ? demuDateLabel(v.args[0], now) : naiveDate(v.args[0]);
    case 'sort': return (real ? sortDemuAlbums(v.args[0], nowSec) : naiveSort(v.args[0])).map((a) => a.id);
    case 'query': return real ? matchesDemuQuery(v.args[0], v.args[1]) : naiveQuery(v.args[0], v.args[1]);
    case 'roster': {
      const out = real ? demuRosterRows(v.args[0], closedService) : naiveRoster(v.args[0]);
      return {
        ids: out.map((a) => a.id).sort((a, b) => a - b),
        allMusic: out.every((a) => a.medium === 'music'),
        generatorKeys: out.filter((a) => 'generator' in a).length,
      };
    }
  }
};
const callList = (impl, v) => {
  try { return JSON.stringify(runList(impl, v)); } catch (e) { return `threw ${(e && e.message) || e}`; }
};

console.log('\nThe /demu list — the shipping answer:');
for (const v of listVectors) {
  const got = callList('real', v);
  if (got !== JSON.stringify(v.expect)) fail(`"${v.label}" — expected ${JSON.stringify(v.expect)}, got ${got}`);
  else ok(v.label);
}
console.log('\nThe /demu list — the replay against naive():');
replayVectors({ vectors: listVectors, invoke: callList, fail });
// ── An answer that read nothing is NOT an empty roster ───────────────────────
// `null` is "do not cache, say could-not-load"; `[]` would be cached for six
// hours and rendered as "0 DeMu albums" (final review, 2026-11-15). The naive
// is the code that shipped first: a malformed body flattened into `[]`.
const naiveFromPi = (data) => demuRosterRows(Array.isArray(data?.feeds) ? data.feeds : [], closedService);
const piVectors = [
  { label: 'no body', args: [null], expect: null },
  { label: 'no feeds field (a schema change)', args: [{ status: 'true' }], expect: null },
  { label: 'feeds is not a list', args: [{ feeds: {} }], expect: null },
  { label: 'an empty feeds list', args: [{ feeds: [] }], expect: null },
  { label: 'rows without generator (PI dropped the field) all fail closed', args: [{ feeds: [{ id: 1, url: ROWS.worriedOnFountain.url }, { id: 2, url: ROWS.wheelOnMsp.url }] }], expect: null },
  // 7520866 (Worried, on Fountain) left with Chad's option B, 2026-11-16.
  { label: 'a real answer keeps its DeMu rows', args: [{ feeds: Object.values(ROWS) }], expect: [7287540, 46385], alsoNaive: true },
];
const callPi = (impl, v) => {
  try {
    const out = impl === 'real' ? demuRosterFromPi(v.args[0], closedService) : naiveFromPi(v.args[0]);
    return JSON.stringify(out === null ? null : out.map((a) => a.id).sort((a, b) => a - b));
  } catch (e) { return `threw ${(e && e.message) || e}`; }
};
console.log('\ndemuRosterFromPi — the shipping answer:');
for (const v of piVectors) {
  const want = JSON.stringify(v.expect === null ? null : [...v.expect].sort((a, b) => a - b));
  const got = callPi('real', v);
  if (got !== want) fail(`"${v.label}" — expected ${want}, got ${got}`);
  else ok(v.label);
}
console.log('\ndemuRosterFromPi — the replay against naive():');
replayVectors({ vectors: piVectors, invoke: callPi, fail });

// ── Chad's rule: a feed without <podcast:value> is not on /demu ──────────────
// (2026-11-16: "Remove anything that doesn't have <podcast:value>".) Podcast
// Index's music list carries no value field, so the roster asks two sources:
// the static file of every feed with a value block, and — for feeds the file
// does not list yet — the live batch call, whose `valueBlock` is a JSON STRING
// or null. Fixtures: the batch answer of 2026-11-16 (UXRZONE null, Radio 1
// Timemachine keysend, DJ Yo! lnaddress) and the static file's object shape.
const VB_RADIO1 = '{"model":{"type":"lightning","method":"keysend"},"destinations":[{"name":"Radio 1 Rocks","type":"node","address":"hello@radio1.rocks","split":100}]}';
const VB_DJYO = '{"model":{"type":"lightning","method":"lnaddress"},"destinations":[{"name":"djyo@fountain.fm","type":"lnaddress","address":"djyo@fountain.fm","split":90},{"name":"Fountain","type":"lnaddress","address":"boostbot@fountain.fm","split":10}]}';
const naiveHasValue = (v) => v != null && v !== '';
const valueVectors = [
  { label: 'UXRZONE: valueBlock null', args: [null], expect: false, alsoNaive: true },
  { label: 'Radio 1 Timemachine: a keysend block (a JSON string)', args: [VB_RADIO1], expect: true, alsoNaive: true },
  { label: 'DJ Yo!: an lnaddress block (a JSON string)', args: [VB_DJYO], expect: true, alsoNaive: true },
  { label: 'the static file shape: an object', args: [JSON.parse(VB_DJYO)], expect: true, alsoNaive: true },
  { label: 'a block with no destinations is no value block', args: ['{"model":{"type":"lightning","method":"keysend"},"destinations":[]}'], expect: false },
  { label: 'an unreadable string is no value block', args: ['{not json'], expect: false },
  { label: 'the string "null" is no value block', args: ['null'], expect: false },
];
const callValue = (impl, v) => {
  try { return JSON.stringify(impl === 'real' ? hasValueBlock(v.args[0]) : naiveHasValue(v.args[0])); } catch (e) { return `threw ${(e && e.message) || e}`; }
};
console.log('\nhasValueBlock — the shipping answer:');
for (const v of valueVectors) {
  const got = callValue('real', v);
  if (got !== JSON.stringify(v.expect)) fail(`"${v.label}" — expected ${v.expect}, got ${got}`);
  else ok(v.label);
}
console.log('\nhasValueBlock — the replay against naive():');
replayVectors({ vectors: valueVectors, invoke: callValue, fail });

console.log('\nThe value filter over the roster:');
{
  // Ids and guids from the 2026-11-16 list: 4827093 Radio 1 Timemachine (in the
  // file), 7982024 UXRZONE (in neither), 8115349 I Don't Wanna Leave (newer than
  // the file; the batch says value), 7287540 Longy (in the file).
  const albums = [
    album(4827093, 1, { podcastGuid: '2ad45cc1-f1ff-57f5-bb84-c2c0a9b21fbe' }),
    album(7982024, 2, { podcastGuid: '01f38143-ea31-5285-9dc2-0878d2097b3b' }),
    album(8115349, 3, { podcastGuid: 'AAAA0000-0000-0000-0000-000000000001' }),
    album(7287540, 4, { podcastGuid: 'bbbb0000-0000-0000-0000-000000000002' }),
  ];
  const inFile = new Set([4827093, 7287540]);
  const gaps = demuValueGaps(albums, inFile);
  if (JSON.stringify(gaps) !== JSON.stringify(['01f38143-ea31-5285-9dc2-0878d2097b3b', 'aaaa0000-0000-0000-0000-000000000001'])) {
    fail(`demuValueGaps asks for ${JSON.stringify(gaps)}`);
  } else ok('demuValueGaps asks only for feeds the file does not list, guids lower-cased');
  const batch = new Map([['01f38143-ea31-5285-9dc2-0878d2097b3b', false], ['aaaa0000-0000-0000-0000-000000000001', true]]);
  const kept = keepWithValue(albums, inFile, batch).map((a) => a.id).sort((a, b) => a - b);
  if (JSON.stringify(kept) !== JSON.stringify([4827093, 7287540, 8115349])) fail(`keepWithValue kept ${JSON.stringify(kept)}`);
  else ok('keepWithValue keeps the file’s feeds and the batch’s yes; drops UXRZONE');
  const unasked = keepWithValue(albums, inFile, new Map()).map((a) => a.id).sort((a, b) => a - b);
  if (JSON.stringify(unasked) !== JSON.stringify([4827093, 7287540])) fail(`keepWithValue without a batch answer kept ${JSON.stringify(unasked)}`);
  else ok('a feed nobody answered for is not kept (no value proven)');

  // A block on an ITEM counts (Chad, 2026-12-01: "no valueblock and it gets removed";
  // bob: the feed itself, channel or item). Wire: Fiat Is Dead (8104323, Sovereign
  // Feeds) is in neither channel source, and PI's /episodes/byfeedid gives its track a
  // keysend `value` to Sovereign Frequency. `items` is keyed by PI id.
  const fiat = album(8104323, 5, { podcastGuid: '1a49e5a6-d9c0-5c59-bbcd-a36d4e685244' });
  const withItems = keepWithValue([...albums, fiat], inFile, batch, new Map([[8104323, true], [7982024, false]])).map((a) => a.id).sort((a, b) => a - b);
  if (JSON.stringify(withItems) !== JSON.stringify([4827093, 7287540, 8104323, 8115349])) fail(`keepWithValue with item answers kept ${JSON.stringify(withItems)}`);
  else ok('keepWithValue keeps an item-level payer (Fiat Is Dead); an item "no" (UXRZONE) still goes');

  // Who is asked per item: no channel proof, not skipped. Guid-less too (asked by id).
  const asked = demuItemValueGaps(
    [...albums, fiat, album(9, 6), album(10, 7, { podcastGuid: 'ABCD0000-0000-0000-0000-00000000000A' })],
    inFile, batch, new Set(['abcd0000-0000-0000-0000-00000000000a']),
  ).map((a) => a.id);
  if (JSON.stringify(asked) !== JSON.stringify([7982024, 8104323, 9])) fail(`demuItemValueGaps asked ${JSON.stringify(asked)}`);
  else ok('demuItemValueGaps asks the feeds no channel source proved (a batch "no" too, a guid-less one too); not the file, a batch yes, or a skipped guid');
}

// ── The hide list → never shown; no feed is beyond its reach ─────────────────
// Chad, 2026-11-16: "Radio shows should be removed", "A hide list is a good idea".
// Until 2026-12-01 a feed Homegrown Hits plays ("Items that match the remote items
// in the Homegrown Hits feed [are] what we are looking to show here", 2026-11-16)
// beat the hide list and the older-copy step. Chad, 2026-12-01: "hh remove the
// rule" — a played feed now follows every rule like any other feed, and the
// roster no longer reads the show's feed. The vectors below that named the
// exception now pin its absence: the rule changed, not the code under test.
console.log('\nThe hide list:');
{
  // 4827093 Radio 1 Timemachine (value, HIDDEN); 7744401 MOOKY (no channel value, a
  // block on its item); 7982024 UXRZONE (no value); 7287540 Longy (value); 1 a feed
  // with a value block that Homegrown Hits plays and that is also on the hide list;
  // 2 a feed Homegrown Hits plays with no value block anywhere.
  // Until 2026-12-01 a played feed was shown with or without a value block, so 2 was
  // shown and MOOKY by being played alone. Chad, 2026-12-01: "no valueblock and it gets
  // removed", then "hh remove the rule": 1 was kept as played until then, and goes now.
  // `played` is still passed, as an old caller would: keepForDemu ignores it.
  const albums = [
    album(4827093, 1, { podcastGuid: '2ad45cc1-f1ff-57f5-bb84-c2c0a9b21fbe' }),
    album(7744401, 2, { podcastGuid: 'cccc0000-0000-0000-0000-000000000003' }),
    album(7982024, 3, { podcastGuid: '01f38143-ea31-5285-9dc2-0878d2097b3b' }),
    album(7287540, 4, { podcastGuid: 'bbbb0000-0000-0000-0000-000000000002' }),
    album(1, 5, { podcastGuid: 'dddd0000-0000-0000-0000-000000000004' }),
  ];
  const kept = keepForDemu([...albums, album(2, 6, { podcastGuid: 'dddd0000-0000-0000-0000-000000000005' })], {
    valueIds: new Set([4827093, 7287540, 1]),
    batch: new Map([['dddd0000-0000-0000-0000-000000000005', false]]),
    items: new Map([[7744401, true], [2, false]]),
    played: new Set(['cccc0000-0000-0000-0000-000000000003', 'bbbb0000-0000-0000-0000-000000000002', 'dddd0000-0000-0000-0000-000000000004', 'dddd0000-0000-0000-0000-000000000005']),
    hidden: new Set(['2ad45cc1-f1ff-57f5-bb84-c2c0a9b21fbe', 'dddd0000-0000-0000-0000-000000000004']),
  }).map((a) => a.id).sort((a, b) => a - b);
  if (JSON.stringify(kept) !== JSON.stringify([7287540, 7744401])) fail(`keepForDemu kept ${JSON.stringify(kept)}`);
  else ok('keepForDemu: a value block always (channel or item); hidden beats a value block, also for a feed Homegrown Hits plays (2026-12-01)');

  const gaps = demuValueGaps(albums, new Set([4827093, 7287540]), new Set(['cccc0000-0000-0000-0000-000000000003', 'dddd0000-0000-0000-0000-000000000004']));
  if (JSON.stringify(gaps) !== JSON.stringify(['01f38143-ea31-5285-9dc2-0878d2097b3b'])) fail(`demuValueGaps with a skip set asks for ${JSON.stringify(gaps)}`);
  else ok('demuValueGaps skips the guids it is told are decided (the roster passes every hidden feed)');

  // The hide list itself: lower-case unique guids, a title and a reason each.
  // Until 2026-12-01 it also had to name no feed Homegrown Hits plays, because such a
  // line did nothing; now a line hides a played feed like any other.
  const guids = DEMU_HIDE_LIST.map((h) => h.guid);
  const wellFormed = DEMU_HIDE_LIST.every((h) => /^[0-9a-f-]{36}$/.test(h.guid) && h.title && h.reason);
  if (!wellFormed || new Set(guids).size !== guids.length) fail('the hide list has a malformed or repeated entry');
  else ok(`the hide list: ${guids.length} entries, lower-case unique guids, each with a title and a reason`);

  // Chad, 2026-11-16: "Any feed made by MSP gets shown." Both MSP generator
  // spellings from the wire; a hide-list line still wins (DJ Criket's mixes are
  // MSP-made and Chad hid them by name) — nothing beats the list (2026-12-01).
  const msp = mspFeedGuids([
    { id: 7929072, podcastGuid: '9D75EDEC-139E-41A8-8ADD-EE146993E15B', generator: 'MSP 2.0 - Music Side Project Studio' },
    { id: 7287540, podcastGuid: 'bbbb0000-0000-0000-0000-000000000002', generator: 'Music Side Project Studio' },
    { id: 8099814, podcastGuid: 'be51bf9f-4350-4f79-896a-e9328b3c332b', generator: 'MSP 2.0 - Music Side Project Studio' },
    { id: 7520866, podcastGuid: 'eeee0000-0000-0000-0000-000000000005', generator: 'Fountain' },
    { id: 7353237, podcastGuid: 'ffff0000-0000-0000-0000-000000000006', generator: 'Sovereign Feeds' },
  ]);
  if (JSON.stringify([...msp].sort()) !== JSON.stringify(['9d75edec-139e-41a8-8add-ee146993e15b', 'bbbb0000-0000-0000-0000-000000000002', 'be51bf9f-4350-4f79-896a-e9328b3c332b'])) {
    fail(`mspFeedGuids gave ${JSON.stringify([...msp])}`);
  } else ok('mspFeedGuids: both MSP generator spellings, lower-cased; Fountain and Sovereign Feeds are not MSP');
  // NOT FROM THE WIRE: Chad names three more spellings ("MSP or MSP 2.0 or MSP
  // Studio would be in the generator tag"); PI held none of them on 2026-11-16.
  // "MSP" is matched as a WORD, so a tool whose name merely starts with it is not.
  const spelled = mspFeedGuids([
    { id: 1, podcastGuid: 'a0000000-0000-0000-0000-000000000001', generator: 'MSP' },
    { id: 2, podcastGuid: 'a0000000-0000-0000-0000-000000000002', generator: 'MSP 2.0' },
    { id: 3, podcastGuid: 'a0000000-0000-0000-0000-000000000003', generator: 'MSP Studio' },
    { id: 4, podcastGuid: 'a0000000-0000-0000-0000-000000000004', generator: 'MSPodcaster 1.2' },
  ]);
  if (JSON.stringify([...spelled].sort()) !== JSON.stringify(['a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000003'])) {
    fail(`mspFeedGuids on Chad's spellings gave ${JSON.stringify([...spelled])}`);
  } else ok('mspFeedGuids: "MSP", "MSP 2.0", "MSP Studio" are MSP; "MSPodcaster" is not');
  // Until 2026-12-01 an MSP feed was shown without a value block (Phase 2, the one
  // such album). Chad, 2026-12-01: "no valueblock and it gets removed" — no exception,
  // so keepForDemu takes no MSP set now (an old caller's `msp` is ignored).
  const mspKept = keepForDemu(
    [album(7929072, 1, { podcastGuid: '9d75edec-139e-41a8-8add-ee146993e15b' }), album(8099814, 2, { podcastGuid: 'be51bf9f-4350-4f79-896a-e9328b3c332b' })],
    { valueIds: new Set([8099814]), batch: new Map([['9d75edec-139e-41a8-8add-ee146993e15b', false]]), items: new Map([[7929072, false]]), hidden: new Set(['be51bf9f-4350-4f79-896a-e9328b3c332b']), msp },
  ).map((a) => a.id);
  if (JSON.stringify(mspKept) !== JSON.stringify([])) fail(`keepForDemu with MSP kept ${JSON.stringify(mspKept)}`);
  else ok('an MSP feed without a value block is NOT shown (Phase 2, 2026-12-01); a hidden MSP feed is not either (DJ Criket)');

  // LNBeats' allowFeed() (thebells1111/lnbeats, src/old_routes/+layout.svelte), Chad
  // 2026-11-16: "Can we add the lnbeats allowfeed() list here also?" Its ids map to
  // guids (PI, 2026-11-16); its two authors hide by name, so a NEW feed of theirs stays
  // off too. Wire: 6801467 is one of the 13 Board Game Design Lab archives on the second
  // guid, author "Gabe Barrett", with a value block in this vector.
  const lnbeats = ['27293ad7-c199-5047-8135-a864fb546492', 'c64fab29-66bf-56da-a7f3-c2a11f37f526',
    'aa9471ed-f45b-5a15-9e72-9b4ea6f6af3b', 'c9c7bad3-4712-514e-9ebd-d1e208fa1b76', '3e7c4f6a-9f9e-5b13-8d8a-eb053b35d377'];
  const missing = lnbeats.filter((g) => !guids.includes(g));
  if (missing.length) fail(`the hide list lacks LNBeats' allowFeed() feeds ${JSON.stringify(missing)}`);
  else ok("the hide list carries every LNBeats allowFeed() feed still in Podcast Index");
  if (JSON.stringify([...DEMU_HIDE_AUTHORS].sort()) !== JSON.stringify(['Gabe Barrett', '小杉毅誉大'])) {
    fail(`DEMU_HIDE_AUTHORS is ${JSON.stringify(DEMU_HIDE_AUTHORS)}`);
  } else ok("DEMU_HIDE_AUTHORS is LNBeats' two authors");
  // Album 3 is played by Homegrown Hits: until 2026-12-01 that kept it ("hh remove
  // the rule"); `played` is still passed, as an old caller would, and is ignored.
  const byAuthor = keepForDemu(
    [
      album(6801467, 1, { podcastGuid: 'eeee0000-0000-0000-0000-00000000000a', author: 'Gabe Barrett' }),
      album(2, 2, { podcastGuid: 'eeee0000-0000-0000-0000-00000000000b', author: ' 小杉毅誉大 ' }),
      album(3, 3, { podcastGuid: 'eeee0000-0000-0000-0000-00000000000c', author: 'Gabe Barrett' }),
      album(4, 4, { podcastGuid: 'eeee0000-0000-0000-0000-00000000000d', author: 'Gabe Barrett Jr' }),
    ],
    {
      valueIds: new Set([6801467, 2, 3, 4]), batch: new Map(),
      played: new Set(['eeee0000-0000-0000-0000-00000000000c']), hidden: new Set(),
      hiddenAuthors: new Set(DEMU_HIDE_AUTHORS),
    },
  ).map((a) => a.id);
  if (JSON.stringify(byAuthor) !== JSON.stringify([4])) fail(`keepForDemu by author kept ${JSON.stringify(byAuthor)}`);
  else ok('a hidden author is off even with a value block (trimmed, exact name), also a feed Homegrown Hits plays (2026-12-01); a longer name is not that author');

  // Until 2026-12-01 an album shown without a value block (MOOKY, Homegrown Hits plays
  // it; Phase 2, MSP made it) stayed, stamped `valueMissing`. Chad, 2026-12-01: "no
  // valueblock and it gets removed" — so neither stays without an answer that proves a
  // block, an unanswered played feed (6) goes, and nothing is stamped any more.
  const flagged = keepForDemu(
    [
      album(7744401, 1, { podcastGuid: 'cccc0000-0000-0000-0000-000000000003' }), // played, batch: no
      album(7929072, 2, { podcastGuid: '9d75edec-139e-41a8-8add-ee146993e15b' }), // MSP, batch: no
      album(7287540, 3, { podcastGuid: 'bbbb0000-0000-0000-0000-000000000002' }), // played, in the value file
      album(5, 4, { podcastGuid: 'cccc0000-0000-0000-0000-000000000005' }), // played, batch: yes
      album(6, 5, { podcastGuid: 'cccc0000-0000-0000-0000-000000000006' }), // played, batch never answered
      album(8115349, 6, { podcastGuid: 'dddd0000-0000-0000-0000-000000000008' }), // value rule only
    ],
    {
      valueIds: new Set([7287540, 8115349]),
      batch: new Map([
        ['cccc0000-0000-0000-0000-000000000003', false],
        ['9d75edec-139e-41a8-8add-ee146993e15b', false],
        ['cccc0000-0000-0000-0000-000000000005', true],
      ]),
      played: new Set(['cccc0000-0000-0000-0000-000000000003', 'bbbb0000-0000-0000-0000-000000000002',
        'cccc0000-0000-0000-0000-000000000005', 'cccc0000-0000-0000-0000-000000000006']),
      hidden: new Set(),
      msp: new Set(['9d75edec-139e-41a8-8add-ee146993e15b']),
    },
  );
  const marks = JSON.stringify(flagged.map((a) => [a.id, a.valueMissing === true]));
  const wantMarks = JSON.stringify([[7287540, false], [5, false], [8115349, false]]);
  if (marks !== wantMarks) fail(`valueMissing marks ${marks}`);
  else ok('no exception: a batch "no" (MOOKY, Phase 2) and an unanswered played feed go; a value-file feed and a batch yes stay; nothing is stamped');
  const gapsKeepPlayed = demuValueGaps(
    [album(7744401, 1, { podcastGuid: 'cccc0000-0000-0000-0000-000000000003' }), album(4827093, 2, { podcastGuid: '2ad45cc1-f1ff-57f5-bb84-c2c0a9b21fbe' })],
    new Set(), new Set(['2ad45cc1-f1ff-57f5-bb84-c2c0a9b21fbe']),
  );
  if (JSON.stringify(gapsKeepPlayed) !== JSON.stringify(['cccc0000-0000-0000-0000-000000000003'])) fail(`demuValueGaps asked ${JSON.stringify(gapsKeepPlayed)}`);
  else ok('a played feed outside the value file is still asked about (it needs a block now); a hidden one is not');

  // PI's value data is CHANNEL-level. MOOKY (Podhome, 2026-11-16) carries its block on
  // the ITEM, so PI says "none" while the track pays two recipients. The feed's own RSS
  // decides: any <podcast:value>, channel or item. Wire: MOOKY's item block, trimmed.
  const vectors = [
    ['item-level block (MOOKY)', '<rss><channel><title>MOOKY</title><item><title>t</title><podcast:value type="lightning" method="lnaddress" suggested="0.00004200000"><podcast:valueRecipient name="mooky@fountain.fm" type="node" address="03b6" split="75"/></podcast:value></item></channel></rss>', true],
    ['channel-level block', '<rss><channel><podcast:value type="lightning" method="keysend"><podcast:valueRecipient address="03b6" split="1"/></podcast:value><item/></channel></rss>', true],
    ['self-closing block', '<rss><channel><podcast:value type="lightning" method="keysend" /></channel></rss>', true],
    ['no block (Phase 2)', '<rss><channel><title>Phase 2</title><item><title>t</title><enclosure url="https://x/a.mp3"/></item></channel></rss>', false],
    ['only a valueTimeSplit (not a value block)', '<rss><channel><item><podcast:valueTimeSplit startTime="1" duration="2" remotePercentage="90"><podcast:remoteItem feedGuid="x"/></podcast:valueTimeSplit></item></channel></rss>', false],
    ['only a stray valueRecipient', '<rss><channel><podcast:valueRecipient address="03b6" split="1"/></channel></rss>', false],
  ];
  for (const [name, xml, want] of vectors) {
    if (feedHasValueTag(xml) !== want) fail(`feedHasValueTag: ${name} gave ${!want}`);
    else ok(`feedHasValueTag: ${name} → ${want}`);
  }
  const confirmed = confirmValueMissing(
    [
      { ...album(7744401, 1, { podcastGuid: 'cccc0000-0000-0000-0000-000000000003' }), valueMissing: true }, // RSS: item block
      { ...album(7929072, 2, { podcastGuid: '9d75edec-139e-41a8-8add-ee146993e15b' }), valueMissing: true }, // RSS: none
      { ...album(9, 3, { podcastGuid: 'cccc0000-0000-0000-0000-000000000009' }), valueMissing: true }, // RSS unreadable
      album(8115349, 4, { podcastGuid: 'dddd0000-0000-0000-0000-000000000008' }), // never marked
    ],
    new Map([
      ['cccc0000-0000-0000-0000-000000000003', true],
      ['9d75edec-139e-41a8-8add-ee146993e15b', false],
      ['cccc0000-0000-0000-0000-000000000009', null],
    ]),
  );
  const cmarks = JSON.stringify(confirmed.map((a) => [a.id, a.valueMissing === true]));
  if (cmarks !== JSON.stringify([[7744401, false], [7929072, true], [9, false], [8115349, false]])) fail(`confirmValueMissing gave ${cmarks}`);
  else ok('confirmValueMissing: the stamp stays only when the RSS was read and has no <podcast:value> (Phase 2); item-level (MOOKY) and unreadable lose it');
}

// ── Fountain is not on /demu (Chad, 2026-11-16, option B) ─────────────────────
// "Can we also hide fountain hosted feeds?" — all of them, even the 74 Homegrown
// Hits plays, so the drop happens in the roster, before keepForDemu's played rule
// (that rule itself went on 2026-12-01: "hh remove the rule").
// "Fountain hosted": generator Fountain OR a feed on fountain.fm (364 and 364, the
// same albums that day). The DEMU search type drops them too ("Fountain needs
// removed there too"), so both read one rule: isDemuFeed → isFountainFeed.
console.log('\nFountain off /demu:');
{
  const rows = demuRosterRows([
    { id: 8115349, podcastGuid: 'f1', title: "I Don't Wanna Leave", generator: 'Fountain', url: 'https://feeds.fountain.fm/keSrIDz6ehktUeJjXm1z', newestItemPubdate: 9 },
    { id: 2, podcastGuid: 'f2', title: 'x', generator: 'Something Else', url: 'https://feeds.fountain.fm/abc', newestItemPubdate: 8 },
    { id: 3, podcastGuid: 'f3', title: 'y', generator: 'Fountain', url: 'https://example.com/y.xml', newestItemPubdate: 7 },
    { id: 4, podcastGuid: 'f4', title: 'z', generator: '', url: 'https://notfountain.fm.example.com/z.xml', newestItemPubdate: 6 },
    { id: 7287540, podcastGuid: 'f5', title: 'Katherines Wheel', generator: 'Music Side Project Studio', url: 'https://headstarts.uk/msp/x.xml', newestItemPubdate: 5 },
  ], () => null).map((a) => a.id);
  if (JSON.stringify(rows) !== JSON.stringify([4, 7287540])) fail(`demuRosterRows kept ${JSON.stringify(rows)}`);
  else ok('the roster drops a Fountain generator or a fountain.fm feed; a look-alike host and MSP stay');
  // The search lane reads the same rule: a Fountain album is not DeMu there either.
  if (isDemuFeed({ generator: 'Fountain', url: 'https://feeds.fountain.fm/x' }, () => null)) fail('isDemuFeed (the DEMU search type) still counts Fountain');
  else ok('isDemuFeed (the DEMU search type) drops Fountain too');
}

// ── Podhome and Epoch Radio off /demu (Chad, 2026-12-01) ─────────────────────
// "Fountain, wavlake, podhome and epoch always get removed" — like Fountain, in the
// roster, so a feed Homegrown Hits plays goes too, and BEFORE one row per guid: an
// album whose newest record is on a platform keeps its record elsewhere. That is why
// the 2026-11-30 preview counted 528 where a subtraction gave 526.
console.log('\nPodhome and Epoch Radio off /demu:');
{
  const rows = demuRosterRows([
    // Wire (PI, 2026-12-01).
    { id: 7744401, podcastGuid: 'd8048c29-bb4f-4d44-8b26-90551b6d6688', title: 'MOOKY', generator: 'Podhome (https://www.podhome.fm)', url: 'https://serve.podhome.fm/rss/d8048c29-bb4f-4d44-8b26-90551b6d6688', newestItemPubdate: 9 },
    { id: 7329185, podcastGuid: 'd67fbf49-8e94-5a7b-8cae-e006f7512213', title: "I Won't Be Late", generator: '', url: 'https://epochradio.com/feed/ben-ginder-group-i-won-39-t-be-late', newestItemPubdate: 8 },
    // NOT FROM THE WIRE: one guid on two hosts — the newer record on Epoch Radio.
    { id: 2, podcastGuid: 'g2', title: 'same album, newer, on Epoch', generator: '', url: 'https://epochradio.com/feed/same', newestItemPubdate: 7 },
    { id: 3, podcastGuid: 'G2', title: 'same album, older, self-hosted', generator: 'Sovereign Feeds', url: 'https://artist.example/feed.xml', newestItemPubdate: 6 },
    { id: 4, podcastGuid: 'g4', title: 'look-alike', generator: '', url: 'https://notepochradio.com/feed/x', newestItemPubdate: 5 },
    // Wire (PI, 2026-12-12): Epoch's new address, on prod /demu that day.
    { id: 8150406, podcastGuid: '00e6483f-4dbf-47c0-870e-3a50a95c257a', title: 'DJ Momma TEST ONLY DO NOT USE', generator: '', url: 'https://feeds.epochmusic.xyz/julie-costello.xml', newestItemPubdate: 4 },
  ], () => null).map((a) => a.id);
  if (JSON.stringify(rows) !== JSON.stringify([3, 4])) fail(`demuRosterRows kept ${JSON.stringify(rows)}`);
  else ok('the roster drops Podhome and Epoch Radio before one row per guid: the self-hosted record of a shared guid stays; a look-alike host stays');
}

// ── The generator mark: Chad's list of DeMu tools (2026-12-01) ────────────────
// "the gen tag is also used as proof its self hosted and ill add to that list as we
// go". `naive()` is an exact match on the four tag strings bob named — the obvious
// build — which misses every DeMu template tag, since each names its maker first.
// Wire: the generator strings of the live DeMu feeds, 2026-12-01.
console.log('\nThe generator mark:');
{
  const naiveMark = (g) => {
    if (['Sovereign Feeds', 'Music Side Project Studio', 'MSP 2.0 - Music Side Project Studio'].includes(g) || g.startsWith('Music Index Studio')) return 'tool';
    if (g.startsWith('Podhome') || g.startsWith('Blubrry')) return 'platform';
    return 'check';
  };
  const gv = [
    ['Music Side Project Studio', 'tool', true],
    ['MSP 2.0 - Music Side Project Studio', 'tool', true],
    ['Sovereign Feeds', 'tool', true],
    ['Music Index Studio 0.1.0-rc.32', 'tool', true],
    ['Handcrafted by Christian Leuenberg from Demu Open Source Template v0.1.1', 'tool'],
    ['Handcrafted from Demu Open Source Template v0.1.1 by The Ohm', 'tool'],
    ["Modified by Robert Willey from Sir Spencer's Demu Open Source Template v0.1.1", 'tool'],
    ['Podhome (https://www.podhome.fm)', 'platform', true],
    ['Blubrry Account Management: https://www.blubrry.com/', 'platform', true],
    // PI's tag for haciendoelsueco.com: Blubrry's WordPress plugin on the artist's own site.
    ['Blubrry PowerPress/11.9.2', 'check'],
    // On no list yet: still shown, marked "check".
    ['Sunami', 'check', true],
    ['sovereign-music-feed-generator', 'check', true],
    ['Castopod - https://castopod.org/', 'check', true],
    ['Dave Jones (by hand)', 'check', true],
    ['', 'check', true],
    // NOT FROM THE WIRE: Chad's MSP spellings (2026-11-16), whole words only, any case.
    ['MSP Studio', 'tool'],
    ['msp 2.0', 'tool'],
    ['MSPodcaster 1.2', 'check', true],
    ['Music Index Studios', 'check'],
    ['  sovereign feeds  ', 'tool'],
  ].map(([g, expect, alsoNaive]) => ({ label: `${JSON.stringify(g)} → ${expect}`, args: [g], expect, ...(alsoNaive ? { alsoNaive } : {}) }));
  const callMark = (impl, v) => {
    try { return impl === 'real' ? demuGenMark(v.args[0]) : naiveMark(v.args[0]); } catch (e) { return `threw ${(e && e.message) || e}`; }
  };
  for (const v of gv) {
    const got = callMark('real', v);
    if (got !== v.expect) fail(`demuGenMark ${v.label}: got ${got}`);
    else ok(`demuGenMark ${v.label}`);
  }
  console.log('\nThe generator mark — the replay against naive():');
  replayVectors({ vectors: gv, invoke: callMark, fail });

  // The badge and the mark read one generator two ways; they must not disagree. An MSP
  // or Sovereign Feeds badge is a tool on Chad's list; a Podhome badge is a platform.
  const sample = gv.map((v) => v.args[0]).concat(['MSP', 'MSP 2.0', 'Fountain', 'Wavlake']);
  const disagree = sample.filter((g) => {
    const app = demuAppOf(g);
    const mark = demuGenMark(g);
    return ((app === 'msp' || app === 'mspclassic' || app === 'sovereign') && mark !== 'tool') || (app === 'podhome' && mark !== 'platform');
  });
  if (disagree.length) fail(`the badge and the mark disagree on ${JSON.stringify(disagree)}`);
  else ok('every MSP (2.0 or classic) or Sovereign Feeds badge is a tool mark, every Podhome badge a platform mark');

  // The lists stay well formed: words, a known `where`, a note; no line twice; no line
  // on both lists. A one-line PR from Chad adds a tool, and this is what checks it.
  const all = [...DEMU_TOOL_GENERATORS, ...DEMU_PLATFORM_GENERATORS];
  const bad = all.filter((l) => !l.words?.trim() || !['start', 'anywhere'].includes(l.where) || !l.note?.trim());
  const words = all.map((l) => l.words.trim().toLowerCase());
  if (bad.length) fail(`a generator line is malformed: ${JSON.stringify(bad)}`);
  else if (new Set(words).size !== words.length) fail(`a generator line is repeated: ${JSON.stringify(words)}`);
  else ok(`the generator lists: ${DEMU_TOOL_GENERATORS.length} tools, ${DEMU_PLATFORM_GENERATORS.length} platforms, each with words, a place and a note, none twice`);
  const crossed = DEMU_PLATFORM_GENERATORS.filter((p) => DEMU_TOOL_GENERATORS.some((t) => generatorMatches(p.words, t)));
  if (crossed.length) fail(`a platform line is also a tool: ${JSON.stringify(crossed)}`);
  else ok('no platform line reads as a tool');

  // `withGenMarks` reads each album's PI row by id; an album with no row gets no mark.
  const marked = withGenMarks(
    [album(7287540, 1), album(46385, 2), album(99, 3)],
    [{ id: 7287540, generator: 'Music Side Project Studio' }, { id: 46385, generator: '' }],
    demuGenMark,
  ).map((a) => [a.id, a.genMark ?? null]);
  if (JSON.stringify(marked) !== JSON.stringify([[7287540, 'tool'], [46385, 'check'], [99, null]])) fail(`withGenMarks gave ${JSON.stringify(marked)}`);
  else ok('withGenMarks: tool for MSP, check for a blank tag, no mark without a row');
}

// ── A feed with no cover borrows its newest track's (Chad, 2026-11-16) ────────
// Crem Road's feeds carry no channel cover at all — no <itunes:image>, no
// <image><url> — only one per track, so PI has none and the row drew a letter.
// Wire: the item tag shape of cremroad.com/rss/?artist=Me In The Bath.
console.log('\nCover from the newest track:');
{
  const item = (date, img) => `<item><title>t</title><pubDate>${date}</pubDate>${img ? `<itunes:image href="${img}"/>` : ''}<enclosure url="http://cremroad.com/a.mp3"/></item>`;
  const doc = (...items) => `<rss><channel><title>Me In The Bath</title>${items.join('')}</channel></rss>`;
  const vectors = [
    // Document order is NOT date order: the newest track is second here.
    ['newest by pubDate, not by position', doc(item('Mon, 01 Sep 2025 00:00:00 GMT', 'http://cremroad.com/covers/old.jpg'), item('Thu, 18 Sep 2025 00:00:00 GMT', 'http://cremroad.com/covers/mitb-onrb.jpg')), 'http://cremroad.com/covers/mitb-onrb.jpg'],
    ['a newer track WITHOUT a cover is skipped', doc(item('Fri, 19 Sep 2025 00:00:00 GMT', null), item('Thu, 18 Sep 2025 00:00:00 GMT', 'https://cremroad.com/covers/b.png')), 'https://cremroad.com/covers/b.png'],
    ['no track cover at all', doc(item('Thu, 18 Sep 2025 00:00:00 GMT', null)), undefined],
    ['a javascript: cover is not a cover', doc(item('Thu, 18 Sep 2025 00:00:00 GMT', 'javascript:alert(1)')), undefined],
    ['a data: cover is not a cover', doc(item('Thu, 18 Sep 2025 00:00:00 GMT', 'data:image/png;base64,AAAA')), undefined],
    ['no dates: the first track with a cover', doc(item('', 'https://x.example/1.jpg'), item('', 'https://x.example/2.jpg')), 'https://x.example/1.jpg'],
  ];
  for (const [name, xml, want] of vectors) {
    const got = newestItemImage(xml);
    if (got !== want) fail(`newestItemImage: ${name} gave ${JSON.stringify(got)}`);
    else ok(`newestItemImage: ${name}`);
  }
  const filled = withCoverFallback(
    [album(7621696, 1, { podcastGuid: '23befcef-bd42-57a2-a471-789fcb5aaa8a' }),
      album(2, 2, { podcastGuid: 'g2', image: 'https://has.example/own.jpg' }),
      album(3, 3, { podcastGuid: 'g3', artwork: 'https://has.example/art.jpg' })],
    new Map([['23befcef-bd42-57a2-a471-789fcb5aaa8a', 'http://cremroad.com/covers/mitb-onrb.jpg'], ['g2', 'https://x/no.jpg'], ['g3', 'https://x/no.jpg']]),
  ).map((a) => [a.id, a.image ?? null]);
  if (JSON.stringify(filled) !== JSON.stringify([[7621696, 'http://cremroad.com/covers/mitb-onrb.jpg'], [2, 'https://has.example/own.jpg'], [3, null]])) fail(`withCoverFallback gave ${JSON.stringify(filled)}`);
  else ok('withCoverFallback fills only an album with neither image nor artwork');

  // The Crem Road copies: cremroad.com ignores ?a=, so three PI feeds are one document.
  for (const g of ['c5075dbf-7937-57d9-8023-6d974d2b26de', 'e65712c3-c07c-51c2-8c61-1d81caa9552f']) {
    if (!DEMU_HIDE_LIST.some((h) => h.guid === g)) fail(`the hide list lacks the Crem Road copy ${g}`);
  }
  if (DEMU_HIDE_LIST.some((h) => h.guid === '4fd41d97-7be1-5cca-b933-0638f8fe22dd')) fail('the hide list hides the Crem Road row we keep');
  else ok('two Crem Road copies hidden, cremroad.com/rss/ kept');

  // The Drop BTC copies: one single published three times; the newest is kept.
  for (const g of ['c2eb2af5-5258-5d8a-acea-f84663a156f2', '8a9954fe-980d-5b76-b501-c83adc9a84e9']) {
    if (!DEMU_HIDE_LIST.some((h) => h.guid === g)) fail(`the hide list lacks the Drop BTC copy ${g}`);
  }
  if (DEMU_HIDE_LIST.some((h) => h.guid === 'baf5c0c0-7fbb-5514-9062-94106657fcea')) fail('the hide list hides the Drop BTC row we keep');
  else ok('two Drop BTC copies hidden, the newest (PI 8084510) kept');

  // Phase 2 (PI 7929072) is Chad's own test feed (2026-12-01: "that's definitely a test
  // feed that needs remove"). It has no value block today, so the value rule already
  // drops it; the hide line keeps it off if it gains one. A hide line beats a value block.
  const PHASE2 = '9d75edec-139e-41a8-8add-ee146993e15b';
  if (!DEMU_HIDE_LIST.some((h) => h.guid === PHASE2)) fail('the hide list lacks Phase 2 (PI 7929072), Chad\'s test feed');
  else {
    const kept = keepForDemu([album(7929072, 1, { podcastGuid: PHASE2.toUpperCase() })],
      { valueIds: new Set([7929072]), batch: new Map(), hidden: new Set(DEMU_HIDE_LIST.map((h) => h.guid)) }).map((a) => a.id);
    if (kept.length) fail(`keepForDemu kept Phase 2 with a value block: ${JSON.stringify(kept)}`);
    else ok('Phase 2 (PI 7929072, Chad\'s test feed) is hidden, also with a value block');
  }
}

// ── One row per set of tracks: an older COPY goes (Chad, 2026-11-17) ─────────
// "what we're presenting [is] what we believe is the current version" — music
// shows pick songs from /demu, and self-publishers put out copies "as they're
// learning and fixing". FIXTURES FROM THE WIRE: Podcast Index's roster rows
// and `/episodes/byfeedid` enclosure URLs, 2026-11-17. `naive()` is the obvious
// build: ONE shared audio file makes a copy, the newest by date stays (the first
// one on a tie), and nothing is exempt. It hides a single that sits on its own
// album — 18 Doerfels and CityBeach feeds share audio that way, every one real.
console.log('\nThe copy rule:');
{
  const DROP = { title: 'Drop BTC', author: 'Sovereign Frequency', image: 'https://files.catbox.moe/3pfuvp.png', episodeCount: 1 };
  const DROP_MP3 = ['https://files.catbox.moe/s5rtwb.mp3'];
  const drop = [
    { id: 8084427, podcastGuid: 'c2eb2af5-5258-5d8a-acea-f84663a156f2', ...DROP, newestItemPubdate: 1792759703 },
    { id: 8084476, podcastGuid: '8a9954fe-980d-5b76-b501-c83adc9a84e9', ...DROP, newestItemPubdate: 1792764185 },
    { id: 8084510, podcastGuid: 'baf5c0c0-7fbb-5514-9062-94106657fcea', ...DROP, newestItemPubdate: 1792766160 },
  ];
  const dropTracks = drop.map((a) => [a.id, DROP_MP3]);
  // MSP 2.0 Test Album on new.musicsideproject.com and on musicsideproject.com:
  // the same four tracks, which PI lists in a different order for each feed.
  const OP3 = 'https://op3.dev/e,pg=a8d0625c-c54b-46db-ba30-faee515b5279/podtards.com/';
  const MSP_MP3 = ['c941852acd6651d0a2c3f39b70d93e57a921a99c3d51da91800102eb82cf77c2', '965ea5d3feeeddae033b2973b64804ca3f63bb0e993480eb28e799a21398a3d3',
    'b367974c85b9c526604f1e456cdcbb8d82c3ce2754af3b0c786cc18dc6491b73', 'ac4a5b41d74382c34574bd5ff947b3c851e8729d4c0f884134e5355a53209b94'].map((h) => `${OP3}${h}.mp3`);
  const MSP = { title: 'MSP 2.0 Test Album', author: 'The Doerfels', image: 'https://podtards.com/2e79148af1fb01124c874f5c765324977e28ff0c5369a1ec5933f6d96649191b.png', episodeCount: 4 };
  const msp = [
    { id: 7826523, podcastGuid: 'a8d0625c-c54b-46db-ba30-faee515b5279', ...MSP, newestItemPubdate: 1767657061 },
    { id: 7909769, podcastGuid: 'de2ce8a1-29d7-4c95-9cfc-7fed65a0b787', ...MSP, newestItemPubdate: 1767589200 },
  ];
  const mspTracks = [[7826523, MSP_MP3], [7909769, [MSP_MP3[1], MSP_MP3[0], MSP_MP3[3], MSP_MP3[2]]]];
  const retitled = msp.map((a) => ({ ...a, title: 'Album' }));
  // The Doerfels: a single, and the album that carries it as track 1.
  const DV = 'https://www.doerfelverse.com/tracks/';
  const single = { id: 6473218, podcastGuid: 'b8b6971e-403e-568f-a4e6-7aa2b45e50d4', title: 'Bloodshot Lies - Single', author: 'The Doerfels', image: 'https://www.doerfelverse.com/art/bloodshot-lies.png', episodeCount: 1, newestItemPubdate: 1690485924 };
  const album = { id: 7365153, podcastGuid: 'a1077af6-602b-5daf-957b-68a65a03cad1', title: 'Bloodshot Lies - The Album', author: 'The Doerfels', image: 'https://www.doerfelverse.com/art/bloodshot-lies-the-album.png', episodeCount: 20, newestItemPubdate: 1762498038 };
  const albumMp3 = ['bloodshot-lies', 'movie', 'heartbreak', 'still-a-man', 'so-far-away', 'thought-it-was-real', 'breakaway-demo', 'some1likeyou', 'maybe-its-you', '3-years',
    'love-is-a-war', 'another-man', 'my-brother', 'bloodshot-lies-acoustic', 'bloodshot-lies-funk', 'cinema-85', 'movie-alt', 'heartbreak-falcone-remix', 'so-far-away-early', 'porkchopsfried'].map((n) => `${DV}${n}.mp3`);
  const doerfelTracks = [[6473218, [`${DV}bloodshot-lies.mp3`]], [7365153, albumMp3]];

  const vectors = [
    { kind: 'copies', label: 'Drop BTC: three feeds, one MP3 — the two older go, 8084510 stays', args: [drop, dropTracks, []], expect: [8084427, 8084476], alsoNaive: true },
    { kind: 'copies', label: 'Drop BTC listed newest first — the same answer', args: [[...drop].reverse(), dropTracks, []], expect: [8084427, 8084476], alsoNaive: true },
    { kind: 'copies', label: 'a single on its own album is not a copy (The Doerfels)', args: [[single, album], doerfelTracks, []], expect: [] },
    // Until 2026-12-01 a copy Homegrown Hits plays was never hidden, and this vector
    // expected [8084476]. Chad, 2026-12-01: "hh remove the rule" — it goes like any copy,
    // so naive(), which exempts nothing, now agrees.
    { kind: 'copies', label: 'Drop BTC, the oldest played by Homegrown Hits — it goes too (2026-12-01)', args: [drop, dropTracks, ['c2eb2af5-5258-5d8a-acea-f84663a156f2']], expect: [8084427, 8084476], alsoNaive: true },
    { kind: 'copies', label: 'MSP 2.0 Test Album twice — a feed that says test stays', args: [msp, mspTracks, []], expect: [] },
    { kind: 'copies', label: 'the same two feeds retitled — the older copy goes, the track order does not matter', args: [retitled, mspTracks, []], expect: [7909769], alsoNaive: true },
    { kind: 'copies', label: 'Drop BTC with one date for all three — the higher PI id stays', args: [drop.map((a) => ({ ...a, newestItemPubdate: 1792766160 })), dropTracks, []], expect: [8084427, 8084476] },
    { kind: 'copies', label: 'a feed whose tracks were not read is never a copy', args: [drop, dropTracks.filter(([id]) => id !== 8084476), []], expect: [8084427], alsoNaive: true },
    { kind: 'copies', label: 'an empty track list is never a copy', args: [drop, drop.map((a) => [a.id, []]), []], expect: [], alsoNaive: true },
    { kind: 'candidates', label: 'Drop BTC: all three are candidates', args: [drop], expect: [8084427, 8084476, 8084510], alsoNaive: true },
    { kind: 'candidates', label: 'a copy retitled AND re-credited keeps its count and cover — still a candidate', args: [[drop[0], { ...drop[2], title: 'Drop BTC (fixed)', author: 'SovFreq' }]], expect: [8084427, 8084510] },
    { kind: 'candidates', label: 'a single and its album have different counts — not candidates', args: [[single, album]], expect: [], alsoNaive: true },
    { kind: 'candidates', label: 'an album with no tracks is never a candidate', args: [drop.map((a) => ({ ...a, episodeCount: 0 }))], expect: [] },
    { kind: 'test', label: '"MSP 2.0 Test Album" says test', args: [MSP], expect: true, alsoNaive: true },
    { kind: 'test', label: '"test" by "test" says test', args: [{ title: 'test', author: 'test' }], expect: true, alsoNaive: true },
    { kind: 'test', label: 'the author "ChadF Test Album" says test', args: [{ title: 'Demo Album', author: 'ChadF Test Album' }], expect: true, alsoNaive: true },
    { kind: 'test', label: '"Latest Hits" does not say test', args: [{ title: 'Latest Hits', author: 'Someone' }], expect: false },
    { kind: 'test', label: '"Testament" does not say test', args: [{ title: 'Testament', author: 'Someone' }], expect: false },
    { kind: 'test', label: '"Contest Winner" does not say test', args: [{ title: 'Contest Winner', author: 'Someone' }], expect: false },
  ];

  const naiveCopies = (albums, tracks) => {
    const parent = new Map(albums.map((a) => [a.id, a.id]));
    const find = (x) => (parent.get(x) === x ? x : find(parent.get(x)));
    const owner = new Map();
    for (const [id, urls] of tracks) {
      if (!parent.has(id)) continue;
      for (const u of urls) {
        if (owner.has(u)) parent.set(find(id), find(owner.get(u)));
        else owner.set(u, id);
      }
    }
    const groups = new Map();
    for (const a of albums) { const k = find(a.id); groups.set(k, [...(groups.get(k) ?? []), a]); }
    const hide = [];
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const newest = g.reduce((b, a) => ((a.newestItemPubdate ?? 0) > (b.newestItemPubdate ?? 0) ? a : b));
      for (const a of g) if (a !== newest) hide.push(a.id);
    }
    return hide;
  };
  const naiveCandidates = (albums) => albums.filter((a) => albums.some((b) => b !== a
    && (a.title ?? '').toLowerCase() === (b.title ?? '').toLowerCase() && (a.author ?? '').toLowerCase() === (b.author ?? '').toLowerCase()));
  const naiveTest = (a) => /test/i.test(`${a.title ?? ''} ${a.author ?? ''}`);

  const call = (impl, v) => {
    try {
      const real = impl === 'real';
      if (v.kind === 'copies') {
        // The third element is the Homegrown Hits played set that demuCopiesToHide took
        // until 2026-12-01. It is still passed, as an old caller would, so the Drop BTC
        // vector above fails if a played exception comes back.
        const [albums, tracks, played] = v.args;
        const out = real ? [...demuCopiesToHide(albums, new Map(tracks), new Set(played))] : naiveCopies(albums, tracks);
        return JSON.stringify(out.sort((a, b) => a - b));
      }
      if (v.kind === 'candidates') {
        const out = (real ? demuCopyCandidates(v.args[0]) : naiveCandidates(v.args[0])).map((a) => a.id);
        return JSON.stringify(out.sort((a, b) => a - b));
      }
      return JSON.stringify(real ? saysTest(v.args[0]) : naiveTest(v.args[0]));
    } catch (e) { return `threw ${(e && e.message) || e}`; }
  };
  for (const v of vectors) {
    const want = JSON.stringify(Array.isArray(v.expect) ? [...v.expect].sort((a, b) => a - b) : v.expect);
    const got = call('real', v);
    if (got !== want) fail(`"${v.label}" — expected ${want}, got ${got}`);
    else ok(v.label);
  }
  console.log('\nThe copy rule — the replay against naive():');
  replayVectors({ vectors, invoke: call, fail });
}

// ── Which app made the feed: the cover's corner badge (Chad, 2026-11-16) ──────
// LNBeats' idea: a small logo per app, "just for at a glance". Wire: every generator
// spelling on the DeMu list on 2026-11-16, plus two that must NOT match.
console.log('\nThe app badge:');
{
  const vectors = [
    ['Fountain', 'fountain'],
    // Two Music Side Projects, two badges (Chad, 2026-12-07: "stuff that was done before
    // I took over, I want to make sure it has the original logo"). Until that day both
    // texts gave `msp`; the RULE changed, not the reading. The classic tool, Steven Bell's
    // github.com/thebells1111/msp-studio, writes exactly "Music Side Project Studio"
    // (createChannel.js), and Chad's MSP 2.0 "MSP 2.0 - Music Side Project Studio".
    ['Music Side Project Studio', 'mspclassic'],
    ['  music side project STUDIO ', 'mspclassic'],
    ['MSP 2.0 - Music Side Project Studio', 'msp'],
    // Only the classic tool's one fixed text is classic: any other MSP spelling is the
    // tool that still changes, MSP 2.0.
    ['Music Side Project Studio 2', 'msp'],
    ['Made with Music Side Project Studio', 'msp'],
    ['MSP', 'msp'],
    ['MSP 2.0', 'msp'],
    ['MSP Studio', 'msp'],
    ['Sovereign Feeds', 'sovereign'],
    // A different tool: 13 feeds, all on one artist's own site — self-made.
    ['sovereign-music-feed-generator', 'self'],
    ['Podhome (https://www.podhome.fm)', 'podhome'],
    ['', 'self'],
    [undefined, 'self'],
    // The tools with their own badge (Chad, 2026-12-02: "highlight what people are
    // using, because that's PR for the tools"): the exact name, whole words.
    ['Sunami', 'sunami'],
    ['Sunamis', 'self'],
    ['Music Index Studio 0.1.0-rc.32', 'musicindex'],
    ['Music Index Studios', 'self'],
    ['Handcrafted from Demu Open Source Template v0.1.1 ', 'demutemplate'],
    ['Handcrafted by Tjunta from Demu Open Source Template v0.1.1', 'demutemplate'],
    ["Modified by Robert Willey from Sir Spencer's Demu Open Source Template\n            v0.1.1", 'demutemplate'],
    ['A Demu Open Source Templates fan', 'self'],
    // Public tools anyone can use get a logo; a custom or private one is the emu (Chad, 2026-12-02).
    ['Castopod - https://castopod.org/', 'castopod'],
    ['Blubrry PowerPress/11.9.2', 'powerpress'],
    ['Blubrry PowerPress/11.9.5', 'powerpress'],
    ['Blubrry Account Management: https://www.blubrry.com/', 'self'],
    ['IndieSats', 'indiesats'],
    ['Toraifōsu', 'peertube'],
    ['PeerTube - https://video.example', 'peertube'],
    ['Bobcat Feeder v1.00', 'self'],
    ['Them', 'self'],
    ['Sats and Steel - Sir Libre', 'self'],
    ['LehmanCreations', 'self'],
    ['v4vmusic-com', 'self'],
    ['Dave Jones (by hand)', 'self'],
    ['Castopods Inc', 'self'],
    ['MSPodcaster 1.2', 'self'],
  ];
  for (const [gen, want] of vectors) {
    const got = demuAppOf(gen);
    if (got !== want) fail(`demuAppOf(${JSON.stringify(gen)}) gave ${got}, want ${want}`);
    else ok(`demuAppOf(${JSON.stringify(gen)}) → ${want}`);
  }
  // Epoch Radio writes no <generator>, so its badge is the one match by HOST
  // (Chad, 2026-11-30), exact: the host or a subdomain of it, never a substring.
  const hostVectors = [
    ['', 'https://epochradio.com/feed/marina-osk-hafl-na', 'epoch'],
    [undefined, 'https://www.epochradio.com/feed/x', 'epoch'],
    ['', 'https://EpochRadio.com/feed/x', 'epoch'],
    // The host wins over a named tool: the badge says where the album comes from.
    ['Sovereign Feeds', 'https://epochradio.com/feed/x', 'epoch'],
    ['', 'https://epochradio.com.evil.example/feed/x', 'self'],
    ['', 'https://notepochradio.com/feed/x', 'self'],
    ['', 'https://example.com/epochradio.com/feed.xml', 'self'],
    ['', 'not a url', 'self'],
    ['', undefined, 'self'],
    ['MSP 2.0 - Music Side Project Studio', 'https://headstarts.uk/x.xml', 'msp'],
    // Epoch's new address (Chad, 2026-12-12): the same host rule.
    ['', 'https://feeds.epochmusic.xyz/julie-costello.xml', 'epoch'],
    ['Sovereign Feeds', 'https://feeds.epochmusic.xyz/x.xml', 'epoch'],
    ['', 'https://notepochmusic.xyz/x.xml', 'self'],
    ['', 'https://epochmusic.xyz.evil.example/x.xml', 'self'],
    // A BLANK generator on a host one tool owns names that tool (`DEMU_HOST_APPS`,
    // Chad, 2026-12-12: "if it doesn't have a generator tag, I guess we look up the
    // URL where it's hosted"). Wire: PI 7942467 held a blank generator on 2026-12-12
    // while its live feed said <generator>IndieSats</generator>.
    ['', 'https://indiesats.com/api/feed?npub=npub18rs8naesjjhc3zmk4quuuktjrlu3l04d4ehfaev40syfctvcpydsnd97wc', 'indiesats'],
    [undefined, 'https://IndieSats.com/api/feed?npub=x', 'indiesats'],
    ['  ', 'https://www.indiesats.com/api/feed?npub=x', 'indiesats'],
    // A generator, when there is one, wins over the host.
    ['Sovereign Feeds', 'https://indiesats.com/api/feed?npub=x', 'sovereign'],
    ['Bobcat Feeder v1.00', 'https://indiesats.com/api/feed?npub=x', 'self'],
    // Look-alikes are not the host.
    ['', 'https://notindiesats.com/api/feed', 'self'],
    ['', 'https://indiesats.com.evil.example/api/feed', 'self'],
    ['', 'https://example.com/indiesats.com/feed.xml', 'self'],
    // A hosting company is never a tool (Chad, 2026-12-01): a blank generator there is the emu.
    ['', 'https://feed.justcast.com/shows/x/audioposts.rss', 'self'],
    ['', 'https://feeds.podcastindex.org/Album-TourconVII.xml', 'self'],
  ];
  for (const [gen, url, want] of hostVectors) {
    const got = demuAppOf(gen, url);
    if (got !== want) fail(`demuAppOf(${JSON.stringify(gen)}, ${JSON.stringify(url)}) gave ${got}, want ${want}`);
    else ok(`demuAppOf(${JSON.stringify(gen)}, ${JSON.stringify(url)}) → ${want}`);
  }
  // The badge itself filters nothing, but since 2026-12-01 the ROSTER drops every
  // Epoch Radio row before a badge is set (Chad: "Fountain, wavlake, podhome and
  // epoch always get removed" — `demuPlatformOf`, #752). Until 2026-12-01 this
  // vector expected the row kept with the `epoch` badge; the rule changed, not the
  // code under test. The badge mapping above stays pinned: Chad decides whether it goes.
  const epochRows = demuRosterRows([
    { id: 3, podcastGuid: 'a3', title: 'z', generator: '', url: 'https://epochradio.com/feed/z', newestItemPubdate: 7 },
  ], () => null).map((a) => [a.id, a.app]);
  if (JSON.stringify(epochRows) !== JSON.stringify([])) fail(`demuRosterRows gave ${JSON.stringify(epochRows)} for an Epoch Radio row`);
  else ok('demuRosterRows drops an Epoch Radio row (Chad, 2026-12-01), so no `epoch` badge reaches /demu');
  // The roster carries it, from the same row it reads the generator of.
  const rows = demuRosterRows([
    { id: 1, podcastGuid: 'a1', title: 'x', generator: 'Fountain', url: 'https://feeds.fountain.fm/x', newestItemPubdate: 5 },
    { id: 2, podcastGuid: 'a2', title: 'y', generator: '', url: 'https://example.com/y.xml', newestItemPubdate: 6 },
  ], () => null).map((a) => [a.id, a.app]);
  if (JSON.stringify(rows) !== JSON.stringify([[2, 'self']])) fail(`demuRosterRows app gave ${JSON.stringify(rows)}`);
  else ok('demuRosterRows sets `app` on every album it keeps');
  // A self-hosted site with a saved icon (Chad, 2026-11-30: "yes, let's do the
  // domain icons"). The host is EXACT, after lower case and one `www.`: a
  // suffix match would give a stranger on shared hosting, or a look-alike
  // domain, somebody else's picture.
  const iconVectors = [
    ['https://henrikflyman.com/x.xml', 'henrikflyman.com'],
    ['https://www.leuenbergmusic.com/feed.xml', 'leuenbergmusic.com'],
    ['https://HenrikFlyman.com/x.xml', 'henrikflyman.com'],
    ['https://feed.bowlafterbowl.com/x.xml', 'feed.bowlafterbowl.com'],
    ['https://other.henrikflyman.com/x.xml', null],
    ['https://henrikflyman.com.evil.example/x.xml', null],
    ['https://nothenrikflyman.com/x.xml', null],
    ['https://example.com/henrikflyman.com/x.xml', null],
    ['https://henrikflyman.com@evil.example/x.xml', null],
    ['https://someone.s3.us-west-1.amazonaws.com/x.xml', null],
    // Hosting companies have no icon since 2026-12-01 (Chad: "we don't need host logos
    // anymore"): their albums show the emu. Robert Willey's JustCast feeds are on
    // feed.justcast.com in PI, so they show it too.
    ['https://feed.justcast.com/shows/x/audioposts.rss', null],
    ['https://feeds.blubrry.com/feeds/x.xml', null],
    ['https://feeds.podcastindex.org/Album-X.xml', null],
    ['https://constructor/x.xml', null],
    ['not a url', null],
    [undefined, null],
  ];
  for (const [url, want] of iconVectors) {
    const got = demuHostIcon(url) ?? null;
    if (got !== want) fail(`demuHostIcon(${JSON.stringify(url)}) gave ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    else ok(`demuHostIcon(${JSON.stringify(url)}) → ${want}`);
  }
  // No cover wears a site icon since 2026-12-02 (Chad: "if it's a custom generator, maybe we just use the
  // yellow emu"): a row carries its app and NO `hostIcon`, whatever its site; only the Hosted on list of
  // /demu/about reads `DEMU_HOST_ICONS`, through `demuHostIcon`.
  const iconRows = demuRosterRows([
    { id: 11, podcastGuid: 'h1', title: 'a', generator: '', url: 'https://henrikflyman.com/a.xml', newestItemPubdate: 4 },
    { id: 12, podcastGuid: 'h2', title: 'b', generator: 'Music Side Project Studio', url: 'https://henrikflyman.com/b.xml', newestItemPubdate: 3 },
    { id: 20, podcastGuid: 'h10', title: 'j', generator: 'MSP 2.0 - Music Side Project Studio', url: 'https://musicsideproject.com/api/hosted/j.xml', newestItemPubdate: 0.05 },
    { id: 13, podcastGuid: 'h3', title: 'c', generator: 'Sovereign Feeds', url: 'https://henrikflyman.com/c.xml', newestItemPubdate: 2 },
    { id: 14, podcastGuid: 'h4', title: 'd', generator: '', url: 'https://example.com/d.xml', newestItemPubdate: 1 },
    { id: 15, podcastGuid: 'h5', title: 'e', generator: '', url: 'https://feed.justcast.com/shows/e/audioposts.rss', newestItemPubdate: 0.5 },
    { id: 16, podcastGuid: 'h6', title: 'f', generator: 'Blubrry PowerPress/11.9.2', url: 'https://feeds.blubrry.com/feeds/f.xml', newestItemPubdate: 0.4 },
    { id: 17, podcastGuid: 'h7', title: 'g', generator: 'Dave Jones (by hand)', url: 'https://feeds.podcastindex.org/Album-G.xml', newestItemPubdate: 0.3 },
    // A tool WITH a logo wears the logo, not the site icon (the DeMu template's too, since 2026-12-02).
    { id: 18, podcastGuid: 'h8', title: 'h', generator: 'Handcrafted from Demu Open Source Template v0.1.1', url: 'https://henrikflyman.com/h.xml', newestItemPubdate: 0.2 },
    { id: 19, podcastGuid: 'h9', title: 'i', generator: 'Sunami', url: 'https://henrikflyman.com/i.xml', newestItemPubdate: 0.1 },
  ], () => null).map((a) => [a.id, a.app, 'hostIcon' in a]).sort((x, y) => x[0] - y[0]);
  // 12 is the classic Music Side Project's text, 20 MSP 2.0's (Chad, 2026-12-07: two badges).
  const wantRows = [[11, 'self', false], [12, 'mspclassic', false], [13, 'sovereign', false], [14, 'self', false], [15, 'self', false], [16, 'powerpress', false], [17, 'self', false], [18, 'demutemplate', false], [19, 'sunami', false], [20, 'msp', false]];
  if (JSON.stringify(iconRows) !== JSON.stringify(wantRows)) fail(`demuRosterRows rows gave ${JSON.stringify(iconRows)}`);
  else ok('demuRosterRows: a row carries its app and no `hostIcon`, on a site with a saved icon or not');
  // Every listed host has its picture, and no picture lies there unlisted.
  const { readdirSync } = await import('node:fs');
  const files = readdirSync('public/demu-hosts').sort();
  const listed = DEMU_HOST_ICONS.map((h) => `${h}.png`).sort();
  if (JSON.stringify(files) !== JSON.stringify(listed)) fail(`public/demu-hosts holds ${JSON.stringify(files)}, DEMU_HOST_ICONS lists ${JSON.stringify(listed)}`);
  else ok(`DEMU_HOST_ICONS: ${listed.length} hosts, each with its picture, and no other file`);
  // Every app but "self" has its picture in public/demu-apps/, and each label is set.
  const { existsSync } = await import('node:fs');
  const missing = Object.keys(DEMU_APPS).filter((k) => !DEMU_HOUSE_APPS.includes(k) && !existsSync(`public/demu-apps/${k}.png`));
  const unlabeled = Object.entries(DEMU_APPS).filter(([, v]) => !v.label).map(([k]) => k);
  if (missing.length || unlabeled.length) fail(`DEMU_APPS: no picture for ${JSON.stringify(missing)}, no label for ${JSON.stringify(unlabeled)}`);
  else ok(`DEMU_APPS: ${Object.keys(DEMU_APPS).length} apps, each labelled, each with a picture but the house apps (${DEMU_HOUSE_APPS.join(', ')})`);
  if (!DEMU_HOUSE_APPS.includes('self')) fail('DEMU_HOUSE_APPS lost "self"');
  const extra = DEMU_HOUSE_APPS.filter((k) => existsSync(`public/demu-apps/${k}.png`));
  if (extra.length) fail(`a house app has a picture, which the page would never draw: ${JSON.stringify(extra)}`);
}

// ── The breakdown on /demu/about (Chad, 2026-12-02) ───────────────────────────
// "so many feeds from so many sites, just to show how spread out it is", and "how
// many feeds are hosted here and there". `demuBreakdown` counts the whole roster
// (never a filtered one) in FEEDS: a row may be one single or ten tracks.
console.log('\nThe breakdown:');
{
  const A = (id, app, url) => ({ id, title: `t${id}`, medium: 'music', ...(app ? { app } : {}), ...(url !== undefined ? { url } : {}) });
  const rows = [
    A(1, 'msp', 'https://a.example/1.xml'),
    A(2, 'msp', 'https://www.a.example/2.xml'),            // one `www.` is not a second site
    A(3, 'msp', 'https://A.EXAMPLE/3.xml'),                 // host case is not a second site
    A(4, 'sovereign', 'https://b.example/4.xml'),
    A(5, 'self', 'https://henrikflyman.com/5.xml'),
    A(6, 'demutemplate', 'https://henrikflyman.com/6.xml'),
    A(7, 'sunami', 'https://c.example/7.xml'),
    A(8, undefined, 'https://c.example/8.xml'),             // an old cached answer: no app, counts as self
    A(9, 'self', 'not a url'),                              // a feed on no site
    A(10, 'self', undefined),
    A(11, 'musicindex', 'https://d.example/11.xml'),
    A(12, 'sunami', 'https://sub.c.example/12.xml'),        // a subdomain IS another site
    A(13, 'sunami', 'https://www.leuenbergmusic.com/13.xml'), // a tool with a logo on a site with a saved icon: the host keeps its icon
    A(14, 'msp', 'https://a.example/14.xml'),               // ties msp with the own-tool row, above Sunami
  ];
  const got = demuBreakdown(rows);
  const want = {
    feeds: 14,
    sites: 7,
    tools: [
      // The own-tool row stands by its count like any other (Chad, 2026-12-02): here in
      // the middle, and second in a tie by name.
      // MSP 2.0's label since 2026-12-07, when the classic tool got a badge of its own.
      { app: 'msp', label: 'Music Side Project 2.0', feeds: 4 },
      { app: 'self', label: 'Their own tool, or by hand', feeds: 4 },
      { app: 'sunami', label: 'Sunami', feeds: 3 },
      { app: 'demutemplate', label: 'DeMu template', feeds: 1 },
      { app: 'musicindex', label: 'Music Index Studio', feeds: 1 },
      { app: 'sovereign', label: 'Sovereign Feeds', feeds: 1 },
    ],
    hosts: [
      { host: 'a.example', feeds: 4 },
      { host: 'c.example', feeds: 2 },
      { host: 'henrikflyman.com', feeds: 2, icon: 'henrikflyman.com' },
      { host: 'b.example', feeds: 1 },
      { host: 'd.example', feeds: 1 },
      { host: 'leuenbergmusic.com', feeds: 1, icon: 'leuenbergmusic.com' },
      { host: 'sub.c.example', feeds: 1 },
    ],
  };
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`demuBreakdown gave ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`);
  else ok('demuBreakdown: feeds, sites, tools and hosts (each most first, ties by name, the own-tool row by its count too)');
  if (got.tools.reduce((n, t) => n + t.feeds, 0) !== got.feeds) fail('the tool rows do not add up to the feeds');
  else ok('the tool rows add up to the feeds');
  const empty = demuBreakdown([]);
  if (empty.feeds !== 0 || empty.sites !== 0 || empty.tools.length || empty.hosts.length) fail(`demuBreakdown([]) gave ${JSON.stringify(empty)}`);
  else ok('demuBreakdown([]) is all zero');
  for (const [url, host] of [['https://www.Example.com/x', 'example.com'], ['https://www.www.example.com/x', 'www.example.com'], ['nope', undefined], [undefined, undefined]]) {
    if (demuSiteOf(url) !== host) fail(`demuSiteOf(${JSON.stringify(url)}) gave ${demuSiteOf(url)}, want ${host}`);
    else ok(`demuSiteOf(${JSON.stringify(url)}) → ${host}`);
  }
}

// ── "Decentralized Music", capital D and M (Chad, 2026-12-02) ─────────────────
// "Decentralized Music needs to have the D and M always capitalized." Both pages
// and both descriptions say it, in that form. Comments are skipped: they quote
// Chad as he typed it.
console.log('\nThe name Decentralized Music:');
{
  const { readFileSync } = await import('node:fs');
  // `//` inside an address (`https://…`) is no comment.
  const shown = (src) => src.replace(/\/\*[^]*?\*\//g, ' ').replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\s+/g, ' ');
  const names = (text) => text.match(/decentrali[sz]ed(?: music)?/gi) ?? [];
  const wrong = (text) => names(text).filter((m) => m !== 'Decentralized Music');
  for (const file of ['app/demu/page.tsx', 'app/demu/about/page.tsx', 'components/demu-page.tsx', 'components/demu-about-page.tsx']) {
    const text = shown(readFileSync(file, 'utf8'));
    if (wrong(text).length) fail(`${file} writes ${JSON.stringify(wrong(text))}, want "Decentralized Music"`);
    else if (!names(text).length) fail(`${file} does not say "Decentralized Music"`);
    else ok(`${file} says "Decentralized Music"`);
  }
  // The check itself: what it must catch, and what it must leave alone.
  for (const [src, bad] of [
    ['<p>Decentralized music.</p>', 1], ['<p>decentralized Music</p>', 1], ["'Decentralized, self-hosted'", 1], ['<p>Decentralized\n  music</p>', 1],
    ['<p>Decentralized\n  Music.</p>', 0], ['{/* "decentralized music" */}', 0], ['// decentralized music', 0], ["'https://x.example decentralized music'", 1],
  ]) {
    if (wrong(shown(src)).length !== bad) fail(`the name check on ${JSON.stringify(src)} found ${wrong(shown(src)).length}, want ${bad}`);
    else ok(`the name check on ${JSON.stringify(src)} finds ${bad}`);
  }
}

// ── What is new between two rebuilds (Chad, 2026-12-02) ───────────────────────
// "can't we just see what's new?" lib/pi.ts asks PI for the feeds ADDED in the last
// three hours and adds the music ones that pass the same rules. These pure parts
// decide which feeds to look up, what a looked-up feed is, and how the result joins
// the roster; the calls are lib/pi.ts's (typechecked, reviewed, and run against PI
// by the builder's test).
console.log('\nThe new-feed check:');
{
  if (!(DEMU_DELTA_EVERY_MS < DEMU_DELTA_WINDOW_MS) || DEMU_DELTA_MAX_LOOKUPS !== 40) fail('the new-feed check constants moved');
  else ok(`checks every ${DEMU_DELTA_EVERY_MS / 60000} min over a ${DEMU_DELTA_WINDOW_MS / 3600000} h window, at most ${DEMU_DELTA_MAX_LOOKUPS} lookups`);
  const nf = (id, timeAdded, extra = {}) => ({ id, url: `https://x.example/${id}.xml`, timeAdded, ...extra });
  const roster = new Set([5]);
  const done = new Map([[6, 1]]);
  const got = demuDeltaPick([
    nf(1, 100), nf(2, 300), nf(3, 200, { dead: 1 }), nf(4, 250), nf(5, 400), nf(6, 500), nf(2, 300),
    { id: 'x', timeAdded: 1 }, { id: -3, timeAdded: 1 }, { id: 7.5, timeAdded: 1 }, null, { timeAdded: 9 },
  ], roster, done);
  if (JSON.stringify(got) !== JSON.stringify([2, 4, 1])) fail(`demuDeltaPick gave ${JSON.stringify(got)}, want [2,4,1]`);
  else ok('demuDeltaPick: newest first; not dead, not on the roster, not done, no bad id, no repeat');
  const many = Array.from({ length: 100 }, (_, i) => nf(i + 1, i));
  const capped = demuDeltaPick(many, new Set(), new Map());
  if (capped.length !== 40 || capped[0] !== 100) fail(`demuDeltaPick cap gave ${capped.length} starting ${capped[0]}`);
  else ok('demuDeltaPick: at most 40, the newest');
  if (demuDeltaPick(many, new Set(), new Map(), 3).length !== 3) fail('demuDeltaPick ignores its limit');
  else ok('demuDeltaPick: takes a limit');

  const feed = (extra = {}) => ({ id: 9, podcastGuid: 'G-9', medium: 'music', title: 'T', author: 'A', image: 'https://i/1.jpg', artwork: 'https://i/2.jpg', url: 'https://self.example/9.xml', generator: 'Music Side Project Studio', dead: 0, episodeCount: 3, lastParseTime: 1700000000, lastUpdateTime: 1700000100, ...extra });
  const checks = [
    ['not parsed yet (lastParseTime 0)', demuRowFromPiFeed(feed({ lastParseTime: 0 })), null],
    ['no lastParseTime at all', demuRowFromPiFeed(feed({ lastParseTime: undefined })), null],
    ['no feed', demuRowFromPiFeed(undefined), null],
    ['no id', demuRowFromPiFeed(feed({ id: 0 })), null],
    ['parsed, a podcast', demuRowFromPiFeed(feed({ medium: 'podcast' })), 'other'],
    ['parsed, no medium', demuRowFromPiFeed(feed({ medium: '' })), 'other'],
  ];
  for (const [label, g, want] of checks) {
    if (g !== want) fail(`demuRowFromPiFeed(${label}) gave ${JSON.stringify(g)}, want ${want}`);
    else ok(`demuRowFromPiFeed: ${label} → ${want}`);
  }
  const row = demuRowFromPiFeed(feed());
  const wantRow = { id: 9, podcastGuid: 'G-9', title: 'T', author: 'A', image: 'https://i/1.jpg', artwork: 'https://i/2.jpg', url: 'https://self.example/9.xml', generator: 'Music Side Project Studio', dead: 0, episodeCount: 3, newestItemPubdate: 1700000100 };
  if (JSON.stringify(row) !== JSON.stringify(wantRow)) fail(`demuRowFromPiFeed(music) gave ${JSON.stringify(row)}`);
  else ok('demuRowFromPiFeed: a parsed music feed → the row the roster rules read, dated by lastUpdateTime');
  const dated = demuRowFromPiFeed(feed(), 1700000999);
  if (dated?.newestItemPubdate !== 1700000999) fail('the caller\'s newest track date does not win');
  else ok('demuRowFromPiFeed: the newest track date, when given, wins over lastUpdateTime');
  // The same rules as the rebuild: a row built here goes through demuRosterRows.
  const pass = demuRosterFromPi({ feeds: [row] }, closedService);
  // The row's text is the classic tool's, so its badge is the classic one (2026-12-07).
  if (!pass || pass.length !== 1 || pass[0].id !== 9 || pass[0].app !== 'mspclassic') fail(`a new MSP feed through demuRosterRows gave ${JSON.stringify(pass)}`);
  else ok('a new self-hosted feed passes demuRosterRows with its app badge');
  for (const [label, extra] of [['a Wavlake generator', { generator: 'Wavlake' }], ['no generator field', { generator: undefined }], ['dead', { dead: 1 }], ['a closed host (RSS Blue)', { url: 'https://feeds.rssblue.com/x' }], ['Fountain', { generator: 'Fountain' }], ['Podhome', { generator: 'Podhome (https://www.podhome.fm)' }]]) {
    const r = demuRowFromPiFeed(feed(extra));
    const out = r && r !== 'other' ? demuRosterFromPi({ feeds: [r] }, closedService) : null;
    if (out) fail(`a new feed with ${label} got through: ${JSON.stringify(out)}`);
    else ok(`a new feed with ${label} does not pass demuRosterRows`);
  }
  // keepForDemu on a new feed: the value rule and the hide list apply as in the rebuild.
  const cand = demuRosterFromPi({ feeds: [row] }, closedService);
  const base = { valueIds: new Set(), batch: new Map(), items: new Map(), hidden: new Set(), hiddenAuthors: new Set() };
  const nothing = keepForDemu(cand, base);
  const paid = keepForDemu(cand, { ...base, batch: new Map([['g-9', true]]) });
  const hid = keepForDemu(cand, { ...base, batch: new Map([['g-9', true]]), hidden: new Set(['g-9']) });
  const itemPaid = keepForDemu(cand, { ...base, batch: new Map([['g-9', false]]), items: new Map([[9, true]]) });
  if (nothing.length !== 0 || paid.length !== 1 || hid.length !== 0 || itemPaid.length !== 1) fail(`keepForDemu on a new feed: none ${nothing.length}, paid ${paid.length}, hidden ${hid.length}, item-paid ${itemPaid.length}`);
  else ok('a new feed: no value block → out; a value block (live batch or an item) → in; on the hide list → out');

  const A = (id, guid) => ({ id, title: `t${id}`, medium: 'music', ...(guid ? { podcastGuid: guid } : {}) });
  const r0 = [A(1, 'aa'), A(2)];
  const m1 = demuDeltaMerge(r0, [A(3, 'bb'), A(1, 'zz'), A(4, 'AA'), A(5), A(5), A(3, 'cc')]);
  if (m1.added !== 2 || JSON.stringify(m1.albums.map((a) => a.id)) !== JSON.stringify([1, 2, 3, 5])) fail(`demuDeltaMerge gave ${JSON.stringify(m1.albums.map((a) => a.id))} added ${m1.added}`);
  else ok('demuDeltaMerge: adds new ids; skips a known id, a known guid (any case) and a repeat; never moves a row');
  const m2 = demuDeltaMerge(r0, [A(1, 'aa'), A(7, 'AA')]);
  if (m2.added !== 0 || m2.albums !== r0) fail('demuDeltaMerge with nothing new did not return the roster itself');
  else ok('demuDeltaMerge: nothing new → the same roster, 0 added');
}

// ── What is new stands on top (Chad, 2026-12-03) ─────────────────────────────
// "if an album adds a track it should be at the top. anything new needs to be at the
// top." `seenAt` comes from lib/demu-new.ts (`check:demunew`); here is what the page does
// with it. The four albums and their dates are the real ones of that day.
{
  const when = new Date(2026, 11, 3, 18, 0, 0);
  const sec = Math.floor(when.getTime() / 1000);
  const A = (id, song, seenAt, extra = {}) => ({ id, title: `t${id}`, medium: 'music', ...(song === undefined ? {} : { newestItemPubdate: song }), ...(seenAt === undefined ? {} : { seenAt }), ...extra });
  const order = (list) => sortDemuAlbums(list, sec).map((a) => a.id);
  const same = (msg, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(msg) : fail(`${msg}: ${JSON.stringify(got)}`));
  const strange = A(1, t(2026, 5, 21), t(2026, 12, 3), { newTracks: 1 });
  const reflex = A(2, undefined, t(2026, 12, 2) + 3600);
  const rsf = A(3, t(2026, 4, 10), t(2026, 12, 2));
  const quiet = A(4, t(2026, 11, 30), t(2026, 6, 1));
  const demolition = A(5, t(2026, 7, 29), t(2026, 11, 12), { newTracks: 1 });
  const undated = A(6, undefined, t(2026, 3, 1));
  const list = [quiet, undated, demolition, rsf, reflex, strange];
  same('a new track, a new album with no song date and one with an old song date stand on top', order(list), [1, 2, 3, 4, 5, 6]);
  same('the headings read the same date, so "This week" holds what came this week', demuGroups(sortDemuAlbums(list, sec), when).map((g) => [g.label, g.albums.map((a) => a.id)]),
    [['This week · Nov 30–Dec 6', [1, 2, 3, 4]], ['Week of Nov 9', [5]], ['No date', [6]]]);
  same('no heading comes twice, whatever the mix', new Set(demuGroups(sortDemuAlbums(list, sec), when).map((g) => g.key)).size, 3);
  same('the row shows that date too', [strange, reflex, rsf, quiet, demolition, undated].map((a) => demuDateLabel(demuOrderSec(a, sec), when)), ['Dec 3', 'Dec 2', 'Dec 2', 'Nov 30', 'Nov 12', '']);
  same('and its age', demuAge(demuOrderSec(rsf, sec), when), '1 day');
  same('why: 1 new track, new, and nothing after two weeks or without an event', [strange, reflex, rsf, quiet, demolition, undated].map((a) => demuNewLabel(a, sec)), ['1 new track', 'new', 'new', '', '', '']);
  same('more than one track', demuNewLabel(A(1, 1, sec, { newTracks: 3 }), sec), '3 new tracks');
  same('the label ends after exactly 14 days', [demuNewLabel(A(1, 1, sec - 14 * 86_400 + 1), sec), demuNewLabel(A(1, 1, sec - 14 * 86_400), sec)], ['new', '']);
  // Launch day: what was seen before 12 October stays where its song date put it.
  same('seen before the first weekly heading of launch day: the song date, as before', demuOrderSec(A(7, t(2024, 6, 1), DEMU_SEEN_FROM - 1), sec), t(2024, 6, 1));
  same('seen from it on: that', demuOrderSec(A(7, t(2024, 6, 1), DEMU_SEEN_FROM), sec), DEMU_SEEN_FROM);
  same('the line is a Monday', new Date(DEMU_SEEN_FROM * 1000).getUTCDay(), 1);
  // Song dates that lie ahead.
  same('a new album with a song date next year stands where it came, not as "upcoming"', [demuOrderSec(A(8, t(2027, 5, 1), t(2026, 11, 20)), sec), demuAge(demuOrderSec(A(8, t(2027, 5, 1), t(2026, 11, 20)), sec), when)], [t(2026, 11, 20), '13 days']);
  same('an old one too: a wrong date does not hold the top', demuOrderSec(A(8, t(2027, 5, 1), t(2026, 3, 1)), sec), t(2026, 3, 1));
  same('a song date after the day it was seen, and past now, stays the song date', demuOrderSec(A(8, t(2026, 6, 18), t(2026, 4, 24)), sec), t(2026, 6, 18));
  // Ties, the visitor's clock, and answers from before `seenAt`.
  same('one time: the newer song first, then the higher id', order([A(1, 5, sec), A(2, 9, sec), A(3, 9, sec), A(4, undefined, sec)]), [3, 2, 1, 4]);
  same('a visitor\'s clock that runs behind never reads "upcoming"', [demuOrderSec(A(1, 5, sec + 900), sec), demuAge(demuOrderSec(A(1, 5, sec + 900), sec), when), demuNewLabel(A(1, 5, sec + 900), sec)], [sec, 'today', 'new']);
  const before = [A(1, t(2026, 11, 1)), A(2, t(2027, 1, 20)), A(3, undefined), A(4, t(2026, 11, 14))];
  same('an answer from before `seenAt` sorts as it always did, with no label', [order(before), before.map((a) => demuNewLabel(a, sec)).join('')], [[2, 4, 1, 3], '']);
  same('a field of the wrong kind is no field', [demuOrderSec(A(1, 7, String(sec)), sec), demuNewLabel(A(1, 7, String(sec)), sec), demuNewLabel(A(1, 7, sec, { newTracks: 'x' }), sec)], [7, '', 'new']);
}

for (const kind of ['group', 'age', 'date', 'sort', 'query', 'roster']) {
  const fam = listVectors.filter((v) => v.kind === kind);
  if (!fam.some((v) => !v.alsoNaive)) fail(`the ${kind} vectors prove nothing against naive()`);
}

// ── The emu's look, all year (Chad, 2026-11-19) ──────────────────────────────
// docs/superpowers/specs/2026-11-19-demu-holiday-year-design.md. Twelve looks in
// year order; each LEADS UP TO its holiday and hands over the day after (Chad:
// "once that holiday hits, it switches over to the next holiday"), by the
// VISITOR'S calendar. From 2 to 31 January the emu is plain (Chad, 2026-12-26:
// "January 2 for Valentine's Day is too early"), but on 3 January it is the
// Bitcoin miner ("just January 3 since it's just that one day"). Getting it wrong costs nothing
// but a costume on the wrong day, which is why it rides in this file rather
// than a check of its own.
//
// `naive()` is the same table built the six obvious wrong ways, each proved by
// its own vectors: NO PLAIN JANUARY (Valentine's from 2 Jan, as it was until
// 2026-12-26), NO YEAR WRAP (27–31 Dec bare, because New Year's "belongs" to
// January), THIS YEAR'S EASTER hard-coded (5 Apr 2026), LABOR DAY by a JS `%`
// that goes negative (`1 + ((1 - weekday) % 7)` is 0 for 2026), the LAST
// Thursday of November (2029 has five, and the fourth is the holiday), and UTC
// dates (a server's view, not the visitor's). The middle of each window is the
// same under all six: must-still-work.
{
  const naiveTday = (y) => { let d = 30; while (new Date(Date.UTC(y, 10, d)).getUTCDay() !== 4) d--; return d; };
  const naiveEaster = (y) => new Date(y, 3, 5);
  const naiveLabor = (y) => 1 + ((1 - new Date(y, 8, 1).getDay()) % 7);
  const naiveOn = (at) => {
    const y = at.getUTCFullYear(), m = at.getUTCMonth(), d = at.getUTCDate();
    const table = [
      ['newyear', 0, 1], ['valentines', 1, 14], ['stpatricks', 2, 17], ['easter', 3, 5], ['pizzaday', 4, 22],
      ['july4', 6, 4], ['summer', 8, naiveLabor(y)], ['podcastday', 8, 30], ['halloween', 9, 31],
      ['thanksgiving', 10, naiveTday(y)], ['christmas', 11, 26],
    ];
    for (const [look, lm, ld] of table) if (m < lm || (m === lm && d <= ld)) return look;
    return null;
  };
  const at = (sec) => new Date(sec * 1000);
  // The last minute of a look's own day is 04:59 the NEXT day in UTC, so it is
  // the vector that tells the visitor's calendar from the server's.
  const holidayVectors = [
    { kind: 'tday', label: '2026: Thursday 26 Nov', args: [2026], expect: 26, alsoNaive: true },
    { kind: 'tday', label: '2025: Thursday 27 Nov', args: [2025], expect: 27, alsoNaive: true },
    { kind: 'tday', label: '2029 has five Thursdays: the FOURTH, 22 Nov, not the 29th', args: [2029], expect: 22 },
    { kind: 'tday', label: '2030: Thursday 28 Nov', args: [2030], expect: 28, alsoNaive: true },

    { kind: 'easter', label: 'Easter 2026: 5 Apr', args: [2026], expect: 'Sun Apr 05 2026', alsoNaive: true },
    { kind: 'easter', label: 'Easter 2027: 28 Mar, not this year\'s date', args: [2027], expect: 'Sun Mar 28 2027' },
    { kind: 'easter', label: 'Easter 2024: 31 Mar', args: [2024], expect: 'Sun Mar 31 2024' },
    { kind: 'easter', label: 'Easter 2038, the latest possible: 25 Apr', args: [2038], expect: 'Sun Apr 25 2038' },
    { kind: 'easter', label: 'Easter 2285, the earliest possible: 22 Mar', args: [2285], expect: 'Sun Mar 22 2285' },

    { kind: 'labor', label: 'Labor Day 2025: 1 Sep (a Monday)', args: [2025], expect: 1, alsoNaive: true },
    { kind: 'labor', label: 'Labor Day 2026: 7 Sep (1 Sep is a Tuesday)', args: [2026], expect: 7 },
    { kind: 'labor', label: 'Labor Day 2027: 6 Sep (1 Sep is a Wednesday)', args: [2027], expect: 6 },

    // The year, look by look: each one's last minute, then the next one's first.
    { kind: 'on', label: '26 Dec 2026, 23:59 in New York (27 Dec in UTC): still Santa', args: [t(2026, 12, 26, 23, 59)], expect: 'christmas' },
    { kind: 'on', label: '27 Dec 2026, 00:00: New Year\'s, not a bare emu', args: [t(2026, 12, 27, 0, 0)], expect: 'newyear' },
    { kind: 'on', label: '31 Dec 2026, 23:59 in New York: New Year\'s', args: [t(2026, 12, 31, 23, 59)], expect: 'newyear', alsoNaive: true },
    { kind: 'on', label: '30 Dec 2026, noon: New Year\'s', args: [t(2026, 12, 30)], expect: 'newyear' },
    { kind: 'on', label: '1 Jan 2027, noon: New Year\'s', args: [t(2027, 1, 1)], expect: 'newyear', alsoNaive: true },
    { kind: 'on', label: '1 Jan 2027, 23:59 in New York: still New Year\'s', args: [t(2027, 1, 1, 23, 59)], expect: 'newyear' },
    { kind: 'on', label: '2 Jan 2027, 00:00: the plain emu, not Valentine\'s', args: [t(2027, 1, 2, 0, 0)], expect: null },
    { kind: 'on', label: '2 Jan 2027, 23:59 in New York (3 Jan in UTC): still the plain emu', args: [t(2027, 1, 2, 23, 59)], expect: null },
    { kind: 'on', label: '3 Jan 2027, 00:00: the Bitcoin miner', args: [t(2027, 1, 3, 0, 0)], expect: 'bitcoin' },
    { kind: 'on', label: '3 Jan 2027, 23:59 in New York (4 Jan in UTC): still the miner', args: [t(2027, 1, 3, 23, 59)], expect: 'bitcoin' },
    { kind: 'on', label: '4 Jan 2027, 00:00: the plain emu again', args: [t(2027, 1, 4, 0, 0)], expect: null },
    { kind: 'on', label: '31 Jan 2027, 23:59 in New York (1 Feb in UTC): still the plain emu', args: [t(2027, 1, 31, 23, 59)], expect: null },
    { kind: 'on', label: '1 Feb 2027, 00:00: Valentine\'s', args: [t(2027, 2, 1, 0, 0)], expect: 'valentines', alsoNaive: true },
    { kind: 'on', label: '14 Feb 2027, 23:59 in New York: still Valentine\'s', args: [t(2027, 2, 14, 23, 59)], expect: 'valentines' },
    { kind: 'on', label: '15 Feb 2027, 00:00: St. Patrick\'s', args: [t(2027, 2, 15, 0, 0)], expect: 'stpatricks', alsoNaive: true },
    { kind: 'on', label: '17 Mar 2027, 23:59 in New York: still St. Patrick\'s', args: [t(2027, 3, 17, 23, 59)], expect: 'stpatricks' },
    { kind: 'on', label: '18 Mar 2027, 00:00: Easter', args: [t(2027, 3, 18, 0, 0)], expect: 'easter', alsoNaive: true },
    { kind: 'on', label: 'Easter Sunday 5 Apr 2026, 23:59 in New York: still Easter', args: [t(2026, 4, 5, 23, 59)], expect: 'easter' },
    { kind: 'on', label: 'Easter Sunday 28 Mar 2027, noon: Easter', args: [t(2027, 3, 28)], expect: 'easter', alsoNaive: true },
    { kind: 'on', label: '29 Mar 2027, the day after Easter: Pizza Day, not this year\'s Easter window', args: [t(2027, 3, 29, 0, 0)], expect: 'pizzaday' },
    { kind: 'on', label: '6 Apr 2026, the day after Easter: Pizza Day', args: [t(2026, 4, 6)], expect: 'pizzaday', alsoNaive: true },
    { kind: 'on', label: '22 May 2027, 23:59 in New York: still Pizza Day', args: [t(2027, 5, 22, 23, 59)], expect: 'pizzaday' },
    { kind: 'on', label: '23 May 2027, 00:00: the Fourth', args: [t(2027, 5, 23, 0, 0)], expect: 'july4', alsoNaive: true },
    { kind: 'on', label: '4 Jul 2026, noon: the Fourth', args: [t(2026, 7, 4)], expect: 'july4', alsoNaive: true },
    { kind: 'on', label: '4 Jul 2027, 23:59 in New York: still the Fourth', args: [t(2027, 7, 4, 23, 59)], expect: 'july4' },
    { kind: 'on', label: '5 Jul 2027, 00:00: summer', args: [t(2027, 7, 5, 0, 0)], expect: 'summer', alsoNaive: true },
    { kind: 'on', label: '1 Sep 2026, before Labor Day (7 Sep): still summer', args: [t(2026, 9, 1)], expect: 'summer' },
    { kind: 'on', label: 'Labor Day 6 Sep 2027, 23:59 in New York: still summer', args: [t(2027, 9, 6, 23, 59)], expect: 'summer' },
    { kind: 'on', label: '7 Sep 2027, 00:00: Podcast Day', args: [t(2027, 9, 7, 0, 0)], expect: 'podcastday', alsoNaive: true },
    { kind: 'on', label: '30 Sep 2027, 23:59 in New York: still Podcast Day', args: [t(2027, 9, 30, 23, 59)], expect: 'podcastday' },
    { kind: 'on', label: '1 Oct 2027, 00:00: Halloween', args: [t(2027, 10, 1, 0, 0)], expect: 'halloween', alsoNaive: true },
    { kind: 'on', label: '31 Oct 2026, 23:59 in New York (1 Nov in UTC): still Halloween', args: [t(2026, 10, 31, 23, 59)], expect: 'halloween' },
    { kind: 'on', label: '1 Nov 2026, 00:00: the turkey', args: [t(2026, 11, 1, 0, 0)], expect: 'thanksgiving', alsoNaive: true },
    { kind: 'on', label: 'Thursday 19 Nov 2026, the day Chad asked: the turkey', args: [t(2026, 11, 19)], expect: 'thanksgiving', alsoNaive: true },
    { kind: 'on', label: 'Thanksgiving Day 2026, 23:30 in New York (Friday in UTC): still the turkey', args: [t(2026, 11, 26, 23, 30)], expect: 'thanksgiving' },
    { kind: 'on', label: 'Black Friday 27 Nov 2026, 00:00: the Santa hat', args: [t(2026, 11, 27, 0, 0)], expect: 'christmas', alsoNaive: true },
    { kind: 'on', label: 'Monday 30 Nov 2026: Santa, not a bare emu', args: [t(2026, 11, 30)], expect: 'christmas', alsoNaive: true },
    { kind: 'on', label: 'Thanksgiving 22 Nov 2029: the turkey', args: [t(2029, 11, 22)], expect: 'thanksgiving', alsoNaive: true },
    { kind: 'on', label: 'Friday 23 Nov 2029 is after the FOURTH Thursday: Santa', args: [t(2029, 11, 23)], expect: 'christmas' },
    { kind: 'on', label: 'Friday 29 Nov 2024, after Thursday the 28th: Santa', args: [t(2024, 11, 29)], expect: 'christmas', alsoNaive: true },
    { kind: 'on', label: '2038, Easter at its latest (25 Apr): 24 Apr is still Easter', args: [t(2038, 4, 24)], expect: 'easter' },
    { kind: 'on', label: '2285, Easter at its earliest (22 Mar): 18 Mar is already Easter', args: [t(2285, 3, 18)], expect: 'easter', alsoNaive: true },

    ...['newyear', 'bitcoin', 'valentines', 'stpatricks', 'easter', 'pizzaday', 'july4', 'summer', 'podcastday', 'halloween', 'thanksgiving', 'christmas']
      .filter((look) => look !== 'july4')
      .map((look) => ({ kind: 'for', label: `?holiday=${look} on 4 Jul`, args: [t(2026, 7, 4), look], expect: look })),
    { kind: 'for', label: '?holiday=july4 in November', args: [t(2026, 11, 24), 'july4'], expect: 'july4' },
    { kind: 'for', label: '?holiday=none in the turkey\'s weeks: the plain emu', args: [t(2026, 11, 24), 'none'], expect: null },
    { kind: 'for', label: '?holiday=valentines in January: forced, as on any day', args: [t(2027, 1, 15), 'valentines'], expect: 'valentines', alsoNaive: true },
    { kind: 'for', label: '?holiday=newyear in January', args: [t(2027, 1, 15), 'newyear'], expect: 'newyear' },
    { kind: 'for', label: '?holiday=none in January: the plain emu', args: [t(2027, 1, 15), 'none'], expect: null },
    { kind: 'for', label: '?holiday=birthday in January is no look: the calendar decides, the plain emu', args: [t(2027, 1, 15), 'birthday'], expect: null },
    { kind: 'for', label: '?holiday=birthday is no look: the calendar decides', args: [t(2026, 11, 24), 'birthday'], expect: 'thanksgiving', alsoNaive: true },
    { kind: 'for', label: 'no ?holiday: the calendar decides', args: [t(2026, 11, 24), null], expect: 'thanksgiving', alsoNaive: true },
    { kind: 'for', label: '?holiday=Easter (a capital) is not a look name', args: [t(2026, 7, 4), 'Easter'], expect: 'july4', alsoNaive: true },
  ];
  const runHoliday = (impl, v) => {
    const real = impl === 'real';
    switch (v.kind) {
      case 'tday': return real ? thanksgivingDay(v.args[0]) : naiveTday(v.args[0]);
      case 'easter': return (real ? easterSunday(v.args[0]) : naiveEaster(v.args[0])).toDateString();
      case 'labor': return real ? laborDay(v.args[0]) : naiveLabor(v.args[0]);
      case 'on': return real ? demuHolidayOn(at(v.args[0])) : naiveOn(at(v.args[0]));
      case 'for': return real ? demuHolidayFor(at(v.args[0]), v.args[1]) : naiveOn(at(v.args[0]));
    }
  };
  const callHoliday = (impl, v) => {
    try { return JSON.stringify(runHoliday(impl, v)); } catch (e) { return `threw ${(e && e.message) || e}`; }
  };
  console.log('\nThe emu\'s look — the shipping answer:');
  for (const v of holidayVectors) {
    const got = callHoliday('real', v);
    if (got !== JSON.stringify(v.expect)) fail(`"${v.label}" — expected ${JSON.stringify(v.expect)}, got ${got}`);
    else ok(v.label);
  }
  console.log('\nThe emu\'s look — the replay against naive():');
  replayVectors({ vectors: holidayVectors, invoke: callHoliday, fail });
  for (const kind of ['tday', 'easter', 'labor', 'on', 'for']) {
    if (!holidayVectors.some((v) => v.kind === kind && !v.alsoNaive)) fail(`the ${kind} holiday vectors prove nothing against naive()`);
  }
  // The table and the names must agree, and the year must run in order.
  if (JSON.stringify(DEMU_HOLIDAYS) !== JSON.stringify(['newyear', 'bitcoin', 'valentines', 'stpatricks', 'easter', 'pizzaday', 'july4', 'summer', 'podcastday', 'halloween', 'thanksgiving', 'christmas'])) {
    fail(`DEMU_HOLIDAYS is ${JSON.stringify(DEMU_HOLIDAYS)}`);
  } else ok('DEMU_HOLIDAYS names the twelve looks in year order');
  // The looks of four years come in DEMU_HOLIDAYS order, and only 2 and 4 to 31 January have none.
  for (const year of [2026, 2027, 2028, 2038]) {
    const seen = []; const plain = [];
    for (let d = new Date(year, 0, 1, 12); d.getFullYear() === year; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) {
      const look = demuHolidayOn(d);
      if (look === null) plain.push(`${d.getMonth() + 1}/${d.getDate()}`);
      if (seen[seen.length - 1] !== look) seen.push(look);
    }
    const [newyear, bitcoin, ...rest] = DEMU_HOLIDAYS;
    const want = [newyear, null, bitcoin, null, ...rest, 'newyear'];
    if (JSON.stringify(seen) !== JSON.stringify(want)) fail(`${year}: the looks run ${seen.join(' → ')}`);
    else if (plain.length !== 29 || plain[0] !== '1/2' || plain[1] !== '1/4' || plain[28] !== '1/31') fail(`${year}: the emu is plain on ${plain.join(' ')}`);
    else ok(`${year}: the looks in order, ending on New Year's, and the emu plain on 2 and 4 to 31 January only`);
  }
}

// ── The module must stay loadable under plain Node ───────────────────────────
// ─── The New music list (Chad, 2026-12-08) ───────────────────────────────────
// "every host, value-block feeds only, AI music stays, red X removes spam only".
// `newMusicRows` keeps EVERY host (no `demuPlatformOf` rule), and gives the yellow
// emu only to a feed the DeMu rule keeps: on New music the emu still means DeMu.
{
  const closed = (url) => (String(url).includes('closed.example') ? 'Closed Host' : null);
  const got = newMusicRows([
    { id: 1, podcastGuid: 'g1', title: 'Wavlake album', generator: 'Wavlake', url: 'https://wavlake.com/feed/music/x', newestItemPubdate: 10 },
    { id: 2, podcastGuid: 'g2', title: 'Fountain album', generator: 'Fountain', url: 'https://feeds.fountain.fm/x', newestItemPubdate: 11 },
    { id: 3, podcastGuid: 'g3', title: 'Podhome album', generator: 'Podhome (https://www.podhome.fm)', url: 'https://serve.podhome.fm/x', newestItemPubdate: 12 },
    { id: 4, podcastGuid: 'g4', title: 'Self album', generator: '', url: 'https://artist.example/feed.xml', newestItemPubdate: 13 },
    { id: 5, podcastGuid: 'g5', title: 'Dead album', generator: '', url: 'https://artist.example/dead.xml', newestItemPubdate: 14, dead: 1 },
    { id: 6, podcastGuid: 'g6', title: 'Closed album', generator: '', url: 'https://closed.example/x.xml', newestItemPubdate: 15 },
    { id: 7, podcastGuid: 'g7', title: 'Fountain, other tool', generator: 'Other', url: 'https://feeds.fountain.fm/y', newestItemPubdate: 16 },
    { id: 8, podcastGuid: 'g8', title: 'No generator field', url: 'https://artist.example/n.xml', newestItemPubdate: 17 },
    { id: 9, podcastGuid: 'G4', title: 'Self album, older copy', generator: '', url: 'https://artist.example/old.xml', newestItemPubdate: 3 },
    { id: 10, podcastGuid: 'g10', title: 'Epoch', generator: '', url: 'https://epochradio.com/feed/z', newestItemPubdate: 9 },
  ], closed);
  const shape = got.map((a) => [a.id, a.app ?? null, a.medium]).sort((x, y) => x[0] - y[0]);
  const want = [[1, 'wavlake', 'music'], [2, 'fountain', 'music'], [3, 'podhome', 'music'], [4, 'self', 'music'], [7, null, 'music'], [8, null, 'music'], [10, 'epoch', 'music']];
  if (JSON.stringify(shape) !== JSON.stringify(want)) fail(`newMusicRows gave ${JSON.stringify(shape)}, want ${JSON.stringify(want)}`);
  else ok('newMusicRows keeps every host, drops dead and closed, one row per guid, emu only for a DeMu feed');
  // The DeMu roster of the same rows is a strict subset: nothing on /demu is missing from New music.
  const demuIds = demuRosterRows([
    { id: 4, podcastGuid: 'g4', title: 'Self album', generator: '', url: 'https://artist.example/feed.xml', newestItemPubdate: 13 },
  ], closed).map((a) => a.id);
  if (!demuIds.every((id) => got.some((a) => a.id === id))) fail('newMusicRows lost a feed that the DeMu roster keeps');
  else ok('every DeMu roster feed is on New music');

  const now = 1_000_000;
  const win = newMusicWindow([
    { id: 1, title: 'a', medium: 'music', newestItemPubdate: 100 },
    { id: 2, title: 'b', medium: 'music', newestItemPubdate: 300 },
    { id: 3, title: 'c', medium: 'music', newestItemPubdate: 200 },
  ], now, 2).map((a) => a.id);
  if (JSON.stringify(win) !== JSON.stringify([2, 3])) fail(`newMusicWindow gave ${JSON.stringify(win)}, want [2,3]`);
  else ok('newMusicWindow keeps the newest n, newest first');
  // New music folds in the DeMu roster (Chad, 2026-12-16: "Why does DeMu have newer
  // music than the new tab?"). Live, 0 of 1,000 New rows carried a DeMu date, so DeMu's
  // top three were missing or low on New: an album PI had not dated (Heart Fires Burn),
  // a new album with older track dates (Bent Reality), an old album with a new track
  // (Strange Love). The shapes below are those three, cut to the fields the order reads.
  {
    const DAY = 86_400, NOW = 1_800_000_000;
    const newList = [
      { id: 10, podcastGuid: 'g10', title: 'Recycler', medium: 'music', newestItemPubdate: NOW - 5 * DAY },
      { id: 11, podcastGuid: 'g11', title: 'Bent Reality', medium: 'music', newestItemPubdate: NOW - 15 * DAY },
      { id: 12, podcastGuid: 'g12', title: 'Strange Love', medium: 'music', newestItemPubdate: NOW - 200 * DAY },
      { id: 13, podcastGuid: 'g13', title: 'Old', medium: 'music', newestItemPubdate: NOW - 300 * DAY },
      { id: 14, podcastGuid: 'G14', title: 'Same guid, other id', medium: 'music', newestItemPubdate: NOW - 6 * DAY },
    ];
    const demuList = [
      { id: 20, podcastGuid: 'g20', title: 'Heart Fires Burn', medium: 'music', seenAt: NOW - DAY / 2, app: 'self' },
      { id: 11, podcastGuid: 'g11', title: 'Bent Reality', medium: 'music', newestItemPubdate: NOW - 15 * DAY, seenAt: NOW - 1 * DAY },
      { id: 12, podcastGuid: 'g12', title: 'Strange Love', medium: 'music', newestItemPubdate: NOW - 200 * DAY, seenAt: NOW - 4 * DAY, newTracks: 1 },
      { id: 99, podcastGuid: 'g14', title: 'Same guid, other id', medium: 'music', newestItemPubdate: NOW - 6 * DAY, seenAt: NOW - 2 * DAY },
      { id: 30, podcastGuid: 'g30', title: 'Old DeMu album', medium: 'music', newestItemPubdate: NOW - 400 * DAY },
    ];
    const got = newMusicWithDemu(newList, demuList, NOW, 6);
    const ids = got.albums.map((a) => a.id);
    const want = [20, 11, 14, 12, 10, 13];
    if (JSON.stringify(ids) !== JSON.stringify(want)) fail(`newMusicWithDemu order ${JSON.stringify(ids)}, want ${JSON.stringify(want)}`);
    else ok('newMusicWithDemu: an undated DeMu album joins on top, DeMu dates place Bent Reality and Strange Love, the cap holds');
    const sl = got.albums.find((a) => a.id === 12);
    if (sl?.seenAt !== NOW - 4 * DAY || sl?.newTracks !== 1) fail(`newMusicWithDemu lost Strange Love's seenAt/newTracks: ${JSON.stringify(sl)}`);
    else ok('newMusicWithDemu: an album on both takes seenAt and newTracks');
    if (got.albums.some((a) => a.id === 99)) fail('newMusicWithDemu added a second row for a guid New already lists');
    else ok('newMusicWithDemu: one row per guid (New keeps its own id)');
    if (JSON.stringify(got.added) !== JSON.stringify([20])) fail(`newMusicWithDemu added ${JSON.stringify(got.added)}, want [20]`);
    else ok('newMusicWithDemu names the albums that joined, for their tag texts');
    const plain = newMusicWithDemu(newList, [], NOW, 3).albums.map((a) => a.id);
    if (JSON.stringify(plain) !== JSON.stringify([10, 14, 11])) fail(`newMusicWithDemu with no DeMu: ${JSON.stringify(plain)}`);
    else ok('newMusicWithDemu with no DeMu list: New by its own dates, capped');
  }
  if (NEW_MUSIC_NEEDS_VALUE !== true || NEW_MUSIC_MAX !== 1000 || NEW_MUSIC_WINDOW !== 1500) {
    fail(`New music constants: needsValue ${NEW_MUSIC_NEEDS_VALUE}, max ${NEW_MUSIC_MAX}, window ${NEW_MUSIC_WINDOW}`);
  } else ok('New music: value block required, 1,000 albums, window 1,500');
  if (demuAppOf('Wavlake', 'https://wavlake.com/feed/music/x') !== 'wavlake') fail('demuAppOf: a Wavlake feed is not `wavlake`');
  else ok('demuAppOf names Wavlake');

  // What one /api/new-music request does (`getNewMusicRoster`). COLD is an instance
  // with no list and no saved copy to read: a cold request after a failed
  // rebuild must not start another one inside the retry minute, or each load and
  // each "try again" sends Podcast Index a full rebuild (the 28 MB bymedium read
  // and the value file) while it is answering 429 (final review of layout B).
  const H = 3_600_000, M = 60_000, T = 10 * H;
  const step = (o) => newMusicStep({ now: T, builtAt: null, failedAt: 0, inFlight: false, freshMs: 3 * H, retryMs: M, ...o });
  const STEPS = [
    ['cold, never failed: build', {}, 'build'],
    ['cold, failed 10 s ago: refuse at once', { failedAt: T - 10_000 }, 'refuse'],
    ['cold, failed exactly a minute ago: still refuse', { failedAt: T - M }, 'refuse'],
    ['cold, failed 61 s ago: build again', { failedAt: T - 61_000 }, 'build'],
    ['cold, failed 10 s ago, a rebuild running: join it', { failedAt: T - 10_000, inFlight: true }, 'build'],
    ['warm and fresh: serve', { builtAt: T - H }, 'serve'],
    ['warm and stale: serve, and rebuild after', { builtAt: T - 4 * H }, 'serve+rebuild'],
    ['warm and stale, a rebuild running: serve', { builtAt: T - 4 * H, inFlight: true }, 'serve'],
    ['warm and stale, failed 10 s ago: serve', { builtAt: T - 4 * H, failedAt: T - 10_000 }, 'serve'],
    ['a fresh copy that another deploy saved: serve, and rebuild after', { builtAt: T - H, otherDeploy: true }, 'serve+rebuild'],
    ['another deploy\'s copy, a rebuild running: serve', { builtAt: T - H, otherDeploy: true, inFlight: true }, 'serve'],
    ['another deploy\'s copy, failed 10 s ago: serve', { builtAt: T - H, otherDeploy: true, failedAt: T - 10_000 }, 'serve'],
  ];
  for (const [name, o, want] of STEPS) {
    const got = step(o);
    if (got !== want) fail(`newMusicStep, ${name}: ${got}, want ${want}`);
    else ok(`newMusicStep, ${name}`);
  }
}

{
  for (const path of ['lib/demu.ts', 'lib/demu-hide-list.ts', 'lib/demu-holiday.ts', 'lib/demu-generators.ts']) {
    const problems = importFreeProblems(path);
    if (problems.length) {
      explainImportFree(path, problems);
      failures++;
    } else ok(`${path} is import-free`);
  }
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
