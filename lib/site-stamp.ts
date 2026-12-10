// THE NOTE STAMP — every decision behind "the site signs a boost note only when
// someone paid for it", with every effect injected. IMPORT-FREE ON PURPOSE:
// `check:sitestamp` loads this file under plain Node and pins all of it, and
// `scripts/import-free.mjs` rejects any import (type-only included).
//
// WHY A STAMP. `/api/nostr/site-sign` signs under the site's NIP-05-verified
// name and is unauthenticated, so without proof of payment anyone with `curl`
// posts their own text as the site. A boost's own legs cannot prove anything to
// the site — a keysend preimage is made by the SENDER — so the proof is a payment
// to the site itself: an invoice for 1% of the boost the note states, from the
// site's own Lightning address (`SITE_STAMP_LNADDRESS`), bound to exactly ONE
// event id, and confirmed by that invoice's LUD-21 verify link. Asking twice for that id yields the same event (relays
// dedupe it), so a paid stamp cannot be replayed into many notes, while RETRY
// NOTE may ask as often as it needs. No server state.
//
// THE OTHER HALF IS THE LADDER (`signSiteNote`). It runs in the browser after
// the boost: ask for the stamp, pay it, ask for the signature. ANY failure signs
// the SAME template with a one-time key, so no real boost ever loses its note.
// It never throws and never pays twice. Reasoning: docs/money-boosts.md and
// docs/security.md, "the site-sign stamp".

/** Spark's routing-fee cap for a stamp (Chad, 2026-11-17). NWC and WebLN set their own. */
export const STAMP_MAX_FEE_SATS = 10;
/** How long a token is honoured — a paid stamp's note may be re-signed until then. */
export const STAMP_TTL_SECS = 86_400;
/** How long the ladder waits for the wallet before it posts from a one-time key. */
export const STAMP_PAY_TIMEOUT_MS = 30_000;
/**
 * Re-asks after a "not paid" answer: settlement can trail the payer's answer.
 * ~17.5 s in all, because Spark's `payLightningInvoice` answers when the send
 * STARTS and its service pays the invoice after; a wallet that answers late
 * has paid the sat, and a shorter wait would post its note one-time anyway.
 */
export const STAMP_RECHECK_DELAYS_MS = [1500, 3000, 5000, 8000];
/** The route's 402 after the verify link says unsettled. The ladder re-asks on exactly this. */
export const STAMP_NOT_PAID = 'the note stamp is not paid';
/** The route's 502 when the verify link gave no answer it could read. The sat may have landed: "unconfirmed". */
export const STAMP_UNCONFIRMED = 'could not confirm the stamp';

const STAMP_REQUIRED = 'a note stamp is required';
const STAMP_INVALID = 'the note stamp is not valid';
const STAMP_EXPIRED = 'the note stamp has expired';
const STAMP_OTHER_NOTE = 'the note stamp is for a different note';

// The price.

/**
 * 1% of a boost of `boostMsat`, rounded UP to a whole sat, never under 1, with
 * no maximum (Chad, 2026-11-17). A change is a money change: the server asks
 * for exactly this and the client pays exactly this.
 */
export function stampSats(boostMsat: number): number {
  return Math.max(1, Math.ceil(boostMsat / 100_000));
}

