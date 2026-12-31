// Where the SOUND of a clip lies in a video file, so that a look with no picture reads that only.
//
// WHY: the video of a clip with the cover and the waveform took 83 MB from the podcast host, for 2 MB
// of sound (Bowl After Bowl 470, 2026-12-29). The episode's own MP3 is no way out: its pauses are cut
// out, so the same words stand 210 s earlier there, and Homegrown Hits 164 is the same. An MP4 has a
// table of where each piece of its sound is. The pieces are small and far apart, so they are asked one
// by one, those that lie close together in one request (`joinPlaces`).
//
// `null` everywhere means "not this kind of file": the caller reads it with the library, as before.
//
// Import-free, so `check:clipsound` can load it.

/** Bytes `from` to `to` (both in), `'end'` when the file has none there, null when the host sends no ranges. */
type ReadRange = (from: number, to: number) => Promise<Uint8Array | 'end' | null>;

/** One look at the boxes of a file: enough for the head of the file or the start of a track. */
const LOOK_BYTES = 16 * 1024;
/** A table of the sound this large is no podcast (3.2 MB for 3 h 45 min). */
const TABLE_MAX = 24e6;
/** Sound with less than this between it is one request: the picture between it costs less than the wait. */
const JOIN_BYTES = 32 * 1024;
/** Requests for one clip. Bowl After Bowl 470 has 361 pieces in two minutes; a file with more gets the
 *  nearest ones joined, so it reads more and never asks more. */
export const MAX_ASKS = 400;
/** One request, as in `part-reader.ts`. */
const ASK_BYTES = 4 * 1024 ** 2;

interface Box { type: string; at: number; body: number; end: number }

const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const u64 = (b: Uint8Array, at: number) => u32(b, at) * 2 ** 32 + u32(b, at + 4);
const word = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

/** The box whose header stands at `b[i]`, which is byte `at` of the file. */
function boxAt(b: Uint8Array, i: number, at: number): Box | null {
  if (i + 8 > b.length) return null;
  const small = u32(b, i);
  if (small === 1 && i + 16 > b.length) return null;
  const size = small === 1 ? u64(b, i + 8) : small;
  const head = small === 1 ? 16 : 8;
  return size >= head ? { type: word(b, i + 4), at, body: at + head, end: at + size } : null;
}

/** Where the tables of a video file's sound are. */
export interface SoundTables {
  /** The bytes of the small boxes that an index needs beside the sound's track: `ftyp` first. */
  head: Uint8Array[];
  track: Box;
  /** Pieces that the sound of the whole file lies in. */
  pieces: number;
  /** Bytes of the whole sound when each packet has one size, as plain PCM has. Else 0. */
  plain: number;
}

/**
 * Finds the tables with some small reads. Null for a file that is no MP4 or MOV, one with no picture (it
 * holds the sound only and is read as it is), one in fragments, and one with more than one sound track.
 */
