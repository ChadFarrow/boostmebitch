// Pins the listener-clip rules (lib/community/clip-rules.ts) and the clips switch
// (lib/clips-flag.ts): validateClipDraft and validateClipPatch with the REAL secret-key test,
// the time rules, the labels and the id maker. Imports the real modules.
import {
  validateClipDraft, validateClipPatch, publicClip, clipTimeProblems, clipTimeLabel, parseClipTime, clipDisplayTitle,
  clipProblemLine, clipIdFrom, foldLine, CLIP_ID_RE, CLIP_MAX_SEC, CLIP_TITLE_MAX,
  cuesOfRange, clipSpoken, cueEnd, makerCredit, clipZapShown, clipAudioUrl, clipFeedEntry,
} from '../lib/community/clip-rules.ts';
import { buildClipsFeedXml, CLIPS_FEED_MAX_BYTES } from '../lib/community/feed-doc.ts';
import { decodeXmlText, findBlocks, readAttr } from '../lib/feed-xml.ts';
import { CLIPS_ON } from '../lib/clips-flag.ts';
import { textHoldsSecret } from '../lib/nostr/npub-input.ts';
import { clipCoverUrls, clipVideoFile, clipVideoOf, episodeVideo, withClipVideo } from '../lib/util.ts';
import { LOOKS, clipFileMb, drawLook, makePercent, videoDataUse } from '../lib/clip-video/looks.ts';
import { PLAIN, contrast, insideEdges, paletteOf } from '../lib/clip-video/colors.ts';
import { nsecEncode } from 'nostr-tools/nip19';
import { generateSecretKey } from 'nostr-tools/pure';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import {
  BOOKMARK_CAP, BOOKMARK_GONE_CAP, addBookmark, bookmarkMoved, bookmarkRange, noBookmarks, putBackBookmark, readBookmark, readBookmarks, removeBookmark,
} from '../lib/community/bookmark-rules.ts';

let failed = 0;
const fail = (m) => { console.error('  ✗ ' + m); failed++; };
const ok = (m) => console.log('  ok   ' + m);
const check = (name, cond) => (cond ? ok(name) : fail(name));

for (const f of ['lib/community/clip-rules.ts', 'lib/community/bookmark-rules.ts', 'lib/clips-flag.ts', 'lib/clip-video/looks.ts', 'lib/clip-video/colors.ts']) {
  const p = importFreeProblems(f);
  if (p.length) { explainImportFree(f, p); failed++; } else ok(f + ' import-free');
}

check('switch is off without NEXT_PUBLIC_CLIPS=on', CLIPS_ON === (process.env.NEXT_PUBLIC_CLIPS === 'on'));

// Bookmarks for a clip (docs/ui.md, "Bookmarks for a clip").
{
  const same = (name, got, want) => check(`bookmark: ${name}`, JSON.stringify(got) === JSON.stringify(want));
  const mark = (o = {}) => ({
    id: 'b1', at: 1000, t: 3723, feedGuid: 'F', itemGuid: 'I', enclosureUrl: 'https://cdn.example/ep.mp3',
    episodeTitle: 'Ep', showTitle: 'Show', ...o,
  });
  // People tap AFTER they heard it: the end is the bookmark, the start a minute before.
  same('a clip ends at it and starts 60 s before', bookmarkRange(3723.9), { start: 3663, end: 3723 });
  same('never before 0:00', bookmarkRange(20), { start: 0, end: 20 });
  same('at 0:00 the first 30 s', bookmarkRange(0.4), { start: 0, end: 30 });

  let s = addBookmark(noBookmarks(), mark()).store;
  same('a double tap is one bookmark', [addBookmark(s, mark({ id: 'b2', t: 3725 })).result, addBookmark(s, mark({ id: 'b2', t: 3726 })).result], ['same', 'added']);
  same('the same time in another episode is another one', addBookmark(s, mark({ id: 'b2', itemGuid: 'J' })).result, 'added');
  const video = { file: 'alternate', url: 'https://cdn.example/ep.mp4' };
  same('…and so is the same time in the video', addBookmark(s, mark({ id: 'b2', video })).result, 'added');
  s = addBookmark(s, mark({ id: 'b2', t: 9, at: 2000 })).store;
  same('newest first', s.marks.map((m) => m.id), ['b2', 'b1']);
  const full = { marks: Array.from({ length: BOOKMARK_CAP }, (_, i) => mark({ id: `x${i}`, t: i * 10 })), gone: [] };
  same('a full list takes no new one and drops none', [addBookmark(full, mark({ id: 'n', t: 99999 })).result, addBookmark(full, mark({ id: 'n', t: 99999 })).store.marks.length], ['full', BOOKMARK_CAP]);
  // The id and the time of a removal stay, so that a sync can carry it later.
  const less = removeBookmark(s, 'b2', 3000);
  same('a removal leaves its id and its time', less, { marks: [s.marks[1]], gone: [{ id: 'b2', gone: 3000 }] });
  const kept = putBackBookmark(less, s.marks[0], 4000);
  same('UNDO puts it back in its place, with the time of that', [kept.marks.map((m) => m.id), kept.marks[0].back, kept.gone], [['b2', 'b1'], 4000, []]);
  let many = noBookmarks();
  for (let i = 0; i < BOOKMARK_GONE_CAP + 5; i++) many = removeBookmark(addBookmark(many, mark({ id: `r${i}` })).store, `r${i}`, i);
  same('the removals have a limit, the oldest goes', [many.gone.length, many.gone[0].id], [BOOKMARK_GONE_CAP, `r${BOOKMARK_GONE_CAP + 4}`]);

  const whole = mark({ feedId: 7, itemId: 8, durationSec: 3600.5, image: 'https://cdn.example/a.jpg', showImage: 'https://cdn.example/b.jpg', video, back: 5 });
  const read = readBookmark(JSON.parse(JSON.stringify(whole)));
  check('bookmark: all of it survives the disk', Object.keys(whole).every((k) => JSON.stringify(read[k]) === JSON.stringify(whole[k])));
  same('an address from the disk is a web address', [readBookmark(mark({ enclosureUrl: 'javascript:alert(1)' })), readBookmark(mark({ image: 'javascript:alert(1)' })).image, readBookmark(mark({ video: { file: 'main', url: 'data:x' } })).video], [null, undefined, undefined]);
  same('one without its guids or its time is dropped', [mark({ feedGuid: '' }), mark({ itemGuid: 5 }), mark({ t: null }), mark({ id: undefined }), null, 'x'].map(readBookmark), [null, null, null, null, null, null]);
  same('a broken row does not take the list with it', readBookmarks({ marks: [null, mark()], gone: [null, { id: 'z', gone: 1 }] }), { marks: [readBookmark(mark())], gone: [{ id: 'z', gone: 1 }] });
  same('no list, or not a list', [readBookmarks(null), readBookmarks([]), readBookmarks({ marks: 'x' })], [noBookmarks(), noBookmarks(), noBookmarks()]);
  same('another length is another file', [bookmarkMoved(3600, 3630), bookmarkMoved(3600, 3601), bookmarkMoved(undefined, 3600), bookmarkMoved(3600, null)], [true, false, false, false]);
}

