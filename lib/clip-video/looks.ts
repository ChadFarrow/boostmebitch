// The looks of a clip that is saved as a video file: what stands on each frame. Drawing on a
// 2D canvas only: no network, no library, no DOM, and no import (`check:clips`). `make.ts` calls `drawLook` once per frame,
// and for a sound look `drawStill` once and `drawBars` per frame.
//
// Sizes are in the pixels of the DRAWING, 1080 wide. A file with the episode's picture has `FILE_SCALE`
// of them; one with the cover and the sound has them all. In a 9:16
// look the words stay out of the top 200 px and the bottom 400 px of 1920, where TikTok, Reels and
// Shorts put their own controls. In a square one the site's name stays out of the bottom LEFT corner:
// Nostur puts the length there, and covered it (2026-12-29).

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

/**
 * The most bytes that one video may take from the podcast host, whatever goes wrong. `about` is what
 * `videoDataUse` says of a video file: about twice that, because a part of a file can hold more than its
 * average, and never 100 MB more than it.
 * Not known: 10 Mbit a second, twice a usual 1080p podcast. `soundTo` is where the clip ends, for a look
 * with the sound only: an MP3 of more than one bitrate is read from its start up to there, at up to
 * 320 kbit a second. The sound of a video file stands between its pictures and costs up to as much.
 * Never 900 MB: the size of the file and the times of a clip are numbers of strangers.
 */
export function readLimit(seconds: number, about: number | null | undefined, soundTo = 0): number {
  const enough = about ? Math.min(2 * about + 16e6, about + 100e6) : Math.max(seconds * 1.25e6, soundTo * 40e3) + 30e6;
  return Math.min(enough, 900e6);
}

/** How far a video is while it is made. */
export interface MakeStep {
  /** 0..1 of the frames that are drawn. */
  part: number;
  /** Bytes that came from the podcast host. */
  read: number;
  /** The connection broke, and the read is tried again. */
  lost: boolean;
}

/**
 * The bar, 0 to 100. The first frame comes after some MB on a phone line, and a bar of frames only
 * stood empty all that time (Chad, 2026-12-29: "So what's being made here?"). So half of it is the
 * read, when it is known how much that is about. It never goes back.
 */
export function makePercent({ part, read }: MakeStep, about: number | null): number {
  return Math.round(100 * (about ? (Math.min(1, read / about) + part) / 2 : part));
}

/** The long side of a file with the episode's picture. People look at a clip on a phone (Chad, 2026-12-29:
 *  "we don't need these to be super high res"), and the file goes up from one. */
export const FILE_MAX = 1280;
export const FILE_SCALE = FILE_MAX / 1920;

/**
 * Fixed bit rates, so that the size of a file follows from its length and a person's data and the
 * upload servers are spared (Chad, 2026-12-29: "make sure these are compressed"). With the episode's
 * picture: bits for each pixel in a second, 1.2 Mbit/s at 720 x 1280, 0.7 at 720 x 720.
 */
export const PICTURE_BITS = 1.3;
/**
 * The cover with the waveform, square and tall: the tall one has only a blur more. The file is as large as the
 * drawing, and nearly all of it stands still, so the bits go into the key pictures. 0.2 Mbit/s at 720 x 720
 * gave Chad a soft cover with blocks after 2 seconds (2026-12-29: "Can the album art quality be better on
 * this?"). What each browser makes of it: `coverAsk` in `make.ts`.
 */
export const COVER_BITRATE = 600_000;
export const SOUND_BITRATE = 96_000;

/** About how many MB the square file of a clip is, which is the one that a post makes. */
export function clipFileMb(seconds: number, video: boolean): number {
  const bits = (video ? 720 * 720 * PICTURE_BITS : COVER_BITRATE) + SOUND_BITRATE;
  return Math.max(1, Math.round((seconds * bits) / 8e6));
}

export type LookId = 'square' | 'vertical' | 'original' | 'sound' | 'sound-tall';

export interface Look {
  id: LookId;
  name: string;
  /** In "MAKE SQUARE VIDEO" and "Making your square video", so that a person knows what is made. */
  word: string;
  note: string;
  /** `null` keeps the shape of the source, and its size when that is smaller than a file may be. */
  size: { w: number; h: number } | null;
  /** The frame is drawn from the cover and the sound; the picture of the episode is not read. */
  soundOnly?: boolean;
}

