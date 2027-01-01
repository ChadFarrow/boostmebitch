// Pins how the LUD-21 comment is fitted into a recipient's commentAllowed.
//
// Usage:
//   npm run check:lnurl
//
// Run it after ANY edit to buildLnurlComment in lib/util.ts.
//
// Why this earns a check script: on an LNURL leg the comment is the ONLY
// metadata channel — keysend carries the boostagram inline in TLV 7629169, and
// an LNURL leg has nothing but this string. Within it, BoostBox's
// `rss::payment::<action> <url>` descriptor is the machine-readable half:
// Fountain authored that spec and parses it, which is the whole reason
// @fountain.fm addresses are routed to LNURL in the first place (see
// LNURL_ONLY_DOMAINS in keysend-lookup.ts).
//
// The failure this exists to prevent is the obvious implementation, which this
// repo shipped: join `${desc} — ${message}` and let the far end slice to
// commentAllowed. That cuts from the RIGHT with the fragile part on the LEFT,
// so a tight budget shortens the URL into a dead link while still spending the
// whole allowance on it. The recipient gets no metadata AND no message, the
// payment succeeds, and nothing on either side reports a problem. Services
// allowing 255 or 500 hide it completely; a service allowing 32 does not.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module. That
// is the point: a reimplemented copy stays green while the shipping rule
// drifts.
//
// The rule lives in lib/util.ts rather than beside its caller in
// lib/v4v/lnaddr.ts for two reasons, and the second is load-bearing for this
// script. It is a wire-format product rule — the same reason resolveSenderName
// and DEFAULT_SENDER_NAME sit there, "the one place a field becomes a wire
// value" — and lnaddr.ts is not importable by plain Node: its `./bolt11` is
// extensionless, which Node ESM will not resolve, and the repo does not set
// allowImportingTsExtensions. lib/util.ts has type-only imports, so it loads.
// Keep it that way.

import {
  missedCode, missedLegs, missedText, missedWhy, paidSats, payeeToday, triedAgainText,
  boostCelebrates,
  boostClosesItself,
  boostOutcome,
  boostOutcomeSats,
  boostOutcomeText,
  buildLnurlComment,
  explainPaymentError,
  lnurlCallbackRefused,
  lnurlCommentRetry,
  LEG_STOPPED_MSG,
  WALLET_CHANGED_MSG,
  legLogFields,
  lnurlErrorReason,
  needsKeysend,
  settleMayHavePaid,
  sparkFeeCap,
  noKeysendGap,
  noKeysendText,
  payableLeg,
  payInOrder,
  retryableLegs,
  stoppedLeg,
  unreachableWalletRelay,
} from '../lib/util.ts';
import { readFileSync } from 'node:fs';
import { formatPlaybackLogLine, isPlaybackLogLine } from '../lib/playback-log-line.ts';

let failures = 0;

// `{ comment: undefined }` and `{}` stringify identically, so the drop answer is
// asserted by SHAPE. A retry that came back as a bare `{}` — or as `{ comment:
// null }` — would otherwise pass for "ask again with no comment", which is the
// one answer that must never be reached by accident: it spends the descriptor.
const isDrop = (r) => !!r && 'comment' in r && r.comment === undefined;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// A REAL BoostBox descriptor, lifted verbatim from a live boost receipt —
// `/boost/<26-char ULID>`, 72 characters. Do not shorten it and do not invent
// one: the first version of this file used a made-up `https://tardbox.com/b/…`
// at 46 chars, which is 26 short, and every boundary case below is measured in
// characters against a recipient's commentAllowed. A fixture guessed at the
// wrong length makes the arithmetic look right while testing budgets no real
// payment ever sees — 46 fits inside a 64-char allowance and 72 does not, so
// the invented value hid the exact case the drop-the-descriptor rule exists
// for. Same rule as everywhere else in this repo: build the fixture from the
// wire.
const DESC = 'rss::payment::boost https://tardbox.com/boost/01M005ZZ2JE2J9BPVYVN2F3K0K';
// Streaming settlements carry the longer verb (boostbox.ts downgrades 'auto' →
// 'stream'), so the worst case is one character more. Pinned separately because
// the streaming path is the one that runs unattended.
const DESC_STREAM = 'rss::payment::stream https://tardbox.com/boost/01M005ZZ2JE2J9BPVYVN2F3K0K';
const MSG = 'great episode, thanks for the show';
// What BoostBox ACTUALLY returns, measured against the live service on
// 2026-08-23: the descriptor with the typed message already appended, separated
// by a plain space. Lifted from a real receipt — the wire read
// `…X90JV helipad test — helipad test`, and the plain space before the first
// copy against the ` — ` before the second is what proves which side added
// which. Do not "correct" this fixture to a bare descriptor: the bare form is
// DESC above, and this file needs both.
const PADDED = `${DESC} ${MSG}`;
// The 2026-09-16 refusal, which is about a descriptor that does not fit AT ALL.
// The reason string below is verbatim from the failing screen; the descriptor
// bytes are not, so this is the real shape padded to the length that incident
// measured — 91 characters — rather than a URL invented whole. The length and
// the limit are what the arithmetic turns on, and both are from the wire.
const DESC_91 = `rss::payment::boost https://tardbox.com/boost/${'0'.repeat(91 - 'rss::payment::boost https://tardbox.com/boost/'.length)}`;

console.log('buildLnurlComment — the descriptor survives whole or not at all');
{
  // The generous case every mainstream service actually presents.
  check(
    'both fit: descriptor first, message after',
    buildLnurlComment({ desc: DESC, message: MSG }, 255),
    `${DESC} — ${MSG}`,
  );

  // THE regression. Budget holds the descriptor and nothing more. The old
  // join-then-slice returned `${DESC} — grea`; the point is not that the prose
  // is short, it is that the descriptor must not be the thing that gets cut.
  check(
    'exactly enough for the descriptor: message dropped, URL intact',
    buildLnurlComment({ desc: DESC, message: MSG }, DESC.length),
    DESC,
  );

  // One char past the descriptor: not enough for ' — ' plus a character, so a
  // dangling separator is the only other option. Don't emit one.
  check(
    'no room for separator + prose: descriptor alone, no dangling dash',
    buildLnurlComment({ desc: DESC, message: MSG }, DESC.length + 2),
    DESC,
  );

  check(
    'room for exactly one character of prose',
    buildLnurlComment({ desc: DESC, message: MSG }, DESC.length + 4),
    `${DESC} — g`,
  );

  // Budget below the descriptor. Sending a clipped URL is strictly worse than
  // sending none: it 404s AND consumes the allowance the prose could have used.
  check(
    'descriptor does not fit: dropped entirely, message takes the budget',
    buildLnurlComment({ desc: DESC, message: MSG }, 20),
    MSG.slice(0, 20),
  );

  // The case the invented 46-char fixture could not express. A real descriptor
  // is 72 characters, so a 64-char allowance — a perfectly ordinary LNURL
  // setting — cannot hold it. This is the live scenario the whole rule exists
  // for, and with the old fixture it silently tested the opposite branch.
  check(
    'a real 72-char descriptor does not fit a 64-char allowance',
    buildLnurlComment({ desc: DESC, message: MSG }, 64),
    MSG.slice(0, 64),
  );
  check(
    'a real descriptor DOES fit the common 255-char allowance',
    buildLnurlComment({ desc: DESC, message: MSG }, 255),
    `${DESC} — ${MSG}`,
  );

  // Streaming settlements are one character longer and run unattended, so the
  // boundary is checked on the exact wire string that path emits.
  check(
    'a stream descriptor survives whole at its own exact length',
    buildLnurlComment({ desc: DESC_STREAM, message: MSG }, DESC_STREAM.length),
    DESC_STREAM,
  );
  check(
    'a stream descriptor one char short of fitting is dropped, not clipped',
    buildLnurlComment({ desc: DESC_STREAM, message: MSG }, DESC_STREAM.length - 1),
    MSG.slice(0, DESC_STREAM.length - 1),
  );
  check(
    'descriptor does not fit and there is no message: nothing rather than a broken URL',
    buildLnurlComment({ desc: DESC }, 20),
    undefined,
  );
}

