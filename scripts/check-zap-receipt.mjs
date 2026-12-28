// Pins `zapRequestTags` (lib/nostr/zap-request.ts) — the kind:9734 tag list the
// recipient's server mirrors onto a receipt — and the SUMMARY RECEIPT: the one
// kind:9735 a boost note quotes, which the site signs for the sats that settled
// (`validateSummaryRequest`, `summaryReceiptTemplate`, the oracle and the note).
//
// WHAT BREAKS IF THIS IS WRONG. The summary receipt is quoted by a kind:1 that
// no client can edit afterwards, and the site's key signs it. A loose oracle
// makes the site attest a payment from someone else's key, or sign whatever tags
// a caller sent; a note that quotes anything else publishes a stranger's claim
// under the user's key.
//
// It used to pin `zapReceiptAccepts` too — which PROVIDER receipt a boost note
// could quote for a zap leg. No boost payment is a zap since 2026-09-25 (#444),
// so nothing waited for a provider receipt any more, and the matcher went with
// the waiter.
//
// FIXTURE PROVENANCE. BOTH RECEIPTS ARE REAL, CAPTURED WHOLE.
//
// Two kind:9735 events published by Fountain's zapper, fetched verbatim off
// public relays on 2026-09-16 and embedded below as `RECEIPT_1` / `RECEIPT_2`:
//
//   RECEIPT_1  aeacff06…477b  from relay.damus.io — quoted by the Fountain boost
//              note 4d97826b…22a9 ("IRC++ 2", 100 sats, on Chad and Reeds
//              Podcast, feed guid 7c6f7875-…, the check:vts fixture feed).
//   RECEIPT_2  881b07bc…4567  from relay.fountain.fm — quoted by the Fountain
//              boost note 57b63ba5…d942 ("Tangerine Dream", 123 sats), from a
//              DIFFERENT sender, and signed by the SAME zapper.
//
// Both carry `P` (the sender), `preimage`, and the
// NIP-73 `i`/`k` pairs mirrored off the request; neither carries an `amount`
// tag — asserted at load, so that stays an observation and not a memory.
// The embedded kind:9734 of each is the real
// zap request, and `zapRequestTags` is checked by rebuilding those two tag
// lists from the identifiers they carry.
//
// One key is constructed, `STRANGER` (an unrelated pubkey), and only ever as a
// NEGATIVE. Nothing positive here is invented.
import {
  zapRequestTags, nip73Tags, validateSummaryRequest, summaryReceiptTemplate,
  summaryRequestTemplateFromSpec, signedZapRequest, SUMMARY_MAX_MSAT,
  zapConfirmed,
  zapSignerFromPayDocument,
  zapSender, offersZap,
} from '../lib/nostr/zap-request.ts';
import { encodeLnurl, decodeLnurl } from '../lib/v4v/lnurl-bech32.ts';
import { bech32 } from '@scure/base';
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import './no-public-relays.mjs';
import { importFreeProblems } from './import-free.mjs';
import { zapSenderForms } from './zap-sender-forms.mjs';
import { readFileSync } from 'node:fs';

let failures = 0;
const fail = (m) => { console.error('  ✗ ' + m); failures++; };
const ok = (m) => console.log('  ok    ' + m);

// ── The two real receipts ─────────────────────────────────────────────────
// Verbatim. Do not edit a field here to make a check pass — if one fails, the
// code is wrong, not the wire.
const RECEIPT_1 = {
  "content": "",
  "created_at": 1789340695,
  "id": "aeacff064116be8628a88a1d801e5e072a16c2a4c29ee1177cf673890d31477b",
  "kind": 9735,
  "pubkey": "b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5",
  "sig": "522fe9391c6c27a2c12cfced67d9dfbfb100a1aa8f1979b3889cc567753bf3ff48d9658ecdf9409e49d0f4b9707aea43a3f485e7005e9efb9a9fab072f627120",
  "tags": [
    [
      "p",
      "b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5"
    ],
    [
      "P",
      "f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788"
    ],
    [
      "description",
      "{\"id\":\"29e8d034cc81d02af1aa8edd11125586cf875026fef19605ea8950f05f32cee9\",\"pubkey\":\"f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788\",\"created_at\":1789340694,\"kind\":9734,\"content\":\"\",\"tags\":[[\"relays\",\"wss://relay.fountain.fm\",\"wss://relay.primal.net\"],[\"amount\",\"100000\"],[\"p\",\"b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5\"],[\"k\",\"podcast:item:guid\"],[\"i\",\"podcast:item:guid:4a8c16bf-2662-4263-9cb7-14d910f2e3e2\",\"https://fountain.fm/episode/G8YZMq5ImH5H98L3BMuy\"],[\"k\",\"podcast:guid\"],[\"i\",\"podcast:guid:7c6f7875-2b73-491e-b32c-e2c8d6e91d53\",\"https://fountain.fm/show/IFLdE3GAAG8B4knvF48F\"]],\"sig\":\"4e9e448ca47d90b7c56af1c72441f6e08f882d6e730e813d41a2c284bdc80a6bb34b275bd7a03a1b8983bfaf525f9f8d8cbe40833dcac0b1441f49d664a4a76e\"}"
    ],
    [
      "bolt11",
      "lnbc1u1p42wtqkpp5u0zttgcmxhq0qgtzn5lgpu8czwpj8nlh723uj26cdjg8p5f403lqdql2p85gs6p2d297kjp2p05jnjkfay5x3gcqzysxqzpusp5zrtq0ck5kefy3kzlqz22c3sun894sdcn5dhmh3f02gvwmjvea3zq9qxpqysgq4wqcgmxut60c20ejrf3ghycj8cjjuqq50xd66j7a4gun2zrvn48re8su2v4t38ym54dqjye8je9trr20ss3g8ncck9kkzw68t36qufcp088xrq"
    ],
    [
      "preimage",
      "cb78cd7ba97900385abd9d17768140e53290c562d8e534addcf5a59157d1f014"
    ],
    [
      "i",
      "podcast:item:guid:4a8c16bf-2662-4263-9cb7-14d910f2e3e2",
      "https://fountain.fm/episode/G8YZMq5ImH5H98L3BMuy"
    ],
    [
      "i",
      "podcast:guid:7c6f7875-2b73-491e-b32c-e2c8d6e91d53",
      "https://fountain.fm/show/IFLdE3GAAG8B4knvF48F"
    ],
    [
      "k",
      "podcast:item:guid"
    ],
    [
      "k",
      "podcast:guid"
    ]
  ]
};