export const LOOKS: readonly Look[] = [
  { id: 'square', name: 'Square 1:1', word: 'square', note: 'The whole picture in the middle, with a band above it and one below it.', size: { w: 1080, h: 1080 } },
  { id: 'vertical', name: 'Vertical 9:16', word: 'vertical', note: 'The whole picture in the middle, as high as a phone.', size: { w: 1080, h: 1920 } },
  { id: 'original', name: 'Original', word: 'original', note: 'The picture of the episode, with nothing added.', size: null },
  { id: 'sound', name: 'Cover + waveform', word: 'square', note: 'The cover fills the square, the names and the sound on it.', size: { w: 1080, h: 1080 }, soundOnly: true },
  { id: 'sound-tall', name: 'Tall cover 9:16', word: 'tall', note: 'The cover, the names and the sound, as high as a phone.', size: { w: 1080, h: 1920 }, soundOnly: true },
];

/** The looks to choose from. The first one is chosen at first and is what a post makes: a feed shows
 *  the whole square (Chad, 2026-12-29: "Square is much nicer and shows the whole thing on mobile"). */
export const looksOf = (picture: boolean): readonly Look[] => LOOKS.filter((l) => (picture ? l.id !== 'sound-tall' : l.soundOnly));

export interface LookWords {
  /** The clip's own name; empty when it has none. */
  title: string;
  show: string;
  /** The title of the episode; empty when it has none. */
  episode: string;
  /** The address a viewer can type, such as `boostmebuddy.com`. */
  site: string;
  /** CSS font families, resolved: a canvas does not read `var(--font-display)`. */
  displayFont: string;
}

type Rgb = readonly [number, number, number];
/** `paletteOf` (colors.ts) makes them from the clip's own pictures. */
export interface BandColors { band: Rgb; title: Rgb; text: Rgb; words: Rgb; soon: Rgb; rest: Rgb }

/** A line of the transcript, in seconds from the start of the clip (`clipSpoken`). `said` is where
 *  its words end; it stays on the screen until `to`. */
export interface SpokenLine { from: number; said: number; to: number; text: string }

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
  /** For the bands round a picture: the show's cover, their colours, and what is said. */
  cover?: Picture | null;
  colors?: BandColors;
  spoken?: readonly SpokenLine[];
}

export const PEAKS_PER_SEC = 12;

// Fixed colours: the file leaves the site, so it follows no theme. `tailwind.config.ts` bolt/bone.
const BOLT = '#ffd60a';
const BONE = '#f5f1e8';
const INK = '#0a080c';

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

/** Breaks a text into lines that fit `width`. A word that is wider than a line goes on in the next one. */
export function wrapLines(measure: (s: string) => number, text: string, width: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean).flatMap((word) => {
    const parts: string[] = [];
    let part = '';
    if (measure(word) <= width) return [word];
    for (const c of word) {
      if (part && measure(part + c) > width) { parts.push(part); part = ''; }
      part += c;
    }
    return [...parts, part];
  });
  const lines: string[] = [];
  for (const word of words) {
    const longer = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && measure(longer) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

interface TextBox { width: number; font: string; weight: number; /** The largest and the smallest size. */ sizes: readonly [number, number]; max: number; room?: number }
const LINE = 1.06;
/** A text as it is drawn. `cut`: it did not fit, and ends in …. */
interface Fitted { size: number; lines: string[]; cut: boolean }

/** What was measured for a video, by its words: a frame has the same texts as the one before it. */
const measured = new WeakMap<LookWords, Map<string, Fitted>>();

/** The text at the largest size that has room for all of it. At the smallest one it is cut, with …. */
function fitText(ctx: Ctx, words: LookWords, text: string, o: TextBox): Fitted {
  const kept = measured.get(words) ?? new Map<string, Fitted>();
  measured.set(words, kept);
  const key = JSON.stringify([text, o]);
  const known = kept.get(key);
  if (known) return known;
  const wide = (s: string) => ctx.measureText(s).width;
  let [size] = o.sizes;
  let lines: string[];
  let most: number;
  for (;; size -= 2) {
    ctx.font = `${o.weight} ${size}px ${o.font}`;
    most = Math.max(1, Math.min(o.max, o.room ? Math.floor(o.room / (size * LINE)) : o.max));
    lines = wrapLines(wide, text, o.width);
    if (lines.length <= most || size - 2 < o.sizes[1]) break;
  }
  const cut = lines.length > most;
  if (cut) {
    let end = lines[most - 1];
    while (end && wide(`${end}…`) > o.width) end = [...end].slice(0, -1).join('').trimEnd();
    lines = [...lines.slice(0, most - 1), `${end}…`];
  }
  const out = { size, lines, cut };
  kept.set(key, out);
  return out;
}

/** Lines from their top edge down; returns the y under the last one. */
function drawLines(ctx: Ctx, { size, lines }: Pick<Fitted, 'size' | 'lines'>, o: { x: number; y: number; font: string; weight: number; color: string; align?: CanvasTextAlign }): number {
  ctx.font = `${o.weight} ${size}px ${o.font}`;
  ctx.fillStyle = o.color;
  ctx.textAlign = o.align ?? 'left';
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => ctx.fillText(line, o.x, o.y + i * size * LINE));
  return o.y + lines.length * size * LINE;
}