console.log('\nbuildLnurlComment — the GIF URL on the last line survives whole or not at all');
{
  // A picked GIF is appended to the message as a bare URL on its own line
  // (lib/giphy.ts `withGif`). This is that wire string, built by the same rule.
  // The old slice cut it mid-URL — `…media.gi` — a dead link that still spent
  // the allowance, the same failure the descriptor rule above exists for.
  const GIF = 'https://media.giphy.com/media/3o7TKSjRrfIPjeiVyM/giphy.gif';
  const WITH_GIF = `${MSG}\n${GIF}`;
  check(
    'both fit: descriptor, message and the whole GIF URL',
    buildLnurlComment({ desc: DESC, message: WITH_GIF }, 255),
    `${DESC} — ${WITH_GIF}`,
  );
  check(
    'a cut inside the GIF URL drops the URL and keeps the words',
    buildLnurlComment({ desc: DESC, message: WITH_GIF }, DESC.length + 3 + MSG.length + 10),
    `${DESC} — ${MSG}`,
  );
  check(
    'no descriptor: a cut inside the URL keeps the words only',
    buildLnurlComment({ message: WITH_GIF }, MSG.length + 10),
    MSG,
  );
  check(
    'a GIF-only message that does not fit: descriptor alone, no URL fragment',
    buildLnurlComment({ desc: DESC, message: GIF }, DESC.length + 3 + 20),
    DESC,
  );
  check(
    'a GIF-only message that does not fit and no descriptor: no comment',
    buildLnurlComment({ message: GIF }, 20),
    undefined,
  );
  check(
    'a URL that ends exactly at the budget is whole, so it stays',
    buildLnurlComment({ message: WITH_GIF }, WITH_GIF.length),
    WITH_GIF,
  );
  // boostmebitch.com's GIFs come from gifs.nostr.build since 2026-11-14: a
  // 93-character URL (lib/gifs/nostr-build.ts `nbGifUrl`), not GIPHY's 58. The
  // rule must not care which host — it protects a URL alone on the last line.
  const NB_GIF = `https://gifs.nostr.build/${'a'.repeat(64)}.gif`;
  const WITH_NB = `${MSG}\n${NB_GIF}`;
  check(
    'nostr.build: the whole 93-character URL stays when it fits',
    buildLnurlComment({ desc: DESC, message: WITH_NB }, DESC.length + 3 + WITH_NB.length),
    `${DESC} — ${WITH_NB}`,
  );
  check(
    'nostr.build: a cut inside the URL drops the URL and keeps the words',
    buildLnurlComment({ desc: DESC, message: WITH_NB }, DESC.length + 3 + MSG.length + 60),
    `${DESC} — ${MSG}`,
  );
  // Must still work: only a URL alone on the last line is protected. Prose is
  // still cut mid-word, as it always was — the vectors above with
  // MSG.slice(0, n) pin the same thing.
  check(
    'a non-URL word is still cut mid-word',
    buildLnurlComment({ message: 'httpish words go here' }, 5),
    'httpi',
  );
  // A cut ON the newline before the URL is the same cut one character earlier.
  // It once kept the newline, so a SMALLER budget gave a LONGER comment.
  check(
    'a cut on the newline before the URL leaves no dangling newline',
    buildLnurlComment({ message: WITH_GIF }, MSG.length + 1),
    MSG,
  );
  check(
    'a cut on the newline before the URL, with a descriptor',
    buildLnurlComment({ desc: DESC, message: WITH_GIF }, DESC.length + 3 + MSG.length + 1),
    `${DESC} — ${MSG}`,
  );
  // Must still work: prose cut ON a space keeps it, exactly as the old slice did.
  check(
    'prose cut on a space is cut exactly as before',
    buildLnurlComment({ message: MSG }, 6),
    MSG.slice(0, 6),
  );
  // Must still work: a link TYPED inside the prose is not the GIF. A boost with
  // no GIF sends the comment it always did, on every LNURL leg and every zap.
  const TYPED = 'loved it, see https://example.com/some/long/path for the clip';
  check(
    'a link typed inside the prose is cut as it always was',
    buildLnurlComment({ message: TYPED }, 25),
    TYPED.slice(0, 25),
  );
  check(
    'a message that opens with a typed link is cut as it always was',
    buildLnurlComment({ message: `https://example.com/clip and ${MSG}` }, 15),
    'https://example',
  );
  // TOTAL, like the descriptor sweep above: whole or absent, never a fragment,
  // never its newline alone, never over budget.
  let broken = null;
  for (let budget = 0; budget <= 200 && !broken; budget++) {
    for (const desc of [undefined, DESC]) {
      const out = buildLnurlComment({ desc, message: WITH_GIF }, budget);
      if (out == null) continue;
      if (out.length > budget) broken = { budget, desc: !!desc, why: 'over budget' };
      else if (out.includes('https://media.') && !out.includes(GIF)) broken = { budget, desc: !!desc, why: 'URL fragment' };
      else if (out.endsWith('\n')) broken = { budget, desc: !!desc, why: 'dangling newline' };
    }
  }
  check('a GIF URL is whole or absent and never leaves its newline, budgets 0..200', broken, null);

  // (naive) the blind slice this replaced, on the same wire string — proof the
  // vectors above can fail, and that it agrees wherever no GIF is cut.
  const naiveSlice = (desc, message, budget) => {
    if (!desc) return message.slice(0, budget) || undefined;
    const room = budget - desc.length - 3;
    return room < 1 ? desc : `${desc} — ${message.slice(0, room)}`;
  };
  const CUT = DESC.length + 3 + MSG.length + 10;
  check(
    '(naive slice) really did emit a clipped GIF URL',
    naiveSlice(DESC, WITH_GIF, CUT),
    `${DESC} — ${MSG}\nhttps://m`,
  );
  check(
    '(naive slice) disagrees where the cut lands inside the URL',
    buildLnurlComment({ desc: DESC, message: WITH_GIF }, CUT) !== naiveSlice(DESC, WITH_GIF, CUT),
    true,
  );
  check(
    '(naive slice) disagrees with no descriptor too',
    buildLnurlComment({ message: WITH_GIF }, MSG.length + 10) !== naiveSlice(undefined, WITH_GIF, MSG.length + 10),
    true,
  );
  check(
    '(naive slice) agrees when the whole URL fits',
    buildLnurlComment({ desc: DESC, message: WITH_GIF }, 255) === naiveSlice(DESC, WITH_GIF, 255),
    true,
  );
  check(
    '(naive slice) agrees on plain prose cut mid-word',
    buildLnurlComment({ desc: DESC, message: MSG }, DESC.length + 3 + 10) === naiveSlice(DESC, MSG, DESC.length + 3 + 10),
    true,
  );
  check(
    '(naive slice) agrees on a typed link',
    buildLnurlComment({ desc: DESC, message: TYPED }, DESC.length + 3 + 25) === naiveSlice(DESC, TYPED, DESC.length + 3 + 25),
    true,
  );
}

console.log('\nbuildLnurlComment — the must-still-work half');
{
  // BoostBox failure is non-fatal by design; the plain message path is what
  // every non-BoostBox leg has always used and must not regress.
  check('no descriptor: message clipped as before', buildLnurlComment({ message: MSG }, 10), MSG.slice(0, 10));
  check('no descriptor, generous budget: message verbatim', buildLnurlComment({ message: MSG }, 255), MSG);
  check('descriptor alone when there is no message', buildLnurlComment({ desc: DESC }, 255), DESC);

  // commentAllowed absent or 0 means the service takes no comment. Sending one
  // anyway is a spec violation and some servers reject the whole callback.
  check('commentAllowed 0: no comment', buildLnurlComment({ desc: DESC, message: MSG }, 0), undefined);
  check('commentAllowed absent: no comment', buildLnurlComment({ desc: DESC, message: MSG }, undefined), undefined);

  // Empty and whitespace-only inputs must not become a stray separator or a
  // comment made of spaces.
  check('empty message is not a dangling separator', buildLnurlComment({ desc: DESC, message: '' }, 255), DESC);
  check('whitespace-only message is dropped', buildLnurlComment({ desc: DESC, message: '   ' }, 255), DESC);
  check('nothing at all', buildLnurlComment({}, 255), undefined);
  check('whitespace-only everything', buildLnurlComment({ desc: '  ', message: '  ' }, 255), undefined);
}

console.log('\nbuildLnurlComment — never exceeds the budget');
{
  // The one property a recipient's server enforces. Sweep every budget across
  // the interesting range rather than trusting the arithmetic above.
  let over = null;
  for (let budget = 0; budget <= 200; budget++) {
    const out = buildLnurlComment({ desc: DESC, message: MSG }, budget);
    if (out != null && out.length > budget) { over = { budget, len: out.length }; break; }
  }
  check('output never exceeds commentAllowed, for any budget 0..200', over, null);

  // And whenever a descriptor IS emitted it is the complete one — the property
  // the whole function exists for, asserted independently of the cases above.
  let clipped = null;
  for (let budget = 0; budget <= 200; budget++) {
    const out = buildLnurlComment({ desc: DESC, message: MSG }, budget);
    if (out?.startsWith('rss::payment') && !out.startsWith(DESC)) { clipped = { budget, out }; break; }
  }
  check('a descriptor is never emitted truncated', clipped, null);
}

