// ---------------------------------------------------------------------------
// The `nostrsigner:` wire format, and the fragment Amber returns a result in.
//
// Split out of lib/nostr/amber.ts and kept IMPORT-FREE so `npm run check:amber`
// can load this exact module under `node --experimental-strip-types`. A
// reimplemented copy in the check script would stay green while the shipping
// bytes drifted, which is the failure the arrangement exists to prevent — see
// scripts/import-free.mjs. Nothing here may import anything, type-only included.
//
// EVERYTHING BELOW WAS MEASURED: the callback parts 2026-08-21, against Amber
// 6.3.0 on a Pixel 6 (Android 17, Brave the default browser, no Chrome
// installed), the request parts 2026-12-28, against five releases of Amber in
// an emulator. It is not read off the NIP-55 text, because the NIP-55 text does
// not say most of it.
//
// ## Why there is a callbackUrl at all
//
// With NO callbackUrl, NIP-55 says only that the signer "will copy the result
// to the clipboard" — returning to the page is the USER's job. On this phone
// that never happens: Brave dispatches the intent with LAUNCH_SINGLE_TASK, so
// Amber opens in its own task, and approving finishes that task and drops the
// user on the LAUNCHER. The tab never sees `visibilitychange`, the promise
// never resolves, the caller retries, and the prompt comes straight back. With
// a callbackUrl, Amber fires an ACTION_VIEW back at the browser every time.
//
// ## Why the callback URL may contain NO `?` and NO `&`
//
// Up to 6.6.9 Amber URL-decodes the WHOLE `nostrsigner:` URI and only then
// splits it — on `?` first, then on `&` — to recover the payload and the
// parameters. (From 7.0.0 it splits first; both are in use.) So a callback URL
// carrying either character is silently truncated there:
//
//     sent      …/amber-callback?rid=SPIKE123#result=
//     Amber →   …/amber-callback<result>          ← the terminator was eaten
//
// This is why commit 9a9330f ("Terminate Amber callbackUrl with &event= per
// NIP-55 spec") could not have worked either: `&` is eaten the same way. The
// first attempt at this feature failed for two reasons and only one was ever
// written down. `assertCallbackUrlSafe` is that mistake, in shipping code.
//
// ## Why the terminator is a FRAGMENT
//
// A fragment survives Amber's parser byte-for-byte, and it is the only
// terminator that does — `#` is not a delimiter anywhere in that parser:
//
//     sent      …/amber-callback#r=<32 hex>;event=
//     Amber →   …/amber-callback#r=<32 hex>;event=<percent-encoded result>
//     page read location.hash === the whole thing
//     server saw GET /amber-callback     ← no query, no fragment
//
// So correctness and privacy point the same way, which is rare and worth
// saying out loud. The privacy half is not decorative: a `nip04_decrypt`
// result is the user's PLAINTEXT, and `Referrer-Policy:
// strict-origin-when-cross-origin` (next.config.mjs) sends the full URL as
// `Referer` on same-origin requests — so a query-borne result would reach our
// own server once in the request line and again on every subresource, besides
// sitting in Vercel's access log and the address bar.
//
// ## Why `;` is a safe separator
//
// Amber appends the result through Android's `Uri.encode`, which escapes
// everything outside `A-Za-z0-9_-!.~'()*`. `;`, `#`, `?`, `&`, `%` and every
// multi-byte character come back percent-encoded, so an appended result can
// neither terminate the fragment nor forge a second separator. Verified on the
// wire: a signed event arrived as `%7B%22id%22%3A…`.
//
// ## The same bug, one field over: a `?` in the PAYLOAD
//
// A literal `?` ANYWHERE in the event JSON breaks `sign_event` outright — same
// split-on-`?` cause, and Amber up to 6.6.9 splits BEFORE it parses the JSON. Measured:
// `"does this work. yes"` signs; `"does this work? yes"` returns "Invalid
// request. Amber received a malformed nostrsigner request." `&` is fine
// (`"Mutton & Mead — track 3"` round-tripped intact, em-dash included). NIP-55's
// URL scheme gives us no way to keep the payload out of the URI, and Amber's
// `compressionType=gzip` applies to the RESPONSE only (IntentUtils.kt), so it
// is no escape hatch either.
//
// Both fixes live in ./amber-safe-text, and which one applies is decided by who
// READS the plaintext:
//   - `escapeJsonForAmber` writes `?` as its JSON escape `\u003f` — the same
//     string to any JSON parser, no `?` to Amber's splitter. This is what
//     `AmberSigner.signEvent` hands Amber, and it is the fix for the boost note,
//     whose body carries `…/?podcast=` and `…/boost.png?art=` in EVERY note.
//   - `encodeAmberSafe` wraps a plaintext only this app reads (the NWC
//     connection string, whose `?relay=` is structural) in `bmb1.<base64url>`.
// `payloadSurvivesAmber` below is the predicate both read; `invokeAmber` still
// uses it to NAME this cause in its timeout message for any payload neither
// fix reached. **For an ENCRYPT it is no message but a throw**
// (`buildSignerIntentUrl`): a cut event is no JSON and is refused, but a cut
// text encrypts well, and comes back as a valid ciphertext of its first half.
//
// ## Why the request is an `intent:` URL with the mark of a browser in it
//
// Amber has two ways to read a request, and which one it takes, and what each
// one decodes, changed three times in 2026. `check:amber` holds the whole table
// ("how Amber reads a request"), with what the real apps did. In short:
//
//   the URL reader     takes payload and parameters from the `nostrsigner:`
//                      URL, and has always percent-decoded the payload;
//   the extras reader  takes `type`, `pubkey` and the rest from the intent's
//                      extras, and the payload from the data. Up to 7.1.1 it
//                      decoded that data. From 7.2.0 (21 December 2026) it
//                      takes it as it came.
//
// A page can only write a URL, and a URL needs percent-encoding, so a page
// needs the URL reader. An Amber up to 6.6.6 runs that one only for an intent
// with `Browser.EXTRA_APPLICATION_ID`, the mark that Chromium used to put on
// every intent it fired for a page, and since late August 2026 no longer does
// (`DontClobberTabsWithChromeAppId`; Brave inherits it). From 6.6.7 it also runs
// for an intent with no `type` extra.
//
// **So the link says itself what the browser no longer says.** Android's
// `Intent.parseUri` turns
//
//     intent:<data>#Intent;scheme=nostrsigner;package=<pkg>;S.<name>=<value>;end
//
// into `ACTION_VIEW nostrsigner:<data>` with one String extra per `S.` field.
// Chromium parses an `intent:` URL with exactly that call and passes the extras
// on (an older one then writes its own package name over ours). With the mark
// there, every Amber reads the classic URL, from any browser.
//
// **Never send `S.type` with an encoded payload.** That was this link from
// 2026-09-03 to 2026-12-28. It picks the extras reader, and 7.2.0 then took
// `%7B%22kind%22…` for the event ("Invalid request") and, worse, ENCRYPTED such
// a text: a valid ciphertext of the wrong words, with no error. Nothing went
// out, because every encrypted text of this app needs a signature next, and
// that one was refused. `sign_event` and the encrypts keep one form for that
// reason: an Amber that stops decoding it refuses the event too.
//
// ## The one exception: `nip04_decrypt`
//
// A NIP-04 ciphertext is `<base64>?iv=<base64>`, and the URL reader up to 6.6.9
// loses everything from the `?` on. There only the extras reader opens it, which
// takes the text as it came from 7.2.0 on, and decodes it before. So this link
// carries a text that is the same both ways:
//
//     intent:<base64>?iv=<base64>?iv=%20&…&type=nip04_decrypt&pubkey=…#Intent;…;S.type=nip04_decrypt;S.pubkey=…;end
//
//  - The ciphertext is not encoded. Base64 needs no encoding in a URL.
//  - Amber's library splits on `?iv=` and uses the first two parts, so what
//    stands behind a second `?iv=` is not read.
//  - `%20` is there because up to 7.1.1 the extras reader decodes only a text
//    with a `%XX` in it, and writes `%2b` for each `+` in one without.
//  - The parameters are in the query too, for a browser that still sets the mark
//    with Amber from 7.0.0 on.
//
// What is left: a browser that still sets the mark, with an Amber up to 6.6.9,
// answers "Invalid request", as it always has. Raw text in a link could write
// extras of its own, so only a text that IS a NIP-04 ciphertext goes this way.
//
// Values inside the fragment are sliced at `;` and `=` BEFORE `Uri.decode`,
// and the data part ends at the LAST `#`, so the callback URL's own `#` and `;`
// ride as `%23` and `%3B`. Amber 7.3.0 checks that URL (http or https, no white
// space, backslash or user name); ours passes.
// ---------------------------------------------------------------------------

