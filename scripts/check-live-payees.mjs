// `npm run check:livepayees` — pins `liveHosting` (lib/nostr/live-payees.ts): who
// hosts a kind:30311 broadcast, who speaks for them on the event, and which keys a
// boost pays.
//
// THE RULE (Chad, 2026-12-19): the `zap` splits of a stream count when the host
// signed the event, when the host's NIP-53 proof is on it, or when a platform in
// `LIVE_PLATFORMS` published it. Otherwise the boost goes to the host.
//
// WHAT BREAKS IF THIS GOES WRONG: the host is not paid, or loses the splits they set.
// Nothing on screen says so: the boost reports ✓.
//
// The proofs are REAL, from events on public relays on 2026-12-20: Wavlake's test
// broadcast, and a second publisher that shares no code with it. So the message that
// a proof signs is the one other software signs, not one this repo made up. The
// platform events are trimmed to the tags this reads, with the splits changed.
//
// Each vector states its answer. `naive()` is the short way to write this: it reads
// the tags and asks nobody. It must answer differently, or the vector says `alsoNaive`.
//
// The wiring (both pages, the /live list, which broadcast a link opens) is
// `npm run e2e:livepayees`, and where an address comes from is `npm run e2e:payeeread`.
// Four things they would hide are scanned here: the raw `zap` tags stay out of every
// other file, the payment read adds no payee, it does not take the profiles that are
// kept for names, and a link asks for the platforms' broadcasts by themselves.

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { LIVE_PLATFORMS, MAX_SPLITS, STANDING_RANK, liveHosting } from '../lib/nostr/live-payees.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const fail = (m, detail = '') => { console.error('  ✗ ' + m + (detail ? `\n      ${detail}` : '')); failures++; };
const ok = (m) => console.log('  ok    ' + m);
const check = (cond, m, detail) => (cond ? ok(m) : fail(m, detail));

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: bytesToHex(schnorr.getPublicKey(sk)) }; };
const host = key(1);
const publisher = key(2);
const guest = key(3);
const sign = (who, text) => bytesToHex(schnorr.sign(sha256(utf8ToBytes(text)), who.sk));
const platform = (name) => [...LIVE_PLATFORMS].find(([, n]) => n === name)?.[0] ?? '';

const D = ['d', 'show'];
const p = (who, role = 'host', ...proof) => ['p', who.pk ?? who, '', role, ...proof];
const zap = (who, weight) => ['zap', who.pk ?? who, '', ...(weight === undefined ? [] : [String(weight)])];
const ev = (pubkey, ...tags) => ({ pubkey: pubkey.pk ?? pubkey, tags });
const proofFor = (who, author, d = 'show') => sign(who, `30311:${author.pk ?? author}:${d}`);
const crowd = (n) => Array.from({ length: n }, (_, i) => zap((i + 1).toString(16).padStart(64, '0')));
const only = (who) => [[who.pk ?? who, 1]];

const WAVLAKE = {
  pubkey: '5c60336598dcfe23a6d1c23094c2e658e0fdcd004615caabceb41a5c09bdf9da',
  host: 'fad80b7451b03f686fd9e487b05b69c04c808e26a1db655e59e0e296a5c9f4dd',
  d: 'live-09a2006b-1875-45c7-8191-4c16866de0d9',
  proof: 'adb47446d1d340c4364c29dd46af0d3b43402ccebac20ce611188aa56c70f2b46b169a9e33fc0b85e855cf61375c8a0565e07c00594a240429ea86c94e85f03a',
};
const SECOND = {
  pubkey: 'ab02eae05ed30c9123d618fe68acaa076729977d550169b7eb432e0aeda94557',
  host: 'b0700a8637d57d3b1311c303f45f107cd1f9f4e3f3533192d176a40f3ed7a25e',
  d: 'ibc-sermon-2026-12-13',
  proof: '0aa6492e817a189c74a67402c5ca100be6498be312a647093d8265621798f4630378b85a66cc2a2d2aa69ea411a1ea886f3a8a1de37d70eaab9c7fa57572b69e',
};
const real = (r, over = {}) => ev(over.pubkey ?? r.pubkey, ['d', over.d ?? r.d], ['p', r.host, 'wss://relay.example', 'Host', r.proof], zap(guest, 5));

