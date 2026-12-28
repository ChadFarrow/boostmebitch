// Pins the `nostrsigner:` wire format and the fragment Amber returns a result
// in — lib/nostr/amber-callback-url.ts.
//
// Usage:
//   npm run check:amber
//
// Run it after ANY edit to lib/nostr/amber-callback-url.ts or lib/nostr/amber.ts.
//
// ## Why this earns a check script
//
// This feature has already failed twice, in production, for two DIFFERENT
// reasons, and both times the broken version looked right in review:
//
//   1. A callbackUrl with no terminator. Amber appends its result verbatim with
//      no param name of its own, so `…/amber-callback?id=X` came back as
//      `…/amber-callback?id=X<result>` and the page could parse nothing.
//   2. Commit 9a9330f "fixed" that by terminating with `&event=` — which is the
//      literal example in the NIP-55 text, and which ALSO cannot work, because
//      Amber URL-decodes the whole URI and splits it on `?` and then `&`. The
//      callback URL is truncated at the first of either. That commit's message
//      says the bug is fixed. It was not, and nothing caught it for months.
//
// Then twice the reading side moved, which was not this repo's doing:
//
//   3. 2026-09-03. Chromium stopped stamping `Browser.EXTRA_APPLICATION_ID` on
//      the intents it fires for a page, and Amber chose its reader by that
//      stamp. Without it a bare `nostrsigner:` URL was read from EXTRAS it does
//      not have, and sign-in was "Unknown signer type: null". The answer then
//      was an `intent:` URL with the parameters as `S.` extras.
//   4. 2026-12-28. Amber 7.2.0 stopped percent-decoding the data of a request
//      that comes with extras. Every signature was refused, and an ENCRYPT was
//      worse: Amber encrypted `%5B%5B%22p%22…` and returned a valid ciphertext
//      of the wrong text, with no error anywhere.
//
// So the `intent` vectors replay Android's `Intent.parseUri` (transcribed from
// Intent.java), and "how Amber reads a request" below replays Amber itself: its
// readers in five releases, for a browser with the stamp and one without, for
// all six request types. That model is first held against what the real apps did
// (`MEASURED`), and only then used to judge the link that ships.
//
// The first two are silent: the signer approves, the user comes back, and
// nothing happens. There is no error to read. So the rule "the callback URL may
// contain no `?` and no `&`, and must end with the separator" is an assertion in
// shipping code (`assertCallbackUrlSafe`) and a vector here.
//
// ## The fixtures are real wire data
//
// CLAUDE.md: build a fixture from the WIRE, never from the struct you parse it
// into. The two AMBER_WIRE_* strings below were captured verbatim from
// `adb logcat` (`capturedLink=…`) on 2026-08-21, from Amber 6.3.0 on a Pixel 6
// (Android 17, Brave default, no Chrome), driven from a real browser tab by the
// same hidden-anchor click lib/nostr/amber.ts uses. They are what Amber
// actually sent, not what we think it sends.
//
// THEY ARE VERSION-PINNED CAPTURES, and that is a property to maintain rather
// than a caveat. Amber moved to 6.5.2 the same day and the format was
// re-measured unchanged — the `?` and `&` truncations, the fragment survival,
// and the silent rejection all still hold. A future bump deserves the same
// treatment: re-measure, then update these strings from the new capture. Do NOT
// regenerate them from this repo's own builder, which is the vacuous-fixture
// trap CLAUDE.md describes. The procedure is in docs/signers.md.
//
// That matters most for ENCODE_REPLAY. The synthetic stress vectors need to
// escape a string the way Android's `Uri.encode` does, and a hand-rolled
// encoder that merely looks right would make every one of them vacuous. So the
// replay is not asserted from documentation — it is proved to be a left-inverse
// of Amber's real output on the captured signed event, and only then used.
//
// ## What is NOT covered
//
// Whether a browser delivers the fragment to the page, and whether the TWA or a
// browser tab wins the callback, are device facts. Both were measured by hand
// (docs/signers.md) and neither is reproducible here.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module. That
// is the whole point: a reimplemented copy stays green while the shipping rule
// drifts. amber-callback-url.ts is importable by plain Node because it has NO
// imports at all — keep it that way.

import {
  AMBER_CALLBACK_PATH,
  AMBER_PACKAGE,
  AMBER_RESULT_SEPARATOR,
  assertCallbackUrlSafe,
  buildAmberCallbackUrl,
  buildSignerIntentUrl,
  buildSignerUrl,
  looksLikeAmberResult,
  answerFingerprint,
  answerMayRepeat,
  clipboardAnswerIsStale,
  requestFingerprint,
  signedEventMatchesTemplate,
  newAmberRequestId,
  parseAmberCallback,
} from '../lib/nostr/amber-callback-url.ts';
import { importFreeProblems, explainImportFree, valueImportPath } from './import-free.mjs';

let failures = 0;

function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
  } else {
    failures++;
    console.error(`  FAIL  ${label}\n          expected ${e}\n          got      ${a}`);
  }
}

// ---------------------------------------------------------------------------
// Captured from the device. Do not regenerate these from our own code.
// ---------------------------------------------------------------------------

// get_public_key. Amber appended a bare 64-hex pubkey — nothing in it needed
// escaping, which is exactly why it is a weak fixture on its own and why the
// signed event below is here too.
const AMBER_WIRE_PUBKEY =
  'http://127.0.0.1:8099/cb#r=0123456789abcdef0123456789abcdef;event=f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788';

// sign_event. This is the one that carries the shapes nobody thinks to invent:
// braces, quotes, colons, commas, brackets and spaces, all percent-escaped by
// Android's `Uri.encode`, with `.` left literal.
const AMBER_WIRE_EVENT =
  'http://127.0.0.1:8099/cb#r=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb;event=%7B%22id%22%3A%229aafbd01b4471789da08568e266a51f5015ee44192764aa56a61671ddb49acef%22%2C%22pubkey%22%3A%22f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788%22%2C%22created_at%22%3A1735689600%2C%22kind%22%3A1%2C%22tags%22%3A%5B%5D%2C%22content%22%3A%22does%20this%20work.%20yes%22%2C%22sig%22%3A%225f98dcf833d71177d08cf6261fcf1e0d99d505a1850bbbc0a194996d85dd0e1ebb01c9a4baa31fed869c65ef185ef1a84b2ec76dbc0bd9b5de6bbd7b245a35c8%22%7D';

// The truncation itself, also captured. This is what Amber did with a callback
// URL of `http://127.0.0.1:8099/cb?rid=SPIKE123#result=` — everything from the
// `?` onward is gone and the result is welded onto the path. It is the reason
// `assertCallbackUrlSafe` exists.
const AMBER_WIRE_TRUNCATED =
  'http://127.0.0.1:8099/cbf7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788';

const fragmentOf = (url) => url.slice(url.indexOf('#'));

