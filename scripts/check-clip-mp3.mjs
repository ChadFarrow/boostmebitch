// check:clipmp3 — the clip's seconds out of a long MP3 (lib/clip-video/mp3.ts).
//
// WHY THIS EXISTS. The video of a sound clip is made on the visitor's own device. The library that
// reads the file walks an MP3 from its first byte: 48 MB for a clip at minute 50 (2026-12-29).
// `readMp3Window` works the place out instead, and a mistake there is SILENT: the video is made, of
// the wrong seconds. So each frame here holds its own number, and the vectors read it back.
//
// WHAT IT PINS:
//   - the frame that `atSec` names is the frame that `bytes` starts with, at 44.1 kHz (frames of
//     two sizes), 48 kHz and MPEG 2 mono, with a small, a large and no ID3 tag, with an `Info` header;
//   - the whole clip is inside, and little more than it is read;
//   - a clip at second 0, at the end, and after the end (`'past-end'`, never an empty video);
//   - `null`, so the caller reads the file whole: more than one bitrate (`Xing`, `VBRI`, or found on
//     the way), a file of joined parts, no MP3 at all, a host with no ranges.
import { readMp3Window } from '../lib/clip-video/mp3.ts';

let fails = 0;
let count = 0;
const equal = (name, got, want) => {
  count += 1;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails += 1; console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};

const V1 = { b1: 0xfb, rates: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], hz: [44100, 48000, 32000], samples: 1152 };
const V2 = { b1: 0xf3, rates: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], hz: [22050, 24000, 16000], samples: 576 };
/** `n` frames; frame `i` holds its number at byte 40. `kbps` may be a function of `i`. */
function frames(v, hz, kbps, n, { mono = false, from = 0 } = {}) {
  const out = [];
  let owed = 0;
  for (let i = from; i < from + n; i += 1) {
    const rate = typeof kbps === 'function' ? kbps(i) : kbps;
    const exact = (v.samples / 8) * rate * 1000 / hz;
    owed += exact - Math.floor(exact);
    const pad = owed >= 1 - 1e-9 ? 1 : 0;
    owed -= pad;
    const f = Buffer.alloc(Math.floor(exact) + pad);
    f[0] = 0xff; f[1] = v.b1; f[2] = (v.rates.indexOf(rate) << 4) | (v.hz.indexOf(hz) << 2) | (pad << 1); f[3] = mono ? 0xc0 : 0;
    f.writeUInt32BE(i, 40);
    out.push(f);
  }
  return Buffer.concat(out);
}
const id3 = (size) => { const b = Buffer.alloc(10 + size, 0x20); b.write('ID3'); b[3] = 3; b[4] = 0; b[5] = 0; for (let i = 0; i < 4; i += 1) b[9 - i] = (size >> (7 * i)) & 127; return b; };
const headed = (word, at, v, hz, kbps, o) => { const f = frames(v, hz, kbps, 1, o); f.write(word, at); return f; };

async function run(file, start, end, ranges = true) {
  let read = 0;
  const r = await readMp3Window(async (a, b) => {
    if (!ranges) return null;
    if (a >= file.length) return 'end';
    const part = new Uint8Array(file.subarray(a, b + 1));
    read += part.length;
    return part;
  }, start, end);
  return { r, read };
}

const HOUR = 3600;
for (const [name, v, hz, kbps, o, before] of [
  ['44.1 kHz, frames of two sizes', V1, 44100, 128, {}, Buffer.alloc(0)],
  ['48 kHz with a small tag', V1, 48000, 192, {}, id3(2000)],
  ['44.1 kHz with a cover of 400 KB in the tag', V1, 44100, 128, {}, id3(400_000)],
  ['MPEG 2 mono', V2, 22050, 64, { mono: true }, id3(500)],
  ['with an Info header', V1, 44100, 128, {}, headed('Info', 36, V1, 44100, 128)],
]) {
  const sec = v.samples / hz;
  const file = Buffer.concat([before, frames(v, hz, kbps, Math.round(HOUR / sec), o)]);
  for (const [start, end] of [[0, 30], [100, 130], [3000, 3060], [3570, 3600]]) {
    const { r, read } = await run(file, start, end);
    const what = `${name}, ${start} to ${end}`;
    if (!r?.bytes) { equal(what, r, 'a window'); continue; }
    const number = Buffer.from(r.bytes).readUInt32BE(40);
    equal(`${what}: it starts with the frame that it names`, Math.round(r.atSec / sec), number);
    const lasts = r.bytes.length / (kbps * 125);
    equal(`${what}: the clip is inside`, [r.atSec <= start, r.atSec + lasts >= Math.min(end, HOUR) - 0.1], [true, true]);
    equal(`${what}: little more is read`, read < (end - start + 4) * kbps * 125 + 70_000, true);
  }
  equal(`${name}: after the end`, (await run(file, HOUR + 60, HOUR + 90)).r, 'past-end');
  equal(`${name}: just after the end`, (await run(file, HOUR + 0.5, HOUR + 30)).r, 'past-end');
}

const plain = frames(V1, 44100, 128, 20000);
const tagged = await run(Buffer.concat([plain, Buffer.from('TAG'.padEnd(128, ' '))]), 500, 530);
equal('a tag after the last frame', [Boolean(tagged.r?.bytes), Buffer.from(tagged.r?.bytes ?? []).includes('TAG')], [true, false]);

const mixed = (i) => (i % 7 ? 128 : 160);
for (const [name, file] of [
  ['Xing', Buffer.concat([headed('Xing', 36, V1, 44100, 128), plain])],
  ['VBRI', Buffer.concat([headed('VBRI', 36, V1, 44100, 128), plain])],
  ['more than one bitrate and no header that says so', frames(V1, 44100, mixed, 20000)],
  ['another bitrate from the middle on', Buffer.concat([frames(V1, 44100, 128, 3000), frames(V1, 44100, 64, 17000, { from: 3000 })])],
  ['parts joined with a tag inside the clip', Buffer.concat([frames(V1, 44100, 128, 7700), Buffer.alloc(700, 7), frames(V1, 44100, 128, 9000)])],
  ['an MP4', Buffer.concat([Buffer.from('\0\0\0\x20ftypisom'), Buffer.alloc(100_000)])],
  ['a page of HTML', Buffer.from('<!doctype html>'.repeat(5000))],
]) equal(`read whole: ${name}`, (await run(file, 200, 230)).r, null);
equal('read whole: a host with no ranges', (await run(plain, 200, 230, false)).r, null);
equal('an empty file', (await run(Buffer.alloc(0), 0, 10)).r, null);

console.log(`${count - fails}/${count} passed`);
process.exit(fails ? 1 : 0);
