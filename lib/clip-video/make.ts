// Makes a clip into an MP4 file ON THE LISTENER'S DEVICE. Browser-only; load it with
// `import()`, because the video library is large and only a press needs it.
//
// CHAD'S RULE (2026-12-29: "as little cost to me as possible"): nothing here goes through our
// server. The browser reads the seconds it needs from the podcast host itself (range
// requests) and encodes them with WebCodecs. So a host that refuses the browser (CORS) is an
// ERROR here, and there is NO fallback to `/api/audio`: a video is far larger than the sound
// that proxy was sized for.

import {
  ADTS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, CanvasSource, Conversion, EncodedPacketSink,
  FLAC, Input, type InputVideoTrack, MATROSKA, MP3, MP4, Mp4OutputFormat, OGG, Output, QTFF, Quality, UnsupportedInputFormatError, UrlSource, VideoSampleSink,
  WAVE, WEBM,
  canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import { readCappedBytes } from '@/lib/capped-body';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { httpUrl } from '@/lib/util';
import { insideEdges, paletteOf, type Palette } from './colors';
import { readMp3Window, type ReadRange } from './mp3';
import { COVER_BITS, FILE_MAX, FILE_SCALE, LOOKS, MAKE_MAX_SEC, PEAKS_PER_SEC, PICTURE_BITS, SOUND_BITRATE, drawLook, type LookId, type LookWords, type MakeStep, type Picture, type SpokenLine } from './looks';

/** Files that hold their own sound and picture. Never the library's `ALL_FORMATS`: the address comes
 *  from a feed, and a stream list (HLS) can name other addresses for the visitor's browser to read. */
const FORMATS = [MP4, QTFF, MATROSKA, WEBM, MP3, ADTS, WAVE, OGG, FLAC];
const FPS = 30;
/** A picture larger than 8K is no podcast: it would only fill the memory. */
const PICTURE_MAX = 8192 * 4320;
/** Values of sound in a second, all channels: 5.1 at 48 kHz. Two minutes of it are 138 MB unpacked,
 *  however small the file is. Counted too, because a broken file can give one second many times. */
const SOUND_MAX = 6 * 48_000;
const pictureQuality = (w: number, h: number, bits: number) => new Quality({ bitrate: Math.round(w * h * bits) });

/** Tries of one read: before the host gave a byte, and once it did. A phone loses its line for a
 *  moment often, and a read that was given up then cost the whole video. The second is about 45 s of
 *  waits, from the last byte on. A host that refuses the browser is told after 3 s. `all`:
 *  for the whole video, because a host that gives a little and breaks off would be asked for ever. */
const TRIES = { first: 3, later: 9, all: 60 };
/** No answer and no byte for this long: the line is dead, also when the browser does not say so. */
const STALL_MS = 20_000;

/** A page in the background reads nothing on a phone: its tries would be used up when the person is back. */
const seen = (signal?: AbortSignal | null): Promise<void> => new Promise((resolve) => {
  if (!document.hidden || signal?.aborted) { resolve(); return; }
  const go = () => {
    if (document.hidden && !signal?.aborted) return;
    document.removeEventListener('visibilitychange', go);
    signal?.removeEventListener('abort', go);
    resolve();
  };
  document.addEventListener('visibilitychange', go);
  signal?.addEventListener('abort', go);
});

/** Once ours is registered the library answers yes for it, so `canEncodeAudio` can be asked only once. */
let wasmRegistered = false;

/** `host`: it gave nothing or refuses. `lost`: it gave a part, and then the connection was gone. */
export type MakeProblem = 'no-codecs' | 'no-h264' | 'host' | 'lost' | 'no-video' | 'no-sound' | 'past-end' | 'format' | 'secret' | 'cancelled';

export class MakeError extends Error {
  constructor(readonly problem: MakeProblem, detail = '') {
    super(detail || problem);
    this.name = 'MakeError';
  }
}

export interface MadeClip {
  blob: Blob;
  width: number;
  height: number;
  /** Seconds the work took, and the bytes that came from the podcast host. */
  tookSec: number;
  readBytes: number;
  /** The words that are said were asked for and are not on it: the transcript did not come, or it has no times. */
  noWords?: 'late' | 'untimed';
}

export interface MakeOptions {
  /** From a feed, so it is checked here (`mediaUrl`) and not trusted to the caller. */
  url: string;
  startSec: number;
  endSec: number;
  look: LookId;
  words: LookWords;
  /** The show's cover: every look but `original` has it, and a `sound` one is made of it. */
  cover?: Picture | null;
  /** What is said, for the looks with a picture. */
  spoken?: readonly SpokenLine[];
  onProgress?: (step: MakeStep) => void;
  signal?: AbortSignal;
}

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Loudness per 1/PEAKS_PER_SEC s, scaled so that the loudest is 1. */
function peaksOf(buffers: readonly AudioBuffer[]): number[] {
  const out: number[] = [];
  let sum = 0;
  let n = 0;
  for (const b of buffers) {
    const data = b.getChannelData(0);
    const per = Math.floor(b.sampleRate / PEAKS_PER_SEC);
    for (let i = 0; i < data.length; i += 1) {
      sum += data[i] * data[i];
      n += 1;
      if (n >= per) { out.push(Math.sqrt(sum / n)); sum = 0; n = 0; }
    }
  }
  if (n) out.push(Math.sqrt(sum / n));
  const top = out.reduce((a, b) => Math.max(a, b), 0);
  return top > 0 ? out.map((v) => v / top) : out;
}

/** The pixels of a small copy. */
function smallCopy(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number): number[] {
  const ctx = newCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
  draw(ctx, w, h);
  return insideEdges(ctx.getImageData(0, 0, w, h).data, w, h);
}

/** Pictures of the clip that its colours are judged by. */
const LOOKS_AT = 6;

/**
 * The colours of the bands, from pictures spread over the clip, before the first one is drawn. Key
 * frames only: each is one packet to read and to decode, whatever is between them. They are in the
 * library's cache when the clip is read. A picture that does not come changes only a colour.
 */
async function colorsOf(video: InputVideoTrack, startSec: number, length: number, cover: Picture | null | undefined): Promise<Palette> {
  const packets = new EncodedPacketSink(video);
  const sink = new VideoSampleSink(video);
  const seen = new Set<number>();
  const pixels: number[] = [];
  try {
    for (let i = 0; i < LOOKS_AT; i += 1) {
      const key = await packets.getKeyPacket(startSec + ((i + 0.5) / LOOKS_AT) * length, { metadataOnly: true });
      if (!key || seen.has(key.timestamp)) continue;
      seen.add(key.timestamp);
      const sample = await sink.getSample(key.timestamp);
      if (!sample) continue;
      try { pixels.push(...smallCopy((ctx, w, h) => sample.draw(ctx, 0, 0, w, h), 64, 64)); } finally { sample.close(); }
    }
  } catch (e) {
    console.warn('[clip-video] no picture for the colours', e);
  }
  return paletteOf(pixels, cover ? smallCopy((ctx, w, h) => ctx.drawImage(cover.image, 0, 0, w, h), 48, 48) : []);
}

/** http(s) only, and https where the page is: a browser refuses an http read from an https page. */
function mediaUrl(raw: string): string {
  const url = httpUrl(raw);
  if (!url) throw new MakeError('format', 'not an http address');
  return location.protocol === 'https:' ? url.replace(/^http:/, 'https:') : url;
}

export async function makeClipVideo(o: MakeOptions): Promise<MadeClip> {
  // Drawn into the picture, where no later check can read it. The screen says it before; this is
  // for one that forgets.
  if (textHoldsSecret([o.words.title, o.words.show, ...(o.spoken ?? []).map((l) => l.text)].join(' '))) throw new MakeError('secret');
  const url = mediaUrl(o.url);
  if (typeof VideoEncoder === 'undefined' || typeof AudioDecoder === 'undefined') throw new MakeError('no-codecs');
  const look = LOOKS.find((l) => l.id === o.look)!;
  const began = performance.now();
  const length = Math.min(o.endSec - o.startSec, MAKE_MAX_SEC);

  const now: MakeStep = { part: 0, read: 0, lost: false };
  let hostError: unknown = null;
  let told = 0;
  /** A read comes in hundreds of small parts, and the screen needs a few of them in a second. */
  const tell = (did: Partial<MakeStep>) => {
    const always = did.lost !== undefined && did.lost !== now.lost;
    Object.assign(now, did);
    if (!always && performance.now() - told < 150) return;
    told = performance.now();
    o.onProgress?.({ ...now });
  };
  const got = (bytes: number) => { hostError = null; tell({ read: now.read + bytes, lost: false }); };

  /** The library's `fetch`: it counts the bytes, and it ends a request on a line that is dead. */
  const read = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (hostError) await seen(init?.signal);
    const control = new AbortController();
    const stop = () => control.abort(init?.signal?.reason);
    if (init?.signal?.aborted) stop();
    init?.signal?.addEventListener('abort', stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Only while something is waited for: the library reads ahead, and then takes nothing for a while. */
    const inTime = async <T>(p: Promise<T>): Promise<T> => {
      timer = setTimeout(() => control.abort(new Error('no byte came')), STALL_MS);
      try { return await p; } finally { clearTimeout(timer); }
    };
    const res = await inTime(fetch(input, { ...init, signal: control.signal }));
    if (!res.ok) {
      hostError = new Error(`HTTP ${res.status}`);
      // A server that is busy: worth another try. The library takes every other one as final.
      if (res.status >= 500 || res.status === 429) { void res.body?.cancel().catch(() => {}); throw hostError; }
    }
    if (!res.body) return res;
    const body = res.body.getReader();
    const copy = new Response(new ReadableStream<Uint8Array>({
      async pull(c) {
        const { done, value } = await inTime(body.read());
        if (done) { init?.signal?.removeEventListener('abort', stop); c.close(); return; }
        got(value.byteLength);
        c.enqueue(value);
      },
      cancel: (why) => body.cancel(why),
    }, { highWaterMark: 0 }), { status: res.status, statusText: res.statusText, headers: res.headers });
    // A made Response has no `url`, and the library reads it after a redirect.
    Object.defineProperty(copy, 'url', { value: res.url });
    return copy;
  };

  /** The clip's seconds in the file that is read: the episode's own, or in a part of its MP3. */
  let startSec = o.startSec;
  let part: Blob | null = null;
  if (look.soundOnly) {
    const range: ReadRange = async (from, to) => {
      const res = await read(url, { headers: { Range: `bytes=${from}-${to}` }, signal: o.signal });
      // A 200 is the whole episode: it is not read here.
      if (res.status !== 206) { void res.body?.cancel().catch(() => {}); return res.status === 416 ? 'end' : null; }
      // Not every host shows this header to a page. One that does must have sent the right bytes.
      const sent = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '');
      if (sent && Number(sent[1]) !== from) { void res.body?.cancel().catch(() => {}); return null; }
      return readCappedBytes(res, to - from + 1);
    };
    // A failure here is told by the library's own read below, which tries again.
    const found = await readMp3Window(range, o.startSec, o.startSec + length).catch(() => null);
    if (o.signal?.aborted) throw new MakeError('cancelled');
    if (found) {
      part = new Blob([found.bytes as BlobPart], { type: 'audio/mpeg' });
      startSec -= found.atSec;
    }
  }
  const endSec = startSec + length;

  let breaks = 0;
  const input = new Input({
    formats: FORMATS,
    source: part ? new BlobSource(part) : new UrlSource(url, {
      // Its own rule tries for ever.
      getRetryDelay: (tries, error) => {
        hostError = error;
        if (++breaks > TRIES.all || tries >= (now.read ? TRIES.later : TRIES.first)) return null;
        if (now.read) tell({ lost: true });
        return Math.min(2 ** (tries - 1), 8);
      },
      fetchFn: read,
    }),
  });

  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  let conversion: Conversion | null = null;
  const stopped = () => o.signal?.aborted ?? false;
  const onAbort = () => { void conversion?.cancel().catch(() => {}); input.dispose(); };
  o.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    if (!wasmRegistered && !(await canEncodeAudio('aac'))) {
      (await import('@mediabunny/aac-encoder')).registerAacEncoder();
      wasmRegistered = true;
    }

    const sound = await input.getPrimaryAudioTrack();
    if (!sound) throw new MakeError('no-sound');
    if ((await sound.getSampleRate()) * (await sound.getNumberOfChannels()) > SOUND_MAX) throw new MakeError('format', 'too much sound');
    // The library makes an empty file of seconds that are not there, with no error. It gives the
    // last packet for a time after the end. Not `computeDuration`: that reads an MP3 to its end.
    const at = await new EncodedPacketSink(sound).getPacket(startSec, { metadataOnly: true });
    if (at && at.timestamp + Math.max(at.duration, 0.1) <= startSec) throw new MakeError('past-end');

    let width: number;
    let height: number;
    const tiny = newCanvas(1, 1);
    const { words, cover, spoken } = o;

    if (look.soundOnly) {
      if (!cover) throw new Error('This look needs a cover.');
      width = look.size!.w * FILE_SCALE;
      height = look.size!.h * FILE_SCALE;
      if (!(await canEncodeVideo('avc', { width, height }))) throw new MakeError('no-h264');
      const buffers: AudioBuffer[] = [];
      let values = 0;
      for await (const b of new AudioBufferSink(sound).buffers(startSec, endSec)) {
        if (stopped()) throw new MakeError('cancelled');
        values += b.buffer.length * b.buffer.numberOfChannels;
        if (values > SOUND_MAX * (length + 5)) throw new MakeError('format', 'too much sound');
        buffers.push(b.buffer);
      }
      const peaks = peaksOf(buffers);
      const canvas = newCanvas(width, height);
      const ctx = canvas.getContext('2d', { alpha: false })!;
      ctx.scale(FILE_SCALE, FILE_SCALE);
      const frames = new CanvasSource(canvas, { codec: 'avc', quality: pictureQuality(width, height, COVER_BITS), keyFrameInterval: 5 });
      const audio = new AudioBufferSource({ codec: 'aac', bitrate: SOUND_BITRATE });
      output.addVideoTrack(frames, { frameRate: FPS });
      output.addAudioTrack(audio);
      await output.start();
      const total = Math.round(length * FPS);
      let fed = 0;
      let next = 0;
      for (let i = 0; i < total; i += 1) {
        if (stopped()) throw new MakeError('cancelled');
        const t = i / FPS;
        // The sound stays just ahead of the picture, so the writer never waits for either.
        while (next < buffers.length && fed <= t + 0.5) {
          fed += buffers[next].duration;
          await audio.add(buffers[next]);
          next += 1;
        }
        drawLook(ctx, tiny, look, { picture: cover, words, t, length, peaks });
        await frames.add(t, 1 / FPS);
        tell({ part: i / total });
      }
      for (; next < buffers.length; next += 1) await audio.add(buffers[next]);
      await output.finalize();
    } else {
      const video = await input.getPrimaryVideoTrack();
      if (!video) throw new MakeError('no-video');
      const srcW = await video.getDisplayWidth();
      const srcH = await video.getDisplayHeight();
      if (!srcW || !srcH || srcW * srcH > PICTURE_MAX) throw new MakeError('format', `${srcW}x${srcH}`);
      const less = Math.min(1, FILE_MAX / Math.max(srcW, srcH));
      // H.264 takes even sizes only.
      const even = (n: number) => Math.max(2, Math.floor((n * less) / 2) * 2);
      width = look.size ? look.size.w * FILE_SCALE : even(srcW);
      height = look.size ? look.size.h * FILE_SCALE : even(srcH);
      if (!(await canEncodeVideo('avc', { width, height }))) throw new MakeError('no-h264');
      const canvas = newCanvas(width, height);
      const ctx = canvas.getContext('2d', { alpha: false })!;
      ctx.scale(FILE_SCALE, FILE_SCALE);
      // At 60 pictures a second each one would get half of the bits.
      const fast = (await video.computePacketStats(60)).averagePacketRate > FPS * 1.1;
      const picture = newCanvas(srcW, srcH);
      const pictureCtx = picture.getContext('2d', { alpha: false })!;
      const colors = look.size ? await colorsOf(video, startSec, length, cover) : undefined;
      conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        trim: { start: startSec, end: endSec },
        showWarnings: false,
        // The host's own tags (title, artwork) stay out of a file the listener posts.
        tags: { title: o.words.title },
        video: {
          codec: 'avc',
          quality: pictureQuality(width, height, PICTURE_BITS),
          keyFrameInterval: 5,
          ...(fast ? { frameRate: FPS } : {}),
          // Always encoded again: a copy can start only at a key frame, and those are 8 s
          // apart in the file this was measured on (Homegrown Hits 164).
          forceTranscode: true,
          ...(look.size
            ? {
                processedWidth: width,
                processedHeight: height,
                process: (sample) => {
                  sample.draw(pictureCtx, 0, 0, srcW, srcH);
                  drawLook(ctx, tiny, look, { picture: { image: picture, w: srcW, h: srcH }, words, colors, cover, spoken, t: sample.timestamp, length });
                  return canvas;
                },
              }
            : { width, height, fit: 'fill' as const }),
        },
        // Instagram takes AAC only; the MP3 inside some podcast videos is not enough.
        audio: { codec: 'aac', bitrate: SOUND_BITRATE },
      });
      if (!conversion.isValid || conversion.discardedTracks.length) {
        throw new Error(`Cannot convert: ${conversion.discardedTracks.map((d) => d.reason).join(', ') || 'unknown'}`);
      }
      conversion.onProgress = (part) => tell({ part });
      if (stopped()) throw new MakeError('cancelled');
      await conversion.execute();
    }
    if (!target.buffer) throw new Error('The file is empty.');
    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      width,
      height,
      tookSec: (performance.now() - began) / 1000,
      readBytes: now.read,
    };
  } catch (e) {
    if (stopped()) throw new MakeError('cancelled');
    if (e instanceof MakeError) throw e;
    if (e instanceof UnsupportedInputFormatError) throw new MakeError('format');
    if (hostError) throw new MakeError(now.read && !/^HTTP /.test((hostError as Error).message) ? 'lost' : 'host', String((hostError as Error)?.message ?? hostError));
    throw e;
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
    if (output.state === 'started') await output.cancel().catch(() => {});
    input.dispose();
  }
}
