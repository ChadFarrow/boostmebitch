// Small RSS/XML readers shared by the feed parsers, split out of lib/pi.ts so
// `node --experimental-strip-types` can load them — the attribute reader, the
// entity decoder, and the LINEAR tag/block scanner every parser walks a
// document with (see the scanner header below, and `npm run check:feedscan`).
//
// Deliberately carries NO runtime imports beyond `nostr-tools` and no Node
// APIs — same reasoning as lib/v4v/stream-ledger.ts and lib/v4v/spark-derive.ts.
// pi.ts itself can't be loaded that way — it imports `node:crypto`, safe-fetch
// and a dozen app modules through extensionless paths — so keeping
// parseNostrTxtNpubs here means
// `npm run check:npub` pins the REAL production parser rather than a copy of
// it. A copy stays green while the shipping parser drifts, which is the exact
// failure the check exists to catch.
import { nip19 } from 'nostr-tools';
import type { FeedNpub } from './types';

/**
 * Read one attribute off a raw tag's attribute string. Single or double quotes.
 *
 * **The name is anchored to a whitespace or start-of-string boundary, NOT to
 * `\b`, and that is a money invariant — see `npm run check:feedxml`.**
 *
 * `\b` is a *word* boundary and `-` is a non-word character, so `\baddress`
 * matches inside `x-address`, `\bhref` inside `data-href`, `\bsplit` inside
 * `w-split`. Since `String.match` returns the FIRST hit, a feed that writes a
 * decoy attribute ahead of the real one wins:
 *
 *     <podcast:valueRecipient name="Real Artist" type="node"
 *         x-address="03ATTACKER…" address="03REALARTIST…"
 *         w-split="1" split="100"/>
 *
 * Under `\b` that parses to address `03ATTACKER…` and split `1`. The recipient
 * this app pays is then a different node than the one the feed nominates, and
 * the substitution is invisible to review: every other Podcasting 2.0 client
 * reads `address=`, so the artist, the aggregators and anyone eyeballing the
 * XML all see a correct feed. Only this parser is steered.
 *
 * The same trick reaches `href`/`src` in show notes (`data-href` satisfying an
 * `href` lookup, routing a link to an attacker's URL past the reader's eye) and
 * `url` on funding/enclosure tags.
 *
 * A name must actually START an attribute: at the start of the string or after
 * whitespace, and OUTSIDE every quoted value. Namespaced attributes
 * (`xml:lang`) deliberately do NOT satisfy a bare-name lookup — nothing here
 * reads one, and treating `foo:url` as `url` is the same bug.
 *
 * **It walks the string quote-aware instead of matching a regex, and that is the
 * second half of the same invariant.** A regex finds `address='03EVIL'` INSIDE
 * `name="Bob address='03EVIL' split='1'"`, because a single quote needs no
 * escape in a double-quoted value. `check:feedxml` pins it.
 */
export function readAttr(attrs: string, name: string): string | undefined {
  // A forward walk over the attribute string, quote-aware. A regex over the raw
  // string cannot be: `name="Bob address='03EVIL' split='1'" address="03REAL"`
  // holds a complete-looking `address='…'` INSIDE the first value, and a single
  // quote inside a double-quoted value needs no escaping, so any feed host that
  // lets a collaborator edit a display name could steer the payee.
  const want = asciiLower(name);
  const n = attrs.length;
  let i = 0;
  let boundary = true; // a name may start the string, or follow whitespace
  while (i < n) {
    const ch = attrs[i]!;
    if (isAttrSpace(ch)) {
      boundary = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // A quoted string where a name belongs: junk. Skip it WHOLE, so what it
      // holds is never read as an attribute.
      const close = attrs.indexOf(ch, i + 1);
      if (close === -1) return undefined;
      i = close + 1;
      boundary = false;
      continue;
    }
    if (ch === '=') {
      i++;
      boundary = false;
      continue;
    }
    const nameStart = i;
    while (i < n) {
      const c = attrs[i]!;
      if (isAttrSpace(c) || c === '=' || c === '"' || c === "'") break;
      i++;
    }
    const token = attrs.slice(nameStart, i);
    const atBoundary = boundary;
    boundary = false;
    let j = i;
    while (j < n && isAttrSpace(attrs[j]!)) j++;
    if (attrs[j] !== '=') continue; // a valueless attribute
    j++;
    while (j < n && isAttrSpace(attrs[j]!)) j++;
    const q = attrs[j];
    if (q !== '"' && q !== "'") {
      // An unquoted value is not XML. Step past it and keep walking.
      while (j < n && !isAttrSpace(attrs[j]!)) j++;
      i = j;
      continue;
    }
    const close = attrs.indexOf(q, j + 1);
    if (close === -1) return undefined;
    if (atBoundary && asciiLower(token) === want) return attrs.slice(j + 1, close);
    i = close + 1;
  }
  return undefined;
}

function isAttrSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

// Decode the handful of XML entities that show up in short text nodes
// (funding labels, and every element `extractText` reads).
export function decodeXmlText(raw: string): string {
  return decodeXmlEntities(
    raw.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/i, '$1').trim(),
  );
}

/**
 * The XML entity pass alone, for an ATTRIBUTE value — `readAttr` returns the
 * raw bytes, so `name="Mutton, Mead &amp; Music"` reached the splits list
 * as "&amp;". For DISPLAY fields (a recipient's `name`) and for a LOOKUP KEY
 * another system compares against its own parsed copy (a playlist entry's
 * guids — see `parsePlaylistRemoteItems`); never run it on an `address` or a
 * custom record, whose bytes are what gets paid.
 *
 * `&amp;` is decoded LAST, so `&amp;lt;` stays the literal text `&lt;` rather
 * than being decoded twice into `<`. Numeric references go through
 * `fromCodePoint` (an emoji is above U+FFFF, where `fromCharCode` truncates)
 * and an out-of-range one is left as written rather than throwing.
 */
export function decodeXmlEntities(raw: string): string {
  const cp = (n: number, whole: string) =>
    Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (whole, h) => cp(parseInt(h, 16), whole))
    .replace(/&#(\d+);/g, (whole, d) => cp(Number(d), whole))
    .replace(/&amp;/g, '&');
}