// A positive whole number of sats, in msat, short enough to stay a safe integer.
const WHOLE_SATS_MSAT = /^[1-9][0-9]{0,11}000$/;
// "boosted N sats" — the sentence's own words (boostSentence, boostAllLines) —
// with the separators and digit forms a reader would take for the same number.
// Read over NFKC, so full-width digits are digits. The number's class already
// holds whitespace, so nothing sits between it and "sat": a `\s*` there shares
// every space with the lazy group, and a run of spaces then costs its SQUARE
// on a route with no login (1.2 s for 50,000, timed by check:sitestamp).
const BOOST_CLAIM = /\bboosted\s+([0-9][0-9.,'_\s]*?)sat(?:s|oshis?)?\b/gi;

export type StampDue = { ok: true; sats: number } | { ok: false; why: string };

/**
 * What a note's stamp costs: 1% of its ONE `amount` tag — and only when every
 * "boosted N sats" in its text states that same number, so the sentence a
 * person reads cannot claim a larger boost than the one the stamp was priced
 * at. Text in other words ("sent a million sats") is the writer's own, as on
 * any Nostr note; this binds the tag apps read and the sentence the note opens
 * with. Every `why` is a fixed literal: the route answers it as a 400.
 */
export function stampDue(template: { content: string; tags: string[][] }): StampDue {
  const amounts = template.tags.filter((tag) => tag[0] === 'amount');
  if (amounts.length !== 1) return { ok: false, why: 'a site note needs exactly one amount tag' };
  const raw = amounts[0]![1] ?? '';
  if (!WHOLE_SATS_MSAT.test(raw)) return { ok: false, why: 'the amount tag is not a whole number of sats' };
  const msat = Number(raw);
  const claims = [...template.content.normalize('NFKC').matchAll(BOOST_CLAIM)]
    .map((m) => Number((m[1] ?? '').replace(/[^0-9]/g, '')));
  if (!claims.length) return { ok: false, why: 'the note does not say how many sats it boosted' };
  if (claims.some((n) => n !== msat / 1000)) {
    return { ok: false, why: 'the note claims a different amount than its amount tag' };
  }
  return { ok: true, sats: stampSats(msat) };
}

// The quoted receipt.

export type ReceiptFit = { ok: true } | { ok: false; why: string };

const readMsat = (tags: unknown): number | null => {
  if (!Array.isArray(tags)) return null;
  const amounts = tags.filter((tag) => Array.isArray(tag) && tag[0] === 'amount');
  const raw = amounts.length === 1 ? (amounts[0] as unknown[])[1] : undefined;
  return typeof raw === 'string' && WHOLE_SATS_MSAT.test(raw) ? Number(raw) : null;
};

/**
 * Whether the receipt a site note QUOTES may go under the site's name with it.
 * Fountain draws a boost's ⚡ figure from that receipt, not from the note, and
 * the receipt route signs a site receipt for any amount up to 1,000,000 sats
 * with no payment — so a stamp priced at the note's amount must also bound the
 * receipt's. The receipt states the sats that SETTLED, which is less than the
 * note's intent when a leg failed (boost invariant 7): "not more than", never
 * "equal". A note that quotes nothing needs no receipt.
 *
 * `sitePubkey` is the key the receipt must be signed by: the server passes its
 * own; the page passes `null` and checks the author the note's `q` tag names.
 * This reads the receipt's fields only. The route ALSO verifies its id and
 * signature, which this import-free leaf cannot. Every `why` is a literal.
 */
export function quotedReceiptFits(
  template: { tags: string[][] },
  receipt: unknown,
  sitePubkey: string | null,
): ReceiptFit {
  const quotes = template.tags.filter((tag) => tag[0] === 'q');
  if (quotes.length === 0) return { ok: true };
  if (quotes.length > 1) return { ok: false, why: 'a site note quotes one receipt at most' };
  const [, quotedId, , author] = quotes[0]!;
  if (!receipt || typeof receipt !== 'object') return { ok: false, why: 'the note quotes a receipt it did not send' };
  const r = receipt as Record<string, unknown>;
  if (r.id !== quotedId) return { ok: false, why: 'the receipt sent is not the one the note quotes' };
  if (r.kind !== 9735 || r.pubkey !== (sitePubkey ?? author)) {
    return { ok: false, why: 'the quoted receipt is not the site’s' };
  }
  // summaryReceiptTemplate writes the top-level `amount` from the request's, so
  // a receipt the site signed carries one number twice; the signature binds it.
  const receiptMsat = readMsat(r.tags);
  if (receiptMsat === null) return { ok: false, why: 'the quoted receipt has no single amount' };
  const noteMsat = readMsat(template.tags);
  if (noteMsat === null) return { ok: false, why: 'a site note needs exactly one amount tag' };
  if (receiptMsat > noteMsat) return { ok: false, why: 'the quoted receipt claims more than the note' };
  return { ok: true };
}

// The URI schemes a site note may carry.

/**
 * The only URI schemes a note signed by the site's key may name (ReedBTC,
 * boostmebitch #877, after the Primal worm of 2026-12-09). An ALLOWLIST, for
 * the reason `safeUrlAttr` is one: a denylist of `javascript:`, `data:` and
 * `vbscript:` is a list of the schemes somebody thought of.
 *
 * Why the site cares about text it never renders as a link: the Primal note
 * carried `javascript:...//HTTPs://player.twitch.tv/abc`, an unanchored embed
 * pattern in ONE client took it for a player URL, and the script it ran drained
 * wallets. This app would not run such a token. Every other client a site note
 * reaches is not this app, and the site's NIP-05-verified name would be on it.
 *
 * What a real note needs: `http(s)` for a link a person types, `nostr:` for a
 * mention, the maker's npub and the quoted receipt (`nostr:nevent…`), and
 * `lightning:` for an invoice or address a person pastes. The builder's own
 * link line carries no scheme and percent-encodes the guids it embeds
 * (`notePageLine`, `noteSiteLine`), so a `urn:uuid:` or `tag:` guid never
 * reaches the body as a scheme. `i` tags carry schemes by design (NIP-73) and
 * are not read here: this rule is about the BODY a client renders.
 */
export const SITE_NOTE_SCHEMES: readonly string[] = ['http', 'https', 'nostr', 'lightning'];

// The characters a URI scheme is made of (RFC 3986 §3.1: ALPHA *( ALPHA / DIGIT
// / "+" / "-" / "." )). Tested one character at a time, never as a regex over
// the body: see `foreignScheme`.
const SCHEME_CHAR = /^[a-z0-9+.-]$/i;
// What a URL parser DELETES wherever it stands (WHATWG URL: "remove all ASCII
// tab or newline from input"), so `java<TAB>script:` and `javascript:<TAB>…`
// are `javascript:` to it. They are skipped here, never read as a break. LF is
// deleted too, but this rule reads it as a break: see `foreignScheme`.
const DELETED = '\t\r';
// What may follow a colon (after any DELETED) for it to name no scheme: a space
// or a line break, which every client splits a link at. Nothing else, on
// purpose: a URL parser keeps U+00A0, `\f` and `\v` inside a URL, so
// `javascript:` + NBSP + `alert(1)` is a working script URL that a "followed by
// a space" test over `\s` let by.
const BREAK = ' \n';

/**
 * The first scheme in `text` that a site note may not carry, lower-cased, or
 * null when there is none. A scheme here is a colon with something other than
 * a space or a line break after it, read back over the scheme characters
 * before it, as a URL parser reads it:
 *
 * - Tab and CR are skipped on both sides, because the parser deletes them:
 *   `java<TAB>script:`, `javascript<TAB>:` and `javascript:<TAB>alert(1)` all
 *   hold `javascript`. So is a line break right before the colon
 *   (`javascript<LF>:alert(1)`).
 * - A line break anywhere else ends the run, or `great show<LF>https://…`
 *   would read as the scheme `showhttps`. The one shape that leaves open,
 *   accepted (#877 review): `javascript:` + LF + `alert(1)` runs only in a
 *   client that keeps a line break INSIDE a link it found, which then also
 *   joins every line of every note into one link.
 *
 * - The WHOLE run counts: `xjavascript:` is the scheme `xjavascript`, refused
 *   as itself, and the `s` of `https:` never starts a scheme of its own.
 * - The scheme starts at the run's first LETTER, as a URL parser reads one:
 *   `-javascript:` and `1javascript:` hold `javascript`. A run with no letter
 *   (`12:30`, `1:23:45`) is no scheme.
 * - Every colon is read, so `https:javascript:alert(1)` is refused for its
 *   second scheme. A regex that consumes the character before each scheme
 *   cannot see that one: the first match ate the colon it needs.
 *
 * Known cost, accepted (#877): a colon with no space after it in ordinary text
 * is refused too — `Part1:Intro`, `Re:boost`, `:fire::rocket:`, and a word, a
 * tab and a link (`word<TAB>https://…` reads as `wordhttps`). Such a note
 * goes out from a one-time key (`signSiteNote`, `'scheme'`), never lost, and
 * the screen says why.
 *
 * LINEAR, because the route that calls it has no login: one pass over the
 * colons; each walk back stops at a colon (no scheme character, never
 * skipped), and each skip forward stops at the first character that is not
 * DELETED, so no character is walked twice. No regex runs over the body (a
 * lookbehind would also throw at parse time in Safari before 16.4, and this
 * file loads in the browser).
 */
export function foreignScheme(text: string): string | null {
  for (let colon = text.indexOf(':'); colon !== -1; colon = text.indexOf(':', colon + 1)) {
    let after = colon + 1;
    while (after < text.length && DELETED.includes(text[after]!)) after += 1;
    const next = text[after];
    if (next === undefined || BREAK.includes(next)) continue;
    let start = colon;
    while (start > 0 && (DELETED.includes(text[start - 1]!) || text[start - 1] === '\n')) start -= 1;
    while (start > 0 && (SCHEME_CHAR.test(text[start - 1]!) || DELETED.includes(text[start - 1]!))) start -= 1;
    let run = '';
    for (let i = start; i < colon; i += 1) {
      const c = text[i]!;
      if (SCHEME_CHAR.test(c)) run += c;
    }
    let letter = 0;
    while (letter < run.length && !/^[a-z]$/i.test(run[letter]!)) letter += 1;
    if (letter === run.length) continue;
    const scheme = run.slice(letter).toLowerCase();
    if (!SITE_NOTE_SCHEMES.includes(scheme)) return scheme;
  }
  return null;
}

// The token.

export interface StampClaims {
  v: 1;
  /** The NIP-01 id of the event the site key will sign. */
  id: string;
  /**
   * The stamp invoice's LUD-21 verify link. One link per invoice, so it binds
   * the event to the invoice as tightly as a payment hash; the route minted it
   * from the configured address's own origin, and the MAC keeps it that way.
   */
  vu: string;
  /** Unix seconds after which the token is refused. */
  exp: number;
}

/** base64url HMAC of `data` under the deploy's stamp key. Injected: this file imports nothing. */
export type Mac = (data: string) => string;

const HEX64 = /^[0-9a-f]{64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LEN = 1024;
const MAX_VERIFY_URL_LEN = 512;
const HTTP_URL = /^https?:\/\//;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** Constant-time for equal lengths, so the MAC is not guessable byte by byte. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function encodeStamp(claims: StampClaims, mac: Mac): string {
  const payload = toBase64Url(JSON.stringify({ v: claims.v, id: claims.id, vu: claims.vu, exp: claims.exp }));
  return `${payload}.${mac(payload)}`;
}

export type StampRead =
  | { ok: true; claims: StampClaims }
  | { ok: false; reason: 'malformed' | 'forged' | 'expired' };

export function readStamp(token: unknown, mac: Mac, nowSecs: number): StampRead {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LEN) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !B64URL.test(parts[0]) || !B64URL.test(parts[1])) return { ok: false, reason: 'malformed' };
  const [payload, sig] = parts;
  // The MAC before the parse: nothing an attacker wrote is decoded until the
  // site's own key has vouched for it.
  if (!sameString(mac(payload), sig)) return { ok: false, reason: 'forged' };
  let c: unknown;
  try {
    c = JSON.parse(fromBase64Url(payload));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!c || typeof c !== 'object') return { ok: false, reason: 'malformed' };
  const { v, id, vu, exp } = c as Record<string, unknown>;
  if (v !== 1 || typeof id !== 'string' || !HEX64.test(id)
    || typeof vu !== 'string' || vu.length > MAX_VERIFY_URL_LEN || !HTTP_URL.test(vu)
    || typeof exp !== 'number' || !Number.isInteger(exp)) {
    return { ok: false, reason: 'malformed' };
  }
  if (nowSecs >= exp) return { ok: false, reason: 'expired' };
  return { ok: true, claims: { v: 1, id, vu, exp } };
}