/** The six NIP-55 methods this app asks for. */
export type AmberRequestType =
  | 'get_public_key'
  | 'sign_event'
  | 'nip04_encrypt'
  | 'nip04_decrypt'
  | 'nip44_encrypt'
  | 'nip44_decrypt';

export interface AmberUrlOptions {
  type: AmberRequestType;
  /** event JSON, plaintext, or ciphertext — encoded after `nostrsigner:`. */
  payload?: string;
  /** Peer pubkey for nip04/nip44 operations. */
  pubkey?: string;
  /** Amber's returnType param. `event` returns the signed event JSON for
   *  sign_event; `signature` returns just the bare signature. We always use
   *  `event` for sign_event so the caller gets a complete `Event`. */
  returnType?: 'signature' | 'event';
}

/** The in-scope route Amber navigates back to. `scope: "/"` in
 *  android/twa-manifest.json already covers it, so the TWA needs no change. */
export const AMBER_CALLBACK_PATH = '/amber-callback';

/** Amber's application id — the `package=` of the `intent:` URL, so the
 *  browser resolves the request to Amber without an app picker. */
export const AMBER_PACKAGE = 'com.greenart7c3.nostrsigner';

/** `Browser.EXTRA_APPLICATION_ID`: what a browser puts on an intent that it fires
 *  for a page, and what sends Amber to the reader that decodes a URL. Amber asks
 *  if it is there, not what it says. */
