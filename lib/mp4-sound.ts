// What kind of sound an MP4 video holds, read from a few small pieces of the file.
// Import-free: `check:mainvideo` runs it under plain Node, `/api/video-sound` on the server.
//
// The file is feed data, so every size in it is hostile: the reader counts requests, never
// trusts a length further than the box that holds it, and gives up on anything it does not
// know. **`null` is "not known" and must never be read as "no sound".**

/** What one read asks for. A video track's tables stand between its header and the next
 *  track, so each track costs a request, and a small one. */
const PIECE = 32 * 1024;
/** In all: the start, the `moov` at the end, and a few tracks. So 256 KB at most. */
export const MAX_REQUESTS = 8;
const MAX_TRACKS = 16;

type Get = (from: number, to: number) => Promise<Response>;
/** `readBytesUpTo` (lib/capped-body.ts), handed in because this file imports nothing. */
type ReadUpTo = (res: Response, max: number) => Promise<{ bytes: Uint8Array }>;
type Box = { type: string; body: number; end: number };

const unknown = () => new Error('not known');

/**
 * The kinds of sound in the file as `codecs` names (`mp4a.6B` is MP3, `mp4a.40.2` is AAC), an
 * EMPTY list for a video that holds no sound track, or null. A list is always complete: a
 * track that could not be read makes the whole answer null.
 */
export async function readVideoSounds(get: Get, readUpTo: ReadUpTo): Promise<string[] | null> {
  const pieces: { from: number; bytes: Uint8Array }[] = [];
  let requests = 0;
  let total: string | undefined;

  /** `len` bytes at `at`. */
  async function bytes(at: number, len: number): Promise<DataView> {
    const have = pieces.find((p) => at >= p.from && at + len <= p.from + p.bytes.length);
    if (have) return new DataView(have.bytes.buffer, have.bytes.byteOffset + at - have.from, len);
    if (!Number.isSafeInteger(at) || len > PIECE || ++requests > MAX_REQUESTS) throw unknown();
    const res = await get(at, at + PIECE - 1);
    const range = /^bytes (\d+)-\d+\/(\d+|\*)$/i.exec(res.headers.get('content-range') ?? '');
    // A host with no Range support sends the file from its start: that is still the first piece.
    const good = res.status === 206 ? !!range && Number(range[1]) === at && (total ?? range[2]) === range[2] : res.status === 200 && at === 0;
    if (!good) { await res.body?.cancel().catch(() => {}); throw unknown(); }
    total ??= range?.[2];
    const piece = { from: at, bytes: (await readUpTo(res, PIECE)).bytes };
    pieces.push(piece);
    if (piece.bytes.length < len) throw unknown();
    return new DataView(piece.bytes.buffer, piece.bytes.byteOffset, len);
  }
  const word = (v: DataView, at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

  async function box(at: number, end: number): Promise<Box> {
    const head = await bytes(at, 8);
    const type = word(head, 4);
    let size = head.getUint32(0);
    let body = at + 8;
    if (size === 1) {
      const long = await bytes(at + 8, 8);
      size = long.getUint32(0) * 2 ** 32 + long.getUint32(4);
      body = at + 16;
    }
    // Size 0 is "to the end of the file": nothing stands after it.
    if (size === 0) size = Infinity;
    if (at + size < body || (at + size > end && end !== Infinity)) throw unknown();
    return { type, body, end: at + size };
  }
  async function child(parent: Box, type: string, from = parent.body): Promise<Box | null> {
    for (let at = from; at + 8 <= parent.end;) {
      const b = await box(at, parent.end);
      if (b.type === type) return b;
      at = b.end;
    }
    return null;
  }

  async function kindOf(entry: Box): Promise<string> {
    if (entry.type === 'ac-3' || entry.type === 'ec-3' || entry.type === 'alac') return entry.type;
    if (entry.type === 'Opus' || entry.type === 'fLaC') return entry.type.toLowerCase();
    if (entry.type !== 'mp4a') throw unknown();
    // QuickTime's versions 1 and 2 of the entry are longer.
    const version = (await bytes(entry.body + 8, 2)).getUint16(0);
    const inside = entry.body + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0);
    const wave = await child(entry, 'wave', inside);
    const esds = wave ? await child(wave, 'esds') : await child(entry, 'esds', inside);
    if (!esds) throw unknown();
    const len = Math.min(esds.end - esds.body, 256);
    return esdsKind(await bytes(esds.body, len));
  }

  async function soundsOf(trak: Box): Promise<string[]> {
    const mdia = await child(trak, 'mdia');
    const hdlr = mdia && await child(mdia, 'hdlr');
    if (!mdia || !hdlr) throw unknown();
    if (word(await bytes(hdlr.body + 8, 4), 0) !== 'soun') return [];
    const minf = await child(mdia, 'minf');
    const stbl = minf && await child(minf, 'stbl');
    const stsd = stbl && await child(stbl, 'stsd');
    if (!stsd) throw unknown();
    const count = (await bytes(stsd.body + 4, 4)).getUint32(0);
    if (!count || count > 8) throw unknown();
    const kinds: string[] = [];
    let at = stsd.body + 8;
    for (let i = 0; i < count; i++) {
      const entry = await box(at, stsd.end);
      kinds.push(await kindOf(entry));
      at = entry.end;
    }
    return kinds;
  }

  try {
    let at = 0;
    let moov: Box | null = null;
    for (let i = 0; !moov && i < 64; i++) {
      const b = await box(at, Infinity);
      if (!/^(ftyp|styp|moov|mdat|free|skip|wide|pnot|uuid|meta|sidx)$/.test(b.type)) return null;
      if (b.type === 'moov') moov = b;
      at = b.end;
    }
    if (!moov || moov.end === Infinity) return null;
    const kinds = new Set<string>();
    let tracks = 0;
    for (at = moov.body; at + 8 <= moov.end;) {
      const b = await box(at, moov.end);
      if (b.type === 'trak') {
        if (++tracks > MAX_TRACKS) return null;
        for (const k of await soundsOf(b)) kinds.add(k);
      }
      at = b.end;
    }
    return tracks ? [...kinds] : null;
  } catch {
    return null;
  }
}

/** The `esds` box: which codec, and for AAC which profile. */
function esdsKind(v: DataView): string {
  let at = 4;
  const byte = () => { if (at >= v.byteLength) throw unknown(); return v.getUint8(at++); };
  const open = (tag: number) => {
    if (byte() !== tag) throw unknown();
    for (let i = 0; i < 4; i++) if (!(byte() & 0x80)) return;
  };
  open(3);
  at += 2;
  const flags = byte();
  if (flags & 0x80) at += 2;
  if (flags & 0x40) { const n = byte(); at += n; }
  if (flags & 0x20) at += 2;
  open(4);
  const type = byte();
  // AC-3 has names of its own. MPEG-2 AAC is AAC to every player, and a browser may say no
  // to its name: only MP3 and the rarer kinds may ever be called unplayable.
  if (type === 0xa5) return 'ac-3';
  if (type === 0xa6) return 'ec-3';
  if (type >= 0x66 && type <= 0x68) return 'mp4a.40.2';
  if (type !== 0x40) return `mp4a.${type.toString(16).toUpperCase().padStart(2, '0')}`;
  at += 12;
  open(5);
  const a = byte();
  const profile = a >> 3 === 31 ? 32 + (((a & 7) << 3) | (byte() >> 5)) : a >> 3;
  return `mp4a.40.${profile < 5 ? 2 : profile}`;
}