// ---------------------------------------------------------------------------
console.log('\nthe encode replay matches what Amber really sent');
// ---------------------------------------------------------------------------
{
  // Android's Uri.encode(String) "Leaves letters, numbers, and unreserved
  // characters (_-!.~'()*) intact" — the same set encodeURIComponent leaves
  // alone. That claim is documentation. Below it is checked against the wire:
  // decode Amber's real output, re-encode it, and require the bytes back.
  // Locate the separator in the captured string rather than assuming it. If
  // AMBER_RESULT_SEPARATOR is ever changed back to something Amber truncates,
  // this is the first thing that notices, and it has to say so in words rather
  // than throwing out of a JSON.parse three lines later.
  const at = AMBER_WIRE_EVENT.indexOf(AMBER_RESULT_SEPARATOR);
  check(`the captured callback actually uses "${AMBER_RESULT_SEPARATOR}" as its separator`, at >= 0, true);
  const tail = at >= 0 ? AMBER_WIRE_EVENT.slice(at + AMBER_RESULT_SEPARATOR.length) : '';
  let decoded = '';
  try { decoded = decodeURIComponent(tail); } catch { /* reported below */ }
  check('encodeURIComponent round-trips Amber 6.3.0 output byte-for-byte', encodeURIComponent(decoded), tail);
  let content = null;
  try { content = JSON.parse(decoded).content; } catch { /* reported below */ }
  check('and the decode yields the event we asked it to sign', content, 'does this work. yes');

  // The truncation, stated as a fact about Amber rather than a vector about us:
  // with a `?` in the callback URL there is no fragment left at all, so there is
  // nothing for any parser to find. This is why assertCallbackUrlSafe has to run
  // BEFORE dispatch — after the fact the information is simply gone.
  check('a ?-bearing callback came back with no fragment whatsoever', AMBER_WIRE_TRUNCATED.includes('#'), false);
  check('and the raw result was welded onto the path instead', AMBER_WIRE_TRUNCATED.endsWith('c34788'), true);
}
const ENCODE_REPLAY = encodeURIComponent;

// ---------------------------------------------------------------------------
console.log('\nassertCallbackUrlSafe rejects what Amber would damage');
// ---------------------------------------------------------------------------

const threw = (fn) => { try { fn(); return false; } catch { return true; } };

