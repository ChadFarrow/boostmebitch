// A listener clip on Nostr (kind 35333): what the app writes and what it makes of its
// own events (lib/nostr/clip-event.ts, import-free; PC20-Nostr pc20-clips.md).
//
//   npm run check:clipevent
//
// WHY. The event is public and signed by the maker's own key, and a delete of one is a
// request only. So a wrong tag stays on relays, and "not saved" said about a clip that IS
// saved hides a public event from its maker.
//
// WHAT IT PINS:
//   1. The exact tags of a save: two one-element `i` tags, both `k` tags, decimal seconds, one
//      `r`, an empty content, and NO amount, zap, boost or owner tag.
//   2. A tombstone carries both `k` tags (a reader's query asks for them) and no episode,
//      times or link; the kind 5 names the address and the kind.
//   3. `classifyClipEvent`: the spec's test data (pc20-clips.md, "Test data").
//   4. `clipEventIsCurrent`: a new title, time or LINK reads as changed; a new alt, client
//      or time of signing does not.
//   5. `ownClipEvents` + `clipNostrState`: newest wins in any order, a tombstone or the
//      maker's own kind 5 deletes, another key's does not, a later save brings it back, and
//      an incomplete read that found nothing is `unknown`, never `none`.
//   6. The switch needs both `NEXT_PUBLIC_CLIPS` and `NEXT_PUBLIC_CLIP_EVENTS`, exactly `on`.
//   7. `relayRefusal`: a relay's words are cut and stay on one line.
//   8. The clip NOTE (kind 1): its exact tags and text, the show and episode as a boost note
//      names them, ONE `clip` tag in Hopp's form, and no payment mark: `notePayment` reads it
//      as no boost.
//   9. `clipOfNote` on hostile notes: bad numbers, two `clip` tags, two episodes, a length over
//      5 minutes. `clipNoteText`: a title with a link is no title, and hidden marks go.
//  10. `ownClipNotes`: found by the `q` tag, never another key's, never a deleted one, never
//      a post of the maker that only quotes the clip. A silent relay is `unknown`, so no
//      second note is ever posted. The kind 5 names what is there and nothing else.
//  11. HOPP'S FORMAT, version 1 (docs/clip-format.md in gitlab.com/nodesignal/hopp, read
//      2026-12-27): their example, word for word, is a clip here; a note that we build passes
//      every "must" of the page and Hopp's own reader (`stretchOf`, ClipNotes.kt); a clip
//      under 3 s, which Hopp does not play, is a whole comment there: title, times, link.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  CLIP_EVENT_KIND, buildClipDelete, buildClipTemplate, buildClipTombstone, classifyClipEvent, clipAddress,
  clipEventIsCurrent, clipNostrState, clipSeconds, ownClipEvents, relayRefusal,
  NOTE_CLIP_MAX_SEC, NOTE_CLIP_TIME_MAX_SEC, buildClipNote, clipNoteFrom, clipNoteState, clipNoteText, clipNoteWords, clipOfNote, noteFiles, ownClipNotes, sharedClipNotes,
} from '../lib/nostr/clip-event.ts';
import { CLIP_MAX_SEC, CLIP_TIME_MAX_SEC, clipRangeLabel } from '../lib/community/clip-rules.ts';
import { notePayment } from '../lib/nostr/note-payment.ts';
import { deletedByKind5, newerThan } from '../lib/nostr/playlist-event.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failed = 0;
const check = (name, cond) => { if (cond) console.log('  ok   ' + name); else { console.error('  ✗ ' + name); failed++; } };
const same = (name, got, want) => {
  const a = JSON.stringify(got); const b = JSON.stringify(want);
  check(a === b ? name : `${name}\n      got  ${a}\n      want ${b}`, a === b);
};

