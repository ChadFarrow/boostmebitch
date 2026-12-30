// Pins which cipher the private half of a NIP-51 mute list is read and written
// in, and what counts as a tag array once it is open.
//
// Usage:
//   npm run check:mutes
//
// Run it after ANY edit to lib/nostr/mute-state.ts, and after any change to the
// read/write routing in lib/nostr/mutes.ts.
//
// WHY THIS EARNS A CHECK SCRIPT. `event.content` on a kind:10000 has never had
// one encoding: NIP-51 specified NIP-04, later moved private list items to
// NIP-44, and a few clients leave the tags there in the clear. This app assumed
// NIP-04 for all of it, which is how a Clave sign-in on iOS came back with
// `nip04_decrypt failed: Invalid base64` — a NIP-44 payload has no `?iv=`, so
// the decrypt split on it, got `undefined` for the IV, and threw base64-decoding
// that. Both failure directions here are quiet:
//
//   - GUESS THE CIPHER WRONG on the read and the private half is unreadable
//     forever, which renders as a shorter mute list and nothing else, while a
//     request that cannot succeed is fired at the user's phone every cold start.
//   - GUESS IT WRONG ON THE WRITE and this app re-encodes another client's list
//     into a cipher that client cannot open. The publish succeeds, everything
//     looks right here, and the loss is on someone else's device.
//
// And one vector is a genuine data-loss guard rather than a routing one:
// `parseMuteTags` must answer `null` for a plaintext that is not a tag array,
// because the shipping code returned an empty private list for it WITHOUT
// parking the blob — so the next republish wrote `content: ''` over another
// client's private mutes.
//
// Every assertion is RECORDED as a call and replayed against `naive()` at the
// foot of this file, so the replay is total: a vector cannot be added without
// also being proved to distinguish something. There is one `naive()` PER KIND
// (`classify`, `parse`) and the replay refuses a kind it has no implementation
// for rather than comparing two absences. The must-still-work half is exempted
// ONE VECTOR AT A TIME with `{ alsoNaive: true }` — a legitimate input the wrong
// implementation also handles is a property of that input, never a default.
//
// A new function pinned here needs a recorder AND a naive, or its vectors sit
// green having been compared against nothing.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module. That
// is the whole point: a reimplemented copy stays green while the shipping rule
// drifts. mute-state.ts is importable by plain Node because it has NO imports
// at all — keep it that way.

import { readFileSync } from 'node:fs';
import {
  applyMuteEdits,
  classifyMuteContent,
  editMutes,
  mayWriteMutes,
  waitsForPrivateHalf,
  parseMuteTags,
  privateHalfAlreadyOpened,
  reconcileMutes,
  writableMuteEdits,
} from '../lib/nostr/mute-state.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
const vectors = [];

function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}

function record(kind, label, args, alsoNaive) {
  vectors.push({ label, kind, args, alsoNaive });
}

function checkClassify(label, content, expected, { alsoNaive = false } = {}) {
  eq(label, classifyMuteContent(content), expected);
  record('classify', label, [content], alsoNaive);
}

function checkParse(label, plaintext, expected, { alsoNaive = false } = {}) {
  eq(label, parseMuteTags(plaintext), expected);
  record('parse', label, [plaintext], alsoNaive);
}