/**
 * A body with a `template` key is the stamped shape `{ template, stamp }`.
 * Anything else is the legacy bare template a page loaded before the stamp
 * shipped still sends — signed in phase 1, refused once the switch is on.
 */
export function splitSignBody(body: unknown): { template: unknown; stamp: unknown; legacy: boolean } {
  if (body && typeof body === 'object' && !Array.isArray(body) && Object.prototype.hasOwnProperty.call(body, 'template')) {
    const b = body as { template: unknown; stamp?: unknown };
    return { template: b.template, stamp: b.stamp, legacy: false };
  }
  return { template: body, stamp: undefined, legacy: true };
}

export type SignGate =
  | { kind: 'sign' }
  | { kind: 'refuse'; status: 400 | 402; error: string }
  | { kind: 'check'; verifyUrl: string };

/**
 * What `/api/nostr/site-sign` does with a validated template whose event id is
 * `eventId`. `check` means: ask `verifyUrl` whether the stamp settled, then sign.
 * Only a LEGACY body with the switch OFF signs without a stamp.
 */
export function stampGate(
  stamp: unknown,
  legacy: boolean,
  eventId: string,
  o: { requireStamp: boolean; mac: Mac; nowSecs: number },
): SignGate {
  if (stamp === undefined || stamp === null) {
    return legacy && !o.requireStamp
      ? { kind: 'sign' }
      : { kind: 'refuse', status: 402, error: STAMP_REQUIRED };
  }
  const read = readStamp(stamp, o.mac, o.nowSecs);
  if (!read.ok) {
    return { kind: 'refuse', status: 400, error: read.reason === 'expired' ? STAMP_EXPIRED : STAMP_INVALID };
  }
  if (read.claims.id !== eventId) return { kind: 'refuse', status: 400, error: STAMP_OTHER_NOTE };
  return { kind: 'check', verifyUrl: read.claims.vu };
}