const base = (o = {}) => ({
  feedGuid: 'feed-guid-1', itemGuid: 'item-guid-1', enclosureUrl: 'https://cdn.example/ep.mp3',
  durationSec: 3600, startSec: 120, endSec: 174, title: 'A good bit', visibility: 'public', ownerName: 'Chad',
  snapshot: { episodeTitle: 'Ep 1', showTitle: 'Show', episodeArt: 'https://cdn.example/a.jpg' },
  ...o,
});
const V = (raw) => validateClipDraft(raw, textHoldsSecret);
const probs = (r) => (r.ok ? [] : r.problems);
const has = (r, p) => probs(r).includes(p);

let r = V(base());
check('a valid draft passes', r.ok && r.draft.startSec === 120 && r.draft.endSec === 174);
check('times round to 0.01 s', V(base({ startSec: 1.23456, endSec: 9.87654 })).draft?.startSec === 1.23);
check('missing feed guid', has(V(base({ feedGuid: '' })), 'feed-guid'));
check('missing item guid', has(V(base({ itemGuid: '  ' })), 'item-guid'));
check('enclosure must be http(s)', has(V(base({ enclosureUrl: 'javascript:alert(1)' })), 'enclosure'));
check('plain http enclosure is kept', V(base({ enclosureUrl: 'http://cdn.example/ep.mp3' })).ok);
check('negative start', has(V(base({ startSec: -1 })), 'start'));
check('NaN start', has(V(base({ startSec: Number.NaN })), 'start'));
check('string start', has(V(base({ startSec: '12' })), 'start'));
check('end before start', has(V(base({ endSec: 100 })), 'end'));
check('end equal to start', has(V(base({ endSec: 120 })), 'end'));
check('0.5 s is too short', has(V(base({ startSec: 10, endSec: 10.5 })), 'too-short'));
check('301 s is too long', has(V(base({ startSec: 0, endSec: CLIP_MAX_SEC + 1 })), 'too-long'));
check('300 s is fine', V(base({ startSec: 0, endSec: CLIP_MAX_SEC })).ok);
check('end past duration', has(V(base({ durationSec: 150, startSec: 100, endSec: 160 })), 'past-end'));
check('end 1 s past duration is fine', V(base({ durationSec: 150, startSec: 100, endSec: 151 })).ok);
check('unknown duration: no past-end, cap holds',
  V(base({ durationSec: null, startSec: 5000, endSec: 5120 })).ok
  && has(V(base({ durationSec: 0, startSec: 0, endSec: 400 })), 'too-long'));
check('101-char title', has(V(base({ title: 'x'.repeat(CLIP_TITLE_MAX + 1) })), 'title-long'));
check('100-char title is fine', V(base({ title: 'x'.repeat(CLIP_TITLE_MAX) })).ok);
const nsec = nsecEncode(generateSecretKey());
check('nsec in title refused', has(V(base({ title: 'my key ' + nsec })), 'title-secret'));
check('nsec in name refused', has(V(base({ ownerName: nsec })), 'name-secret'));
check('NWC string in title refused', has(V(base({ title: 'nostr+walletconnect://abc?secret=1' })), 'title-secret'));
// Every clip is public (Chad, 2026-12-12). A request that still asks for link-only (a tab from
// before the change) is refused with a reload line, never quietly published.
check('a link-only request is refused (link-gone)', has(V(base({ visibility: 'link' })), 'link-gone'));
check('any other visibility saves as public', V(base({ visibility: 'private' })).draft?.visibility === 'public');
check('no visibility saves as public', V(base({ visibility: undefined })).draft?.visibility === 'public');
// A title is required since 2026-12-16 (Chad: "for clips in alpha require a title"): empty,
// spaces only, control characters only, zero-width characters only, missing and non-string.
check('empty title is refused (title-empty)', has(V(base({ title: '' })), 'title-empty'));
check('spaces-only title is refused', has(V(base({ title: '   ' })), 'title-empty'));
check('a title of tabs and new lines is refused', has(V(base({ title: '\n\t \r' })), 'title-empty'));
check('a zero-width-only title is refused', has(V(base({ title: '\u200B\u200D\uFEFF' })), 'title-empty'));
check('a missing title is refused', has(V(base({ title: undefined })), 'title-empty'));
check('a non-string title is refused', has(V(base({ title: 42 })), 'title-empty') && has(V(base({ title: ['a'] })), 'title-empty'));
check('a one-character title is fine', V(base({ title: 'a' })).ok);
check('an emoji-only title is fine', V(base({ title: '🔥' })).ok);
check('a title with spaces around is trimmed', V(base({ title: '  hi  ' })).draft?.title === 'hi');
check('title folds to one line', V(base({ title: ' a\nb\t c ' })).draft?.title === 'a b c');
check('no snapshot', has(V(base({ snapshot: null })), 'snapshot'));
check('snapshot needs an episode title', has(V(base({ snapshot: { episodeTitle: '', showTitle: 'S' } })), 'snapshot'));
r = V(base({ snapshot: { episodeTitle: 'E', showTitle: 'S', episodeArt: 'http://x/a.jpg', showArt: 'javascript:x', transcript: 't'.repeat(5000) } }));
check('snapshot art must be https', r.ok && r.draft.snapshot.episodeArt === undefined && r.draft.snapshot.showArt === undefined);
check('snapshot transcript is capped at 2000', r.ok && [...r.draft.snapshot.transcript].length === 2000);
check('feed/item ids kept only as positive integers',
  V(base({ feedId: 123, itemId: -4 })).draft?.feedId === 123 && V(base({ itemId: -4 })).draft?.itemId === undefined);
check('garbage input fails, does not throw', !V(null).ok && !V('x').ok && !V([]).ok);
check('every problem has a line', probs(V({})).every((p) => typeof clipProblemLine(p) === 'string' && clipProblemLine(p).length > 0));

const P = (raw, d = 600) => validateClipPatch(raw, d, textHoldsSecret);
check('patch ok, stored public', P({ startSec: 1, endSec: 20, title: 'x', visibility: 'public', ownerName: '' }).patch?.visibility === 'public');
check('a link-only patch is refused (link-gone)', P({ startSec: 1, endSec: 20, title: 'x', visibility: 'link', ownerName: '' }).problems?.includes('link-gone'));
check('patch past stored duration', P({ startSec: 590, endSec: 610, title: 'x', visibility: 'public' }).problems?.includes('past-end'));
check('patch with an empty title is refused', P({ startSec: 1, endSec: 20, title: '', visibility: 'public' }).problems?.includes('title-empty'));
check('patch with a spaces-only title is refused', P({ startSec: 1, endSec: 20, title: '  ', visibility: 'public' }).problems?.includes('title-empty'));
check('patch nsec title', P({ startSec: 1, endSec: 2, title: nsec, visibility: 'public' }).problems?.includes('title-secret'));