for (const f of ['lib/nostr/clip-event.ts', 'lib/clips-flag.ts']) {
  const p = importFreeProblems(f);
  if (p.length) { explainImportFree(f, p); failed++; } else console.log(`  ok   ${f} import-free`);
}

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const client = ['client', 'BoostMeBitch'];
const draft = (o = {}) => ({
  id: 'a1b2c3d4e5', title: 'Why the feed\nis the source', feedGuid: 'C90E609A-df1e-596a-bd5e-57bcc8aad6cc',
  itemGuid: 'https://Example.com/Ep?x=1 ', startSec: 754.5, endSec: 812, url: 'https://alpha.example/clip/a1b2c3d4e5',
  publishedAt: 1766250000, alt: 'Podcast clip: x', ...o,
});

// 1
const ev = buildClipTemplate(draft(), 1766257200, client);
same('a save: the exact event', ev, {
  kind: 35333, created_at: 1766257200,
  tags: [
    ['d', 'a1b2c3d4e5'], ['title', 'Why the feed is the source'],
    ['i', 'podcast:item:guid:https://Example.com/Ep?x=1 '], ['i', 'podcast:guid:c90e609a-df1e-596a-bd5e-57bcc8aad6cc'],
    ['k', 'podcast:item:guid'], ['k', 'podcast:guid'], ['start', '754.5'], ['end', '812'],
    ['r', 'https://alpha.example/clip/a1b2c3d4e5'], ['published_at', '1766250000'], client, ['alt', 'Podcast clip: x'],
  ],
  content: '',
});
check('no payment mark and no name tag', !ev.tags.some((t) => ['amount', 'zap', 't', 'p', 'e', 'q'].includes(t[0])));
check('no published_at when the date is unknown', !buildClipTemplate(draft({ publishedAt: null }), 1, client).tags.some((t) => t[0] === 'published_at'));
same('seconds: two decimals, no exponent, no float dust', [0, 60, 61.1 + 0.2, 10_000_000].map(clipSeconds), ['0', '60', '61.3', '10000000']);

// 2
const tomb = buildClipTombstone('a1b2c3d4e5', 1766260800, client);
check('the tombstone keeps both k tags', tomb.tags.filter((t) => t[0] === 'k').map((t) => t[1]).join() === 'podcast:item:guid,podcast:guid');
check('...and names no episode, time or link', !tomb.tags.some((t) => ['i', 'start', 'end', 'r', 'published_at'].includes(t[0])));
const del = buildClipDelete(ME, 'a1b2c3d4e5', 1766260800, client);
same('the kind 5', [del.kind, del.tags[0], del.tags[1]], [5, ['a', `35333:${ME}:a1b2c3d4e5`], ['k', '35333']]);

// 3
const spec = (edit = (t) => t, kind = CLIP_EVENT_KIND) => ({ kind, tags: edit(ev.tags.map((t) => [...t])) });
const set = (name, v) => (tags) => tags.map((t) => (t[0] === name ? [name, v] : t));
const form = (e) => classifyClipEvent(e).form;
const c1 = classifyClipEvent(spec());
check('the save reads back as a clip of 57.5 s', c1.form === 'clip' && c1.endSec - c1.startSec === 57.5);
same('the i tags in the other order are the same clip', classifyClipEvent(spec((t) => [...t].reverse())), c1);
check('the tombstone is deleted', form(tomb) === 'deleted');
check('a "deleted" with no podcast k tag is another app\'s', form({ kind: CLIP_EVENT_KIND, tags: [['d', 'x'], ['deleted', '1']] }) === 'refused');
for (const [n, e] of [
  ['end = start', spec(set('end', '754.5'))], ['start 12:34', spec(set('start', '12:34'))], ['start -1', spec(set('start', '-1'))],
  ['start 1e3', spec(set('start', '1e3'))], ['no title', spec(set('title', ' '))], ['no d', spec((t) => t.filter((x) => x[0] !== 'd'))],
  ['no item GUID', spec((t) => t.filter((x) => !x[1]?.startsWith('podcast:item:guid:')))],
  ['a second item GUID', spec((t) => [...t, ['i', 'podcast:item:guid:other']])],
  ['a d and a title alone', { kind: CLIP_EVENT_KIND, tags: [['d', 'x'], ['title', 'y']] }], ['another kind', spec(undefined, 1)],
]) check(`refused: ${n}`, form(e) === 'refused');

