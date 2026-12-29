// Makes a clip into an MP4 file ON THE LISTENER'S DEVICE. Browser-only; load it with
// `import()`, because the video library is large and only a press needs it.
//
// CHAD'S RULE (2026-12-29: "as little cost to me as possible"): nothing here goes through our
// server. The browser reads the seconds it needs from the podcast host itself (range
// requests) and encodes them with WebCodecs. So a host that refuses the browser (CORS) is an
// ERROR here, and there is NO fallback to `/api/audio`: a video is far larger than the sound
// that proxy was sized for.

import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BufferTarget, CanvasSource, Conversion, Input,
  Mp4OutputFormat, Output, Quality, UrlSource, canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import { LOOKS, PEAKS_PER_SEC, drawLook, type LookId, type LookWords, type Picture } from './looks';

/** The most a clip may be here (Chad, 2026-12-29: "minute or 2 minute clips"): the whole file is
 *  in the memory of the device until it is saved. */
export const MAKE_MAX_SEC = 120;
const FPS = 30;
/** `medium`, not `high`: a two-minute vertical clip was about 94 MB, and it goes up from a phone. */
const PICTURE = new Quality('medium');

/** Once ours is registered the library answers yes for it, so `canEncodeAudio` can be asked only once. */
let wasmRegistered = false;

export type MakeProblem = 'no-codecs' | 'no-h264' | 'host' | 'no-video' | 'no-sound' | 'past-end' | 'cancelled';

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
  /** True when the browser has no AAC encoder of its own and the WASM one ran. */
  wasmAac: boolean;
}

export interface MakeOptions {
  /** A constant today. One from a feed goes through `httpUrl` first, and then `ALL_FORMATS` gets
   *  shorter too: a playlist format can name other addresses to fetch. */
  url: string;
  startSec: number;
  endSec: number;
  look: LookId;
  words: LookWords;
  /** Needed by the `sound` look. */
  cover?: Picture;
  onProgress?: (part: number) => void;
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

export async function makeClipVideo(o: MakeOptions): Promise<MadeClip> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioDecoder === 'undefined') throw new MakeError('no-codecs');
  const look = LOOKS.find((l) => l.id === o.look)!;
  const began = performance.now();
  const length = Math.min(o.endSec - o.startSec, MAKE_MAX_SEC);
  const endSec = o.startSec + length;

  let readBytes = 0;
  let hostError: unknown = null;
  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(o.url, {
      // Two tries, then the press fails with a message: the library's own rule tries for ever.
      getRetryDelay: (tries, error) => { hostError = error; return tries < 2 ? 1 : null; },
      fetchFn: async (...args) => {
        const res = await fetch(...args);
        if (!res.ok) hostError = new Error(`HTTP ${res.status}`);
        if (!res.body) return res;
        const counted = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, c) { readBytes += chunk.byteLength; c.enqueue(chunk); },
        }));
        const copy = new Response(counted, { status: res.status, statusText: res.statusText, headers: res.headers });
        // A made Response has no `url`, and the library reads it after a redirect.
        Object.defineProperty(copy, 'url', { value: res.url });
        return copy;
      },
    }),
  });

  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  let conversion: Conversion | null = null;
  const stopped = () => o.signal?.aborted ?? false;
  const onAbort = () => { void conversion?.cancel().catch(() => {}); input.dispose(); };
  o.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const wasmAac = wasmRegistered || !(await canEncodeAudio('aac'));
    if (wasmAac && !wasmRegistered) {
      (await import('@mediabunny/aac-encoder')).registerAacEncoder();
      wasmRegistered = true;
    }

    const sound = await input.getPrimaryAudioTrack();
    if (!sound) throw new MakeError('no-sound');
    // The library makes an empty file of seconds that are not there, with no error.
    if (o.startSec >= await sound.computeDuration()) throw new MakeError('past-end');

    let width: number;
    let height: number;
    const tiny = newCanvas(1, 1);

    if (look.soundOnly) {
      if (!o.cover) throw new Error('This look needs a cover.');
      ({ w: width, h: height } = look.size!);
      if (!(await canEncodeVideo('avc', { width, height }))) throw new MakeError('no-h264');
      const buffers: AudioBuffer[] = [];
      for await (const b of new AudioBufferSink(sound).buffers(o.startSec, endSec)) {
        if (stopped()) throw new MakeError('cancelled');
        buffers.push(b.buffer);
      }
      const peaks = peaksOf(buffers);
      const canvas = newCanvas(width, height);
      const ctx = canvas.getContext('2d', { alpha: false })!;
      const frames = new CanvasSource(canvas, { codec: 'avc', quality: PICTURE, keyFrameInterval: 2 });
      const audio = new AudioBufferSource({ codec: 'aac', bitrate: 160_000 });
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
        drawLook(ctx, tiny, look, { picture: o.cover, words: o.words, t, length, peaks });
        await frames.add(t, 1 / FPS);
        o.onProgress?.(i / total);
      }
      for (; next < buffers.length; next += 1) await audio.add(buffers[next]);
      await output.finalize();
    } else {
      const video = await input.getPrimaryVideoTrack();
      if (!video) throw new MakeError('no-video');
      const srcW = await video.getDisplayWidth();
      const srcH = await video.getDisplayHeight();
      // H.264 takes even sizes only.
      width = look.size?.w ?? srcW - (srcW % 2);
      height = look.size?.h ?? srcH - (srcH % 2);
      if (!(await canEncodeVideo('avc', { width, height }))) throw new MakeError('no-h264');
      const canvas = newCanvas(width, height);
      const ctx = canvas.getContext('2d', { alpha: false })!;
      const picture = newCanvas(srcW, srcH);
      const pictureCtx = picture.getContext('2d', { alpha: false })!;
      conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        trim: { start: o.startSec, end: endSec },
        showWarnings: false,
        // The host's own tags (title, artwork) stay out of a file the listener posts.
        tags: { title: o.words.title },
        video: {
          codec: 'avc',
          quality: PICTURE,
          keyFrameInterval: 2,
          // Always encoded again: a copy can start only at a key frame, and those are 8 s
          // apart in the file this was measured on (Homegrown Hits 164).
          forceTranscode: true,
          ...(look.size
            ? {
                processedWidth: width,
                processedHeight: height,
                process: (sample) => {
                  sample.draw(pictureCtx, 0, 0, srcW, srcH);
                  drawLook(ctx, tiny, look, { picture: { image: picture, w: srcW, h: srcH }, words: o.words, t: sample.timestamp, length });
                  return canvas;
                },
              }
            : { width, height, fit: 'fill' as const }),
        },
        // Instagram takes AAC only; the MP3 inside some podcast videos is not enough.
        audio: { codec: 'aac', bitrate: 160_000 },
      });
      if (!conversion.isValid || conversion.discardedTracks.length) {
        throw new Error(`Cannot convert: ${conversion.discardedTracks.map((d) => d.reason).join(', ') || 'unknown'}`);
      }
      conversion.onProgress = (part) => o.onProgress?.(part);
      if (stopped()) throw new MakeError('cancelled');
      await conversion.execute();
    }
    if (!target.buffer) throw new Error('The file is empty.');
    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      width,
      height,
      tookSec: (performance.now() - began) / 1000,
      readBytes,
      wasmAac,
    };
  } catch (e) {
    if (stopped()) throw new MakeError('cancelled');
    if (e instanceof MakeError) throw e;
    if (hostError) throw new MakeError('host', String((hostError as Error)?.message ?? hostError));
    throw e;
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
    if (output.state === 'started') await output.cancel().catch(() => {});
    input.dispose();
  }
}