console.log('\nthe descriptor is normalised — a padded desc must not duplicate the message');
{
  // The bug: BoostBox pads `desc` with the message, this appended it again, and
  // the recipient read the prose twice.
  check(
    'a padded descriptor emits the message exactly once',
    buildLnurlComment({ desc: PADDED, message: MSG }, 255),
    `${DESC} — ${MSG}`,
  );
  check(
    'and matches what a bare descriptor would have produced',
    buildLnurlComment({ desc: PADDED, message: MSG }, 255),
    buildLnurlComment({ desc: DESC, message: MSG }, 255),
  );

  // THE expensive half, and the reason this is a check and not a tidy-up. A
  // padded desc is longer than the descriptor, so it crosses the budget early,
  // hits the drop-it-entirely branch, and the leg goes out with NO
  // machine-readable metadata — precisely the failure this file exists for,
  // arriving from the far side.
  const LONG = 'x'.repeat(200);
  const withGuard = buildLnurlComment({ desc: `${DESC} ${LONG}`, message: LONG }, 255);
  check(
    'a long message no longer destroys the descriptor',
    withGuard.startsWith(DESC),
    true,
  );
  check('...and the descriptor is still whole', withGuard.includes(DESC), true);

  // Must-still-work: the bare form, the streaming verb, and anything we do not
  // recognise. An unknown descriptor format belongs to a writer newer than us
  // and rides through untouched — mangling it would be a dead URL, which is
  // strictly worse than the duplication being fixed here.
  check('a bare descriptor is unchanged', buildLnurlComment({ desc: DESC }, 255), DESC);
  check('the streaming verb normalises too',
    buildLnurlComment({ desc: `${DESC_STREAM} ${MSG}`, message: MSG }, 255),
    `${DESC_STREAM} — ${MSG}`);
  check('an unrecognised descriptor is carried verbatim',
    buildLnurlComment({ desc: 'something-else-entirely' }, 255), 'something-else-entirely');
  check('a descriptor with no URL is carried verbatim',
    buildLnurlComment({ desc: 'rss::payment::boost' }, 255), 'rss::payment::boost');

  // The tempting wrong implementation: strip by detecting the message. It works
  // on the vector above and breaks the moment the service truncates its copy,
  // emitting a clipped duplicate beside a whole one.
  const naiveStrip = (desc, message) =>
    message && desc.endsWith(message) ? desc.slice(0, -message.length).trimEnd() : desc;
  const TRUNCATED = `${DESC} ${MSG.slice(0, 10)}`;
  check(
    '(naive endsWith) disagrees when the service truncated its copy',
    naiveStrip(TRUNCATED, MSG) !== DESC,
    true,
  );
  check(
    '...while the shipping rule still recovers the descriptor',
    buildLnurlComment({ desc: TRUNCATED, message: MSG }, 255),
    `${DESC} — ${MSG}`,
  );
}

console.log('\n(naive) the join-then-slice this replaced');
{
  // No prior export to run these against — the function is new — so run them
  // against the implementation that shipped, which is the one that cut the URL.
  const naive = (desc, message, budget) => {
    const userMsg = message?.trim() || undefined;
    const comment = desc ? (userMsg ? `${desc} — ${userMsg}` : desc) : userMsg;
    if (!comment || (budget ?? 0) <= 0) return undefined;
    return comment.slice(0, budget);
  };
  // At a tight budget the old code emits a truncated URL; ours must not agree.
  check(
    '(naive) disagrees where it truncated the descriptor',
    buildLnurlComment({ desc: DESC, message: MSG }, 50) !== naive(DESC, MSG, 50),
    true,
  );
  check(
    '(naive) really did emit a clipped descriptor',
    naive(DESC, MSG, 50).startsWith(DESC),
    false,
  );
  // …and agrees on the generous budget, so the divergence is specific to the
  // bug rather than this being a wholly different function.
  check(
    '(naive) agrees when everything fits',
    buildLnurlComment({ desc: DESC, message: MSG }, 255) === naive(DESC, MSG, 255),
    true,
  );
}

console.log('\nthe reason a service gave, out of four body shapes');
{
  // Every one of these is a body shape observed in the wild or specified.
  // `lnurlErrorReason` exists because reading only LUD-06's `reason` reported
  // "no invoice" over a service that had said exactly what was wrong.
  check(
    'LUD-06 `reason`',
    lnurlErrorReason('{"status":"ERROR","reason":"comment too long"}'),
    'comment too long',
  );
  // VERBATIM from getalby.com, 2026-09-11. Note `error` is a BOOLEAN here: a
  // reader that takes `error` before checking its type reports the reason
  // "true", which is how this shape defeats the obvious implementation.
  check(
    'Alby `{ error: true, message }`',
    lnurlErrorReason('{"error":true,"message":"length 105 exceeds limit 90"}'),
    'length 105 exceeds limit 90',
  );
  check(
    '`error` as the string itself',
    lnurlErrorReason('{"error":"comment exceeds maximum length"}'),
    'comment exceeds maximum length',
  );
  check('a plain-text body', lnurlErrorReason('Comment is too long'), 'Comment is too long');
  check('a success body yields nothing', lnurlErrorReason('{"pr":"lnbc10n1..."}'), undefined);
  check('an empty body yields nothing', lnurlErrorReason(''), undefined);
  check('a JSON body with nothing to say', lnurlErrorReason('{"status":"OK"}'), undefined);
}

console.log('\nwhether the callback refused at all — the gate the retry sits behind');
{
  // A refusal arrives as a 200 carrying the LUD-06 error body at least as often
  // as it arrives as a 4xx. Reading only the status skips the retry for every
  // one of those, so this predicate decides whether the comment-length fix runs.
  check('LUD-06 error on a 200', lnurlCallbackRefused(200, '{"status":"ERROR","reason":"comment too long"}'), true);
  check('Alby error body on a 400',
    lnurlCallbackRefused(400, '{"error":true,"message":"length 105 exceeds limit 90"}'), true);
  check('a bare 400 with no body at all', lnurlCallbackRefused(400, ''), true);
  check('a 200 that says something but carries no invoice',
    lnurlCallbackRefused(200, '{"message":"Length 91 exceeds limit 90"}'), true);
  check('a plain-text 200', lnurlCallbackRefused(200, 'Comment is too long'), true);

  // MUST-STILL-WORK. Treating a good answer as a refusal would retry a
  // successful invoice request and then throw over an invoice we were handed.
  check('a 200 carrying an invoice is not a refusal',
    lnurlCallbackRefused(200, '{"pr":"lnbc10n1pjxyz","routes":[]}'), false);
  check('...with successAction beside it', lnurlCallbackRefused(200,
    '{"pr":"lnbc10n1pjxyz","successAction":{"tag":"message","message":"thanks!"}}'), false);
  check('...and a 201 is still a success', lnurlCallbackRefused(201, '{"pr":"lnbc10n1pjxyz"}'), false);
  check('a 200 with nothing to say and no invoice is left to the caller',
    lnurlCallbackRefused(200, '{"status":"OK"}'), false);

  // (naive) the status-only test both call sites used to share, which sendZap
  // fixed and fetchLnInvoice did not.
  const naive = (status) => status < 200 || status >= 300;
  check('(naive) misses the 200-shaped refusal this exists for',
    naive(200) !== lnurlCallbackRefused(200, '{"status":"ERROR","reason":"comment too long"}'), true);
  check('(naive) agrees on an ordinary 4xx',
    naive(400) === lnurlCallbackRefused(400, '{"status":"ERROR","reason":"comment too long"}'), true);
  check('(naive) agrees on an ordinary success',
    naive(200) === lnurlCallbackRefused(200, '{"pr":"lnbc10n1pjxyz"}'), true);
}