export async function findSound(read: ReadRange): Promise<SoundTables | null> {
  const looks: { at: number; b: Uint8Array }[] = [];
  /** The file from byte `at` on, `need` bytes of it at least when there are so many. */
  const look = async (at: number, need: number): Promise<Uint8Array | null> => {
    const had = looks.find((l) => at >= l.at && at + need <= l.at + l.b.length);
    if (had) return had.b.subarray(at - had.at);
    const b = await read(at, at + LOOK_BYTES - 1);
    if (!b || b === 'end') return null;
    looks.push({ at, b });
    return b;
  };
  const box = async (at: number): Promise<Box | null> => {
    const b = await look(at, 16);
    return b && boxAt(b, 0, at);
  };
  const inside = async (outer: Box): Promise<Box[]> => {
    const out: Box[] = [];
    for (let at = outer.body; at + 8 <= outer.end && out.length < 100;) {
      const b = await box(at);
      if (!b || b.end > outer.end) break;
      out.push(b);
      at = b.end;
    }
    return out;
  };
  const child = async (outer: Box | undefined, ...types: string[]) => (outer ? (await inside(outer)).find((b) => types.includes(b.type)) : undefined);

  const head: Uint8Array[] = [];
  const take = async (b: Box): Promise<boolean> => {
    const bytes = b.end - b.at <= LOOK_BYTES ? await look(b.at, b.end - b.at) : null;
    if (!bytes || bytes.length < b.end - b.at) return false;
    head.push(bytes.slice(0, b.end - b.at));
    return true;
  };

  let moov = await box(0);
  if (moov?.type !== 'ftyp' || !(await take(moov))) return null;
  for (let n = 0; moov && moov.type !== 'moov'; n += 1) {
    if (n > 20 || moov.type === 'moof') return null;
    moov = await box(moov.end);
  }
  if (!moov) return null;

  let track: Box | undefined;
  let media: Box | undefined;
  let picture = false;
  for (const b of await inside(moov)) {
    if (b.type === 'mvex') return null;
    if (b.type === 'mvhd' && !(await take(b))) return null;
    // It can say how much of the sound's start is filler, so the times need it.
    if (b.type === 'udta') await take(b);
    if (b.type !== 'trak') continue;
    const mdia = await child(b, 'mdia');
    const hdlr = await child(mdia, 'hdlr');
    const says = hdlr && await look(hdlr.body, 12);
    if (!says || says.length < 12) return null;
    if (word(says, 8) === 'vide') picture = true;
    if (word(says, 8) !== 'soun') continue;
    if (track) return null;
    track = b;
    media = mdia;
  }
  if (!track || !picture || track.end - track.at > TABLE_MAX) return null;
  const stbl = await child(await child(media, 'minf'), 'stbl');
  const offsets = await child(stbl, 'stco', 'co64');
  const count = offsets && await look(offsets.body, 8);
  const pieces = count && count.length >= 8 ? u32(count, 4) : 0;
  const stsz = await child(stbl, 'stsz');
  const one = stsz && await look(stsz.body, 12);
  const plain = one && one.length >= 12 ? u32(one, 4) * u32(one, 8) : 0;
  return pieces ? { head, track, pieces, plain } : null;
}

/** An index with the sound's track only: the head of a file whose `mdat` is not there. */
export function soundIndex([ftyp, ...rest]: readonly Uint8Array[]): Uint8Array {
  const size = rest.reduce((n, p) => n + p.length, 8);
  const out = new Uint8Array(ftyp.length + size);
  out.set(ftyp);
  let at = ftyp.length;
  new DataView(out.buffer).setUint32(at, size);
  out.set([0x6d, 0x6f, 0x6f, 0x76], at + 4); // moov
  at += 8;
  for (const p of rest) { out.set(p, at); at += p.length; }
  return out;
}

/** One packet of the sound: its place in the file. */
export interface Place { at: number; size: number }

/**
 * The places of the packets `first` to `last` (both in), out of the sound's track. `sizes` are the sizes that the
 * library gives for them, and other ones here mean that a table was read wrong: null. `whole`: a packet is a
 * whole piece, as the library takes plain PCM.
 */