const BROWSER_MARK = 'com.android.browser.application_id';

/** Separates the request id from the result inside the fragment. Safe because
 *  Amber's `Uri.encode` escapes `;` in whatever it appends. */
export const AMBER_RESULT_SEPARATOR = ';event=';

/**
 * How long a dispatched request may still be answered by a callback.
 *
 * Deliberately NOT the same clock as `AMBER_TIMEOUT_MS` in amber.ts, and much
 * longer. That one is how long the in-memory promise waits before telling the
 * caller it gave up; this one is how long the record stays matchable. A cold
 * Amber approve can take longer than a minute, and the promise giving up is not
 * the same event as the request becoming unmatchable — conflating them throws
 * away a result that is about to arrive.
 *
 * It lives here rather than in amber.ts because BOTH sides of the round trip
 * enforce it — the dispatcher when it resumes, and /amber-callback when it
 * decides whether to park a result — and two copies of a freshness window is
 * how one side comes to accept what the other has already discarded.
 */
export const AMBER_PENDING_TTL_MS = 5 * 60_000;

/** True while a record stamped at `ts` may still be answered. */
export function amberRecordIsFresh(ts: number, now: number): boolean {
  return Number.isFinite(ts) && ts > 0 && now - ts >= 0 && now - ts < AMBER_PENDING_TTL_MS;
}

/** Request ids are exactly this many lowercase hex characters. */
const RID_HEX_LENGTH = 32;

const RID_RE = /^[0-9a-f]{32}$/;

/**
 * 128 bits of randomness as lowercase hex, used to bind a callback to the
 * request that asked for it.
 *
 * It never leaves the client: it is written to sessionStorage, transmitted
 * only in a fragment, and compared only in the browser. That is what makes a
 * forged navigation to /amber-callback inert — anyone can open the route, but
 * without the id no pending record matches.
 *
 * `crypto` is a global in browsers and in Node >= 19, so this needs no import
 * and the module stays loadable by the check script.
 */
