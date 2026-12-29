// The seconds of a clip out of a long MP3, without a read of the whole file before them.
//
// WHY: an MP3 has no table of its frames, so the video library walks it from the first byte. For a
// clip at minute 50 of a one-hour file it read 48 of 57.6 MB (measured 2026-12-29), on a phone's own
// data. In a file of ONE bitrate, as most podcasts are, the place of a second is arithmetic: two
// small requests are enough.
//
// `null` means "not this kind of file": the caller reads it with the library, slowly and exactly. A
// file of more than one bitrate is `null` too. Its header has a rough table of 100 points, and a
// clip that starts some seconds off is worse than a longer read.
//
// Import-free, so `check:clipmp3` can load it.

const HEAD_BYTES = 32 * 1024;
/** Sound before the clip: the first frames after a cut lean on the ones before them. */
const LEAD_SEC = 1;
const TAIL_SEC = 1;
/** Frames in a row that must fit before some bytes count as the start of a frame. */
const IN_A_ROW = 3;

const RATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const RATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const HZ = [44100, 48000, 32000];

interface Frame { size: number; kbps: number; hz: number; samples: number; xingAt: number }

/** The Layer III frame header at `at`, or null. */
function frameAt(b: Uint8Array, at: number): Frame | null {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[at + 1] >> 3) & 3; // 3 is MPEG 1, 2 is MPEG 2, 0 is MPEG 2.5
  const hzIndex = (b[at + 2] >> 2) & 3;
  if (version === 1 || ((b[at + 1] >> 1) & 3) !== 1 || hzIndex === 3) return null;
  const v1 = version === 3;
  const kbps = (v1 ? RATES_V1 : RATES_V2)[b[at + 2] >> 4];
  if (!kbps) return null;
  const hz = HZ[hzIndex] / (v1 ? 1 : version === 2 ? 2 : 4);
  const samples = v1 ? 1152 : 576;
  const mono = b[at + 3] >> 6 === 3;
  return {
    size: Math.floor((samples / 8) * kbps * 1000 / hz) + ((b[at + 2] >> 1) & 1),
    kbps, hz, samples, xingAt: 4 + (v1 ? (mono ? 17 : 32) : mono ? 9 : 17),
  };
}

const alike = (a: Frame, b: Frame) => a.kbps === b.kbps && a.hz === b.hz && a.samples === b.samples;
const word = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

/** The first place from `from` where `IN_A_ROW` like frames stand one after the other. */
function firstFrame(b: Uint8Array, from: number, like?: Frame): { at: number; frame: Frame } | null {
  for (let at = from; at + 4 <= b.length; at += 1) {
    const frame = frameAt(b, at);
    if (!frame || (like && !alike(frame, like))) continue;
    let next = at + frame.size;
    let n = 1;
    while (n < IN_A_ROW) {
      const f = frameAt(b, next);
      if (!f || f.hz !== frame.hz) break;
      next += f.size;
      n += 1;
    }
    if (n === IN_A_ROW) return { at, frame };
  }
  return null;
}

/** The size of an ID3v2 tag at the start: often a cover picture of some hundred KB. */
const id3Size = (b: Uint8Array) => (word(b, 0).startsWith('ID3')
  ? 10 + ((b[6] & 127) << 21) + ((b[7] & 127) << 14) + ((b[8] & 127) << 7) + (b[9] & 127) + (b[5] & 16 ? 10 : 0)
  : 0);

/** Bytes `from` to `to` (both in), `'end'` when the file has none there, null when the host sends no ranges. */
export type ReadRange = (from: number, to: number) => Promise<Uint8Array | 'end' | null>;

export interface Mp3Window {
  bytes: Uint8Array;
  /** The second of the episode at which `bytes` starts. */
  atSec: number;
}

/**
 * The frames around `startSec`..`endSec`, or null. It never says that a file ends before a clip: a
 * file that starts at a higher bitrate than the rest looks just so from here, and the clip is in it.
 */
export async function readMp3Window(read: ReadRange, startSec: number, endSec: number): Promise<Mp3Window | null> {
  let head = await read(0, HEAD_BYTES - 1);
  if (!head || head === 'end') return null;
  let base = 0;
  const tag = id3Size(head);
  if (!tag && !frameAt(head, 0)) return null;
  if (tag + HEAD_BYTES / 2 > head.length) {
    base = tag;
    head = await read(tag, tag + HEAD_BYTES - 1);
    if (!head || head === 'end') return null;
  }
  const first = firstFrame(head, tag - base);
  if (!first) return null;
  const { frame } = first;
  const mark = word(head, first.at + frame.xingAt);
  if (mark === 'Xing' || word(head, first.at + 36) === 'VBRI') return null;
  // An `Info` frame is a header too, and holds no sound.
  const soundAt = base + first.at + (mark === 'Info' ? frame.size : 0);
  const like = frameAt(head, soundAt - base);
  if (!like) return null;

  const frameSec = like.samples / like.hz;
  const frameBytes = (like.samples / 8) * like.kbps * 1000 / like.hz;
  const from = soundAt + Math.floor(Math.max(0, Math.floor((startSec - LEAD_SEC) / frameSec)) * frameBytes);
  const to = soundAt + Math.ceil(((endSec + TAIL_SEC) / frameSec) * frameBytes);
  const b = await read(from, to);
  if (!b || b === 'end') return null;
  const start = firstFrame(b, 0, like);
  if (!start) return null;
  let end = start.at;
  while (end + 4 <= b.length) {
    const f = frameAt(b, end);
    if (!f) {
      // The tags that can stand after the last frame. Anything else is a file joined from parts.
      if (/^(TAG|APET|LYRI|ID3)/.test(word(b, end))) break;
      return null;
    }
    if (!alike(f, like)) return null;
    if (end + f.size > b.length) {
      // Fewer bytes than asked for, and they stop inside a frame: the host cut its answer short.
      if (b.length < to - from + 1) return null;
      break;
    }
    end += f.size;
  }
  const atSec = Math.round((from + start.at - soundAt) / frameBytes) * frameSec;
  if (atSec + Math.round((end - start.at) / frameBytes) * frameSec <= startSec) return null;
  return { bytes: b.slice(start.at, end), atSec };
}