/** What a publish would carry after a reconcile, and what waits. */
const outcome = ({ list, edits }) => {
  const shown = applyMuteEdits(list, edits);
  return { all: [...shown.publicPubkeys, ...shown.privatePubkeys].sort(), at: edits.at, add: edits.add, remove: edits.remove, shut: list.unreadablePrivateContent };
};
function checkReconcile(label, args, expected, { alsoNaive = false } = {}) {
  record('reconcile', label, args, alsoNaive);
  eq(label, outcome(reconcileMutes(...args)), expected);
}
const halves = (e) => [e.add, e.remove];
function checkWritable(label, args, expected, { alsoNaive = false } = {}) {
  record('writable', label, args, alsoNaive);
  eq(label, halves(writableMuteEdits(...args)), expected);
}
const pressAll = (edit) => (presses) => halves(presses.reduce((e, [p, block]) => edit(e, p, block), null));
function checkPress(label, args, expected, { alsoNaive = false } = {}) {
  record('press', label, args, alsoNaive);
  eq(label, pressAll(editMutes)(...args), expected);
}
function checkWaits(label, args, expected, { alsoNaive = false } = {}) {
  record('waits', label, args, alsoNaive);
  eq(label, waitsForPrivateHalf(...args), expected);
}
function checkMay(label, read, expected, { alsoNaive = false } = {}) {
  record('may', label, [read], alsoNaive);
  eq(label, mayWriteMutes(read), expected);
}
function checkOpened(label, read, cached, expected, { alsoNaive = false } = {}) {
  eq(label, privateHalfAlreadyOpened(read, cached), expected);
  record('opened', label, [read, cached], alsoNaive);
}

/** A mute state carrying only the two fields this predicate reads. */
const wire = (unreadablePrivateContent) => ({
  publicPubkeys: [], publicOtherTags: [], privatePubkeys: [], privateOtherTags: [],
  unreadablePrivateContent, updatedAt: 1,
});
const disk = (knownPrivateContent) => ({
  publicPubkeys: [], publicOtherTags: [], privatePubkeys: [], privateOtherTags: [],
  knownPrivateContent, updatedAt: 1,
});

// ---------------------------------------------------------------------------
// REAL ENCODER OUTPUT, not a hand-built string.
//
// Both were produced by nostr-tools 2.19.4 — the library every signer in this
// app ultimately routes through — encrypting the same tag array to a throwaway
// key, and pasted here verbatim:
//
//   const tags = JSON.stringify([['p', '3bf0…459d'], ['word', 'spam']]);
//   nip04.encrypt(sk, pk, tags)
//   nip44.v2.encrypt(tags, nip44.v2.utils.getConversationKey(sk, pk))
//
// A fixture built by concatenating "some base64" + "?iv=" + "some base64"
// would be a restatement of the test's own assumption. These carry the real
// lengths, the real padding and the real alphabet distribution, which is what
// makes the `looksNip44` bounds meaningful.
// ---------------------------------------------------------------------------

const REAL_NIP04 =
  'PZmeaeRPX4bR4CfUCII1ejNbeQCX/zROg9osTUpE3XttO+Rnfh6yOumgW20eywOKr4kgI5eeT7oFLCc5YXSjd1IF'
  + 'oYzv7qJewysS92dcwaISqmVKa1BkX6zq/cUjr7Zi?iv=Ax4vUfn02wf31tmUp7qckQ==';

const REAL_NIP44 =
  'AkdMGfmtBp0MpeSx4C46VatvbsU49dfag8lGgBWWdXiHoO17s/U2qht319NrGg8/N/zGX8C1bUcby06d0t0wCfbl'
  + 'MelhXWP61waOvdXpfpMKeECrwnYJJ2M3Eyev2idTKhZiToFcASa6f/cYdH/+L0BmoUDHNu1Alva8VHQCNJx7ca2b'
  + 'F7vBzmw1TUa8orMP21I2pu6z9S5a6Zg/6uQmBFwxXA==';

const HEX = '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d';

// ---------------------------------------------------------------------------
console.log('\nthe two real ciphertexts are routed to the right signer method');
// ---------------------------------------------------------------------------
{
  checkClassify('a real NIP-04 payload', REAL_NIP04, 'nip04', { alsoNaive: true });
  checkClassify('a real NIP-44 v2 payload', REAL_NIP44, 'nip44', { alsoNaive: true });

  // The separator is the whole test, and it is exact in this direction: the
  // base64 alphabet holds no `?`, so `?iv=` inside a ciphertext is always the
  // separator and never data.
  // Exempt: the naive version keys on `?iv=` too, so it agrees here. The
  // vector is still worth keeping — it pins that the test is a SEPARATOR test
  // and not a well-formedness test. A malformed NIP-04 payload must still reach
  // nip04.decrypt and fail there, where the failure parks the blob.
  checkClassify('a NIP-04 payload with an empty IV still routes to NIP-04',
    'QUJDRA==?iv=', 'nip04', { alsoNaive: true });
}