export function placesOf(track: Uint8Array, first: number, sizes: readonly number[], whole: boolean): Place[] | null {
  const find = (from: number, to: number, path: readonly string[]): [number, number] | null => {
    for (let i = from; i < to;) {
      const b = boxAt(track, i, i);
      if (!b || b.end > to) return null;
      if (b.type === path[0]) return path.length === 1 ? [b.body, b.end] : find(b.body, b.end, path.slice(1));
      i = b.end;
    }
    return null;
  };
  const table = (name: string, cell: number, head = 8) => {
    const at = find(0, track.length, ['trak', 'mdia', 'minf', 'stbl', name]);
    if (!at || at[0] + head > at[1]) return null;
    const count = u32(track, at[0] + head - 4);
    return { at: at[0], cells: at[0] + head, count, fits: at[0] + head + count * cell <= at[1] };
  };
  const wide = table('co64', 8);
  const offsets = wide ?? table('stco', 4);
  if (!offsets?.fits) return null;
  const offset = (n: number) => (wide ? u64(track, offsets.cells + n * 8) : u32(track, offsets.cells + n * 4));
  if (whole) return first + sizes.length <= offsets.count ? sizes.map((size, i) => ({ at: offset(first + i), size })) : null;

  const runs = table('stsc', 12);
  const size = table('stsz', 4, 12);
  if (!runs?.fits || !runs.count || !size) return null;
  const same = u32(track, size.at + 4);
  if (!same && !size.fits) return null;
  const sizeOf = (n: number) => same || u32(track, size.cells + n * 4);

  const out: Place[] = [];
  const end = first + sizes.length;
  if (end > size.count) return null;
  let packet = 0;
  for (let r = 0; r < runs.count && packet < end; r += 1) {
    const from = u32(track, runs.cells + r * 12) - 1;
    const each = u32(track, runs.cells + r * 12 + 4);
    const to = r + 1 < runs.count ? u32(track, runs.cells + r * 12 + 12) - 1 : offsets.count;
    if (!each || to <= from || to > offsets.count) return null;
    // Over the pieces before the clip in one step.
    const skip = Math.min(to - from, Math.max(0, Math.floor((first - packet) / each)));
    packet += skip * each;
    for (let piece = from + skip; piece < to && packet < end; piece += 1) {
      let at = offset(piece);
      // Up to the clip in one step when all are alike: a broken table can say that a piece holds billions.
      const over = same ? Math.min(each, Math.max(0, first - packet)) : 0;
      at += over * same;
      packet += over;
      for (let i = over; i < each && packet < end; i += 1, packet += 1) {
        const bytes = sizeOf(packet);
        if (packet >= first) {
          if (bytes !== sizes[packet - first]) return null;
          out.push({ at, size: bytes });
        }
        at += bytes;
      }
    }
  }
  return out.length === sizes.length ? out : null;
}

/** One request: bytes `from` to `to` (both in), with the packets `first` to `last` (both in) in it. */
export interface Ask { from: number; to: number; first: number; last: number }

/** The requests for these packets: close ones together, and not many more than `max`, but for pieces that stand
 *  in backward order: each of those is one, and the caller refuses too many. */
export function joinPlaces(places: readonly Place[], max = MAX_ASKS): Ask[] {
  const gap = (i: number) => places[i].at - places[i - 1].at - places[i - 1].size;
  /** The packets that begin a request: those after the widest gaps. */
  const apart = new Set(places.map((_, i) => i).slice(1).filter((i) => gap(i) > JOIN_BYTES).sort((a, b) => gap(b) - gap(a)).slice(0, max - 1));
  const out: Ask[] = [];
  places.forEach(({ at, size }, i) => {
    const last = out.at(-1);
    if (last && gap(i) >= 0 && !apart.has(i) && at + size - last.from <= ASK_BYTES) {
      last.to = at + size - 1;
      last.last = i;
    } else out.push({ from: at, to: at + size - 1, first: i, last: i });
  });
  return out;
}

/** The sound of a podcast's video: 128 kbit a second. Plain PCM says how much it is. */
const SOUND_PER_SEC = 16_000;

/**
 * About how many bytes the sound of a clip costs: the table and the clip's pieces, with the picture between
 * those that `joinPlaces` puts together. By the average of the file, as `videoDataUse` is.
 */
export function soundDataUse({ track, pieces, plain }: SoundTables, fileBytes: number, fileSec: number, seconds: number): number | null {
  if (!(fileSec >= seconds) || !(fileBytes > 0)) return null;
  const inClip = Math.max(1, (pieces / fileSec) * seconds);
  const sound = Math.min(Math.max(SOUND_PER_SEC, plain / fileSec), fileBytes / fileSec) * seconds;
  const between = Math.max(0, (fileBytes / fileSec) * seconds - sound);
  const read = between / inClip <= JOIN_BYTES ? between : between * Math.max(0, 1 - MAX_ASKS / inClip);
  return track.end - track.at + sound + read + 4 * LOOK_BYTES;
}