const RECEIPT_2 = {
  "id": "881b07bc7ca11abb0fbd52099cef79fdff77ce779a5af0c752982ebe93ef4567",
  "pubkey": "b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5",
  "created_at": 1789368708,
  "kind": 9735,
  "content": "",
  "tags": [
    [
      "p",
      "b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5"
    ],
    [
      "P",
      "50a63cca15b16b60d329b92f628c432c8c12689b40fe9d0495eb836b5f2df637"
    ],
    [
      "description",
      "{\"id\":\"ca6c7813aa0a93a16bf443187752f34bd1d8e6fb8e5265b5d6f3d1893aed91ed\",\"pubkey\":\"50a63cca15b16b60d329b92f628c432c8c12689b40fe9d0495eb836b5f2df637\",\"created_at\":1789368705,\"kind\":9734,\"content\":\"\",\"tags\":[[\"relays\",\"wss://relay.fountain.fm\",\"wss://relay.primal.net\"],[\"amount\",\"123000\"],[\"p\",\"b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5\"],[\"k\",\"podcast:item:guid\"],[\"i\",\"podcast:item:guid:fcfc450b-6ad0-4c5e-8105-cfce888c1ef4\",\"https://fountain.fm/episode/G1FnV9nGkEofRph05FOA\"],[\"k\",\"podcast:guid\"],[\"i\",\"podcast:guid:ac746d09-7c3b-5bcd-b28a-f12d6456ca8f\",\"https://fountain.fm/show/aqJxt5Pt6jLIvQX7OI7P\"]],\"sig\":\"033a1c59b7add88115d71f7c8fd2f782b5a9ab0d625bfd403e29a351cd7ceffdcf4170f2c79f50898e0759d3e9eb8990e82ca9e8c5936bfb07f2edc4f0a125b7\"}"
    ],
    [
      "bolt11",
      "lnbc1230n1p420xvrpp5att6s7hkhzga9cyp2jclxjnmagu2nh688an7axq82d6fujtv3kgsdql2p85gs6p2d297kjp2p05jnjkfay5x3gcqzysxqzpusp5yjgx6lufesfyef2zv94pjnr8agjau36y6fqy6qjcsfxyx5ggjc6s9qxpqysgqsgpe498mjrcu8hafgqm9mxs52958th3kq8e4fl2ds5yxajrtpqxk0w4n0j5y5fwszaw5gem07grpu6cx0gz3nx7epd0gnwsj0wp4kjsq6j7h0c"
    ],
    [
      "preimage",
      "db1f9abf7b8a6f045ced4bd893ccb4e5c34707dad3628bfec816a7a8a37ff799"
    ],
    [
      "i",
      "podcast:item:guid:fcfc450b-6ad0-4c5e-8105-cfce888c1ef4",
      "https://fountain.fm/episode/G1FnV9nGkEofRph05FOA"
    ],
    [
      "i",
      "podcast:guid:ac746d09-7c3b-5bcd-b28a-f12d6456ca8f",
      "https://fountain.fm/show/aqJxt5Pt6jLIvQX7OI7P"
    ],
    [
      "k",
      "podcast:item:guid"
    ],
    [
      "k",
      "podcast:guid"
    ]
  ],
  "sig": "6aff92c3f279294668a6897b76eb27857942aed5f7f5db8dc24651b23740504f4e3efc1a5076d24ed70cdf27abe8c48d85147694703d2cf1d3c1f2d1899c6f7e"
};

const tagOf = (ev, name) => ev.tags.find((t) => t[0] === name);
const requestOf = (ev) => JSON.parse(tagOf(ev, 'description')[1]);

// Everything below is READ off the receipts, never typed in.
const ZAPPER = RECEIPT_1.pubkey;                       // b866ce76… Fountain's zapper key
const RECEIPT_ID = RECEIPT_1.id;
// Fountain writes its OWN zapper key as the zap request's `p` — the payee and
// the signer are the same pubkey on both receipts, from two senders.
const PAYEE = tagOf(RECEIPT_1, 'p')[1];
const REAL_REQUEST = requestOf(RECEIPT_1);
const SENDER = REAL_REQUEST.pubkey;                    // f7922a0a… the note author
const AMOUNT_MSAT = Number(tagOf(REAL_REQUEST, 'amount')[1]);
const OTHER_REQUEST = requestOf(RECEIPT_2);
const OTHER_AMOUNT_MSAT = Number(tagOf(OTHER_REQUEST, 'amount')[1]);
// The one constructed key. Unrelated to everything above; only ever a negative.
const STRANGER = 'e88a691e98d9987c964521dff60025f60700378a4879180dcbbb4a5027850411';

// Provenance ties, checked rather than remembered. The note 4d97826b…22a9
// quotes exactly this receipt (its body nevent decodes to this id), and
// Appendix E's `P` tag names the sender — which is the note's author.
const QUOTED_BY_NOTE = 'aeacff064116be8628a88a1d801e5e072a16c2a4c29ee1177cf673890d31477b';
if (RECEIPT_ID !== QUOTED_BY_NOTE) {
  fail(`RECEIPT_1 is ${RECEIPT_ID}, not the receipt the Fountain note quotes (${QUOTED_BY_NOTE})`);
} else {
  ok('RECEIPT_1 is the receipt the captured Fountain note quotes');
}
if (tagOf(RECEIPT_1, 'P')?.[1] !== SENDER) {
  fail('RECEIPT_1’s `P` tag does not name the zap request’s author (Appendix E: P is the sender)');
} else {
  ok('RECEIPT_1’s `P` tag names the sender, per Appendix E');
}
if (PAYEE !== ZAPPER || RECEIPT_2.pubkey !== ZAPPER || tagOf(RECEIPT_2, 'p')[1] !== ZAPPER) {
  fail('the two captured receipts no longer share one zapper/payee key — re-read the header');
}
if (tagOf(RECEIPT_1, 'amount') || tagOf(RECEIPT_2, 'amount')) {
  fail('a captured Fountain receipt carries an `amount` tag; the header is stale');
}
if (AMOUNT_MSAT !== 100_000 || OTHER_AMOUNT_MSAT !== 123_000) {
  fail(`captured amounts read ${AMOUNT_MSAT} / ${OTHER_AMOUNT_MSAT} msat; expected 100000 / 123000`);
}

// ── zapRequestTags: the kind:9734 tag list, against both real requests ───────
// The recipient's server mirrors these tags onto the receipt the note quotes,
// so the builder is checked by REBUILDING Fountain's own tag lists from the
// identifiers they carry — byte for byte, both requests. Fountain sends no
// `lnurl` tag; the builder emits one only when handed one, so the comparison
// is made without it.
console.log('\nzapRequestTags — rebuilds both captured Fountain requests');

