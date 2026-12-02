// Which four pictures a playlist's 2 x 2 cover shows (lib/community/cover-pick.ts).
//
// Usage:
//   npm run check:coverpick
//
// WHY. The grid took the first four SONGS and never compared their pictures, so
// two songs of one album drew the same picture twice. Chad, 2026-12-02: "if like
// two of the four pictures were the same. Can we move to the next one, maybe?"
// The walk now passes over a picture the grid already has, and tries the next
// song, until four are different.
//
// WHAT IT PINS, and each is a way the obvious version goes wrong:
//   1. The walk itself, against the old `songs.slice(0, 4)`: order, repeats, dead
//      tiles, closed hosts, fewer than four songs, one picture behind two links.
//   2. What it COSTS. A playlist whose first four pictures differ asks for four
//      songs and four images, as before; 500 songs of one album cost one image.
//   3. What marks a cover `failed` (kept 5 minutes, not a day): a transient miss
//      that was passed over, and never a permanent one.
//   4. `samePicture`, on real tiles through sharp. It needs BOTH numbers: the
//      average alone calls two mostly black covers the same.
//   5. The places left when there are fewer than four pictures.
//
// Nothing here uses the network: the loader is a stub, the pictures are drawn.

import sharp from 'sharp';
import {
  COVER_TILES, COVER_ROUNDS, COVER_MAX_SONGS, COVER_MAX_IMAGES, COVER_BUDGET_MS,
  pickCoverTiles, pickCoverLinks, coverLinkKey, coverSpots, samePicture,
} from '../lib/community/cover-pick.ts';
import { tilePrint, composeCover, COVER_BG } from '../lib/community/cover-compose.ts';
import { closedService } from '../lib/moved-feeds.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failed = 0;
const fail = (m) => { console.error('  ✗ ' + m); failed++; };
const ok = (m) => console.log('  ok   ' + m);
const j = (v) => JSON.stringify(v);
const equal = (name, got, want) => (j(got) === j(want) ? ok(name) : fail(`${name}\n      got  ${j(got)}\n      want ${j(want)}`));
const check = (name, cond) => (cond ? ok(name) : fail(name));

{
  const f = 'lib/community/cover-pick.ts';
  const p = importFreeProblems(f);
  if (p.length) { explainImportFree(f, p); failed++; } else ok(f + ' import-free');
}

// ---------------------------------------------------------------------------
console.log('\n1. The walk');
// ---------------------------------------------------------------------------
// A song is its picture's link: null = it has none, undefined = Podcast Index
// could not be asked. `pics` says what is behind a link: a letter is a picture
// (the same letter is the same picture), '404' is gone, '500' a bad minute.
const CLOSED = 'https://media.rssblue.com/podcasts/kick-it/cover.jpg';
const PRINT = (letter) => Array.from({ length: 12 }, (_, i) => (letter.charCodeAt(0) * 37 + i * 11) % 256);
function stub(pics, { msPerImage = 0 } = {}) {
  const log = { songs: 0, rounds: 0, images: [] };
  let clock = 0;
  return {
    log,
    io: {
      artOf: async (songs) => { log.rounds++; log.songs += songs.length; return songs; },
      closed: (u) => !!closedService(u),
      load: async (u) => {
        log.images.push(u);
        clock += msPerImage;
        const p = pics[u];
        if (p === '404') return 'unusable';
        if (p === '500' || p === undefined) return 'transient';
        return { tile: p, print: PRINT(p) };
      },
      now: () => clock,
    },
  };
}
// What the code did before: the first four songs, dead ones left out.
const naive = async (songs, io) => {
  const tiles = [];
  let bad = false;
  for (const u of await io.artOf(songs.slice(0, 4))) {
    if (u === undefined) { bad = true; continue; }
    if (u === null || io.closed(u)) continue;
    const t = await io.load(u);
    if (t === 'transient') bad = true;
    if (typeof t !== 'string') tiles.push(t.tile);
  }
  return { tiles, failed: bad };
};
const L = Object.fromEntries([...'abcdefgh'].map((c) => [c, `https://h.example/${c}.jpg`]));
const pics = { ...Object.fromEntries([...'abcdefgh'].map((c) => [L[c], c.toUpperCase()])),
  'https://h.example/dead.jpg': '404', 'https://h.example/dead2.jpg': '404', 'https://h.example/slow.jpg': '500',
  // One picture behind two links: the song's own file, and the album's at another size.
  'https://cdn.example/a-3000.png?skv=x': 'A' };
