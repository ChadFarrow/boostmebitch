// THE SIGNER LINES OF THE BUG REPORT'S LOG — what a NIP-46 session did, in
// FIXED WORDS. Pinned by `npm run check:nip46error`; see docs/signers.md
// ("Signer lines in the bug report").
//
// WHY THEY EXIST. Clave on an iPhone (2026-11-29): connections that "sometimes
// disconnect", red notices, and "Waiting for you to approve" over a signer that
// signs with no tap. The causes were found only by rebuilding Clave's side in a
// stub, because a report carried nothing about the signer. The one question the
// stub cannot answer is a FIELD number — how long Clave's notification
// extension takes to answer while Amber holds the same key and answers at once
// (`NIP46_ERROR_GRACE_MS`, ./nip46-errors.ts) — and `signer.reply_held` /
// `signer.reply_late` measure exactly that.
//
// THE LOG IS FILED INTO A PUBLIC ISSUE (lib/bug-report.ts), and the line format
// alone is NOT the safety: `formatPlaybackLogLine` FORCES any value into its
// character set and cuts it at 32, so `wss___relay.powr.build`,
// `Pairing_limit_reached` and the first 32 characters of an npub would all pass
// `isPlaybackLogLine`. So every value here is a member of a CLOSED word set or a
// bounded integer, chosen by these builders from typed or `unknown` input —
// never a call label, a relay URL, a key, an npub, a request's content or the
// signer's own error text. A label like `sign_event kind:1` keeps its method
// word and drops the kind, which is request content.
//
// Codes use `_`, never `-`: the line format admits no hyphen in a code, and a
// code that does not fit is dropped WITHOUT an error (`formatPlaybackLogLine`
// returns null).
//
// Import-free on purpose: the check loads it under plain Node.

export const SIGNER_LOG_CODES = [
  'signer.pair', // a NEW sign-in with a remote signer ended, well or not
  'signer.connect', // a restore with no live link built one (page load, or after a close)
  'signer.reconnect', // a restore found the live link dead (no pong) and rebuilt it
  'signer.timeout', // a session request gave up with no answer
  'signer.notyet', // the signer said "not yet": the first time, and when the wait ran out
  'signer.reply_held', // a result beat an error held for it (two apps on one key)
  'signer.reply_late', // a result came after the app had stopped waiting for it
  'signer.local', // the key this app holds did not open on this load, or opened later
  'signer.end', // the app ended the session itself: nobody pressed sign out
] as const;
export type SignerLogCode = (typeof SIGNER_LOG_CODES)[number];

export const SIGNER_METHOD_WORDS = [
  'sign_event', 'get_public_key', 'nip04_encrypt', 'nip04_decrypt', 'nip44_encrypt',
  'nip44_decrypt', 'ping', 'connect', 'reconnect', 'logout', 'other',
] as const;
export type SignerMethodWord = (typeof SIGNER_METHOD_WORDS)[number];

/** `restoreBunkerSigner`'s result kinds, shortened. `nokey`: the sealed client key
 *  did not open on this load, so nobody was asked and the session stays. */
export const SIGNER_RESULT_WORDS = ['ok', 'unreach', 'refused', 'nosess', 'nokey', 'other'] as const;
export type SignerResultWord = (typeof SIGNER_RESULT_WORDS)[number];

/** What started a restore. `app` is a caller that names none: the page-load
 *  restore and the RECONNECT button. */
export const SIGNER_VIA_WORDS = ['app', 'wake', 'ladder', 'check'] as const;
export type SignerVia = (typeof SIGNER_VIA_WORDS)[number];

export const SIGNER_PING_WORDS = ['pong', 'dead'] as const;
export type SignerPing = (typeof SIGNER_PING_WORDS)[number];

export const SIGNER_AFTER_WORDS = ['grace', 'timeout'] as const;
export type SignerAfter = (typeof SIGNER_AFTER_WORDS)[number];

/** Where a new sign-in came from: the signer's link (paste, scan, `name@domain`)
 *  or this app's own code (Clave, Amber, Primal, the QR screen). */
export const SIGNER_PAIR_VIA_WORDS = ['link', 'code'] as const;
export type SignerPairVia = (typeof SIGNER_PAIR_VIA_WORDS)[number];

/** How it ended. `norelay`: no relay took the request (#1042). */
export const SIGNER_PAIR_RESULT_WORDS = ['ok', 'norelay', 'timeout', 'refused', 'other'] as const;
export type SignerPairResult = (typeof SIGNER_PAIR_RESULT_WORDS)[number];

