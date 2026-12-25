// Pins lib/nostr/relay-reach.ts: the words for a remote signer whose relays do
// not answer, and which relays a new nostrconnect:// pairing names.
//
//   npm run check:relayreach
//
// THE REPORT (#1042, 2026-12-24): "bunker connect failed" on an iPhone, for a
// link whose one relay was down. The reasons were in `AggregateError.errors`,
// whose MESSAGE is empty in WebKit, so the sheet showed its fallback words.
//
// The naive versions are replayed at the end of parts 4 and 5: they must fail.
// If a vector fails, fix the code — never edit the vector to match.

import { noRelayText, relayHost, relaysThatAnswer } from '../lib/nostr/relay-reach.ts';
import { getErrorMessage, SIGNER_NO_ANSWER_TEXT } from '../lib/util.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failures++; console.error(`  FAIL  ${name}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`); }
  else console.log(`  ok    ${name}`);
}

const ADVICE = 'Check your connection. If it is fine, choose another relay in your signer and make a new link.';
// As WebKit makes it: the reasons, and no message.
const all = (...errors) => new AggregateError(errors);
const GONE = 'connection timed out';
const ERRORED = 'websocket error';
const A = 'wss://offchain.pub';
const B = 'wss://nos.lol/';
const C = 'wss://relay.example:8443/path?token=s3cr3t';

console.log('\n1. A relay is named by its host, never by the rest of its address');
check('a plain address', relayHost(A), 'offchain.pub');
check('the path and the query stay out', relayHost(C), 'relay.example:8443');
check('a name and a password stay out', relayHost('wss://user:s3cr3t@relay.example'), 'relay.example');
check('not an address', relayHost('not a url'), 'an address that is not valid');
check('a very long host is cut', relayHost(`wss://${'a'.repeat(63)}.${'b'.repeat(63)}.com`).length, 60);

console.log('\n2. No relay took the request: the sentence names them');
check('#1042: one relay, down', noRelayText(all(GONE), [A]),
  `No answer from the relay offchain.pub. Your signer’s link has no other relay. ${ADVICE}`);
check('two, both down', noRelayText(all(GONE, ERRORED), [A, B]), `No answer from the relays offchain.pub and nos.lol. ${ADVICE}`);
check('one down, one says no', noRelayText(all(GONE, new Error('blocked: kind 24133')), [A, B]),
  `No answer from the relay offchain.pub. The relay nos.lol refused the request. ${ADVICE}`);
check('one, and it says no', noRelayText(all(new Error('auth-required: sign in')), [B]),
  `The relay nos.lol refused the request. Your signer’s link has no other relay. ${ADVICE}`);
check('a relay that never confirmed is silent, not a refusal', noRelayText(all(new Error('publish timed out')), [A]).startsWith('No answer from'), true);
check('a dropped connection too', noRelayText(all(new Error('relay connection closed')), [A]).startsWith('No answer from'), true);
check('an address the browser will not open is no refusal of the relay',
  noRelayText(all(new DOMException('The operation is insecure.', 'SecurityError')), ['ws://relay.example']).startsWith('No answer from'), true);
check('five: three names and a count', noRelayText(all(GONE, GONE, GONE, GONE, GONE), ['wss://a.example', 'wss://b.example', 'wss://c.example', 'wss://d.example', 'wss://e.example']),
  `No answer from the relays a.example, b.example, c.example and 2 more. ${ADVICE}`);
check('the same relay twice is one', noRelayText(all(GONE, 'duplicate url'), [A, `${A}/`]),
  `No answer from the relay offchain.pub. Your signer’s link has no other relay. ${ADVICE}`);
check('no token of an address and no words of a relay', /s3cr3t|token|path/.test(noRelayText(all(new Error('blocked: s3cr3t text of the relay')), [C])), false);

