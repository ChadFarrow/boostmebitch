// Pins the rule that decides, at sign-in, whether a Spark wallet comes back on
// its own: this device's "do not restore" mark against the backup's
// `["status","retired"]` tag (issue #736, lib/nostr/spark-backup-state.ts).
//
// Usage:
//   npm run check:sparkretired
//
// Run it after ANY edit to lib/nostr/spark-backup-state.ts, or to the sign-in
// restore in components/nostr-auth/index.tsx that calls it.
//
// WHY THIS EARNS A CHECK SCRIPT. OnlyBoosts opens the same Spark wallet this app
// does — the same derivation, the same kind:30078 backup — and marks the backup
// `["status","retired"]` when the user replaces or disconnects the wallet there.
// This app kept its own mark in one browser only, so a wallet the user turned off
// came back at the next sign-in on any other device, and with no other wallet
// there it PAID: the wrong wallet spends real sats, unattended. Both failure
// directions cost something:
//
//   - restoring a retired wallet is Reed's bug (an unchosen wallet pays);
//   - treating an OLD opt-out (written before the time was kept) as "time 0"
//     would let every untagged backup beat it, and bring back, at the next
//     sign-in, the wallet of everyone who disconnected Spark before this rule
//     shipped. That is the same bug, made by the fix.
//
// So the must-still-work half matters as much as the new half: an untagged
// backup with no mark still restores, an old opt-out still stays out, a manual
// "Restore from Nostr" after the tag still sticks on this device, and a newer
// untagged backup never overrules an opt-out while another wallet is connected.
//
// THE FIXTURES ARE WIRE SHAPES, not the structs the module parses them into: the
// two strings the device stores (`bmb:spark:opted_out:<npub>` and
// `bmb:spark:mark_at:<npub>`) and the raw kind:30078 event as OnlyBoosts writes
// it (starterWallet.js `backupTemplate` at ReedBTC/onlyboosts@751cab7: the `d`
// tag, then `["status","retired"]`). The content is a placeholder — these rules
// never decrypt, and no seed belongs in a test file.
//
// `naive()` is TODAY'S RULE before #736: restore unless this device stored '1',
// the backup's tag ignored. Every vector that `naive()` gets right is marked
// `{ alsoNaive: true }`, which is a CLAIM that the old behaviour must survive on
// that input (scripts/replay-vectors.mjs asserts it).
//
// THE WRITE HALF (#736, second PR). A press (Disconnect, a Spark replaced with
// another wallet, Restore from Nostr of a retired backup) republishes the
// backup's OWN content with the tag set or cleared. The coordinate is
// replaceable, so a wrong restamp destroys a backup for good, and the pure
// halves are pinned here: which backup a read resolves to (`newestBackup`),
// whether it is THIS device's to restamp (`sparkRestampVerdict` against the
// stored record), the restamped tags and `created_at`, and the record's own
// wire string (`bmb:spark:backup:<npub>`). Their `naive()` is the obvious
// version of each, and each obvious version is a way to lose a backup: stamp
// whatever the tag disagrees with (retires a wallet replaced elsewhere), rebuild
// the tags from scratch (strips another app's tag), take `now` as created_at (a
// slow clock loses the replace), take the first event that arrived (a grace read
// restamps a stale backup over a newer one).
//
// What this CANNOT pin is the wiring — that the sign-in reads the mark at the
// moment of the verdict, takes the derived wallet down only while it is still
// the running one, and never falls through to the backfill publish on a "no";
// that a restamp reads with no grace exit, writes only where the read was
// answered and signs only for the session it ran for. That is
// `npm run e2e:sparkretired`, against local relays.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module; a copy
// here would stay green while the shipping rule drifts. spark-backup-state.ts is
// importable by plain Node because it has NO imports — keep it that way.

import {
  formatSparkBackupRecord,
  isRetiredBackup,
  newestBackup,
  parseSparkBackupRecord,
  parseSparkMark,
  remoteStateOf,
  restampCreatedAt,
  restampTags,
  sparkRestampVerdict,
  sparkSignInVerdict,
  SPARK_RETIRED_TAG,
} from '../lib/nostr/spark-backup-state.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
const fail = (msg) => { console.error('  ✗ ' + msg); failures++; };
const ok = (msg) => console.log('  ok    ' + msg);

