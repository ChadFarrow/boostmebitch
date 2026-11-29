// Pins `isApprovalPending` — the predicate that decides whether a NIP-46
// rejection may be RE-ISSUED.
//
// Usage:
//   npm run check:nip46error
//
// Run it after ANY edit to lib/nostr/nip46-errors.ts.
//
// WHY THIS EARNS A CHECK SCRIPT. Clave (iOS) answers a request with
// `permission denied` FIRST and delivers the real result on the same request id
// once the user approves. nostr-tools 2.19.4 settles on the first response, so
// without a retry every signature after sign-in fails — the boost note, the
// favorites publish, the mute publish. `lib/nostr/bunker.ts` re-issues on this
// predicate, and both directions of getting it wrong are invisible from the
// screen:
//
//   under-match   a Clave user's publishes keep failing, and the failure is
//                 indistinguishable from a signer that refused. One phrasing
//                 dropped from the list is enough.
//   OVER-match    a DIFFERENT signer's terminal "no" — nsec.app, Amber as a
//                 bunker — becomes a 60-second wait for an approval that is
//                 never coming, while the user watches a spinner. This is the
//                 expensive direction and it is why the must-still-work half
//                 below is not decoration.
//
// THE DISCRIMINATOR IS THE TYPE, NOT THE TEXT, and that is the part that will
// be "simplified" away. nostr-tools 2.19.4 (`lib/esm/nip46.js`) rejects with the
// signer's error STRING, unwrapped; every other rejection on that path is an
// `Error` — `bunker.ts`'s own `withTimeout`, "this signer is not open anymore",
// and the `AggregateError` from `Promise.any(pool.publish(...))`. An `Error`
// whose message happens to read "permission denied" is a LOCAL fault wearing
// the remote answer's words, and retrying it papers over a real disconnect. The
// `naive()` control at the bottom is exactly that mistake — a text-only matcher
// — and is asserted to disagree with the shipping predicate.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module.
// `bunker.ts` itself can never be checked this way (it imports `nostr-tools`
// and touches browser globals), which is the whole reason the predicate was
// split into an import-free leaf. Keep that leaf import-free.

import {
  APPROVAL_PENDING_PATTERNS,
  holdErrorsForResult,
  isApprovalPending,
  isHeldListenerTable,
  isRequestTooLarge,
  NIP46_ERROR_GRACE_MS,
  nip46RequestBytes,
  nip46RequestFits,
  NIP46_MAX_REQUEST_BYTES,
  restoreRefusal,
} from '../lib/nostr/nip46-errors.ts';
import { readFileSync } from 'node:fs';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import {
  getErrorMessage,
  plainSignerText,
  SIGNER_LINK_CLOSED_TEXT,
  SIGNER_NO_ANSWER_TEXT,
} from '../lib/util.ts';

let failures = 0;