/** Read a request's NIP-73 identifiers back out, the way lib/nostr/zap-receipt.ts does. */
function refsOf(req) {
  const i = (prefix) => req.tags.find((t) => t[0] === 'i' && t[1].startsWith(prefix));
  const item = i('podcast:item:guid:');
  const show = i('podcast:guid:');
  return {
    episodeGuid: item?.[1].slice('podcast:item:guid:'.length),
    episodeUrl: item?.[2],
    podcastGuid: show?.[1].slice('podcast:guid:'.length),
    podcastUrl: show?.[2],
  };
}
const eq = (name, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) ok(name);
  else fail(`${name}\n          expected ${e}\n          actual   ${a}`);
};

for (const [label, req] of [['RECEIPT_1', REAL_REQUEST], ['RECEIPT_2', OTHER_REQUEST]]) {
  eq(`${label}: the real request's tag list is rebuilt exactly from its own identifiers`,
    zapRequestTags({
      relays: tagOf(req, 'relays').slice(1),
      amountMsat: Number(tagOf(req, 'amount')[1]),
      recipientPubkey: tagOf(req, 'p')[1],
      refs: refsOf(req),
    }),
    req.tags);
}

const REFS = refsOf(REAL_REQUEST);
const BASE = { relays: ['wss://relay.damus.io'], amountMsat: 21_000, recipientPubkey: ZAPPER };
eq('no refs → relays, amount, p and nothing else',
  zapRequestTags(BASE), [['relays', 'wss://relay.damus.io'], ['amount', '21000'], ['p', ZAPPER]]);
eq('`lnurl` sits between amount and p when given (NIP-57 Appendix A order)',
  zapRequestTags({ ...BASE, lnurl: 'lnurl1abc' }).map((t) => t[0]), ['relays', 'amount', 'lnurl', 'p']);
eq('`e` and `a` follow p and precede the NIP-73 pairs',
  zapRequestTags({ ...BASE, eventId: 'f'.repeat(64), aTag: '30311:x:y', refs: REFS }).map((t) => t[0]),
  ['relays', 'amount', 'p', 'e', 'a', 'k', 'i', 'k', 'i']);
eq('item first, then show; `k` before its `i` — Fountain’s order',
  nip73Tags(REFS).map((t) => t[0] + ':' + t[1].replace(/^(podcast:(?:item:)?guid).*$/, '$1')),
  ['k:podcast:item:guid', 'i:podcast:item:guid', 'k:podcast:guid', 'i:podcast:guid']);
eq('a show with no item emits only the show pair',
  nip73Tags({ podcastGuid: REFS.podcastGuid }), [['k', 'podcast:guid'], ['i', `podcast:guid:${REFS.podcastGuid}`]]);
eq('an item with no show emits only the item pair',
  nip73Tags({ episodeGuid: 'abc' }), [['k', 'podcast:item:guid'], ['i', 'podcast:item:guid:abc']]);
eq('no URL → no third element, not an empty string',
  nip73Tags({ podcastGuid: 'g' }), [['k', 'podcast:guid'], ['i', 'podcast:guid:g']]);
eq('a hint that is not http(s) is dropped, never written',
  nip73Tags({ podcastGuid: 'g', podcastUrl: 'javascript:alert(1)' }), [['k', 'podcast:guid'], ['i', 'podcast:guid:g']]);
eq('a guid is trimmed; an all-whitespace guid emits nothing',
  nip73Tags({ podcastGuid: ' g ', episodeGuid: '   ' }), [['k', 'podcast:guid'], ['i', 'podcast:guid:g']]);
eq('undefined refs emit nothing', nip73Tags(undefined), []);
if (zapRequestTags({ ...BASE, refs: REFS }).some((t) => t[0] === 'client')) {
  fail('zapRequestTags writes a `client` tag — the recipient’s LNURL server reads this event');
} else {
  ok('no `client` tag on the zap request');
}

// The obvious wrong builders. Each is what shipped, or was proposed, once.
const noRefs = (a) => zapRequestTags({ ...a, refs: undefined });                 // the PR as first written
const iWithoutK = (r) => nip73Tags(r).filter((t) => t[0] !== 'k');               // "k is redundant"
const hintOnK = (r) => nip73Tags(r).map((t) => (t[0] === 'k' ? [...t, r.podcastUrl] : t.slice(0, 2)));
const naiveTagsCaught = [
  ['omitting the NIP-73 pairs cannot rebuild Fountain’s request',
    JSON.stringify(noRefs({ relays: tagOf(REAL_REQUEST, 'relays').slice(1), amountMsat: AMOUNT_MSAT, recipientPubkey: PAYEE, refs: REFS })) !== JSON.stringify(REAL_REQUEST.tags)],
  ['`i` without `k` is not the wire shape',
    JSON.stringify(iWithoutK(REFS)) !== JSON.stringify(nip73Tags(REFS))],
  ['a hint on `k` instead of `i` is not the wire shape',
    JSON.stringify(hintOnK(REFS)) !== JSON.stringify(nip73Tags(REFS))],
];
for (const [name, caught] of naiveTagsCaught) {
  if (caught) ok('rejected: ' + name);
  else fail('a wrong builder survives: ' + name);
}

// ── The summary receipt: validateSummaryRequest / summaryReceiptTemplate ──
// The site signs ONE kind:9735 for the sats a boost paid, derived from a
// kind:9734 the sender (or the site) signed, and the boost note quotes it —
// because Fountain renders the FIRST quoted receipt's amount and a client-side
// split never yields a provider receipt for the whole (lib/nostr/zap-request.ts).
// The rules below are what stands between an unauthenticated POST and a
// receipt under the site's key. Fountain's own real request is the must-accept
// vector, with Fountain's key standing in as the site.
console.log('\nsummary receipt — what the site will and will not sign');