// 4
const cur = (o) => clipEventIsCurrent(ev, draft(o));
check('current: the same clip', cur());
check('current: a new alt and date do not count', cur({ alt: 'other', publishedAt: 5 }));
check('changed: title', !cur({ title: 'Other' }));
check('changed: start', !cur({ startSec: 754 }));
check('changed: the link moved', !cur({ url: 'https://www.boostmebuddy.com/clip/a1b2c3d4e5' }));

// 5
const deps = { newerThan, deletedByKind5 };
const sign = (t, id, pubkey = ME) => ({ ...t, id, pubkey });
const v1 = sign(ev, 'f1');
const v2 = sign(buildClipTemplate(draft({ title: 'Two' }), 1766257300, client), 'f2');
const tb = sign(tomb, 'f3');
const k5 = sign(del, 'f4');
const D = 'a1b2c3d4e5';
const state = (events, k5s, complete = true, o = {}) => clipNostrState(ownClipEvents(events, k5s, ME, deps).get(D), complete, draft(o));
check('saved', state([v1], []) === 'saved');
check('the newest version wins, also when the old one comes last', state([v2, v1], [], true, { title: 'Two' }) === 'saved' && state([v2, v1], []) === 'changed');
check('a tombstone: not saved', state([tb, v1], []) === 'none');
check('the kind 5 alone: not saved', state([v1], [k5]) === 'none');
check('another key\'s kind 5 deletes nothing', state([v1], [{ ...k5, pubkey: OTHER }]) === 'saved');
check('another key\'s event is not ours', state([{ ...v1, pubkey: OTHER }], []) === 'none');
const again = sign(buildClipTemplate(draft(), 1766260801, client), 'f5');
check('a save after the delete is saved again', state([tb, again], [k5]) === 'saved');
check('only a kind 5 left: its time is the base of the next version', ownClipEvents([], [k5], ME, deps).get(D)?.at === 1766260800);
check('nothing found on a whole read: none', state([], []) === 'none');
check('nothing found, a relay did not answer: unknown', state([], [], false) === 'unknown');
check('found beats a relay that did not answer', state([v1], [], false) === 'saved');
const junk = { ...v1, id: 'f6', created_at: v1.created_at + 1, tags: [['d', D], ['title', 'x']] };
check('a version the reader refuses still reads as there, changed', state([v1, junk], []) === 'changed');
check('address', clipAddress(ME, D) === `35333:${ME}:${D}`);

// 6
const flag = (env) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e',
  `import { CLIP_EVENTS_ON } from '${new URL('../lib/clips-flag.ts', import.meta.url).href}'; console.log(CLIP_EVENTS_ON);`],
{ env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).stdout.trim();
same('the switch', [
  flag({}), flag({ NEXT_PUBLIC_CLIP_EVENTS: 'on' }), flag({ NEXT_PUBLIC_CLIPS: 'on' }),
  flag({ NEXT_PUBLIC_CLIPS: 'on', NEXT_PUBLIC_CLIP_EVENTS: '1' }), flag({ NEXT_PUBLIC_CLIPS: 'on', NEXT_PUBLIC_CLIP_EVENTS: 'on' }),
], ['false', 'false', 'false', 'false', 'true']);

// 7
same('a relay that refuses, in its own words', relayRefusal('wss://relay.example/', 'blocked: kinds not supported'), 'relay.example: kinds not supported');
same('...that did not answer', relayRefusal('wss://relay.example', 'publish timed out'), 'relay.example: no answer');
same('...that was not there', relayRefusal('wss://relay.example', 'connection failed'), 'relay.example: could not connect');
check('...and a long answer is cut, on one line', relayRefusal('wss://r.example', `error: ${'x\n'.repeat(500)}`).length < 130 && !relayRefusal('wss://r.example', 'a\nb').includes('\n'));