export function newAmberRequestId(): string {
  const bytes = new Uint8Array(RID_HEX_LENGTH / 2);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * Throw if a callback URL is one Amber will damage.
 *
 * This is the regression that killed the first attempt at this feature, twice —
 * once with no terminator at all and once with `&event=`. It is an assertion
 * rather than a comment because both mistakes look correct in review: the
 * second one is literally the example in the NIP-55 text.
 */
export function assertCallbackUrlSafe(url: string): void {
  if (url.includes('?')) {
    throw new Error(
      `Amber callback URL must not contain "?" — Amber splits the decoded URI on it and would truncate the URL there: ${url}`,
    );
  }
  if (url.includes('&')) {
    throw new Error(
      `Amber callback URL must not contain "&" — Amber splits the decoded URI on it and would truncate the URL there: ${url}`,
    );
  }
  if (!url.endsWith(AMBER_RESULT_SEPARATOR)) {
    throw new Error(
      `Amber callback URL must end with "${AMBER_RESULT_SEPARATOR}" — Amber appends the result verbatim, with no param name of its own: ${url}`,
    );
  }
}

/**
 * True when Amber's parser will hand the payload to the signer intact.
 *
 * Same split-on-`?` cause as `assertCallbackUrlSafe`, one field over. Up to 6.6.9
 * Amber URL-decodes the whole `nostrsigner:` URI and only then splits it, so a `?`
 * anywhere in the PAYLOAD — event JSON, plaintext, ciphertext — truncates the
 * request there and Amber answers "Invalid request. Amber received a malformed
 * nostrsigner request." Percent-encoding does not help: the `%3F` we write is
 * exactly what Amber decodes back into the `?` it then splits on. `&` is fine;
 * it separates parameters, which start after the payload ends.
 *
 * This is a PREDICATE, not an assertion, and that is deliberate. Its callers
 * want different things from the same fact:
 *
 *  - A payload this app shapes avoids the character (see `./amber-safe-text`):
 *    JSON — every event, every JSON plaintext — through `escapeJsonForAmber`,
 *    an app-private plaintext through `encodeAmberSafe`.
 *  - Anything neither reached gets a legible error rather than the 60-second
 *    silence that reads as "Amber didn't come back": `invokeAmber` names this
 *    cause in its timeout message and changes nothing else. Throwing here
 *    would fail a boost note the user has already paid for.
 *  - An encrypt throws (`buildSignerIntentUrl`): Amber would return a valid
 *    ciphertext of the first half, and nobody could tell. A decrypt is held to
 *    more than this: its text must be a ciphertext.
 *
 * Measured on Amber 6.3.0 and again on 6.5.2: `"does this work. yes"` signs,
 * `"does this work? yes"` does not.
 */
export function payloadSurvivesAmber(payload: string): boolean {
  return !payload.includes('?');
}

/**
 * `<origin>/amber-callback#r=<rid>;event=` — the URL Amber appends its result
 * to. `origin` is `window.location.origin` at the call site; it is a parameter
 * so this module needs no browser global and stays testable.
 */
export function buildAmberCallbackUrl(origin: string, rid: string): string {
  if (!RID_RE.test(rid)) {
    throw new Error(`Amber request id must be ${RID_HEX_LENGTH} lowercase hex characters: ${rid}`);
  }
  const url = `${origin}${AMBER_CALLBACK_PATH}#r=${rid}${AMBER_RESULT_SEPARATOR}`;
  assertCallbackUrlSafe(url);
  return url;
}

/**
 * The `nostrsigner:` URI. Byte layout matches the NIP-55 example: params
 * written raw, payload URI-encoded after the colon.
 *
 * `callbackUrl` is optional and goes LAST, matching the spec example. Amber
 * splits parameters on `&` so position carries no meaning, but a reader
 * comparing this against the NIP should not have to reconcile the order.
 * Omitting it selects Amber's clipboard return, which is still the right
 * choice for any request whose caller cannot survive a page reload.
 */
export function buildSignerUrl(opts: AmberUrlOptions, callbackUrl?: string): string {
  let url = `nostrsigner:${encodeURIComponent(opts.payload ?? '')}`;
  url += `?compressionType=none`;
  url += `&returnType=${opts.returnType ?? 'signature'}`;
  url += `&type=${opts.type}`;
  if (opts.pubkey) url += `&pubkey=${opts.pubkey}`;
  if (callbackUrl) {
    assertCallbackUrlSafe(callbackUrl);
    url += `&callbackUrl=${encodeURIComponent(callbackUrl)}`;
  }
  return url;
}

/** What a ciphertext is made of. Nothing in base64 can end the data, add an
 *  extra or begin a parameter, and it needs no encoding in a URL. */
const CIPHERTEXT: Partial<Record<AmberUrlOptions['type'], RegExp>> = {
  nip44_decrypt: /^[A-Za-z0-9+/]+={0,2}$/,
  nip04_decrypt: /^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]+={0,2}$/,
};

/**
 * The `intent:` URL this app dispatches: the classic `nostrsigner:` URL, sent to
 * Amber by package, with the mark of a browser as its one extra. The header says
 * why, and why a `nip04_decrypt` goes another way.
 *
 * Throws for an encrypt whose text holds a `?` (see `payloadSurvivesAmber`), and
 * for a decrypt of a text that is no ciphertext. That text is the content of an
 * event, so somebody else may have written it, and Amber up to 6.6.9 takes a
 * `?callbackUrl=` in it for ours: it would open that address with the plaintext.
 */