function check(label, actual, expected) {
  if (actual === expected) {
    console.log(`  ok    ${label}`);
    return true;
  }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${expected}\n          actual   ${actual}`);
  return false;
}

function section(name) {
  console.log(`\n${name}`);
}

// The naive version: match the TEXT of anything, however it arrived. It is what
// you write if you read only the regex list and not the type test above it.
function naive(e) {
  const text = typeof e === 'string' ? e : (e && e.message) || '';
  return APPROVAL_PENDING_PATTERNS.some((re) => re.test(text));
}

// Every vector is recorded as a CALL so the naive replay below cannot silently
// skip one. `alsoNaive: true` marks the vectors the naive version is allowed to
// agree on — see the replay section.
const vectors = [];
function vec(label, input, expected, opts = {}) {
  vectors.push({ label, input, expected, ...opts });
  check(label, isApprovalPending(input), expected);
}

// ---------------------------------------------------------------------------
section('A bare string off the wire, in a phrasing that means "still asking"');
// ---------------------------------------------------------------------------
{
  // Five from Clave's own reference web client (DocNR/clave-casa,
  // src/lib/signer.ts). Not invented here.
  vec('permission denied', 'permission denied', true, { alsoNaive: true });
  vec('permission not granted', 'permission not granted', true, { alsoNaive: true });
  vec('not authorized', 'not authorized', true, { alsoNaive: true });
  vec('awaiting approval', 'awaiting approval', true, { alsoNaive: true });
  vec('queued for approval', 'queued for approval', true, { alsoNaive: true });

  // THE SIXTH CAME OFF A PHONE, NOT OUT OF THAT FILE — which is why it is
  // called out rather than appended. The sign-in reported "no permission" while
  // Clave's Recent Activity showed the same call succeeding. That was read as
  // Clave answering with an error first; it was AMBER, holding the same key on
  // another device, answering a client it was never paired with (its
  // `BunkerResponse(id, "", "no permission")`). The section "Two signer apps,
  // one key" below pins the fix for that race. The pattern stays: when ONLY
  // such an app answers, the call should reach the approval loop and its Stop
  // waiting control. When a signer produces a phrasing that is missing, add the
  // observed string — never loosen a pattern above into a token that would
  // have swept it up along with everything else.
  vec('no permission', 'no permission', true, { alsoNaive: true });
  vec('no permission, as a sentence',
    'get_public_key: no permission for this client', true, { alsoNaive: true });

  // Case and surrounding prose must not matter — a signer writes a sentence,
  // not a token.
  vec('case-insensitive', 'Permission Denied', true, { alsoNaive: true });
  vec('embedded in a sentence',
    'request 7f3a: permission denied by user policy', true, { alsoNaive: true });
  vec('surrounded by whitespace', '  permission denied\n', true, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('MUST STILL WORK: a rejection that is not an answer is never retried');
// ---------------------------------------------------------------------------
{
  // THE vector of this script. An Error is a LOCAL fault — our timeout, a dead
  // transport, a publish that reached nobody. Retrying it hides a real
  // disconnect behind a minute of waiting, and the reconnect banner never
  // appears. The message is deliberately the exact phrase that fires above:
  // only the TYPE separates them.
  vec('an Error whose message reads "permission denied"',
    new Error('permission denied'), false);
  vec('bunker.ts\'s own timeout',
    new Error('Bunker sign_event timed out after 30000ms'), false);
  vec('nostr-tools\' closed transport',
    new Error('this signer is not open anymore'), false);
  vec('a publish that no relay accepted',
    new AggregateError([new Error('refused')], 'All promises were rejected'), false);

  // A signer that answered "no" and meant it. These are the wrong-direction
  // cost: each must fail FAST, not after the approval budget.
  vec('a terminal refusal in other words', 'user rejected the request', false);
  vec('an unsupported method', 'unsupported method: nip44_decrypt', false);
  vec('a cipher it could not read', 'nip04_decrypt failed: Invalid base64', false);
  vec('a bare "denied"', 'denied', false);
  vec('a bare "error"', 'error', false);
  vec('a bare "pending"', 'pending', false);

  // Nothing at all.
  vec('an empty string', '', false);
  vec('whitespace only', '   \n ', false);
  vec('null', null, false);
  vec('undefined', undefined, false);
  vec('an object with a message field', { message: 'permission denied' }, false);
  vec('a number', 42, false);
}

// ---------------------------------------------------------------------------
section('The naive text-only matcher is replayed over EVERY vector');
// ---------------------------------------------------------------------------
{
  // Total, not a hand-written second list: a vector cannot be added without
  // being proved against the control. Vectors marked alsoNaive are the ones the
  // naive version is allowed to get right — it agrees on all ten of them,
  // which is exactly why this bug would survive a review.
  let disagreements = 0;
  let exempted = 0;
  for (const v of vectors) {
    const n = naive(v.input);
    if (n === v.expected) {
      if (v.alsoNaive) { exempted += 1; continue; }
      // Agreeing on a vector it was not exempted for is fine in itself; what
      // must not happen is the naive version agreeing EVERYWHERE.
      continue;
    }
    disagreements += 1;
  }
  check('every vector was replayed', vectors.length > 0, true);
  check('the naive matcher agrees on the ten it is exempted for', exempted, 10);
  check('...and is caught by at least one must-still-work vector',
    disagreements > 0, true);
  // Name the specific one, so a future edit that deletes it is visible.
  check('specifically: it retries an Error that reads "permission denied"',
    naive(new Error('permission denied')) === true
      && isApprovalPending(new Error('permission denied')) === false,
    true);
}

// ---------------------------------------------------------------------------
section('Every surface that shows a signer failure reads it through getErrorMessage');
// ---------------------------------------------------------------------------
//
// `getErrorMessage` (lib/util.ts) is where a signer failure's text is made fit
// for a screen: it turns the bunker's `Bunker <label> timed out after <n>ms`
// and nostr-tools' closed-signer sentence into plain words. A surface that
// renders `e.message` itself shows the raw library sentence again, with no
// error anywhere — the favorites privacy dialog, the NWC backup errors and the
// favorites clean-up line did, after #731 had fixed the rest (2026-11-29).
// These files each catch a failure of a signer call (a publish, a backup's
// encrypt or decrypt) and put its text on screen. A console line is exempt:
// the raw sentence is the useful one there.
{
  const SURFACES = [
    'components/favorites-privacy.tsx',
    'components/nwc-wallet.tsx',
    'lib/nostr/favorites-hydrator.ts',
    'components/favorites-page.tsx',
    'components/nostr-auth/sign-in-modal.tsx',
    'components/nostr-auth/account-menu.tsx',
    'components/boost-modal/index.tsx',
    'components/boost-all-modal.tsx',
    'components/profile-editor.tsx',
    'components/nostr-note-card.tsx',
    'components/live-chat.tsx',
    'components/episode-social-thread.tsx',
    'components/episode-nostr-feed.tsx',
  ];
  const RAW = [
    /\(\s*\w+\s+as\s+Error\s*\)\s*\?\.\s*message/,
    /\b(\w+)\s+instanceof\s+Error\s*\?\s*\1\.message\b/,
  ];
  const rawLines = (text) => text.split('\n')
    .map((line, i) => ({ n: i + 1, line }))
    .filter(({ line }) => !/console\.(warn|error|log|info)/.test(line) && RAW.some((re) => re.test(line)));
  for (const file of SURFACES) {
    const found = rawLines(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    for (const { n, line } of found) console.error(`          ${file}:${n}  ${line.trim()}`);
    check(`${file}: no error text rendered without getErrorMessage`, found.length, 0);
  }
  // The scan bites: the lines it was written against (main before this
  // section) are caught, and the shapes that must stay legal are not.
  const OLD = [
    "      setError((e as Error)?.message ?? 'Something went wrong.');",
    "      setErr(`Backup failed: ${e instanceof Error ? e.message : 'unknown error'}`);",
    "        const msg = e instanceof Error ? e.message : String(e);",
    "        return `nothing removed — ${(e as Error)?.message ?? e}`;",
  ];
  for (const line of OLD) check(`caught: ${line.trim()}`, rawLines(line).length, 1);
  const LEGAL = [
    "      setErr(`Backup failed: ${getErrorMessage(e, 'unknown error')}`);",
    "      console.warn('[favorites] publish failed:', (e as Error)?.message ?? e);",
    "  return e instanceof Error && /invalid plaintext size/i.test(e.message);",
    "      setRefusal(r.kind === 'refused' ? r.message : null);",
  ];
  for (const line of LEGAL) check(`legal: ${line.trim()}`, rawLines(line).length, 0);
}

// ---------------------------------------------------------------------------
section('How big a NIP-46 request may be, and what it costs to measure it wrong');
// ---------------------------------------------------------------------------
//
// THE FAULT THIS PINS. NIP-44 v2 caps one plaintext at 65535 bytes, so a
// NIP-46 request past that is refused by nostr-tools before any relay is
// contacted — a local `Error`, which `bunker.ts` used to read as a dead
// transport and answer with "Signer disconnected — your iPhone may have
// suspended the relay link." Only ONE thing this app signs gets near it: a
// NIP-02 kind:3, the user's entire follow list in one event, at 77
// request-bytes per pubkey. Reported from an iPhone on Clave AND on Primal for
// the same tap, which is the tell — the throw is on this side of the wire.
//
// BOTH DIRECTIONS COST SOMETHING REAL, which is why the must-still-work half
// below is half of it:
//
//   under-measure   a request that cannot be sent is sent anyway, throws inside
//                   the library, and the user is told their signer is gone.
//   OVER-measure    a follow list that WOULD have signed is refused, and the
//                   refusal names a limit the user has not reached. There is no
//                   retry past it, so this is the expensive direction.
{
  const hex = (i) => i.toString(16).padStart(64, '0');
  // Built as the WIRE, not as a struct: this is exactly what nostr-tools'
  // `sendRequest('sign_event', [JSON.stringify(event)])` puts on the wire, so
  // the vectors carry the double-JSON escaping that is the whole subtlety.
  const kind3 = (n, content = '') => JSON.stringify({
    kind: 3,
    created_at: 1789000000,
    tags: Array.from({ length: n }, (_, i) => ['p', hex(i)]),
    content,
  });

  const sizeVectors = [];
  function sizeVec(label, call, expected, opts = {}) {
    sizeVectors.push({ label, call, expected, ...opts });
    check(label, nip46RequestFits(call.method, call.params), expected);
  }

  check('the ceiling is NIP-44 v2\'s u16 plaintext length', NIP46_MAX_REQUEST_BYTES, 65535);

  // THE BOUNDARY, MEASURED RATHER THAN ASSUMED. 849 is what a real
  // `nip44.encrypt` accepts and 850 is what it throws on — verified against
  // nostr-tools 2.19.4 itself, then written down here. If a version bump moves
  // the padding scheme these two numbers are where it shows.
  sizeVec('849 follows fits', { method: 'sign_event', params: [kind3(849)] }, true, { alsoNaive: true });
  sizeVec('850 follows does not', { method: 'sign_event', params: [kind3(850)] }, false);
  // The same list with a legacy relay-list `content`, which kind:3 carries and
  // this app preserves byte for byte. It costs follows.
  sizeVec('836 follows + a 1 KB content fits',
    { method: 'sign_event', params: [kind3(836, 'x'.repeat(1000))] }, true, { alsoNaive: true });
  sizeVec('837 follows + a 1 KB content does not',
    { method: 'sign_event', params: [kind3(837, 'x'.repeat(1000))] }, false);

  // MUST STILL WORK: everything else this app signs is nowhere near it, and a
  // guard that refused any of these would be worse than the bug it replaced.
  sizeVec('a boost note', { method: 'sign_event', params: [JSON.stringify({
    kind: 1, created_at: 1789000000, tags: [['t', 'v4v']], content: 'boosted 100 sats',
  })] }, true, { alsoNaive: true });
  sizeVec('a 200-entry favourites list', { method: 'sign_event', params: [JSON.stringify({
    kind: 10333, created_at: 1789000000, content: '',
    tags: Array.from({ length: 200 }, (_, i) => ['i', `podcast:guid:${hex(i)}`]),
  })] }, true, { alsoNaive: true });
  sizeVec('a 62-entry mute list', { method: 'sign_event', params: [JSON.stringify({
    kind: 10000, created_at: 1789000000, content: '',
    tags: Array.from({ length: 62 }, (_, i) => ['p', hex(i)]),
  })] }, true, { alsoNaive: true });
  sizeVec('an ordinary nip44 encrypt', { method: 'nip44_encrypt', params: [hex(1), 'hello'] }, true, { alsoNaive: true });

  // BYTES, NEVER `.length`. One emoji is one UTF-16 unit pair and four UTF-8
  // bytes, so a payload can be half the cap by `.length` and over it on the
  // wire. Nothing in this app writes 20k emoji, but the profile editor and the
  // boost note both hand user text to a signer, and the failure would land as
  // "your signer is gone" exactly like the kind:3 one did.
  sizeVec('20,000 emoji: under the cap by .length, over it in bytes',
    { method: 'nip44_encrypt', params: [hex(1), '\u{1F680}'.repeat(20000)] }, false);

  // The unit the guard actually reports, so a message quoting it cannot drift
  // from what it measured.
  check('a request is measured including its envelope',
    nip46RequestBytes('sign_event', [kind3(849)]) > 65000
      && nip46RequestBytes('sign_event', [kind3(849)]) <= 65535, true);

  // -------------------------------------------------------------------------
  // The naive version: measure the EVENT, and measure it in `.length`. It is
  // what you write from the method name alone, without reading that NIP-46
  // nests the event as a STRING — so every `"` is re-escaped and the real
  // request is ~5.6% bigger than the document you measured.
  function naiveSize(call) {
    return call.params.join('').length <= NIP46_MAX_REQUEST_BYTES;
  }
  let disagreements = 0;
  let exempted = 0;
  for (const v of sizeVectors) {
    const n = naiveSize(v.call);
    if (n === v.expected) { if (v.alsoNaive) exempted += 1; continue; }
    disagreements += 1;
  }
  check('every size vector was replayed', sizeVectors.length, 9);
  check('the naive measure agrees on the six it is exempted for', exempted, 6);
  check('...and is caught by at least one must-still-work vector', disagreements > 0, true);
  check('specifically: it waves through 850 follows, which nostr-tools throws on',
    naiveSize({ method: 'sign_event', params: [kind3(850)] }) === true
      && nip46RequestFits('sign_event', [kind3(850)]) === false, true);
}