// 8
const RANGE = clipRangeLabel(754.5, 812);
const noteDraft = (o = {}) => ({
  ...draft(), from: clipNoteFrom('A Show', 'Episode\n1'), range: RANGE,
  showUrl: 'https://www.example/?podcast=c9', episodeUrl: 'https://www.example/?podcast=c9&episode=1', ...o,
});
const note = buildClipNote(noteDraft(), ME, 1766257201, client);
same('a clip note: the exact event', note, {
  kind: 1, created_at: 1766257201,
  tags: [
    ['i', 'podcast:guid:c90e609a-df1e-596a-bd5e-57bcc8aad6cc', 'https://www.example/?podcast=c9'], ['k', 'podcast:guid'],
    ['i', 'podcast:item:guid:https://Example.com/Ep?x=1 ', 'https://www.example/?podcast=c9&episode=1'], ['k', 'podcast:item:guid'],
    ['clip', '754.5', '57.5'], ['q', `35333:${ME}:a1b2c3d4e5`], ['k', '35333'], ['r', 'https://alpha.example/clip/a1b2c3d4e5'], client,
  ],
  content: `Why the feed is the source\n\nClip from A Show: Episode 1\n${RANGE}\nhttps://alpha.example/clip/a1b2c3d4e5`,
});
const FILE = { url: `https://media.example/${'f'.repeat(64)}.mp4`, sha256: 'f'.repeat(64), size: 1234567, width: 1280, height: 720, seconds: 57.5 };
const withFile = buildClipNote(noteDraft(), ME, 1766257201, client, { file: FILE });
same('with a video: the same tags and one imeta, before `client`', withFile.tags, [...note.tags.slice(0, -1),
  ['imeta', `url ${FILE.url}`, 'm video/mp4', `x ${FILE.sha256}`, 'size 1234567', 'dim 1280x720', 'duration 57.5'], client]);
same('...and the same words and link, then the address of the file alone on the last line', withFile.content, `${note.content}\n\n${FILE.url}`);
const shared = buildClipNote(noteDraft(), null, 1766257201, client, { file: FILE, words: '  Mine to say\n' });
check('somebody else\'s clip: no `q` and no `k` of a saved clip, and the page in `r`', !shared.tags.some((t) => t[0] === 'q' || t[1] === '35333') && shared.tags.some((t) => t[0] === 'r' && t[1] === noteDraft().url));
same('...the person\'s own words, then the link and the file', shared.content, `Mine to say\n${noteDraft().url}\n\n${FILE.url}`);
same('no words at all: the link is still there', buildClipNote(noteDraft(), null, 1, client, { words: ' ' }).content, noteDraft().url);
same('the words to change are those of the note', note.content, `${clipNoteWords(noteDraft())}\n${noteDraft().url}`);
check('no payment mark, no name tag, and no answer to another note', !note.tags.some((t) => ['amount', 'zap', 't', 'p', 'e', 'a'].includes(t[0])));
check('a page link over 512 characters is left off, never cut', buildClipNote(noteDraft({ episodeUrl: `https://x.example/${'a'.repeat(600)}` }), ME, 1, client).tags[2].length === 2);
same('the length has no float dust', buildClipNote(noteDraft({ startSec: 0.1, endSec: 0.3 }), ME, 1, client).tags[4], ['clip', '0.1', '0.2']);
same('a clip under 3 s keeps its own times', buildClipNote(noteDraft({ startSec: 10, endSec: 11 }), ME, 1, client).tags[4], ['clip', '10', '1']);
check('feed names: one line, cut, no direction marks', (() => {
  const f = clipNoteFrom(`A\u202e\n${'x'.repeat(500)}`, '');
  return !/[\u202e\n]/.test(f) && f.length < 140 && f.endsWith('…');
})());
const signedNote = { ...note, id: '1'.repeat(64), pubkey: ME, sig: '' };
check('a clip note is no boost', notePayment(signedNote, new Map(), null).isBoost === false);

