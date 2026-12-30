// check:clipsound — the sound of a clip out of a video file, and none of its picture (lib/clip-video/sound-parts.ts).
//
// WHY THIS EXISTS. A place that is read wrong gives a clip with noise or other words, and a join that is wrong
// reads the picture again: 83 MB for 2 MB of sound (2026-12-29). The browser's half, with a real file, is
// `npm run e2e:clipsound`.
//
// WHAT IT PINS, on MP4 files that are built here box by box:
//   - the tables are found with the index at the start and at the end, whichever track comes first, with some
//     small looks that never hold the picture's own table;
//   - every other file is null: the sound only, no MP4, fragments, two sounds, a table that goes on past its end;
//   - each packet's place, from both forms of the offsets and of the sizes, also for plain PCM;
//   - close pieces are one request, the number of requests stays near its limit, and no request is over 4 MB;
//   - what the panel says of the two shows that were measured.
import { MAX_ASKS, findSound, joinPlaces, placesOf, soundDataUse, soundIndex } from '../lib/clip-video/sound-parts.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let fails = 0;
let count = 0;
const equal = (name, got, want) => {
  count += 1;
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails += 1; console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const problems = importFreeProblems('lib/clip-video/sound-parts.ts');
if (problems.length) { explainImportFree('lib/clip-video/sound-parts.ts', problems); fails += 1; }

// ---- a file, box by box --------------------------------------------------------------------------
const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32BE(v, i * 4)); return b; };
const u64 = (...n) => { const b = Buffer.alloc(n.length * 8); n.forEach((v, i) => b.writeBigUInt64BE(BigInt(v), i * 8)); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]); };
const trak = (kind, tables) => box('trak', box('tkhd', Buffer.alloc(84)), box('mdia', box('mdhd', Buffer.alloc(24)), box('hdlr', u32(0, 0), Buffer.from(kind), Buffer.alloc(13)), box('minf', box('dinf', Buffer.alloc(8)), box('stbl', box('stsd', Buffer.alloc(80)), ...tables))));
/** Three pieces of 2 packets, then two of 3: twelve packets. */
const RUNS = box('stsc', u32(0, 2, 1, 2, 1, 4, 3, 1));
const SIZES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
const PIECES = [1000, 9000, 20000, 5_000_000_000, 5_000_100_000];
const sizes = box('stsz', u32(0, 0, 12, ...SIZES));
const wide = box('co64', u32(0, 5), u64(...PIECES));
const SOUND = trak('soun', [RUNS, sizes, wide]);
const PICTURE = trak('vide', [box('stsz', u32(0, 0, 200_000), Buffer.alloc(800_000))]);
const ftyp = box('ftyp', Buffer.from('isom'), u32(0));
const mvhd = box('mvhd', Buffer.alloc(100));
const mdat = Buffer.concat([u32(1), Buffer.from('mdat'), u64(100_016), Buffer.alloc(100_000)]);
/** The file as a host gives it, and what was read of it. */
let read = 0;
let looks = 0;
const host = (...boxes) => { const file = Buffer.concat(boxes); read = 0; looks = 0; return async (from, to) => { if (from >= file.length) return 'end'; const b = new Uint8Array(file.subarray(from, to + 1)); read += b.length; looks += 1; return b; }; };

const forms = [
  ['the index at the start', [ftyp, box('moov', mvhd, PICTURE, SOUND), mdat]],
  ['the index at the end', [ftyp, mdat, box('moov', mvhd, SOUND, PICTURE)]],
  ['with tags after the tracks', [ftyp, box('free'), box('moov', mvhd, PICTURE, SOUND, box('udta', Buffer.alloc(40))), mdat]],
];
for (const [name, boxes] of forms) {
  const found = await findSound(host(...boxes));
  equal(`${name}: the sound's track and its pieces`, found && [found.track.type, found.track.end - found.track.at, found.pieces, found.plain], ['trak', SOUND.length, 5, 0]);
  equal('...with little read, and nothing of the picture\'s table', [looks <= 8, read <= looks * 16 * 1024], [true, true]);
  const whole = Buffer.concat(boxes);
  equal('...at its place', whole.subarray(found.track.at, found.track.end).equals(SOUND), true);
  const index = Buffer.from(soundIndex([...found.head, SOUND]));
  equal('...and an index with the sound alone', index.equals(Buffer.concat([ftyp, box('moov', mvhd, ...(name.includes('tags') ? [box('udta', Buffer.alloc(40))] : []), SOUND)])), true);
}
for (const [name, boxes] of [
  ['an MP3', [Buffer.from('ID3'), Buffer.alloc(5000)]],
  ['the sound only: that file is small, and is read as before', [ftyp, box('moov', mvhd, SOUND), mdat]],
  ['no sound', [ftyp, box('moov', mvhd, PICTURE), mdat]],
  ['two sounds', [ftyp, box('moov', mvhd, PICTURE, SOUND, SOUND), mdat]],
  ['fragments', [ftyp, box('moov', mvhd, PICTURE, SOUND, box('mvex', Buffer.alloc(8))), mdat]],
  ['no index', [ftyp, mdat]],
  ['a box with no size', [ftyp, u32(0), Buffer.from('mdat'), Buffer.alloc(100)]],
  ['an empty file', []],
]) equal(`${name}: null`, await findSound(host(...boxes)), null);
equal('a host with no parts: null', await findSound(async () => null), null);