console.log('\nwhich refusals earn a retry, and with what');
{
  // The measured case. Alby advertised commentAllowed 255, so the comment was
  // built at 105 — correctly — and the service enforced 90. Failing there
  // sends no sats at all; the retry keeps the descriptor and drops the prose.
  const SENT = buildLnurlComment({ desc: DESC, message: MSG }, 255);
  // 108 with this fixture's message; the measured incident sent 105. What the
  // vector pins is the extraction, not the arithmetic of one particular prose.
  check('the sent comment is over the limit Alby enforced', SENT.length > 90, true);
  const r = lnurlCommentRetry(
    { desc: DESC, message: MSG },
    'length 105 exceeds limit 90',
    SENT,
  );
  check('it retries', !!r, true);
  check('...inside the limit the service stated', r.comment.length <= 90, true);
  check('...keeping the descriptor WHOLE', r.comment.startsWith(DESC), true);

  // The limit is read by arithmetic, not by phrasing: a limit is smaller than
  // the length that exceeded it, so 105 can never be mistaken for the budget.
  check('...and never mistakes the exceeded length for the limit', r.comment.length < 105, true);

  // No stated limit at all — fall back to the descriptor alone.
  const bare = lnurlCommentRetry({ desc: DESC, message: MSG }, 'Comment is too long', SENT);
  check('an unnumbered refusal still retries', !!bare, true);
  check('...with the descriptor and nothing else', bare.comment, DESC);

  // MUST-STILL-WORK: a refusal about anything else is not a comment problem,
  // and retrying it is a wasted round trip on every leg of a wallet that is
  // simply down.
  for (const why of [
    'insufficient balance',
    'no route to destination',
    'Recipient wallet error. Please contact the recipient.',
    'invalid amount 1000',
  ]) {
    check(`no retry for "${why}"`, lnurlCommentRetry({ desc: DESC, message: MSG }, why, SENT), null);
  }
  check(
    'no retry without a reason at all',
    lnurlCommentRetry({ desc: DESC, message: MSG }, undefined, SENT),
    null,
  );
  check(
    'no retry when nothing was sent',
    lnurlCommentRetry({ desc: DESC, message: MSG }, 'comment too long', ''),
    null,
  );

  // THE 2026-09-16 INCIDENT, and the reason the third answer exists. A live
  // Nostr stream zap to pearlwolf53@breez.tips sent the descriptor alone at 91
  // characters against a service that enforced 90, with no typed message. The
  // descriptor is whole-or-nothing and there was no prose to fall back to, so
  // there is no shorter comment to build — and answering `null` there failed
  // the whole zap over metadata the payment never needed.
  const SENT_91 = buildLnurlComment({ desc: DESC_91 }, 255);
  check('the incident sent exactly 91 characters', SENT_91.length, 91);
  check('...and nothing shorter can be built at the enforced 90',
    buildLnurlComment({ desc: DESC_91 }, 90), undefined);
  check(
    'a length refusal with nothing shorter to send asks again with NO comment',
    isDrop(lnurlCommentRetry({ desc: DESC_91 }, 'Length 91 exceeds limit 90', SENT_91)),
    true,
  );
  // The same branch on a wire-exact fixture: a real 72-char descriptor against
  // a 64-char allowance, which is an ordinary LNURL setting.
  check(
    'a real descriptor too long for a real allowance drops the comment, not the payment',
    isDrop(lnurlCommentRetry({ desc: DESC }, 'comment exceeds 64', DESC)),
    true,
  );

  // Nothing left to BUILD is now a comment-less retry rather than a dead leg.
  // It costs the user's prose on a rail where the comment is the only copy,
  // which is why both call sites log it — but the leg pays, and a leg that
  // does not pay communicates nothing to the recipient either.
  check(
    'no descriptor to keep: the comment goes, the payment does not',
    isDrop(lnurlCommentRetry({ message: MSG }, 'comment too long', 'a'.repeat(105))),
    true,
  );

  // THE LOOP GUARD, which moved rather than went away. A comment that is not
  // SHORTER than the rejected one is still never sent a second time — it is
  // answered with the drop instead of with a failure, and a comment-less ask
  // is a different request, so this still cannot loop.
  const SHORT = 'rss::payment::boost https://x.co/b/1';
  check(
    'a retry that is not shorter is never re-sent',
    lnurlCommentRetry({ desc: SHORT }, 'comment too long', SHORT)?.comment,
    undefined,
  );
  check(
    '...and it is the drop, not a refusal',
    isDrop(lnurlCommentRetry({ desc: SHORT }, 'comment too long', SHORT)),
    true,
  );

  // MUST-STILL-WORK, and the property the whole drop arm hangs on: it is only
  // ever the answer to a LENGTH refusal. A wallet that is simply down must
  // still get `null`, or every leg pays a second round trip to learn nothing.
  let leaked = null;
  for (const why of [
    'insufficient balance',
    'no route to destination',
    'Recipient wallet error. Please contact the recipient.',
    'invalid amount 1000',
    undefined,
  ]) {
    if (lnurlCommentRetry({ desc: DESC_91 }, why, SENT_91) !== null) { leaked = why ?? '(none)'; break; }
  }
  check('the drop never answers a refusal that is not about length', leaked, null);

  // And it never displaces a comment that WOULD have fitted: given a stated
  // limit and prose to spend it on, the shorter comment still wins.
  const SENT_FITS = buildLnurlComment({ desc: DESC, message: MSG }, 255);
  const fitted = lnurlCommentRetry({ desc: DESC, message: MSG }, 'length 105 exceeds limit 90', SENT_FITS);
  check('a buildable shorter comment is still preferred to dropping it', isDrop(fitted), false);
  check('...and it is the descriptor that survives', fitted.comment.startsWith(DESC), true);
}

console.log('\n(naive) the leg that simply failed');
{
  // The shipping behaviour this replaces: a comment-length refusal threw, so
  // the sats never left. There is no prior function to run these against —
  // the old code had no retry at all — so `naive` is that absence.
  const naive = () => null;
  const SENT = buildLnurlComment({ desc: DESC, message: MSG }, 255);
  check(
    '(naive) sent nothing where we now send the descriptor',
    naive() !== lnurlCommentRetry({ desc: DESC, message: MSG }, 'length 105 exceeds limit 90', SENT),
    true,
  );
  check(
    '(naive) agrees on a refusal that is not about length',
    naive() === lnurlCommentRetry({ desc: DESC, message: MSG }, 'insufficient balance', SENT),
    true,
  );
  // The 2026-09-16 half of the same absence. Before the drop arm this file's
  // own shipping rule ALSO returned null here, so the zap died with the sats in
  // the wallet — a second-generation version of the bug the retry was written
  // against, arriving where no shorter comment exists.
  const SENT_91 = buildLnurlComment({ desc: DESC_91 }, 255);
  check(
    '(naive) failed the zap where we now pay with no comment',
    naive() !== lnurlCommentRetry({ desc: DESC_91 }, 'Length 91 exceeds limit 90', SENT_91),
    true,
  );
}

// ── explainPaymentError: the failed-leg text a user reads ──────────────────
// Lives here because its most common input is this file's subject: an LNURL
// refusal. `nothingSent` is a MONEY claim ("you still have these sats"), so it
// is pinned in both directions: true for the throws that precede any payment
// request, and FALSE for every error that proves nothing — a false "nothing
// was sent" is what talks someone into paying twice.
console.log('\nexplainPaymentError');
{
  // Every string below is the shipping throw site's own wording, several of
  // them verbatim from a real boost screen (2026-09-25).
  const PROVEN = [
    ['Failed to connect to wss://relay.getalby.com', 'yours', /relay\.getalby\.com/],
    ['zap via nwc wallet did not complete: Failed to connect to wss://relay.getalby.com/v1', 'yours', /relay\.getalby\.com\)/],
    ['LNURL callback failed (400): Recipient wallet error. Please contact the recipient.', 'recipient', /Recipient wallet error/],
    ['LNURL service: Amount out of range', 'recipient', /Amount out of range/],
    ['LNURL lookup failed for x@example.com', 'recipient', /did not answer/],
    ['LNURL server for x@example.com returned an amountless invoice', 'recipient', /wrong amount/],
    ['Zap invoice amount mismatch: requested 1000 msat, invoice is for 2000', 'recipient', /wrong amount/],
    ['Spark rail does not support keysend (node-pubkey recipient)', 'yours', /your Spark wallet cannot pay a node/],
    // `weblnKeysend`'s own refusal: a WebLN wallet with no `keysend`. It once
    // read "your Spark wallet" too — the arm matched the words, not the wallet.
    ['This WebLN wallet does not support keysend', 'yours', /your WebLN wallet cannot pay a node/],
    ['No payment provider available (connect NWC, Spark, or WebLN)', 'yours', /No wallet/],
    [WALLET_CHANGED_MSG, 'yours', /^The wallet changed before this was paid\.$/],
    [`keysend: refused; LNURL retry: ${WALLET_CHANGED_MSG}`, 'yours', /^The wallet changed/],
    // Thrown before the SDK picks a coin (`payLightningInvoice`, 0.16.0).
    ['maxFeeSats does not cover fee estimate', 'unknown', /network fee/],
    ['payment engine failed to load — nothing was sent (x)', 'unknown', /did not load/],
    // A keysend that provably sent nothing, retried over LNURL: the retry decides.
    ['keysend: no route found; LNURL retry: LNURL callback failed (503): down for maintenance', 'recipient', /maintenance/],
  ];
  for (const [raw, whose, text] of PROVEN) {
    const x = explainPaymentError(raw);
    check(`"${raw.slice(0, 60)}" → nothing sent, ${whose}`, [x.nothingSent, x.whose, text.test(x.cause)], [true, whose, true]);
  }
  // Others can be paid already, so this one names no next step. "Boost again" pays them twice.
  check('a changed wallet gives no advice to boost again', explainPaymentError(WALLET_CHANGED_MSG).action, undefined);
  // A bare status is not quoted as though it were a reason.
  check('a bare status is not quoted', explainPaymentError('LNURL callback failed: 500').cause.includes('"'), false);

  // THE SAFETY HALF. None of these proves the sats stayed in the wallet.
  const UNPROVEN = [
    'PAYMENT_FAILED: payment failed',
    'keysend: PAYMENT_FAILED: Failed to connect to peer',
    'insufficient balance',
    'QUOTA_EXCEEDED: budget exceeded',
    'User rejected the request',
    'RESTRICTED: not allowed',
    'no route found',
    'publish timed out',
    'Failed to contact SSP',
    'Failed to fetch',
    'Failed to authenticate after unauthorized response',
    'response from NWC failed validation: {"preimage":null}',
    'Something nobody has seen before',
    '',
  ];
  for (const raw of UNPROVEN) {
    check(`"${raw}" never claims nothing was sent`, explainPaymentError(raw).nothingSent, false);
  }
  // `naive()`: "the leg failed, so nothing moved". It fails the safety half.
  const naive = () => ({ nothingSent: true });
  check('(naive) "failed means unpaid" claims nothing was sent for PAYMENT_FAILED',
    naive().nothingSent !== explainPaymentError('PAYMENT_FAILED: payment failed').nothingSent, true);
}