// 9
same('the limits are the clip rules\' own', [NOTE_CLIP_MAX_SEC, NOTE_CLIP_TIME_MAX_SEC], [CLIP_MAX_SEC, CLIP_TIME_MAX_SEC]);
const readNote = (edit = (t) => t, kind = 1) => clipOfNote({ kind, tags: edit(note.tags.map((t) => [...t])) });
const clipTag = (...v) => (tags) => tags.map((t) => (t[0] === 'clip' ? ['clip', ...v] : t));
same('our note reads back', readNote(), { feedGuid: 'c90e609a-df1e-596a-bd5e-57bcc8aad6cc', itemGuid: 'https://Example.com/Ep?x=1 ', startSec: 754.5, endSec: 812 });
same('a Hopp note: item first, three decimals', clipOfNote({ kind: 1, tags: [
  ['i', 'podcast:item:guid:ep'], ['k', 'podcast:item:guid'], ['i', 'podcast:guid:AB'], ['k', 'podcast:guid'], ['clip', '1.125', '30.5'],
] }), { feedGuid: 'ab', itemGuid: 'ep', startSec: 1.125, endSec: 31.625 });
for (const [n, v] of [
  ['no clip tag', readNote((t) => t.filter((x) => x[0] !== 'clip'))], ['two clip tags', readNote((t) => [...t, ['clip', '1', '10']])],
  ['two equal clip tags', readNote((t) => [...t, ['clip', '754.5', '57.5']])],
  ['length 0', readNote(clipTag('1', '0'))], ['length -5', readNote(clipTag('1', '-5'))], ['length over 5 minutes', readNote(clipTag('1', '300.01'))],
  ['length 1e2', readNote(clipTag('1', '1e2'))], ['four decimals', readNote(clipTag('1.1234', '10'))], ['no length', readNote(clipTag('1'))], ['a length that is no text', readNote(clipTag('1', 30))],
  ['start -1', readNote(clipTag('-1', '10'))], ['start 12:34', readNote(clipTag('12:34', '10'))], ['start NaN', readNote(clipTag('NaN', '10'))],
  ['start Infinity', readNote(clipTag('Infinity', '10'))], ['start past any file', readNote(clipTag('10000001', '10'))],
  ['a start of 5,000 digits', readNote(clipTag('1'.repeat(5000), '10'))], ['an empty start', readNote(clipTag('', '10'))],
  ['no episode', readNote((t) => t.filter((x) => !x[1].startsWith('podcast:item:guid:')))],
  ['no show', readNote((t) => t.filter((x) => !x[1].startsWith('podcast:guid:')))],
  ['two episodes', readNote((t) => [...t, ['i', 'podcast:item:guid:other']])], ['two shows', readNote((t) => [...t, ['i', 'podcast:guid:other']])],
  ['another kind', readNote(undefined, 1111)], ['no event', clipOfNote(undefined)], ['no tags', clipOfNote({ kind: 1 })],
]) check(`no clip: ${n}`, v === null);
const text = (body) => clipNoteText(body, RANGE);
same('our text: the title and the times go to the card', text(note.content), { title: 'Why the feed is the source', rest: 'Clip from A Show: Episode 1', link: 'https://alpha.example/clip/a1b2c3d4e5' });
same('our text with a video: the line of the file goes, the page stays the link', clipNoteText(withFile.content, RANGE, noteFiles(withFile.tags)), text(note.content));
same('a last line that no imeta describes stays the link', clipNoteText(`Title\nwords\n${FILE.url}`, RANGE, []).link, FILE.url);
same('a note with no imeta, or a broken one', [noteFiles(undefined), noteFiles([['imeta'], ['imeta', 'm video/mp4', 7], ['r', 'url x']])], [[], []]);
for (const first of ['See https://evil.example now', 'javascript://x', 'nostr:npub1abc says', 'NOSTR:npub1abc', 'x'.repeat(141)]) {
  same(`no title: ${first.slice(0, 28)}`, text(`${first}\nmore`), { title: '', rest: `${first}\nmore`, link: '' });
}
for (const [last, link] of [['https://a.example/x', 'https://a.example/x'], ['http://a.example/x', ''], ['javascript:alert(1)', ''], ['see https://a.example/x', ''], ['https://known.example@evil.example/', ''], ['https://', '']]) {
  same(`the page, alone on the last line: ${last}`, text(`Title\nwords\n${last}`), { title: 'Title', rest: link ? 'words' : `words\n${last}`, link });
}
same('hidden marks go from a title', text('\u202eTi\u200btle\u0000').title, 'Title');