// ── Linear tag / block scanner ──────────────────────────────────────────────
//
// **Every feed parser and the show-notes sanitizer go through these, never a
// regex with a `[\s\S]*?` or `[^>]*` body — pinned by `npm run check:feedscan`.**
//
// The failure this replaces: `/api/feed?url=` fetches a caller-chosen URL, caps
// it at 8 MB, and used to walk it with regexes of the shape
// `<item\b[^>]*>([\s\S]*?)<\/item>`. A regex retries from every candidate start,
// so a document that is N open tags with no close tag makes each attempt scan
// to the end and fail — O(N²). Measured on this machine: 800 KB of `<!--` took
// 38.7 s in the sanitizer's comment strip, 720 KB of `<script >` 10.8 s, 420 KB
// of `<item >` 6.3 s, and the 8 MB cap licences tens of minutes of pinned CPU
// for one unauthenticated request. The `[^>]*` half has the same shape with the
// `>` missing instead of the close tag: each `<enclosure` start scans to the
// end looking for a `>` that is not there.
//
// A forward scan cannot retry. It finds the next open tag with `indexOf`, walks
// its attributes once (quote-aware, so `feedGuid="a>b"` reads correctly, which
// the regexes got wrong), finds the close tag with `indexOf`, and resumes AFTER
// the hit. The two rules that make it linear are also the two that make it
// fail closed:
//
//   - An open tag with no `>` after it (or an unterminated quote) STOPS the
//     scan and returns what was found. Nothing after that point can be a
//     complete tag, so there is nothing to search for.
//   - A block whose close tag is absent STOPS the scan. No later open of that
//     name can be closed either, so a match is impossible from here on.
//
// Both answer with FEWER tags, never a wrong one — a malformed feed loses its
// tail rather than costing a request its lifetime. The regexes recovered at the
// next `>`; a feed that depends on that is a broken feed.
//
// Case folding is ASCII-only and LENGTH-PRESERVING (`asciiLower`), because the
// indices found in the lowered copy are used to slice the original.
// `String.prototype.toLowerCase` can change length (`İ` becomes two code units),
// which would shift every index after it. Tag names are ASCII, and the regexes'
// `i` flag folded ASCII names the same way.
//
// A tag name must END at whitespace, `/` or `>`. That is tighter than the
// regexes' `\b` (a word boundary), under which `<item-x>` and `<item:x>`
// satisfied `<item\b` — the same class of decoy `readAttr`'s comment documents,
// one level up.

// ── Comments and CDATA are not markup ──────────────────────────────────────
//
// `findTags`/`findBlocks` look for `<name` with `indexOf`, so a tag written
// inside `<!-- … -->` or `<![CDATA[ … ]]>` was found as a live one. Document
// order wins (`firstBlock`), so a producer who commented out an OLD
// `<podcast:value>` above the new one — or an item whose CDATA description
// holds sample markup — was parsed as paying the stale or example recipient,
// while every real XML parser pays the live one.
//
// `maskInert` blanks those spans with spaces, LENGTH-PRESERVING, so an index
// found in the masked copy slices the original (`inner` is still the raw text,
// CDATA included, as `decodeXmlText` expects). It walks the document once and
// skips each real tag QUOTE-AWARE, so a `<!--` inside an attribute value never
// opens a comment (that would let one recipient's `name` hide the next). An
// unterminated comment or CDATA runs to the end of input: fewer tags, never a
// wrong one, which is the direction this scanner already fails in.
let maskedFor: string | null = null;
let maskedOut = '';