// ---------------------------------------------------------------------------
section('MUST STILL WORK: only the encrypt-side refusal counts as "too large"');
// ---------------------------------------------------------------------------
{
  // The one message nostr-tools 2.19.4 raises, verbatim from `writeU16BE`.
  check('nostr-tools refusing to encrypt the request',
    isRequestTooLarge(new Error('invalid plaintext size: must be between 1 and 65535 bytes')), true);

  // OVER-MATCHING IS THE EXPENSIVE DIRECTION HERE TOO, and it is expensive in a
  // way the approval list is not: anything this predicate claims is NOT allowed
  // to mark the transport stale, so a real disconnect wearing one of these
  // words would leave the reconnect banner down and the user with no way back.
  check('an oversized payload arriving the OTHER way',
    isRequestTooLarge(new Error('invalid padding')), false);
  check('a relay refusing a large event',
    isRequestTooLarge(new AggregateError([new Error('invalid: event too large')], 'All promises were rejected')), false);
  check('our own timeout',
    isRequestTooLarge(new Error('Bunker sign_event timed out after 30000ms')), false);
  check('a closed transport',
    isRequestTooLarge(new Error('this signer is not open anymore')), false);
  // The type test, same as everywhere else in this file: a bare string is the
  // SIGNER talking, and a signer quoting our sentence back is not this fault.
  check('the same sentence as a bare string off the wire',
    isRequestTooLarge('invalid plaintext size: must be between 1 and 65535 bytes'), false);
  check('null', isRequestTooLarge(null), false);
  check('an object with a message field',
    isRequestTooLarge({ message: 'invalid plaintext size' }), false);
}