// 10
const own = (events, k5s = []) => ownClipNotes(events, k5s, ME).get(D)?.map((e) => e.id);
const n1 = signedNote; const n2 = { ...signedNote, id: '2'.repeat(64), created_at: 5 };
const k5n = { ...buildClipDelete(ME, null, 9, client, [n1.id]), pubkey: ME };
same('found by its q tag, oldest first', own([n1, n2]), [n2.id, n1.id]);
check('another key\'s note is not ours', own([{ ...n1, pubkey: OTHER }]) === undefined);
check('a note that quotes another key\'s clip is not ours', own([{ ...n1, tags: n1.tags.map((t) => (t[0] === 'q' ? ['q', `35333:${OTHER}:${D}`] : t)) }]) === undefined);
check('a post of the maker that only quotes the clip is left alone', own([{ ...n1, tags: n1.tags.filter((t) => t[0] !== 'clip') }]) === undefined);
same('a deleted note is gone, and its twin stays', own([n1, n2], [k5n]), [n2.id]);
check('another key\'s kind 5 deletes no note', own([n1], [{ ...k5n, pubkey: OTHER }])?.length === 1);
same('there / none / unknown', [clipNoteState([n1], false), clipNoteState([], true), clipNoteState(undefined, true), clipNoteState(undefined, false)], ['there', 'none', 'none', 'unknown']);
const sharedNote = { ...shared, id: '3'.repeat(64), pubkey: ME, sig: '' };
const found = (events, k5s = []) => sharedClipNotes(events, k5s, ME, noteDraft().url).map((e) => e.id);
same('a note about somebody else\'s clip is found by its page', found([sharedNote]), [sharedNote.id]);
same('...not one of another person, of another clip, with no clip tag, or a deleted one', [found([{ ...sharedNote, pubkey: OTHER }]),
  sharedClipNotes([sharedNote], [], ME, 'https://alpha.example/clip/zzzzzzzzzz').length, found([{ ...sharedNote, tags: sharedNote.tags.filter((t) => t[0] !== 'clip') }]),
  found([sharedNote], [{ kind: 5, pubkey: ME, tags: [['e', sharedNote.id]] }])], [[], 0, [], []]);
const kTags = (t) => t.tags.filter((x) => x[0] !== 'client');
same('a kind 5 for both', kTags(buildClipDelete(ME, D, 1, client, [n1.id])), [['a', `35333:${ME}:${D}`], ['e', n1.id], ['k', '35333'], ['k', '1']]);
same('a kind 5 for the note alone does not name the clip', kTags(k5n), [['e', n1.id], ['k', '1']]);

// 11
const HOPP_EXAMPLE = {
  kind: 1,
  content: 'Warum Lightning hier passt\n\n"Ein Zahlungskanal ist wie ein Deckel in der Kneipe."\n\nhttps://open.sovereigncast.space/open?feed=https%3A%2F%2Ffeeds.example.org%2Fshow.xml&episode=ep-307&t=723&d=45',
  tags: [
    ['i', 'podcast:item:guid:ep-307'], ['k', 'podcast:item:guid'],
    ['i', 'podcast:guid:917393e3-1b1e-5cef-ace4-edaa54e1f810'], ['k', 'podcast:guid'],
    ['clip', '723', '45'],
  ],
};
same('Hopp\'s own example is a clip', clipOfNote(HOPP_EXAMPLE), { feedGuid: '917393e3-1b1e-5cef-ace4-edaa54e1f810', itemGuid: 'ep-307', startSec: 723, endSec: 768 });
same('...with its title and its words', clipNoteText(HOPP_EXAMPLE.content, clipRangeLabel(723, 768)).title, 'Warum Lightning hier passt');
// A real clip that Chad published with Hopp, verbatim from the relays.
const REAL = JSON.parse(readFileSync(new URL('./fixtures/hopp-clip-note.json', import.meta.url), 'utf8'));
same('a real Hopp clip: 23:25.6 to 26:14.4', clipOfNote(REAL.clip), { feedGuid: '7c6f7875-2b73-491e-b32c-e2c8d6e91d53', itemGuid: '7602d465-59a2-4107-b521-4ced54281ff7', startSec: 1405.6, endSec: 1574.4 });
const real = clipNoteText(REAL.clip.content, clipRangeLabel(1405.6, 1574.4));
check('...its title, the words of the transcript, and Hopp\'s page as the link', real.title === 'clips are coming to BMB' && /^"version because .* …"$/s.test(real.rest)
  && real.link.startsWith('https://open.sovereigncast.space/open?feed=') && real.link.endsWith('&t=1405&d=168'));