// ── unreachableWalletRelay: the pre-boost "cannot reach your relay" notice ──
// The boost modal prints it over the balance before the user pays, so a match
// on a wallet that is merely REFUSING something tells a working wallet it is
// offline. The first two strings are the Alby SDK's own throw
// (`"Failed to connect to " + relayUrl`, in `_checkConnected`).
console.log('\nunreachableWalletRelay');
{
  const HOSTS = [
    ['Failed to connect to wss://relay.getalby.com', 'relay.getalby.com'],
    ['Failed to connect to wss://relay.getalby.com/v1', 'relay.getalby.com'],
    ['zap via nwc wallet did not complete: Failed to connect to wss://relay.getalby.com/v1', 'relay.getalby.com'],
  ];
  for (const [raw, host] of HOSTS) check(`"${raw.slice(0, 60)}" → ${host}`, unreachableWalletRelay(raw), host);

  // Must still work: none of these says OUR relay never opened.
  const NOT = [
    'keysend: PAYMENT_FAILED: Failed to connect to peer',
    'UNAUTHORIZED: this connection is not allowed to get_balance',
    'RESTRICTED: websocket connection permission denied',
    'reply timeout: event abc',
    'publish timed out',
    '',
    undefined,
  ];
  for (const raw of NOT) check(`${JSON.stringify(raw)} → null`, unreachableWalletRelay(raw), null);

  // `naive()`: the socket heuristic the lease uses to discard a client
  // (`isSocketSuspect`) — right for "dial fresh next time", wrong for telling
  // the user their wallet is offline. It flags the refusal above.
  const naive = (raw) => (/not connected|connection|websocket|socket closed/i.test(raw) ? 'offline' : null);
  check('(naive) the socket heuristic calls a permission refusal "offline"',
    naive('RESTRICTED: websocket connection permission denied') !== unreachableWalletRelay('RESTRICTED: websocket connection permission denied'), true);
}

// ── retryableLegs: which legs the "Retry failed" button may pay again ─────
// A money decision in the other direction from `nothingSent`: a leg on this
// list is PAID AGAIN. So every leg that may already have paid must stay off it,
// and the order must be the one `sendBoost` pays in (biggest share first).
console.log('\nretryableLegs');
{
  const R = { name: 'x', address: 'x@example.com', type: 'lnaddress', split: 1 };
  const leg = (sats, extra) => ({ recipient: R, sats, ok: false, ...extra });
  const RELAY = 'Failed to connect to wss://relay.getalby.com';
  const results = [
    leg(10, { error: RELAY }),                                   // 0 retry
    leg(70, { error: RELAY }),                                   // 1 retry, biggest
    leg(50, { ok: true, preimage: 'p' }),                         // 2 paid
    leg(40, { indeterminate: true, error: RELAY }),              // 3 may have paid — text is NOT read
    leg(30, { error: 'PAYMENT_FAILED: payment failed' }),        // 4 no proof
    undefined,                                                    // 5 never settled
    leg(0, { error: RELAY }),                                    // 6 zero-sat
    leg(20, { error: 'LNURL callback failed (400): Recipient wallet error.' }), // 7 retry
    leg(25, { error: 'keysend: no route found; LNURL retry: ' + RELAY }),         // 8 retry: the retry half decides
    leg(35, { error: 'publish timed out' }),                     // 9 no proof
    leg(15, { error: 'Wallet did not answer in time — this payment may still have been sent.' }), // 10 no proof
  ];
  check('only proven-unsent legs, biggest share first', retryableLegs(results), [1, 8, 7, 0]);
  check('nothing to retry after a clean boost', retryableLegs([leg(5, { ok: true }), leg(3, { ok: true })]), []);
  check('an empty result list', retryableLegs([]), []);

  // `naive()`: "retry whatever did not succeed". It re-pays the unanswered
  // wallet and the bare PAYMENT_FAILED — the double-pay invariant 11 forbids.
  const naive = (rs) => rs.map((r, i) => (r && !r.ok ? i : -1)).filter((i) => i >= 0);
  check('(naive) re-pays an indeterminate leg', naive(results).includes(3) && !retryableLegs(results).includes(3), true);
  check('(naive) re-pays PAYMENT_FAILED', naive(results).includes(4) && !retryableLegs(results).includes(4), true);

  // A leg that once went UNANSWERED carries `nwcCheck`: its payment hash. Its
  // first payment may have gone through, so it is paid again only under that
  // same hash (`resendLeg`, after the wallet says `failed`), where a second
  // payment cannot be taken twice. This button pays under a FRESH hash, so such
  // a leg never qualifies — not even when the resend's own error proves that
  // the resend sent nothing, which says nothing about the first attempt.
  const checked = { paymentHash: 'ab'.repeat(32), resend: { kind: 'invoice', invoice: 'lnbc1…' } };
  const withChecked = [...results, leg(90, { error: RELAY, nwcCheck: checked })]; // 11: resent, relay down
  check('a leg once unanswered is never retried under a new hash', retryableLegs(withChecked), [1, 8, 7, 0]);
  const before = (rs) => rs.map((r, i) => (r && !r.ok && !r.indeterminate && r.sats > 0 && explainPaymentError(r.error).nothingSent ? i : -1)).filter((i) => i >= 0);
  check('(naive: the rule before nwcCheck) re-pays it', before(withChecked).includes(11) && !retryableLegs(withChecked).includes(11), true);

  // A leg CANCEL kept from starting (`stoppedLeg`): no wallet was asked, so it
  // qualifies — by its FLAG. Its text alone proves nothing: the same words in
  // an LNURL reason or a library message must not make a leg retryable, and a
  // flag on a leg that also went unanswered (impossible from `stoppedLeg`, but
  // the guard order is the point) must not either.
  const stopped = [
    stoppedLeg(R, 60),                                                        // 0 retry
    leg(80, { error: LEG_STOPPED_MSG }),                                      // 1 text only: no
    leg(45, { stopped: true, indeterminate: true, error: LEG_STOPPED_MSG }), // 2 unanswered wins
    leg(0, { stopped: true, error: LEG_STOPPED_MSG }),                       // 3 zero-sat
    leg(30, { ok: true, preimage: 'p' }),                                     // 4 paid
  ];
  check('a cancelled leg is retried, by its flag only', retryableLegs(stopped), [0]);
  check('stoppedLeg is ok:false, stopped, with no hash', [stopped[0].ok, stopped[0].stopped, 'nwcCheck' in stopped[0]], [false, true, false]);
  // `naive()`: the rule before CANCEL existed reads the text, and its
  // allowlist does not know these words — the cancelled leg is lost for good.
  check('(naive: the rule before stopped) never offers the cancelled leg', before(stopped).includes(0), false);
}

// ── legLogFields: one leg as the bug report's payment log files it ────────
// The log is a PUBLIC issue. Each leg is recorded as a result and a fixed
// reason word, and the line must pass the playback-log allowlist — so a
// recipient's address, name, amount or the raw error text (which can quote a
// relay host or a recipient's own reason) never reaches it.
console.log('\nlegLogFields');
{
  const R = { name: 'Alice Artist', address: 'alice@example.com', type: 'lnaddress', split: 1 };
  const leg = (sats, extra) => ({ recipient: R, sats, ok: false, ...extra });
  const RAW = 'LNURL callback failed (400): ask alice@example.com, wss://relay.example.com';
  const cases = [
    [undefined, { res: 'none' }],
    [leg(777, { ok: true, preimage: 'p' }), { res: 'ok' }],
    [stoppedLeg(R, 777), { res: 'stop', why: 'cancelled' }],
    [leg(777, { indeterminate: true, error: 'Wallet did not answer in time' }), { res: 'unk', why: 'unanswered' }],
    [leg(777, { error: 'Failed to connect to wss://relay.getalby.com' }), { res: 'fail', why: 'relay_unreachable' }],
    [leg(777, { error: RAW }), { res: 'fail', why: 'lnurl_refused' }],
    [leg(777, { error: 'PAYMENT_FAILED: insufficient balance' }), { res: 'fail', why: 'balance' }],
    [leg(777, { error: 'something new' }), { res: 'fail', why: 'other' }],
  ];
  for (const [r, want] of cases) check(`${want.res}${want.why ? ' / ' + want.why : ''}`, legLogFields(r), want);
  const lines = cases.map(([r]) => formatPlaybackLogLine(new Date(0), 'pay.leg', { n: 1, to: 'lnaddr', ...legLogFields(r), ms: 60012 }));
  check('every line passes the public-issue allowlist', lines.every((l) => l !== null && isPlaybackLogLine(l)), true);
  check('no line carries the amount, the name, the address or the raw text',
    lines.some((l) => /777|alice|example|getalby|wss|callback/i.test(l)), false);
  // `naive()`: file the error text, which is what a console line holds. The
  // format forces it into 32 safe characters, so the filed word is the start
  // of a library sentence, not a reason — and on a shorter message, the
  // address itself (`alice_example.com`).
  const naive = (r) => formatPlaybackLogLine(new Date(0), 'pay.leg', { why: r.error });
  check('(naive) files library text, not a reason', /callback/i.test(naive(leg(777, { error: RAW }))), true);
  check('(naive) files the address', /alice_example/.test(naive(leg(777, { error: 'pay alice@example.com' }))), true);
}