/** How wide the mark CLIP is, for each px of the name beside it, and the room after it. */
const MARK = 2.1;
const MARK_GAP = 16;
/** Between the show and the episode, and between those two and the clip's name. */
const CLOSE = 4;
const APART = 16;
const high = (t: Fitted) => t.lines.length * t.size * LINE;

/** Largest first: the size of the episode's title and how many lines it may have. */
const EPISODE = [[40, 2], [38, 2], [36, 2], [34, 2], [34, 3], [32, 3], [30, 3], [28, 3], [28, 4], [26, 4], [24, 4]] as const;

interface Names { show: Fitted; episode: Fitted; clip: Fitted; tall: number }

/**
 * The names on a video. The show and the episode are the heading, because that is what one expects beside
 * the cover (Chad, 2026-12-31, of the clip's name there: "makes it look like it's the show/epiosde title"),
 * and both are whole ("Also the full show title should be shown"). The clip's name is smaller, under
 * them, with a mark. So all of it gets smaller until everything fits, and when that is not enough the
 * clip's name is cut first. A name that is not there takes no room.
 */
function fitNames(ctx: Ctx, words: LookWords, width: number, room: number): Names {
  const font = words.displayFont;
  let heading: Names | undefined;
  let last: Names | undefined;
  for (const [size, max] of EPISODE) {
    const bold = { width, font, weight: 800 };
    const small = Math.min(34, size + 2);
    let show = fitText(ctx, words, words.show, { ...bold, sizes: [size + 10, 34], max: 1 });
    if (show.cut) show = fitText(ctx, words, words.show, { ...bold, sizes: [small, small], max: 2 });
    if (show.cut) show = fitText(ctx, words, words.show, { ...bold, sizes: [small, 24], max: 3 });
    const episode = fitText(ctx, words, words.episode, { width, font, weight: 600, sizes: [size, size], max });
    const above = high(show) + (show.lines.length && episode.lines.length ? CLOSE : 0) + high(episode);
    const clip = fitText(ctx, words, words.title, { width: width - size * MARK - MARK_GAP, font, weight: 700, sizes: [size, Math.min(size, 26)], max: 2, room: room - above - APART });
    last = { show, episode, clip, tall: above + (clip.lines.length ? APART + high(clip) : 0) };
    // The show is never smaller than the episode under it.
    if (show.cut || episode.cut || (show.lines.length && show.size < size) || last.tall > room) continue;
    if (!clip.cut) return last;
    heading ??= last;
  }
  return heading ?? last!;
}

interface NameColors { show: string; episode: string; clip: string; onMark: string }

/** The names from `y` down. */
function drawNames(ctx: Ctx, words: LookWords, { show, episode, clip }: Names, x: number, y: number, c: NameColors) {
  const font = words.displayFont;
  let at = drawLines(ctx, show, { x, y, font, weight: 800, color: c.show });
  if (show.lines.length && episode.lines.length) at += CLOSE;
  at = drawLines(ctx, episode, { x, y: at, font, weight: 600, color: c.episode });
  if (!clip.lines.length) return;
  at += APART;
  const wide = Math.round(clip.size * MARK);
  const letters = Math.round(clip.size * 0.62);
  const mark = Math.round(letters * 1.5);
  const top = at + (clip.size * (LINE - 0.04) - mark) / 2;
  ctx.fillStyle = c.clip;
  ctx.beginPath();
  ctx.roundRect(x, top, wide, mark, 7);
  ctx.fill();
  ctx.font = `800 ${letters}px ${font}`;
  ctx.fillStyle = c.onMark;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CLIP', x + wide / 2, top + mark / 2 + 1);
  drawLines(ctx, clip, { x: x + wide + MARK_GAP, y: at, font, weight: 700, color: c.clip });
}

/**
 * Bars over the full width that move past its middle: what was heard is yellow, what comes is pale.
 * Whole pixels only, and at 30 pictures a second 8 of them from one to the next: a bar between two
 * pixels has other edges in each picture, which looks ragged and takes the bits of the cover.
 */
