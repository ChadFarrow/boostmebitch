// `npm run check:boostrelay` — pins lib/nostr/boost-relay.ts: a boost note also
// goes to relay.onlyboosts.social, and nothing else does.
//
// WHAT BREAKS IF THIS GOES WRONG, in both directions, and nothing on screen says so:
//   - the relay gets INTO `DEFAULT_RELAYS` (or the profile or live sets): it
//     refuses a repost, a clip and a playlist, so each counts one relay that always
//     says no; it keeps a reply to a podcast note as if it were a boost; and each
//     read asks one more relay;
//   - a boost surface stops sending there: the note still posts, "Published to 4/4"
//     still shows, and onlyboosts.social finds it later or never;
//   - a test's own relay list gets it: a test note is counted as a real boost.
//
// `naive()` is the obvious first version: always add the relay. The half below the
// vectors is a SOURCE SCAN, because the modules that publish touch `window`; the
// behaviour is `npm run e2e:boostrelay`.

import { readFileSync } from 'node:fs';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';

const LEAF = 'lib/nostr/boost-relay.ts';
const problems = importFreeProblems(LEAF);
if (problems.length) {
  explainImportFree(LEAF, problems);
  process.exit(1);
}
const { BOOST_NOTE_RELAY, boostRelayBeside } = await import('../lib/nostr/boost-relay.ts');

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg, cond) => (cond ? console.log(`  ok    ${msg}`) : fail(msg));
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

ok('the address is the one Chad named', BOOST_NOTE_RELAY === 'wss://relay.onlyboosts.social');

// ── The rule ─────────────────────────────────────────────────────────────────
const FOUR = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
const OWN = Array.from({ length: 20 }, (_, i) => `wss://own-${i}.example`);
const vectors = [
  { label: 'the defaults get it beside them', args: [FOUR, false], want: BOOST_NOTE_RELAY, alsoNaive: true },
  { label: 'a full list of 20 gets it beside them, and loses none', args: [OWN, false], want: BOOST_NOTE_RELAY, alsoNaive: true },
  { label: 'a lookalike host is not it', args: [['wss://relay.onlyboosts.social.example'], false], want: BOOST_NOTE_RELAY, alsoNaive: true },
  { label: 'a named list is the whole list', args: [['ws://127.0.0.1:7447'], true], want: null },
  { label: 'a person who lists it gets one copy', args: [[...FOUR, 'wss://relay.onlyboosts.social'], false], want: null },
  { label: '...also with a slash and capitals', args: [['wss://Relay.OnlyBoosts.social/'], false], want: null },
];
const naive = () => BOOST_NOTE_RELAY;
for (const v of vectors) {
  const before = JSON.stringify(v.args);
  ok(v.label, boostRelayBeside(...v.args) === v.want && JSON.stringify(v.args) === before);
}
replayVectors({ vectors, fail, invoke: (which, v) => String((which === 'real' ? boostRelayBeside : naive)(...v.args)) });

// ── It is in no general relay list ───────────────────────────────────────────
for (const [file, name] of [
  ['lib/nostr/relays.ts', 'DEFAULT_RELAYS'],
  ['lib/nostr/relays.ts', 'PROFILE_RELAYS'],
  ['lib/nostr/live-streams.ts', 'LIVE_STREAM_RELAYS'],
]) {
  const block = new RegExp(`const ${name}[^=]*= ([\\s\\S]*?\\])`).exec(src(file))?.[1];
  ok(`found ${name}`, /wss:\/\//.test(block ?? ''));
  ok(`${name} does not hold it`, !!block && !/onlyboosts|BOOST_NOTE_RELAY/i.test(block));
}

// ── Both paths send it, from both modals ─────────────────────────────────────
const notes = src('lib/nostr/boost-notes.ts');
for (const fn of ['publishBoostNote', 'publishBoostNoteViaSite']) {
  const body = new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n}\\n`).exec(notes)?.[0] ?? '';
  ok(`${fn} sends the note there, and does not wait for it`, /void sendToBoostRelay\(/.test(body));
}
for (const file of ['components/boost-modal/index.tsx', 'components/boost-all-modal.tsx']) {
  const call = /await publishBoostNote\(\s*\{[\s\S]*?\}/.exec(src(file))?.[0] ?? '';
  ok(`${file}: the self-signed note names its author`, /author: identity/.test(call));
  ok(`${file}: ...and no relay list, which would be the whole list`, !!call && !/\brelays\b/.test(call));
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