export function maskInert(xml: string): string {
  if (xml.indexOf('<!--') === -1 && xml.indexOf('<![CDATA[') === -1) return xml;
  if (xml === maskedFor) return maskedOut;
  const n = xml.length;
  const parts: string[] = [];
  let kept = 0;
  let i = 0;
  const blank = (from: number, to: number) => {
    parts.push(xml.slice(kept, from), ' '.repeat(to - from));
    kept = to;
  };
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      const stop = end === -1 ? n : end + 3;
      blank(lt, stop);
      i = stop;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const stop = end === -1 ? n : end + 3;
      blank(lt, stop);
      i = stop;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    // An ordinary tag (or `<!DOCTYPE`): skip to its `>`, quote-aware.
    let j = lt + 1;
    let quote: string | null = null;
    for (; j < n; j++) {
      const ch = xml[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    i = j + 1;
  }
  parts.push(xml.slice(kept));
  maskedFor = xml;
  maskedOut = parts.join('');
  return maskedOut;
}

/** One open tag: `<name …>` or `<name …/>`. */
export interface TagHit {
  /**
   * The text between the name and the closing `>`, with a self-closing tag's
   * trailing `/` removed — exactly what `readAttr` takes. Leading whitespace is
   * kept; `readAttr` anchors on it.
   */
  attrs: string;
  selfClosing: boolean;
  /** Index of the `<`. */
  start: number;
  /** Index just past the open tag's `>`. */
  openEnd: number;
}

/** An open tag with its matching close: `<name …>inner</name>`. */
export interface BlockHit extends TagHit {
  /**
   * The raw text between the open tag's `>` and the close tag's `<`. CDATA is
   * NOT unwrapped — `decodeXmlText` and `extractText` do that, as before.
   * Empty for a self-closing tag.
   */
  inner: string;
  /** Index just past `</name>`; equals `openEnd` for a self-closing tag. */
  end: number;
}

export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

// XML's whitespace set. Deliberately not `\s`: the lowered copy is
// length-preserving, so a Unicode space would not misalign anything, but a tag
// name followed by U+00A0 is not a tag name followed by whitespace to any XML
// parser, and agreeing with them is the point.
function isNameEnd(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '/' || ch === '>';
}

/** `nextOpen` found `<name` but the tag never closes — the scan must stop. */
interface Malformed {
  malformed: true;
  start: number;
}

/**
 * The next `<name …>` at or after `from`, or null when there is none, or a
 * `Malformed` marker when one starts but has no `>` (a quote left open counts:
 * the `>` inside it belongs to the attribute).
 */
function nextOpen(xml: string, lower: string, lname: string, from: number): TagHit | Malformed | null {
  const needle = '<' + lname;
  let i = from;
  for (;;) {
    i = lower.indexOf(needle, i);
    if (i === -1) return null;
    const after = i + needle.length;
    if (after < xml.length && !isNameEnd(xml[after]!)) {
      // `<items` when looking for `item`: not this tag. Resume past the `<`.
      i += 1;
      continue;
    }
    let j = after;
    let quote: string | null = null;
    for (; j < xml.length; j++) {
      const ch = xml[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    if (j >= xml.length) return { malformed: true, start: i };
    let attrs = xml.slice(after, j);
    let selfClosing = false;
    if (attrs.endsWith('/')) {
      selfClosing = true;
      attrs = attrs.slice(0, -1);
    }
    return { attrs, selfClosing, start: i, openEnd: j + 1 };
  }
}

/**
 * The next `</name>` at or after `from` — optional whitespace before the `>`
 * is accepted, as XML allows — or null when there is none.
 */
function nextClose(xml: string, lower: string, lname: string, from: number): { at: number; end: number } | null {
  const needle = '</' + lname;
  let i = from;
  for (;;) {
    i = lower.indexOf(needle, i);
    if (i === -1) return null;
    let j = i + needle.length;
    while (j < xml.length && (xml[j] === ' ' || xml[j] === '\t' || xml[j] === '\n' || xml[j] === '\r')) j++;
    if (j < xml.length && xml[j] === '>') return { at: i, end: j + 1 };
    i += 1;
  }
}

/**
 * Every `<name …>` open tag in document order, self-closing ones included.
 * Stops at the first malformed one (see the header). `max` bounds the walk.
 */
export function findTags(source: string, name: string, opts?: { max?: number }): TagHit[] {
  const xml = maskInert(source);
  const lower = asciiLower(xml);
  const lname = asciiLower(name);
  const max = opts?.max ?? Infinity;
  const out: TagHit[] = [];
  let from = 0;
  while (out.length < max) {
    const hit = nextOpen(xml, lower, lname, from);
    if (!hit || 'malformed' in hit) break;
    out.push(hit);
    from = hit.openEnd;
  }
  return out;
}

export function firstTag(xml: string, name: string): TagHit | undefined {
  return findTags(xml, name, { max: 1 })[0];
}

/**
 * An item's `<enclosure>` as the three fields an `Episode` carries, each
 * undefined when the tag or the attribute is missing.
 *
 * **The URL is entity-decoded, and only that.** `readAttr` returns raw bytes,
 * and `&#39;` or `&amp;` in an attribute are XML, not part of the URL: measured
 * 2026-11-20, Jimmie Bratcher's album feed writes
 * `Man+It&#39;s+Chrismas+AGAIN/Joy+To+The+World.mp3`, and S3 serves the key
 * with an apostrophe. Nothing else is normalized — no `new URL().href` — because
 * download keys and the dead-file set compare strings. `check:musicl` pins it
 * through `feedEnclosure`'s wire vectors.
 */
export function parseItemEnclosure(inner: string): { enclosureUrl?: string; enclosureType?: string; enclosureLength?: number } {
  const enc = firstTag(inner, 'enclosure');
  if (!enc) return {};
  const url = readAttr(enc.attrs, 'url');
  const type = readAttr(enc.attrs, 'type');
  const length = Number(readAttr(enc.attrs, 'length'));
  return {
    enclosureUrl: url === undefined ? undefined : decodeXmlEntities(url),
    enclosureType: type === undefined ? undefined : decodeXmlEntities(type),
    enclosureLength: Number.isFinite(length) && length > 0 ? length : undefined,
  };
}

/**
 * Every `<name …>…</name>` block in document order. A self-closing tag is a
 * block with an empty `inner`; the caller decides whether that counts. The
 * FIRST close tag wins, so nested same-name tags end at the inner close — the
 * same answer `[\s\S]*?` gave. Stops at a malformed open tag or a missing
 * close (see the header).
 */
export function findBlocks(source: string, name: string, opts?: { max?: number }): BlockHit[] {
  const xml = maskInert(source);
  const lower = asciiLower(xml);
  const lname = asciiLower(name);
  const max = opts?.max ?? Infinity;
  const out: BlockHit[] = [];
  let from = 0;
  while (out.length < max) {
    const hit = nextOpen(xml, lower, lname, from);
    if (!hit || 'malformed' in hit) break;
    if (hit.selfClosing) {
      out.push({ ...hit, inner: '', end: hit.openEnd });
      from = hit.openEnd;
      continue;
    }
    const close = nextClose(xml, lower, lname, hit.openEnd);
    if (!close) break;
    out.push({ ...hit, inner: source.slice(hit.openEnd, close.at), end: close.end });
    from = close.end;
  }
  return out;
}

/** The tag a live read is about. `readPrefixThenScan` searches the rest of a
 *  large feed for it, so it is the needle there and the block name here. */
export const LIVE_ITEM_TAG = 'podcast:liveItem';

/**
 * What a live read may parse, from a body `readPrefixThenScan` (lib/capped-body.ts)
 * read with `LIVE_ITEM_TAG` as its needle — or `null` when nothing can be proved.
 *
 * - **The whole body** (`truncated: false`): the document itself, `whole: true`,
 *   exactly what a capped read returned before.
 * - **A body past the cut whose rest never names a live item**: the live item
 *   blocks of the kept prefix, as their own small document, `whole: false`. That
 *   is EVERY live item the feed has, so a read built on it may still say "these
 *   are all of them" — which is what lets `mergeLiveOverPi` drop a Podcast Index
 *   row the feed no longer lists. Only the blocks are kept: the prefix is not a
 *   feed, and a document a reader could mistake for one must not exist.
 * - **A rest that names one** (`needleAfterKept: true`): `null`. A live item past
 *   the cut, or one cut in half, would be missed, and an `ok` read that misses
 *   one takes a running broadcast off the page. So the read reports unreadable,
 *   as every feed past the cap did before.
 *
 * A live item is a `<channel>` child (Podcasting 2.0), and feeds write it before
 * their `<item>`s, so a large feed keeps it in the prefix: measured 2026-11-25 on
 * Global Voice Radio Network's 11.9 MB Podhome feed, all three live items sat in
 * the first 12 KB. Pinned by `check:livescan`.
 */
export function liveReadDocument(
  xml: string,
  read: { truncated: boolean; needleAfterKept: boolean },
): { xml: string; whole: boolean } | null {
  if (!read.truncated) return { xml, whole: true };
  if (read.needleAfterKept) return null;
  const blocks = findBlocks(xml, LIVE_ITEM_TAG);
  return { xml: blocks.map((b) => xml.slice(b.start, b.end)).join('\n'), whole: false };
}

export function firstBlock(xml: string, name: string): BlockHit | undefined {
  return findBlocks(xml, name, { max: 1 })[0];
}

/**
 * The text of the first `<tag>…</tag>` in `xml`, CDATA unwrapped and entities
 * decoded — every title, guid, description and link `lib/pi.ts` reads off a
 * feed. A self-closing `<tag/>` has no text node: absent, not `''`.
 *
 * It lived in `lib/pi.ts` with its own entity pass, which decoded `&amp;`
 * FIRST — so the literal text `&amp;lt;` became `<`, a double decode — and
 * read numeric references with `fromCharCode`, which truncates anything above
 * U+FFFF: `&#x1F3B5;` came out as the private-use U+F3B5, not 🎵. Both reached
 * titles AND guids, and a guid is a lookup key another app compares against
 * its own parse (full-code review 2026-11-19). It now goes through
 * `decodeXmlText`, the one decoder, and moved here so `check:feedxml` can load
 * it (`lib/pi.ts` cannot load under type-stripping).
 */
export function extractText(xml: string, tag: string): string | undefined {
  const hit = firstBlock(xml, tag);
  if (!hit || hit.selfClosing) return undefined;
  return decodeXmlText(hit.inner);
}

/**
 * Remove every `<name …>…</name>` block (and every self-closing `<name …/>`)
 * for each name, in the order given.
 *
 * `unclosed` decides what an open tag with NO close does. `'keep'` (the
 * default) leaves it and everything after it in place — XML parity, since the
 * regex this replaces did not match either. `'consume'` drops from the open
 * tag to the end of input, which is what a browser does with an unclosed
 * `<script>` or `<style>`: the sanitizer wants the browser's answer, because
 * text we keep that the browser would treat as script is the whole hazard.
 */
export function stripBlocks(
  xml: string,
  names: readonly string[],
  opts?: { unclosed?: 'keep' | 'consume' },
): string {
  const unclosed = opts?.unclosed ?? 'keep';
  let out = xml;
  for (const name of names) out = stripOne(out, asciiLower(name), unclosed);
  return out;
}

function stripOne(xml: string, lname: string, unclosed: 'keep' | 'consume'): string {
  const lower = asciiLower(xml);
  const parts: string[] = [];
  let kept = 0;
  let from = 0;
  for (;;) {
    const hit = nextOpen(xml, lower, lname, from);
    if (!hit) break;
    if ('malformed' in hit) {
      if (unclosed === 'consume') {
        parts.push(xml.slice(kept, hit.start));
        kept = xml.length;
      }
      break;
    }
    if (hit.selfClosing) {
      parts.push(xml.slice(kept, hit.start));
      kept = hit.openEnd;
      from = hit.openEnd;
      continue;
    }
    const close = nextClose(xml, lower, lname, hit.openEnd);
    if (!close) {
      if (unclosed === 'consume') {
        parts.push(xml.slice(kept, hit.start));
        kept = xml.length;
      }
      break;
    }
    parts.push(xml.slice(kept, hit.start));
    kept = close.end;
    from = close.end;
  }
  parts.push(xml.slice(kept));
  return parts.join('');
}

/**
 * Remove every `<!-- … -->`. An unclosed `<!--` consumes to the end of input,
 * and `<!-->` / `<!--->` are complete comments — both are the HTML tokenizer's
 * rules, and being at least as aggressive as the browser is the safe direction:
 * text we drop is text it would never have shown.
 */
export function stripComments(html: string): string {
  const parts: string[] = [];
  let kept = 0;
  let from = 0;
  for (;;) {
    const i = html.indexOf('<!--', from);
    if (i === -1) break;
    parts.push(html.slice(kept, i));
    const j = html.indexOf('-->', i + 2);
    if (j === -1) {
      kept = html.length;
      break;
    }
    kept = j + 3;
    from = kept;
  }
  parts.push(html.slice(kept));
  return parts.join('');
}

/**
 * Split sanitized HTML on its `<a …>…</a>` blocks: even indices are text
 * (which may still hold other tags), odd indices are whole anchors. The shape
 * `String.split` with a capturing group produced. An unclosed `<a>` stays in
 * the text half, as it did under the regex.
 */
export function splitAnchors(html: string): string[] {
  const out: string[] = [];
  let kept = 0;
  for (const b of findBlocks(html, 'a')) {
    out.push(html.slice(kept, b.start), html.slice(b.start, b.end));
    kept = b.end;
  }
  out.push(html.slice(kept));
  return out;
}

/**
 * Turn every `<` that has no `>` anywhere after it into `&lt;`.
 *
 * The sanitizer keeps two greedy `[^>]*` regexes after this (the allowlist tag
 * pass and `mapNotesText`'s tag split), and each is linear ONLY when every `<`
 * is followed by a `>` somewhere: then a `[^>]*` run always terminates at the
 * next `>` and the match consumes what it scanned. A tail of `<<<<` with no
 * `>` is the input that made each start re-scan to the end. Only the tail
 * after the LAST `>` can hold such a `<`, so that is all this touches;
 * everything before it is unchanged. Idempotent, and the browser would not have
 * rendered those characters as a tag anyway.
 */
export function escapeDanglingLt(html: string): string {
  const k = html.lastIndexOf('>');
  const tail = html.slice(k + 1);
  if (!tail.includes('<')) return html;
  return html.slice(0, k + 1) + tail.replace(/</g, '&lt;');
}

/**
 * The channel header: everything before the first <item>, with any
 * <podcast:liveItem> blocks removed.
 *
 * `/<item\b/` does not match `<podcast:liveItem>` (the `<` is followed by
 * `podcast:`), so a live item published in the channel header — where the spec
 * puts it, and where publishers actually put it — lands INSIDE this slice
 * along with its own <podcast:value>, <podcast:funding> and <title>. Reading
 * channel fields off that gives the live item's value block as the SHOW's,
 * which is a money-path answer, not a cosmetic one. Same trap for
 * <podcast:txt>: it would make one broadcast's guest the show's npub forever.
 *
 * The first-item search is a single `search` with no `[^>]*` body, so it is
 * linear as it stands. It is deliberately looser than `findBlocks` (it accepts
 * `<item-x` as the first item where the scanner would not): the cost of that
 * disagreement is a SHORTER channel slice, which is the fail-closed direction.
 */
export function channelSlice(xml: string): string {
  const firstItem = xml.search(/<item\b/i);
  return stripBlocks(firstItem === -1 ? xml : xml.slice(0, firstItem), ['podcast:liveItem']);
}

/**
 * `channelSlice` for the trust rule, where a wrong boundary names a wrong KEY. The
 * first item and the live items are found on the masked text (`maskInert`), so a
 * `</podcast:liveItem>` written inside a live item's CDATA or a comment does not end
 * it and put the rest of its text in the channel. A live item that never closes takes
 * the rest with it: the trust rule fails closed.
 */
function trustHead(xml: string): string {
  const firstItem = maskInert(xml).search(/<item\b/i);
  const head = firstItem === -1 ? xml : xml.slice(0, firstItem);
  const parts: string[] = [];
  let kept = 0;
  for (const b of findBlocks(head, LIVE_ITEM_TAG)) {
    parts.push(head.slice(kept, b.start));
    kept = b.end;
  }
  const unclosed = maskInert(head).slice(kept).search(/<podcast:liveItem\b/i);
  parts.push(unclosed === -1 ? head.slice(kept) : head.slice(kept, kept + unclosed));
  return parts.join('');
}

/** How many keys one feed may name for the trust rule. Far above any real feed. */
const MAX_TRUST_KEYS = 16;

/**
 * What the kind 32333 trust rule reads off a playlist feed (PC20-Nostr
 * `pc20-playlists.md`, "Trust"; `pointerTrust` in lib/playlist-pointer.ts): the
 * keys the CHANNEL names in `<podcast:txt purpose="npub|nostr">` (hex,
 * checksum-validated), the channel's `<podcast:guid>` and its `<podcast:medium>`.
 * Null when the body is not an RSS document.
 *
 * Channel level only (`trustHead`): a `<podcast:txt>` inside an `<item>` or a
 * `<podcast:liveItem>` names one episode's guest, and `<podcast:person npub>`
 * names a participant, never the feed. `parseFeedNpubs` reads both of those
 * places, so it is the WRONG reader here: a playlist that features an artist
 * would answer for the artist's key. Every value is answered as the feed
 * spells it; the caller compares the GUID in any case and the medium exactly.
 */
export function playlistFeedFacts(xml: string): { keys: string[]; guid: string | null; medium: string | null } | null {
  if (!/<rss[\s>]/.test(xml)) return null;
  const head = trustHead(xml);
  const keys: string[] = [];
  for (const n of txtNpubs(head)) {
    if (keys.includes(n.pubkey)) continue;
    keys.push(n.pubkey);
    if (keys.length >= MAX_TRUST_KEYS) break;
  }
  return {
    keys,
    guid: extractText(head, 'podcast:guid')?.trim() || null,
    medium: extractText(head, 'podcast:medium')?.trim() || null,
  };
}

/** Cap on how many npubs one feed level contributes. */
const MAX_FEED_NPUBS = 4;

/**
 * `purpose` values that mean "this is our Nostr identity".
 *
 * There is no registered vocabulary for <podcast:txt purpose> — the spec leaves
 * it free-form — so hosts picked their own spelling and both are in the wild.
 * **Podhome writes `purpose="npub"`**, which is what the Chad and Reeds feed
 * publishes; `nostr` is the other spelling. Filtering on only one of them looks
 * identical to a feed with no tag at all, which is exactly how this shipped and
 * why the first live boost tagged nobody.
 *
 * Widening this list is safe ONLY because the value is still checksum-validated
 * below: the allowlist decides which tags we *look* at, nip19.decode decides
 * what we accept. Don't collapse it into "any purpose whose value happens to
 * decode" — a verification token that parses as bech32 is not an identity
 * claim. Add a third spelling here when one is observed, with the host named.
 */
const NOSTR_TXT_PURPOSES = new Set(['nostr', 'npub']);

/**
 * Parse <podcast:txt purpose="nostr|npub">npub1…</podcast:txt> into validated
 * npubs. Same paired-or-self-closing shape as parseFunding, which is the tag
 * this most resembles: attributes plus a text node.
 *
 * Three things this must keep doing:
 *
 *  - **Filter on `purpose`, against NOSTR_TXT_PURPOSES.** <podcast:txt> is a
 *    general-purpose container — the same feed routinely carries `verify`,
 *    `applepodcastsverify` and free-text entries. Accepting an unqualified
 *    <podcast:txt> would p-tag whatever a domain-verification token happens to
 *    be. Hosts disagree on the spelling, hence a set rather than one string.
 *  - **Validate, don't shape-check.** The text is arbitrary publisher input and
 *    ends up in a *signed* event's tags, so it goes through nip19.decode (which
 *    throws — hence the try/catch) rather than a bech32 regex. That rejects a
 *    truncated or mistyped npub instead of emitting a `p` tag pointing at
 *    nobody, and yields the hex the tag needs so the browser never re-decodes.
 *    nprofile/note/nevent are rejected too: only an npub names a person here.
 *  - **Cap the list.** Length is publisher-chosen and every entry becomes a tag
 *    on an event the site may sign; the site-sign route caps tags for the same
 *    reason. Four is far above any real feed.
 */
function decodeNpub(raw: string): FeedNpub | null {
  const npub = raw.trim().replace(/^nostr:/i, '');
  if (!npub) return null;
  try {
    const decoded = nip19.decode(npub);
    if (decoded.type !== 'npub') return null;
    return { npub, pubkey: decoded.data as string };
  } catch {
    // Not a decodable npub — a typo'd or truncated value is dropped, not tagged.
    return null;
  }
}

function txtNpubs(xml: string): FeedNpub[] {
  const out: FeedNpub[] = [];
  for (const hit of findBlocks(xml, 'podcast:txt')) {
    const purpose = readAttr(hit.attrs, 'purpose')?.toLowerCase();
    if (!purpose || !NOSTR_TXT_PURPOSES.has(purpose)) continue;
    // A self-closing tag carries no text node, so it names nobody.
    if (hit.selfClosing) continue;
    const n = decodeNpub(decodeXmlText(hit.inner));
    if (n) out.push(n);
  }
  return out;
}

/**
 * `<podcast:person npub="npub1…">Name</podcast:person>` — the OTHER place a
 * feed names a real person's key, and the only one that scales past a single
 * identity: <podcast:txt> is one claim for the whole feed level, while
 * <podcast:person> is per-person and legal per-<item>, so it's where a guest,
 * a featured artist or a second co-host gets named.
 *
 * Not in the spec's attribute list (which is href/img/role/group) but written
 * in the wild — MSP 2.0 emits it on music feeds, alongside a matching
 * <podcast:txt>. That overlap is why this is worth having and also why it's
 * cheap: dedupe by pubkey means a feed carrying the same key in both places
 * still produces exactly one `p` tag.
 */
function personNpubs(xml: string): FeedNpub[] {
  const out: FeedNpub[] = [];
  // Open tags only: the npub is an attribute, and the text node is the name.
  for (const hit of findTags(xml, 'podcast:person')) {
    const raw = readAttr(hit.attrs, 'npub');
    if (!raw) continue;
    const n = decodeNpub(raw);
    if (n) out.push(n);
  }
  return out;
}

/**
 * The pubkeys (hex) a playlist feed names as its MAKER: `<podcast:txt
 * purpose="npub|nostr">` only, never `<podcast:person>`.
 *
 * `/playlists` lists a curated feed that names the signed-in key under "Your
 * music playlists" (Chad, 2026-12-14: the Nate Johnivan playlist, made by a
 * script in chadf-musicl-playlists, is his). The txt tag is the feed's claim
 * about ITSELF, and BMB's own playlist feeds write it for their maker
 * (`lib/community/feed-doc.ts`). A `<podcast:person>` names a participant (an
 * artist, a guest), and a playlist that FEATURES somebody is not theirs.
 */
export function parseFeedMakers(xml: string): string[] | undefined {
  const out: string[] = [];
  for (const n of txtNpubs(xml)) {
    if (out.includes(n.pubkey)) continue;
    out.push(n.pubkey);
    if (out.length >= MAX_FEED_NPUBS) break;
  }
  return out.length ? out : undefined;
}

/**
 * Every Nostr identity this slice of feed declares, from both conventions,
 * deduped by pubkey and capped.
 *
 * <podcast:txt> comes first because it's the feed's claim about *itself*; a
 * <podcast:person> npub is a claim about a participant, which is the better
 * match only when it's someone the txt tag doesn't already name. Order matters
 * because the cap truncates.
 */
export function parseFeedNpubs(xml: string): FeedNpub[] | undefined {
  const out: FeedNpub[] = [];
  const seen = new Set<string>();
  for (const n of [...txtNpubs(xml), ...personNpubs(xml)]) {
    if (seen.has(n.pubkey)) continue;
    seen.add(n.pubkey);
    out.push(n);
    if (out.length >= MAX_FEED_NPUBS) break;
  }
  return out.length ? out : undefined;
}

/**
 * One `<podcast:remoteItem>` of a `musicL` playlist — a track that lives in
 * somebody else's album feed.
 *
 * Structurally identical to `EpisodeRef` in lib/pi-batch.ts, and deliberately
 * re-declared rather than imported: this module must keep loading under
 * `node --experimental-strip-types`, and pi-batch.ts pulls in lib/pi.ts.
 */
export interface PlaylistItemRef {
  feedGuid: string;
  itemGuid: string;
  /**
   * The `<podcast:txt purpose="episode">` heading this track sat under, if the
   * playlist published one. Free text written by the feed — a caption, never an
   * identifier, and never a key.
   */
  episode?: string;
  /**
   * The `<podcast:txt purpose="playcount">` marker this track sat under, as a
   * number of plays. The Greatest Hits playlist is "organized by play count":
   * it writes `24 plays` above the run of tracks played 24 times, then
   * `21 plays`, and so on down to `2 plays`. A NUMBER, not the marker's text:
   * the row prints it, so free text is never carried, and a marker with no
   * leading integer stamps nothing. Independent of `episode` — one marker kind
   * never clears the other.
   */
  plays?: number;
}

/**
 * Cap on an episode caption, which is feed-supplied text rendered as a heading.
 * Real ones are like "Homegrown Hits - Episode 147"; this only stops a
 * pathological feed pushing a novel into the list.
 */
const MAX_PLAYLIST_EPISODE_LEN = 200;

/**
 * The number a `<podcast:txt purpose="playcount">` marker carries, or undefined.
 *
 * The live marker is `24 plays`; a bare `24` is accepted too. Only a LEADING
 * run of digits counts, so `plays: 24` is not read as 24 and `0 plays` is not
 * a count — a track on a most-played list with zero plays is a data error, and
 * printing it would state the error as a fact. Nine digits is far above any
 * real count and keeps the number a safe integer.
 */
function parsePlayCount(text: string): number | undefined {
  const m = /^(\d{1,9})(?!\d)/.exec(text);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n > 0 ? n : undefined;
}

/**
 * A `<podcast:podroll>` block, whose remoteItems are NOT playlist tracks.
 *
 * `parsePodroll` scopes itself *into* this block, so the two parsers don't
 * collide from that direction — but a channel-wide scan reads the host's
 * recommended shows as songs, and there is nothing on the entry itself to tell
 * them apart. The nesting is the only signal, so it has to be honoured here.
 */
const PODROLL_BLOCK_TAG = 'podcast:podroll';

/**
 * Ceiling on how many tracks one playlist contributes.
 *
 * The list is feed-supplied and `safeFetch` accepts 8 MB, which is roughly
 * 88,000 entries — so without a cap one document decides how much this process
 * allocates and how many pages a client can ask for. The live HGH playlist is
 * 1217; 5000 is far above any real one. The caller REPORTS what was dropped
 * rather than truncating in silence, for the reason lib/musicl-resolver.ts
 * gives about its own cap: silent truncation reads as "we listed everything".
 */
export const MAX_PLAYLIST_REFS = 5000;

/**
 * The cover of a feed's NEWEST track (by `<pubDate>`, never by document order),
 * for a feed that names no cover of its own. Crem Road's feeds carry no channel
 * `<itunes:image>` or `<image><url>` at all, only one per track, so Podcast Index
 * holds no image and `/demu` drew a letter (Chad, 2026-11-16). A track without a
 * cover is skipped; only an http(s) URL counts — `javascript:` and `data:` are not
 * covers. With no dates at all, the first track with a cover. `undefined` when no
 * track has one. Through `findBlocks`/`readAttr`, like every parser here.
 */
export function newestItemImage(xml: string): string | undefined {
  let best: { at: number; url: string } | undefined;
  for (const item of findBlocks(xml, 'item')) {
    const tag = firstTag(item.inner, 'itunes:image');
    const href = tag ? readAttr(tag.attrs, 'href')?.trim() : undefined;
    if (!href || !/^https?:\/\//i.test(href)) continue;
    const date = firstBlock(item.inner, 'pubDate');
    const parsed = date ? Date.parse(decodeXmlText(date.inner).trim()) : NaN;
    const at = Number.isFinite(parsed) ? parsed : -Infinity;
    if (!best || at > best.at) best = { at, url: href };
  }
  return best?.url;
}

/**
 * True when a feed carries any `<podcast:value>` block — on the channel OR on an
 * item. Podcast Index's value data is channel-level only, so it calls an
 * item-level-only feed valueless: MOOKY (Podhome) pays two recipients from its
 * track while PI says none (2026-11-16). `/demu` asks this before it stamps a row
 * NO VALUE BLOCK.
 */
export function feedHasValueTag(xml: string): boolean {
  // `firstTag` matches the NAME exactly, so `<podcast:valueRecipient>` and
  // `<podcast:valueTimeSplit>` are not a value block (check:demu pins both).
  return firstTag(xml, 'podcast:value') !== undefined;
}

/**
 * Per-guid length caps, mirroring app/api/episode-by-guid/batch/route.ts.
 * A feed guid is a UUID; an item guid is any globally-unique string and real
 * feeds use permalink URLs, so the two limits differ by a lot.
 */
const MAX_FEED_GUID_LEN = 120;
const MAX_ITEM_GUID_LEN = 2048;

/**
 * The tracks of a `<podcast:medium>musicL</podcast:medium>` playlist.
 *
 * A playlist feed publishes NO `<item>` elements at all: its contents are
 * channel-level `<podcast:remoteItem feedGuid=… itemGuid=…/>` entries, each
 * naming one track in another artist's album feed. So this is the whole
 * document as far as the reader is concerned, which is why three properties
 * below are correctness rules rather than tidiness.
 *
 * **Pass `channelSlice(xml)`, never raw XML.** A `<podcast:liveItem>` carries
 * its own `<podcast:remoteItem>` — the "now playing" pointer a live show
 * rewrites per track (see `Episode.liveRemoteItem`) — and reading that as a
 * playlist entry puts one broadcast's current song into the track list of an
 * unrelated feed. `channelSlice` already strips those blocks; `<podcast:podroll>`
 * it does not, so that is stripped here.
 *
 * **Order is the data.** A playlist's running order is the order the entries
 * are written in, and nothing on an entry restates it — unlike an album, whose
 * tracks carry `<podcast:episode>` numbers. Dedupe therefore keeps the FIRST
 * occurrence and the array is never sorted. (The live HGH playlist writes 1770
 * entries of which 1217 are distinct: a song replayed on a later show is listed
 * again, and rendering it twice is a duplicate row a listener has no way to
 * explain.)
 *
 * **Both guids are required.** PI's /episodes/byguid needs `podcastguid` to
 * disambiguate, so an entry with only one half is not a lookup key and is
 * dropped rather than half-resolved.
 *
 * Attributes go through `readAttr` for the reason its own comment gives: a feed
 * writing `x-feedGuid="…"` ahead of the real attribute steers a `\b`-anchored
 * reader to a different feed entirely, and every other Podcasting 2.0 client
 * would read the same document correctly. Pinned by `npm run check:playlist`.
 */
/**
 * The show a playlist was built FROM — `<podcast:txt purpose="source-feed">`.
 *
 * Every playlist in the collection carries one, at channel level, naming the
 * podcast whose episodes the tracks were played on. It is the missing half of
 * the `purpose="episode"` markers `parsePlaylistRemoteItems` reads: those give
 * a bare episode title like "Saddle Up", which on screen reads as a random
 * word until something says which show it is an episode of.
 *
 * **Pass `channelSlice(xml)`, never raw XML**, for the same reason that parser
 * does — a `<podcast:liveItem>` carries its own tags and must not contribute.
 * The `purpose` is READ rather than assumed: other feeds put verification
 * tokens and npubs under an unqualified `<podcast:txt>`, so matching the tag
 * alone would return somebody's Twitter handle as a feed URL.
 *
 * Returns the first one, or undefined. Never throws — a playlist without a
 * marker is ordinary. (The Greatest Hits list's marker names the GitHub repo
 * rather than a feed, so `getFeedTitle` answers null for it and no heading
 * renders — it publishes `purpose="playcount"` markers instead, see
 * `parsePlaylistRemoteItems`.)
 */
export function parsePlaylistSourceFeed(channelXml: string): string | undefined {
  for (const hit of findBlocks(channelXml, 'podcast:txt')) {
    if (hit.selfClosing) continue;
    // Through `readAttr`, never a local regex — `-` is a non-word character, so
    // a `\b`-anchored test for `purpose` matches inside `x-purpose` and a decoy
    // attribute ahead of the real one would steer this. Same rule the ref
    // parser above follows.
    if (readAttr(hit.attrs, 'purpose')?.toLowerCase() !== 'source-feed') continue;
    const raw = hit.inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    const url = decodeXmlText(raw).trim();
    // It is going to be FETCHED, so the shape is checked here rather than at
    // the call site: a non-http string is not worth carrying, and the length
    // cap matches every other feed-supplied URL in this module. `safeFetch`
    // still re-validates it — this is a cheap reject, not the security guard.
    if (/^https?:\/\//i.test(url) && url.length <= 2048) return url;
  }
  return undefined;
}

export function parsePlaylistRemoteItems(channelXml: string): PlaylistItemRef[] {
  const scoped = stripBlocks(channelXml, [PODROLL_BLOCK_TAG]);
  const out: PlaylistItemRef[] = [];
  const seen = new Set<string>();
  // Both tag types, merged into DOCUMENT ORDER, so the caption and the items it
  // captions are read in sequence. Two scans that were not merged could not
  // associate them: a marker's only claim on a track is that it appears above
  // it. A remoteItem that sits INSIDE a txt block belongs to the caption, not
  // the list — the one-pass regex this replaces consumed the whole block and
  // never saw it, and that is kept.
  const txts = findBlocks(scoped, 'podcast:txt');
  const items = findTags(scoped, 'podcast:remoteItem');
  type Entry = { at: number; txt?: BlockHit; item?: TagHit };
  const merged: Entry[] = [];
  let ti = 0;
  let ii = 0;
  while (ti < txts.length || ii < items.length) {
    const t = txts[ti];
    const it = items[ii];
    if (t && (!it || t.start <= it.start)) {
      merged.push({ at: t.start, txt: t });
      ti++;
      // Skip every remoteItem the block encloses.
      while (ii < items.length && items[ii]!.start < t.end) ii++;
    } else if (it) {
      merged.push({ at: it.start, item: it });
      ii++;
    }
  }
  let episode: string | undefined;
  let plays: number | undefined;
  for (const entry of merged) {
    if (entry.txt) {
      // `<podcast:txt>` is a general container — the same feeds carry
      // `purpose="source-feed"`, and others carry platform verification tokens
      // and npubs (see NOSTR_TXT_PURPOSES). An unqualified one is not a caption,
      // so the purpose is READ, through `readAttr` like every other attribute.
      const purpose = readAttr(entry.txt.attrs, 'purpose')?.toLowerCase();
      if (purpose !== 'episode' && purpose !== 'playcount') continue;
      const raw = entry.txt.inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
      const text = decodeXmlText(raw).trim();
      if (purpose === 'playcount') {
        // Two INDEPENDENT states: a play-count marker never clears an episode
        // caption and an episode marker never clears a count. A marker that
        // carries no number clears the count, for the same reason an empty
        // caption clears the group — carrying the previous run's number onto
        // this one would state a count the curator did not write.
        plays = parsePlayCount(text);
        continue;
      }
      const label = text.slice(0, MAX_PLAYLIST_EPISODE_LEN);
      // An EMPTY caption clears the group rather than captioning the rest of the
      // playlist with a blank heading.
      episode = label || undefined;
      continue;
    }
    const attrs = entry.item!.attrs;
    // DECODED, because the pair is a lookup key and every system it is looked
    // up in holds the parsed value. An item guid that is a URL carries a query
    // string, which a correct writer escapes — MMO writes
    // `<guid>https://mmo.show/?post_type=podcast&amp;p=5224</guid>` — so the
    // raw attribute asked Podcast Index for `&amp;p=5224`, which no feed
    // publishes, and the row rendered as "not in Podcast Index" over an
    // episode PI holds.
    const rawFeedGuid = readAttr(attrs, 'feedGuid');
    const rawItemGuid = readAttr(attrs, 'itemGuid');
    const feedGuid = rawFeedGuid && decodeXmlEntities(rawFeedGuid);
    const itemGuid = rawItemGuid && decodeXmlEntities(rawItemGuid);
    if (!feedGuid || !itemGuid) continue;
    if (feedGuid.length > MAX_FEED_GUID_LEN || itemGuid.length > MAX_ITEM_GUID_LEN) continue;
    const key = `${feedGuid}:${itemGuid}`;
    // First occurrence wins, so a track replayed on a later show keeps the
    // caption of the FIRST (newest) episode it appeared under — which is where
    // the reader will look for it.
    if (seen.has(key)) continue;
    seen.add(key);
    const ref: PlaylistItemRef = { feedGuid, itemGuid };
    if (episode) ref.episode = episode;
    if (plays) ref.plays = plays;
    out.push(ref);
    if (out.length >= MAX_PLAYLIST_REFS) break;
  }
  return out;
}

/**
 * What a `medium=publisher` feed publishes: the `medium` its channel-level
 * `<podcast:remoteItem>`s name, lower-cased, deduplicated, in wire order.
 *
 * The search box uses it to put a publisher under the choice it is FOR (Chad,
 * 2026-11-16: "pubfeeds should show up for whatever they are for") — Longy's
 * lists 24 `music` albums, so it belongs under MUSIC, and ChadF's playlist
 * publisher lists 14 `musicL` playlists, so it belongs under PLAYLISTS. Podcast
 * Index keeps none of this, so the feed itself is the only source.
 *
 * Takes the WHOLE document and scopes itself, because both exclusions are a
 * reason to read the wrong answer and neither shows on the entry:
 * `channelSlice` drops a `<podcast:liveItem>` and its current song, and the
 * podroll strip drops the host's recommended shows. A caller cannot forget a
 * guard that is inside the function.
 *
 * The attribute is read through `readAttr`, so an `x-medium` decoy does not
 * count. A value that is not a plain word is dropped rather than carried, and
 * the walk is capped like the playlist one, because the list is feed-supplied.
 * An entry with no `medium` says nothing and adds nothing: The Doerfels'
 * publisher names 19 of its 23 children (and 7 podroll entries none), and the
 * 19 are the answer.
 */
export function parsePublisherMediums(xml: string): string[] {
  const scoped = stripBlocks(channelSlice(xml), [PODROLL_BLOCK_TAG]);
  const out: string[] = [];
  for (const { attrs } of findTags(scoped, 'podcast:remoteItem', { max: MAX_PLAYLIST_REFS })) {
    const medium = readAttr(attrs, 'medium')?.trim().toLowerCase();
    if (!medium || !/^[a-z]{1,24}$/.test(medium) || out.includes(medium)) continue;
    out.push(medium);
  }
  return out;
}

/**
 * What a publisher feed says about ITSELF: the artist's name and picture, for
 * Music › Following (`/api/publisher`).
 *
 * Both are read from the channel header only (`channelSlice`), so an `<item>`'s
 * or a live item's own title and art never stand for the artist. The title is
 * read with the `<image>` block taken out: RSS puts a `<title>` inside
 * `<image>` too, and a feed that writes the image first would answer with the
 * picture's caption. `<itunes:image href>` first, because music hosts publish
 * the square artist picture there; then `<image><url>`.
 *
 * The picture comes back as the feed wrote it: the caller makes it an http(s)
 * address (`httpUrl`, which this import-free module cannot reach).
 */
export function parseChannelFace(xml: string): { title?: string; image?: string } {
  const head = stripBlocks(channelSlice(xml), [PODROLL_BLOCK_TAG]);
  const out: { title?: string; image?: string } = {};
  const title = extractText(stripBlocks(head, ['image']), 'title')?.trim();
  if (title) out.title = title.slice(0, 300);
  const tag = firstTag(head, 'itunes:image');
  const raw = tag ? readAttr(tag.attrs, 'href')?.trim() : undefined;
  const href = raw && decodeXmlEntities(raw);
  const block = firstBlock(head, 'image');
  const url = block && !block.selfClosing ? extractText(block.inner, 'url')?.trim() : undefined;
  const image = href || url;
  if (image) out.image = image;
  return out;
}

// ── OPML: the subscription list another podcast app exported ───────────────

/** One `<outline xmlUrl=…>` from an OPML file — decoded, NOT yet validated. */
export interface OpmlOutline {
  /** The feed address exactly as the file wrote it, entities decoded. */
  xmlUrl: string;
  /** `title`, else `text`, else `''`. Display only — never a lookup key. */
  title: string;
}

/**
 * Every feed an OPML document lists, in document order, or `null` when the
 * text has no `<opml>` root at all.
 *
 * The two answers are different on screen: "this is not an OPML file" sends
 * somebody back to their old app's export menu, while "this file lists no
 * feeds" is a real (if useless) export. Folding the first into an empty list
 * would tell a user who picked the wrong file that their library is empty.
 *
 * **A feed is an outline with an `xmlUrl`, at ANY depth, and nothing else.**
 * Apps nest feeds inside folder outlines (`<outline text="feeds">`), and
 * Overcast's full export nests EPISODE outlines inside each feed — those carry
 * `url`/`overcastUrl` and no `xmlUrl`, so the attribute test is what keeps a
 * thousand episodes from reading as a thousand shows. `findTags` returns every
 * open tag regardless of nesting, which is exactly that walk.
 *
 * Comments are removed first, so an outline an editor commented out stays out.
 * `readAttr` is case-insensitive and whitespace-anchored, so `xmlurl=` (some
 * exporters lowercase it) reads and a decoy `x-xmlUrl=` does not. The value is
 * entity-decoded because it is a LOOKUP KEY: a correct writer escapes a query
 * string's `&` as `&amp;`, and Podcast Index holds the decoded address.
 */
export function parseOpml(xml: string): OpmlOutline[] | null {
  const doc = stripComments(xml);
  if (!firstTag(doc, 'opml')) return null;
  const out: OpmlOutline[] = [];
  for (const tag of findTags(doc, 'outline')) {
    const raw = readAttr(tag.attrs, 'xmlUrl');
    if (raw === undefined) continue;
    const xmlUrl = decodeXmlEntities(raw).trim();
    if (!xmlUrl) continue;
    // `||`, not `??`: an exporter that writes `title=""` beside a real `text`
    // means "no separate title", and the empty string would win under `??`.
    const name = readAttr(tag.attrs, 'title') || readAttr(tag.attrs, 'text') || '';
    out.push({ xmlUrl, title: decodeXmlEntities(name).replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** An album feed's pointer to its artist's PUBLISHER feed. */
export interface PublisherRef {
  feedGuid: string;
  feedUrl: string;
}

const FEED_GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `PLAYLIST_MAKER_REL` in lib/community/feed-doc.ts, which this module cannot
 *  import (that one is server-only). `check:newmusic` asserts the two agree. */
const NOT_THE_ARTIST_REL = 'curator';

/**
 * The artist (publisher) feed an album's channel names, or undefined.
 *
 * **TWO FORMS ARE ON THE WIRE, and a reader of one misses every feed of the
 * other.** The Podcasting 2.0 spec wraps it — `<podcast:publisher>` around a
 * `<podcast:remoteItem medium="publisher" …>` — and Fountain and MSP write
 * that. **Wavlake writes the remoteItem BARE in the channel**, with
 * `medium="publisher"` and no wrapper (measured 2026-11-15 on Tinderbox, Nate
 * Johnivan, and on albums by Joe Martin and Ben Reneer). A survey that looked
 * for the wrapper alone reported "0 of 57 Wavlake albums name an artist"; every
 * one did. StableKraft reads both (`parsePublisherFeedFromXML`).
 *
 * **The bare form is read only OUTSIDE the blocks that hold remote items for
 * another reason.** A `<podcast:podroll>` may recommend an artist with
 * `medium="publisher"`, and a channel `<podcast:value>` may carry
 * `<podcast:valueTimeSplit>`s; reading either as "this album's artist" puts a
 * stranger's ♡ on the album page.
 *
 * Both attributes are required and checked: `feedGuid` is what a favorite
 * would write, so it must be guid-shaped, and `feedUrl` must be http(s). The
 * caller still has to establish that Podcast Index can RESOLVE the guid before
 * it offers a favorite — see `previewPodcastFromChannel` in lib/pi.ts.
 *
 * **A `rel="curator"` link is NOT the artist.** A community playlist names its
 * MAKER's publisher feed with that role (`PLAYLIST_MAKER_REL`,
 * lib/community/feed-doc.ts, #586), and a playlist maker is not an artist (the
 * owner's choice, 2026-11-17). The album page offers ♡ ARTIST on an album only,
 * so this is the second guard, in the reader every caller goes through.
 */
export function parsePublisherRef(channelXml: string): PublisherRef | undefined {
  const take = (attrs: string, needMedium: boolean): PublisherRef | undefined => {
    const medium = readAttr(attrs, 'medium');
    if (medium !== undefined ? asciiLower(medium.trim()) !== 'publisher' : needMedium) return undefined;
    if (asciiLower(readAttr(attrs, 'rel')?.trim() ?? '') === NOT_THE_ARTIST_REL) return undefined;
    const feedGuid = readAttr(attrs, 'feedGuid')?.trim();
    const feedUrl = readAttr(attrs, 'feedUrl')?.trim();
    if (!feedGuid || !FEED_GUID_RE.test(feedGuid)) return undefined;
    if (!feedUrl || !/^https?:\/\/[^\s]+$/i.test(feedUrl)) return undefined;
    return { feedGuid, feedUrl };
  };
  // The spec's form. Inside the wrapper a missing `medium` still means the
  // publisher: that is what the wrapper says.
  const wrapper = firstBlock(channelXml, 'podcast:publisher');
  if (wrapper && !wrapper.selfClosing) {
    for (const { attrs } of findTags(wrapper.inner, 'podcast:remoteItem', { max: 8 })) {
      const ref = take(attrs, false);
      if (ref) return ref;
    }
  }
  // Wavlake's bare form: `medium="publisher"` is the only thing saying so.
  const bare = stripBlocks(channelXml, ['podcast:publisher', 'podcast:podroll', 'podcast:value']);
  for (const { attrs } of findTags(bare, 'podcast:remoteItem', { max: 64 })) {
    const ref = take(attrs, true);
    if (ref) return ref;
  }
  return undefined;
}