// ---------------------------------------------------------------------------
console.log('\nplaintext is recognized BEFORE the ?iv= test — the order is the rule');
// ---------------------------------------------------------------------------
{
  // Exempt: a plaintext list with no `?iv=` in it is the one plaintext case the
  // naive order gets right. It is here as the control the trap below is
  // measured against — without it, "the trap fails naive()" says nothing about
  // whether ordinary plaintext still works.
  checkClassify('an ordinary plaintext tag array',
    JSON.stringify([['p', HEX], ['word', 'spam']]), 'plaintext', { alsoNaive: true });

  // THE TRAP. A mute list can mute the keyword `a?iv=b`, so a plaintext
  // document can contain the exact separator NIP-04 uses. A `?iv=` test placed
  // ahead of the parse sends this to a decrypt — a prompt on the user's phone,
  // for a document that needs no signer at all. This is the vector the naive
  // implementation gets wrong, and it is not hypothetical: `word` mutes hold
  // arbitrary user text.
  checkClassify('a plaintext list whose keyword mute CONTAINS "?iv="',
    JSON.stringify([['word', 'a?iv=b']]), 'plaintext');
  checkClassify('a plaintext list muting the separator itself',
    JSON.stringify([['word', '?iv=']]), 'plaintext');

  // An empty private list is a real state — someone unmuted everyone — and it
  // is plaintext, not unknown. `every` is vacuously true here on purpose.
  checkClassify('an empty tag array', '[]', 'plaintext', { alsoNaive: true });

  // Whitespace around the document is what a hand-edited event looks like.
  // Exempt: the naive version trims before its `[` test too. Kept because the
  // real implementation reaches this through JSON.parse rather than a prefix
  // test, and a future "optimization" to a prefix test would have to keep it.
  checkClassify('leading whitespace does not defeat the parse',
    `  ${JSON.stringify([['p', HEX]])}`, 'plaintext', { alsoNaive: true });
}

// ---------------------------------------------------------------------------
console.log('\na document we only half understand is UNKNOWN, never plaintext');
// ---------------------------------------------------------------------------
{
  // This is the strictness that protects the WRITE path. `["hello"]` is not a
  // tag array; reading it as an empty plaintext list would licence republishing
  // over it, which is the one way classification can destroy data.
  checkClassify('a JSON array of strings is not a tag array', '["hello"]', 'unknown');
  checkClassify('a mixed array with one loose element', '[["p","x"],"loose"]', 'unknown');
  checkClassify('a JSON object', '{"p":"x"}', 'unknown');
  checkClassify('a JSON string', '"just a string"', 'unknown');
  checkClassify('a bare number', '42', 'unknown');

  // A truncated document. Reading it as plaintext would report an empty private
  // list for a list that is not empty.
  checkClassify('a truncated array does not parse and is not plaintext',
    '[["p","3bf0', 'unknown');
}

// ---------------------------------------------------------------------------
console.log('\nnothing to read is its own answer');
// ---------------------------------------------------------------------------
{
  checkClassify('empty content', '', 'unknown');
  checkClassify('whitespace-only content', '   \n ', 'unknown');
}