// ---------------------------------------------------------------------------
section('What a signer failure SAYS on screen: two library sentences in plain words');
// ---------------------------------------------------------------------------
//
// Every surface reads a signer failure through `getErrorMessage` (lib/util.ts),
// which runs `plainSignerText` over an Error's message. Two shapes only, both
// anchored: our own `withTimeout` sentence and nostr-tools 2.19.4's closed-
// signer sentence (lib/esm/nip46.js). Everything else passes through, above all
// a signer's own refusal, which arrives as a bare STRING and is quoted.
{
  const TRANSLATED = [
    ['Bunker sign_event kind:1 timed out after 30000ms', SIGNER_NO_ANSWER_TEXT],
    ['Bunker sign_event kind:10333 timed out after 30000ms', SIGNER_NO_ANSWER_TEXT],
    ['Bunker connect timed out after 30000ms', SIGNER_NO_ANSWER_TEXT],
    ['Bunker get_public_key timed out after 90000ms', SIGNER_NO_ANSWER_TEXT],
    ['Bunker nip44_decrypt timed out after 30000ms', SIGNER_NO_ANSWER_TEXT],
    ['Bunker ping timed out after 10000ms', SIGNER_NO_ANSWER_TEXT],
    ['this signer is not open anymore, create a new one', SIGNER_LINK_CLOSED_TEXT],
  ];
  // MUST STILL PASS THROUGH, word for word.
  const UNTOUCHED = [
    'Spark connection timed out — check your network and try again',
    'nip44 decrypt timed out',
    'value playback receipt timed out',
    'Subscription closed before connection was established.',
    'Pairing limit reached. Unpair a client in Clave first.',
    'user rejected',
    'no permission',
    'publish timed out',
    'Bunker sign_event kind:1 timed out after 30000ms — and more',
    'Error: Bunker sign_event kind:1 timed out after 30000ms',
    'this signer is not open anymore',
    'Bunker sign_event timed out',
  ];
  for (const [raw, want] of TRANSLATED) {
    check(`"${raw}" → "${want}"`, plainSignerText(raw), want);
    check('...and through getErrorMessage from an Error', getErrorMessage(new Error(raw), 'x'), want);
  }
  for (const raw of UNTOUCHED) check(`untouched: "${raw}"`, plainSignerText(raw), raw);
  // A signer's own words arrive as a STRING (nip46.js rejects with the error
  // text); they are quoted, so even a string with a translated SHAPE stays.
  check('a bare string is never translated, whatever it says',
    getErrorMessage('Bunker connect timed out after 30000ms', 'x'), 'Bunker connect timed out after 30000ms');
  check('the words claim no more than a timeout proves', /nothing|not signed|failed to sign/i.test(SIGNER_NO_ANSWER_TEXT), false);

  // The naive matcher — an unanchored /timed out/ — would rewrite Spark's,
  // a decrypt's and a publish's own sentences. It must disagree with the
  // shipping one on at least those.
  const naive = (m) => (/timed out/.test(m) ? SIGNER_NO_ANSWER_TEXT : m);
  const naiveWrong = UNTOUCHED.filter((m) => naive(m) !== m);
  check('the naive unanchored /timed out/ rewrites sentences that are not ours', naiveWrong.length >= 5, true);
}