// ---------------------------------------------------------------------------
// The site's Lightning address: what the SERVER reads on the wire. Pure, so
// `check:sitestamp` pins it against the answers Alby gave on 2026-11-17; the
// fetching is `lib/stamp-address.ts`.
//
// ONE RULE CARRIES THE SECURITY: the callback and the verify link must be on the
// SAME ORIGIN as the configured address. The address is operator config, so a
// third party's answer can never aim a server fetch somewhere else — which is
// why those fetches need no `safeFetch`. A provider that keeps either on another
// domain is refused (the note posts one-time, and the log says why).

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

export interface StampAddress {
  origin: string;
  wellKnown: string;
}

/**
 * `name@domain` (LUD-16) → where its pay request lives. `https` always, except
 * plain `http` on a loopback host, which only a test fake ever is. Null when
 * the setting is not exactly one address.
 */
export function stampAddress(raw: string): StampAddress | null {
  const m = /^([a-z0-9._+-]+)@([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(String(raw).trim());
  if (!m) return null;
  const [, name, host, port] = m;
  try {
    const scheme = LOOPBACK_HOST.test(host) ? 'http' : 'https';
    const origin = new URL(`${scheme}://${host}${port ? `:${port}` : ''}`).origin;
    return { origin, wellKnown: `${origin}/.well-known/lnurlp/${name.toLowerCase()}` };
  } catch {
    return null;
  }
}

function onOrigin(url: unknown, origin: string): url is string {
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

const record = (json: unknown): Record<string, unknown> | null =>
  json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;

export type PayRequestRead =
  | { ok: true; callback: string; commentAllowed: number }
  | { ok: false; why: string };

/** The address's LUD-06 pay request, for an amount of `msat`. */
export function readPayRequest(json: unknown, origin: string, msat: number): PayRequestRead {
  const o = record(json);
  if (!o || o.status === 'ERROR') return { ok: false, why: 'the address answered an error' };
  if (o.tag !== 'payRequest') return { ok: false, why: 'the address is not a pay request' };
  if (!onOrigin(o.callback, origin)) return { ok: false, why: "the callback is not on the address's own domain" };
  const { minSendable: min, maxSendable: max } = o;
  if (typeof min !== 'number' || typeof max !== 'number' || msat < min || msat > max) {
    return { ok: false, why: 'the address does not take this amount' };
  }
  const allowed = typeof o.commentAllowed === 'number' && o.commentAllowed > 0 ? Math.floor(o.commentAllowed) : 0;
  return { ok: true, callback: o.callback, commentAllowed: allowed };
}

/** The callback for `msat`, with `comment` only where the address takes that many characters. */
export function stampCallbackUrl(callback: string, msat: number, comment: string, commentAllowed: number): string {
  const url = new URL(callback);
  url.searchParams.set('amount', String(msat));
  if (comment && comment.length <= commentAllowed) url.searchParams.set('comment', comment);
  return url.toString();
}

export type CallbackRead = { ok: true; pr: string; verify: string } | { ok: false; why: string };

/** The callback's answer: an invoice, and the LUD-21 verify link the stamp is bound to. */
export function readCallbackAnswer(json: unknown, origin: string): CallbackRead {
  const o = record(json);
  if (!o || o.status === 'ERROR') return { ok: false, why: 'the address refused to make the invoice' };
  if (typeof o.pr !== 'string' || !/^ln/i.test(o.pr)) return { ok: false, why: 'the address sent no invoice' };
  if (o.verify === undefined || o.verify === null) return { ok: false, why: 'the address has no LUD-21 verify link' };
  if (!onOrigin(o.verify, origin)) return { ok: false, why: "the verify link is not on the address's own domain" };
  return { ok: true, pr: o.pr, verify: o.verify };
}

/**
 * The verify link's LUD-21 answer. Only a literal `settled: true` is paid and
 * only `settled: false` is unpaid; an error or any other shape is "unknown" —
 * the route says it could not confirm, rather than re-asking a link that is
 * not answering the question.
 */
export function readVerifyAnswer(json: unknown): 'settled' | 'unsettled' | 'unknown' {
  const o = record(json);
  if (!o || o.status === 'ERROR') return 'unknown';
  if (o.settled === true) return 'settled';
  if (o.settled === false) return 'unsettled';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// The client ladder.

/** The unsigned boost note. Declared here, not imported: this file imports nothing. */
export interface NoteTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export type StampFailure = 'scheme' | 'amount' | 'receipt' | 'not-configured' | 'no-invoice' | 'wallet' | 'unconfirmed' | 'not-signed';

/**
 * Why a note went out under a one-time key. None says the sats stayed in the
 * wallet: after a paid stamp whose signature failed, they did not.
 */
export const STAMP_FAILURE_TEXT: Record<StampFailure, string> = {
  scheme: 'the site signs only http, https, nostr and lightning links, and the note has another kind',
  amount: 'the note names a different amount than the boost',
  receipt: 'the receipt the note quotes does not match the boost',
  'not-configured': 'note stamps are not set up on this site',
  'no-invoice': 'the site could not make the stamp invoice',
  wallet: 'your wallet did not confirm the stamp payment',
  unconfirmed: 'the site could not confirm the stamp payment',
  'not-signed': 'the site did not sign the note',
};

/**
 * One boost's site note across RETRY NOTE. Keep the SAME object for every
 * attempt: once `stamp` is set nothing pays again, and once `signed` is set
 * nothing is asked again.
 */
export interface SiteNoteState<E> {
  template?: NoteTemplate;
  /**
   * The signed summary receipt the template's `q` tag quotes, if it quotes one.
   * Set WITH the template and never apart from it: site-stamp checks the one
   * against the other (`quotedReceiptFits`).
   */
  receipt?: unknown;
  stamp?: string;
  signed?: E;
  signer?: 'site' | 'one-time';
  why?: StampFailure;
}

export type SitePath = '/api/nostr/site-stamp' | '/api/nostr/site-sign';

export interface LadderDeps<E> {
  /** POST JSON. A network error or timeout is `status: 0` — never a throw. */
  post(path: SitePath, body: unknown): Promise<{ status: number; body: unknown }>;
  /**
   * Pays the stamp invoice on the boost's rail — and refuses one that is not
   * for exactly `sats`, the price this page read from its own note. Rejects on
   * any failure.
   */
  payStamp(bolt11: string, sats: number): Promise<void>;
  /** Signs with a fresh key that is never stored. */
  signOneTime(template: NoteTemplate): E;
  sleep(ms: number): Promise<void>;
  /** Called just before the wallet is asked, with the price, so the screen can say so. */
  onStamp?(sats: number): void;
}

const field = (body: unknown, key: string): unknown =>
  body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;

/**
 * Leaves `state.signed` and `state.signer` set, always. Never throws, never
 * pays a stamp twice for one state, and signs a one-time note over the SAME
 * template the site would have signed.
 */
export async function signSiteNote<E>(
  state: SiteNoteState<E> & { template: NoteTemplate },
  deps: LadderDeps<E>,
): Promise<void> {
  if (state.signed) return;
  const { template } = state;
  const ask = async (path: SitePath, body: unknown) => {
    try {
      return await deps.post(path, body);
    } catch {
      return { status: 0, body: null };
    }
  };
  const oneTime = (why: StampFailure) => {
    state.signed = deps.signOneTime(template);
    state.signer = 'one-time';
    state.why = why;
  };

  if (!state.stamp) {
    // The route prices the note the same way and refuses what this refuses, so
    // a note it would refuse costs nobody a request, an invoice or a payment.
    // The scheme first, in the route's own order (validateBoostTemplate runs
    // before stampDue there).
    if (foreignScheme(template.content) !== null) return oneTime('scheme');
    const due = stampDue(template);
    if (!due.ok) return oneTime('amount');
    if (!quotedReceiptFits(template, state.receipt, null).ok) return oneTime('receipt');
    const minted = await ask(
      '/api/nostr/site-stamp',
      state.receipt === undefined ? { template } : { template, receipt: state.receipt },
    );
    if (minted.status === 503) return oneTime('not-configured');
    const invoice = field(minted.body, 'invoice');
    const stamp = field(minted.body, 'stamp');
    if (minted.status !== 200 || typeof invoice !== 'string' || typeof stamp !== 'string') {
      return oneTime('no-invoice');
    }
    deps.onStamp?.(due.sats);
    // A marker, not a throwing timer: a timer that rejects after the wallet
    // already answered is an unhandled rejection with nobody listening.
    const TIMED_OUT = 'timed-out';
    let outcome: string;
    try {
      outcome = await Promise.race([
        deps.payStamp(invoice, due.sats).then(() => 'paid', () => 'refused'),
        deps.sleep(STAMP_PAY_TIMEOUT_MS).then(() => TIMED_OUT),
      ]);
    } catch {
      outcome = 'refused';
    }
    // A wallet that never answered may still pay. Those sats are lost, never paid
    // twice: this state is not re-stamped (boost invariant 11).
    if (outcome !== 'paid') return oneTime('wallet');
    state.stamp = stamp;
  }

  let unconfirmed = false;
  for (const delay of [0, ...STAMP_RECHECK_DELAYS_MS]) {
    if (delay) await deps.sleep(delay);
    const signed = await ask('/api/nostr/site-sign', { template, stamp: state.stamp });
    const event = field(signed.body, 'event');
    if (signed.status === 200 && event && typeof event === 'object') {
      state.signed = event as E;
      state.signer = 'site';
      state.why = undefined;
      return;
    }
    const error = field(signed.body, 'error');
    const notPaid = signed.status === 402 && error === STAMP_NOT_PAID;
    // Re-ask only "not paid": a settle trailing the payer's answer clears in a
    // second or two. "Could not confirm" is not re-asked — each ask of a hung
    // verify link costs the route's whole timeout.
    unconfirmed = notPaid || (signed.status === 502 && error === STAMP_UNCONFIRMED);
    if (!notPaid) break;
  }
  oneTime(unconfirmed ? 'unconfirmed' : 'not-signed');
}