// A comparable rendering: NaN, Infinity and a throw are values too.
const show = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? `#${x}` : x));
const attempt = (fn) => { try { return show(fn()); } catch (e) { return `throw: ${e?.message ?? e}`; } };

// ── Wire fixtures ───────────────────────────────────────────────────────────
const D = 'boostmebitch:wallet:spark';
const CT = 'nip44-ciphertext-placeholder'; // never decrypted here
const T = 1764460800; // 2025-11-30T00:00:00Z, the backup's created_at (seconds)
const MS = T * 1000;
const backup = (createdAt, retired, extra = []) => ({
  id: 'e'.repeat(64),
  kind: 30078,
  created_at: createdAt,
  tags: [['d', D], ...extra, ...(retired ? [['status', 'retired']] : [])],
  content: CT,
});
const tombstone = { id: 'f'.repeat(64), kind: 30078, created_at: T, tags: [['d', D]], content: '' };
// The write half's fixtures. Ids and fingerprints are 64 hex chars, as stored.
const ID_A = 'a'.repeat(64);   // the backup this device's wallet came from
const ID_B = 'b'.repeat(64);   // the same content, restamped by another app
const ID_C = 'c'.repeat(64);   // another wallet's backup
const FP_A = '1'.repeat(64);   // sha256 of this wallet's ciphertext
const FP_C = '2'.repeat(64);   // sha256 of another wallet's ciphertext
const ev = (id, createdAt, retired, extra = []) => ({ ...backup(createdAt, retired, extra), id });
const REC_A = `${ID_A}:${FP_A}`; // bmb:spark:backup:<npub>, as stored

// ── The deliberately old rule ───────────────────────────────────────────────
function naive(v) {
  const a = v.args;
  switch (v.kind) {
    // Before #736: the device's '1' alone decides, and the backup is ignored.
    case 'signin': return { restore: a.mark[0] !== '1', adopt: null, retiredWithheld: false };
    // The obvious loose match: any tag that mentions it.
    case 'retired': return JSON.stringify(a.event?.tags ?? []).includes('retired');
    // The obvious parse: Number() of whatever is stored.
    case 'mark': return a[0] === '1' || a[0] === '0' ? { out: a[0] === '1', at: Number(a[1]) } : null;
    // The obvious reading: tag and created_at as they come, tombstone or not.
    case 'remote': return { retired: isRetiredBackup(a), at: a.created_at };
    // The obvious restamp: whenever the tag says the opposite, whoever's it is.
    case 'restamp':
      if (!a.event?.content) return 'absent';
      return isRetiredBackup(a.event) === a.retired ? 'same' : 'stamp';
    // The obvious tags: rebuilt from scratch.
    case 'tags': return [['d', D], ...(a.retired ? [['status', 'retired']] : [])];
    // The obvious time: now.
    case 'createdAt': return Math.floor(a.now);
    // The obvious parse: split on the colon.
    case 'record': return a.raw ? { id: a.raw.split(':')[0], fp: a.raw.split(':')[1] } : null;
    // The obvious pick: the first event that arrived, as a grace read keeps it.
    case 'newest': return a.events[0] ?? null;
    default: throw new Error(`no kind ${v.kind}`);
  }
}

function real(v) {
  const a = v.args;
  switch (v.kind) {
    case 'signin':
      return sparkSignInVerdict(parseSparkMark(a.mark[0], a.mark[1]), remoteStateOf(a.event), { otherWallet: a.otherWallet });
    case 'retired': return isRetiredBackup(a.event);
    case 'mark': return parseSparkMark(a[0], a[1]);
    case 'remote': return remoteStateOf(a);
    case 'restamp': return sparkRestampVerdict(a.event, a.fp, parseSparkBackupRecord(a.record), a.retired);
    case 'tags': return restampTags(a.tags, D, a.retired);
    case 'createdAt': return restampCreatedAt(a.read, a.now);
    case 'record': return parseSparkBackupRecord(a.raw);
    case 'newest': return newestBackup(a.events);
    default: throw new Error(`no kind ${v.kind}`);
  }
}

const NONE = [null, null];
const restore = { restore: true, adopt: null, retiredWithheld: false };
const stayOut = { restore: false, adopt: null, retiredWithheld: false };