// ---------------------------------------------------------------------------
section('Two signer apps, one key: a result beats an error on the same id');
// ---------------------------------------------------------------------------
//
// THE FAULT THIS PINS. A NIP-46 request is addressed to the user's pubkey, so
// every signer app holding that key answers it. One never paired with this
// client answers with an ERROR — Amber's `no permission` — and nostr-tools
// 2.19.4 settles on the first answer and deletes the listener, so the faster
// app decides the call. Reported 2026-11-01: Amber beat Clave on every request
// and the account menu sat on "asked 5×" over a signer that had answered.
//
// The DISPATCHER below is nostr-tools 2.19.4's own (`lib/esm/nip46.js`,
// `setupSubscription`'s onevent), transcribed: `if (error) reject; else if
// (result) resolve; delete listeners[id]`. The shipping patch does not touch it
// — it wraps the TABLE under it — so the replay drives the real
// `holdErrorsForResult` through the library's exact sequence of calls.
//
// BOTH DIRECTIONS COST SOMETHING:
//   no hold      the imposter wins and the real signer's answer is dropped.
//   hold forever a real refusal never reaches the user; a signer that is gone
//                stops looking gone. Hence the window, and the vectors that
//                prove an error still lands after it.
{
  const GRACE = 5000;
  const PK = 'f'.repeat(64);

  function fakeClock() {
    let now = 0;
    let seq = 0;
    const pending = new Map();
    return {
      timers: {
        set: (fn, ms) => { const h = ++seq; pending.set(h, { at: now + ms, fn }); return h; },
        clear: (h) => { pending.delete(h); },
      },
      now: () => now,
      tick(ms) {
        const until = now + ms;
        for (;;) {
          let next = null;
          for (const [h, t] of pending) if (t.at <= until && (!next || t.at < next[1].at)) next = [h, t];
          if (!next) break;
          pending.delete(next[0]);
          now = next[1].at;
          next[1].fn();
        }
        now = until;
      },
    };
  }

  // nostr-tools 2.19.4's dispatcher, verbatim in shape.
  function dispatch(listeners, id, answer) {
    const handler = listeners[id];
    if (handler) {
      if (answer.error) handler.reject(answer.error);
      else if (answer.result) handler.resolve(answer.result);
      delete listeners[id];
    }
  }

  // Steps: ['error', text] | ['result', text] | ['empty'] | ['tick', ms].
  // Returns how the caller's promise settled, when, and whether the entry is
  // still in the table at the end — a held entry that never leaves is a leak.
  function run(steps, hold) {
    const clock = fakeClock();
    const raw = {};
    const table = hold ? holdErrorsForResult(raw, GRACE, clock.timers) : raw;
    let outcome = { how: 'pending' };
    // What `sendRequest` does: `this.listeners[id] = { resolve, reject }`.
    table.r1 = {
      resolve: (v) => { if (outcome.how === 'pending') outcome = { how: 'resolve', value: v, at: clock.now() }; },
      reject: (e) => { if (outcome.how === 'pending') outcome = { how: 'reject', value: e, at: clock.now() }; },
    };
    for (const [kind, arg] of steps) {
      if (kind === 'tick') clock.tick(arg);
      else if (kind === 'error') dispatch(table, 'r1', { result: '', error: arg });
      else if (kind === 'result') dispatch(table, 'r1', { result: arg });
      else if (kind === 'empty') dispatch(table, 'r1', { result: '' });
    }
    clock.tick(60_000); // let every timer fire, so "pending" means pending
    return { ...outcome, leftInTable: 'r1' in raw };
  }

  const naive = (steps) => run(steps, false);
  const holdVectors = [];
  function holdVec(label, steps, expected, opts = {}) {
    holdVectors.push({ label, steps, expected, ...opts });
    const got = run(steps, true);
    check(label, JSON.stringify(got), JSON.stringify(expected));
  }

  // THE FIELD SHAPE: the imposter's error first, the real result ~1 s later.
  holdVec('imposter "no permission", then the real result 1 s later → the result',
    [['error', 'no permission'], ['tick', 1000], ['result', PK]],
    { how: 'resolve', value: PK, at: 1000, leftInTable: false });
  holdVec('...the same with a final-sounding imposter error',
    [['error', 'Client not paired — send connect with valid bunker secret first'], ['tick', 900], ['result', PK]],
    { how: 'resolve', value: PK, at: 900, leftInTable: false });
  holdVec('a result just inside the window still wins',
    [['error', 'no permission'], ['tick', GRACE - 1], ['result', PK]],
    { how: 'resolve', value: PK, at: GRACE - 1, leftInTable: false });
  // An empty reply from any responder used to delete the listener outright.
  holdVec('an answer carrying neither field does not kill the request',
    [['empty'], ['tick', 500], ['result', PK]],
    { how: 'resolve', value: PK, at: 500, leftInTable: false });

  // MUST STILL WORK: the one-signer world is unchanged except for the window.
  holdVec('a lone result settles at once', [['result', PK]],
    { how: 'resolve', value: PK, at: 0, leftInTable: false }, { alsoNaive: true });
  holdVec('a result first, an error after → the result', [['result', PK], ['tick', 100], ['error', 'no permission']],
    { how: 'resolve', value: PK, at: 0, leftInTable: false }, { alsoNaive: true });
  holdVec('a lone refusal still lands — after the window',
    [['error', 'user rejected']],
    { how: 'reject', value: 'user rejected', at: GRACE, leftInTable: false });
  holdVec('a result AFTER the window is too late; the error stands',
    [['error', 'no permission'], ['tick', GRACE + 1], ['result', PK]],
    { how: 'reject', value: 'no permission', at: GRACE, leftInTable: false });
  // WHICH ERROR: a final answer replaces a "not yet" one, so a real refusal
  // fails fast instead of feeding withApprovalWait's re-issue loop.
  holdVec('"not yet" then a final refusal → the refusal is reported',
    [['error', 'no permission'], ['tick', 700], ['error', 'user rejected']],
    { how: 'reject', value: 'user rejected', at: GRACE, leftInTable: false });
  holdVec('a final refusal then "not yet" → the refusal stays',
    [['error', 'user rejected'], ['tick', 700], ['error', 'no permission']],
    { how: 'reject', value: 'user rejected', at: GRACE, leftInTable: false });
  holdVec('two "not yet" answers → the first, after ONE window (no restart)',
    [['error', 'no permission'], ['tick', 3000], ['error', 'permission denied']],
    { how: 'reject', value: 'no permission', at: GRACE, leftInTable: false });
  holdVec('nothing at all → still pending, and still listening',
    [],
    { how: 'pending', leftInTable: true }, { alsoNaive: true });

  // The naive replay: nostr-tools as shipped, first answer wins. Total over
  // every vector; the exemptions are asserted, not assumed.
  let disagreements = 0;
  let exempted = 0;
  for (const v of holdVectors) {
    const agrees = JSON.stringify(naive(v.steps)) === JSON.stringify(v.expected);
    if (agrees && v.alsoNaive) { exempted += 1; continue; }
    if (agrees) continue;
    if (v.alsoNaive) check(`naive agrees where it is exempted: ${v.label}`, false, true);
    disagreements += 1;
  }
  check('every hold vector was replayed', holdVectors.length, 12);
  check('the naive dispatcher agrees on the three it is exempted for', exempted, 3);
  check('...and disagrees on all nine others', disagreements, 9);
  check('specifically: the naive dispatcher hands the call to the imposter',
    naive([['error', 'no permission'], ['tick', 1000], ['result', PK]]).value, 'no permission');

  // The e2e scripts (e2e-mutes.mjs, e2e-two-signers.mjs) are plain .mjs and
  // cannot import the .ts constant, so they carry its value as GRACE_MS. This
  // is the one place both are held to the same number.
  check('the grace window the e2e scripts assume (GRACE_MS = 5000)', NIP46_ERROR_GRACE_MS, 5000);

  // The table contract the patch in bunker.ts relies on.
  const raw = {};
  const once = holdErrorsForResult(raw, GRACE, fakeClock().timers);
  check('wrapping twice returns the same table (no stacked windows)',
    holdErrorsForResult(once, GRACE, fakeClock().timers) === once, true);
  check('a wrapped table is recognised', isHeldListenerTable(once), true);
  check('a raw table is not', isHeldListenerTable(raw), false);
  once.notAListener = 7;
  check('a non-listener value passes through untouched', raw.notAListener, 7);
  delete once.notAListener;
  check('...and deletes normally', 'notAListener' in raw, false);
}

