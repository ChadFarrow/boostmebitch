// The colours of the bands round a clip's picture. No import, no DOM: `make.ts` gives the pixels.
//
// They come from the pictures of the clip itself (Chad, 2026-12-29: "can we like judge the color off
// of like the content in the video?"): a dark clip has dark bands, a bright one has lighter bands.
// Calm ones, because a light green was "too much" for him. ONE set for the whole clip. Whatever is in
// the pictures, the words can be read: a colour is moved to white or to black until its contrast is
// enough (`check:clips` tries thousands of pictures).

export type Rgb = readonly [number, number, number];

export interface Palette {
  band: Rgb;
  /** The accent: the title, the site's name, and the progress line where it was played. */
  title: Rgb;
  /** The show's name. */
  text: Rgb;
  /** What is said, and the words of the line that come next. */
  words: Rgb;
  soon: Rgb;
  /** The rest of the progress line. */
  rest: Rgb;
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
/** Nearly black with the site's yellow (`tailwind.config.ts`), when nothing has a useful colour. */
export const PLAIN: Palette = { band: [14, 13, 18], title: [255, 214, 10], text: [245, 241, 232], words: WHITE, soon: [160, 155, 168], rest: [84, 80, 92] };

function light([r, g, b]: Rgb): number {
  const part = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
}

/** WCAG: small text needs 4.5. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const mix = (a: Rgb, b: Rgb, part: number): Rgb =>
  [Math.round(a[0] + (b[0] - a[0]) * part), Math.round(a[1] + (b[1] - a[1]) * part), Math.round(a[2] + (b[2] - a[2]) * part)];

/** Hue in degrees, saturation 0..1. */
function hueOf([r, g, b]: Rgb): [hue: number, sat: number] {
  const top = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const d = top - low;
  if (!d) return [0, 0];
  const h = top === r ? (g - b) / d : top === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, d / (255 - Math.abs(top + low - 255))];
}

/** This hue and saturation, as bright as `want` (0..1, WCAG): a yellow and a blue then look equally bright. */
function fromHue(h: number, s: number, want: number): Rgb {
  let out = BLACK;
  let [low, high] = [0, 1];
  for (let i = 0; i < 12; i += 1) {
    const l = (low + high) / 2;
    const part = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    out = [part(0), part(8), part(4)];
    if (light(out) < want) low = l; else high = l;
  }
  return out;
}

/** The pixels of a small copy without its black edges: a wide film in a 16:9 file is not a dark one. */
export function insideEdges(pixels: ArrayLike<number>, w: number, h: number): number[] {
  const dark = (x: number, y: number) => { const i = (y * w + x) * 4; return Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 24; };
  const row = (y: number) => { for (let x = 0; x < w; x += 1) if (!dark(x, y)) return false; return true; };
  const column = (x: number) => { for (let y = 0; y < h; y += 1) if (!dark(x, y)) return false; return true; };
  let [top, bottom, left, right] = [0, h, 0, w];
  while (top < bottom && row(top)) top += 1;
  while (bottom > top && row(bottom - 1)) bottom -= 1;
  while (left < right && column(left)) left += 1;
  while (right > left && column(right - 1)) right -= 1;
  const out: number[] = [];
  for (let y = top; y < bottom; y += 1) for (let i = (y * w + left) * 4; i < (y * w + right) * 4; i += 1) out.push(pixels[i]);
  return out;
}

interface Color { share: number; c: Rgb; hue: number; sat: number; chroma: number }

function colorsIn(pixels: ArrayLike<number>): Color[] {
  const bins = new Map<number, [n: number, r: number, g: number, b: number]>();
  const all = pixels.length / 4;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const key = ((pixels[i] >> 5) << 6) | ((pixels[i + 1] >> 5) << 3) | (pixels[i + 2] >> 5);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    bin[0] += 1; bin[1] += pixels[i]; bin[2] += pixels[i + 1]; bin[3] += pixels[i + 2];
    bins.set(key, bin);
  }
  return [...bins.values()].map(([n, r, g, b]) => {
    const c: Rgb = [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    const [hue, sat] = hueOf(c);
    return { share: n / all, c, hue, sat, chroma: (Math.max(...c) - Math.min(...c)) / 255 };
  });
}

/** The colour with the most points, or null when none has any. */
const best = (colors: Color[], score: (x: Color) => number) =>
  colors.reduce<[Color | null, number]>((a, x) => { const n = score(x); return n > a[1] ? [x, n] : a; }, [null, 0])[0];

/** RGBA of a few small pictures of the clip, one after the other, and of the show's cover. A few
 *  thousand pixels are enough. The cover gives the accent only when the clip has none. */
export function paletteOf(clip: ArrayLike<number>, cover: ArrayLike<number>): Palette {
  const colors = colorsIn(clip);
  // How bright an eye sees it, 0..1.
  const bright = colors.reduce((sum, x) => sum + x.share * Math.cbrt(light(x.c)), 0);
  const main = best(colors, (x) => (x.chroma >= 0.06 && x.share >= 0.01 ? x.share * (0.1 + x.chroma) : 0));
  // White words up to a middling clip, dark ones over that. Between the two no accent could be read.
  const onDark = bright < 0.62;
  const band = onDark
    ? fromHue(main?.hue ?? 0, main ? Math.min(0.62, Math.max(0.3, main.sat)) : 0, 0.009 + 0.075 * Math.max(0, (bright - 0.35) / 0.27))
    : fromHue(main?.hue ?? 0, main ? Math.min(0.4, main.sat) : 0, 0.42 + 0.14 * ((bright - 0.62) / 0.38));

  // Another colour than the band, and one that can be read there as it is before one that cannot.
  const away = (x: Color) => { const d = Math.abs(x.hue - (main?.hue ?? 0)); return Math.min(d, 360 - d) / 180; };
  const strong = (of: Color[]) => best(of, (x) => (x.chroma >= 0.22 && x.share >= 0.004
    ? Math.sqrt(x.share) * x.chroma * (main ? 0.3 + away(x) : 1) * Math.min(1, (contrast(x.c, band) / 5) ** 2) : 0));
  const accent = strong(colors) ?? strong(colorsIn(cover));
  if (!accent) return PLAIN;

  const pole = onDark ? WHITE : BLACK;
  /** Moved as little as gives this contrast with the band. */
  const readable = (color: Rgb, enough: number): Rgb => {
    for (let k = 0; k < 20; k += 1) if (contrast(mix(color, pole, k / 20), band) >= enough) return mix(color, pole, k / 20);
    return pole;
  };
  const title = readable(accent.c, onDark ? 6 : 5);
  return {
    band,
    title,
    text: readable(mix(band, pole, 0.8), 6),
    words: onDark ? WHITE : [16, 14, 20],
    soon: readable(mix(band, pole, 0.5), 4.6),
    rest: mix(band, title, 0.3),
  };
}