// ---------------------------------------------------------------------------
console.log('\nthe NIP-44 shape test refuses what it cannot be');
// ---------------------------------------------------------------------------
{
  // A NIP-44 v2 payload is base64 of version(1) || nonce(32) || ct || mac(32),
  // so at least 99 bytes — 132 base64 characters. Anything shorter is not one,
  // whatever else it is.
  checkClassify('base64 far too short to be a NIP-44 payload',
    'QUJDRUZHSA==', 'unknown');
  checkClassify('base64 one character under the 132 floor',
    `A${'B'.repeat(130)}`, 'unknown');

  // The version byte 0x02 has six leading zero bits, so a v2 payload ALWAYS
  // base64-encodes to a leading "A". A payload that does not is some other
  // version, which no signer here can open anyway.
  checkClassify('a long base64 blob that does not start with the v2 version byte',
    `B${REAL_NIP44.slice(1)}`, 'unknown');

  // NIP-44 reserves a leading `#` for a future non-base64 encoding.
  checkClassify('the reserved "#" future-format prefix',
    `#${REAL_NIP44.slice(1)}`, 'unknown');

  // Hex is the shape somebody reaches for when they assume a ciphertext is hex.
  checkClassify('a long hex string is not base64', HEX.repeat(3), 'unknown');

  // Padding that cannot be right. Base64 comes in whole quanta.
  checkClassify('base64 whose length is not a multiple of four',
    `A${'B'.repeat(132)}`, 'unknown');
}

// ---------------------------------------------------------------------------
console.log('\nparseMuteTags — a decrypt that "worked" can still hand back rubbish');
// ---------------------------------------------------------------------------
{
  checkParse('an ordinary tag array',
    JSON.stringify([['p', HEX], ['word', 'spam']]),
    [['p', HEX], ['word', 'spam']], { alsoNaive: true });

  // Exempt: both return []. It is here to pin the DIFFERENCE from the object
  // case below — an empty array is a real state (someone unmuted everyone) and
  // must NOT be folded into the null that parks the blob.
  checkParse('an empty array is an empty list, not a failure', '[]', [], { alsoNaive: true });

  // Carry what you can't read, one level down: a loose element belongs to a
  // writer newer or older than us, and refusing the whole document over it
  // would park a list we otherwise understand.
  // Exempt: the shipping code already filtered loose elements, and that half was
  // right. This vector is what stops the null-for-non-arrays fix below from
  // being over-applied to a document we DO understand.
  checkParse('a loose element is dropped, not fatal',
    '[["p","aa"],"loose",["word","x"]]', [['p', 'aa'], ['word', 'x']], { alsoNaive: true });

  // THE ONE THAT COSTS DATA. A top level that is not an array is what a decrypt
  // against the wrong key looks like. It must be null so the caller PARKS the
  // ciphertext; the shipping code returned an empty list and left the blob
  // unparked, and the next republish wrote `content: ''` over another client's
  // private mutes.
  checkParse('an object is null, so the caller parks the blob', '{"p":"x"}', null);
  checkParse('a string is null', '"hello"', null);
  checkParse('a number is null', '42', null);
  checkParse('null is null', 'null', null);
  checkParse('broken JSON is null', '[["p","aa"]', null);
  checkParse('an empty plaintext is null', '', null);
}