export function drawWaveform(ctx: Ctx, peaks: readonly number[], t: number, y: number, w: number, h: number) {
  const step = 20;
  const now = t * PEAKS_PER_SEC;
  const side = Math.ceil(w / 2 / step) + 1;
  for (let i = Math.floor(now) - side; i <= Math.ceil(now) + side; i += 1) {
    const bar = 2 * Math.round(Math.max(10, (peaks[i] ?? 0) * h) / 2);
    ctx.fillStyle = i >= 0 && i <= now ? BOLT : 'rgba(245, 241, 232, 0.6)';
    ctx.beginPath();
    ctx.roundRect(Math.round(w / 2 + (i - now) * step) - 6, y + (h - bar) / 2, 13, bar, 6.5);
    ctx.fill();
  }
}

/**
 * A sound clip (Chad, 2026-12-29, of drawing F: "I like F for audio"): the cover as wide as the
 * frame, and on its dark lower part the names, the waveform and the site.
 *
 * The cover is never cut at its sides, where a wide one has its words: a wide one leaves the blurred
 * copy under it, a high one goes on under the dark part. The words stand on the waveform and grow
 * UP, and the dark part begins over their first line, so that long names on a white cover are
 * read as well as short ones. `top` is where the cover starts, `down` moves the words.
 * The waveform is drawn by `drawBars`: all of this stands still.
 */
function drawCoverLook(ctx: Ctx, f: LookFrame, w: number, h: number, top: number, down: number) {
  const { picture: p, words } = f;
  ctx.drawImage(p.image, 0, 0, p.w, p.h, 0, top, w, (w * p.h) / p.w);

  const names = fitNames(ctx, words, w - 112, 250);
  const y = down + 846 - names.tall;

  const dark = ctx.createLinearGradient(0, y - 225, 0, h);
  const at = (from: number) => (from + 225) / (h - y + 225);
  dark.addColorStop(0, 'rgba(8, 8, 12, 0)');
  dark.addColorStop(at(0), 'rgba(8, 8, 12, 0.64)');
  dark.addColorStop(at(100), 'rgba(8, 8, 12, 0.86)');
  dark.addColorStop(1, 'rgba(8, 8, 12, 0.97)');
  ctx.fillStyle = dark;
  ctx.fillRect(0, y - 225, w, h - y + 225);

  drawNames(ctx, words, names, 56, y, { show: BONE, episode: BONE, clip: BOLT, onMark: INK });
  drawSite(ctx, words, words.site, down + 1018, w, 32, BOLT);
}

/** On a cover: in the middle of the last line. */
function drawSite(ctx: Ctx, words: LookWords, text: string, y: number, w: number, size: number, color: string) {
  const font = words.displayFont;
  drawLines(ctx, fitText(ctx, words, text, { width: w - 400, font, weight: 600, sizes: [size, size], max: 1 }), { x: w / 2, y, font, weight: 600, color, align: 'center' });
}

const css = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;

/** Over the picture: the cover and the names, in the middle of the room between two heights. */
function drawInfo(ctx: Ctx, f: LookFrame, c: BandColors, w: number, top: number, bottom: number) {
  const { words, cover } = f;
  const side = Math.min(250, bottom - top - 60);
  const y = Math.round((top + bottom - side) / 2);
  if (cover) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(32, y, side, side, 12);
    ctx.clip();
    drawFit(ctx, cover, 32, y, side, side, 'cover');
    ctx.restore();
  }
  const x = cover ? 32 + side + 32 : 48;
  const width = w - x - 36;
  // Long names may be a little higher than the cover, never up to the edge of the band.
  const names = fitNames(ctx, words, width, bottom - top - 28);
  drawNames(ctx, words, names, x, (top + bottom - names.tall) / 2, { show: css(c.words), episode: css(c.text), clip: css(c.title), onMark: css(c.band) });
}

/**
 * Under the picture: what is said now, two lines at a time, and the site's name, small in the bottom
 * right corner, also where nothing is said (Chad, 2026-12-29: "I just want a small water mark to people
 * know it was from BMB"). `inset` is its room at the right side. A line of a transcript can
 * be longer than two lines here: its parts come one after the other, each for its share of the time.
 * A transcript has the time of a line and not of its words, so which word is said is its share too.
 */