export function buildSignerIntentUrl(opts: AmberUrlOptions, callbackUrl?: string): string {
  const payload = opts.payload ?? '';
  const encrypts = opts.type === 'nip04_encrypt' || opts.type === 'nip44_encrypt';
  if (encrypts && !payloadSurvivesAmber(payload)) {
    throw new Error('A text with a "?" cannot go to Amber for encryption: an older Amber would encrypt only what stands before it.');
  }
  if (CIPHERTEXT[opts.type]?.test(payload) === false) {
    throw new Error('This text is not a ciphertext, so it does not go to Amber.');
  }
  const target = `scheme=nostrsigner;package=${AMBER_PACKAGE}`;
  if (opts.type === 'nip04_decrypt' && !callbackUrl) {
    const query = buildSignerUrl({ ...opts, payload: '' }).slice('nostrsigner:?'.length);
    const extras = `S.type=${opts.type};S.returnType=${opts.returnType ?? 'signature'};${opts.pubkey ? `S.pubkey=${opts.pubkey};` : ''}`;
    return `intent:${payload}?iv=%20&${query}#Intent;${target};${extras}end`;
  }
  const url = buildSignerUrl(opts, callbackUrl).slice('nostrsigner:'.length);
  return `intent:${url}#Intent;${target};S.${BROWSER_MARK}=web;end`;
}

export interface AmberCallback {
  /** The request id the fragment claims to answer. Still has to match a
   *  pending record — this function only proves the shape. */
  rid: string;
  /** The decoded result: a hex pubkey, a signed event JSON, or a
   *  ciphertext/plaintext. NOT validated here; the caller shape-checks with
   *  `looksLikeAmberResult` and `AmberSigner.signEvent` still runs
   *  `verifyEvent` plus the signed-in-key comparison. */
  raw: string;
}

/**
 * Read `#r=<rid>;event=<result>` back out of `window.location.hash`.
 *
 * Returns null on anything malformed rather than throwing, because the input
 * is an attacker-reachable URL: any app or page can navigate to
 * /amber-callback. Null means "this is not a callback for us" and the page
 * says so on screen.
 */