// "Hide my name" (Chad, 2026-12-17): only a literal true hides on a new draft; a patch that
// says nothing KEEPS the stored value (undefined -> SQL coalesce), never a default false.
check('draft hideName true is kept', V(base({ hideName: true })).draft?.hideName === true);
check('draft with no hideName has none', V(base()).draft?.hideName === undefined);
check('draft hideName "true" (a string) does not hide', V(base({ hideName: 'true' })).draft?.hideName === undefined);
check('draft hideName 1 does not hide', V(base({ hideName: 1 })).draft?.hideName === undefined);
const pp = { startSec: 1, endSec: 20, title: 'x', visibility: 'public', ownerName: 'Chad' };
check('patch with no hideName leaves it out (keeps the stored value)', P(pp).patch && !('hideName' in P(pp).patch));
check('patch hideName true and false come through', P({ ...pp, hideName: true }).patch?.hideName === true && P({ ...pp, hideName: false }).patch?.hideName === false);
check('patch hideName "false" (a string) is ignored', P({ ...pp, hideName: 'false' }).patch && !('hideName' in P({ ...pp, hideName: 'false' }).patch));
// publicClip: a hidden clip loses the key AND the name AND the flag; a shown clip only the flag.
const KEY = 'a'.repeat(64);
const stored = { ...V(base()).draft, id: 'abcdefghij', ownerPubkey: KEY, ownerName: 'Chad', createdAt: 'x', updatedAt: 'x' };
const hidden = publicClip({ ...stored, hideName: true });
check('publicClip: hidden -> no key, no name, no flag', hidden.ownerPubkey === '' && hidden.ownerName === '' && !('hideName' in hidden));
check('publicClip: hidden JSON names neither the key nor the name', !JSON.stringify(hidden).includes(KEY) && !JSON.stringify(hidden).includes('Chad'));
const shown = publicClip({ ...stored, hideName: false });
check('publicClip: shown -> key and name kept, flag dropped', shown.ownerPubkey === KEY && shown.ownerName === 'Chad' && !('hideName' in shown));
check('publicClip: the rest of the clip is unchanged', hidden.title === stored.title && hidden.startSec === stored.startSec && hidden.id === stored.id);

check('clipTimeProblems: valid', clipTimeProblems(0, 30, null).length === 0);
// A hostile 1e9 overflows numeric(10,2) and answered 500; the cap answers 400 (PR #892 review).
check('a start past CLIP_TIME_MAX_SEC is refused', clipTimeProblems(1e9, 1e9 + 30, null).includes('start'));
check('an end past CLIP_TIME_MAX_SEC is refused', clipTimeProblems(9_999_990, 1e9, null).includes('end'));
check('a huge duration reads as unknown', (() => { const r = V(base({ durationSec: 1e12 })); return r.ok && r.draft.durationSec === null; })());
check('the server-only episode problem has a line', /Podcast Index/.test(clipProblemLine('episode')));
check('label 0:54', clipTimeLabel(54) === '0:54');
check('label 12:04', clipTimeLabel(724) === '12:04');
check('label 1:02:03', clipTimeLabel(3723) === '1:02:03');
check('label floors and clamps', clipTimeLabel(59.9) === '0:59' && clipTimeLabel(-5) === '0:00');
// A typed time. The app's own label must read back as the same second.
for (const [typed, sec] of [['5:45', 345], ['1:02:03', 3723], ['0:05', 5], ['5:5', 305], ['75:30', 4530], ['0', 0], ['0:00:59', 59],
  ['', null], ['abc', null], ['5:75', null], ['1:75:00', null], [':45', null], ['5:', null], ['-5', null], ['5.45', null], ['1:2:3:4', null], ['5:045', null], ['1e3', null], ['99999999', null], ['9999:59:59', null]]) {
  check(`typed "${typed}" is ${sec}`, parseClipTime(typed) === sec);
}
// Digits alone, as on a microwave: the last two are the seconds.
for (const [typed, same] of [['200', '2:00'], ['545', '5:45'], ['1234', '12:34'], ['14512', '1:45:12'], ['123456', '12:34:56'], ['7530', '75:30'], ['0545', '5:45'], ['005', '0:05'],
  ['5', '0:05'], ['45', '0:45'], ['90', '1:30'], ['99', '1:39'], ['275', null], ['1260', null], ['17512', null], ['14575', null]]) {
  check(`typed "${typed}" is ${same}`, parseClipTime(typed) === (same && parseClipTime(same)) && (!same || parseClipTime(same) !== null));
}
check('every label reads back', [0, 59, 60, 3599, 3600, 35999, 86400].every((x) => parseClipTime(clipTimeLabel(x)) === x));
check('display title', clipDisplayTitle({ title: 'T', snapshot: { episodeTitle: 'E' } }) === 'T'
  && clipDisplayTitle({ title: '', snapshot: { episodeTitle: 'E' } }) === '(Clip) E'
  // A row saved before titles were required keeps its title; a zero-width one shows the fallback.
  && clipDisplayTitle({ title: '\u200B', snapshot: { episodeTitle: 'E' } }) === '(Clip) E');
check('foldLine', foldLine(' a \u0007 b ') === 'a b' && foldLine(5) === '');

const id = clipIdFrom(new Uint8Array(32).map((_, i) => i * 7));
check('id from bytes matches the id rule', typeof id === 'string' && CLIP_ID_RE.test(id));
check('id skips bytes >= 252', clipIdFrom(new Uint8Array([252, 253, 254, 255, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9])) === '0123456789');
check('too few usable bytes gives null', clipIdFrom(new Uint8Array([255, 255, 1])) === null);
check('id rule refuses upper case and length', !CLIP_ID_RE.test('ABCDEFGHIJ') && !CLIP_ID_RE.test('abc'));

// cuesOfRange: the clip page's lines are the cues that OVERLAP the clip, whole.
const words = (cs) => cs.map((c) => c.text.trim()).join(' ');
const cues = [
  { startTime: 0, endTime: 4, text: 'one' },
  { startTime: 4, text: ' two  words ' },      // no end: runs to the next start (9)
  { startTime: 9, endTime: 12, text: 'three' },
  { startTime: 20, text: 'four' },              // last, no end: 5 s
];
check('cueEnd: own end, next start, else +5', cueEnd(cues, 0) === 4 && cueEnd(cues, 1) === 9 && cueEnd(cues, 3) === 25);
check('range takes overlapping cues in order', words(cuesOfRange(cues, 5, 10)) === 'two  words three');
check('a cue that began before the clip is in', words(cuesOfRange(cues, 8, 8.5)) === 'two  words');
check('a cue ending exactly at start is out', words(cuesOfRange(cues, 4, 5)) === 'two  words');
check('a cue starting exactly at the end is out', words(cuesOfRange(cues, 12, 20)) === '');
check('no cues gives none', cuesOfRange(null, 0, 10).length === 0 && cuesOfRange([], 0, 10).length === 0);
check('the cue objects come back as they are (speaker, times)', cuesOfRange([{ startTime: 0, endTime: 9, text: 'a', speaker: 'S' }], 0, 5)[0].speaker === 'S');
// Never capped, never cut mid-word (a 186 s clip ran past 2,000 characters and ended "as it t").
check('NOT capped: a 5,000-character range comes back whole', words(cuesOfRange([{ startTime: 0, endTime: 9, text: 'x'.repeat(5000) }], 0, 5)).length === 5000);

// clipSpoken: the same lines for a video, one at a time, in seconds of the clip.
{
  const said = (...a) => JSON.stringify(clipSpoken(...a).map((l) => [l.from, l.said, l.to, l.text.trim()]));
  check('spoken: a short pause keeps the line, a long one does not', said(cues, 2, 30) === '[[-2,2,2,"one"],[2,7,7,"two  words"],[7,10,10,"three"],[18,23,23,"four"]]');
  check('...and a pause under 3 s stays on the line before', said([{ startTime: 0, endTime: 2, text: 'a' }, { startTime: 4, endTime: 5, text: 'b' }], 0, 6) === '[[0,2,4,"a"],[4,5,6,"b"]]');
  check('...two that overlap come one after the other', said([{ startTime: 3, endTime: 6, text: 'b' }, { startTime: 0, endTime: 5, text: 'a' }], 0, 6) === '[[0,3,3,"a"],[3,6,6,"b"]]');
  check('...a file with no times gives none', clipSpoken([{ startTime: 0, text: 'the whole talk' }], 0, 60).length === 0 && clipSpoken(null, 0, 60).length === 0);
  const many = Array.from({ length: 200_000 }, (_, i) => ({ startTime: 10, endTime: 20, text: 'x'.repeat(i ? 1 : 5000) }));
  const at = Date.now();
  const capped = clipSpoken(many, 0, 60);
  check('...a hostile one is cut, and quickly', capped.length === 1000 && capped[0].text.length === 2000 && Date.now() - at < 500);
}