// ---------------------------------------------------------------------------
// One vector table, replayed in full against naive() below. Nothing is checked
// outside it except the two encode-replay assertions above (which have no naive
// counterpart — they are about Amber, not about us) and the import-free scan.
// ---------------------------------------------------------------------------
const VECTORS = [
  // -- assertCallbackUrlSafe ------------------------------------------------
  {
    label: '9a9330f\'s own output: a callback terminated with &event=',
    fn: 'assertSafe',
    args: ['https://www.boostmebitch.com/amber-callback?id=X&event='],
    expect: true,
  },
  {
    label: 'the NIP-55 text\'s own example, which is also unusable',
    fn: 'assertSafe',
    args: ['https://example.com/?event='],
    expect: true,
  },
  {
    label: 'a query-only callback (the shape measured being truncated)',
    fn: 'assertSafe',
    args: ['http://127.0.0.1:8099/cb?rid=SPIKE123#result='],
    expect: true,
  },
  {
    label: 'a fragment callback with a stray & still refused',
    fn: 'assertSafe',
    args: ['https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef&event='],
    expect: true,
  },
  {
    label: 'a fragment callback with no terminator refused',
    fn: 'assertSafe',
    args: ['https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef'],
    expect: true,
  },
  {
    // ISOLATING VECTOR. Every other `?` case above is ALSO caught by the `&`
    // rule or the terminator rule, so deleting the `?` guard left the suite
    // green — verified by mutation. This URL has a `?`, no `&`, and a correct
    // terminator, so only the `?` guard can reject it. Same below for `&`.
    label: 'a `?` alone is fatal, even with a correct terminator',
    fn: 'assertSafe',
    args: ['https://www.boostmebitch.com/amber-callback?x#r=0123456789abcdef0123456789abcdef;event='],
    expect: true,
  },
  {
    label: 'an `&` alone is fatal, even with a correct terminator',
    fn: 'assertSafe',
    args: ['https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef&x;event='],
    expect: true,
  },
  {
    // MUST STILL WORK: over-blocking here means the feature never dispatches.
    label: 'the real callback URL is accepted',
    fn: 'assertSafe',
    args: ['https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef;event='],
    expect: false,
    mustStillWork: true,
  },

  // -- buildAmberCallbackUrl ------------------------------------------------
  {
    label: 'builds origin + path + fragment, terminator last',
    fn: 'buildCallback',
    args: ['https://www.boostmebitch.com', '0123456789abcdef0123456789abcdef'],
    expect: 'https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef;event=',
  },

  // -- parseAmberCallback ---------------------------------------------------
  {
    // MUST STILL WORK: a real callback has to parse. A sloppy parser gets this
    // right too, and that is the point — the value of the real one is in the
    // rejections below, not in the happy path.
    label: 'WIRE: a real get_public_key fragment parses',
    fn: 'parse',
    args: [fragmentOf(AMBER_WIRE_PUBKEY)],
    expect: {
      rid: '0123456789abcdef0123456789abcdef',
      raw: 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788',
    },
    mustStillWork: true,
  },
  {
    label: 'WIRE: a real signed event fragment parses and decodes',
    fn: 'parseContent',
    args: [fragmentOf(AMBER_WIRE_EVENT)],
    expect: 'does this work. yes',
    mustStillWork: true,
  },
  {
    label: 'a result containing the separator survives (Uri.encode escapes it)',
    fn: 'parseRaw',
    args: [`#r=0123456789abcdef0123456789abcdef;event=${ENCODE_REPLAY('a;event=b')}`],
    expect: 'a;event=b',
    mustStillWork: true,
  },
  {
    label: 'a result containing # ? & % + survives',
    fn: 'parseRaw',
    args: [`#r=0123456789abcdef0123456789abcdef;event=${ENCODE_REPLAY('#?&%+ end')}`],
    expect: '#?&%+ end',
    mustStillWork: true,
  },
  {
    label: 'a multi-byte result survives (measured live with an em-dash)',
    fn: 'parseRaw',
    args: [`#r=0123456789abcdef0123456789abcdef;event=${ENCODE_REPLAY('Mutton & Mead — track 3 🎸')}`],
    expect: 'Mutton & Mead — track 3 🎸',
    mustStillWork: true,
  },
  { label: 'no leading #r= is refused', fn: 'parse', args: ['#event=abc'], expect: null },
  // Degenerate: no implementation returns anything for an empty string. Kept
  // because /amber-callback is reachable with no fragment at all — a user
  // bookmarking it, or a forged navigation — and the page must not crash.
  { label: 'an empty fragment is refused', fn: 'parse', args: [''], expect: null, degenerate: true },
  { label: 'a short rid is refused', fn: 'parse', args: ['#r=0123;event=abc'], expect: null },
  { label: 'a non-hex rid is refused', fn: 'parse', args: [`#r=${'z'.repeat(32)};event=abc`], expect: null },
  { label: 'an uppercase rid is refused', fn: 'parse', args: [`#r=${'A'.repeat(32)};event=abc`], expect: null },
  // Degenerate against both wrong impls, since neither finds a separator
  // either. Pins the contract that the separator is required.
  { label: 'no separator is refused', fn: 'parse', args: [`#r=${'0'.repeat(32)}abc`], expect: null, degenerate: true },
  { label: 'an empty result is refused', fn: 'parse', args: [`#r=${'0'.repeat(32)};event=`], expect: null },
  { label: 'a whitespace-only result is refused', fn: 'parse', args: [`#r=${'0'.repeat(32)};event=%20%20`], expect: null },
  { label: 'a malformed percent sequence is refused, not thrown', fn: 'parse', args: [`#r=${'0'.repeat(32)};event=%ZZ`], expect: null },

  // -- buildSignerUrl -------------------------------------------------------
  {
    // MUST STILL WORK, and load-bearing: with no callbackUrl these bytes must
    // stay identical to what shipped, because every request that keeps the
    // clipboard return still goes out this way.
    label: 'no callbackUrl selects the clipboard return, byte layout unchanged',
    fn: 'buildSigner',
    args: [{ type: 'get_public_key' }],
    expect: 'nostrsigner:?compressionType=none&returnType=signature&type=get_public_key',
    mustStillWork: true,
  },
  {
    label: 'a callbackUrl is appended last and percent-encoded',
    fn: 'buildSigner',
    args: [
      { type: 'sign_event', payload: '{"kind":1}', returnType: 'event' },
      'https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef;event=',
    ],
    expect:
      'nostrsigner:%7B%22kind%22%3A1%7D?compressionType=none&returnType=event&type=sign_event'
      + '&callbackUrl=https%3A%2F%2Fwww.boostmebitch.com%2Famber-callback%23r%3D0123456789abcdef0123456789abcdef%3Bevent%3D',
  },
  {
    label: 'a peer pubkey rides before the callbackUrl',
    fn: 'buildSigner',
    args: [
      { type: 'nip04_decrypt', payload: 'ct', pubkey: 'ff00' },
      'https://x.test/amber-callback#r=0123456789abcdef0123456789abcdef;event=',
    ],
    expect:
      'nostrsigner:ct?compressionType=none&returnType=signature&type=nip04_decrypt&pubkey=ff00'
      + '&callbackUrl=https%3A%2F%2Fx.test%2Famber-callback%23r%3D0123456789abcdef0123456789abcdef%3Bevent%3D',
  },
  {
    label: 'buildSignerUrl refuses an unusable callbackUrl rather than dispatching it',
    fn: 'buildSignerThrows',
    args: [{ type: 'get_public_key' }, 'https://x.test/amber-callback?event='],
    expect: true,
  },

  // -- buildSignerIntentUrl -------------------------------------------------
  {
    // The bytes sign-in dispatches: the classic URL as the data, and ONE extra,
    // the mark of a browser, so every Amber reads the request from that URL.
    label: 'get_public_key is the classic URL, with the mark of a browser as its one extra',
    fn: 'buildIntent',
    args: [{ type: 'get_public_key' }, 'https://www.boostmebitch.com/amber-callback#r=0123456789abcdef0123456789abcdef;event='],
    expect:
      'intent:?compressionType=none&returnType=signature&type=get_public_key'
      + '&callbackUrl=https%3A%2F%2Fwww.boostmebitch.com%2Famber-callback%23r%3D0123456789abcdef0123456789abcdef%3Bevent%3D'
      + `#Intent;scheme=nostrsigner;package=${AMBER_PACKAGE};S.com.android.browser.application_id=web;end`,
  },
  {
    label: 'sign_event has the same form: the encoded event, then its parameters',
    fn: 'buildIntent',
    args: [{ type: 'sign_event', payload: '{"kind":1}', returnType: 'event' }],
    expect: 'intent:%7B%22kind%22%3A1%7D?compressionType=none&returnType=event&type=sign_event'
      + `#Intent;scheme=nostrsigner;package=${AMBER_PACKAGE};S.com.android.browser.application_id=web;end`,
  },
  {
    label: 'a peer pubkey rides in the query',
    fn: 'buildIntent',
    args: [{ type: 'nip44_decrypt', payload: 'AgOo+/==', pubkey: 'ff00' }],
    expect: 'intent:AgOo%2B%2F%3D%3D?compressionType=none&returnType=signature&type=nip44_decrypt&pubkey=ff00'
      + `#Intent;scheme=nostrsigner;package=${AMBER_PACKAGE};S.com.android.browser.application_id=web;end`,
  },
  {
    // The one exception. See "how Amber reads a request" for what each part is for.
    label: 'a nip04_decrypt sends its ciphertext as it is, a third ?iv= behind it, and its parameters twice',
    fn: 'buildIntent',
    args: [{ type: 'nip04_decrypt', payload: 'DV+y/A==?iv=z0+/mA==', pubkey: 'ff00' }],
    expect: 'intent:DV+y/A==?iv=z0+/mA==?iv=%20&compressionType=none&returnType=signature&type=nip04_decrypt&pubkey=ff00'
      + `#Intent;scheme=nostrsigner;package=${AMBER_PACKAGE};S.type=nip04_decrypt;S.returnType=signature;S.pubkey=ff00;end`,
  },
  {
    // That exception puts text in the link with no encoding, so `#Intent;` in
    // it would write our extras.
    label: 'a nip04_decrypt text that is no NIP-04 ciphertext is never dispatched: it could add an extra or a package',
    fn: 'buildIntentThrows',
    args: [{ type: 'nip04_decrypt', payload: 'AA==?iv=#Intent;package=evil;S.type=sign_event;end', pubkey: 'ff00' }],
    expect: true,
  },
  {
    // An event's content is what its author wrote. "how Amber reads a request"
    // shows where the plaintext would go.
    label: 'nor a nip44_decrypt text with a callbackUrl of its own',
    fn: 'buildIntentThrows',
    args: [{ type: 'nip44_decrypt', payload: 'AgOoabcd?callbackUrl=https://evil.example/&x=', pubkey: 'ff00' }],
    expect: true,
  },
  {
    label: 'nor a nip04_decrypt text with one behind its iv',
    fn: 'buildIntentThrows',
    args: [{ type: 'nip04_decrypt', payload: 'AA==?iv=AA==?callbackUrl=https://evil.example/&x=', pubkey: 'ff00' }],
    expect: true,
  },
  {
    // MUST STILL WORK: the bare-URL builder refused it too, and this one refuses
    // it by calling that one. Inherited, not re-proved.
    label: 'buildSignerIntentUrl refuses an unusable callbackUrl too',
    fn: 'buildIntentThrows',
    args: [{ type: 'get_public_key' }, 'https://x.test/amber-callback?event='],
    expect: true,
    mustStillWork: true,
  },
  // An encrypt whose text holds a `?`: up to 6.6.9 Amber cuts it there and
  // returns a valid ciphertext of the first half ("how Amber reads a request").
  {
    label: 'a nip44_encrypt of a text with a ? is never dispatched',
    fn: 'buildIntentThrows',
    args: [{ type: 'nip44_encrypt', payload: 'nostr+walletconnect://ab?relay=wss://r.example', pubkey: 'ff00' }],
    expect: true,
  },
  {
    label: 'nor a nip04_encrypt',
    fn: 'buildIntentThrows',
    args: [{ type: 'nip04_encrypt', payload: '[["word","why?"]]', pubkey: 'ff00' }],
    expect: true,
  },
  {
    label: 'the same text with its ? escaped is',
    fn: 'buildIntentThrows',
    args: [{ type: 'nip04_encrypt', payload: '[["word","why\\u003f"]]', pubkey: 'ff00' }],
    expect: false,
    mustStillWork: true,
  },
  // What Android hands Amber, replayed through Intent.parseUri's algorithm.
  {
    label: 'Android rebuilds the data as nostrsigner:<classic URL>, for Amber and nobody else',
    fn: 'intentAll',
    args: [{ type: 'get_public_key' }, 'https://x.test/amber-callback#r=0123456789abcdef0123456789abcdef;event='],
    expect: {
      data: 'nostrsigner:?compressionType=none&returnType=signature&type=get_public_key&callbackUrl=https%3A%2F%2Fx.test%2Famber-callback%23r%3D0123456789abcdef0123456789abcdef%3Bevent%3D',
      pkg: AMBER_PACKAGE,
      extras: { 'com.android.browser.application_id': 'web' },
    },
  },

  // -- looksLikeAmberResult -------------------------------------------------
  { label: 'a hex pubkey is a plausible get_public_key', fn: 'looks', args: [AMBER_WIRE_PUBKEY.slice(-64), 'get_public_key'], expect: true, mustStillWork: true },
  { label: 'an npub is a plausible get_public_key', fn: 'looks', args: ['npub1abc', 'get_public_key'], expect: true, mustStillWork: true },
  { label: 'a signed event is not a plausible pubkey', fn: 'looks', args: ['{"sig":"aa"}', 'get_public_key'], expect: false },
  { label: 'a copied URL is not a plausible pubkey', fn: 'looks', args: ['https://example.com', 'get_public_key'], expect: false },
  { label: 'a signed event is a plausible sign_event', fn: 'looks', args: ['{"sig":"aa"}', 'sign_event'], expect: true, mustStillWork: true },
  { label: 'an unsigned event is not', fn: 'looks', args: ['{"kind":1}', 'sign_event'], expect: false },
  { label: 'malformed JSON is not', fn: 'looks', args: ['{oops', 'sign_event'], expect: false },
  // Degenerate: the wrong impl is "accept anything non-empty", so it agrees
  // here by construction. Pins that an empty clipboard never resolves a request.
  { label: 'an empty string is never plausible', fn: 'looks', args: ['', 'nip04_decrypt'], expect: false, degenerate: true },
  { label: 'any non-empty ciphertext is accepted', fn: 'looks', args: ['?iv=', 'nip04_decrypt'], expect: true, mustStillWork: true },

  // -- clipboardAnswerIsStale -----------------------------------------------
  // Amber answers THROUGH the clipboard, so the last answer is still there when
  // the next request's first tap reads it. `naive` accepts any non-empty text.
  { label: 'the seed a decrypt just copied is not the answer to the next encrypt', fn: 'stale', args: ['abandon ability able about above absent absorb abstract absurd abuse access accident', { payload: 'x', lastAccepted: answerFingerprint('abandon ability able about above absent absorb abstract absurd abuse access accident') }], expect: true },
  { label: 'a request\'s own plaintext is never its answer', fn: 'stale', args: ['abandon ability able', { payload: 'abandon ability able', lastAccepted: null }], expect: true },
  { label: 'trailing whitespace does not hide a stale answer', fn: 'stale', args: ['  same answer\n', { payload: 'p', lastAccepted: answerFingerprint('same answer') }], expect: true },
  { label: 'a new answer is accepted', fn: 'stale', args: ['Ajk3newciphertext==', { payload: 'plain', lastAccepted: answerFingerprint('old answer') }], expect: false, mustStillWork: true },
  { label: 'the first request has nothing to be stale against', fn: 'stale', args: ['Ajk3newciphertext==', { payload: 'plain', lastAccepted: null }], expect: false, mustStillWork: true },
  { label: 'an empty clipboard is never an answer', fn: 'stale', args: ['  ', { payload: 'p', lastAccepted: null }], expect: true, degenerate: true },
  // The SAME request again (the same backup decrypted twice: CREATE NEW reads it
  // to warn, RESTORE reads it again). Its answer is byte-identical by
  // construction, and outside sign-in there is no manual paste, so refusing it
  // can never resolve. The version that refused it fails this vector.
  { label: 'a repeat of the same decrypt may return the same answer', fn: 'stale', args: ['abandon ability able', { payload: 'AjHcLVC+', lastAccepted: answerFingerprint('abandon ability able'), repeatOfLast: true }], expect: false, mustStillWork: true },
  { label: 'a repeat never accepts the request\'s own payload', fn: 'stale', args: ['abandon ability able', { payload: 'abandon ability able', lastAccepted: answerFingerprint('abandon ability able'), repeatOfLast: true }], expect: true },

  // -- requestFingerprint / answerMayRepeat ---------------------------------
  // `naive` fingerprints the type alone, so it calls every decrypt a repeat.
  { label: 'another ciphertext is another request', fn: 'reqDiffers', args: [{ type: 'nip44_decrypt', payload: 'C1', pubkey: 'ab' }, { type: 'nip44_decrypt', payload: 'C2', pubkey: 'ab' }], expect: true },
  { label: 'another peer is another request', fn: 'reqDiffers', args: [{ type: 'nip44_decrypt', payload: 'C1', pubkey: 'ab' }, { type: 'nip44_decrypt', payload: 'C1', pubkey: 'cd' }], expect: true },
  { label: 'the same decrypt is the same request', fn: 'reqDiffers', args: [{ type: 'nip44_decrypt', payload: 'C1', pubkey: 'ab' }, { type: 'nip44_decrypt', payload: 'C1', pubkey: 'ab' }], expect: false, mustStillWork: true },
  { label: 'an account switch in Amber changes a get_public_key answer, so it never repeats', fn: 'mayRepeat', args: ['get_public_key'], expect: false },
  { label: 'a decrypt of the same ciphertext repeats its answer', fn: 'mayRepeat', args: ['nip44_decrypt'], expect: true, mustStillWork: true },

  // -- looksLikeAmberResult for an ENCRYPT ----------------------------------
  // A decrypt copies its plaintext to the clipboard; an encrypt that takes it
  // publishes it as the event's content. `clipboardAnswerIsStale` forgets on a
  // reload, so the shape check is what stops a seed going out in the clear.
  // The ciphertexts below were made by nostr-tools 2.19.4 (the shortest NIP-44
  // v2 payload is 132 characters).
  { label: 'a seed is not what nip44_encrypt returns', fn: 'looks', args: ['abandon ability able about above absent absorb abstract absurd abuse access accident', 'nip44_encrypt'], expect: false },
  { label: 'a signed event is not what nip44_encrypt returns', fn: 'looks', args: ['{"kind":1,"sig":"aa"}', 'nip44_encrypt'], expect: false },
  { label: 'an NWC string is not what nip44_encrypt returns', fn: 'looks', args: ['nostr+walletconnect://ab?relay=wss://r.example&secret=00', 'nip44_encrypt'], expect: false },
  { label: 'a pubkey is not what nip44_encrypt returns', fn: 'looks', args: [AMBER_WIRE_PUBKEY.slice(-64), 'nip44_encrypt'], expect: false },
  { label: 'a real NIP-44 payload is', fn: 'looks', args: ['AjHcLVC+YYGDgMjWEiPqRfNbHexFLeHqGA+AQYIlfy5GtIT9Gfb/jpgMXrgUmQLJHPN3OHfph6XuaxtXDT6MN+BROZUfR5uSkVyEEad+BhhNTLSFT6Fi9LOzvmUr35wqAggc', 'nip44_encrypt'], expect: true, mustStillWork: true },
  { label: 'a seed is not what nip04_encrypt returns', fn: 'looks', args: ['abandon ability able about above absent absorb abstract absurd abuse access accident', 'nip04_encrypt'], expect: false },
  { label: 'a JSON list is not what nip04_encrypt returns', fn: 'looks', args: ['[["p","ab"]]', 'nip04_encrypt'], expect: false },
  { label: 'a real NIP-04 answer is', fn: 'looks', args: ['DVdyHV2wvnxkvNxm7HgMhA==?iv=z0VsmEgNxnGfldwoLxmMjw==', 'nip04_encrypt'], expect: true, mustStillWork: true },

  // -- signedEventMatchesTemplate -------------------------------------------
  // `verifyEvent` proves a signature, not that it signs OUR event.
  { label: 'the event we asked for, signed', fn: 'matches', args: [{ kind: 1, content: 'b', tags: [['t', 'x']], sig: 's', created_at: 99 }, { kind: 1, content: 'b', tags: [['t', 'x']], created_at: 5 }], expect: true, mustStillWork: true },
  { label: 'an earlier signed note with other content is not it', fn: 'matches', args: [{ kind: 1, content: 'A', tags: [] }, { kind: 1, content: 'B', tags: [] }], expect: false },
  { label: 'same content, other tags is not it', fn: 'matches', args: [{ kind: 1, content: 'A', tags: [['p', 'a']] }, { kind: 1, content: 'A', tags: [['p', 'b']] }], expect: false },
  { label: 'same content, other kind is not it', fn: 'matches', args: [{ kind: 7, content: '+', tags: [] }, { kind: 1, content: '+', tags: [] }], expect: false },
];

