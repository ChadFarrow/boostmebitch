// `npm run check:boostrelay` — pins lib/nostr/boost-relay.ts: a boost note goes to
// relay.onlyboosts.social FIRST, then to the person's relays and to Chad's own relay,
// and, but for the synced queue and the quiet records (3369) to the first one, nothing else
// goes to those two.
//
// WHAT BREAKS IF THIS GOES WRONG, in both directions, and nothing on screen says so:
//   - the relay gets INTO `DEFAULT_RELAYS` (or the profile or live sets): it
//     refuses a repost, a clip and a playlist, so each counts one relay that always
//     says no; it keeps a reply to a podcast note as if it were a boost; and each
//     read asks one more relay;
//   - a boost surface stops sending there: the note still posts, "Published to 4/4"
//     still shows, and onlyboosts.social finds it later or never;
//   - a test's own relay list gets it: a test note is counted as a real boost;
//   - the order is lost, and onlyboosts.social hears of a boost last (Chad, 2026-12-21);
//   - the first relay is down and the others wait for it: the boost note is late or gone;
//   - the results come back in another order: the screen names the wrong relay as failed.
//
// `naive()` is the obvious first version: always add both. `naiveSend()` is what shipped
// before the order: everything at once, the two beside not counted. The half below the
// vectors is a SOURCE SCAN, because the modules that publish touch `window`; the
// behaviour is `npm run e2e:boostrelay`.

import './no-public-relays.mjs'; // first; every send here is a stand-in, so it has nothing to refuse
import { readFileSync, readdirSync } from 'node:fs';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';

const LEAF = 'lib/nostr/boost-relay.ts';
const problems = importFreeProblems(LEAF);
if (problems.length) {
  explainImportFree(LEAF, problems);
  process.exit(1);
}
const { bare, BOOST_NOTE_RELAY, OWNER_RELAY, BOOST_FIRST_WAIT_MS, boostRelaysBeside, sendBoostNote } = await import('../lib/nostr/boost-relay.ts');

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg, cond) => (cond ? console.log(`  ok    ${msg}`) : fail(msg));
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

ok('the addresses are the ones Chad named', BOOST_NOTE_RELAY === 'wss://relay.onlyboosts.social' && OWNER_RELAY === 'wss://chadf.nostr1.com');
const BOTH = [BOOST_NOTE_RELAY, OWNER_RELAY];

// ── One spelling per relay, in no time: the event of a stranger names relays too ──
for (const [url, one] of [['wss://NOS.LOL:443/', 'wss://nos.lol'], ['wss://a.example//', 'wss://a.example'], ['wss://a.example/x//y//#1', 'wss://a.example/x//y'], ['no address/', 'no address/']]) ok(`${url} is ${one}`, bare(url) === one);
const long = `wss://a.example/${'/'.repeat(60_000)}x`;
const from = performance.now();
ok('a row of 60,000 slashes stays as it is, in less than 50 ms', bare(long) === long && performance.now() - from < 50); // `/\/+$/` takes 1,300 ms
ok('...and goes when it ends the address, in the same time', bare(long.slice(0, -1)) === 'wss://a.example' && performance.now() - from < 100);

// ── The rule ─────────────────────────────────────────────────────────────────
const FOUR = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
const OWN = Array.from({ length: 20 }, (_, i) => `wss://own-${i}.example`);
const vectors = [
  { label: 'the defaults get both beside them', args: [FOUR, false], want: BOTH, alsoNaive: true },
  { label: 'a full list of 20 gets both beside them, and loses none', args: [OWN, false], want: BOTH, alsoNaive: true },
  { label: 'a lookalike host is not it', args: [['wss://relay.onlyboosts.social.example'], false], want: BOTH, alsoNaive: true },
  { label: 'a named list is the whole list', args: [['ws://127.0.0.1:7447'], true], want: [] },
  { label: 'a person who lists one gets the other beside', args: [[...FOUR, 'wss://relay.onlyboosts.social'], false], want: [OWNER_RELAY] },
  { label: '...also with a slash and capitals', args: [['wss://Relay.OnlyBoosts.social/'], false], want: [OWNER_RELAY] },
  { label: 'a person who lists both gets no second copy', args: [[...FOUR, ...BOTH], false], want: [] },
];
const naive = () => BOTH;
for (const v of vectors) {
  const before = JSON.stringify(v.args);
  ok(v.label, String(boostRelaysBeside(...v.args)) === String(v.want) && JSON.stringify(v.args) === before);
}
replayVectors({ vectors, fail, invoke: (which, v) => String((which === 'real' ? boostRelaysBeside : naive)(...v.args)) });

// ── The order, and what happens when the first relay is bad ───────────────────
// Scripted relays, no socket. Each run keeps a LOG of what happened, and the tests read its
// order, never a clock: Node fires timers by their deadline also on a loaded machine.
const WAIT = 120; // stands in for BOOST_FIRST_WAIT_MS, so the run is short
const LISTED = 'wss://Relay.OnlyBoosts.social/';
ok('the wait for the first relay is short, and not zero', BOOST_FIRST_WAIT_MS > 0 && BOOST_FIRST_WAIT_MS <= 1000);