function drawSpoken(ctx: Ctx, f: LookFrame, c: BandColors, w: number, top: number, bottom: number, inset: number) {
  const { words, spoken } = f;
  const font = words.displayFont;
  const size = bottom - top > 280 ? 74 : 62;
  drawLines(ctx, { size: 38, lines: [words.site] }, { x: w - inset, y: bottom - 66, font, weight: 700, color: css(c.title), align: 'right' });
  const now = spoken?.find((l) => f.t >= l.from && f.t < l.to);
  if (!now) return;
  const lastLine = bottom - 56;
  const y = top + Math.max(12, (lastLine - top - 2 * size * LINE) / 2);
  const { lines } = fitText(ctx, words, now.text, { width: w - 72, font, weight: 800, sizes: [size, size], max: 999 });
  const all = lines.reduce((n, l) => n + l.length, 0);
  let said = Math.min(1, (f.t - now.from) / Math.max(0.1, now.said - now.from)) * all;
  let first = 0;
  for (; first + 2 < lines.length; first += 2) {
    const two = lines[first].length + lines[first + 1].length;
    if (said < two) break;
    said -= two;
  }
  const part = { size, lines: lines.slice(first, first + 2) };
  drawLines(ctx, part, { x: 36, y, font, weight: 800, color: css(c.soon) });
  // Whole words, over the pale ones.
  for (const [i, line] of part.lines.entries()) {
    const end = said >= line.length ? line.length : said < 0 ? 0 : (line.indexOf(' ', said) + 1 || line.length + 1) - 1;
    ctx.fillStyle = css(c.words);
    if (end) ctx.fillText(line.slice(0, end), 36, y + i * size * LINE);
    said -= line.length;
  }
}

/**
 * A clip with a picture (Chad, 2026-12-29: "I don't really wanna put anything over top of the video
 * itself"): the whole picture in the middle with NOTHING on it, and bands in the clip's own colours.
 * Over it the show's info, under it what is said and the site ("on the square center of the video and
 * then below it kind of put the Boost Me Buddy's info and maybe something about the show transcript").
 *
 * The picture is at most `tallest` high, so the bands always have room for the words: a picture that
 * is not 16:9 has the band's colour at its sides too. `from` and `to` are where words may stand.
 */
function drawPictureLook(ctx: Ctx, f: LookFrame, c: BandColors, w: number, h: number, from: number, to: number, tallest: number, inset: number) {
  const { picture: p } = f;
  ctx.fillStyle = css(c.band);
  ctx.fillRect(0, 0, w, h);
  const box = Math.min(tallest, Math.max(608, Math.round((w * p.h) / p.w)));
  const top = Math.round((from + to - box) / 2);
  drawFit(ctx, p, 0, top, w, box, 'contain');
  const line = top + box;
  ctx.fillStyle = css(c.rest);
  ctx.fillRect(0, line, w, 14);
  ctx.fillStyle = css(c.title);
  ctx.fillRect(0, line, w * Math.min(1, Math.max(0, f.length > 0 ? f.t / f.length : 0)), 14);
  drawInfo(ctx, f, c, w, from, top);
  drawSpoken(ctx, f, c, w, line + 14, to, inset);
}

/** How far down a sound look has its cover and its words. */
const SOUND_AT = { sound: { top: 0, down: 0 }, 'sound-tall': { top: 200, down: 440 } };
const soundAt = (look: Look) => SOUND_AT[look.id as keyof typeof SOUND_AT];

/** All of a sound look that stands still: it is drawn once for a video, `drawBars` once for each picture. */
export function drawStill(ctx: Ctx, tiny: Canvas, look: Look, f: LookFrame) {
  const { w, h } = look.size!;
  drawBackdrop(ctx, tiny, f.picture, w, h, 0.62);
  drawCoverLook(ctx, f, w, h, soundAt(look).top, soundAt(look).down);
}

export function drawBars(ctx: Ctx, look: Look, peaks: readonly number[], t: number) {
  drawWaveform(ctx, peaks, t, soundAt(look).down + 868, look.size!.w, 130);
}

export function drawLook(ctx: Ctx, tiny: Canvas, look: Look, f: LookFrame) {
  if (look.soundOnly) {
    drawStill(ctx, tiny, look, f);
    drawBars(ctx, look, f.peaks ?? [], f.t);
    return;
  }
  if (!look.size) {
    ctx.drawImage(f.picture.image, 0, 0, f.picture.w, f.picture.h);
    return;
  }
  const { w, h } = look.size;
  if (look.id === 'square') drawPictureLook(ctx, f, f.colors!, w, h, 0, h, 608, 36);
  // The buttons of TikTok, Reels and Shorts stand along the right side.
  else drawPictureLook(ctx, f, f.colors!, w, h, 200, h - 400, 840, 130);
}