/** Whose session the app ended by itself, and what proved that it was dead
 *  (./session-end.ts says what each word means). */
export const SIGNER_END_VIA_WORDS = ['bunker', 'local', 'ext', 'other'] as const;
export type SignerEndVia = (typeof SIGNER_END_VIA_WORDS)[number];
export const SIGNER_END_WAY_WORDS = ['nokey', 'deadkey', 'nopointer', 'badpointer', 'otherkey', 'other'] as const;
export type SignerEndWay = (typeof SIGNER_END_WAY_WORDS)[number];

/** The largest `ms` a line carries: an hour. A wait longer than that is a page
 *  that slept, and the exact number tells nobody anything. */
export const SIGNER_LOG_MAX_MS = 3_600_000;
const MAX_ATTEMPTS = 99;
const MAX_RELAYS = 99;

// Only the builders below make a `SignerLogLine`: the brand cannot be written
// outside this file, so `logSigner` cannot be handed hand-made fields.
declare const SIGNER_LINE: unique symbol;
export type SignerLogLine = {
  readonly code: SignerLogCode;
  readonly fields: Readonly<Record<string, string | number>>;
  readonly [SIGNER_LINE]: true;
};
function line(code: SignerLogCode, fields: Record<string, string | number>): SignerLogLine {
  return { code, fields } as SignerLogLine;
}

function member<T extends string>(set: readonly T[], v: unknown, fallback: T): T {
  return typeof v === 'string' && (set as readonly string[]).includes(v) ? (v as T) : fallback;
}

function boundedInt(v: unknown, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.min(max, Math.max(0, Math.round(v)));
}

/** The method word of a call label (`sign_event kind:1` → `sign_event`). Only
 *  the text before the first space is read, and only an exact member counts. */
export function signerMethodWord(label: unknown): SignerMethodWord {
  if (typeof label !== 'string') return 'other';
  return member(SIGNER_METHOD_WORDS, label.split(/\s/, 1)[0], 'other');
}

export function signerResultWord(kind: unknown): SignerResultWord {
  switch (kind) {
    case 'ok': return 'ok';
    case 'unreachable': return 'unreach';
    case 'refused': return 'refused';
    case 'no-session': return 'nosess';
    case 'locked': return 'nokey';
    default: return 'other';
  }
}

/** One restore. `rebuilt`: a live link was there and did not answer its ping. A
 *  live link that DID answer writes no line at all (the caller skips it): that
 *  is every healthy wake and every boost's link check, and they would push the
 *  playback lines out of the 150-line ring. */
export function signerRestoreLine(o: { rebuilt: boolean; via: unknown; kind: unknown; ms: unknown }): SignerLogLine {
  return line(o.rebuilt === true ? 'signer.reconnect' : 'signer.connect', {
    via: member(SIGNER_VIA_WORDS, o.via, 'app'),
    res: signerResultWord(o.kind),
    ms: boundedInt(o.ms, SIGNER_LOG_MAX_MS),
  });
}

/** The key this app holds: `ok` false when it did not open on this load, true when
 *  a later read opened it. A load that opens it at once writes no line. */
export function signerLocalLine(ok: boolean): SignerLogLine {
  return line('signer.local', { res: ok === true ? 'ok' : 'nokey' });
}

/** The app ended a session itself. Two words and nothing else. */
export function signerEndLine(o: { via: unknown; way: unknown }): SignerLogLine {
  return line('signer.end', { via: member(SIGNER_END_VIA_WORDS, o.via, 'other'), way: member(SIGNER_END_WAY_WORDS, o.way, 'other') });
}

/**
 * One new sign-in. Chad's reports #1042 and #1043 (2026-12-24) were a scan that
 * failed and one that worked, and neither carried a line about it.
 *
 * `failure`: what it threw, or undefined when it worked. Only its KIND is read:
 * an `errors` list is nostr-tools' "no relay took it" (`AggregateError`), a bare
 * string is the signer's own refusal. `rel` is how many relays the link or the
 * code names and `up` how many were connected at the end: numbers, never the
 * names, which can be a person's own server.
 */
export function signerPairLine(o: { via: unknown; failure: unknown; relays: unknown; up: unknown; ms: unknown }): SignerLogLine {
  return line('signer.pair', {
    via: member(SIGNER_PAIR_VIA_WORDS, o.via, 'link'),
    res: signerPairResult(o.failure),
    rel: boundedInt(o.relays, MAX_RELAYS),
    up: boundedInt(o.up, MAX_RELAYS),
    ms: boundedInt(o.ms, SIGNER_LOG_MAX_MS),
  });
}

