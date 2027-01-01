// A clip as a video file: made on this device, then put on the person's upload server for the
// note (Chad, 2026-12-29: the clip "embedded", and the link). Browser-only. The video library is
// behind an `import()`, so a page that only offers it stays small.

import { clipCoverUrls, initialOf } from '@/lib/util';
import { CLIP_LINK_ORIGIN } from '@/lib/clip-links';
import { clipSpoken, clipTitleShows, untimed, type StoredClip } from '@/lib/community/clip-rules';
import type { NostrIdentity } from '@/lib/nostr/auth';
import { plainLine, type ClipFile } from '@/lib/nostr/clip-event';
import { resolveEpisodeByGuid } from '@/lib/podcast-meta';
import { readTranscript } from '@/lib/transcript';
import { EXTRA_MS, loadCover } from './cover';
import { LOOKS, tooLongForVideo, type LookId, type LookWords, type MakeStep, type Picture, type SpokenLine } from './looks';
import type { MadeClip } from './make';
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

/** `var(--font-display)` as the family names a canvas can use, loaded for `words`: "ł" stands in another file
 *  than "l", and the names of a sound look are drawn once, so a late file would never be seen. */
async function canvasFont(name: string, words: string): Promise<string> {
  const family = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'sans-serif';
  // Each family alone: the last one is the device's own Arial, and a device without it (Android) ended the wait for all.
  await inTime(Promise.allSettled(family.split(',').flatMap((f) => [600, 800].map((w) => document.fonts.load(`${w} 40px ${f}`, `${words} abc`)))), []);
  return family;
}

/** For a sound clip with no cover, the tile that the site shows then: the first letter of the show on
 *  a dark colour. The letter stands high, because the names cover the lower part. */