// ---------------------------------------------------------------------------
section('A restore that ran out of "not yet" was not refused');
// ---------------------------------------------------------------------------
//
// THE FAULT THIS PINS (reproduced in `npm run e2e:claveentries` 9a, 2026-11-29).
// Clave is asleep and a second app holding the same key — Amber, which listens
// on relay.powr.build for this user — answers every request "no permission".
// `withApprovalWait` re-issues that "not yet" for its 90 s budget and then
// throws the last answer. `runBunkerRestore` read ANY bare string as the
// signer's refusal, so the account menu said "Your signer refused this
// connection" and "Sign out and pair it again" — advice that adds a Clave
// entry while the old one still works — and a refusal also stops every
// automatic revive for that pointer, so the session never healed when Clave
// woke up.
//
// `restoreRefusal(e)` is the classification: the signer's own words when the
// rejection is a REAL refusal, `null` when it is not one (a "not yet" that ran
// out, a local Error, nothing). `naive()` below is the old rule.
{
  const naiveRefusal = (e) => (typeof e === 'string' && e.trim() ? e.trim() : null);
  const rv = [];
  const rvec = (label, input, expected, opts = {}) => {
    rv.push({ label, input, expected, ...opts });
    check(label, restoreRefusal(input), expected);
  };
  // Must still work: Clave's real refusals reach the banner in its own words.
  // These are the strings `Shared/LightSigner.swift` sends.
  rvec('Clave: the pairing limit', 'Pairing limit reached. Unpair an existing client in Clave settings.',
    'Pairing limit reached. Unpair an existing client in Clave settings.', { alsoNaive: true });
  rvec('Clave: a client it has no row for', 'Client not paired — send connect with valid bunker secret first',
    'Client not paired — send connect with valid bunker secret first', { alsoNaive: true });
  rvec('Clave: a bad secret', 'Invalid or missing bunker secret', 'Invalid or missing bunker secret', { alsoNaive: true });
  rvec('a user who tapped Deny', 'user rejected', 'user rejected', { alsoNaive: true });
  rvec('trimmed', '  Pairing limit reached\n', 'Pairing limit reached', { alsoNaive: true });
  // The fix: every "not yet" phrasing is not a refusal, however long it lasted.
  rvec('Amber, a client it has no row for', 'no permission', null);
  rvec('an old Clave build', 'permission denied', null);
  rvec('a queue receipt in a sentence', 'request 7f3a: awaiting approval', null);
  // Not an answer at all.
  rvec('our own timeout', new Error('Bunker reconnect timed out after 30000ms'), null, { alsoNaive: true });
  rvec('an Error that reads like a refusal', new Error('Pairing limit reached'), null, { alsoNaive: true });
  rvec('an empty answer', '', null, { alsoNaive: true });
  rvec('nothing', undefined, null, { alsoNaive: true });

  let caught = 0;
  let exempt = 0;
  for (const v of rv) {
    const n = naiveRefusal(v.input);
    if (v.alsoNaive) {
      exempt += 1;
      check(`naive agrees, as claimed: ${v.label}`, n, v.expected);
    } else if (n !== v.expected) caught += 1;
  }
  check('every restore vector was replayed', rv.length, exempt + 3);
  check('the old rule calls each "not yet" a refusal', caught, 3);
}