// ── boostOutcome: the line at the top of a boost window ───────────────────
// "20 of 420 sats paid. CityBeach and DV were not paid." It is a money claim in
// both directions: "not paid" about a leg the wallet never answered makes
// someone pay it twice (invariant 11), and no line over a failed leg is the
// silence this was written against (2026-12-18).
console.log('\nboostOutcome');
{
  const NODE = '031ce2f133b5'.padEnd(66, '0');
  const who = (name, address = NODE, type = 'node') => ({ name, address, type, split: 1 });
  const paid = (r, sats) => ({ recipient: r, sats, ok: true, preimage: 'p' });
  const failed = (r, sats, extra) => ({ recipient: r, sats, ok: false, error: 'PAYMENT_FAILED: no route', ...extra });
  const [A, B, C] = [who('CityBeach'), who('DV'), who('Sovereign Feeds', 'x@example.com', 'lnaddress')];
  const text = (rs, total) => { const o = boostOutcome(rs, total); return o && boostOutcomeText(o); };

  check('every leg paid: no line', text([paid(A, 360), paid(C, 20)], 380), null);
  check('...also when the split left sats nobody could take', text([paid(A, 360)], 420), null);
  check('two failed', text([failed(A, 360), failed(B, 40), paid(C, 20)], 420), '20 of 420 sats paid. CityBeach and DV were not paid.');
  check('one failed', text([paid(A, 360), failed(B, 40), paid(C, 20)], 420), '380 of 420 sats paid. DV was not paid.');
  check('all failed', text([failed(A, 400), failed(C, 20)], 420), '0 of 420 sats paid. CityBeach and Sovereign Feeds were not paid.');
  check('a cancelled leg was not paid either', text([paid(A, 400), stoppedLeg(C, 20)], 420), '400 of 420 sats paid. Sovereign Feeds was not paid.');
  check('an unanswered leg is never "not paid"', text([failed(A, 360, { indeterminate: true }), failed(B, 40), paid(C, 20)], 420),
    '20 of 420 sats confirmed as paid. DV was not paid. CityBeach is unconfirmed: look below before you boost again.');
  check('...nor when another leg of the same name failed', text([failed(A, 5, { indeterminate: true }), failed(A, 5), paid(C, 90)], 100),
    '90 of 100 sats confirmed as paid. CityBeach is unconfirmed: look below before you boost again.');
  // A timeout or a broken connection that comes as a plain failure (a publish with
  // no OK; Spark and WebLN have no `?`) proves as little as no answer. The Spark
  // SDK throws "Failed to contact SSP" after its transfer to the service is made.
  for (const error of ['publish timeout: abc123', 'publish timed out', 'Payment timed out', 'keysend: UNAUTHORIZED; LNURL retry: publish timeout: abc123',
    'Failed to contact SSP', 'Failed to execute GraphQL query', 'Failed to initiate preimage swap', 'Failed to swap nodes for preimage',
    'Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) {
    check(`"${error}" is not called "not paid"`, text([paid(A, 400), failed(C, 20, { error })], 420),
      '400 of 420 sats confirmed as paid. Sovereign Feeds is unconfirmed: look below before you boost again.');
    check('...and is still not retryable', retryableLegs([failed(C, 20, { error })]), []);
  }
  // A verdict is one, and so is our own LNURL read that failed: no invoice, no payment.
  for (const error of ['PAYMENT_FAILED: no route', 'insufficient balance', 'direct: Failed to fetch; proxy: proxy returned 429', 'keysend: UNAUTHORIZED; LNURL retry: direct: Load failed; proxy: Load failed']) {
    check(`"${error}" is "not paid"`, boostOutcome([failed(C, 20, { error })], 20).unpaid, ['Sovereign Feeds']);
  }
  check('a cancelled leg never went out, whatever its text says', boostOutcome([{ ...stoppedLeg(C, 20), error: 'timed out' }], 20).unpaid, ['Sovereign Feeds']);
  check('paid on one track and not on another', text([paid(A, 100), paid(B, 5), paid(A, 100), failed(B, 5)], 210),
    '205 of 210 sats paid. DV was paid only in part.');
  check('biggest first, and commas in a name do not read as more names',
    text([failed(C, 20), failed(who('Mutton, Mead & Music'), 300), failed(B, 100)], 420),
    '0 of 420 sats paid. Mutton, Mead & Music · DV · Sovereign Feeds were not paid.');
  check('past four names the rest are counted', text(['a', 'b', 'c', 'd', 'e'].map((n, i) => failed(who(n), 10 - i)), 1234),
    '0 of 1,234 sats paid. a · b · c and 2 more were not paid.');
  check('a payee with no name shows its address', text([failed(who(''), 10), failed(who('  ', 'x@example.com', 'lnaddress'), 5)], 15),
    '0 of 15 sats paid. 031ce2f1…00000000 and x@example.com were not paid.');
  check('a name is one short line, and cannot turn our words around',
    text([failed(who('\u202eA\n\nB' + 'x'.repeat(90)), 10)], 10), `0 of 10 sats paid. A B${'x'.repeat(36)}… was not paid.`);
  check('...an address in its place neither', text([failed({ ...who('', '\u202ea\n@' + 'x'.repeat(90), 'lnaddress') }, 10)], 10),
    `0 of 10 sats paid. a @${'x'.repeat(36)}… was not paid.`);
  check('the sats alone, for a track row', boostOutcomeSats(boostOutcome([paid(A, 5), failed(B, 95)], 100)), '5 of 100 sats paid');

  // `naive()`: everyone who is not ok was not paid. It calls the unanswered
  // payee unpaid, over a payment the wallet may have made.
  const naive = (rs) => rs.filter((r) => !r.ok).map((r) => r.recipient.name);
  const asked = [failed(A, 360, { indeterminate: true }), paid(C, 60)];
  check('(naive) calls an unanswered payee unpaid', naive(asked).includes('CityBeach') && boostOutcome(asked, 420).unpaid.length === 0, true);

  console.log('\nboostClosesItself');
  const reported = boostOutcome([failed(A, 360), failed(B, 40), paid(C, 20)], 420);
  const slow = boostOutcome([paid(A, 400), failed(C, 20, { indeterminate: true })], 420);
  check('everyone paid: it closes', boostClosesItself(true, boostOutcome([paid(A, 400), paid(C, 20)], 420)), true);
  check('a failed, an unanswered, a cancelled leg: it stays', [reported, slow, boostOutcome([paid(A, 400), stoppedLeg(C, 20)], 420)].map((o) => boostClosesItself(true, o)), [false, false, false]);
  check('nothing paid, or the person is looking at one leg: it stays', [boostClosesItself(false, null), boostClosesItself(true, null, true)], [false, false]);
  // `naive()`: the rule before. Nothing to retry and nothing to ask about, so it
  // closed over the 400 sats of the report.
  const before = (rs) => rs.some((r) => r.ok) && !retryableLegs(rs).length && !rs.some((r) => r.indeterminate);
  check('(naive) closes over the reported boost', before([failed(A, 360), failed(B, 40), paid(C, 20)]) && !boostClosesItself(true, reported), true);

  console.log('\nboostCelebrates');
  check('all of it, most of it, half of it', [boostCelebrates(420, 420), boostCelebrates(380, 420), boostCelebrates(210, 420)], [true, true, true]);
  check('less than half, or nothing', [boostCelebrates(209, 420), boostCelebrates(20, 420), boostCelebrates(0, 420), boostCelebrates(0, 0)], [false, false, false, false]);
  // `naive()`: the rule before, any leg paid.
  check('(naive) celebrates 20 of 420 sats', 20 > 0 && !boostCelebrates(20, 420), true);

  {
    // A streamed payment that reached some of its receivers. Four cases: the
    // band gets 97 sats of 100 and the host 3, and the band's node is gone, or its address is silent for a while.
    console.log('\nmissedText, triedAgainText — what a streamed payment did not deliver');
    const leg = (name, sats, error, extra = {}) => ({ recipient: { name, type: 'node', address: `${name}@x.example`, split: 1 }, sats, ok: !error, ...(error ? { error } : {}), ...extra });
    const DEAD = 'received payment failed event: RouteNotFound';
    const SILENT = 'direct: Load failed; proxy: proxy returned 502';
    const cases = [['Band A', DEAD], ['Band B', 'PaymentSendingFailed: Failed to send the given payment.'], ['Singer C', SILENT], ['Singer D', 'LNURL lookup failed for d@x.example']];
    for (const [who, error] of cases) {
      const rs = [leg(who, 97, error), leg('Host', 3)];
      check(`${who}: 3 of 100 arrived, and the line names who got nothing`, [paidSats(rs), missedText(rs)], [3, `97 sats did not reach ${who}`]);
    }
    check('the reason tells a node that is gone from an address that is silent', cases.map(([, e]) => missedWhy(explainPaymentError(e).code)),
      ['no route to this wallet', 'no route to this wallet', 'the address does not answer', 'the address does not answer']);
    check('…also behind a keysend that was tried first', explainPaymentError(`keysend: no route found; LNURL retry: ${SILENT}`).code, 'lnurl_silent');
    check('a silent address offers no more in the boost window than before', [explainPaymentError(SILENT).nothingSent, explainPaymentError(SILENT).whose], [false, 'unknown']);
    check('other last words of Alby Hub', ['RetriesExhausted', 'RecipientRejected'].map((x) => explainPaymentError(`received payment failed event: ${x}`).code), ['no_route', 'other']);
    check('a probe that failed says nothing of a route', explainPaymentError('Failed to send the given payment probe.').code, 'other');
    const closing = [leg('A', 10, 'LDK event subscription closed (node shutting down)'), leg('B', 5)];
    const broke = ['rpc error: code = Canceled desc = context canceled', 'rpc error: code = Unavailable desc = error reading from server: EOF', 'read tcp: connection reset by peer', 'write: broken pipe', 'rpc error: transport is closing'];
    check('…and a wallet server that lost its node in the middle', broke.map((e) => [explainPaymentError(e).code, missedLegs([leg('A', 10, e)]).length]), broke.map(() => ['no_answer', 0]));
    const theirs = ['No payment provider available', 'the wallet changed before this was paid', 'Failed to connect to wss://relay.example.com', 'payment engine failed to load', 'context canceled'];
    check("the recipient's own words never read as a word about our wallet", theirs.map((e) => explainPaymentError(`LNURL callback failed (400): ${e}`).code), theirs.map(() => 'lnurl_refused'));
    check('a node that shuts down in the middle may have paid', [settleMayHavePaid(closing), missedLegs(closing), missedText(closing)], [true, [], '10 sats to A may or may not have arrived (no answer came)']);
    const mixed = [leg('A', 3, DEAD), leg('B', 1, 'Payment timed out'), leg('C', 26), leg('D', 0, DEAD), leg('E', 4, SILENT)];
    check('both kinds on one line, the larger first, and a leg of 0 sats is none', [paidSats(mixed), missedText(mixed)], [26, '7 sats did not reach E and A; 1 sat to B may or may not have arrived (no answer came)']);
    check('all arrived: no line', missedText([leg('A', 3), leg('B', 1)]), null);
    check('one receiver, two legs: one name', missedText([leg('A', 3, DEAD), leg('A', 2, SILENT), leg('B', 9)]), '5 sats did not reach A');
    check('the two kinds are apart: no leg is both, and none is lost', mixed.filter((r) => !r.ok && r.sats > 0).length, missedLegs(mixed).length + 1);
    check('the words after the one try', [
      triedAgainText([leg('A', 14), leg('Ada', 3, SILENT)]), triedAgainText([leg('A', 17)]), triedAgainText([leg('A', 1, DEAD)]),
      triedAgainText([leg('A', 2, DEAD), leg('B', 3, SILENT), leg('C', 4, DEAD), leg('D', 5, 'Payment timed out'), leg('E', 1200)]),
    ], [
      'Sent 14 of 17 sats. 3 sats did not reach Ada: the address does not answer.', 'Sent all 17 sats.', 'Sent 0 of 1 sat. 1 sat did not reach A: no route to this wallet.',
      'Sent 1,200 of 1,214 sats. 6 sats did not reach C and A: no route to this wallet. 3 sats did not reach B: the address does not answer. 5 sats to D may or may not have arrived (no answer came).',
    ]);
    check('a share stays on the list: not "all"', [triedAgainText([leg('A', 17)], true), triedAgainText([leg('A', 14), leg('Ada', 3, SILENT)], true)], ['Sent 17 sats.', 'Sent 14 of 17 sats. 3 sats did not reach Ada: the address does not answer.']);
    check('a word that this build does not know', missedWhy('from a later build'), 'the payment failed');

    // `exact`: alpha, where a press pays the share again. The words of every other site stay as they are.
    const odd = [leg('A', 10, 'PAYMENT_FAILED'), leg('B', 5), leg('C', 2, 'something new')];
    check('an error that nobody knows is no proof that nothing was paid', [missedLegs(odd, true), missedText(odd, true)], [[], '12 sats to A and C may or may not have arrived (no clear answer came)']);
    check('…on alpha only', [missedLegs(odd).length, missedText(odd)], [2, '12 sats did not reach A and C']);
    check("…and a node's last word on a payment that is over is one", ['received payment failed event: RecipientRejected', '400: FAILURE_REASON_NO_ROUTE', 'keysend: no route found; LNURL retry: payment failed event: UnexpectedError'].map((e) => missedLegs([leg('A', 10, e)], true).length), [1, 1, 1]);
    check('…but not the words of LND that leave it open', ['ERROR', 'TIMEOUT', 'NONE', 'INCORRECT_PAYMENT_DETAILS'].map((w) => missedLegs([leg('A', 10, `400: FAILURE_REASON_${w}`)], true).length), [0, 0, 0, 0]);
    // What the Spark SDK throws for too few sats (0.16.0), before it asks for the payment of the invoice. "insufficient available balance" is in its debug log only.
    const few = leg('A', 30, 'Total target amount exceeds available balance [field: targetAmounts, value: 30, expected: less than or equal to 2, clientEnv: js-spark-sdk/0.16.0 browser]');
    check('a Spark wallet with too few sats: the receiver got nothing, and it is our wallet', [missedCode(few), missedLegs([few, leg('B', 1)], true).length, missedText([few, leg('B', 1)], true), settleMayHavePaid([few])], ['balance', 1, '30 sats did not reach A', false]);
    check('the words after the try say the same', triedAgainText([leg('A', 10, 'PAYMENT_FAILED'), leg('B', 5)]), 'Sent 5 of 15 sats. 10 sats to A may or may not have arrived (no clear answer came).');
    // The address gave no invoice, and its own text has a second line, or our own words in it.
    const page = ['No payment provider available', 'the wallet changed before this was paid', 'insufficient balance', 'context canceled', 'timed out', 'what is this'];
    const noInvoice = page.map((e) => leg('A', 10, `LNURL callback failed (400): Sorry.\n${e}`, { noInvoice: true }));
    check('no invoice is no payment, whatever the address wrote', noInvoice.map((r) => [missedLegs([r], true).length, missedCode(r)]), page.map(() => [1, 'lnurl_refused']));
    check('…and a better word about the address stays', [SILENT, 'LNURL lookup failed for a@x.example', 'LNURL invoice amount mismatch for a@x.example'].map((e) => missedCode(leg('A', 1, e, { noInvoice: true }))), ['lnurl_silent', 'lnurl_bad', 'bad_invoice_amount']);
    check('an invoice that a wallet was asked to pay: the words decide, as before', [missedCode(leg('A', 1, 'insufficient balance')), missedLegs([leg('A', 1, 'timed out')], true).length], ['balance', 0]);

    console.log('\npayeeToday — the one who missed it, at the address of today, and never somebody else');
    const was = { name: 'Ada', type: 'lnaddress', address: 'old@x.example', split: 100 };
    const host = { name: 'Host', type: 'node', address: '02aa', split: 90 };
    const moved = { name: ' ada ', type: 'lnaddress', address: 'new@x.example', split: 10 };
    const today = (block, alone = true) => payeeToday(was, block, alone).address;
    check('the same name at a new address', payeeToday(was, [host, moved], true), { ...moved, split: 100 });
    check('the old address is still in the block: that one', today([host, moved, { ...was, split: 5 }]), 'old@x.example');
    check('the name is gone, or stands there twice, or stood there twice, or is paid nothing now: that one too',
      [today([host]), today([]), today([moved, { ...moved, address: 'b@x.example' }]), today([host, moved], false), today([host, { ...moved, split: 0 }])], Array(5).fill('old@x.example'));
    check('no name: nobody has the same one', payeeToday({ ...was, name: undefined }, [host, { ...moved, name: '' }], true).address, 'old@x.example');
  }

  console.log('\nneedsKeysend — the address decides, never the declared type');
  check('a Lightning address labelled node needs no keysend', needsKeysend({ type: 'node', address: 'a@getalby.com' }), false);
  check('a bare pubkey labelled lnaddress needs one', needsKeysend({ type: 'lnaddress', address: `02${'a'.repeat(64)}` }), true);
  console.log('\nsettleMayHavePaid — a settle that lost its answer is not sent again, on any rail');
  const legFailed = (error, extra = {}) => ({ recipient: { address: 'a@getalby.com' }, sats: 10, ok: false, error, ...extra });
  // The Spark SDK's own texts for a request that failed AFTER the swap took the
  // sats (graphql/client.ts, 0.16.0). The first one carries "unauthorized", so it
  // read as a wallet's refusal. Then the NWC SDK's: a publish with no OK in time,
  // and an answer it could not read. Then what a WebLN extension passes on.
  for (const e of ['Failed to authenticate after unauthorized response', 'Failed to get challenge', 'Failed to verify challenge', 'Failed to authenticate after retries',
    'Failed to contact SSP', 'Failed to execute GraphQL query',
    'publish timeout: 5e1f', 'failed to deserialize response', 'response from NWC failed validation: {"preimage":null}',
    // As the relay code says them (@getalby/sdk's nostr-tools, abstract-relay.js):
    // its own timer ends before the SDK's, and a socket that drops rejects the publish.
    'failed to publish: Error: publish timed out', 'failed to publish: Error: relay connection closed',
    'failed to publish: Error: relay connection errored', 'failed to publish: Error: relay connection closed by us',
    'keysend: UNAUTHORIZED; LNURL retry: failed to publish: Error: relay connection closed',
    'Network Error', 'context deadline exceeded',
    'keysend: UNAUTHORIZED; LNURL retry: publish timeout: 5e1f', 'Payment timed out', 'Failed to fetch']) {
    check(`"${e}" may have paid`, settleMayHavePaid([legFailed(e)]), true);
  }
  check('one such leg is enough', settleMayHavePaid([legFailed('insufficient balance'), legFailed('Failed to contact SSP')]), true);
  check('the unanswered NWC class, whatever its text', settleMayHavePaid([legFailed('x', { indeterminate: true })]), true);
  // MUST STILL BE REFUNDED: a refusal, a dial that failed, a lookup of our own.
  for (const e of ['insufficient available balance requested=30 available=2', 'UNAUTHORIZED: this connection may not pay', 'QUOTA_EXCEEDED', 'User rejected the request', 'no route found',
    'failed to publish: Error: blocked: pubkey not admitted',
    'Failed to connect to wss://relay.getalby.com', 'maxFeeSats does not cover fee estimate', 'LNURL callback failed (503): down',
    'direct: Load failed; proxy: proxy returned 429', 'direct: The request timed out.; proxy: Load failed']) {
    check(`"${e}" goes back to the ledger`, settleMayHavePaid([legFailed(e)]), false);
  }
  // `naive()`: the rule before. The text was read on Spark only, and "unauthorized" won.
  const naiveMay = (r) => !!r.indeterminate;
  check('(naive) the flag alone sends an NWC publish timeout again', naiveMay(legFailed('publish timeout: 5e1f')), false);

  console.log('\nsparkFeeCap — a streaming leg of a few sats may not cost a hundred');
  check('a boost keeps the flat cap', [5, 1000, 50000].map((n) => sparkFeeCap(n, false)), [100, 100, 100]);
  check('a streaming leg: a tenth, never under 10, never over the boost\'s', [1, 5, 100, 101, 400, 1000, 50000].map((n) => sparkFeeCap(n, true)), [10, 10, 10, 11, 40, 100, 100]);
  const boostTs = readFileSync(new URL('../lib/v4v/boost.ts', import.meta.url), 'utf8');
  check('the Spark leg asks for its cap by its action',
    /sparkPayInvoice\(invoice, sparkFeeCap\(sats, boostagram\.action !== 'boost'\)\)/.test(boostTs), true);
  console.log('\nnoKeysendGap');
  // The feed of the report: the second payee is a node pubkey that the feed
  // labels "lnaddress".
  const FEED = [{ ...A, split: 90 }, { ...B, type: 'lnaddress', split: 10 }, { ...C, split: 5 }];
  const leg = payableLeg(420, FEED);
  check('the sats a wallet with no keysend can pay, and who it cannot',
    noKeysendText(noKeysendGap([leg]), 420), 'This wallet can pay 20 of 420 sats. It has no keysend, so it cannot pay CityBeach and DV.');
  check('a block of Lightning addresses: no line', noKeysendGap([payableLeg(420, [C])]), null);
  check('an address the feed calls a node is payable', noKeysendGap([payableLeg(420, [who('x', 'x@example.com', 'node')])]), null);
  check('no amount typed yet: no line', noKeysendGap([payableLeg(0, FEED)]), null);
  check('one name over two legs is one name', noKeysendGap([payableLeg(100, [A]), payableLeg(50, [A])]), { sats: 150, names: ['CityBeach'] });
  // `naive()`: ask the feed's type. It promises DV's 40 sats to a wallet that
  // cannot send them.
  const naiveSats = leg.recipients.reduce((n, r, i) => n + (r.type === 'node' ? leg.splits[i] : 0), 0);
  check('(naive) trusts type="lnaddress" on a pubkey', naiveSats < noKeysendGap([leg]).sats, true);
}

// ── payInOrder: a slow leg does not hold the others ──────────────────────
// The single BOOST panel, on the NWC rail: a leg with no answer after
// `moveOnAfterMs` keeps waiting in the background while the next leg starts.
// Starts stay in order and one at a time — only the WAITING overlaps — and the
// run ends only when every leg has settled, because the log, the note and the
// confetti read every leg's result.
console.log('\npayInOrder');
{
  const tick = () => new Promise((r) => setImmediate(r));
  const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };
  const harness = (opts) => {
    const legs = [deferred(), deferred(), deferred()];
    const timers = [];
    const log = [];
    let started = false;
    let done = false;
    let failed = null;
    const timer = (ms) => { const d = deferred(); const t = { ms, d, cancelled: false }; timers.push(t); return { done: d.p, cancel: () => { t.cancelled = true; } }; };
    payInOrder([2, 0, 1], (i) => { log.push(`start ${i}`); return legs[i].p.then(() => { log.push(`settle ${i}`); }); },
      { ...opts, timer, onAllStarted: () => { started = true; } })
      .then(() => { done = true; }, (e) => { failed = e; });
    return { legs, timers, log, isStarted: () => started, isDone: () => done, failure: () => failed };
  };

  {
    const h = harness({ moveOnAfterMs: 15000 });
    await tick();
    check('the first leg starts alone', h.log, ['start 2']);
    check('...with a 15 s timer', h.timers.map((t) => t.ms), [15000]);
    h.timers[0].d.resolve(); await tick();
    check('no answer in 15 s: the next leg starts', h.log, ['start 2', 'start 0']);
    h.legs[0].resolve(); await tick();
    check('an answer in time starts the next at once, and cancels its timer', [h.log, h.timers[1].cancelled], [['start 2', 'start 0', 'settle 0', 'start 1'], true]);
    h.legs[1].resolve(); await tick();
    check('onAllStarted fires while the slow leg still waits', h.isStarted(), true);
    check('...but the run has not ended', h.isDone(), false);
    h.legs[2].resolve(); await tick();
    check('the run ends when the slow leg settles', [h.isDone(), h.log.at(-1)], [true, 'settle 2']);
  }
  {
    const h = harness({});
    await tick();
    check('without moveOnAfterMs there is no timer', h.timers.length, 0);
    h.legs[0].resolve(); await tick();
    check('...and a leg settling out of turn starts nothing', h.log, ['start 2']);
    h.legs[2].resolve(); await tick();
    check('...the next starts only when the current one settles', h.log, ['start 2', 'settle 2', 'start 0', 'settle 0', 'start 1']);
  }
  {
    const h = harness({ moveOnAfterMs: 15000 });
    await tick();
    h.legs[2].reject(new Error('engine gone')); await tick();
    check('a leg that THROWS stops the rest, as the plain loop did', h.log, ['start 2']);
    check('...and the run rejects with it', String(h.failure()?.message), 'engine gone');
  }
  // CANCEL (`shouldStop`) is asked before each START. A leg already started
  // runs on and the run still waits for it; the legs not started are never
  // started; and `onAllStarted` does not fire, so a redirect's show share does
  // not begin behind a cancel.
  {
    let stop = false;
    const h = harness({ moveOnAfterMs: 15000, shouldStop: () => stop });
    await tick();
    stop = true;
    h.timers[0].d.resolve(); await tick();
    check('CANCEL starts no further leg', h.log, ['start 2']);
    check('...and onAllStarted does not fire', h.isStarted(), false);
    check('...but the run waits for the leg already started', h.isDone(), false);
    h.legs[2].resolve(); await tick();
    check('...and ends when it settles', [h.isDone(), h.log], [true, ['start 2', 'settle 2']]);
  }
  {
    const h = harness({ shouldStop: () => true });
    await tick();
    check('CANCEL before the first leg starts nothing, and the run ends', [h.log, h.isDone(), h.isStarted()], [[], true, false]);
  }
  {
    const h = harness({ moveOnAfterMs: 15000, shouldStop: () => false });
    await tick(); h.timers[0].d.resolve(); await tick(); h.legs[0].resolve(); await tick(); h.legs[1].resolve(); await tick();
    check('a shouldStop that never fires changes nothing', [h.log.filter((l) => l.startsWith('start')), h.isStarted()], [['start 2', 'start 0', 'start 1'], true]);
    h.legs[2].resolve(); await tick();
  }

  // `naive()`: race the timer and forget the slow leg — the run "ends" while a
  // payment is still in flight, so the panel would log and celebrate a boost
  // whose biggest leg it never heard from.
  {
    const legs = [deferred(), deferred()];
    let done = false;
    (async () => { for (const i of [0, 1]) await Promise.race([legs[i].p, Promise.resolve()]); })().then(() => { done = true; });
    legs[1].resolve(); await tick();
    check('(naive) ends before the slow leg settled', done, true);
  }
}

if (failures) {
  console.error(`\n${failures} LNURL comment check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll LNURL comment checks passed.');