async function letterTile(clip: StoredClip): Promise<Picture> {
  const name = clip.snapshot.showTitle || clip.snapshot.episodeTitle || '';
  const plain = document.createElement('canvas');
  plain.width = plain.height = 1080;
  const ctx = plain.getContext('2d')!;
  let hash = 0;
  for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  ctx.fillStyle = `hsl(${Math.abs(hash) % 360}, 40%, 22%)`;
  ctx.fillRect(0, 0, 1080, 1080);
  ctx.fillStyle = 'rgba(245, 241, 232, 0.9)';
  ctx.font = `700 440px ${await canvasFont('--font-display', initialOf(name))}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initialOf(name) || '♪', 540, 338);
  return { image: plain, w: 1080, h: 1080 };
}

/** The names that are drawn into the picture. The clip's maker can be anybody. A clip from before a name was
 *  asked for has none, and an episode with no show stands as the heading. */
export function clipFileWords({ title, snapshot: { episodeTitle, showTitle } }: StoredClip): Pick<LookWords, 'title' | 'show' | 'episode'> {
  const [show, episode] = [showTitle, episodeTitle].map((s) => plainLine(s ?? ''));
  return { title: clipTitleShows(title) ? plainLine(title) : '', show: show || episode, episode: show ? episode : '' };
}

/** See `EXTRA_MS`. */
const inTime = <T>(p: Promise<T>, late: T): Promise<T> =>
  Promise.race([p.catch(() => late), new Promise<T>((r) => { setTimeout(() => r(late), EXTRA_MS); })]);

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

/** The last file that was made here: a panel that is opened again takes it, because on a phone it is
 *  minutes of work and many MB. One only, because it is in the memory. */
let last: { key: string; file: MadeClip; spoken: boolean } | null = null;
const fileKey = (clip: StoredClip, look: LookId) => JSON.stringify([clip.id, look, clip.startSec, clip.endSec, clipFileWords(clip)]);
export const isMade = (clip: StoredClip, look: LookId, spoken: boolean): boolean => last?.key === fileKey(clip, look) && last.spoken === spoken;

/** `url` is the file that the clip's times belong to, as the page plays it. `again`: the person does not want the last one.
 *  `spoken`: with the words that are said. `about`: the bytes of the clip in a video file (`videoDataUse`). */
export async function makeClipFile(clip: StoredClip, url: string, look: LookId, onProgress: (step: MakeStep) => void, signal: AbortSignal,
  { again, spoken, about }: { again: boolean; spoken: boolean; about?: number | null }): Promise<MadeClip> {
  if (signal.aborted) throw stopped();
  if (last && !again && isMade(clip, look, spoken)) return last.file;
  const { size, soundOnly } = LOOKS.find((l) => l.id === look)!;
  const names = clipFileWords(clip);
  const [{ makeClipVideo }, displayFont, { picture, why }, { lines, missing }] = await orStop(Promise.all([
    import('./make'), canvasFont('--font-display', `${Object.values(names).join(' ')} CLIP`),
    size ? loadCover(clipCoverUrls(clip.snapshot, !!soundOnly), signal) : { picture: null, why: '' },
    size && !soundOnly && spoken ? spokenOf(clip) : { lines: [] } as Spoken,
  ]), signal);
  const cover = picture ?? (soundOnly ? await letterTile(clip) : null);
  const made = await makeClipVideo({
    url, startSec: clip.startSec, endSec: clip.endSec, look, cover, spoken: lines, signal, about,
    words: { ...names, site: new URL(CLIP_LINK_ORIGIN).host.replace(/^www\./, ''), displayFont },
    onProgress: (p) => { if (!signal.aborted) onProgress(p); },
  });
  const file: MadeClip = { ...made, ...(missing && { noWords: missing }), ...(size && !picture && { noCover: why }) };
  // One whose transcript did not come is not "with the words": the next press for them tries again.
  last = { key: fileKey(clip, look), file, spoken: spoken && missing !== 'late' };
  return file;
}

/**
 * The video is not on a server, so NOTHING goes out: a note is for good, and its video cannot come
 * later. Until 2026-12-29 a post turned into a link with no video by itself after some of these. A
 * link alone is now a press of its own.
 */
export class NoFileError extends Error {
  constructor(public readonly why: 'long' | 'network' | 'refused' | 'too-big' | 'not-served' | 'other') {
    super(`no file for the note: ${why}`);
    this.name = 'NoFileError';
  }
}

/** `start`: the site and the relays are read, before it is known what is to be done. */
export interface FileStep { at: 'start' | 'prepare' | 'sign-upload' | 'upload'; part: number }

/** Videos that are on a server already, with the account whose server it is, so that a second press after
 *  a refused note sends nothing again. */
const onServer = new WeakMap<MadeClip, { pubkey: string; file: ClipFile }>();

/**
 * Puts the video that the person made on their upload server, for the clip's note. It gives a file
 * or IT THROWS: after STOP, with no signer, when the signer does not sign the upload, and when no
 * server takes it (`NoFileError`).
 *
 * A clip over the limit gets no file: a note is for good, and half a clip in it would be too.
 */
export async function clipFileForNote(clip: StoredClip, identity: NostrIdentity, file: MadeClip,
  { signal, onStep, mayUpload }: {
    signal: AbortSignal; onStep: (s: FileStep) => void;
    /** Asked before the upload, because the file is public from then on: throws when the clip is gone, hidden or changed. */
    mayUpload: () => Promise<void>;
  }): Promise<ClipFile> {
  const seconds = Math.round((clip.endSec - clip.startSec) * 100) / 100;
  if (signal.aborted) throw stopped();
  if (tooLongForVideo(seconds)) throw new NoFileError('long');
  const known = onServer.get(file);
  if (known?.pubkey === identity.pubkey) return known.file;
  let at = 'prepare' as FileStep['at'];
  const step = (s: FileStep) => { at = s.at; onStep(s); };
  try {
    step({ at: 'prepare', part: 0 });
    await orStop(mayUpload(), signal);
    const { uploadVideo } = await orStop(import('./post'), signal);
    const up = await uploadVideo(file.blob, identity, () => step({ at: 'sign-upload', part: 0 }), (part) => step({ at: 'upload', part }), signal);
    const out: ClipFile = { url: up.url, sha256: up.sha256, size: file.blob.size, width: file.width, height: file.height, seconds };
    onServer.set(file, { pubkey: identity.pubkey, file: out });
    if (signal.aborted) throw stopped(true);
    return out;
  } catch (e) {
    const problem = (e as { problem?: PostProblem }).problem;
    if (signal.aborted || problem === 'cancelled') throw stopped(at === 'upload');
    if ((e as Error | null)?.name === 'ClipNotOursError' || at === 'sign-upload' || problem === 'no-signer') throw e;
    console.warn('[clip-video] no file for the note', e);
    throw new NoFileError(!navigator.onLine ? 'network' : problem ?? 'other');
  }
}