const SITE = ZAPPER;                       // Fountain's key stands in as "the site"
const T = REAL_REQUEST.created_at;
const valid = validateSummaryRequest(REAL_REQUEST, SITE, T);
eq('MUST STILL WORK: Fountain’s own real request passes the rules, its key as the site', valid.ok, true);
if (valid.ok) {
  eq('the request comes back rebuilt from exactly its seven fields',
    Object.keys(valid.request).sort(), ['content', 'created_at', 'id', 'kind', 'pubkey', 'sig', 'tags']);
  eq('a stray field a caller appended never reaches the description',
    Object.keys(validateSummaryRequest({ ...REAL_REQUEST, evil: 'x' }, SITE, T).request ?? {}).includes('evil'), false);
  const tpl = summaryReceiptTemplate(valid.request, SITE, T + 3);
  eq('the receipt is a kind:9735 with empty content', [tpl.kind, tpl.content], [9735, '']);
  eq('`p` is the site and `P` is the sender — Fountain’s shape', [tagOf(tpl, 'p')[1], tagOf(tpl, 'P')[1]], [SITE, REAL_REQUEST.pubkey]);
  eq('`p` and `P` match the REAL receipt Fountain published for this request',
    [tagOf(tpl, 'p')[1], tagOf(tpl, 'P')[1]], [tagOf(RECEIPT_1, 'p')[1], tagOf(RECEIPT_1, 'P')[1]]);
  // Key order differs between our serializer and Fountain's, and the id is a
  // hash over a canonical form that ignores it — so compare with sorted keys.
  const canon = (o) => JSON.stringify(o, Object.keys(o).sort());
  eq('`description` is the request, field-for-field equal to the real receipt’s',
    canon(JSON.parse(tagOf(tpl, 'description')[1])), canon(JSON.parse(tagOf(RECEIPT_1, 'description')[1])));
  eq('the NIP-73 pairs are mirrored onto the receipt, as Fountain’s server mirrors them',
    tpl.tags.filter((t) => t[0] === 'i' || t[0] === 'k').map((t) => t.join('|')).sort(),
    RECEIPT_1.tags.filter((t) => t[0] === 'i' || t[0] === 'k').map((t) => t.join('|')).sort());
  eq('`amount` rides on the receipt (Appendix E’s optional tag; our reader takes it first)',
    tagOf(tpl, 'amount')[1], String(AMOUNT_MSAT));
  eq('no bolt11 and no preimage — there is no invoice for the whole, and none is minted',
    [tagOf(tpl, 'bolt11'), tagOf(tpl, 'preimage')], [undefined, undefined]);
  eq('no `e`, no `client`, no prose can reach the receipt', tpl.tags.some((t) => ['e', 'client'].includes(t[0])), false);
}

const withTags = (tags) => ({ ...REAL_REQUEST, tags });
const reject = (name, input, reason) => {
  const r = validateSummaryRequest(input, SITE, T);
  if (r.ok) fail(`${name} — ACCEPTED, must refuse`);
  else if (reason && !r.reason.includes(reason)) fail(`${name} — refused for "${r.reason}", expected "${reason}"`);
  else ok(`refused: ${name} (${r.reason})`);
};
reject('`p` that is not the site', withTags(REAL_REQUEST.tags.map((t) => (t[0] === 'p' ? ['p', STRANGER] : t))), 'site key');
reject('two `p` tags', withTags([...REAL_REQUEST.tags, ['p', STRANGER]]), 'site key');
reject('an `e` tag — the receipt would look like a zap on somebody’s note', withTags([...REAL_REQUEST.tags, ['e', 'f'.repeat(64)]]), 'unsupported');
reject('a `client` tag', withTags([...REAL_REQUEST.tags, ['client', 'x']]), 'unsupported');
reject('an amount that is not whole sats', withTags(REAL_REQUEST.tags.map((t) => (t[0] === 'amount' ? ['amount', '100500'] : t))), 'range');
reject('an amount over the ceiling', withTags(REAL_REQUEST.tags.map((t) => (t[0] === 'amount' ? ['amount', String(SUMMARY_MAX_MSAT + 1000)] : t))), 'range');
reject('no amount at all', withTags(REAL_REQUEST.tags.filter((t) => t[0] !== 'amount')), 'amount');
reject('prose in content — that is the other oracle’s risk, not this one’s', { ...REAL_REQUEST, content: 'hello' }, 'content');
reject('a request from the future', { ...REAL_REQUEST, created_at: T + 3600 }, 'range');
reject('a request from the past', { ...REAL_REQUEST, created_at: T - 3600 }, 'range');
reject('no relays tag', withTags(REAL_REQUEST.tags.filter((t) => t[0] !== 'relays')), 'relays');
reject('a non-wss relay', withTags(REAL_REQUEST.tags.map((t) => (t[0] === 'relays' ? ['relays', 'http://evil.example'] : t))), 'relays');
reject('an `i` with no matching `k`', withTags(REAL_REQUEST.tags.filter((t) => t[0] !== 'k')), 'i without k');
reject('an `i` hint that is not http(s)', withTags(REAL_REQUEST.tags.map((t) => (t[0] === 'i' ? [t[0], t[1], 'javascript:alert(1)'] : t))), 'hint');
reject('an `i` outside the podcast namespace', withTags(REAL_REQUEST.tags.map((t) => (t[0] === 'i' && t[1].startsWith('podcast:guid:') ? ['i', 'isbn:123'] : t))), 'i tag');
reject('a kind:1', { ...REAL_REQUEST, kind: 1 }, 'zap request');
reject('a malformed sig', { ...REAL_REQUEST, sig: 'zz' }, 'sig');
reject('not an object', 'nope', 'event');
reject('too many tags', withTags(Array.from({ length: 17 }, () => ['k', 'podcast:guid'])), 'tags');

// The site-authored request, from a spec (signed out / Anonymous). Built by the
// leaf so nothing a caller sends reaches the tags except three facts.
const spec = summaryRequestTemplateFromSpec(
  { amountMsat: 100_000, relays: ['wss://nos.lol', 'wss://nos.lol', 'http://evil', 'wss://relay.damus.io'], refs: refsOf(REAL_REQUEST) },
  SITE, T,
);
eq('a spec builds a kind:9734 with empty content', [spec?.kind, spec?.content], [9734, '']);
eq('relays are deduped and non-wss ones dropped', tagOf(spec, 'relays').slice(1), ['wss://nos.lol', 'wss://relay.damus.io']);
eq('the spec’s `p` is the site', tagOf(spec, 'p')[1], SITE);
eq('the spec’s refs come out as the same pairs Fountain’s request carries',
  spec.tags.filter((t) => t[0] === 'i' || t[0] === 'k'), REAL_REQUEST.tags.filter((t) => t[0] === 'i' || t[0] === 'k'));
eq('a spec-built request passes the same rules a sender-signed one does',
  validateSummaryRequest({ ...spec, id: 'a'.repeat(64), pubkey: SITE, sig: 'b'.repeat(128) }, SITE, T).ok, true);
eq('a spec with a fractional-sat amount is refused', summaryRequestTemplateFromSpec({ amountMsat: 100_500, relays: ['wss://x.example'] }, SITE, T), null);
eq('a spec over the ceiling is refused', summaryRequestTemplateFromSpec({ amountMsat: SUMMARY_MAX_MSAT + 1000, relays: ['wss://x.example'] }, SITE, T), null);
eq('a spec with no usable relay is refused', summaryRequestTemplateFromSpec({ amountMsat: 1000, relays: ['http://x.example'] }, SITE, T), null);
eq('a spec cannot smuggle tags', summaryRequestTemplateFromSpec({ amountMsat: 1000, relays: ['wss://x.example'], tags: [['e', 'f'.repeat(64)]] }, SITE, T).tags.some((t) => t[0] === 'e'), false);
eq('garbage is null', summaryRequestTemplateFromSpec('x', SITE, T), null);