// ---------------------------------------------------------------------------
console.log('\na private half is reused only when it is byte-for-byte the same document');
// ---------------------------------------------------------------------------
//
// WHY THIS EARNS VECTORS. Answering true here licences two things at once:
// suppressing <MutesSyncNotice>, and — because the caller then drops the park —
// republishing the private half from THIS device's decoded entries instead of
// round-tripping the blob. Both are correct on the document we actually read
// and destructive on any other. So the only safe answer is exact equality, and
// the failure is silent in both directions: too strict is a notice that will not
// go away, too loose is another client's private mute list overwritten on their
// device with no undo.
// ---------------------------------------------------------------------------
{
  checkOpened('the same ciphertext we decoded last time',
    wire(REAL_NIP44), disk(REAL_NIP44), true, { alsoNaive: true });

  // THE ONE THAT MATTERS. Another client rewrote the private half, so the bytes
  // differ and this device's plaintext describes a document that is gone.
  // Answering true here would republish our stale entries over their new ones.
  checkOpened('a ciphertext another client rewrote since',
    wire(REAL_NIP04), disk(REAL_NIP44), false);

  // Encryption is non-deterministic, so a re-encryption of the SAME entries is a
  // different string — and we have no way to tell it from somebody else's edit.
  checkOpened('the same list re-encrypted under a fresh nonce',
    wire(REAL_NIP44), disk(REAL_NIP44.replace('AkdMGfmt', 'AkdMGfmu')), false);

  // A prefix, a truncation and a length match are each a way somebody might
  // "optimize" the comparison. All three must answer false.
  checkOpened('a cached value that is a prefix of the wire blob',
    wire(REAL_NIP44), disk(REAL_NIP44.slice(0, 140)), false);
  checkOpened('a wire blob that is a prefix of the cached value',
    wire(REAL_NIP44.slice(0, 140)), disk(REAL_NIP44), false);

  // Nothing parked: either there is no private half or the caller just read it.
  // Both are already handled without this predicate, and answering true would
  // let a cached claim speak for a read that never happened.
  checkOpened('no private half on the wire at all', wire(undefined), disk(REAL_NIP44), false);
  // Exempt: naive() also answers false, because an empty cached string is
  // falsy. Kept because it pins the early return on the WIRE side — a `''` blob
  // must never be treated as a document, whatever the cache says.
  checkOpened('an empty parked blob', wire(''), disk(''), false, { alsoNaive: true });

  // This device has never opened anything. The notice is correct here.
  // Exempt: naive() gets this one right too. It is the ordinary first-run state
  // and the notice depends on it, so it is here as the control the vectors above
  // are measured against.
  checkOpened('a parked blob and no cached plaintext',
    wire(REAL_NIP44), disk(undefined), false, { alsoNaive: true });

  // A cache written by an older build, or half-cleared by an eviction, carries a
  // non-string where the field should be. It must read as "we know nothing",
  // never as a truthy claim.
  checkOpened('a cached field that is not a string',
    wire(REAL_NIP44), { ...disk(undefined), knownPrivateContent: true }, false);
}