const dead = 'https://h.example/dead.jpg', dead2 = 'https://h.example/dead2.jpg', slow = 'https://h.example/slow.jpg', twinOfA = 'https://cdn.example/a-3000.png?skv=x';
const WALK = [
  { label: 'all four different: the first four, in order', songs: [L.a, L.b, L.c, L.d, L.e], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 4, songsAsked: 4, alsoNaive: true },
  { label: 'two the same: the next song fills the place', songs: [L.a, L.b, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 4, songsAsked: 5 },
  { label: 'two pairs: two more songs are needed', songs: [L.a, L.a, L.b, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 4, songsAsked: 6 },
  { label: 'all the same: one picture, one image fetched', songs: [L.a, L.a, L.a, L.a, L.a, L.a], want: { tiles: ['A'], failed: false }, images: 1, songsAsked: 6 },
  { label: 'one picture behind two links: not drawn twice', songs: [L.a, twinOfA, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 5, songsAsked: 5 },
  { label: 'a dead tile is passed over, the next song fills it', songs: [L.a, dead, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 5, songsAsked: 5 },
  { label: 'the same dead link twice is fetched once', songs: [dead, dead, dead2, L.a, dead, L.b], want: { tiles: ['A', 'B'], failed: false }, images: 4, songsAsked: 6 },
  { label: 'a song with no picture is passed over', songs: [L.a, null, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 4, songsAsked: 5 },
  { label: 'a closed host is passed over and never fetched', songs: [L.a, CLOSED, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 4, songsAsked: 5 },
  { label: 'fewer than four songs: what there is', songs: [L.a, L.b], want: { tiles: ['A', 'B'], failed: false }, images: 2, songsAsked: 2, alsoNaive: true },
  { label: 'no songs: nothing, and nothing asked', songs: [], want: { tiles: [], failed: false }, images: 0, songsAsked: 0, alsoNaive: true },
  { label: 'every picture dead: nothing, not failed', songs: [dead, dead2], want: { tiles: [], failed: false }, images: 2, songsAsked: 2, alsoNaive: true },
  // A transient miss: the next song fills the place, and the cover is kept 5 minutes only.
  { label: 'a transient miss is passed over AND marks the cover', songs: [L.a, slow, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: true }, images: 5, songsAsked: 5 },
  { label: 'a song nobody could ask about marks the cover', songs: [L.a, undefined, L.b, L.c, L.d], want: { tiles: ['A', 'B', 'C', 'D'], failed: true }, images: 4, songsAsked: 5 },
  // …but only one the walk REACHED. The fourth picture came first, so this song changed nothing.
  { label: 'a miss after the fourth picture does not mark it', songs: [L.a, L.a, L.b, L.c, L.d, slow, undefined], want: { tiles: ['A', 'B', 'C', 'D'], failed: false }, images: 4, songsAsked: 7 },
  // Podcast Index is down: one round says so, and the walk does not ask twice more.
  { label: 'a whole round nobody could ask about stops the walk', songs: Array(20).fill(undefined), want: { tiles: [], failed: true }, images: 0, songsAsked: 4, alsoNaive: true },
];
for (const v of WALK) {
  const s = stub(pics);
  const got = await pickCoverTiles(v.songs, s.io);
  equal(v.label, got, v.want);
  equal(`  …songs asked about, images fetched`, [s.log.songs, s.log.images.length], [v.songsAsked, v.images]);
  const n = await naive(v.songs, stub(pics).io);
  const same = j(n) === j(v.want);
  if (v.alsoNaive) check(`  …and the old first-four rule agrees (must still work)`, same);
  else check(`  …and the old first-four rule gets it wrong`, !same);
}

// ---------------------------------------------------------------------------
console.log('\n2. What it costs');
// ---------------------------------------------------------------------------
check('the first round is four songs, as before', COVER_ROUNDS[0] === 4 && COVER_TILES === 4);
check('the song cap is the sum of the rounds', COVER_MAX_SONGS === COVER_ROUNDS.reduce((a, b) => a + b, 0));
check('the song cap is under one page of /api/playlist (100)', COVER_MAX_SONGS <= 40);
{
  const s = stub(pics);
  const got = await pickCoverTiles(Array(500).fill(L.a), s.io);
  equal('500 songs of one album: one tile, one image, the song cap', [got.tiles, got.failed, s.log.songs, s.log.images.length], [['A'], false, COVER_MAX_SONGS, 1]);
}
{
  // 500 songs, every link dead and different: the image cap holds, and the
  // answer is the same next time, so the cover is not `failed`.
  const many = Array.from({ length: 500 }, (_, i) => `https://h.example/gone-${i}.jpg`);
  const s = stub(Object.fromEntries(many.map((u) => [u, '404'])));
  const got = await pickCoverTiles(many, s.io);
  equal('500 dead links: the image cap, not failed', [got.tiles, got.failed, s.log.images.length], [[], false, COVER_MAX_IMAGES]);
  check('…and no further round is asked once the image cap is spent', s.log.songs <= COVER_ROUNDS[0] + COVER_ROUNDS[1]);
}
{
  // Hosts that each time out after 10 s: no new fetch starts past the budget,
  // and a walk that the clock cut short is `failed`, because a better minute
  // would give another cover.
  const many = Array.from({ length: 500 }, (_, i) => `https://h.example/slow-${i}.jpg`);
  const s = stub(Object.fromEntries(many.map((u) => [u, '500'])), { msPerImage: 10_000 });
  const got = await pickCoverTiles(many, s.io);
  check('slow hosts: the clock stops the walk', s.log.images.length === Math.ceil(COVER_BUDGET_MS / 10_000));
  check('…so the images take no longer than the old four (4 x 10 s)', COVER_BUDGET_MS + 10_000 <= 40_000);
  equal('…and the cover is failed', got, { tiles: [], failed: true });
}
{
  // Slow but GOOD hosts: everything loaded, yet the clock cut it short of four.
  const many = [L.a, twinOfA, L.b, twinOfA + '2', L.c, L.d];
  const s = stub({ ...pics, [twinOfA + '2']: 'A' }, { msPerImage: 11_000 });
  const got = await pickCoverTiles(many, s.io);
  equal('cut short by the clock with no miss: still failed', got, { tiles: ['A', 'B'], failed: true });
}
{
  // The lookup itself throws: failed, nothing drawn, never a throw out of here.
  const got = await pickCoverTiles([L.a], { ...stub(pics).io, artOf: async () => { throw new Error('PI down'); } });
  equal('a lookup that throws: failed', got, { tiles: [], failed: true });
}
{
  // …and what earlier rounds found is kept.
  const s = stub(pics);
  let n = 0;
  const got = await pickCoverTiles([L.a, L.a, L.b, L.b, L.c], { ...s.io, artOf: async (x) => { if (n++) throw new Error('PI down'); return x; } });
  equal('a later lookup that throws keeps the earlier tiles', got, { tiles: ['A', 'B'], failed: true });
}

// ---------------------------------------------------------------------------
console.log('\n3. Links: the half the playlist maker shares');
// ---------------------------------------------------------------------------
{
  const closed = (u) => !!closedService(u);
  const LINKS = [
    { label: 'all different', urls: [L.a, L.b, L.c, L.d, L.e], want: [L.a, L.b, L.c, L.d], alsoNaive: true },
    { label: 'two the same', urls: [L.a, L.b, L.b, L.c, L.d], want: [L.a, L.b, L.c, L.d] },
    { label: 'all the same', urls: [L.a, L.a, L.a, L.a, L.a], want: [L.a] },
    { label: 'no picture, and none known', urls: [null, L.a, undefined, L.b], want: [L.a, L.b] },
    { label: 'a closed host', urls: [CLOSED, L.a, L.b], want: [L.a, L.b] },
    { label: 'a space and %20 are one request', urls: ['https://h.example/x y.jpg', 'https://h.example/x%20y.jpg', L.a], want: ['https://h.example/x y.jpg', L.a] },
    { label: 'host case and a fragment are one request', urls: ['https://H.example/x.jpg', 'https://h.example/x.jpg#top', L.a], want: ['https://H.example/x.jpg', L.a] },
    // Really different pictures. A query NAMES the picture on many hosts, so
    // dropping it (the obvious shortcut) loses real covers. The server's pixel
    // test catches a twin that differs only in its query.
    { label: 'the query is part of the link', urls: ['https://h.example/img?id=1', 'https://h.example/img?id=2'], want: ['https://h.example/img?id=1', 'https://h.example/img?id=2'], alsoNaive: true },
    { label: 'the path is case-sensitive', urls: ['https://h.example/A.jpg', 'https://h.example/a.jpg'], want: ['https://h.example/A.jpg', 'https://h.example/a.jpg'], alsoNaive: true },
    { label: 'an unreadable link is one link, not a throw', urls: ['not a url', 'not a url', L.a], want: ['not a url', L.a] },
  ];
  const naiveLinks = (urls) => urls.slice(0, 4).map((u) => u ?? null);
  for (const v of LINKS) {
    equal('links: ' + v.label, pickCoverLinks(v.urls, closed), v.want);
    const same = j(naiveLinks(v.urls)) === j(v.want);
    if (v.alsoNaive) check('  …and the old first-four rule agrees (must still work)', same);
    else check('  …and the old first-four rule gets it wrong', !same);
  }
  equal('links: no further than the song cap', pickCoverLinks([...Array(COVER_MAX_SONGS).fill(L.a), L.b], closed), [L.a]);
  check('one key for one request', coverLinkKey('https://h.example/x y.jpg') === coverLinkKey('https://h.example/x%20y.jpg'));
  // The maker and the server must agree whenever links are all there is to know.
  for (const v of WALK.filter((x) => x.songs.every((u) => u == null || (pics[u] ?? '').length === 1 && u !== twinOfA) || x.songs.includes(CLOSED))) {
    const server = (await pickCoverTiles(v.songs, stub(pics).io)).tiles;
    equal(`the maker shows what the server picks: ${v.label}`, pickCoverLinks(v.songs, closed).map((u) => pics[u]), server);
  }
}

// ---------------------------------------------------------------------------
console.log('\n4. The places left');
// ---------------------------------------------------------------------------
equal('four: each once', coverSpots(4), [0, 1, 2, 3]);
equal('three: A B / C A — the repeat is across from itself', coverSpots(3), [0, 1, 2, 0]);
equal('two: A B / B A', coverSpots(2), [0, 1, 1, 0]);
equal('one: all four', coverSpots(1), [0, 0, 0, 0]);
equal('none', coverSpots(0), []);
for (const n of [2, 3]) {
  const [a, b, c, d] = coverSpots(n);
  check(`${n} pictures: no picture is beside or above itself`, a !== b && c !== d && a !== c && b !== d);
}

// ---------------------------------------------------------------------------
console.log('\n5. samePicture, on real tiles');
// ---------------------------------------------------------------------------
// Through the same steps as a tile: fit to 700 x 700, flatten, PNG, print.
// Measured 2026-12-02 on 490 real covers (the first 40 songs of 26 playlists):
// one picture behind two links had a mean of at most 0.86 and a largest cell of
// at most 5; the nearest two DIFFERENT pictures had a largest cell of 75. The
// same file re-encoded at 300 px or more, quality 60: mean at most 4.98, cell 24.
const asTile = async (buf) => tilePrint(await sharp(buf).resize(700, 700, { fit: 'cover' }).flatten({ background: COVER_BG }).png().toBuffer());
const svg = (body, bg = '#1b2a4a') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="1400"><rect width="1400" height="1400" fill="${bg}"/>${body}</svg>`);
const BODY = '<circle cx="620" cy="560" r="380" fill="#d8443c"/><rect x="180" y="980" width="900" height="160" fill="#f3e9c8"/><polygon points="900,120 1340,700 760,820" fill="#3ca66b"/><circle cx="1100" cy="1180" r="140" fill="#7b5cd6"/>';
const base = await sharp(svg(BODY)).png().toBuffer();
const P0 = await asTile(base);
const meanOf = (a, b) => a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length;
// The obvious wrong versions: the average alone, and the bytes.
const meanOnly = (a, b) => a.length === b.length && meanOf([...a], [...b]) <= 8;
for (const [size, enc] of [[300, 'jpeg'], [500, 'webp'], [1000, 'jpeg'], [1400, 'png']]) {
  const other = await sharp(base).resize(size, size).toFormat(enc, { quality: 60 }).toBuffer();
  check(`the same picture at ${size} px ${enc} is the same`, samePicture(P0, await asTile(other)));
}
check('a picture is the same as itself', samePicture(P0, P0));
check('a grey PNG and its RGB copy are the same', samePicture(
  await asTile(await sharp(base).greyscale().toColourspace('b-w').png().toBuffer()),
  await asTile(await sharp(base).greyscale().toColourspace('srgb').png().toBuffer()),
));
const DIFFERENT = [
  // "Bloodshot Lies" and "Bloodshot Lies — THE ALBUM" (The Doerfels): one
  // drawing, two covers. Measured mean 1.95, largest cell 145.
  ['the album of a single: the same drawing with words and a mark on it', base,
    await sharp(svg(BODY + '<rect x="940" y="900" width="330" height="70" fill="#ff7a4d"/><rect x="40" y="40" width="90" height="60" fill="#fff"/>')).png().toBuffer(), true],
  // "Death by Lions" and "Survival Guide": two black covers with a thin line of
  // words. Measured mean 6.0, largest cell 135.
  ['two black covers with different words', await sharp(svg('<rect x="80" y="560" width="1200" height="22" fill="#333"/>', '#000')).png().toBuffer(),
    await sharp(svg('<rect x="60" y="640" width="1280" height="36" fill="#e9c46a"/>', '#000')).png().toBuffer(), true],
  ['the mirror image', base, await sharp(base).flop().png().toBuffer(), false],
  ['another colour', base, await sharp(base).modulate({ hue: 120 }).png().toBuffer(), false],
  ['black and near-black with a star', await sharp(svg('', '#000')).png().toBuffer(), await sharp(svg('<circle cx="700" cy="700" r="60" fill="#888"/>', '#000')).png().toBuffer(), true],
];
for (const [label, a, b, meanGetsItWrong] of DIFFERENT) {
  const [pa, pb] = [await asTile(a), await asTile(b)];
  check(`different: ${label}`, !samePicture(pa, pb) && !samePicture(pb, pa));
  if (meanGetsItWrong) check('  …and the average alone calls them the same', meanOnly(pa, pb));
}
check('prints of two sizes are never the same', !samePicture([1, 2, 3], [1, 2, 3, 4]));
check('two empty prints are not a match', !samePicture([], []));

// ---------------------------------------------------------------------------
console.log('\n6. The drawn cover: A B / B A');
// ---------------------------------------------------------------------------
{
  const flat = (c) => sharp({ create: { width: 700, height: 700, channels: 3, background: c } }).png().toBuffer();
  const tiles = [await flat('#ff0000'), await flat('#0000ff')];
  const jpg = await composeCover(coverSpots(tiles.length).map((i) => tiles[i]));
  const at = async (x, y) => { const [r, , b] = await sharp(jpg).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer(); return r > b ? 'A' : 'B'; };
  equal('top left, top right, bottom left, bottom right', [await at(350, 350), await at(1050, 350), await at(350, 1050), await at(1050, 1050)], ['A', 'B', 'B', 'A']);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
