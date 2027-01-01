// Reads the sound of a clip out of a video file, and none of its picture (`sound-parts.ts` has the why).
// What comes back is a small file of its own with the clip's sound as it was, not encoded again, so
// `make.ts` goes on with it as with a part of an MP3.

import { BufferTarget, CustomSource, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, Input, type InputFormat, Mp4OutputFormat, Output } from 'mediabunny';
import type { ReadRange } from './mp3';
import { MAX_ASKS, findSound, joinPlaces, placesOf, soundIndex, type Ask } from './sound-parts';

/** At a time. A host with HTTP/1.1 gives a browser 6 lines, and the player can need some of them. */
const AT_ONCE = 4;
/** Rounds in a row that bring nothing, some 15 s in all. Then the library reads the file, with tries of its own. */
const TRIES = 5;
/** Sound before and after the clip: the first packets after a cut lean on the ones before them. */
const MORE_SEC = 1;
/** Packets in one clip: a broken table can say any number. AAC at 48 kHz has 47 in a second. */
const PACKETS_MAX = 60_000;

export interface SoundPart { blob: Blob; /** The second of the episode at which it starts. */ atSec: number }

interface Watch {
  signal?: AbortSignal;
  /** False when another try is no use: the limit, or a host that gave nothing yet or sends no parts. */
  open: () => boolean;
  /** The line broke, and it is tried again. */
  onLost: (error: unknown) => void;
}

/** After break number `n` in a row. False when there is no other try. STOP ends the wait. */
async function mayTryAgain(n: number, error: unknown, { signal, open, onLost }: Watch): Promise<boolean> {
  if (n > TRIES || signal?.aborted || !open()) return false;
  onLost(error);
  await new Promise<void>((done) => {
    const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', end); done(); };
    const timer = setTimeout(end, Math.min(2 ** (n - 1), 8) * 1000);
    signal?.addEventListener('abort', end);
  });
  return !signal?.aborted;
}

/**
 * Every ask, a few at a time. After a break ONE goes out alone first, so that a prefix such as op3.dev, which the
 * reader asks again then for a new address, is asked once and not by all of them. False when they do not all come.
 */
async function readAll(read: ReadRange, asks: readonly Ask[], got: (ask: Ask, bytes: Uint8Array) => void, watch: Watch): Promise<boolean> {
  let left = [...asks];
  for (let empty = 0; left.length;) {
    const missed: Ask[] = [];
    let broke: unknown = null;
    let refused = false;
    const one = async (ask: Ask) => {
      try {
        const bytes = await read(ask.from, ask.to);
        if (!bytes || bytes === 'end') refused = true;
        else if (bytes.length < ask.to - ask.from + 1) throw new Error('a part came short');
        else { got(ask, bytes); empty = 0; }
      } catch (e) {
        broke ??= e;
        missed.push(ask);
      }
    };
    const [first, ...rest] = left;
    await one(first);
    let next = 0;
    const line = async () => { while (next < rest.length && !broke && !refused) { next += 1; await one(rest[next - 1]); } };
    await Promise.all(Array.from({ length: AT_ONCE }, line));
    if (refused) return false;
    left = [...missed, ...rest.slice(next)];
    if (!left.length) return true;
    empty += 1;
    if (!(await mayTryAgain(empty, broke, watch))) return false;
  }
  return true;
}

/** Null when the sound cannot be read apart, for any reason: the caller then reads the file as it is. */
export async function readSoundPart(read: ReadRange, formats: InputFormat[], startSec: number, endSec: number, watch: Watch): Promise<SoundPart | null> {
  const found = await findSound(async (from, to) => {
    for (let n = 1; ; n += 1) {
      try { return await read(from, to); } catch (e) { if (!(await mayTryAgain(n, e, watch))) throw e; }
    }
  });
  if (!found) return null;
  const { track } = found;
  const table = new Uint8Array(track.end - track.at);
  // Some MB in parts, so that a break costs one of them.
  const parts: Ask[] = [];
  for (let at = track.at; at < track.end; at += 1024 ** 2) parts.push({ from: at, to: Math.min(at + 1024 ** 2, track.end) - 1, first: 0, last: 0 });
  if (!(await readAll(read, parts, (ask, bytes) => table.set(bytes, ask.from - track.at), watch))) return null;

  const index = soundIndex([...found.head, table]);
  const input = new Input({
    formats,
    // The places in the index are those of the real file, so this one says that it is as long as any.
    source: new CustomSource({
      getSize: () => Number.MAX_SAFE_INTEGER,
      // Only the index is read here. A broken table can name a packet of some GB, and the library makes room for it.
      read: (from, to) => { if (to - from > index.length + 1024 ** 2) throw new Error('not in the index'); const b = new Uint8Array(to - from); b.set(index.subarray(Math.min(from, index.length), to)); return b; },
    }),
  });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  try {
    const sound = await input.getPrimaryAudioTrack();
    const codec = await sound?.getCodec();
    const decoderConfig = await sound?.getDecoderConfig();
    if (!sound || !codec || !decoderConfig) return null;
    const sink = new EncodedPacketSink(sound);
    const packets: EncodedPacket[] = [];
    const about = { metadataOnly: true };
    for (let p = await sink.getPacket(Math.max(0, startSec - MORE_SEC), about) ?? await sink.getFirstPacket(about); p && p.timestamp < endSec + MORE_SEC; p = await sink.getNextPacket(p, about)) {
      // One after the other in the file's own order, or the places below are not theirs.
      if (packets.length >= PACKETS_MAX || (packets.length && p.sequenceNumber !== packets[0].sequenceNumber + packets.length)) return null;
      packets.push(p);
    }
    const last = packets.at(-1);
    // Not there: the library says if the clip is past the end.
    if (!last || last.timestamp + last.duration <= startSec) return null;
    const places = placesOf(table, packets[0].sequenceNumber, packets.map((p) => p.byteLength), codec.startsWith('pcm-'));
    if (!places) return null;

    // Pieces in backward order can be tens of thousands of requests: no real file has them.
    const asks = joinPlaces(places);
    if (asks.length > 2 * MAX_ASKS) return null;

    const data: Uint8Array[] = [];
    const all = await readAll(read, asks, (ask, bytes) => {
      for (let i = ask.first; i <= ask.last; i += 1) data[i] = bytes.slice(places[i].at - ask.from, places[i].at - ask.from + places[i].size);
    }, watch);
    if (!all) return null;

    const atSec = packets[0].timestamp;
    const source = new EncodedAudioPacketSource(codec);
    output.addAudioTrack(source);
    await output.start();
    for (const [i, p] of packets.entries()) await source.add(new EncodedPacket(data[i], p.type, p.timestamp - atSec, p.duration), i ? undefined : { decoderConfig });
    await output.finalize();
    const { buffer } = output.target as BufferTarget;
    return buffer && { blob: new Blob([buffer], { type: 'audio/mp4' }), atSec };
  } finally {
    if (output.state === 'started') await output.cancel().catch(() => {});
    input.dispose();
  }
}