check('...and the airdrop reply under it is no clip', clipOfNote(REAL.reply) === null);
/** `ClipNotes.stretchOf` of Hopp (Kotlin, MIT), in milliseconds: what Hopp plays, or null. */
const hoppPlays = (tags) => {
  const found = tags.filter((x) => x[0] === 'clip');
  if (found.length !== 1 || found[0].length < 3) return null;
  const ms = (v) => { const m = /^(\d{1,6})(?:\.(\d{1,3}))?$/.exec(v); return m ? Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0')) : null; };
  const [start, length] = [ms(found[0][1]), ms(found[0][2])];
  return start === null || length === null || length < 3000 || length > 300_000 ? null : { start, length };
};
for (const [startSec, endSec] of [[0, 3], [754.5, 812], [0.1, 3.3], [61.13, 100.07], [7199.99, 7499.99], [10, 11], [10, 12.99]]) {
  const e = buildClipNote(noteDraft({ startSec, endSec, range: clipRangeLabel(startSec, endSec) }), ME, 1, client);
  const count = (name, v) => e.tags.filter((x) => x[0] === name && x[1] === v).length;
  const clips = e.tags.filter((x) => x[0] === 'clip');
  const L = `${startSec} to ${endSec}`;
  check(`${L}: kind 1, the episode's and the show's \`i\` and \`k\`, once each`, e.kind === 1
    && count('i', 'podcast:item:guid:https://Example.com/Ep?x=1 ') === 1 && count('k', 'podcast:item:guid') === 1
    && count('i', 'podcast:guid:c90e609a-df1e-596a-bd5e-57bcc8aad6cc') === 1 && count('k', 'podcast:guid') === 1);
  check(`${L}: one \`clip\` tag, decimal seconds, at most three decimals, start >= 0, length > 0`, clips.length === 1 && clips[0].length === 3
    && clips[0].slice(1).every((v) => /^\d+(\.\d{1,3})?$/.test(v)) && Number(clips[0][2]) > 0);
  const long = endSec - startSec >= 3;
  same(`${L}: ${long ? 'Hopp plays this stretch' : 'under 3 s Hopp plays nothing'}`, hoppPlays(e.tags), long ? { start: Math.round(startSec * 1000), length: Math.round((endSec - startSec) * 1000) } : null);
  check(`${L}: the text alone says it all: title, times, and the link on a last line of its own`,
    e.content.startsWith('Why the feed is the source\n') && e.content.includes(`\n${clipRangeLabel(startSec, endSec)}\n`) && e.content.split('\n').at(-1) === noteDraft().url);
  const f = buildClipNote(noteDraft({ startSec, endSec, range: clipRangeLabel(startSec, endSec) }), ME, 1, client, { file: FILE });
  same(`${L}: Hopp reads the note with a video as it reads the one with a link`, hoppPlays(f.tags), hoppPlays(e.tags));
  check(`${L}: it plays here`, clipOfNote(e)?.startSec === startSec && clipOfNote(e)?.endSec === endSec);
}

console.log(failed ? `\n${failed} failed` : '\nclip events: all good');
process.exit(failed ? 1 : 0);