/** `pays`: [key, weight] rows. `asked`: the key of a `/live/<npub>` link. */
const VECTORS = [
  // --- the splits count ---
  { label: 'the host signed it: their splits', e: ev(host, D, zap(host, 80), zap(guest, 20)), standing: 'host', pays: [[host.pk, 80], [guest.pk, 20]], alsoNaive: true },
  { label: 'the host signed it and names themselves: their splits', e: ev(host, D, p(host), zap(guest, 1)), standing: 'host', pays: [[guest.pk, 1]], alsoNaive: true },
  { label: 'the host\'s proof is on it: its splits', e: ev(publisher, D, p(host, 'Host', proofFor(host, publisher)), zap(host, 70), zap(publisher, 30)), standing: 'proof', pays: [[host.pk, 70], [publisher.pk, 30]], alsoNaive: true },
  { label: 'a real proof (Wavlake, 2026-12-18)', e: real(WAVLAKE), standing: 'proof', pays: [[guest.pk, 5]], alsoNaive: true },
  { label: 'a real proof of another publisher (2026-12-13)', e: real(SECOND), standing: 'proof', pays: [[guest.pk, 5]], alsoNaive: true },
  { label: 'a proof on an event with no d tag signs the empty d', e: ev(publisher, p(host, 'host', proofFor(host, publisher, '')), zap(guest, 5)), standing: 'proof', pays: [[guest.pk, 5]], alsoNaive: true },
  { label: 'Stream Road published it: its splits', e: ev(platform('Stream Road'), D, p(host, 'Host'), zap(host, 9), zap(guest, 1)), standing: 'platform', pays: [[host.pk, 9], [guest.pk, 1]], alsoNaive: true },
  { label: 'zap.stream published it, with no splits: the host', e: ev(platform('zap.stream'), D, p(host)), standing: 'platform', pays: only(host), alsoNaive: true },
  { label: 'a platform\'s event with the host\'s proof counts as the proof', e: ev(platform('Shosho'), D, p(host, 'host', proofFor(host, platform('Shosho'))), zap(guest, 1)), standing: 'proof', pays: [[guest.pk, 1]], alsoNaive: true },

  // --- they do not: the host ---
  { label: 'another key published it: the host', e: ev(publisher, D, p(host, 'Host'), zap(publisher, 100)), standing: 'other', pays: only(host) },
  { label: 'another key published it, with no splits: the host', e: ev(publisher, D, p(host)), standing: 'other', pays: only(host), alsoNaive: true },
  { label: 'a proof for another d tag', e: ev(publisher, D, p(host, 'host', proofFor(host, publisher, 'last-week')), zap(publisher, 1)), standing: 'other', pays: only(host) },
  { label: 'a proof for another publisher', e: ev(publisher, D, p(host, 'host', proofFor(host, guest)), zap(publisher, 1)), standing: 'other', pays: only(host) },
  { label: 'a real proof on another key\'s event', e: real(WAVLAKE, { pubkey: publisher.pk }), standing: 'other', pays: [[WAVLAKE.host, 1]] },
  { label: 'a real proof on another broadcast', e: real(WAVLAKE, { d: 'live-2' }), standing: 'other', pays: [[WAVLAKE.host, 1]] },
  { label: 'a proof that the publisher signed', e: ev(publisher, D, p(host, 'host', proofFor(publisher, publisher)), zap(publisher, 1)), standing: 'other', pays: only(host) },
  { label: 'the proof of a guest is not the host\'s', e: ev(publisher, D, p(host), p(guest, 'Speaker', proofFor(guest, publisher)), zap(publisher, 1)), standing: 'other', pays: only(host) },
  { label: 'a proof that is not hex', e: ev(publisher, D, p(host, 'host', 'yes'), zap(publisher, 1)), standing: 'other', pays: only(host) },
  { label: 'a host key that is no point on the curve', e: ev(publisher, D, p('f'.repeat(64), 'host', 'a'.repeat(128)), zap(publisher, 1)), standing: 'other', pays: only('f'.repeat(64)) },
  { label: 'a publisher whose key looks like a platform\'s', e: ev(`${platform('zap.stream').slice(0, 63)}0`, D, p(host), zap(publisher, 1)), standing: 'other', pays: only(host) },

  // --- who the host is ---
  { label: 'no host tag: the author hosts', e: ev(publisher, D, p(guest, 'Speaker'), zap(publisher, 1)), standing: 'host', pays: only(publisher), alsoNaive: true },
  { label: 'a host tag with no key in it is no host tag', e: ev(publisher, D, ['p', 'x'.repeat(64), '', 'host']), standing: 'host', pays: only(publisher) },
  { label: 'two hosts: the first one', e: ev(publisher, D, p(host), p(publisher), zap(publisher, 1)), standing: 'other', pays: only(host) },
  { label: 'two hosts, opened by the second one\'s link: the second', e: ev(host, D, p(host), p(guest), zap(host, 1)), asked: guest.pk, standing: 'other', pays: only(guest) },
  { label: 'two hosts, opened by the signer\'s link: their splits', e: ev(host, D, p(guest), p(host), zap(host, 3)), asked: host.pk, standing: 'host', pays: [[host.pk, 3]], alsoNaive: true },
  { label: 'a link of someone the event does not call a host changes nothing', e: ev(publisher, D, p(host), p(guest, 'Speaker')), asked: guest.pk, standing: 'other', pays: only(host), alsoNaive: true },

  // --- weights ---
  { label: 'an explicit 0 leaves that person out', e: ev(host, D, zap(host, 1), zap(guest, 0)), standing: 'host', pays: only(host), alsoNaive: true },
  { label: 'every split at 0: the host', e: ev(host, D, zap(guest, 0)), standing: 'host', pays: only(host), alsoNaive: true },
  { label: 'twenty people: their splits', e: ev(host, D, ...crowd(20)), standing: 'host', pays: crowd(20).map((t) => [t[1], 1]), alsoNaive: true },
  { label: 'twenty-one: the host', e: ev(host, D, ...crowd(21)), standing: 'host', pays: only(host) },
  { label: 'a missing or garbage weight reads as 1', e: ev(host, D, zap(host), zap(guest, 'half')), standing: 'host', pays: [[host.pk, 1], [guest.pk, 1]], alsoNaive: true },
];