// ---------------------------------------------------------------------------
console.log('\na block is a change, put into the list the relays hold');
// ---------------------------------------------------------------------------
//
// kind:10000 is one replaceable event that several apps write, with no undo. Each vector
// here is a list that would lose somebody, or a block that would vanish, under the rule
// this app had until 2026-12-21: the newer of two whole copies wins. `result` is what a
// publish would carry: everybody, sorted, and what still waits.
{
  const list = (at, pub = [], priv = [], over = {}) => ({ publicPubkeys: pub, publicOtherTags: [], privatePubkeys: priv, privateOtherTags: [], updatedAt: at, ...over });
  const edits = (at, add = [], remove = []) => ({ at, add, remove });
  const open = (content) => ({ privateCipher: 'nip44', knownPrivateContent: content });

  checkReconcile('a newer list from another app, and a block pressed here: both are in',
    [list(20, ['mine', 'theirs']), list(10, ['mine']), edits(10, ['new'])],
    { all: ['mine', 'new', 'theirs'], at: 20, add: ['new'], remove: [] });
  checkReconcile('...and the same with a copy an older build saved with the block inside it',
    [list(20, ['mine', 'theirs']), list(30, ['mine'], ['new']), null],
    { all: ['mine', 'new', 'theirs'], at: 20, add: ['new'], remove: [] });
  checkReconcile('an unblock takes one person out, not the ones added elsewhere',
    [list(20, ['a', 'b', 'theirs']), list(10, ['a', 'b']), edits(10, [], ['b'])],
    { all: ['a', 'theirs'], at: 20, add: [], remove: ['b'] });
  checkReconcile('a read that came without the newest list: the saved copy stays',
    [list(10, ['a']), list(20, ['a', 'theirs']), edits(20, ['new'])],
    { all: ['a', 'new', 'theirs'], at: 20, add: ['new'], remove: [] });
  checkReconcile('the relays have none and this device knows one: it stays, and is not a change',
    [null, list(20, ['a'], ['b'], open('x')), edits(20)],
    { all: ['a', 'b'], at: 20, add: [], remove: [] }, { alsoNaive: true });
  checkReconcile('an old build\'s first private block, never sent: it still goes out',
    [null, list(20, [], ['new']), null],
    { all: ['new'], at: 20, add: ['new'], remove: [] });
  checkReconcile('a newer copy without the private entries this signer could not encrypt',
    [list(20, ['a']), list(10, ['a'], ['kept']), null, true],
    { all: ['a', 'kept'], at: 20, add: ['kept'], remove: [] });
  checkReconcile('a change the newer list already carries is done',
    [list(20, ['a'], ['new'], open('y')), list(10, ['a']), edits(10, ['new'], ['gone'])],
    { all: ['a', 'new'], at: 20, add: [], remove: [] });
  checkReconcile('a half that stayed shut: its old entries still filter, its bytes go along, the block waits',
    [list(20, ['a'], [], { unreadablePrivateContent: 'z', privateCipher: 'nip44' }), list(10, ['a'], ['p'], open('x')), edits(10, ['new'])],
    { all: ['a', 'new', 'p'], at: 20, add: ['new'], remove: [], shut: 'z' });
  checkReconcile('the same bytes this device opened before: the half is open',
    [list(20, ['a'], [], { unreadablePrivateContent: 'x', privateCipher: 'nip44' }), list(20, ['a'], ['p'], open('x')), edits(20, ['new'])],
    { all: ['a', 'new', 'p'], at: 20, add: ['new'], remove: [] });
  checkReconcile('...also in an older build\'s copy with a block inside it: the block is still sent',
    [list(20, ['a'], [], { unreadablePrivateContent: 'x', privateCipher: 'nip44' }), list(30, ['a'], ['p', 'new'], open('x')), null],
    { all: ['a', 'new', 'p'], at: 20, add: ['p', 'new'], remove: [] });

  checkWritable('an open half takes every change', [list(1, ['a']), edits(1, ['n'], ['a', 'p']), false], [['n'], ['a', 'p']], { alsoNaive: true });
  checkWritable('a sealed half takes only a public person\'s leaving', [list(1, ['a']), edits(1, ['n'], ['a', 'p']), true], [[], ['a']]);

  const shutHalf = list(20, ['a'], ['p'], { unreadablePrivateContent: 'z', privateCipher: 'nip44' });
  checkWaits('a block waits for a shut half', [shutHalf, edits(20, ['new'])], true, { alsoNaive: true });
  checkWaits('so does the unblock of somebody last seen in it', [shutHalf, edits(20, [], ['p'])], true, { alsoNaive: true });
  checkWaits('the unblock of a public person does not', [shutHalf, edits(20, [], ['a'])], false);
  checkWaits('an open half: nothing waits for it', [list(20, ['a'], ['p']), edits(20, ['new'])], false);

  checkPress('block, then unblock: the last press wins', [[['x', true], ['x', false]]], [[], ['x']]);
  checkPress('unblock, then block again', [[['x', false], ['x', true]]], [['x'], []]);

  const ask = (over) => ({ found: 20, known: 10, listed: 5, reached: 5, answered: 5, last: false, ...over });
  checkMay('a newer list, everybody answered', ask(), true, { alsoNaive: true });
  checkMay('nothing answered', ask({ found: null, answered: 0, reached: 0 }), false, { alsoNaive: true });
  checkMay('a list, and one relay still silent: it may hold a newer one', ask({ answered: 4 }), false);
  checkMay('...on the last try it counts as down', ask({ answered: 4, last: true }), true, { alsoNaive: true });
  checkMay('a relay that is down does not stop a block', ask({ reached: 4, answered: 4 }), true, { alsoNaive: true });
  checkMay('one relay of five can be reached: its list may be an old one', ask({ reached: 1, answered: 1 }), false);
  checkMay('...on the last try it is the list there is', ask({ reached: 1, answered: 1, last: true }), true, { alsoNaive: true });
  checkMay('an older list than the known one: the relay with the newest is not here', ask({ found: 5, reached: 4, answered: 4, last: true }), false);
  checkMay('no list where one is known, a relay down', ask({ found: null, reached: 4, answered: 4, last: true }), false);
  checkMay('...and every relay says that it is gone', ask({ found: null }), true, { alsoNaive: true });
  checkMay('a first list, one relay down, not the last try', ask({ found: null, known: 0, reached: 4, answered: 4 }), false);
  checkMay('...on the last try most of them is enough', ask({ found: null, known: 0, reached: 4, answered: 4, last: true }), true, { alsoNaive: true });
  checkMay('a first list from one relay of five', ask({ found: null, known: 0, reached: 1, answered: 1, last: true }), false);
  checkMay('one of two is not most', ask({ found: null, known: 0, listed: 2, reached: 1, answered: 1, last: true }), false);
}