const vectors = [
  // ── The sign-in verdict, from the wire ────────────────────────────────────
  { kind: 'signin', label: 'no mark, no backup: the device decides (restore)',
    args: { mark: NONE, event: null }, expect: restore, alsoNaive: true },
  { kind: 'signin', label: 'no mark, untagged backup: restores, as before',
    args: { mark: NONE, event: backup(T, false) }, expect: restore, alsoNaive: true },
  { kind: 'signin', label: 'no mark, empty tombstone: the device decides (restore)',
    args: { mark: NONE, event: tombstone }, expect: restore, alsoNaive: true },
  { kind: 'signin', label: "Reed's bug: no mark, RETIRED backup does not restore and is adopted",
    args: { mark: NONE, event: backup(T, true) },
    expect: { restore: false, adopt: { out: true, at: MS }, retiredWithheld: true } },
  { kind: 'signin', label: 'a retired backup from OnlyBoosts with a foreign tag is still retired',
    args: { mark: NONE, event: backup(T, true, [['client', 'onlyboosts']]) },
    expect: { restore: false, adopt: { out: true, at: MS }, retiredWithheld: true } },
  { kind: 'signin', label: "an old opt-in ('0', no time) loses to a retired backup",
    args: { mark: ['0', null], event: backup(T, true) },
    expect: { restore: false, adopt: { out: true, at: MS }, retiredWithheld: true } },
  { kind: 'signin', label: "an old opt-out ('1', no time) beats a newer UNTAGGED backup",
    args: { mark: ['1', null], event: backup(T, false) }, expect: stayOut, alsoNaive: true },
  { kind: 'signin', label: "an old opt-out with a retired backup stays out and says so",
    args: { mark: ['1', null], event: backup(T, true) },
    expect: { restore: false, adopt: null, retiredWithheld: true } },
  { kind: 'signin', label: 'a timed opt-out loses to a NEWER untagged backup (reopened elsewhere)',
    args: { mark: ['1', String(MS - 60_000)], event: backup(T, false) },
    expect: { restore: true, adopt: { out: false, at: MS }, retiredWithheld: false } },
  { kind: 'signin', label: 'a timed opt-out keeps a newer untagged backup down while another wallet is connected',
    args: { mark: ['1', String(MS - 60_000)], event: backup(T, false), otherWallet: true }, expect: stayOut, alsoNaive: true },
  { kind: 'signin', label: 'a timed opt-out beats an OLDER untagged backup',
    args: { mark: ['1', String(MS + 60_000)], event: backup(T, false) }, expect: stayOut, alsoNaive: true },
  { kind: 'signin', label: 'a timed opt-out with an older retired backup stays out and says so',
    args: { mark: ['1', String(MS + 60_000)], event: backup(T, true) },
    expect: { restore: false, adopt: null, retiredWithheld: true } },
  { kind: 'signin', label: 'a manual restore AFTER the tag sticks on this device',
    args: { mark: ['0', String(MS + 60_000)], event: backup(T, true) }, expect: restore, alsoNaive: true },
  { kind: 'signin', label: 'a tie goes to the device, never to a coin toss',
    args: { mark: ['0', String(MS)], event: backup(T, true) }, expect: restore, alsoNaive: true },
  { kind: 'signin', label: 'a retirement NEWER than the manual restore wins',
    args: { mark: ['0', String(MS - 60_000)], event: backup(T, true) },
    expect: { restore: false, adopt: { out: true, at: MS }, retiredWithheld: true } },
  { kind: 'signin', label: 'a corrupt mark time reads as no time: an opt-out still beats every untagged backup',
    args: { mark: ['1', 'NaN'], event: backup(T, false) }, expect: stayOut, alsoNaive: true },
  { kind: 'signin', label: 'a corrupt mark time on an opt-in loses to a retired backup',
    args: { mark: ['0', '12abc'], event: backup(T, true) },
    expect: { restore: false, adopt: { out: true, at: MS }, retiredWithheld: true } },

  // ── The tag, exactly ─────────────────────────────────────────────────────
  { kind: 'retired', label: 'the tag as OnlyBoosts writes it', args: { event: backup(T, true) }, expect: true, alsoNaive: true },
  { kind: 'retired', label: 'no tags at all', args: { event: { created_at: T, content: CT } }, expect: false, alsoNaive: true },
  { kind: 'retired', label: 'a hashtag "retired" is not the mark', args: { event: backup(T, false, [['t', 'retired']]) }, expect: false },
  { kind: 'retired', label: 'a different status value is not the mark', args: { event: backup(T, false, [['status', 'retired-soon']]) }, expect: false },
  { kind: 'retired', label: 'the words reversed are not the mark', args: { event: backup(T, false, [['retired', 'status']]) }, expect: false },

  // ── This device's stored mark ─────────────────────────────────────────────
  { kind: 'mark', label: 'an opt-out with its time', args: ['1', String(MS)], expect: { out: true, at: MS }, alsoNaive: true },
  { kind: 'mark', label: 'an opt-out from before the time was kept has NO time, never 0', args: ['1', null], expect: { out: true, at: null } },
  { kind: 'mark', label: 'a non-integer time reads as no time, never NaN', args: ['0', '12abc'], expect: { out: false, at: null } },
  { kind: 'mark', label: 'an empty time reads as no time', args: ['1', ''], expect: { out: true, at: null } },
  { kind: 'mark', label: 'a negative time reads as no time', args: ['1', '-5'], expect: { out: true, at: null } },
  { kind: 'mark', label: 'nothing stored is no opinion', args: [null, String(MS)], expect: null, alsoNaive: true },
  { kind: 'mark', label: 'a value that is not 1 or 0 is no opinion', args: ['true', String(MS)], expect: null, alsoNaive: true },

  // ── The backup as a state ─────────────────────────────────────────────────
  { kind: 'remote', label: 'created_at is SECONDS on the wire and ms here', args: backup(T, true), expect: { retired: true, at: MS } },
  { kind: 'remote', label: 'an empty tombstone is no backup', args: tombstone, expect: null },
  { kind: 'remote', label: 'no event is no backup', args: null, expect: null },

  // ── The write half: may this device restamp the backup? ──
  { kind: 'restamp', label: 'Disconnect: this wallet\'s untagged backup is stamped retired',
    args: { event: ev(ID_A, T, false), fp: FP_A, record: REC_A, retired: true }, expect: 'stamp', alsoNaive: true },
  { kind: 'restamp', label: 'Restore: this wallet\'s retired backup is stamped back',
    args: { event: ev(ID_A, T, true), fp: FP_A, record: REC_A, retired: false }, expect: 'stamp', alsoNaive: true },
  { kind: 'restamp', label: 'restamped by OnlyBoosts since (new id, same content): still this wallet\'s',
    args: { event: ev(ID_B, T + 60, false), fp: FP_A, record: REC_A, retired: true }, expect: 'stamp', alsoNaive: true },
  { kind: 'restamp', label: 'replaced by ANOTHER wallet since: never retire the wallet the user now uses',
    args: { event: ev(ID_C, T + 60, false), fp: FP_C, record: REC_A, retired: true }, expect: 'not-ours' },
  { kind: 'restamp', label: 'another wallet\'s retired backup is never reopened from here',
    args: { event: ev(ID_C, T + 60, true), fp: FP_C, record: REC_A, retired: false }, expect: 'not-ours' },
  { kind: 'restamp', label: 'no record of this wallet\'s backup: never stamp on a guess',
    args: { event: ev(ID_A, T, false), fp: FP_A, record: null, retired: true }, expect: 'unknown' },
  { kind: 'restamp', label: 'a corrupt record is no record',
    args: { event: ev(ID_A, T, false), fp: FP_A, record: `${ID_A}:${FP_A}:x`, retired: true }, expect: 'unknown' },
  { kind: 'restamp', label: 'already retired: nothing to write',
    args: { event: ev(ID_A, T, true), fp: FP_A, record: REC_A, retired: true }, expect: 'same', alsoNaive: true },
  { kind: 'restamp', label: 'no backup: nothing to mark',
    args: { event: null, fp: null, record: REC_A, retired: true }, expect: 'absent', alsoNaive: true },
  { kind: 'restamp', label: 'an empty tombstone: nothing to mark',
    args: { event: tombstone, fp: null, record: REC_A, retired: true }, expect: 'absent', alsoNaive: true },

  // ── The restamped tags ──
  { kind: 'tags', label: 'retiring a backup this app wrote gives OnlyBoosts\' exact template',
    args: { tags: [['d', D]], retired: true }, expect: [['d', D], ['status', 'retired']], alsoNaive: true },
  { kind: 'tags', label: 'reopening drops the tag and nothing else',
    args: { tags: [['d', D], ['status', 'retired']], retired: false }, expect: [['d', D]], alsoNaive: true },
  { kind: 'tags', label: 'another app\'s tag survives a restamp, in place, after d',
    args: { tags: [['d', D], ['client', 'OnlyBoosts'], ['status', 'retired']], retired: false }, expect: [['d', D], ['client', 'OnlyBoosts']] },
  { kind: 'tags', label: 'a stray d or status is never doubled',
    args: { tags: [['status', 'active'], ['d', D], ['d', 'other']], retired: true }, expect: [['d', D], ['status', 'retired']], alsoNaive: true },

  // ── The restamped created_at ──
  { kind: 'createdAt', label: 'normally the restamp is now',
    args: { read: T, now: T + 3600.7 }, expect: T + 3600, alsoNaive: true },
  { kind: 'createdAt', label: 'a clock behind the writer still beats the read backup by a second',
    args: { read: T, now: T - 300 }, expect: T + 1 },
  { kind: 'createdAt', label: 'the same second is a coin toss on the id, so one more',
    args: { read: T, now: T + 0.4 }, expect: T + 1 },

  // ── The record's wire string ──
  { kind: 'record', label: 'id and fingerprint, as stored',
    args: { raw: REC_A }, expect: { id: ID_A, fp: FP_A }, alsoNaive: true },
  { kind: 'record', label: 'nothing stored is no record',
    args: { raw: null }, expect: null, alsoNaive: true },
  { kind: 'record', label: 'a short id is no record, never a prefix match',
    args: { raw: `${ID_A.slice(0, 8)}:${FP_A}` }, expect: null },
  { kind: 'record', label: 'upper-case hex is not what this app writes',
    args: { raw: `${ID_A.toUpperCase()}:${FP_A}` }, expect: null },
  { kind: 'record', label: 'a third field is no record',
    args: { raw: `${REC_A}:x` }, expect: null },

  // ── Which backup a read resolves to ──
  { kind: 'newest', label: 'a slow relay\'s newer backup wins over the one that arrived first',
    args: { events: [ev(ID_A, T, false), ev(ID_C, T + 60, false)] }, expect: ev(ID_C, T + 60, false) },
  { kind: 'newest', label: 'a tie keeps the LOWER id, as NIP-01 relays do',
    args: { events: [ev(ID_B, T, false), ev(ID_A, T, false)] }, expect: ev(ID_A, T, false) },
  { kind: 'newest', label: 'one event is that event',
    args: { events: [ev(ID_A, T, false)] }, expect: ev(ID_A, T, false), alsoNaive: true },
  { kind: 'newest', label: 'none is none',
    args: { events: [] }, expect: null, alsoNaive: true },
];