// The colours of the bands (lib/clip-video/colors.ts): whatever is in the picture, all words are readable.
{
  const px = (...blocks) => blocks.flatMap(([n, r, g, b]) => Array.from({ length: n }, () => [r, g, b, 255]).flat());
  const low = (p) => Math.min(...['title', 'text', 'words', 'soon'].map((k) => contrast(p[k], p.band)));
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  let worst = 99, line = 99;
  for (let i = 0; i < 4000; i += 1) {
    const some = () => px(...Array.from({ length: 1 + rnd(5) }, () => [1 + rnd(60), rnd(256), rnd(256), rnd(256)]));
    const p = paletteOf(rnd(9) ? some() : [], rnd(4) ? some() : []);
    worst = Math.min(worst, low(p));
    line = Math.min(line, contrast(p.title, p.rest));
  }
  check(`4,000 pictures: every word has 4.5 to 1 or more (${worst.toFixed(2)})`, worst >= 4.5);
  check(`...and the played part of the line stands out (${line.toFixed(2)})`, line >= 1.8);
  const grey = px([90, 40, 40, 40], [10, 200, 200, 200]);
  check('nothing useful in the clip or the cover: nearly black and yellow', paletteOf(grey, grey) === PLAIN && paletteOf([], []) === PLAIN && low(PLAIN) >= 4.5);
  const dark = paletteOf(px([80, 14, 10, 40], [12, 120, 20, 200], [8, 132, 230, 60]), []);
  check('a dark clip: a dark band, and its bright green is the accent', contrast(dark.band, [0, 0, 0]) < 1.3 && dark.title[1] > dark.title[0] && dark.title[1] > dark.title[2]);
  const room = paletteOf(px([80, 240, 228, 208], [15, 60, 110, 165], [5, 90, 60, 40]), []);
  check('a bright clip: a calm light band, not near white, with dark words', contrast(room.band, [0, 0, 0]) > 8 && Math.max(...room.band) < 235 && contrast(room.words, [255, 255, 255]) > 12);
  const cover = px([10, 220, 30, 30]);
  const p = paletteOf(px([90, 210, 210, 210], [10, 90, 90, 90]), cover);
  check('a grey clip: a grey band, and the accent is the cover\'s', new Set(p.band).size === 1 && p.title[0] > p.title[1] * 2);
  const box = Array.from({ length: 8 * 8 }, (_, i) => (i < 16 || i >= 48 || i % 8 === 0 ? [3, 3, 3, 255] : [200, 180, 160, 255])).flat();
  check('black edges do not count', insideEdges(box, 8, 8).length === 7 * 4 * 4 && insideEdges(Array(256).fill(0), 8, 8).length === 0);
}