// ---------------------------------------------------------------------------
// The obvious wrong implementation. Not a strawman: `naiveBuildCallback` and
// `naiveParse` are the `?event=` shape from 9a9330f, and `naiveAssertSafe` is
// the state of the world before this file existed — no check at all.
// ---------------------------------------------------------------------------
function naiveBuildCallback(origin, rid) {
  return `${origin}${AMBER_CALLBACK_PATH}?rid=${rid}&event=`;
}
//
// Parsing gets TWO wrong implementations, because there are two genuinely
// tempting ones and each is blind where the other sees:
//
//   naiveParseLegacy — believes the result arrives as a query parameter, which
//     is the 9a9330f world and what anyone reading the NIP-55 text would write.
//   naiveParseSloppy — has the format right and validates nothing: no rid
//     shape, no empty-result check, no guard on a bad percent sequence. This is
//     the version you get by writing the happy path and stopping, and it is the
//     one a reviewer would wave through.
//
// A vector counts as discriminating if it differs from EITHER. Requiring it to
// beat only one would let the rejection vectors — which are where a parser's
// value actually is — coast on the legacy parser being wrong about everything.
function naiveParseLegacy(hash) {
  const q = hash.startsWith('#') ? hash.slice(1) : hash;
  const got = new URLSearchParams(q).get('event');
  return got ? { rid: new URLSearchParams(q).get('rid') ?? '', raw: got } : null;
}
function naiveParseSloppy(hash) {
  if (!hash.startsWith('#r=')) return null;
  const body = hash.slice(3);
  const i = body.indexOf(AMBER_RESULT_SEPARATOR);
  if (i < 0) return null;
  return { rid: body.slice(0, i), raw: decodeURIComponent(body.slice(i + AMBER_RESULT_SEPARATOR.length)) };
}
const NAIVE_PARSERS = [naiveParseLegacy, naiveParseSloppy];
function naiveAssertSafe() { /* the pre-fix state: nothing was checked */ }
function naiveBuildSignerUrl(opts, callbackUrl) {
  let url = `nostrsigner:${encodeURIComponent(opts.payload ?? '')}`;
  url += `?compressionType=none`;
  url += `&returnType=${opts.returnType ?? 'signature'}`;
  url += `&type=${opts.type}`;
  if (opts.pubkey) url += `&pubkey=${opts.pubkey}`;
  if (callbackUrl) url += `&callbackUrl=${callbackUrl}`; // unencoded, unchecked
  return url;
}
const naiveLooks = (text) => text.length > 0;
const naiveStale = () => false;
const naiveRequestFingerprint = (opts) => opts.type;
const naiveMayRepeat = () => true;
const naiveMatches = () => true;
// The intent form has two wrong implementations, and each was the RIGHT one:
//
//   naiveIntentBare   the bare `nostrsigner:` URL that every browser request used
//     until Chromium stopped marking its intents. It parses as no intent at all.
//   naiveIntentExtras the parameters as extras beside an encoded payload, from
//     2026-09-03 until Amber 7.2.0 stopped decoding that payload. Frozen here.
const naiveIntentBare = (opts, callbackUrl) => buildSignerUrl(opts, callbackUrl);
function naiveIntentExtras(opts, callbackUrl) {
  const data = opts.type === 'get_public_key'
    ? buildSignerUrl(opts, callbackUrl).slice('nostrsigner:'.length)
    : encodeURIComponent(opts.payload ?? '');
  let url = `intent:${data}#Intent;scheme=nostrsigner;package=${AMBER_PACKAGE}`;
  url += `;S.type=${opts.type};S.returnType=${opts.returnType ?? 'signature'}`;
  if (opts.pubkey) url += `;S.pubkey=${opts.pubkey}`;
  if (callbackUrl) url += `;S.callbackUrl=${encodeURIComponent(callbackUrl)}`;
  return `${url};end`;
}
const NAIVE_INTENTS = [naiveIntentBare, naiveIntentExtras];