// ---------------------------------------------------------------------------
section('nip46-errors.ts stays loadable under plain Node');
// ---------------------------------------------------------------------------
{
  // The arrangement this whole script depends on: it imports the REAL module,
  // so the module must keep resolving under `node --experimental-strip-types`.
  // Do NOT fix a failure here by copying the predicate into this script — that
  // is the drift the arrangement exists to prevent. See scripts/import-free.mjs
  // for why a type-only relative import counts.
  const problems = importFreeProblems('lib/nostr/nip46-errors.ts');
  if (problems.length) { explainImportFree('lib/nostr/nip46-errors.ts', problems); failures += problems.length; }
  else console.log('  ok    lib/nostr/nip46-errors.ts has no imports at all');

  // clave.ts and primal.ts are not pinned by vectors — each builds one launch
  // URL, and a wrong one fails loudly at the first tap rather than silently —
  // but they are the other leaves the sign-in modal reads, and keeping them
  // import-free costs nothing and keeps the option open.
  for (const leaf of ['lib/nostr/clave.ts', 'lib/nostr/primal.ts']) {
    const problems = importFreeProblems(leaf);
    if (problems.length) { explainImportFree(leaf, problems); failures += problems.length; }
    else console.log(`  ok    ${leaf} has no imports at all`);
  }
}