// What stands where on a frame (lib/clip-video/looks.ts), with a canvas that writes down each call.
{
  const canvas = () => {
    const calls = [];
    const size = () => Number(/(\d+)px/.exec(ctx.font)[1]);
    const ctx = {
      font: '10px x', textAlign: 'left', fillStyle: '',
      measureText: (s) => ({ width: [...s].length * size() * 0.55 }),
      fillText: (s, x, y) => { const w = [...s].length * size() * 0.55; calls.push({ do: 'text', s, x: ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' ? x - w : x, y, w, h: size(), color: ctx.fillStyle }); },
      drawImage: (image, sx, sy, sw, sh, x, y, w, h) => calls.push({ do: 'image', image, x, y, w, h }),
      fillRect: (x, y, w, h) => calls.push({ do: 'rect', x, y, w, h, color: ctx.fillStyle }),
      roundRect: (x, y, w, h) => calls.push({ do: 'round', x, y, w, h }),
      createLinearGradient: (x0, y0, x1, y1) => { const stops = []; calls.push({ do: 'fade', y0, y1, stops }); return { addColorStop: (at, c) => stops.push([at, Number(/([\d.]+)\)$/.exec(c)[1])]) }; },
      save() {}, restore() {}, beginPath() {}, clip() {}, fill() {}, getContext: () => ctx,
    };
    return { ctx, calls };
  };
  const long = 'The one where the guests talk about feeds, wallets and value for value until the host falls asleep on'.slice(0, 100);
  const titles = ['Hi', 'Let’s go bowling', long, 'W'.repeat(100), `${long} ${long}`];
  const spoken = [{ from: 0, said: 8, to: 9, text: `${long}, and so on. ${long}, and so on.` }];
  const peaks = Array.from({ length: 120 }, (_, i) => (i % 7) / 6);
  const draw = (id, title, w, h, t, more = {}) => {
    const { ctx, calls } = canvas();
    drawLook(ctx, { getContext: () => ctx }, LOOKS.find((l) => l.id === id), { picture: { image: 'picture', w, h }, words: { title, show: 'Bowl After Bowl', episode: title, site: 'boostmebuddy.com', displayFont: 'x' }, t, length: 10, peaks, colors: PLAIN, ...more });
    return calls;
  };
  const over = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
  // The show and the whole title of the episode are the heading, and the clip's name is smaller, under them, with a mark
  // (Chad, 2026-12-31: "The clip name here makes it look like it's the show/epiosde title", "Also the full show title should
  // be shown"). Real names of that day, the longest of each show.
  const REAL = [
    ['Bowl After Bowl', 'Episode 468 ★ Want to Buy the Bite', 'Episode 364 ★ Bowls With Buds ★ Jon Breaks Bad News & SirSeatSitter'],
    ['Homegrown Hits', 'Homegrown Hits - Episode 112 HITSGIVING 2025'],
    ['Lightning Thrashes', 'Lightning Thrashes 24hr Pre-recorded Livestream'],
    ['Behind the SchƎmƎs', 'S02E25: We Will Announce An Official Carcass Picking If It’s Going To Happen', "S02E22: This Is A Kid’s Show If You're A Bad Parent (Or A Great Parent)"],
    ['LINUX Unplugged', '646: The Great Holiday Homelab Special 🎄'],
    ['The Joe Rogan Experience', 'JRE MMA Show #192 - John Danaher & Gordon Ryan'],
    ['Huberman Lab', 'Dr. Andy Galpin_ Optimize Your Training Program for Fitness & Longevity _ Huberman Lab Guest Series', 'Optimize & Control Your Brain Chemistry to Improve Health & Performance _ Huberman Lab Podcast #80', 'Dr. Andy Galpin_ How to Assess & Improve All Aspects of Your Fitness _ Huberman Lab Guest Series'],
    ['What Bitcoin Did', 'The Coldcard Disaster: Everything You Need to Know | Lloyd Fournier & Nick Farrow', 'The AI Bubble Is About to Force the Biggest Money Print Yet | Lawrence Lepard'],
    ['The History of Punk Rock Podcast: Bands, Scenes, Hardcore, DIY Culture, Record Labels, Clubs, and Punk Music History', 'Minor Threat’s Breakup at the Peak – How a Tiny Band’s End Defined Washington, D.C. Hardcore', "Fresh Fruit for Rotting Vegetables: Dead Kennedys' Satirical Assault on Reagan‑Era America"],
    ['Citadel Dispatch', 'CD202: EUGENE JARECKI - ASSANGE AND WIKILEAKS - THE SIX BILLION DOLLAR MAN FILM', 'CD204: ANJAN SUNDARAM - INDEPENDENT JOURNALISM - STRINGER FOUNDATION UPDATE'],
    ['No AIgenda: an AI tribute to the No Agenda Show', 'Fake Company Doing Fake Company'],
    ['Sovereign Feeds Tutorials', 'Mike Neumann Builds a Feed from Scratch using Sovereign Feeds'],
    ['Worship 2.0 Podcast - Spirit-Filled...Spirit Led...Spirit-anointed', "What Did You Say Was the Baby's Name?"],
  ].flatMap(([show, ...episodes]) => episodes.map((episode) => ({ show, episode })));
  const NAMED = ['square', 'vertical', 'sound', 'sound-tall'];
  /** The lines of the names, top to bottom, and the mark. */
  const namesOn = (id, words, cover = { image: 'cover', w: 640, h: 640 }, [w, h] = [1920, 1080]) => {
    const calls = draw(id, '', w, h, 1, { cover, words: { title: '', show: '', episode: '', site: 'boostmebuddy.com', displayFont: 'x', ...words } });
    const texts = calls.filter((c) => c.do === 'text' && c.s !== 'boostmebuddy.com');
    return { mark: texts.filter((c) => c.s === 'CLIP'), lines: texts.filter((c) => c.s !== 'CLIP') };
  };
  const faults = [];
  for (const id of NAMED) for (const cover of [null, { image: 'cover', w: 640, h: 640 }]) for (const shape of [[1920, 1080], [608, 1080]]) for (const real of REAL) for (const title of ['', 'What the woot!!', long]) {
    const { mark, lines } = namesOn(id, { ...real, title }, cover, shape);
    const where = `${id} ${shape} ${cover ? 'cover' : 'no cover'} "${real.episode.slice(0, 20)}" "${title.slice(0, 9)}"`;
    const said = lines.map((c) => c.s).join(' ');
    if (!said.startsWith(`${real.show} ${real.episode}`)) faults.push(`${where}: the heading is not whole: ${said}`);
    if (mark.length !== (title ? 1 : 0)) faults.push(`${where}: ${mark.length} marks`);
    if (title.length < 20 && said !== `${real.show} ${real.episode} ${title}`.trim()) faults.push(`${where}: a short name of a clip is cut: ${said}`);
    if (title && lines.at(-1).h > Math.min(...lines.map((c) => c.h))) faults.push(`${where}: the clip's name is larger than the heading`);
    for (const [i, c] of lines.slice(1).entries()) if (c.y < lines[i].y + lines[i].h) faults.push(`${where}: "${c.s}" on "${lines[i].s}"`);
  }
  check(`the names of ${REAL.length} real episodes: show and episode whole, the clip's name under them, not larger, and marked (${faults.length})`, REAL.length >= 20 && !faults.length);
  for (const b of faults.slice(0, 5)) console.error('      ' + b);
  check('...no name of its own: no mark; no episode: no hole', NAMED.every((id) => {
    const one = namesOn(id, { show: 'Bowl After Bowl' });
    const two = namesOn(id, { show: 'Bowl After Bowl', title: 'Hi' });
    return !one.mark.length && one.lines.length === 1 && two.mark.length === 1 && two.lines.length === 2 && two.lines[1].y - two.lines[0].y < 80;
  }));
  const words150 = `${long} ${long}`.slice(0, 150);
  check("...150 characters of an episode are whole beside a clip's name of 100", NAMED.every((id) => [[1920, 1080], [608, 1080]].every((shape) => namesOn(id, { show: 'Bowl After Bowl', episode: words150, title: long }, undefined, shape).lines.map((c) => c.s).join(' ').startsWith(`Bowl After Bowl ${words150}`))));
  const PLAIN_TITLE = `rgb(${PLAIN.title.join(', ')})`;
  const LAST = { square: 1080, sound: 1080, vertical: 1520, 'sound-tall': 1520 };
  const bad = [];
  for (const id of ['square', 'vertical']) for (const [w, h] of [[1920, 1080], [960, 720], [720, 720], [608, 1080], [1920, 816]]) for (const title of titles) for (const cover of [null, { image: 'cover', w: 640, h: 640 }]) for (const t of [0, 3, 7, 9.5]) {
    const calls = draw(id, title, w, h, t, { cover, spoken });
    const picture = calls.find((c) => c.image === 'picture');
    const art = calls.find((c) => c.image === 'cover');
    const texts = calls.filter((c) => c.do === 'text' && c.color !== PLAIN.words);
    const where = `${id} ${w}x${h} "${title.slice(0, 9)}" t${t}`;
    if (Math.abs(picture.w / picture.h - w / h) > 0.01) bad.push(`${where}: the picture is cut`);
    for (const c of calls.slice(calls.indexOf(picture) + 1)) if (['text', 'round', 'rect', 'image'].includes(c.do) && c.w > 0 && over(c, picture)) bad.push(`${where}: ${c.do} ${c.s ?? ''} on the picture`);
    for (const c of calls) if (c.do === 'text' && (c.x < 0 || c.x + c.w > 1081 || c.y + c.h > LAST[id] || c.y < (id === 'vertical' ? 200 : 0))) bad.push(`${where}: "${c.s}" is out at ${c.x},${c.y}`);
    if (art && texts.some((c) => over(c, art))) bad.push(`${where}: words on the cover`);
    // The site's name: once, small, in the bottom right corner, clear of the words and of a phone app's buttons.
    const names = calls.filter((c) => /boostmebuddy/.test(c.s));
    const [n] = names;
    if (names.length !== 1 || n.s !== 'boostmebuddy.com' || n.h > 40 || n.x < 540 || n.x + n.w > (id === 'vertical' ? 960 : 1050) || LAST[id] - n.y > 80) bad.push(`${where}: the name is not one small one in the corner`);
    else if (calls.some((c) => c.do === 'text' && c !== n && over(c, n))) bad.push(`${where}: words on the name`);
    if (n?.color !== PLAIN_TITLE) bad.push(`${where}: the name has another colour than the title`);
    if (t > 9 && calls.some((c) => c.do === 'text' && c !== n && c.y > picture.y + picture.h)) bad.push(`${where}: words where nothing is said`);
  }
  const lines = (t) => draw('square', 'x', 1920, 1080, t, { spoken }).filter((c) => c.do === 'text' && c.y > 860 && c.s !== 'boostmebuddy.com' && c.h > 40);
  const shown = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap((t) => lines(t).map((c) => c.s)));
  check(`the bands: the whole picture, nothing on it, all words in their room (${bad.length})`, !bad.length);
  for (const b of bad.slice(0, 5)) console.error('      ' + b);
  check('...a long line of a transcript comes whole, two lines at a time', spoken[0].text.split(' ').every((word) => [...shown].some((l) => l.includes(word))) && [0, 4, 8].every((t) => new Set(lines(t).map((c) => c.y)).size <= 2));

  const wrong = [];
  for (const id of ['sound', 'sound-tall']) for (const [w, h] of [[640, 640], [640, 360], [360, 640], [80, 80]]) for (const title of titles) {
    const calls = draw(id, title, w, h, 5);
    const bars = calls.filter((c) => c.do === 'round' && c.w === 13);
    const texts = calls.filter((c) => c.do === 'text');
    const top = Math.min(...bars.map((c) => c.y));
    const under = Math.max(...bars.map((c) => c.y + c.h));
    const art = calls.filter((c) => c.image === 'picture').at(-1);
    const where = `${id} ${w}x${h} "${title.slice(0, 9)}"`;
    if (art.x !== 0 || art.w !== 1080 || Math.abs(art.w / art.h - w / h) > 0.01) wrong.push(`${where}: the cover is not as wide as the frame`);
    if (Math.min(...bars.map((c) => c.x)) > 0 || Math.max(...bars.map((c) => c.x + c.w)) < 1080) wrong.push(`${where}: the waveform does not reach both sides`);
    for (const c of texts) if ((c.y < top && c.y + c.h > top) || (c.y > top && c.y < under) || c.x < 0 || c.x + c.w > 1080 || c.y + c.h > LAST[id] || c.y < 200) wrong.push(`${where}: "${c.s}" at ${c.y}, waveform ${top} to ${under}`);
    // On a white cover: the dark part under the first line of the title.
    const fade = calls.find((c) => c.do === 'fade');
    const first = (Math.min(...texts.map((c) => c.y)) - fade.y0) / (fade.y1 - fade.y0);
    const i = fade.stops.findIndex(([at]) => at >= first - 1e-9);
    const [a, b] = [fade.stops[i - 1], fade.stops[i]];
    const dark = a[1] + ((first - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
    if (contrast([245, 241, 232], [255, 255, 255].map((v) => v * (1 - dark) + 8 * dark)) < 4.5) wrong.push(`${where}: the title cannot be read on white`);
  }
  // 30 pictures a second: whole pixels, and the same step from each to the next (5.33 px made ragged bars).
  const places = [150, 151, 152, 153].map((i) => draw('sound', 'Hi', 640, 640, i / 30).filter((c) => c.do === 'round' && c.w === 13));
  const uneven = places.flat().filter((c) => [c.x, c.y, c.w, c.h].some((v) => !Number.isInteger(v)));
  check(`...each bar on whole pixels of the file (${uneven.length})`, !uneven.length, JSON.stringify(uneven[0]));
  check('...and 8 of them further in each picture', places.slice(1).every((now, i) => places[i].some((c) => c.x - now[5].x === 8 && c.h === now[5].h)));
  check(`a sound clip: the cover over the width, the words over the waveform, readable on white (${wrong.length})`, !wrong.length);
  for (const b of wrong.slice(0, 5)) console.error('      ' + b);
}

// The size of a clip's video, and the copy of the cover that is drawn into it.
{
  check('two minutes: 12 MB with the picture, 10 MB with the cover and the sound (13 at most)', clipFileMb(120, true) === 12 && clipFileMb(120, false) === 10, `${clipFileMb(120, true)} ${clipFileMb(120, false)}`);
  const [e, s] = ['https://a.example/e.jpg', 'https://a.example/s.jpg'];
  const asked = (snapshot, large) => clipCoverUrls(snapshot, large).map((u) => (u.startsWith('/api/art') ? `${/w=(\d+)/.exec(u)[1]} ${/([es])\.jpg/.exec(u)[1]}` : u));
  const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  same('a sound look: the cover of 1024, then the one of 640, then the show and the originals', asked({ episodeArt: e, showArt: s }, true), ['1024 e', '640 e', '1024 s', e, s]);
  same('...with the show\'s cover only', asked({ showArt: s }, true), ['1024 s', '640 s', s]);
  same('...an address that has no copy is asked once', asked({ showArt: 'data:image/png,x' }, true), ['data:image/png,x']);
  same('...no cover at all: nothing is asked', asked({}, true), []);
  same('a look with the picture: 640, as the page shows it', asked({ episodeArt: e, showArt: s }, false), ['640 e', '640 s', e, s]);
}

// The "Clipped by" credit: the key's own profile wins over the typed name, a typed name alone
// is NOT verified, and a profile with no name falls back to the typed one.
{
  const mc = (p, n) => JSON.stringify(makerCredit(p, n));
  check('credit: profile name is verified', mc({ name: 'alice' }, '') === '{"name":"alice","verified":true}');
  check('credit: display_name beats name', mc({ name: 'a', display_name: 'Alice A' }, '') === '{"name":"Alice A","verified":true}');
  check('credit: the profile wins over a typed name (no "Chad" over a stranger\'s key)', mc({ name: 'bob' }, 'Chad') === '{"name":"bob","verified":true}');
  check('credit: a typed name alone is not verified', mc(null, ' Chad ') === '{"name":"Chad","verified":false}');
  check('credit: a profile with only spaces falls back to the typed name', mc({ name: '  ' }, 'Reed') === '{"name":"Reed","verified":false}');
  check('credit: neither gives no credit', makerCredit(undefined, '') === null);
  check('credit: a long profile name is cut', makerCredit({ name: 'x'.repeat(200) }, '').name.length === 80);
  check('credit: a non-string name is ignored', mc({ name: 42 }, '') === 'null');
}

// ⚡ ZAP on the clip page (docs/money-boosts.md, "A clip maker's ZAP"): only beside a VERIFIED
// credit whose kind:0 names a Lightning address, and never on the viewer's own clip.
{
  const OWNER = 'a'.repeat(64);
  const z = (o = {}) => clipZapShown({
    ownerPubkey: OWNER, ownerName: '', profile: { name: 'alice', lud16: 'alice@example.com' },
    viewerPubkey: 'b'.repeat(64), guestPubkey: 'c'.repeat(64), guestKnown: true, ...o,
  });
  check('zap: a named kind:0 with a lud16 shows ZAP', z() === true);
  check('zap: a lud06 is enough', z({ profile: { name: 'alice', lud06: 'LNURL1DP68GURN8GHJ7' } }) === true);
  check('zap: signed out (no viewer key) still shows it (the press opens sign-in)', z({ viewerPubkey: null }) === true);
  check('zap: a typed name alone gets none (no kind:0)', z({ profile: null, ownerName: 'Chad' }) === false);
  check('zap: a kind:0 with no address gets none', z({ profile: { name: 'alice' } }) === false);
  check('zap: an address of spaces is no address', z({ profile: { name: 'alice', lud16: '  ' } }) === false);
  check('zap: a non-string address is no address', z({ profile: { name: 'alice', lud16: 42 } }) === false);
  check('zap: a kind:0 with an address but no name gets none (the credit is the typed name)', z({ profile: { lud16: 'x@example.com' }, ownerName: 'Chad' }) === false);
  check('zap: none on the viewer\'s own clip (account)', z({ viewerPubkey: OWNER }) === false);
  check('zap: none on the clip this browser\'s guest key made', z({ guestPubkey: OWNER }) === false);
  check('zap: none while the guest key is still read', z({ guestKnown: false }) === false);
  check('zap: none for an owner that is not a 64-hex key', z({ ownerPubkey: 'A'.repeat(64) }) === false && z({ ownerPubkey: 'a'.repeat(63) }) === false);
}

// ── The public feed of every clip (/feeds/clips.xml) ─────────────────────────
// Read back with the app's OWN feed readers, so a tag another app cannot read fails here.
{
  const OWNER = 'a'.repeat(64);
  const npubOf = (k) => `npub-of-${k.slice(0, 4)}`;
  const stored = (o = {}) => ({
    ...base(), id: 'abcdefghij', ownerPubkey: OWNER, ownerName: 'Chad',
    createdAt: '2026-12-19T10:00:00.000Z', updatedAt: '2026-12-19T11:00:00.000Z',
    snapshot: { episodeTitle: 'Ep 1', showTitle: 'Show', episodeArt: 'https://cdn.example/a.jpg', feedUrl: 'https://show.example/rss' }, ...o,
  });
  const opts = {
    feedUrl: 'https://site.example/feeds/clips.xml', pageUrl: 'https://site.example/clips', podcastGuid: 'guid-1',
    imageUrl: 'https://site.example/i.png', siteName: 'Site', generator: 'Site (https://site.example)',
    docs: 'https://site.example/llms.txt', builtAt: new Date('2026-12-19T12:00:00Z'), clipUrl: (id) => `https://site.example/clip/${id}`,
  };
  const feed = (...clips) => buildClipsFeedXml(clips.map((c) => clipFeedEntry(publicClip(c), npubOf)), opts);
  const items = (xml) => findBlocks(xml, 'item');

  const one = feed(stored());
  const item = one.slice(one.indexOf('<item>'), one.indexOf('</item>'));
  check('feed: one item per clip', items(one).length === 1 && items(feed(stored(), stored({ id: 'klmnopqrst' }))).length === 2);
  check('feed: the item names the episode by its own two guids', /<podcast:remoteItem feedGuid="feed-guid-1" itemGuid="item-guid-1" feedUrl="https:\/\/show\.example\/rss" title="Ep 1"\/>/.test(item));
  check('feed: start and LENGTH, not start and end', item.includes('<podcast:soundbite startTime="120" duration="54">A good bit</podcast:soundbite>'));
  check('feed: a length of cents has no float tail', clipFeedEntry(stored({ startSec: 0.1, endSec: 30.3 }), npubOf).durationSec === 30.2);
  check('feed: the audio is the episode file at the range', item.includes('<enclosure url="https://cdn.example/ep.mp3#t=120,174" length="0" type="audio/mpeg"/>'));
  check('feed: an enclosure that has a fragment keeps one only', clipAudioUrl(stored({ enclosureUrl: 'https://cdn.example/ep.mp3#x' })) === 'https://cdn.example/ep.mp3#t=120,174');
  check('feed: the type follows the file, past a query', clipFeedEntry(stored({ enclosureUrl: 'https://cdn.example/ep.M4A?x=1.mp3' }), npubOf).audioType === 'audio/mp4');
  check('feed: the words name show, episode, times and maker',
    item.includes('<description>From &quot;Ep 1&quot;, Show, 2:00 to 2:54. Clipped by Chad.</description>'));
  check('feed: the maker has a name and a key', item.includes('<itunes:author>Chad</itunes:author>') && item.includes('<podcast:txt purpose="npub">npub-of-aaaa</podcast:txt>'));
  check('feed: the show\'s own feed is the item\'s <source>', item.includes('<source url="https://show.example/rss">Show</source>'));
  check('feed: link and guid are the clip\'s page', item.includes('<link>https://site.example/clip/abcdefghij</link>') && item.includes('<guid isPermaLink="true">https://site.example/clip/abcdefghij</guid>'));

  const hidden = feed(stored({ hideName: true, ownerName: 'SecretName' }));
  check('feed: a "hide my name" clip has no name and no key anywhere', items(hidden).length === 1
    && !/SecretName|npub-of|Clipped by/.test(hidden) && !hidden.slice(hidden.indexOf('<item>')).includes('itunes:author'));
  check('feed: it names NO payee', !/podcast:value|lud16|valueRecipient/i.test(one + hidden));

  const evil = feed(stored({
    title: ']]></title><podcast:value/>&"\u0000\uD800', ownerName: '</itunes:author><item>',
    itemGuid: '" feedGuid="other', snapshot: { episodeTitle: '<b>"x"</b>', showTitle: "a'b&c", feedUrl: 'https://s.example/?a=1&b="2"' },
  }));
  check('feed: hostile text makes no tag, no attribute and no forbidden character', items(evil).length === 1
    && !/<podcast:value|<b>|\u0000|\uD800/.test(evil) && (evil.match(/<item>/g) ?? []).length === 1);
  const remote = /<podcast:remoteItem [^>]*>/.exec(evil)?.[0] ?? '';
  check('feed: ...and the guid reads back as it was stored', decodeXmlText(readAttr(remote, 'itemGuid') ?? '') === '" feedGuid="other'
    && readAttr(remote, 'feedGuid') === 'feed-guid-1');

  // RSS apps decode <description> once and then read it as HTML, this app too (`looksEscapedHtml`,
  // lib/pi.ts), so the XML escape alone left a typed name live there: a link, and an open comment
  // that hid the text after it (PR #971 security review).
  for (const ownerName of ['Chad <a href="https://x.example">free sats</a><!--', 'Chad &lt;a href="https://x.example"&gt;sats&lt;/a&gt;&lt;!--', 'Chad &amp;lt;!--', 'Chad &#60;!--', 'Chad &#x3c!--', 'Chad &LT!--', 'Chad &\uFFFElt;!--', 'Chad &\uFFFF#60;!--', 'Chad &\uD800lt;!--']) {
    const xml = feed(stored({ ownerName, title: ownerName, snapshot: { episodeTitle: `Ep ${ownerName}`, showTitle: ownerName } }));
    const it = xml.slice(xml.indexOf('<item>'));
    const text = (name) => decodeXmlText(new RegExp(`<${name}>([^]*?)</${name}>`).exec(it)?.[1] ?? '');
    const live = (t) => /</.test(t) || /</.test(decodeXmlText(t)) || /&(?:lt|gt|amp|#)/i.test(t);
    check(`feed: a name is never live HTML for a reader that decodes it: ${ownerName}`, !live(text('description')) && !live(text('title'))
      && !live(text('itunes:author')) && text('description').endsWith('.') && text('description').includes(' Clipped by Chad'), text('description'));
  }
  check('feed: no name turns the text after it backwards', !/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(feed(stored({ ownerName: 'Chad\u202E', title: 'a\u2067b' }))));
  check('feed: an emoji in a name stays whole', feed(stored({ ownerName: 'Chad ⚡🎙' })).includes('<itunes:author>Chad ⚡🎙</itunes:author>'));
  check('feed: an ordinary & stays as typed', feed(stored({ ownerName: 'R&B & Co' })).includes('Clipped by R&amp;B &amp; Co.<'));

  const old = feed(stored({ title: '', ownerName: '', snapshot: { episodeTitle: 'Ep 1', showTitle: '' } }));
  check('feed: an old row with no title, name, show or feed address still lists', old.includes('<title>(Clip) Ep 1</title>')
    && old.includes('<description>From &quot;Ep 1&quot;, 2:00 to 2:54.</description>') && !old.includes('<source') && !old.includes('feedUrl='));
  check('feed: no clip at all is a feed with no item and no Invalid Date', items(feed()).length === 0 && !/Invalid|NaN|undefined/.test(feed() + one + old + evil));
  const big = { ...stored(), snapshot: { ...stored().snapshot, feedUrl: `https://s.example/${'a'.repeat(2000)}` } };
  const many = feed(...Array.from({ length: 2000 }, () => big));
  const kept = (many.match(/<item>/g) ?? []).length;
  check('feed: it stops under the answer limit and stays whole', Buffer.byteLength(many) < CLIPS_FEED_MAX_BYTES + 10_000
    && kept > 500 && kept < 2000 && many.trimEnd().endsWith('</rss>'));
}
{
  const snap = (feedUrl) => validateClipDraft(base({ snapshot: { episodeTitle: 'Ep', showTitle: 'S', feedUrl } }), textHoldsSecret);
  check('the snapshot keeps the show\'s feed address', snap('https://show.example/rss').draft?.snapshot.feedUrl === 'https://show.example/rss');
  check('...and drops one that is not http(s)', snap('javascript:alert(1)').ok && snap('javascript:alert(1)').draft.snapshot.feedUrl === undefined);
}

// ── Video clips (docs/feeds.md, "Video clips") ───────────────────────────────
{
  const MP4 = 'https://cdn.example/ep.mp4', MP3 = 'https://cdn.example/ep.mp3', EXTRA = 'https://cdn.example/extra.mp4';
  const tag = (video) => V(base({ snapshot: { episodeTitle: 'Ep', showTitle: 'S', video } })).draft?.snapshot.video;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check('the request says which file, by a word', V(base({ video: 'main' })).draft?.video === 'main' && V(base({ video: 'alternate' })).draft?.video === 'alternate');
  check('...and nothing else', [undefined, null, true, 'MAIN', EXTRA, { file: 'main' }].every((video) => V(base({ video })).ok && !('video' in V(base({ video })).draft)));
  check('the tag keeps file, address and type', same(tag({ file: 'alternate', url: EXTRA, type: 'video/mp4', x: 1 }), { file: 'alternate', url: EXTRA, type: 'video/mp4' }));
  check('...a tag with no file, or an address that is not http(s), is none', [{ url: EXTRA }, { file: 'other', url: EXTRA }, { file: 'main' }, { file: 'main', url: 'javascript:alert(1)' }, 'main', []].every((v) => tag(v) === undefined));
  check('an old clip has no tag', !('video' in V(base()).draft.snapshot));

  const alt = (source, type, more = {}) => ({ source, type, ...more });
  const sound = { enclosureUrl: MP3, enclosureType: 'audio/mpeg' };
  const film = { enclosureUrl: MP4, enclosureType: 'video/mp4' };
  const extra = alt(EXTRA, 'video/mp4'), hls = alt('https://cdn.example/s.m3u8', 'application/x-mpegURL'), mp3 = alt(MP3, 'audio/mpeg');
  check('main: only an episode whose main file is a video', clipVideoFile(film, 'main')?.source === MP4 && !clipVideoFile({ ...sound, alternateEnclosures: [extra] }, 'main'));
  check('alternate: the extra video, never a sound file or a stream', clipVideoFile({ ...sound, alternateEnclosures: [mp3, extra] }, 'alternate')?.source === EXTRA
    && !clipVideoFile({ ...sound, alternateEnclosures: [mp3] }, 'alternate') && !clipVideoFile({ ...sound, alternateEnclosures: [hls] }, 'alternate') && !clipVideoFile(sound, 'alternate'));
  check('which file the picture on the screen is', clipVideoOf(film) === 'main' && clipVideoOf({ ...sound, alternateEnclosures: [extra] }) === 'alternate'
    && clipVideoOf(sound) === undefined && clipVideoOf({ ...sound, alternateEnclosures: [hls] }) === undefined);

  const clip = { file: 'alternate', url: EXTRA, type: 'video/mp4' };
  const plays = (ep, c) => episodeVideo(withClipVideo(ep, c))?.source;
  check('an episode with no list of files plays the clip\'s own video', plays(sound, clip) === EXTRA);
  check('...the feed\'s list wins when it is known', plays({ ...sound, alternateEnclosures: [mp3] }, clip) === undefined
    && plays({ ...sound, alternateEnclosures: [alt(`${EXTRA}?new`, 'video/mp4')] }, clip) === `${EXTRA}?new`);
  check('...and of two videos it is the one of the clip', plays({ ...sound, alternateEnclosures: [alt(`${EXTRA}?big`, 'video/mp4', { default: true }), extra] }, clip) === EXTRA);
  check('...also when the feed writes its address another way', plays({ ...sound, alternateEnclosures: [alt('https://CDN.example/a b.mp4', 'video/mp4')] }, { ...clip, url: 'https://cdn.example/a%20b.mp4' }) === 'https://CDN.example/a b.mp4');
  check('a clip of the main file plays the main file', plays({ ...film, alternateEnclosures: [extra, mp3] }, { file: 'main', url: MP4 }) === MP4);
  check('...and the sound files stay', withClipVideo({ ...film, alternateEnclosures: [extra, mp3] }, { file: 'main', url: MP4 }).alternateEnclosures?.some((a) => a.source === MP3));
  check('nothing to change gives the same object', withClipVideo(film, { file: 'main', url: MP4 }) === film);

  const row = { ...base(), id: 'abcdefghij', ownerPubkey: 'a'.repeat(64), createdAt: '2026-12-28T10:00:00.000Z', updatedAt: '2026-12-28T10:00:00.000Z' };
  const entry = (video) => clipFeedEntry({ ...row, snapshot: { ...row.snapshot, video } }, () => 'npub');
  check('the RSS feed names the file that the times belong to', clipAudioUrl({ ...row, snapshot: { ...row.snapshot, video: clip } }) === `${EXTRA}#t=120,174`);
  check('...with its type', entry(clip).audioType === 'video/mp4' && entry({ file: 'main', url: 'https://cdn.example/x', type: 'video/webm; codecs="vp9"' }).audioType === 'video/webm'
    && entry({ file: 'main', url: MP4, type: '"><x' }).audioType === 'video/mp4' && entry(undefined).audioType === 'audio/mpeg');
}

{
  // Bowl After Bowl 470: 6.1 GB, 3:45:26. Its first two minutes read 85 MB (Chad's iPhone, 2026-12-29).
  const mb = (n) => n === null ? null : Math.round(n / 1e6);
  check('the bar of a video: half of it is the read, against the size that is promised, and it ends at 100',
    [[0, 0], [0, 25], [0, 50], [0.5, 75], [1, 100]].every(([part, pct], i) => makePercent({ part, read: [0, 5, 20, 10, 10][i], lost: false }, 10) === pct) && makePercent({ part: 0.4, read: 7, lost: false }, null) === 40);
  check('SAVE VIDEO: about how much data a video reads', mb(videoDataUse(6137227661, 13525.63, 120)) === 71 && videoDataUse(4.6e6, 240, 12) === 4.6e6);
  check('...and nothing is said for a size that is not there, or does not fit the length',
    [videoDataUse(0, 600, 10), videoDataUse(NaN, 600, 10), videoDataUse(9e5, 600, 10), videoDataUse(6e9, 60, 10), videoDataUse(1e8, null, 10), videoDataUse(1e8, 0, 10), videoDataUse(1e8, 5, 10)].every((n) => n === null));
}

if (failed) {
  console.error(`check:clips — ${failed} failed`);
  process.exit(1);
}
console.log('check:clips — all ok');
