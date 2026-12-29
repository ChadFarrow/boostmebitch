// The looks of a clip that is saved as a video file: what stands on each frame. Drawing on a
// 2D canvas only: no network, no library, no DOM. `make.ts` calls `drawLook` once per frame.
//
// Sizes are in the pixels of the DRAWING, 1080 wide; the file has `FILE_SCALE` of them. In a 9:16
// look the words stay out of the top 200 px and the bottom 400 px of 1920, where TikTok, Reels and
// Shorts put their own controls. In a square one they stay out of the two bottom corners: a Nostr
// app puts the length there (Nostur covered the site's name, 2026-12-29).

/** The most a video may be (Chad, 2026-12-29: "minute or 2 minute clips"): the whole file is in
 *  the memory of the device until it is saved. A longer clip gives its first two minutes to save, and
 *  goes to Nostr as a link only. */
export const MAKE_MAX_SEC = 120;
/** Rounded as the clip tag is, so float dust never makes a clip of 2:00 too long. */
export const tooLongForVideo = (seconds: number): boolean => Math.round(seconds * 100) / 100 > MAKE_MAX_SEC;

/**
 * About how many bytes of the podcast host's file a video reads: the clip's part of it, its index
 * (about 600 bytes a second in an MP4) and the 8 MiB that the library reads ahead. Null when the
 * size does not fit the length. Bowl After Bowl 470, 6.1 GB and 3:45:26, first 2 minutes: 71 MB
 * said, 85 MB read, because its start has more bytes a second than the rest.
 */
export function videoDataUse(fileBytes: number, fileSec: number | null | undefined, seconds: number): number | null {
  if (!fileSec || !(fileSec >= seconds)) return null;
  const perSec = fileBytes / fileSec;
  if (!(perSec > 5e3 && perSec < 6e6)) return null;
  return Math.min(fileBytes, perSec * seconds + fileSec * 600 + 8 * 1024 ** 2);
}

/** The long side of a file. People look at a clip on a phone (Chad, 2026-12-29: "we don't need these
 *  to be super high res"), and the file goes up from one. */
export const FILE_MAX = 1280;
export const FILE_SCALE = FILE_MAX / 1920;

/**
 * Fixed bit rates, so that the size of a file follows from its length and a person's data and the
 * upload servers are spared (Chad, 2026-12-29: "make sure these are compressed"). Bits for each
 * pixel in a second: 1.2 Mbit/s at 720 x 1280, 0.7 at 720 x 720. A cover with a waveform
 * hardly moves. Two minutes are 19 MB at most, measured (docs/ui.md).
 */
export const PICTURE_BITS = 1.3;
export const COVER_BITS = 0.4;
export const SOUND_BITRATE = 96_000;

/** About how many MB the square file of a clip is, which is the one that a post makes. */
export function clipFileMb(seconds: number, video: boolean): number {
  const bits = 720 * 720 * (video ? PICTURE_BITS : COVER_BITS) + SOUND_BITRATE;
  return Math.max(1, Math.round((seconds * bits) / 8e6));
}

export type LookId = 'square' | 'vertical' | 'original' | 'sound' | 'sound-tall';

export interface Look {
  id: LookId;
  name: string;
  note: string;
  /** `null` keeps the shape of the source, and its size when that is smaller than a file may be. */
  size: { w: number; h: number } | null;
  /** The frame is drawn from the cover and the sound; the picture of the episode is not read. */
  soundOnly?: boolean;
}

export const LOOKS: readonly Look[] = [
  { id: 'square', name: 'Square 1:1', note: 'The picture on top, names under it.', size: { w: 1080, h: 1080 } },
  { id: 'vertical', name: 'Vertical 9:16', note: 'The whole picture in the middle, names above it.', size: { w: 1080, h: 1920 } },
  { id: 'original', name: 'Original', note: 'The picture of the episode, with nothing added.', size: null },
  { id: 'sound', name: 'Cover + waveform', note: 'The cover fills the square, the names and the sound on it.', size: { w: 1080, h: 1080 }, soundOnly: true },
  { id: 'sound-tall', name: 'Tall cover 9:16', note: 'The same, as high as a phone.', size: { w: 1080, h: 1920 }, soundOnly: true },
];

/** The looks to choose from. The first one is chosen at first and is what a post makes: a feed shows
 *  the whole square (Chad, 2026-12-29: "Square is much nicer and shows the whole thing on mobile"). */
export const looksOf = (picture: boolean): readonly Look[] => LOOKS.filter((l) => (picture ? l.id !== 'sound-tall' : l.soundOnly));