function signerPairResult(failure: unknown): SignerPairResult {
  if (failure === undefined) return 'ok';
  if (typeof failure === 'string') return 'refused';
  if (!(failure instanceof Error)) return 'other';
  // The second is nostr-tools' words for "every relay closed the subscription".
  if (Array.isArray((failure as { errors?: unknown }).errors) || /subscription closed/i.test(failure.message)) return 'norelay';
  return /timed out/i.test(failure.message) ? 'timeout' : 'other';
}

/** A session request that gave up with no answer. `ping`: what the probe after
 *  the silence found — `dead` raised the red dot, `pong` means the signer is
 *  there and was still holding the request when the budget ran out. */
export function signerTimeoutLine(label: unknown, ping: unknown): SignerLogLine {
  return line('signer.timeout', { m: signerMethodWord(label), ping: member(SIGNER_PING_WORDS, ping, 'dead') });
}

/** A "not yet" answer (`isApprovalPending`). Written on the FIRST of a wait and
 *  on the one that ends it (`ended`), never on each re-issue between. */
export function signerNotYetLine(label: unknown, attempt: unknown, ended: unknown): SignerLogLine {
  return line('signer.notyet', {
    m: signerMethodWord(label),
    n: boundedInt(attempt, MAX_ATTEMPTS),
    res: ended === true ? 'end' : 'wait',
  });
}

/**
 * A result that arrived while, or after, the app stopped trusting the wait.
 *
 *  - `late: false` — it beat an error held for it (`holdErrorsForResult`):
 *    `ms` is the signer's reply time from the request, `held` how long after
 *    the error it came. The second number is the one the 5 s window is set
 *    against.
 *  - `late: true, after: 'grace'` — it came after the window had let the error
 *    through: the call already failed, or went into a "not yet" re-issue.
 *  - `late: true, after: 'timeout'` — it came after the request had timed out.
 */
export function signerReplyLine(o: {
  late: boolean;
  after?: unknown;
  sinceRequestMs: unknown;
  sinceErrorMs?: unknown;
  label?: unknown;
}): SignerLogLine {
  if (o.late !== true) {
    return line('signer.reply_held', {
      ms: boundedInt(o.sinceRequestMs, SIGNER_LOG_MAX_MS),
      held: boundedInt(o.sinceErrorMs, SIGNER_LOG_MAX_MS),
    });
  }
  const fields: Record<string, string | number> = {
    after: member(SIGNER_AFTER_WORDS, o.after, 'grace'),
    ms: boundedInt(o.sinceRequestMs, SIGNER_LOG_MAX_MS),
  };
  if (o.label !== undefined) fields.m = signerMethodWord(o.label);
  return line('signer.reply_late', fields);
}

// ---- how many lines ---------------------------------------------------------
//
// THE RING IS SHARED WITH PLAYBACK (150 lines, `PLAYBACK_LOG_CAP`), and a bug
// report about a skipping track needs those lines more than a fifth copy of a
// healthy signer fact. Two bounds keep the signer's share small:
//
//  - `signer.reply_held` is written for the FIRST held reply of a page and then
//    only when the result came at least `SIGNER_HELD_NOTE_MS` after the error.
//    With Amber and Clave on one key, EVERY request is a held reply — each wake
//    pings (30 s apart at most) and each boost checks the link — and a 900 ms
//    hold says only "fine". A hold past 2 s is the near miss the 5 s window is
//    judged on, and every one of those is kept.
//  - At most `SIGNER_LOG_BURST` signer lines in any `SIGNER_LOG_WINDOW_MS`. A
//    signer as slow as the window is re-asked every 8 to 13 s for 90 s (the
//    window plus a 2.5-8 s gap), and each late answer is a line; twenty say it.

export const SIGNER_HELD_NOTE_MS = 2_000;
export const SIGNER_LOG_BURST = 20;
export const SIGNER_LOG_WINDOW_MS = 10 * 60_000;

/** Whether a held reply gets a line (see above). */
export function heldReplyNeedsLine(sinceErrorMs: number, firstOfPage: boolean): boolean {
  return firstOfPage || (Number.isFinite(sinceErrorMs) && sinceErrorMs >= SIGNER_HELD_NOTE_MS);
}

/**
 * The rate bound. `times` holds the times of the lines written so far and is
 * trimmed in place to the window; returns true, and records `now`, when one
 * more line fits.
 */
export function signerLineFits(times: number[], now: number): boolean {
  while (times.length && now - times[0] >= SIGNER_LOG_WINDOW_MS) times.shift();
  if (times.length >= SIGNER_LOG_BURST) return false;
  times.push(now);
  return true;
}