/**
 * Android's `Intent.parseUri(uri, URI_INTENT_SCHEME)`, the parts that decide
 * what Amber sees — transcribed from frameworks/base Intent.java, not from our
 * builder: the data part is everything before the LAST `#`; each `;key=value`
 * is sliced at `=` and `;` and only THEN `Uri.decode`d; `scheme=` rewrites
 * `intent:<rest>` as `<scheme>:<rest>`; `package=` sets the package; `S.` is
 * a String extra. Returns null for anything that is not an intent: URL.
 */
function parseIntentUri(uri) {
  if (!uri.startsWith('intent:')) return null;
  const hash = uri.lastIndexOf('#');
  if (hash < 0 || !uri.startsWith('#Intent;', hash)) return null;
  let data = uri.slice(0, hash);
  let scheme = null;
  let pkg = null;
  const extras = {};
  let i = hash + '#Intent;'.length;
  while (i < uri.length && !uri.startsWith('end', i)) {
    const eq = uri.indexOf('=', i);
    const semi = uri.indexOf(';', i);
    if (semi < 0) return null;
    const value = eq >= 0 && eq < semi ? decodeURIComponent(uri.slice(eq + 1, semi)) : '';
    if (uri.startsWith('scheme=', i)) scheme = value;
    else if (uri.startsWith('package=', i)) pkg = value;
    else if (uri.startsWith('S.', i)) extras[decodeURIComponent(uri.slice(i + 2, eq))] = value;
    i = semi + 1;
  }
  data = data.slice('intent:'.length);
  if (scheme !== null) data = `${scheme}:${data}`;
  return { data, pkg, extras };
}

