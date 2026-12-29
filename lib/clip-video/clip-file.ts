// A clip as a video file: made on this device, then put on the person's upload server for the
// note (Chad, 2026-12-29: the clip "embedded", and the link). Browser-only. The video library is
// behind an `import()`, so a page that only offers it stays small.

import { artCandidates, initialOf } from '@/lib/util';
import { CLIP_LINK_ORIGIN } from '@/lib/clip-links';
import { clipSpoken, clipTitleShows, untimed, type StoredClip } from '@/lib/community/clip-rules';
import type { NostrIdentity } from '@/lib/nostr/auth';
import { plainLine, type ClipFile } from '@/lib/nostr/clip-event';
import { resolveEpisodeByGuid } from '@/lib/podcast-meta';
import { readTranscript } from '@/lib/transcript';
import { LOOKS, looksOf, tooLongForVideo, type LookId, type Picture, type SpokenLine } from './looks';
import type { MadeClip, MakeProblem } from './make';
import type { PostProblem } from './post';

/** STOP: an error with the `problem` that both halves use for it. `uploading`: a server may have the file. */
export const stopped = (uploading = false): Error & { problem: 'cancelled'; uploading: boolean } =>
  Object.assign(new Error('cancelled'), { problem: 'cancelled' as const, uploading });

/** STOP answers at once, also while the library, a font or the cover still loads. */
function orStop<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(stopped());
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** `var(--font-display)` as the family names a canvas can use, loaded. */
async function canvasFont(name: string): Promise<string> {
  const family = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'sans-serif';
  await Promise.all([600, 800].map((w) => document.fonts.load(`${w} 40px ${family}`))).catch(() => {});
  return family;
}

/**
 * The cover, from the first address that loads: the small copies that the page shows already, then
 * the podcast host's own.
 */
async function loadCover(clip: StoredClip): Promise<Picture | null> {
  for (const src of artCandidates(clip.snapshot.episodeArt, clip.snapshot.showArt, 640, { smallFirst: true })) {
    const img = new Image();
    // Without this the canvas is tainted, and no frame can be read back from it.
    img.crossOrigin = 'anonymous';
    img.src = src;
    const loaded = await img.decode().then(() => img.naturalWidth > 0, () => false);
    if (loaded) return { image: img, w: img.naturalWidth, h: img.naturalHeight };
  }
  return null;
}

/** For a sound clip with no cover, the tile that the site shows then: the first letter of the show on
 *  a dark colour. The letter stands high, because the names cover the lower part. */