function naiveSend(relays, exact, io) {
  for (const url of boostRelaysBeside(relays, exact)) io.publish([url])[0].catch((e) => io.besideFailed(url, e));
  return io.publish([...relays]);
}
/** One note through `send`. `answers[url]`: [ms, 'ok' or a refusal]; null never answers; the default is 'ok' in 5 ms. */
async function drive(send, { relays, exact = false, answers = {} }) {
  const log = []; const beside = [];
  // Set before `send` sets its own timer of the same length, so it fires first.
  const over = new Promise((resolve) => setTimeout(() => { log.push('wait over'); resolve(); }, WAIT));
  const io = {
    open: (url) => log.push(`open ${url}`),
    publish: (urls) => urls.map((url) => {
      log.push(`send ${url}`);
      const answer = url in answers ? answers[url] : [5, 'ok'];
      return new Promise((resolve, reject) => {
        if (!answer) return;
        setTimeout(() => {
          log.push(`answer ${url}`);
          if (answer[1] === 'ok') resolve(url);
          else reject(new Error(answer[1]));
        }, answer[0]);
      });
    }),
    besideFailed: (url, e) => beside.push(`${url} ${e.message}`),
  };
  const counted = Promise.all(send(relays, exact, io, WAIT).map((p) => p.then((url) => `ok ${url}`, (e) => `no ${e.message}`)));
  await over;
  await new Promise((r) => setTimeout(r, WAIT)); // a second copy, or a late answer, comes now
  return { log, beside, counted: await Promise.race([counted, 'still waiting']) };
}
const okAll = (relays) => String(relays.map((url) => `ok ${url}`));
const sends = (r) => r.log.filter((x) => x.startsWith('send ')).map((x) => x.slice(5));
const wentTo = (r, urls) => String(sends(r).sort()) === String([...urls].sort()); // one copy each
/** The first relay is asked before all else, and each of the others is sent to AFTER `from` and before `to`. */
const othersBetween = (r, from, to, first = BOOST_NOTE_RELAY) => {
  const [after, before] = [r.log.indexOf(from), to ? r.log.indexOf(to) : r.log.length];
  return after > 0 && before > 0 && r.log[0] === `send ${first}`
    && sends(r).slice(1).every((url) => r.log.indexOf(`send ${url}`) > after && r.log.indexOf(`send ${url}`) < before);
};
const ANSWERED = `answer ${BOOST_NOTE_RELAY}`;
const SIX = [...FOUR, BOOST_NOTE_RELAY, OWNER_RELAY];
const FIVE = [FOUR[0], LISTED, ...FOUR.slice(1)];