/** The tags as they are: the splits, else the first host. */
function naive(e) {
  const hostPubkey = e.tags.find((t) => t[0] === 'p' && t[1]?.length === 64 && (t[3] ?? '').toLowerCase() === 'host')?.[1] ?? e.pubkey;
  const splits = e.tags.filter((t) => t[0] === 'zap' && t[1]?.length === 64)
    .map((t) => { const w = parseFloat(t[3] ?? '1'); return { pubkey: t[1], weight: Number.isFinite(w) ? w : 1 }; })
    .filter((s) => s.weight > 0);
  return { payees: splits.length ? splits : [{ pubkey: hostPubkey, weight: 1 }] };
}
const rows = (r) => JSON.stringify(r.payees.map((x) => [x.pubkey, x.weight]));

console.log('\nWho is paid');
for (const v of VECTORS) {
  const got = liveHosting(v.e, v.asked);
  const want = JSON.stringify(v.pays);
  check(rows(got) === want && got.hostStanding === v.standing, v.label,
    `want ${v.standing} ${want}\n      got  ${got.hostStanding} ${rows(got)}`);
  const agrees = rows(naive(v.e)) === want;
  if (agrees !== !!v.alsoNaive) fail(`${v.label}: the vector ${agrees ? 'does not tell the two apart' : 'claims alsoNaive, and naive() disagrees'}`);
}

check(MAX_SPLITS === 20, 'at most 20 people on one split', String(MAX_SPLITS));

console.log('\nThe platforms');
check(LIVE_PLATFORMS.size <= 8, 'the list is short', `${LIVE_PLATFORMS.size} keys`);
check([...LIVE_PLATFORMS.keys()].every((k) => /^[0-9a-f]{64}$/.test(k)), 'each is a key in lower-case hex');
const leaf = readFileSync('lib/nostr/live-payees.ts', 'utf8');
check([...LIVE_PLATFORMS.keys()].every((k) => new RegExp(`// https://[a-z0-9.-]+/\\.well-known/nostr\\.json\\?name=\\S+[^\\n]*\\n\\s*\\['${k}'`).test(leaf)),
  'each names the NIP-05 address of its domain in the line above');

console.log('\nThe order of /live/<npub>');
const order = Object.entries(STANDING_RANK).sort((a, b) => a[1] - b[1]).map(([k]) => k).join(' ');
check(order === 'host proof platform other', 'the host\'s own, then the proof, then a platform, then any other', order);