// ---------------------------------------------------------------------------
section('The pairing URI still ASKS for permissions');
// ---------------------------------------------------------------------------
{
  // A SOURCE SCAN, AND IT IS HONEST ABOUT BEING ONE. `lib/nostr/bunker.ts`
  // imports nostr-tools and touches browser globals, so it can never be loaded
  // here the way nip46-errors.ts is — there is no version of this that calls
  // the real function. What it guards is the only failure that has actually
  // happened: the `perms` argument being absent from the call.
  //
  // WHY THAT IS WORTH A CHECK AT ALL. The URI shipped without `perms` for the
  // life of the Clave work, with a comment presenting it as a safety choice. It
  // is not one — it is what makes a signer prompt on EVERY call, queueing each
  // signature for a tap while `withApprovalWait` sits out a re-issue gap.
  // (The `no permission` once blamed on this was a second signer app holding
  // the same key — see "Two signer apps, one key" above.) Deleting the argument
  // would restore the prompting silently. See docs/signers.md.
  const src = readFileSync(new URL('../lib/nostr/bunker.ts', import.meta.url), 'utf8');
  const call = src.slice(src.indexOf('createNostrConnectURI({'));
  const inCall = call.slice(0, call.indexOf('\n  });'));
  check('createNostrConnectURI is passed perms', /\bperms:\s*NOSTRCONNECT_PERMS\b/.test(inCall), true);
  // Each of the six is a method this app actually calls through the adapter, so
  // a missing one is a signer prompt in the middle of a real feature. The
  // decrypts are the pair worth naming: without them the private mute half, the
  // private favorites half and "Restore from Nostr" die at the 10 s
  // withDecryptTimeout cap on any signer that prompts.
  for (const m of ['get_public_key', 'sign_event', 'nip44_encrypt', 'nip44_decrypt',
    'nip04_encrypt', 'nip04_decrypt']) {
    check(`NOSTRCONNECT_PERMS asks for ${m}`,
      new RegExp(`NOSTRCONNECT_PERMS[\\s\\S]*?'${m}'[\\s\\S]*?\\];`).test(src), true);
  }
}

if (failures) {
  console.error(`\n${failures} NIP-46 approval-pending check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll NIP-46 approval-pending checks passed.');