const scenarios = [
  { label: 'it answers: the others go after the answer, not after the wait',
    run: { relays: FOUR, answers: { [BOOST_NOTE_RELAY]: [40, 'ok'] } },
    test: (r) => othersBetween(r, ANSWERED, 'wait over') && wentTo(r, SIX) && String(r.counted) === okAll(FOUR) },
  { label: 'it refuses: the others go at once, and the refusal is not counted',
    run: { relays: FOUR, answers: { [BOOST_NOTE_RELAY]: [40, 'blocked: e2e'] } },
    test: (r) => othersBetween(r, ANSWERED, 'wait over') && wentTo(r, SIX) && String(r.counted) === okAll(FOUR) && String(r.beside) === `${BOOST_NOTE_RELAY} blocked: e2e` },
  { label: 'it never answers: the others go when the wait ends, and the result does not hang',
    run: { relays: FOUR, answers: { [BOOST_NOTE_RELAY]: null } },
    test: (r) => othersBetween(r, 'wait over') && wentTo(r, SIX) && String(r.counted) === okAll(FOUR) },
  { label: 'it answers after the wait: the others did not wait for it, and nobody gets a second copy',
    run: { relays: FOUR, answers: { [BOOST_NOTE_RELAY]: [WAIT + 40, 'ok'] } },
    test: (r) => othersBetween(r, 'wait over', ANSWERED) && wentTo(r, SIX) && String(r.counted) === okAll(FOUR) },
  { label: 'the sockets of the others open while it is asked',
    run: { relays: FOUR, answers: { [BOOST_NOTE_RELAY]: [40, 'ok'] } },
    test: (r) => [...FOUR, OWNER_RELAY].every((u) => r.log.includes(`open ${u}`) && r.log.indexOf(`open ${u}`) < r.log.indexOf(ANSWERED)) },
  { label: 'a person who lists it: first, one copy, and counted in its own place',
    run: { relays: FIVE, answers: { [LISTED]: [40, 'ok'], [FOUR[2]]: [5, 'full'] } },
    test: (r) => othersBetween(r, `answer ${LISTED}`, 'wait over', LISTED) && wentTo(r, [...FIVE, OWNER_RELAY])
      && String(r.counted) === String([`ok ${FOUR[0]}`, `ok ${LISTED}`, `ok ${FOUR[1]}`, 'no full', `ok ${FOUR[3]}`]) },
  { label: 'a person who lists it in four spellings: still one copy, and no result is left open',
    run: { relays: [...FIVE, BOOST_NOTE_RELAY, `${BOOST_NOTE_RELAY}:443`, `${BOOST_NOTE_RELAY}/#x`], answers: { [LISTED]: [40, 'ok'] } },
    test: (r) => othersBetween(r, `answer ${LISTED}`, 'wait over', LISTED) && wentTo(r, [...FIVE, OWNER_RELAY])
      && String(r.counted) === String([...FIVE, LISTED, LISTED, LISTED].map((u) => `ok ${u}`)) },
  { label: 'one of the others refuses: the result is in ITS place', alsoNaive: true,
    run: { relays: FOUR, answers: { [FOUR[1]]: [5, 'full'], [OWNER_RELAY]: [5, 'not on the list'] } },
    test: (r) => String(r.counted) === String([`ok ${FOUR[0]}`, 'no full', `ok ${FOUR[2]}`, `ok ${FOUR[3]}`]) && String(r.beside) === `${OWNER_RELAY} not on the list` },
  { label: 'a named list is the whole list, at once, and nothing opens', alsoNaive: true,
    run: { relays: FOUR, exact: true },
    test: (r) => String(r.log.slice(0, 4)) === String(FOUR.map((u) => `send ${u}`)) && wentTo(r, FOUR) && !r.log.some((x) => x.startsWith('open ')) && String(r.counted) === okAll(FOUR) },
];
const driven = await Promise.all(scenarios.flatMap((s) => [drive(sendBoostNote, s.run), drive(naiveSend, s.run)]));
scenarios.forEach((s, i) => {
  ok(s.label, s.test(driven[2 * i]));
  if (s.alsoNaive) ok('...as before the order', s.test(driven[2 * i + 1]));
  else ok('...and "all at once" fails this', !s.test(driven[2 * i + 1]));
});

// ── It is in no general relay list ───────────────────────────────────────────
for (const [file, name] of [
  ['lib/nostr/relays.ts', 'DEFAULT_RELAYS'],
  ['lib/nostr/relays.ts', 'PROFILE_RELAYS'],
  ['lib/nostr/live-streams.ts', 'LIVE_STREAM_RELAYS'],
]) {
  const block = new RegExp(`const ${name}[^=]*= ([\\s\\S]*?\\])`).exec(src(file))?.[1];
  ok(`found ${name}`, /wss:\/\//.test(block ?? ''));
  ok(`${name} holds neither`, !!block && !/onlyboosts|BOOST_NOTE_RELAY|chadf|OWNER_RELAY/i.test(block));
}

// ── Both paths send it in that order, from both modals, and nothing else does ─
const notes = src('lib/nostr/boost-notes.ts');
for (const fn of ['publishBoostNote', 'publishBoostNoteViaSite']) {
  const body = new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n}\\n`).exec(notes)?.[0] ?? '';
  ok(`${fn} sends the note in that order`, /\bboostSend\(relays, /.test(body));
  ok('...and opens the first socket before the signature', /openBoostRelay\([\s\S]*(signAndPublish|signSiteNote)\(/.test(body));
}
const others = readdirSync(new URL('../lib/nostr/', import.meta.url)).filter((f) => f !== 'boost-notes.ts' && f !== 'boost-relay.ts');
ok('no other kind of event has an order', others.length > 40 && others.every((f) => !/\b(sendBoostNote|boostSend)\(/.test(src(`lib/nostr/${f}`))));
for (const file of ['components/boost-modal/index.tsx', 'components/boost-all-modal.tsx']) {
  const call = /await publishBoostNote\(\s*\{[\s\S]*?\}/.exec(src(file))?.[0] ?? '';
  ok(`${file}: the self-signed note names its author`, /author: identity/.test(call));
  ok(`${file}: ...and no relay list, which would be the whole list`, !!call && !/\brelays\b/.test(call));
}

// ── The boost reads ask it beside the main read, in one place ────────────────
const reads = src('lib/nostr/discover.ts').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''); // no comments
const ask = /function askBoostRelay\([\s\S]*?\n}\n/.exec(reads)?.[0] ?? '';
ok('askBoostRelay asks it by itself, in no union', /collectEventsByAuthors\(pool, \[BOOST_NOTE_RELAY\], filter,/.test(ask));
ok('...and no other code of the reads names it', reads.replace(ask, '').match(/BOOST_NOTE_RELAY/g)?.length === 1);
ok('e2e:yield maps it, so that run does not dial the real one', src('scripts/e2e-yield.mjs').includes("'relay.onlyboosts.social'"));

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