// ---- the places ----------------------------------------------------------------------------------
const PLACES = [1000, 1010, 9000, 9012, 20000, 20014, 5_000_000_000, 5_000_000_016, 5_000_000_033, 5_000_100_000, 5_000_100_019, 5_000_100_039].map((at, i) => ({ at, size: SIZES[i] }));
const some = (from, to) => SIZES.slice(from, to);
for (const [from, to] of [[0, 12], [3, 8], [6, 7], [11, 12]]) equal(`packets ${from} to ${to - 1}`, placesOf(SOUND, from, some(from, to), false), PLACES.slice(from, to));
const narrow = trak('soun', [RUNS, box('stsz', u32(0, 7, 12)), box('stco', u32(0, 5, 100, 200, 300, 400, 500))]);
equal('one size for all, and small offsets', placesOf(narrow, 5, [7, 7, 7], false), [{ at: 307, size: 7 }, { at: 400, size: 7 }, { at: 407, size: 7 }]);
equal('plain PCM: a packet is a whole piece', placesOf(narrow, 1, [40, 60], true), [{ at: 200, size: 40 }, { at: 300, size: 60 }]);
equal('other sizes than the library has: null', placesOf(SOUND, 3, [13, 99], false), null);
equal('past the last packet: null', [placesOf(SOUND, 11, [21, 21], false), placesOf(narrow, 4, [1, 1], true)], [null, null]);
equal('a table that is longer than its box: null', [
  placesOf(trak('soun', [RUNS, sizes, box('stco', u32(0, 900, 1, 2))]), 0, [10], false),
  placesOf(trak('soun', [RUNS, box('stsz', u32(0, 0, 900, 1)), wide]), 0, [10], false),
  placesOf(trak('soun', [box('stsc', u32(0, 900, 1, 2, 1)), sizes, wide]), 0, [10], false),
], [null, null, null]);
const began = performance.now();
const huge = placesOf(trak('soun', [box('stsc', u32(0, 1, 1, 0xffffffff, 1)), box('stsz', u32(0, 2, 0xffffffff)), box('stco', u32(0, 1, 100))]), 4_000_000_000, [2, 2], false);
equal('a piece that says it holds billions: no step for each of them', [huge, performance.now() - began < 200], [[{ at: 8_000_000_100, size: 2 }, { at: 8_000_000_102, size: 2 }], true]);
equal('pieces of no packets: null, and no endless loop', placesOf(trak('soun', [box('stsc', u32(0, 1, 1, 0, 1)), sizes, wide]), 0, [10], false), null);

// ---- the requests --------------------------------------------------------------------------------
const row = (n, size, gap) => Array.from({ length: n }, (_, i) => ({ at: i * (size + gap), size }));
const total = (asks) => asks.reduce((n, a) => n + a.to - a.from + 1, 0);
equal('packets side by side are one request', joinPlaces(row(3, 100, 0)), [{ from: 0, to: 299, first: 0, last: 2 }]);
equal('a little picture between them is read too', joinPlaces(row(2, 100, 30_000)), [{ from: 0, to: 30_199, first: 0, last: 1 }]);
equal('...and much of it is not', joinPlaces(row(2, 100, 40_000)), [{ from: 0, to: 99, first: 0, last: 0 }, { from: 40_100, to: 40_199, first: 1, last: 1 }]);
equal('Bowl After Bowl 470: 361 pieces, 361 requests, the sound alone', [joinPlaces(row(361, 5224, 166_000)).length, total(joinPlaces(row(361, 5224, 166_000)))], [361, 361 * 5224]);
const many = Array.from({ length: 2000 }, (_, i) => i).reduce((p, i) => [...p, { at: p.length ? p.at(-1).at + 1000 + 40_000 + (i % 10) * 1000 : 0, size: 1000 }], []);
const asks = joinPlaces(many);
equal('too many pieces: the nearest are joined, and the limit holds', asks.length <= MAX_ASKS + total(asks) / (4 * 1024 ** 2), true);
equal('...every packet is in one request, once', [asks[0].first, asks.at(-1).last, asks.every((a, i) => !i || a.first === asks[i - 1].last + 1), asks.every((a) => many[a.first].at === a.from && many[a.last].at + many[a.last].size - 1 === a.to)], [0, 1999, true, true]);
const alike = joinPlaces(row(410, 5000, 150_000));
equal('...also when all gaps are alike: a few pieces over it do not bring the whole stretch', [alike.length, total(alike) < 4e6], [MAX_ASKS, true]);
equal('no request over 4 MB', joinPlaces(row(3605, 532, 12_000)).every((a) => a.to - a.from < 4 * 1024 ** 2), true);
equal('a piece that stands before the last one is a request of its own', joinPlaces([{ at: 5000, size: 10 }, { at: 100, size: 10 }]).length, 2);

// ---- what the panel says -------------------------------------------------------------------------
const say = (tables, pieces, ...of) => Math.round(soundDataUse({ head: [], track: { type: 'trak', at: 0, body: 8, end: tables }, pieces, plain: 0 }, ...of) / 1e5) / 10;
equal('Bowl After Bowl 470, 2 minutes: 5 MB and not 71', say(3_226_398, 40_577, 6_137_227_661, 13_525.6, 120), 5.2);
equal('a file with a piece for each picture: most of it is read', say(4_633_841, 293_601, 7_540_028_379, 9787, 120) > 60, true);
equal('a length that does not fit: nothing is said', soundDataUse({ head: [], track: { type: 'trak', at: 0, body: 8, end: 9 }, pieces: 5, plain: 0 }, 1e9, 60, 120), null);

equal('plain PCM says its own amount: 192 kB a second', Math.round(soundDataUse({ head: [], track: { type: 'trak', at: 0, body: 8, end: 9 }, pieces: 7200, plain: 192_000 * 3600 }, 2e9, 3600, 60) / 1e5) / 10 >= 11.5, true);

console.log(fails ? `check:clipsound — ${fails} failed` : `check:clipsound — all ${count} ok`);
process.exit(fails ? 1 : 0);