console.log('\nOne place reads the splits');
const sources = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'app', 'components', 'lib'], { encoding: 'utf8' })
  .split('\n').filter((f) => /\.tsx?$/.test(f) && f !== 'lib/nostr/live-payees.ts');
/** A read of a `zap` tag off an event: `t[0] === 'zap'`, `getTag('zap')`. */
const READS_ZAP = /\[0\]\s*===\s*['"]zap['"]|(?:getTag|getAllTags|tagValue)\(\s*['"]zap['"]/;
const readers = sources.filter((f) => { try { return READS_ZAP.test(readFileSync(f, 'utf8')); } catch { return false; } });
check(sources.length > 200 && READS_ZAP.test(leaf), `the scan sees the app (${sources.length} files) and the one reader`);
check(readers.length === 0, 'no other file reads an event\'s `zap` tags', readers.join(', '));

const live = readFileSync('lib/nostr/live-streams.ts', 'utf8');
/** What `resolveStreamV4V` reads a Lightning address for. */
const reads = (src) => {
  const body = /export async function resolveStreamV4V\([\s\S]*?\n}\n/.exec(src)?.[0] ?? '';
  return [...body.matchAll(/await resolveRecipients\(([^)]*)\)/g)].map((m) => m[1]).join(' | ');
};
check(reads(live) === 'stream.payees', 'resolveStreamV4V reads an address for the payees and for nobody else', reads(live));
const withFallback = live.replace('const read = await resolveRecipients(stream.payees);', 'const read = await resolveRecipients(stream.payees);\n  await resolveRecipients([{ pubkey: stream.pubkey, weight: 1 }]);');
check(withFallback !== live && reads(withFallback) !== 'stream.payees', 'mutant: a second payee behind the host is caught');

/** `storage.profile` is for names, and the read index fills it: it names no payee. What the relays said is in `storage.payee`. */
const NAMES = /storage\s*\.\s*profile\s*\.\s*(?:get|all)\b/;
check(!NAMES.test(live), 'live-streams.ts reads no profile that is kept for names');
const fromNames = live.replace('const before = storage.payee.get(pubkey);', 'const before = storage.profile.get(pubkey);');
check(fromNames !== live && NAMES.test(fromNames), 'mutant: a payee from those is caught');
const keepers = sources.filter((f) => /storage\s*\.\s*payee\b/.test(readFileSync(f, 'utf8')));
check(keepers.join() === 'lib/nostr/live-streams.ts', 'one file reads and writes what the relays said about a payee', keepers.join(', '));

/** ⚡ zap reads the address at the press: no file that opens the dialog takes one off a profile it has. */
const OFF_PROFILE = /\blud(?:16|06):\s*[\w.?!]*\bprofile\b/;
const openers = sources.filter((f) => /<ZapDialog\s/.test(readFileSync(f, 'utf8')));
check(openers.length === 3 && !openers.some((f) => OFF_PROFILE.test(readFileSync(f, 'utf8'))), 'the three ⚡ zaps read the address, and take none off a card', openers.join(', '));
// A window that pays goes with the list that draws it, so a list opens it in the layout
// (docs/money-boosts.md, "A window that a list opened").
const BOOSTS = ['components/episode-detail-view.tsx', 'components/pay-windows.tsx', 'components/player.tsx'];
const drawers = sources.filter((f) => /<(?:BoostModal|NoteZap)\s/.test(readFileSync(f, 'utf8'))).sort();
check(drawers.join() === BOOSTS.join(), 'no list draws a boost window of its own: `openPayWindow` opens it', drawers.join(', '));
const card = readFileSync('components/note-zap.tsx', 'utf8');
const offCard = card.replace('lud16, lud06 }}', 'lud16: profile?.lud16, lud06: profile?.lud06 }}');
check(offCard !== card && OFF_PROFILE.test(offCard), 'mutant: the address of the card is caught');

check(/both\(\{ kinds: \[30311\], authors: \[\.\.\.LIVE_PLATFORMS\.keys\(\)\], '#p': \[pubkey\]/.test(live),
  'a /live/<npub> link asks for the platforms\' broadcasts by themselves');

const problems = importFreeProblems('lib/nostr/live-payees.ts', { allowBare: true });
check(problems.length === 0, 'live-payees.ts imports bare npm packages only');
if (problems.length) explainImportFree('lib/nostr/live-payees.ts', problems);

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