// ---------------------------------------------------------------------------
console.log('\nevery vector fails against the obvious wrong implementation');
// ---------------------------------------------------------------------------
{
  // One naive per recorded kind, and each is the version somebody would
  // actually write — not a strawman. Both pass every ordinary case.
  const naive = {
    // Look for the NIP-04 separator, then guess from the first character. This
    // is the natural order (cheapest test first) and it is exactly backwards:
    // a `word` mute holding "?iv=" is routed to a decrypt, which on a
    // phone-hosted signer is a prompt the user did not ask for and cannot
    // satisfy. It also calls every non-`[` blob NIP-44, so an empty string, a
    // truncated payload and a hex string all become decrypt attempts.
    classify: (content) => {
      if (content.includes('?iv=')) return 'nip04';
      return content.trim().startsWith('[') ? 'plaintext' : 'nip44';
    },
    // What lib/nostr/mutes.ts shipped: parse, keep it if it is an array, and
    // fall back to an empty list. The empty list is the bug — it is
    // indistinguishable from "there were no private mutes", so the caller never
    // parks the blob and the next republish destroys it.
    parse: (plaintext) => {
      try {
        const p = JSON.parse(plaintext);
        return Array.isArray(p) ? p.filter((t) => Array.isArray(t)) : [];
      } catch {
        return [];
      }
    },
    // "We opened a private half once, so we know this one." The field reads as a
    // flag rather than as a claim about specific bytes, which is the natural way
    // to write it and the way that republishes our stale entries over whatever
    // another client wrote since.
    opened: (_read, cached) => !!cached.knownPrivateContent,
    // What shipped: the newer of two whole copies wins, a press is inside the copy.
    reconcile: (read, saved, edits) => {
      const mine = applyMuteEdits(saved, edits);
      const list = !read || (edits ? mine !== saved : saved.updatedAt > read.updatedAt) ? mine : read;
      return outcome({ list, edits: { at: list.updatedAt, add: [], remove: [] } });
    },
    // "There is a change, so send it."
    writable: (_list, edits) => halves(edits),
    // Two lists that never look at each other.
    press: pressAll((e, p, block) => ({ add: block ? [...(e?.add ?? []), p] : e?.add ?? [], remove: block ? e?.remove ?? [] : [...(e?.remove ?? []), p] })),
    // "Something answered, so the read worked."
    may: ({ answered }) => answered > 0,
    // "There is a change left, so it waits."
    waits: (_list, edits) => edits.add.length + edits.remove.length > 0,
  };

  const real = {
    classify: classifyMuteContent,
    parse: parseMuteTags,
    opened: privateHalfAlreadyOpened,
    reconcile: (...args) => outcome(reconcileMutes(...args)),
    writable: (...args) => halves(writableMuteEdits(...args)),
    press: pressAll(editMutes),
    may: mayWriteMutes,
    waits: waitsForPrivateHalf,
  };

  const call = (impl, v) => {
    const fn = (impl === 'real' ? real : naive)[v.kind];
    // A vector whose kind has no implementation on either side would compare
    // equal and pass silently — the exact hole this replay exists to close.
    if (!fn) return `no ${impl} implementation for kind "${v.kind}"`;
    try {
      return JSON.stringify(fn(...v.args));
      // A wrong implementation is allowed to throw where the real one returns.
      // That still counts as differing — it is the loudest way to be wrong.
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };

  // THE SHARED REPLAY. See `scripts/replay-vectors.mjs` — an
  // `{ alsoNaive: true }` vector used to have its `differs` result discarded, so
  // the exemption hid exactly what it was granted to protect.
  replayVectors({ vectors, invoke: call, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// ---------------------------------------------------------------------------
console.log('\nmute-state.ts stays loadable under plain Node');
// ---------------------------------------------------------------------------
{
  // The arrangement this whole script depends on: it imports the REAL module,
  // so the module must keep resolving under `node --experimental-strip-types`.
  // See scripts/import-free.mjs for why a type-only relative import counts —
  // and note that this is also why MuteCipher lives in mute-state.ts beside
  // MuteListState rather than in a leaf of its own.
  const problems = importFreeProblems('lib/nostr/mute-state.ts');
  if (problems.length) { explainImportFree('lib/nostr/mute-state.ts', problems); failures += problems.length; }
  else console.log('  ok    lib/nostr/mute-state.ts has no imports that plain Node cannot resolve');
}

// ---------------------------------------------------------------------------
console.log('\nevery replaceable event of the person is published with its owner (#785)');
// ---------------------------------------------------------------------------
{
  // One missing `owner` lets another account's signature replace that account's
  // own follows, profile, backup or settings, with no undo.
  for (const f of ['mutes', 'favorites', 'follows', 'profile', 'wallet-backup', 'settings-backup', 'site-settings-note', 'now-playing', 'queue-list', 'bookmark-list', 'playlists', 'value-playback', 'quiet-record-run']) {
    const src = readFileSync(`lib/nostr/${f}.ts`, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    const calls = src.split('signAndPublish(').slice(1).map((rest) => {
      let depth = 1; let i = 0;
      for (; i < rest.length && depth; i += 1) depth += rest[i] === '(' ? 1 : rest[i] === ')' ? -1 : 0;
      return rest.slice(0, i);
    });
    const bare = calls.filter((c) => !/\{[^{}]*\bowner\b[^{}]*\}\s*,?\s*\)$/.test(c));
    if (!calls.length || bare.length) { failures += 1; console.error(`  FAIL  ${f}.ts: ${bare.length} of ${calls.length} signAndPublish calls name no owner`); }
    else console.log(`  ok    ${f}.ts: ${calls.length} call(s), each with its owner`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nevery text the person encrypts to themselves goes through encryptForOwner');
// ---------------------------------------------------------------------------
{
  // `owner` checks the SIGNATURE. A text that another account encrypted between
  // the two prompts passes it, and replaces a copy the person could open.
  for (const f of ['mutes', 'favorites', 'wallet-backup', 'settings-backup', 'site-settings-note', 'now-playing', 'queue-list', 'bookmark-list']) {
    const src = readFileSync(`lib/nostr/${f}.ts`, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    if (/\.encrypt\(/.test(src) || !/await encryptForOwner\(/.test(src)) { failures += 1; console.error(`  FAIL  ${f}.ts encrypts past encryptForOwner`); }
    else console.log(`  ok    ${f}.ts`);
  }
}

if (failures) {
  console.error(`\n${failures} mute check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll mute checks passed.');