// The obvious wrong oracle: sign whatever receipt tags the caller sends.
const naiveOracle = (tags) => ({ kind: 9735, tags });
if (naiveOracle([['p', STRANGER], ['P', STRANGER], ['amount', '999999999999']]).tags.some((t) => t[0] === 'P' && t[1] === STRANGER)) {
  ok('rejected: a template oracle would sign a receipt naming any sender for any amount');
} else {
  fail('the naive comparison is broken');
}

// ── The `lnurl` of a kind:9734: LUD-01 bech32 with NO length limit ──────────
// `sendZap` writes the recipient's LNURL-pay URL in bech32 into the request's
// `lnurl` tag and the callback's `lnurl` parameter, and decodes a `lud06` to
// find that URL. `bech32.encodeFromBytes` keeps BIP-173's 90-character cap, which
// admits a URL of 48 bytes at most, so every note-card zap to a longer address
// threw "Length 100 exceeds limit 90" before it asked for an invoice (seen on
// beta 2026-11-25 for `sirtjthewrathful@getalby.com`).
//
// FIXTURE PROVENANCE. `sirtjthewrathful@getalby.com` is the real address of that
// report. The Wallet of Satoshi and npub.cash rows use each provider's real URL
// shape with a made-up name, sized to the lengths a read-only provider survey
// measured the same day (107 and 172). The lud06 is LUD-01's own example, copied
// from github.com/lnurl/luds 01.md: a wire fixture, not a round trip of this
// code's output.
console.log('\nencodeLnurl / decodeLnurl — the lnurl of a zap request');
const naiveEncode = (url) => bech32.encodeFromBytes('lnurl', new TextEncoder().encode(url));
const naiveDecode = (s) => new TextDecoder().decode(bech32.fromWords(bech32.decode(s.toLowerCase()).words));
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const npubOf = (byte) => bech32.encode('npub', bech32.toWords(new Uint8Array(32).fill(byte)));
const LONG = [
  ['getalby.com, the beta report', 'https://getalby.com/.well-known/lnurlp/sirtjthewrathful', 100],
  ['Wallet of Satoshi shape', 'https://walletofsatoshi.com/.well-known/lnurlp/wittyotter71', 107],
  ['npub.cash shape (an npub as the name)', `https://npub.cash/.well-known/lnurlp/${npubOf(7)}`, 172],
  ['49 bytes, one past the cap', `https://a.example/${'x'.repeat(31)}`, 91],
];
for (const [name, url, len] of LONG) {
  let enc = '';
  try { enc = encodeLnurl(url); } catch (e) { fail(`${name}: encodeLnurl threw: ${e.message}`); continue; }
  if (enc.length !== len) fail(`${name}: ${enc.length} characters, expected ${len}`);
  else if (!enc.startsWith('lnurl1') || enc !== enc.toLowerCase()) fail(`${name}: not a lower-case lnurl1…: ${enc}`);
  else if (decodeLnurl(enc) !== url || decodeLnurl(enc.toUpperCase()) !== url) fail(`${name}: does not decode back to ${url}`);
  else ok(`${name}: ${len} characters, decodes back in both cases`);
  // The vector must FAIL the old encoder, or it guards nothing.
  if (!throws(() => naiveEncode(url))) fail(`${name}: the 90-character encoder does not throw, so this vector catches nothing`);
  else ok(`${name}: the 90-character encoder throws on it (the bug)`);
}
// Must still work: a URL at or under 48 bytes encodes exactly as it always did.
for (const [name, url, len] of [
  ['48 bytes, the most the cap admits', `https://a.example/${'x'.repeat(30)}`, 89],
  ['a short stub address', 'https://zap-stub.test/.well-known/lnurlp/maker', 86],
]) {
  const enc = encodeLnurl(url);
  if (enc.length !== len || enc !== naiveEncode(url)) fail(`${name}: ${enc.length} characters, or not what the old encoder wrote`);
  else ok(`${name}: ${len} characters, the same as before`);
}
// The lud06 direction. Upper case, as LUD-01 writes it for a QR code.
const LUD01 = 'LNURL1DP68GURN8GHJ7UM9WFMXJCM99E3K7MF0V9CXJ0M385EKVCENXC6R2C35XVUKXEFCV5MKVV34X5EKZD3EV56NYD3HXQURZEPEXEJXXEPNXSCRVWFNV9NXZCN9XQ6XYEFHVGCXXCMYXYMNSERXFQ5FNS';
const LUD01_URL = 'https://service.com/api?q=3fc3645b439ce8e7f2553a69e5267081d96dcd340693afabe04be7b0ccd178df';
let lud01 = '';
try { lud01 = decodeLnurl(LUD01); } catch (e) { fail(`LUD-01 example: decodeLnurl threw: ${e.message}`); }
if (lud01) {
  if (lud01 !== LUD01_URL) fail(`LUD-01 example decodes to ${lud01}`);
  else ok(`the LUD-01 example (${LUD01.length} characters, upper case) decodes to its URL`);
}
if (decodeLnurl(LUD01.toLowerCase()) !== LUD01_URL) fail('the LUD-01 example in lower case does not decode');
else ok('...and in lower case');
if (encodeLnurl(LUD01_URL) !== LUD01.toLowerCase()) fail('the LUD-01 URL does not encode to the LUD-01 example');
else ok('the LUD-01 URL encodes to the LUD-01 example');
// The decode needs its explicit `false` too: bech32's default decode limit is 90.
if (!throws(() => naiveDecode(LUD01))) fail('a default-limit decode accepts the 156-character example, so this vector catches nothing');
else ok('a decode with the default limit throws on the LUD-01 example');
// A valid bech32 string that is not an LNURL is refused by its prefix, never
// fetched as a URL. The npub's checksum is correct, so only the prefix test can
// refuse it.
for (const [name, s, why] of [
  ['an npub', npubOf(1), 'prefix is "npub"'],
  ['no separator', 'lnurlqqqq', 'no bech32 separator'],
]) {
  let msg = '';
  try { decodeLnurl(s); } catch (e) { msg = e.message; }
  if (!msg.includes(why)) fail(`decodeLnurl did not refuse ${name} (${msg || 'accepted'})`);
  else ok(`decodeLnurl refuses ${name}`);
}
{
  const leaf = 'lib/v4v/lnurl-bech32.ts';
  const problems = importFreeProblems(leaf, { allowBare: true });
  if (problems.length) fail(`${leaf} imports more than bare npm packages:\n          ` + problems.join('\n          '));
  else ok(`${leaf} imports bare npm packages only`);
}