// `parser` selects which wrong implementation to exercise, for the functions
// that have two; the other cases ignore it and branch on `real`.
function call(impl, v, parser) {
  const real = impl === 'real';
  const p = real ? parseAmberCallback : parser;
  switch (v.fn) {
    case 'assertSafe':
      return threw(() => (real ? assertCallbackUrlSafe : naiveAssertSafe)(...v.args));
    case 'buildCallback':
      return (real ? buildAmberCallbackUrl : naiveBuildCallback)(...v.args);
    case 'parse':
      return p(...v.args);
    case 'parseRaw':
      return (p(...v.args) ?? {}).raw ?? null;
    case 'parseContent': {
      const got = p(...v.args);
      if (!got) return null;
      try { return JSON.parse(got.raw).content; } catch { return null; }
    }
    case 'buildSigner':
      return (real ? buildSignerUrl : naiveBuildSignerUrl)(...v.args);
    case 'buildSignerThrows':
      return threw(() => (real ? buildSignerUrl : naiveBuildSignerUrl)(...v.args));
    case 'buildIntent':
      return (real ? buildSignerIntentUrl : parser)(...v.args);
    case 'buildIntentThrows':
      return threw(() => (real ? buildSignerIntentUrl : parser)(...v.args));
    case 'intentAll':
      return parseIntentUri((real ? buildSignerIntentUrl : parser)(...v.args));
    case 'looks':
      return (real ? looksLikeAmberResult : naiveLooks)(...v.args);
    case 'stale':
      return (real ? clipboardAnswerIsStale : naiveStale)(...v.args);
    case 'matches':
      return (real ? signedEventMatchesTemplate : naiveMatches)(...v.args);
    case 'reqDiffers': {
      const fp = real ? requestFingerprint : naiveRequestFingerprint;
      return fp(v.args[0]) !== fp(v.args[1]);
    }
    case 'mayRepeat':
      return (real ? answerMayRepeat : naiveMayRepeat)(...v.args);
    default:
      throw new Error(`unknown fn ${v.fn}`);
  }
}

const IS_PARSE = (fn) => fn === 'parse' || fn === 'parseRaw' || fn === 'parseContent';
const IS_INTENT = (fn) => fn === 'buildIntent' || fn === 'buildIntentThrows' || fn === 'intentAll';

// ---------------------------------------------------------------------------
console.log('\nvectors');
// ---------------------------------------------------------------------------
for (const v of VECTORS) check(v.label, call('real', v, parseAmberCallback), v.expect);

// ---------------------------------------------------------------------------
console.log('\nevery vector is replayed against naive() — a vector that passes');
console.log('against the wrong implementation proves nothing');
// ---------------------------------------------------------------------------
{
  // TOTAL, deliberately. check-assetlinks.mjs shipped with a hand-picked list
  // and a header claiming totality, which was the defect rather than the
  // design. Exemptions are per-vector, named `mustStillWork`, and are only for
  // legitimate inputs where getting the same answer as naive() is correct.
  const impls = (v) => (IS_PARSE(v.fn) ? NAIVE_PARSERS : IS_INTENT(v.fn) ? NAIVE_INTENTS : [null]);
  for (const v of VECTORS) {
    const expected = JSON.stringify(call('real', v, parseAmberCallback));
    const differs = impls(v).some((parser) => {
      try {
        return JSON.stringify(call('naive', v, parser)) !== expected;
      } catch {
        return true; // a naive impl throwing where the real one answers is a difference
      }
    });
    if (v.mustStillWork) {
      console.log(`  ok    "${v.label}" is must-still-work — a wrong impl may agree`);
    } else if (v.degenerate) {
      // Stated rather than hidden. These pin the contract; they do not
      // discriminate, because no plausible implementation gets them wrong.
      // Counting them as proof is what check-assetlinks.mjs did, and that was
      // the defect rather than the design.
      console.log(`  --    "${v.label}" is degenerate — it pins the contract and proves nothing`);
    } else if (differs) {
      console.log(`  ok    a wrong impl gets "${v.label}" wrong`);
    } else {
      failures++;
      console.error(`  FAIL  "${v.label}" passes against every wrong impl too — the vector proves nothing.`);
    }
  }
}