// ── Each vector against the shipping module ─────────────────────────────────
console.log('Each vector against lib/nostr/spark-backup-state.ts');
for (const v of vectors) {
  const got = attempt(() => real(v));
  const want = show(v.expect);
  if (got !== want) fail(`"${v.label}": got ${got}, want ${want}`);
  else ok(v.label);
}

// ── Each vector against the old rule ────────────────────────────────────────
console.log('\nEach vector against naive() — the rule before #736');
replayVectors({ vectors, invoke: (which, v) => attempt(() => (which === 'real' ? real(v) : naive(v))), fail });

// ── The tag must be OnlyBoosts' exact pair ──────────────────────────────────
console.log('\nThe wire tag');
if (show(SPARK_RETIRED_TAG) !== show(['status', 'retired'])) fail(`SPARK_RETIRED_TAG is ${show(SPARK_RETIRED_TAG)}, not ["status","retired"]`);
else ok('SPARK_RETIRED_TAG is ["status","retired"], as OnlyBoosts writes and reads it');

// ── The record round-trips ──────────────────────────────────────────────────
console.log('\nThe record');
{
  const rec = { id: ID_A, fp: FP_A };
  const back = parseSparkBackupRecord(formatSparkBackupRecord(rec));
  if (show(back) !== show(rec)) fail(`format/parse does not round-trip: ${show(back)}`);
  else ok('formatSparkBackupRecord and parseSparkBackupRecord round-trip');
}

// ── The module must stay loadable under plain Node ──────────────────────────
console.log('\nThe module');
{
  const path = 'lib/nostr/spark-backup-state.ts';
  const problems = importFreeProblems(path);
  if (problems.length) {
    explainImportFree(path, problems);
    failures++;
  } else ok(`${path} is import-free`);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