export function parseAmberCallback(hash: string): AmberCallback | null {
  if (!hash.startsWith('#r=')) return null;
  const body = hash.slice(3);
  const sep = body.indexOf(AMBER_RESULT_SEPARATOR);
  if (sep < 0) return null;
  const rid = body.slice(0, sep);
  if (!RID_RE.test(rid)) return null;
  const encoded = body.slice(sep + AMBER_RESULT_SEPARATOR.length);
  if (!encoded) return null;
  let raw: string;
  try {
    // Amber appends through Android's `Uri.encode`, so this is always
    // percent-encoded — including every multi-byte character. A malformed
    // sequence throws, which for our purposes is just "not a callback".
    raw = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed ? { rid, raw: trimmed } : null;
}

/**
 * Best-effort shape check on a returned value, so an unrelated string can't
 * resolve a request. Different types have different shapes:
 *   - get_public_key: 64-hex-char or starts with `npub1`
 *   - sign_event: JSON object with a `sig` field
 *   - nip44_encrypt / nip04_encrypt: a ciphertext — `couldBeCiphertext`
 *   - nip04/nip44 decrypt: an opaque plaintext — can't validate, accept anything
 *
 * It was written for the clipboard path, where the risk is whatever the user
 * happened to copy. It now also gates a callback result, where the risk is a
 * forged navigation — so it guards two things and is pinned for both.
 */
export function looksLikeAmberResult(text: string, type: AmberRequestType): boolean {
  const t = text.trim();
  if (!t) return false;
  if (type === 'get_public_key') {
    return /^[0-9a-f]{64}$/i.test(t) || t.startsWith('npub1');
  }
  if (type === 'sign_event') {
    if (!t.startsWith('{')) return false;
    try {
      const parsed = JSON.parse(t);
      return typeof parsed === 'object' && parsed && typeof parsed.sig === 'string';
    } catch {
      return false;
    }
  }
  if (type === 'nip44_encrypt' || type === 'nip04_encrypt') return couldBeCiphertext(t, type);
  // nip04/nip44 decrypt — a plaintext has no shape. Trust the caller.
  return true;
}

/**
 * Could this be what an ENCRYPT returns? Only a decrypt's answer has no shape.
 *
 * **A seed on the clipboard must never be accepted as a ciphertext.** A decrypt
 * copies its plaintext (a Spark seed, an NWC string, a JSON list) to the
 * clipboard, and an encrypt resolved by a stale read publishes what it got as
 * the event's `content`: the seed in the clear, on public relays.
 * `clipboardAnswerIsStale` catches that only inside one page life (it keeps the
 * last answer in memory), and a reload loses it; this check does not.
 *
 * It refuses only what NO ciphertext can be, so it never refuses a real
 * answer: base64 (standard or URL-safe, wrapped or not) holds no space, brace,
 * bracket, quote or colon. A NIP-44 v2 payload is at least 132 characters (99
 * bytes: version, nonce, the shortest padded ciphertext, MAC), which also
 * refuses a stale pubkey or npub. A NIP-04 answer is `<base64>?iv=<base64>`.
 */
function couldBeCiphertext(t: string, type: 'nip44_encrypt' | 'nip04_encrypt'): boolean {
  if (/[ {}[\]":]/.test(t)) return false;
  if (type === 'nip04_encrypt') return /\?iv=|%3Fiv%3D/i.test(t);
  return /^[A-Za-z0-9+/=_\-\s]+$/.test(t) && t.replace(/\s/g, '').length >= 132;
}

/**
 * A short fingerprint of an Amber answer, for remembering WHICH answer was last
 * accepted without keeping its text: a decrypt's answer can be a Spark seed.
 * Length plus two FNV-1a passes. A collision only refuses one clipboard read,
 * and the manual paste still works, so a cheap hash is enough.
 */
export function answerFingerprint(text: string): string {
  const t = text.trim();
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  return `${t.length}:${a.toString(16)}:${b.toString(16)}`;
}

/**
 * Is what the clipboard holds an answer to an EARLIER request, or the request's
 * own input, rather than this request's answer?
 *
 * `looksLikeAmberResult` cannot tell for nip04/nip44, whose answers have no
 * shape, and Amber answers THROUGH the system clipboard: the previous answer is
 * still sitting there when the next request's page-focus or first tap fires a
 * read. Two cases it must refuse, both measured as reachable:
 *
 *   - **The last answer this app accepted.** A decrypt copies the plaintext
 *     (a Spark seed). The next `nip44_encrypt` then resolved with that same
 *     text, so `publishEncryptedMnemonic` put the seed on public relays in the
 *     clear. A repeated `sign_event` likewise resolved with the PREVIOUS signed
 *     note and the new one never went out.
 *   - **The request's own payload.** No signer returns its input as the answer.
 *
 * **Except when this request is the SAME one that produced that answer**
 * (`repeatOfLast`: same type, same peer, same payload). Then the answer is
 * byte-identical by construction (the same ciphertext decrypted twice), and
 * refusing it can never resolve: the manual paste is in the sign-in modal only,
 * so every later request waits out the 60 s timeout and fails. CREATE NEW
 * decrypts the backup to ask before overwriting it, and a RESTORE right after it
 * decrypts the same backup again — that is the flow this exception keeps alive.
 * The stale copy is a correct answer to this request. `get_public_key` never
 * repeats this way (an account switch in Amber changes its answer); the caller
 * decides with `answerMayRepeat`.
 */
export function clipboardAnswerIsStale(
  text: string,
  ctx: { payload?: string; lastAccepted: string | null; repeatOfLast?: boolean },
): boolean {
  const t = text.trim();
  if (!t) return true;
  if (ctx.payload && t === ctx.payload.trim()) return true;
  if (ctx.lastAccepted === null || answerFingerprint(t) !== ctx.lastAccepted) return false;
  return !ctx.repeatOfLast;
}

/**
 * A fingerprint of one request (type, peer and payload), so the next request can
 * tell whether it repeats the one whose answer is on the clipboard. Never the
 * payload itself: an encrypt's payload can be a seed.
 */
export function requestFingerprint(opts: { type: AmberRequestType; payload?: string; pubkey?: string }): string {
  return answerFingerprint(`${opts.type}\n${opts.pubkey ?? ''}\n${opts.payload ?? ''}`);
}

/** May a repeat of the same request legitimately return the same answer? */
export function answerMayRepeat(type: AmberRequestType): boolean {
  return type !== 'get_public_key';
}

/**
 * Does a signed event carry what we asked Amber to sign? `verifyEvent` proves
 * the signature is valid for THE EVENT, not that it is OUR event: any signed
 * event of the same account left on the clipboard passes it. kind, content and
 * tags are compared; `created_at` is not, because a signer may stamp its own.
 */
export function signedEventMatchesTemplate(
  event: { kind?: unknown; content?: unknown; tags?: unknown },
  template: { kind: number; content: string; tags: string[][] },
): boolean {
  return event.kind === template.kind
    && event.content === template.content
    && JSON.stringify(event.tags) === JSON.stringify(template.tags);
}