async function letterTile(clip: StoredClip): Promise<Picture> {
  const name = clip.snapshot.showTitle || clip.snapshot.episodeTitle || '';
  const plain = document.createElement('canvas');
  plain.width = plain.height = 640;
  const ctx = plain.getContext('2d')!;
  let hash = 0;
  for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  ctx.fillStyle = `hsl(${Math.abs(hash) % 360}, 40%, 22%)`;
  ctx.fillRect(0, 0, 640, 640);
  ctx.fillStyle = 'rgba(245, 241, 232, 0.9)';
  ctx.font = `700 260px ${await canvasFont('--font-display')}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initialOf(name) || '♪', 320, 200);
  return { image: plain, w: 640, h: 640 };
}

/** The names that are drawn into the picture. The clip's maker can be anybody. */
export function clipFileWords({ title, snapshot: { episodeTitle, showTitle } }: StoredClip): { title: string; show: string } {
  return { title: plainLine(clipTitleShows(title) ? title : episodeTitle), show: plainLine([showTitle, episodeTitle].filter(Boolean).join(' · ')) };
}

/** A video never waits longer than this for something that it can do without. */
const inTime = <T>(p: Promise<T>, late: T): Promise<T> =>
  Promise.race([p.catch(() => late), new Promise<T>((r) => { setTimeout(() => r(late), 9000); })]);

/** What is said in the clip, from the episode's own transcript. A video never fails without it, but it
 *  says so (`missing`): an empty band where words were asked for reads as a fault of the app. */
interface Spoken { lines: SpokenLine[]; missing?: MadeClip['noWords'] }
const spokenOf = (clip: StoredClip): Promise<Spoken> => inTime((async (): Promise<Spoken> => {
  const episode = await resolveEpisodeByGuid(clip.feedGuid, clip.itemGuid);
  if (episode && !episode.transcriptUrl) return { lines: [] };
  const cues = episode?.transcriptUrl ? await readTranscript(episode.transcriptUrl, episode.transcriptType) : null;
  if (!cues) return { lines: [], missing: 'late' };
  if (untimed(cues)) return { lines: [], missing: 'untimed' };
  return { lines: clipSpoken(cues, clip.startSec, clip.endSec).map((l) => ({ ...l, text: plainLine(l.text) })).filter((l) => l.text) };
})(), { lines: [], missing: 'late' });

/** The last file that was made here. A post and SAVE VIDEO make the same one, so the second of them
 *  takes it: on a phone it is minutes of work and many MB. One only, because it is in the memory. */
let last: { key: string; file: MadeClip; spoken: boolean } | null = null;
const fileKey = (clip: StoredClip, look: LookId) => JSON.stringify([clip.id, look, clip.startSec, clip.endSec, clipFileWords(clip)]);
/** `spoken` absent: with or without the words that are said. */
export const isMade = (clip: StoredClip, look: LookId, spoken?: boolean): boolean => last?.key === fileKey(clip, look) && (spoken === undefined || last.spoken === spoken);

/** `url` is the file that the clip's times belong to, as the page plays it. `again`: the person does not want the last one.
 *  `spoken`: with the words that are said. A post does not say it, so it takes the video that the person made, as it is. */
export async function makeClipFile(clip: StoredClip, url: string, look: LookId, onProgress: (part: number) => void, signal: AbortSignal,
  { again = false, spoken }: { again?: boolean; spoken?: boolean } = {}): Promise<MadeClip> {
  if (signal.aborted) throw stopped();
  if (last && !again && isMade(clip, look, spoken)) return last.file;
  const { size, soundOnly } = LOOKS.find((l) => l.id === look)!;
  const [{ makeClipVideo }, displayFont, cover, { lines, missing }] = await orStop(Promise.all([
    import('./make'), canvasFont('--font-display'),
    size ? inTime(loadCover(clip), null).then((c) => c ?? (soundOnly ? letterTile(clip) : null)) : null,
    size && !soundOnly && spoken !== false ? spokenOf(clip) : { lines: [] } as Spoken,
  ]), signal);
  const made = await makeClipVideo({
    url, startSec: clip.startSec, endSec: clip.endSec, look, cover, spoken: lines, signal,
    words: { ...clipFileWords(clip), site: new URL(CLIP_LINK_ORIGIN).host.replace(/^www\./, ''), displayFont },
    onProgress: (p) => { if (!signal.aborted) onProgress(p); },
  });
  const file: MadeClip = missing ? { ...made, noWords: missing } : made;
  // One whose transcript did not come is not "with the words": the next press for them tries again.
  last = { key: fileKey(clip, look), file, spoken: spoken !== false && missing !== 'late' };
  onServer.delete(last.key); // a post now sends this one
  return file;
}

/** Why a note is a link with no video: a cause that a second try meets again. */
export type LinkOnly = 'long' | Exclude<MakeProblem | PostProblem, 'cancelled' | 'no-signer' | 'secret' | 'network'>;

/**
 * No file now, but maybe in a minute: a line that went down, an episode that the index did not
 * give (it says the same when it is too busy), a cause that has no name. NOTHING goes out then,
 * because a note is for good and its video cannot come later. The person tries again, or posts the link.
 */
export class NoFileNowError extends Error {
  constructor(public readonly why: 'network' | 'episode' | 'other') {
    super(`no file for the note now: ${why}`);
    this.name = 'NoFileNowError';
  }
}

/** `start`: the site and the relays are read, before it is known what is to be done. */
export interface FileStep { at: 'start' | 'make' | 'prepare' | 'sign-upload' | 'upload'; part: number }

/** Files that are on a server already, so that a second press after a refused note sends nothing again. By
 *  `fileKey`, with the account whose server has it. */
const onServer = new Map<string, { pubkey: string; file: ClipFile }>();

/**
 * The file for a clip's note, or why the note is a link only. IT THROWS where nothing may go out:
 * STOP, no signer, a cause that may be over in a minute (`NoFileNowError`), and a signer that did
 * not sign the upload. That last one is the person's no, so it is never turned into a post that
 * they did not see coming.
 *
 * A clip over the limit gets no file: a note is for good, and half a clip in it would be too.
 */
export async function clipFileForNote(clip: StoredClip, identity: NostrIdentity,
  { made, signal, onStep, mayUpload }: {
    made?: { file: MadeClip; look: LookId }; signal: AbortSignal; onStep: (s: FileStep) => void;
    /** Asked before the upload, because the file is public from then on: throws when the clip is gone, hidden or changed. */
    mayUpload: () => Promise<void>;
  }):
Promise<{ file: ClipFile } | { linkOnly: LinkOnly }> {
  const seconds = Math.round((clip.endSec - clip.startSec) * 100) / 100;
  if (signal.aborted) throw stopped();
  if (tooLongForVideo(seconds)) return { linkOnly: 'long' };
  const { video } = clip.snapshot;
  const look = made?.look ?? looksOf(!!video)[0].id;
  const key = fileKey(clip, look);
  const known = onServer.get(key);
  if (known?.pubkey === identity.pubkey) return { file: known.file };
  let at = 'make' as FileStep['at'];
  const step = (s: FileStep) => { at = s.at; onStep(s); };
  try {
    let file = made?.file;
    if (!file) {
      step({ at: 'make', part: 0 });
      // The file that ▶ plays: a sound clip and a `main` one follow the episode to a new address.
      const url = video?.file === 'alternate' ? video.url
        : (await orStop(resolveEpisodeByGuid(clip.feedGuid, clip.itemGuid), signal))?.enclosureUrl;
      if (!url) throw new NoFileNowError('episode');
      file = await makeClipFile(clip, url, look, (part) => step({ at: 'make', part }), signal);
    }
    step({ at: 'prepare', part: 0 });
    await orStop(mayUpload(), signal);
    const { uploadVideo } = await orStop(import('./post'), signal);
    const up = await uploadVideo(file.blob, identity, () => step({ at: 'sign-upload', part: 0 }), (part) => step({ at: 'upload', part }), signal);
    const out: ClipFile = { url: up.url, sha256: up.sha256, size: file.blob.size, width: file.width, height: file.height, seconds };
    onServer.set(key, { pubkey: identity.pubkey, file: out });
    if (signal.aborted) throw stopped(true);
    return { file: out };
  } catch (e) {
    const problem = (e as { problem?: MakeProblem | PostProblem }).problem;
    if (signal.aborted || problem === 'cancelled') throw stopped(at === 'upload');
    if ((e as Error | null)?.name === 'ClipNotOursError' || at === 'sign-upload' || problem === 'no-signer' || problem === 'secret') throw e;
    console.warn('[clip-video] no file for the note', e);
    if (problem === 'network' || !navigator.onLine) throw new NoFileNowError('network');
    if (e instanceof NoFileNowError) throw e;
    if (!problem) throw new NoFileNowError('other');
    return { linkOnly: problem };
  }
}