// The module must stay loadable by this script under plain Node, or the next
// person to touch it copies the function in here and the check guards nothing.
for (const leaf of ['lib/nostr/zap-request.ts']) {
  const problems = importFreeProblems(leaf);
  if (problems.length) {
    fail(`${leaf} is no longer import-free:\n          ` + problems.join('\n          '));
  } else {
    ok(`${leaf} is import-free`);
  }
}

// ── The wiring no vector can see ──────────────────────────────────────────
// A pure-function pin sees the builder and nothing around it. These call sites
// have to keep holding for it to mean anything, and each fails silently.

const zapSrc = readFileSync('lib/v4v/zap.ts', 'utf8');
// 1. The tag list `sendZap` signs is the pinned builder — not a hand-written
//    array beside it. And no `client` tag reaches the 9734 by any other route.
if (!/zapRequestTags\(/.test(zapSrc)) {
  fail('lib/v4v/zap.ts no longer builds the kind:9734 tags through zapRequestTags.');
} else if (/clientTag\(/.test(zapSrc)) {
  fail('lib/v4v/zap.ts calls clientTag — the recipient’s LNURL server reads the 9734 before any relay.');
} else {
  ok('lib/v4v/zap.ts signs the pinned tag list');
}
// 1a. Its `lnurl` goes through the pinned leaf in both directions. A bare
//     `bech32` call there brings the 90-character default back unseen.
if (!/encodeLnurl\(/.test(zapSrc) || !/decodeLnurl\(/.test(zapSrc)) {
  fail('lib/v4v/zap.ts no longer encodes and decodes the lnurl through lib/v4v/lnurl-bech32.ts.');
} else if (/@scure\/base|bech32\./.test(zapSrc)) {
  fail('lib/v4v/zap.ts calls bech32 directly — its encode and decode default to 90 characters.');
} else {
  ok('lib/v4v/zap.ts encodes and decodes the lnurl through the pinned leaf');
}
// 1b. The summary receipt is the one 9734 that names a show and item, so it
//     must build its tags through the same builder WITH the caller's refs —
//     both on the self-signed path and in the spec the site path hands the
//     oracle. Without them the receipt parses as no show and no episode.
{
  const summarySrc = readFileSync('lib/nostr/zap-summary-receipt.ts', 'utf8');
  if (!/zapRequestTags\(\{[^}]*refs:\s*args\.refs/.test(summarySrc)) {
    fail('lib/nostr/zap-summary-receipt.ts no longer builds its 9734 through zapRequestTags with args.refs.');
  } else if (!/spec:\s*\{[^}]*refs:\s*args\.refs/.test(summarySrc)) {
    fail('lib/nostr/zap-summary-receipt.ts no longer hands args.refs to the site-signed spec.');
  } else {
    ok('the summary receipt names the show and item on both signing paths');
  }
}
// 2. A boost payment is NEVER a zap — value-block legs and live streams alike.
//    It is a Podcasting 2.0 payment and carries PC 2.0 metadata: the boostagram
//    in TLV 7629169 on a keysend, the BoostBox descriptor in the LUD-21 comment
//    on LNURL. #402 paid qualifying
//    legs as NIP-57 zaps — a BOLT11 with neither — and a recipient's Helipad
//    showed "33 sats from Lightning Invoice" and nothing else (2026-09-25). The
//    note's ⚡ figure is the site-signed summary receipt, which needs no zap
//    leg. So no `sendBoost` caller may hand in a zap table, and the payment
//    engine must not reach the zap module at all.
for (const f of ['components/boost-modal/index.tsx', 'components/boost-all-modal.tsx', 'lib/v4v/streaming.ts']) {
  const src = readFileSync(f, 'utf8');
  if (/^\s*zap(Refs)?\s*:/m.test(src)) {
    fail(`${f}: a sendBoost call passes \`zap:\`/\`zapRefs:\` — value-block legs must pay by keysend or LNURL.`);
  } else if (/from\s+['"]@\/lib\/v4v\/zap['"]|import\(\s*['"]@\/lib\/v4v\/zap['"]/.test(src)) {
    // The live-stream boost was a zap to the host until 2026-09-25; it pays
    // through sendBoost now. A boost surface importing the zap module is how
    // that path would come back.
    fail(`${f}: imports @/lib/v4v/zap — no boost payment may be a zap, live streams included.`);
  } else {
    ok(`${f}: no boost payment is routed as a zap`);
  }
}
// 2a. The payment record says what the person chose about posting (`Boostagram.nostr`): the value
//     of the picker at the press, in every record of the two boost windows, never a fixed word.
//     TypeScript asks each record for the field; this asks for where its value comes from. What
//     goes out is read by `e2e:nostrchoice`.
for (const [f, records] of [['components/boost-modal/index.tsx', 1], ['components/boost-all-modal.tsx', 3]]) {
  const src = readFileSync(f, 'utf8');
  const literals = [...src.matchAll(/^( *)const \w+: Boostagram = \{\n([\s\S]*?)\n\1\};/gm)].map((m) => m[2]);
  const said = literals.filter((l) => /^ *nostr: shareNostr,$/m.test(l)).length;
  if (literals.length !== records || said !== records || (src.match(/\bnostr:/g) ?? []).length !== records) {
    fail(`${f}: ${said} of ${literals.length} payment records say \`nostr: shareNostr\`, and there must be ${records}, with no other \`nostr:\`.`);
  } else {
    ok(`${f}: each payment record says what the person chose about posting`);
  }
}
if (!/^ *nostr: boostagram\.nostr,$/m.test(readFileSync('lib/v4v/boostbox.ts', 'utf8'))) {
  fail('lib/v4v/boostbox.ts: the BoostBox record of a Lightning-address leg no longer says it too.');
} else {
  ok('lib/v4v/boostbox.ts: the BoostBox record says the same');
}
{
  const engine = readFileSync('lib/v4v/boost.ts', 'utf8');
  if (/import\(\s*['"]\.\/zap['"]\s*\)|from\s+['"]\.\/zap['"]|sendZap\s*\(/.test(engine)) {
    fail('lib/v4v/boost.ts reaches the zap module — payOne must not pay a value-block leg as a zap.');
  } else {
    ok('lib/v4v/boost.ts never reaches the zap module');
  }
}

// 2b. The oracle derives the receipt; it never signs caller-supplied tags. And
//     site-sign lets a site-published note quote ONE event, only if the site
//     authored it — the `q` rule that keeps that oracle from becoming an `e`.
const oracleSrc = readFileSync('app/api/nostr/zap-receipt-sign/route.ts', 'utf8');
for (const must of ['verifyEvent(', 'validateSummaryRequest(', 'summaryReceiptTemplate(', 'summaryRequestTemplateFromSpec(']) {
  if (!oracleSrc.includes(must)) fail(`app/api/nostr/zap-receipt-sign/route.ts no longer calls ${must}`);
}
if (/finalizeEvent\(\s*(body|input|checked\.request)\b/.test(oracleSrc)) {
  fail('zap-receipt-sign signs something the caller sent — it must only sign templates the leaf built');
} else {
  ok('zap-receipt-sign derives every receipt from a validated request');
}
// The template rules moved to lib/site-sign-template.ts so the stamp route
// applies the same ones; the scan follows them, and checks site-sign still
// calls them.
const siteSignSrc = readFileSync('lib/site-sign-template.ts', 'utf8');
const siteSignRoute = readFileSync('app/api/nostr/site-sign/route.ts', 'utf8');
if (!/'q'/.test(siteSignSrc) || !/author !== site/.test(siteSignSrc) || !/MAX_Q_TAGS = 1/.test(siteSignSrc)) {
  fail('site-sign no longer bounds `q` to ONE tag authored by the site’s own key.');
} else if (!/from '@\/lib\/site-sign-template'/.test(siteSignRoute) || !/validateBoostTemplate\(/.test(siteSignRoute)) {
  fail('app/api/nostr/site-sign/route.ts no longer calls validateBoostTemplate from lib/site-sign-template.ts.');
} else {
  ok('site-sign allows one `q`, and only one authored by the site');
}
const mintSrc = readFileSync('lib/nostr/zap-summary-receipt.ts', 'utf8');
if (!/acceptedRelays\.length === 0\) return null/.test(mintSrc)) {
  fail('mintSummaryReceipt quotes a receipt no relay accepted.');
} else {
  ok('mintSummaryReceipt quotes nothing when no relay took the receipt');
}
if (!/const wanted = args\.as === 'site' \? DEFAULT_RELAYS : args\.relays;/.test(mintSrc) || (mintSrc.match(/args\.relays/g) ?? []).length !== 1) {
  fail('a site-authored receipt must go to DEFAULT_RELAYS, like the note that quotes it.');
} else {
  ok('a site-authored receipt goes to DEFAULT_RELAYS, whatever the caller passes');
}
for (const f of ['components/boost-modal/index.tsx', 'components/boost-all-modal.tsx']) {
  const src = readFileSync(f, 'utf8');
  if (!/mintSummaryReceipt\(/.test(src)) fail(`${f} no longer mints the summary receipt.`);
  else if (/mintSummaryReceipt\(\{[^}]*\}\)/s.test(src) && !/as: identity && shareAs === 'self'/.test(src)) {
    fail(`${f} does not choose the request's author by the note's signer.`);
  } else ok(`${f} mints the summary receipt, self or site, by the note's signer`);
}

// 3. The note is why any of this exists, and the quote is BOTH forms of ONE receipt.
//    A `q` tag that stops being emitted is invisible from the app — the boost
//    still pays and the note still posts. And a `nostr:nevent…` line that
//    comes BACK is the regression the first production boost showed: every
//    general client unfurls a body reference into an embedded zap card under
//    the note, one per leg. Fountain reads the tag; nobody needs the body.
//    Fountain lists a note off the `q` tag and draws its ⚡ figure off the BODY
//    reference (measured: notes 918e7cd0… and b88137ca…, 2026-09-16), so both
//    are written — for the summary receipt only. The body line is the one card
//    a general client renders, and there is exactly one of it.
const noteSrc = readFileSync('lib/nostr/boost-notes.ts', 'utf8');
if (!/'q',/.test(noteSrc) || !/nostr:\$\{/.test(noteSrc)) {
  fail('lib/nostr/boost-notes.ts must write BOTH a `q` tag and a `nostr:nevent…` body reference for the summary receipt.');
} else if (!/args\.summaryReceipt \? \[args\.summaryReceipt\] : \[\]/.test(noteSrc)) {
  fail('lib/nostr/boost-notes.ts quotes something other than the ONE summary receipt.');
} else {
  ok('the boost note quotes exactly one receipt, in the tag and in the body');
}

// ---------------------------------------------------------------------------
// READING a receipt: `signedZapRequest`, behind every card and total of a zap.
// WHAT BREAKS: anybody can publish a kind:9735, so a card that takes the text
// inside at its word puts any npub's name on a payment that person never made.
{
  const from = (receipt) => signedZapRequest(receipt.tags, verifyEvent)?.pubkey ?? null;
  /** The receipt with its `description` (or its payee) changed. */
  const swap = (receipt, name, value) => ({ ...receipt, tags: receipt.tags.map((t) => (t[0] === name ? [name, value] : t)) });
  const withRequest = (req) => swap(RECEIPT_1, 'description', typeof req === 'string' ? req : JSON.stringify(req));
  eq('both real receipts name the person who signed the request', [from(RECEIPT_1), from(RECEIPT_2)], [SENDER, OTHER_REQUEST.pubkey]);
  const key = new Uint8Array(32).fill(7);
  const signed = (o) => finalizeEvent({ kind: 9734, created_at: REAL_REQUEST.created_at, tags: REAL_REQUEST.tags, content: '', ...o }, key);
  eq('a request signed for this payee is read', from(withRequest(signed({}))) !== null, true);
  const STREAM = `30311:${PAYEE}:show`;
  const inStream = withRequest(signed({ tags: [...REAL_REQUEST.tags, ['a', STREAM]] }));
  eq('a request that names the stream is read in its chat', from({ ...inStream, tags: [...inStream.tags, ['a', STREAM]] }) !== null, true);
  const forged = [
    ['a request with no signature', withRequest({ ...REAL_REQUEST, sig: undefined })],
    ['a real request with another sender\'s name', withRequest({ ...REAL_REQUEST, pubkey: STRANGER })],
    ['a real request with other words', withRequest({ ...REAL_REQUEST, content: 'I paid this' })],
    ['a real request with another amount', withRequest({ ...REAL_REQUEST, tags: REAL_REQUEST.tags.map((t) => (t[0] === 'amount' ? ['amount', '99000000'] : t)) })],
    ['a real request, shown again as a payment to someone else', swap(RECEIPT_1, 'p', STRANGER)],
    ['a real request, with a second payee beside the real one', { ...RECEIPT_1, tags: [...RECEIPT_1.tags, ['p', STRANGER]] }],
    ['a real request, with a second payee in front of the real one', { ...RECEIPT_1, tags: [['p', STRANGER], ...RECEIPT_1.tags] }],
    ['a real request, shown in the chat of a stream it does not name', { ...RECEIPT_1, tags: [...RECEIPT_1.tags, ['a', STREAM]] }],
    ['a request for one stream, shown in another', (() => {
      const r = withRequest(signed({ tags: [...REAL_REQUEST.tags, ['a', STREAM]] }));
      return { ...r, tags: [...r.tags, ['a', `${STREAM}2`]] };
    })()],
    ['a signed note, not a zap request', withRequest(signed({ kind: 1 }))],
    ['a request that names no payee', withRequest(signed({ tags: [['amount', '1000']] }))],
    ['a sender that is no key', withRequest({ ...REAL_REQUEST, pubkey: 'g'.repeat(64) })],
    ['text that is not JSON', withRequest('zap!')],
    ['JSON that is no object', withRequest('null')],
    ['no request at all', { ...RECEIPT_1, tags: [['p', PAYEE]] }],
  ];
  for (const [name, receipt] of forged) eq(`refused: ${name}`, from(receipt), null);
  // `naive()`: the reader before. The text parsed and named a hex key, so it was believed.
  const naiveFrom = (receipt) => { try { const { pubkey } = requestOf(receipt); return /^[0-9a-f]{64}$/.test(pubkey) ? pubkey : null; } catch { return null; } };
  eq('(naive) the shape alone names a stranger who paid nothing', naiveFrom(forged[1][1]), STRANGER);
  // The verifier is handed in; the one reader must hand in the real one.
  if (/signedZapRequest\(e\.tags, verifyEvent\)/.test(readFileSync('lib/nostr/zap-receipt.ts', 'utf8'))) ok('zap-receipt.ts checks the signature with verifyEvent');
  else fail('lib/nostr/zap-receipt.ts does not hand verifyEvent to signedZapRequest.');
}

// WHO SIGNED a receipt: `zapSignerFromPayDocument` and `zapConfirmed`, behind both
// totals of zaps (/npub and a live chat).
// WHAT BREAKS: anybody can publish a receipt with any amount, so a total that does
// not ask whose server signed it is a number a stranger can write.
{
  const [host, other, server, stranger] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(64));
  const doc = (o) => JSON.stringify({ tag: 'payRequest', allowsNostr: true, nostrPubkey: server, ...o });
  eq('the key of a pay document', zapSignerFromPayDocument(doc({})), server);
  eq('...in capitals is the same key', zapSignerFromPayDocument(doc({ nostrPubkey: server.toUpperCase() })), server);
  for (const [name, text] of [
    ['one that takes no zaps', doc({ allowsNostr: false })], ['one with no key', doc({ nostrPubkey: undefined })],
    ['one whose key is an npub', doc({ nostrPubkey: 'npub1abc' })], ['an error page', '<html>'], ['null', 'null'],
  ]) eq(`no key from ${name}`, zapSignerFromPayDocument(text), null);
  const by = (pubkey, ...payees) => ({ pubkey, tags: payees.map((p) => ['p', p]) });
  const known = new Map([[host, server]]);
  eq('signed by the payee\'s server: confirmed', zapConfirmed(by(server, host), known), true);
  eq('signed by another key: refuted', zapConfirmed(by(stranger, host), known), false);
  eq('the key is not known: nobody can say', zapConfirmed(by(stranger, host), new Map([[host, null]])), null);
  eq('it pays somebody this surface is not about', zapConfirmed(by(server, other), known), false);
  eq('it names two payees', zapConfirmed(by(server, host, other), known), false);
  eq('it names no payee', zapConfirmed(by(server), known), false);
}

// WHOM a card with a receipt on it names and pays: `zapSender` and `offersZap`.
// WHAT BREAKS: the receipt is signed by the payee's Lightning server. A card that takes that
// key for the author names the server, and its ⚡ zap pays it (until 2026-12-24). The forms
// are shared with `e2e:zappayee`, which looks at the card and at the invoice request.
console.log('\nzapSender / offersZap — whom a card with a receipt names and pays');
{
  const { forms, server, sender, poor, once, artist } = zapSenderForms();
  const profiles = new Map([server, sender, poor, once, artist].map((p) => [p.pk, JSON.parse(p.profile.content)]));
  const withProfile = (pubkey) => (pubkey === null ? null : { pubkey, profile: profiles.get(pubkey) ?? null });
  const real = (e) => {
    const pubkey = zapSender(signedZapRequest(e.tags, verifyEvent));
    return [pubkey, offersZap(e, withProfile(pubkey))];
  };
  // `naive()`: the card before. The key of the event is the person, and there is always a ZAP.
  const naive = (e) => [e.pubkey, true];
  let caught = 0;
  for (const f of forms) {
    const want = [f.person?.pk ?? null, f.zap];
    eq(f.label, JSON.stringify(real(f.receipt)), JSON.stringify(want));
    if (JSON.stringify(naive(f.receipt)) !== JSON.stringify(want)) caught += 1;
  }
  eq('(naive) the old card is wrong on every form', caught, forms.length);
  for (const [name, r] of [['1', RECEIPT_1], ['2', RECEIPT_2]]) {
    eq(`real receipt ${name}: the sender is the \`P\` that Fountain names`, zapSender(signedZapRequest(r.tags, verifyEvent)), tagOf(r, 'P')[1]);
  }
  const { receipt } = forms[0];
  eq('the sender\'s profile is not read yet: no ZAP', offersZap(receipt, { pubkey: sender.pk, profile: null }), false);
  eq('an address in `lud06` only is enough', offersZap(receipt, { pubkey: sender.pk, profile: { lud06: 'lnurl1x' } }), true);
  eq('a normal note always offers ZAP, with or without an address', [
    offersZap({ kind: 1, pubkey: artist.pk }, withProfile(artist.pk)), offersZap({ kind: 1, pubkey: poor.pk }, withProfile(poor.pk)), offersZap(undefined, null),
  ].join(), 'true,true,true');

  // The wiring: nobody reads the key of an event as a person where a receipt can stand.
  const code = (file) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, '');
  const card = code('components/nostr-note-card.tsx');
  const talk = code('lib/nostr/interactions.ts');
  for (const [name, good] of [
    ['the card reads its person from notePerson, and its ZAP from offersZap', /notePerson\(note\)/.test(card) && /offersZap\(note\.rawEvent, person\)/.test(card)],
    ['the card pays and names no `note.author`, `note.npub` or `rawEvent.pubkey`', !/note\.(author|npub)\b|rawEvent\??\.pubkey/.test(card)],
    ['an answer and a quote take their `p` from personTag', (talk.match(/\.\.\.pTag,/g) ?? []).length === 2],
    ['only a repost names the key of the event itself (NIP-18)', (talk.match(/\['p', parent\.pubkey\]/g) ?? []).length === 1],
  ]) (good ? ok : fail)(name);
}

console.log(failures
  ? `\n${failures} zap-receipt check(s) FAILED.\n`
  : '\nAll zap-receipt checks passed.\n');
process.exit(failures ? 1 : 0);