export interface LookWords {
  title: string;
  show: string;
  /** The address a viewer can type, such as `boostmebuddy.com`. */
  site: string;
  /** CSS font families, resolved: a canvas does not read `var(--font-display)`. */
  displayFont: string;
  monoFont: string;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Canvas = HTMLCanvasElement | OffscreenCanvas;

export interface Picture { image: CanvasImageSource; w: number; h: number }

export interface LookFrame {
  picture: Picture;
  words: LookWords;
  /** Seconds from the start of the clip, and its length. */
  t: number;
  length: number;
  /** Loudness 0..1, `PEAKS_PER_SEC` a second, for the waveform. */
  peaks?: readonly number[];
}

export const PEAKS_PER_SEC = 12;

// Fixed colours: the file leaves the site, so it follows no theme. `tailwind.config.ts` bolt/bone.
const BOLT = '#ffd60a';
const BONE = '#f5f1e8';

/** Draws the picture to fill the box (`cover`) or to fit in it (`contain`), centred. */
function drawFit(ctx: Ctx, p: Picture, x: number, y: number, w: number, h: number, fit: 'cover' | 'contain') {
  const s = fit === 'cover' ? Math.max(w / p.w, h / p.h) : Math.min(w / p.w, h / p.h);
  const sw = Math.min(p.w, w / s);
  const sh = Math.min(p.h, h / s);
  const dw = sw * s;
  const dh = sh * s;
  ctx.drawImage(p.image, (p.w - sw) / 2, (p.h - sh) / 2, sw, sh, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/**
 * A blurred, dark copy of the picture behind everything. Blurred by a trip through a tiny
 * canvas, not by `ctx.filter`: Safari ignored that property for years, and this costs less.
 */
export function drawBackdrop(ctx: Ctx, tiny: Canvas, p: Picture, w: number, h: number, dark = 0.5) {
  tiny.width = 24;
  tiny.height = Math.max(1, Math.round((24 * h) / w));
  const small = tiny.getContext('2d') as Ctx;
  small.imageSmoothingEnabled = true;
  small.imageSmoothingQuality = 'high';
  drawFit(small, p, 0, 0, tiny.width, tiny.height, 'cover');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tiny, 0, 0, w, h);
  ctx.fillStyle = `rgba(10, 8, 12, ${dark})`;
  ctx.fillRect(0, 0, w, h);
}

/** Breaks a text into at most `max` lines that fit `width`; the last one ends in … when cut. */
export function wrapLines(measure: (s: string) => number, text: string, width: number, max: number): string[] {
  const lines: string[] = [];
  let rest = text.trim().split(/\s+/).filter(Boolean);
  while (rest.length && lines.length < max) {
    let n = 1;
    while (n < rest.length && measure(rest.slice(0, n + 1).join(' ')) <= width) n += 1;
    lines.push(rest.slice(0, n).join(' '));
    rest = rest.slice(n);
  }
  return lines.map((line, i) => {
    const cut = i === lines.length - 1 && rest.length > 0;
    if (!cut && measure(line) <= width) return line;
    let s = line;
    while (s && measure(`${s}…`) > width) s = s.slice(0, -1).trimEnd();
    return `${s}…`;
  });
}

/** Text from its top edge down; returns the y under its last line. */
export function drawText(
  ctx: Ctx, text: string,
  o: { x: number; y: number; width: number; size: number; font: string; weight?: number; color?: string; max?: number; align?: CanvasTextAlign; line?: number },
): number {
  ctx.font = `${o.weight ?? 700} ${o.size}px ${o.font}`;
  ctx.fillStyle = o.color ?? BONE;
  ctx.textAlign = o.align ?? 'center';
  ctx.textBaseline = 'top';
  const step = o.size * (o.line ?? 1.14);
  const lines = wrapLines((s) => ctx.measureText(s).width, text, o.width, o.max ?? 2);
  lines.forEach((line, i) => ctx.fillText(line, o.x, o.y + i * step));
  return o.y + lines.length * step;
}

function drawProgress(ctx: Ctx, x: number, y: number, w: number, h: number, part: number) {
  ctx.fillStyle = 'rgba(245, 241, 232, 0.28)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = BOLT;
  ctx.fillRect(x, y, w * Math.min(1, Math.max(0, part)), h);
}

/** Bars over the full width that move past its middle: what was heard is yellow, what comes is pale. */
export function drawWaveform(ctx: Ctx, peaks: readonly number[], t: number, y: number, w: number, h: number) {
  const step = 20;
  const now = t * PEAKS_PER_SEC;
  const side = Math.ceil(w / 2 / step) + 1;
  for (let i = Math.floor(now) - side; i <= Math.ceil(now) + side; i += 1) {
    const bar = Math.max(10, (peaks[i] ?? 0) * h);
    ctx.fillStyle = i >= 0 && i <= now ? BOLT : 'rgba(245, 241, 232, 0.6)';
    ctx.beginPath();
    ctx.roundRect(w / 2 + (i - now) * step - 6.5, y + (h - bar) / 2, 13, bar, 6.5);
    ctx.fill();
  }
}

/** The sizes of a title on a cover, and the lines that each may take. 100 characters fit in the last. */
const COVER_TITLE = [[88, 2], [72, 3], [58, 3]] as const;

/**
 * A sound clip (Chad, 2026-12-29, of drawing F: "I like F for audio"): the cover as wide as the
 * frame, and on its dark lower part the title, the show, the waveform and the site.
 *
 * The cover is never cut at its sides, where a wide one has its words: a wide one leaves the blurred
 * copy under it, a high one goes on under the dark part. The words stand on the waveform and grow
 * UP, and the dark part begins over their first line, so that a long title on a white cover is
 * read as well as a short one. `top` is where the cover starts, `down` moves the words.
 */
function drawCoverLook(ctx: Ctx, f: LookFrame, w: number, h: number, top: number, down: number) {
  const { picture: p, words } = f;
  ctx.drawImage(p.image, 0, 0, p.w, p.h, 0, top, w, (w * p.h) / p.w);

  const width = w - 112;
  const whole = words.title.trim().replace(/\s+/g, ' ');
  let size = 0;
  let max = 0;
  let lines: string[] = [];
  for ([size, max] of COVER_TITLE) {
    ctx.font = `800 ${size}px ${words.displayFont}`;
    lines = wrapLines((s) => ctx.measureText(s).width, whole, width, max);
    if (lines.join(' ') === whole) break;
  }
  const y = down + 790 - lines.length * size * 1.04;

  const dark = ctx.createLinearGradient(0, y - 225, 0, h);
  const at = (from: number) => (from + 225) / (h - y + 225);
  dark.addColorStop(0, 'rgba(8, 8, 12, 0)');
  dark.addColorStop(at(0), 'rgba(8, 8, 12, 0.64)');
  dark.addColorStop(at(100), 'rgba(8, 8, 12, 0.86)');
  dark.addColorStop(1, 'rgba(8, 8, 12, 0.97)');
  ctx.fillStyle = dark;
  ctx.fillRect(0, y - 225, w, h - y + 225);

  const text = { x: 56, width, font: words.displayFont, align: 'left' as const };
  drawText(ctx, words.title, { ...text, y, size, weight: 800, max, line: 1.04 });
  drawText(ctx, words.show, { ...text, y: down + 802, size: 40, weight: 600, max: 1 });
  drawWaveform(ctx, f.peaks ?? [], f.t, down + 868, w, 130);
  // In the middle: a Nostr app puts the length in a corner.
  drawText(ctx, words.site, { x: w / 2, y: down + 1018, width: w - 480, size: 32, font: words.displayFont, weight: 600, color: BOLT, max: 1 });
}

/** In the middle of the last line: an app's length or sound button stands in a corner. */
function drawSquareSite(ctx: Ctx, words: LookWords, w: number, h: number) {
  drawText(ctx, words.site, { x: w / 2, y: h - 88, width: w - 480, size: 32, font: words.monoFont, weight: 500, color: BOLT, max: 1 });
}

export function drawLook(ctx: Ctx, tiny: Canvas, look: Look, f: LookFrame) {
  if (!look.size) {
    ctx.drawImage(f.picture.image, 0, 0, f.picture.w, f.picture.h);
    return;
  }
  const { w, h } = look.size;
  const { words } = f;
  const part = f.length > 0 ? f.t / f.length : 0;
  drawBackdrop(ctx, tiny, f.picture, w, h, look.soundOnly ? 0.62 : 0.5);

  if (look.id === 'square') {
    const ph = 608;
    drawFit(ctx, f.picture, 0, 0, w, ph, 'contain');
    drawProgress(ctx, 0, ph, w, 12, part);
    const y = drawText(ctx, words.title, { x: 60, y: ph + 64, width: w - 120, size: 68, font: words.displayFont, align: 'left' });
    drawText(ctx, words.show, { x: 60, y: y + 18, width: w - 120, size: 38, font: words.displayFont, weight: 500, max: 1, align: 'left' });
    drawSquareSite(ctx, words, w, h);
    return;
  }

  if (look.id === 'vertical') {
    const ph = Math.min(1080, Math.round((w * f.picture.h) / f.picture.w));
    const top = Math.round((h - ph) / 2) - 60;
    drawFit(ctx, f.picture, 0, top, w, ph, 'contain');
    drawProgress(ctx, 0, top + ph, w, 14, part);
    ctx.font = `700 84px ${words.displayFont}`;
    const n = wrapLines((s) => ctx.measureText(s).width, words.title, w - 140, 3).length;
    const y = drawText(ctx, words.title, { x: w / 2, y: top - 120 - n * 96, width: w - 140, size: 84, font: words.displayFont, max: 3 });
    drawText(ctx, words.show, { x: w / 2, y: y + 14, width: w - 140, size: 42, font: words.displayFont, weight: 500, max: 1 });
    drawText(ctx, words.site, { x: w / 2, y: top + ph + 70, width: w - 140, size: 38, font: words.monoFont, weight: 500, color: BOLT, max: 1 });
    return;
  }

  if (look.id === 'sound') drawCoverLook(ctx, f, w, h, 0, 0);
  else drawCoverLook(ctx, f, w, h, 200, 440);
}