console.log('\n3. Every other failure keeps its own text');
check('a signer that says no (a bare string)', noRelayText('Invalid or used secret', [A]), null);
check('a time-out', noRelayText(new Error('Bunker connect timed out after 90000ms'), [A]), null);
check('nothing', noRelayText(undefined, [A]), null);
check('an object that only looks like it', noRelayText({ errors: [GONE] }, [A]), null);

console.log('\n4. What the sheet then shows');
const shown = getErrorMessage(new Error(noRelayText(all(GONE), [A])), 'bunker connect failed');
check('the sentence reaches the screen as it is', shown, noRelayText(all(GONE), [A]));
// `connectionDropped` (sign-in-modal.tsx) replaces these with "Connection dropped".
check('and is not taken for a dropped connection', shown === SIGNER_NO_ANSWER_TEXT || /timed out|subscription closed/i.test(shown), false);
check('THE NAIVE WAY, the error itself, shows the fallback of the report', getErrorMessage(all(GONE), 'bunker connect failed'), 'bunker connect failed');

console.log('\n5. Which relays a new pairing names');
const MUST = 'wss://relay.powr.build';
const T = { graceMs: 200, maxMs: 700 };
const after = (ms, fail) => new Promise((ok, no) => setTimeout(() => (fail ? no(new Error('down')) : ok()), ms));
const never = () => new Promise(() => {});
async function pick(other, must) {
  const t0 = performance.now();
  const relays = await relaysThatAnswer(new Map([[A, other], [MUST, must]]), MUST, T);
  return { relays, ms: performance.now() - t0 };
}
const [bothUp, mustSlow, otherFails, otherSilent, mustSilent, nothing, bothFail, mustFails, otherSlow, bothSlow, mustLate] = await Promise.all([
  pick(after(5), after(10)), pick(after(5), never()), pick(after(5, true), after(20)), pick(never(), after(10)),
  pick(after(5, true), never()), pick(never(), never()), pick(after(5, true), after(5, true)), pick(never(), after(10, true)), pick(after(100), after(5)),
  pick(after(400), after(300)), pick(never(), after(600)),
]);
check('both answer: both', bothUp.relays, [A, MUST]);
check('the other one answers: both, with no wait for a slow must', [mustSlow.relays, mustSlow.ms < 190], [[A, MUST], true]);
check('the other one fails, must answers: must alone, at once', [otherFails.relays, otherFails.ms < 190], [[MUST], true]);
check('the other one hangs, must answers: must alone, after the grace', [otherSilent.relays, otherSilent.ms >= 190 && otherSilent.ms < 600], [[MUST], true]);
check('a slower one inside the grace is kept', otherSlow.relays, [A, MUST]);
check('a slow network, both late, the other one last: both (a clock from the start left it out)', bothSlow.relays, [A, MUST]);
check('must is slow and the other one hangs: must alone at the end (relay.powr.build took 2.5 s; both names kept the 10 s wait)', [mustLate.relays, mustLate.ms >= 680 && mustLate.ms < 1500], [[MUST], true]);
check('must has not answered: nothing is left out', [mustSilent.relays, mustSilent.ms >= 680], [[A, MUST], true]);
check('nothing answers (no network): nothing is left out, in a bounded time', [nothing.relays, nothing.ms < 1500], [[A, MUST], true]);
check('both fail: nothing is left out, at once', [bothFail.relays, bothFail.ms < 190], [[A, MUST], true]);
check('must fails: nothing is left out, at once', [mustFails.relays, mustFails.ms < 190], [[A, MUST], true]);
const naive = await Promise.allSettled([after(5), after(10, true)]).then((r) => [A, MUST].filter((_, i) => r[i].status === 'fulfilled'));
check('THE NAIVE WAY, "keep what answered", drops the relay Clave needs', naive.includes(MUST), false);

console.log('\n6. relay-reach.ts stays loadable under plain Node');
const problems = importFreeProblems('lib/nostr/relay-reach.ts');
if (problems.length) { explainImportFree('lib/nostr/relay-reach.ts', problems); failures += problems.length; }
else console.log('  ok    lib/nostr/relay-reach.ts has no imports at all');

console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
