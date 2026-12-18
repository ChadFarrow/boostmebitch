// Pins the listener-clip rules (lib/community/clip-rules.ts) and the clips switch
// (lib/clips-flag.ts): validateClipDraft and validateClipPatch with the REAL secret-key test,
// the time rules, the labels and the id maker. Imports the real modules.
import {
  validateClipDraft, validateClipPatch, publicClip, clipTimeProblems, clipTimeLabel, clipDisplayTitle,
  clipProblemLine, clipIdFrom, foldLine, CLIP_ID_RE, CLIP_MAX_SEC, CLIP_TITLE_MAX,
  cuesOfRange, cueEnd, makerCredit, clipZapShown,
} from '../lib/community/clip-rules.ts';
import { CLIPS_ON } from '../lib/clips-flag.ts';
import { textHoldsSecret } from '../lib/nostr/npub-input.ts';
import { nsecEncode } from 'nostr-tools/nip19';
import { generateSecretKey } from 'nostr-tools/pure';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failed = 0;
const fail = (m) => { console.error('  ✗ ' + m); failed++; };
const ok = (m) => console.log('  ok   ' + m);
const check = (name, cond) => (cond ? ok(name) : fail(name));

for (const f of ['lib/community/clip-rules.ts', 'lib/clips-flag.ts']) {
  const p = importFreeProblems(f);
  if (p.length) { explainImportFree(f, p); failed++; } else ok(f + ' import-free');
}

check('switch is off without NEXT_PUBLIC_CLIPS=on', CLIPS_ON === (process.env.NEXT_PUBLIC_CLIPS === 'on'));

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

if (failed) {
  console.error(`check:clips — ${failed} failed`);
  process.exit(1);
}
console.log('check:clips — all ok');