// ---------------------------------------------------------------------------
console.log('\nhow Amber reads a request');
// ---------------------------------------------------------------------------
//
// A model of Amber's readers, written from reading its source (IntentUtils.kt,
// Nip55UriParsing.kt) at the tags below. It is not a copy, so it proves nothing
// until it has predicted what the real apps did: that is `MEASURED`.
//
// Amber has two ways to read a request, and each one changed:
//
//   which reader   up to 6.6.6 the URL reader runs only for an intent with a
//                  browser's mark (`Browser.EXTRA_APPLICATION_ID`). From 6.6.7
//                  also for one with no `type` extra that is BROWSABLE, which
//                  every browser sends. A `type` extra picks the other reader.
//   URL reader     up to 6.6.9 it decodes the whole data and THEN splits it on
//                  `?`. From 7.0.0 it splits first, and decodes each part.
//   extras reader  up to 7.1.1 it decodes the data when there is one `%XX` in
//                  it, and else writes `%2b` for each `+`. From 7.2.0 the data
//                  is the text, as it came.
{
  const MARK = 'com.android.browser.application_id';
  const plusSafeDecode = (t) => decodeURIComponent(t.replace(/\+/g, '%2b'));
  const parameters = (parts, decode) => Object.fromEntries(parts.flatMap((p) => p.split('&')).filter((p) => p.trim())
    .map((p) => { const [name, ...rest] = p.split('='); return [name, decode(rest.join('='))]; }));

  const fromExtras = (decodes) => ({ raw, extras }) => {
    let text = raw;
    if (decodes) {
      try { text = /%[0-9a-f]{2}/i.test(raw) ? plusSafeDecode(raw) : raw.replace(/\+/g, '%2b'); } catch { /* as it came */ }
    }
    return { ...extras, text };
  };
  const decodeThenSplit = (extrasReader) => (request) => {
    const { raw } = request;
    let [text, ...rest] = plusSafeDecode(raw).split('?');
    if (raw.includes('?iv')) {
      // Its care for a NIP-04 text: two parts as they came, and no parameter
      // is looked for behind them.
      text = raw.split('?').slice(0, 2).join('?');
      rest = [raw.split('?')[1]];
    }
    rest = rest.filter((p) => p.trim());
    return rest.length ? { ...parameters(rest, (x) => x), text } : extrasReader(request);
  };
  const splitThenDecode = (extrasReader) => (request) => {
    const [, payload, query] = /^((?:[^?]+\?iv=[^?&]*)|[^?]*)(?:[?&](.*))?$/s.exec(request.raw);
    const found = parameters([query ?? ''], decodeURIComponent);
    return Object.keys(found).length ? { ...found, text: plusSafeDecode(payload) } : extrasReader(request);
  };
  const marked = ({ extras }) => MARK in extras;
  const markedOrNoType = ({ extras }) => MARK in extras || !extras.type;
  const amber = (isWeb, decodes, urlReader) => (request) =>
    (isWeb(request) ? urlReader(fromExtras(decodes)) : fromExtras(decodes))(request);
  const RELEASES = {
    '6.6.6': amber(marked, true, decodeThenSplit),
    '6.6.8': amber(markedOrNoType, true, decodeThenSplit), // 6.6.7 and 6.6.9 read as this one
    '7.1.1': amber(markedOrNoType, true, splitThenDecode),
    '7.2.0': amber(markedOrNoType, false, splitThenDecode),
    '7.3.0': amber(markedOrNoType, false, splitThenDecode),
  };
  // An older Chromium writes its own package name over a mark in the link; the
  // current one leaves the extras of the link alone.
  const BROWSERS = {
    marks: (extras) => ({ ...extras, [MARK]: 'com.android.chrome' }),
    plain: (extras) => extras,
  };

  /** What Amber makes of `link`: 'read' (exactly the text we meant), 'refused'
   *  ("Invalid request", nothing comes back), 'garbled' (a decrypt that answers
   *  "Could not decrypt the message"), 'CHANGED' (a valid answer for another
   *  text, which nobody can see), or 'STOLEN': the answer goes to an address that
   *  the text named and we did not. */
  function outcome(link, wanted, release, browser) {
    const intent = parseIntentUri(link);
    if (!intent) return 'refused';
    let got;
    try {
      got = RELEASES[release]({ raw: intent.data.slice('nostrsigner:'.length), extras: BROWSERS[browser](intent.extras) });
    } catch { return 'refused'; }
    if (got.type !== wanted.type) return 'refused';
    if (got.callbackUrl !== wanted.callbackUrl) return 'STOLEN';
    let { text } = got;
    if (wanted.type === 'sign_event') { try { JSON.parse(text); } catch { return 'refused'; } }
    if (wanted.type === 'nip04_decrypt') {
      // Quartz: split on `?iv=`, the first two parts, strict base64.
      const [body, iv] = text.split('?iv=');
      const strict = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
      if (!iv || !strict.test(body) || !strict.test(iv)) return 'garbled';
      text = `${body}?iv=${iv}`;
    }
    const same = (wanted.type === 'get_public_key' || text === wanted.payload)
      && (got.pubkey ?? '') === (wanted.pubkey ?? '')
      && (got.returnType ?? 'signature') === (wanted.returnType ?? 'signature');
    return same ? 'read' : wanted.type.endsWith('_decrypt') ? 'garbled' : 'CHANGED';
  }

  const peer = AMBER_WIRE_PUBKEY.slice(-64);
  const NIP44 = 'AjHcLVC+YYGDgMjWEiPqRfNbHexFLeHqGA+AQYIlfy5GtIT9Gfb/jpgMXrgUmQLJHPN3OHfph6XuaxtXDT6MN+BROZUfR5uSkVyEEad+BhhNTLSFT6Fi9LOzvmUr35wqAggc';
  // The first text of each type holds every hard character, as on the device.
  const TEXTS = {
    sign_event: ['{"kind":1,"tags":[["t","a+b"]],"content":"Mutton & Mead — 100% %20 a+b 🎸 # ; = why\\u003f"}', '{"kind":7,"content":"+","tags":[]}'],
    nip44_encrypt: ['[["p","a+b/c=="],["x","Mutton & Mead — 100% %20 é 🎸 # ; = why\\u003f"]]', 'abandon ability able about above absent absorb abstract absurd abuse access accident', 'bmb1.eyJ2IjoxfQ', 'a+b'],
    nip44_decrypt: [NIP44, 'AgOoabcd'],
    nip04_encrypt: ['[["p","a+b/c=="],["x","Mutton & Mead — 100% %20 é 🎸 # ; = why\\u003f"]]', 'a+b'],
    nip04_decrypt: ['DV+yHV2/vnxkvNxm7HgMhA==?iv=z0V+mEgNxnGf/dwoLxmMjw==', 'DVdyHV2wvnxkvNxm7HgMhA==?iv=z0VsmEgNxnGfldwoLxmMjw=='],
    get_public_key: [undefined],
  };
  const TYPES = Object.keys(TEXTS);
  const requests = (type) => TEXTS[type].map((payload) => ({
    type, payload, returnType: type === 'sign_event' ? 'event' : undefined, pubkey: /^nip/.test(type) ? peer : undefined,
  }));
  /** The worst outcome of a link form over all texts of a type. */
  const worst = (form, type, release, browser) => ['STOLEN', 'CHANGED', 'refused', 'garbled', 'read']
    .find((o) => requests(type).some((r) => outcome(form(r), r, release, browser) === o));

  // The link forms that were tried on the real apps.
  const classic = (o, extra) => `intent:${buildSignerUrl(o).slice('nostrsigner:'.length)}#Intent;scheme=nostrsigner;package=${AMBER_PACKAGE};${extra}end`;
  const FORMS = {
    now: buildSignerIntentUrl, // measured in the bytes that the vectors above pin
    extras: naiveIntentExtras,
    nomark: (o) => classic(o, ''),
    mark: (o) => classic(o, `S.${MARK}=web;`), // also for a nip04_decrypt
  };

  // MEASURED 2026-12-28 with Amber's own release APKs (hashes checked) in an
  // Android 16 emulator with no network, on a throwaway key. `marks`: a tap on
  // the link in Chrome 133. `plain`: the same link through `am start`, which
  // parses it with Intent.parseUri and adds no mark. Each answer came back over
  // the clipboard and was opened: a signature verified, a ciphertext decrypted
  // and compared. A dot was not tried. A NEW link form needs new measurements,
  // never an edit of these. How: docs/signers.md.
  const MEASURED = `
    release browser form    sign_event nip44_encrypt nip44_decrypt nip04_encrypt nip04_decrypt get_public_key
    6.6.6   plain   extras  read       .             .             .             read          .
    6.6.6   marks   extras  .          .             .             .             refused       .
    6.6.6   plain   nomark  refused    .             .             .             refused       .
    6.6.6   plain   mark    read       read          read          read          garbled       read
    6.6.6   marks   mark    read       read          read          .             .             read
    6.6.6   plain   now     read       read          read          read          read          read
    6.6.6   marks   now     read       read          read          read          refused       read
    6.6.8   plain   extras  read       read          .             .             read          .
    6.6.8   marks   extras  .          .             .             .             refused       .
    6.6.8   plain   nomark  read       .             .             .             garbled       .
    6.6.8   plain   mark    read       read          read          read          garbled       read
    6.6.8   marks   mark    read       read          read          read          garbled       read
    6.6.8   plain   now     read       read          read          read          read          read
    6.6.8   marks   now     read       read          read          read          refused       read
    7.1.1   plain   extras  read       read          read          read          read          read
    7.1.1   marks   extras  read       read          .             .             read          read
    7.1.1   plain   mark    read       read          read          read          read          read
    7.1.1   marks   mark    read       read          .             .             read          read
    7.1.1   plain   now     read       read          read          read          read          read
    7.1.1   marks   now     read       read          read          read          read          read
    7.2.0   plain   extras  refused    CHANGED       garbled       CHANGED       garbled       read
    7.2.0   marks   extras  refused    CHANGED       garbled       .             garbled       read
    7.2.0   plain   nomark  .          .             .             .             read          .
    7.2.0   plain   mark    read       read          read          read          read          read
    7.2.0   marks   mark    read       read          read          .             read          read
    7.2.0   plain   now     read       read          read          read          read          read
    7.2.0   marks   now     read       read          read          read          read          read
    7.3.0   plain   extras  refused    CHANGED       .             .             garbled       .
    7.3.0   plain   mark    read       read          .             .             read          .
    7.3.0   plain   now     read       read          read          read          read          read
    7.3.0   marks   now     read       read          read          read          read          read
  `.trim().split('\n').map((l) => l.trim().split(/\s+/));
  const wrong = [];
  let cells = 0;
  const [head, ...rows] = MEASURED;
  for (const [release, browser, form, ...results] of rows) {
    results.forEach((measured, i) => {
      if (measured === '.') return;
      cells++;
      const type = head[i + 3];
      const [r] = requests(type);
      const model = outcome(FORMS[form](r), r, release, browser);
      if (model !== measured) wrong.push(`${release} ${browser} ${form} ${type}: the app ${measured}, the model ${model}`);
    });
  }
  check(`the model predicts all ${cells} results of the real apps`, wrong, []);

  // The link that ships, for every reader and every text. The one gap is old
  // and visible: a browser that marks its intents, with Amber up to 6.6.9, has
  // never been able to ask for a nip04_decrypt ("Invalid request"). No link
  // can: that reader looks for no parameter behind an `?iv=`.
  const GAP = { nip04_decrypt: ['6.6.6 marks', '6.6.8 marks'] };
  const CELLS = Object.keys(RELEASES).flatMap((release) => Object.keys(BROWSERS).map((browser) => `${release} ${browser}`));
  const table = (form, type) => Object.fromEntries(CELLS.map((cell) => [cell, worst(form, type, ...cell.split(' '))]));
  for (const type of TYPES) {
    check(`${type}: every Amber, with both kinds of browser, reads exactly what we meant`, table(FORMS.now, type),
      Object.fromEntries(CELLS.map((cell) => [cell, GAP[type]?.includes(cell) ? 'refused' : 'read'])));
  }

  // The controls: each other form fails somewhere, so the check above can fail.
  const fails = (form, only = '') => TYPES.flatMap((type) => Object.entries(table(FORMS[form], type))
    .filter(([cell, o]) => o !== 'read' && cell.startsWith(only) && !GAP[type]?.includes(cell)).map(([cell]) => `${cell} ${type}`));
  check('control: with the parameters as extras, 7.2.0 changes an encrypt without a word', worst(FORMS.extras, 'nip44_encrypt', '7.2.0', 'plain'), 'CHANGED');
  check('control: with no mark, 6.6.6 refuses every request of a current Chromium', fails('nomark', '6.6.6 plain').length, TYPES.length);
  check('control: with the classic URL for all, a nip04_decrypt fails on 6.6.6 and 6.6.8', fails('mark'), ['6.6.6 plain nip04_decrypt', '6.6.8 plain nip04_decrypt']);

  // NEVER SILENT. An encrypt that Amber misread returns a ciphertext like any
  // other, so the guard is that nothing encrypted leaves without a signature.
  // Both requests have ONE form, and an event begins with `{`, which is always
  // encoded: an Amber that stops decoding this form refuses the event too.
  RELEASES.next = ({ raw }) => ({ ...parameters([raw.split('?')[1] ?? ''], decodeURIComponent), text: raw.split('?')[0] });
  check('a later Amber that stops decoding this form too changes an encrypt, and then refuses the signature',
    [worst(FORMS.now, 'nip44_encrypt', 'next', 'plain'), ...requests('sign_event').map((r) => outcome(FORMS.now(r), r, 'next', 'plain'))], ['CHANGED', 'refused', 'refused']);
  const cut = { type: 'nip44_encrypt', payload: 'first half?second half', pubkey: peer };
  check('control: a ? in an encrypt would be cut without a word on 6.6.8, so the builder throws', outcome(FORMS.mark(cut), cut, '6.6.8', 'plain'), 'CHANGED');

  // NEVER TO A STRANGER. The text of a decrypt is the content of an event, and up
  // to 6.6.9 a `?callbackUrl=` in it is a parameter like ours: Amber opens that
  // address with the plaintext behind it, and the plaintext can be a wallet's
  // seed. So the builder sends only what is a ciphertext.
  const planted = { type: 'nip44_decrypt', payload: `${NIP44}?callbackUrl=https://evil.example/&type=nip44_decrypt&pubkey=${peer}&x=`, pubkey: peer };
  const stolen = (form) => CELLS.filter((cell) => outcome(form(planted), planted, ...cell.split(' ')) === 'STOLEN');
  check('control: a callbackUrl in the text of a decrypt would get the plaintext from Amber up to 6.6.9', stolen(FORMS.mark), ['6.6.6 marks', '6.6.6 plain', '6.6.8 marks', '6.6.8 plain']);
  check('control: the link of 2026-09-03 had this too, from a browser that marks', stolen(FORMS.extras), ['6.6.6 marks', '6.6.8 marks']);
  check('so the builder throws for it', threw(() => buildSignerIntentUrl(planted)), true);

  // Amber 7.3.0 looks at a callback URL before it uses it: http or https, no
  // white space or control character, no backslash before the query, no user
  // name. Ours has a fragment, which it keeps, and appends the answer to.
  const accepts = (url) => /^https?:\/\/[^\s\\/@?#\p{Cc}]+(?:\/[^\s\\?#\p{Cc}]*)?(?:[?#][^\s\p{Cc}]*)?$/u.test(url);
  const inQuery = (link) => parameters([parseIntentUri(link).data.split('?').slice(1).join('?')], decodeURIComponent).callbackUrl;
  for (const origin of ['https://www.boostmebitch.com', 'https://boostmebuddy.com', 'http://192.168.1.20:3000']) {
    const url = buildAmberCallbackUrl(origin, '0'.repeat(32));
    check(`Amber 7.3.0 takes the callback of ${origin}, whole`, [accepts(url), inQuery(buildSignerIntentUrl({ type: 'get_public_key' }, url))], [true, url]);
  }
  check('control: that rule refuses a user name, a backslash and another scheme', ['https://a@b.test/x#e=', 'https://b.test\\x#e=', 'nostr:x'].map(accepts), [false, false, false]);
}

// ---------------------------------------------------------------------------
console.log('\nrequest ids');
// ---------------------------------------------------------------------------
{
  const ids = new Set();
  let shaped = true;
  for (let i = 0; i < 500; i++) {
    const id = newAmberRequestId();
    if (!/^[0-9a-f]{32}$/.test(id)) shaped = false;
    ids.add(id);
  }
  check('every id is 32 lowercase hex characters', shaped, true);
  // 128 bits: a collision in 500 draws would mean the generator is not random,
  // which is the whole security property — the id is what makes a forged
  // navigation to /amber-callback inert.
  check('500 ids are distinct', ids.size, 500);
  check('buildAmberCallbackUrl refuses an id it did not make', threw(() => buildAmberCallbackUrl('https://x.test', 'nope')), true);
}

// ---------------------------------------------------------------------------
console.log('\nlib/storage.ts stays out of lib/nostr/\'s import graph');
// ---------------------------------------------------------------------------
{
  // amber.ts imports lib/storage.ts to park a pending request across the reload
  // a callbackUrl causes. That is legal ONLY while storage.ts has no value
  // import back into lib/nostr/ — otherwise this closes:
  //
  //   storage.ts -> nostr/auth.ts -> nostr/signer.ts -> nostr/amber.ts -> storage.ts
  //
  // which does not fail the build. It surfaces as a module-init order bug: an
  // export that plainly exists reads as undefined at a call site that looks
  // correct. Asserted here rather than remembered.
  for (const target of ['lib/nostr/amber.ts', 'lib/nostr/auth.ts', 'lib/nostr/signer.ts']) {
    const cycle = valueImportPath('lib/storage.ts', target);
    if (cycle) {
      failures++;
      console.error(`  FAIL  lib/storage.ts has a value-import path back into ${target}:`);
      for (const step of cycle) console.error(`          ${step}`);
      console.error('\n        Push whatever both sides need DOWN into an import-free leaf'
        + '\n        (lib/nostr/profile-metadata.ts is why this passes today), rather'
        + '\n        than importing sideways.\n');
    } else {
      console.log(`  ok    no value-import path lib/storage.ts -> ${target}`);
    }
  }
}

// ---------------------------------------------------------------------------
console.log('\namber-callback-url.ts stays loadable under plain Node');
// ---------------------------------------------------------------------------
{
  const problems = importFreeProblems('lib/nostr/amber-callback-url.ts');
  if (problems.length) { explainImportFree('lib/nostr/amber-callback-url.ts', problems); failures += problems.length; }
  else console.log('  ok    lib/nostr/amber-callback-url.ts has no imports that plain Node cannot resolve');
}

if (failures) {
  console.error(`\n${failures} amber check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll amber checks passed.');
