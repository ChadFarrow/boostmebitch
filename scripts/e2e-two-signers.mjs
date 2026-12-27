// End-to-end for TWO SIGNER APPS HOLDING ONE KEY, against nothing but this
// machine.
//
// Usage:
//   npm run dev                  # in another terminal
//   npm run e2e:twosigners       # headless
//   npm run e2e:twosigners -- --headed --keep
//   APP_URL=http://localhost:3001 npm run e2e:twosigners
//
// THE FIELD BUG. Reported from an iPhone (2026-11-01): a brand-new "Sign in with
// Clave" pairing, then the account menu sat on "Waiting for you to approve in
// your signer (asked 5×) — Request: reading your public key" until the budget
// ran out. Clave had answered every one of those requests correctly, within a
// second.
//
// The cause was a SECOND signer app holding the same key: Amber on the user's
// Android phone. A NIP-46 request is addressed to the user's PUBKEY, so every
// signer app that holds that key and listens on the relay sees it — and Amber
// answers any client it was never paired with with `no permission`
// (`EventNotificationConsumer.kt`, `BunkerResponse(id, "", "no permission")`).
// It listens on the same two relays this app pairs over, because the user's
// Android pairing with this app put them there. The relays' stored kind:24133
// traffic showed it: two answers per request from the one key, a 176-character
// error on relay.nostrconnect.com and a 220-character result (a 64-hex pubkey)
// on relay.powr.build.
//
// nostr-tools 2.19.4 settles a request on the FIRST answer for its id and then
// deletes the listener, so Amber's faster `no permission` won and Clave's
// pubkey was dropped. `isApprovalPending` reads `no permission` as "queued for
// the user", so `withApprovalWait` asked again — and Amber won again, every time.
//
// So this runs ONE relay and TWO stub responders on ONE key:
//   - the imposter answers every request at once with `no permission`, exactly
//     as Amber does for a client it does not know;
//   - the real signer answers correctly, REAL_DELAY_MS later, as Clave does.
//
// NOTHING REACHES A PUBLIC RELAY and every key is generated per run.
//
// What it pins:
//   1. A cold-load restore completes: one `connect`, one `get_public_key`, no
//      approval notice, a live `window.nostr`.
//   2. A signature completes on the FIRST request, with the real signer's event.
//   3. MUST STILL WORK — a real refusal is still a refusal. The real signer says
//      `user rejected` after the imposter's `no permission`, and the call fails
//      with the real signer's words, inside the grace window, without a re-issue.
//   4. MUST STILL WORK — with no real signer answering at all, the old path is
//      intact: the imposter's `no permission` reaches `withApprovalWait` after
//      the grace window and the approval notice still appears, with Stop waiting.
//
// THE SIGNER LINES OF THE BUG REPORT'S LOG (lib/nostr/signer-log.ts) are driven
// from the same two responders, so every code is written by the real app:
//   5. the real signer slower than the window, the imposter up: `notyet` and
//      `reply_late after=grace` — the field number the 5 s window lacks;
//   6. no imposter, a signature answered after its whole 90 s budget while
//      pings answer (each 30 s slice probes, and a pong keeps it waiting):
//      `timeout ping=pong`, then `reply_late after=timeout`;
//   7. a wake whose ping goes unanswered: `reconnect via=wake res=ok`;
//   8. the audit: each code of a restore at least once, the first-of-page `reply_held` only,
//      every signer line inside its closed word sets, and nothing in the whole
//      ring that names a key, an npub, a relay or a signer's own words.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { isPlaybackLogLine } from '../lib/playback-log-line.ts';
import {
  SIGNER_AFTER_WORDS, SIGNER_LOG_CODES, SIGNER_METHOD_WORDS, SIGNER_PING_WORDS,
  SIGNER_RESULT_WORDS, SIGNER_VIA_WORDS,
} from '../lib/nostr/signer-log.ts';

const APP = process.env.APP_URL ?? 'http://localhost:3000';
// Clave answered about a second after Amber in the field traffic. Well inside
// the grace window, and long enough that the imposter always answers first.
const REAL_DELAY_MS = 700;
// NIP46_ERROR_GRACE_MS in lib/nostr/nip46-errors.ts — asserted equal there by
// `check:nip46error`, because a plain .mjs cannot import the .ts constant.
const GRACE_MS = 5000;

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.
(and \`rm -rf .next\` first if you have just run a production build)`);

const { page } = await launchChrome({ name: 'two-signers', clock: true, args: ['--disable-gpu'] });

/** The page's time in ms: what this script dates or times must be on the same clock as the app's timers. */
const time = () => Date.now() + page.ahead();
/** `ms` of that time, ten times as fast and evenly: the signer and the relay answer in real time. */
const pause = async (ms) => { await page.skip(ms, { rate: 10 }); await wait(REST_MS); };

// The user's key, held by BOTH responders. That is the whole condition.
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const clientSk = generateSecretKey();
const clientPk = getPublicKey(clientSk);
const rpcKey = nip44.v2.utils.getConversationKey(sk, clientPk);

const PORT = await createRelay({ port: 0, log: null }).ready;

/**
 * One responder = one socket and one subscription, so the two really are two
 * programs on the relay rather than one handler with a branch in it.
 * `decide(req)` returns the reply object, or null to stay silent.
 */
async function responder(name, decide, delayMs) {
  const seen = [];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify(['REQ', name, { kinds: [24133], '#p': [pk] }]));
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== name) return;
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(msg[2].content, rpcKey)); } catch { return; }
    seen.push(req.method);
    const reply = decide(req);
    if (!reply) return;
    const sendIt = () => ws.send(JSON.stringify(['EVENT', finalizeEvent({
      kind: 24133,
      created_at: Math.floor(time() / 1000),
      tags: [['p', clientPk]],
      content: nip44.v2.encrypt(JSON.stringify(reply), rpcKey),
    }, sk)]));
    const d = typeof delayMs === 'function' ? delayMs(req) : delayMs;
    if (d) page.hold(d).then(sendIt); else sendIt(); // on the page's clock, so a skip skips it too
  });
  return seen;
}

// ---- the two responders ----------------------------------------------------
let imposterOn = true;
/** 'answer' | 'reject-sign' | 'silent' */
let realMode = 'answer';
/** How long the real signer takes over a signature (5, 6), and how many pings
 *  it leaves unanswered (7). */
let signDelayMs = REAL_DELAY_MS;
let dropPings = 0;

// AMBER, for a client it has no permission row for. Every method, every time.
const imposterSeen = await responder('imposter',
  (req) => (imposterOn ? { id: req.id, result: '', error: 'no permission' } : null), 0);

// CLAVE. `connect` echoes the secret when one was sent, else "ack" — that is
// LightSigner.processRequest's own rule.
const realSeen = await responder('real', (req) => {
  if (realMode === 'silent') return null;
  if (req.method === 'connect') return { id: req.id, result: req.params?.[1] || 'ack' };
  if (req.method === 'get_public_key') return { id: req.id, result: pk };
  if (req.method === 'ping') {
    if (dropPings > 0) { dropPings -= 1; return null; }
    return { id: req.id, result: 'pong' };
  }
  if (req.method === 'sign_event') {
    if (realMode === 'reject-sign') return { id: req.id, result: '', error: 'user rejected' };
    return { id: req.id, result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), sk)) };
  }
  return { id: req.id, result: '', error: `unsupported: ${req.method}` };
}, (req) => (req.method === 'sign_event' ? signDelayMs : REAL_DELAY_MS));

// ---- CDP -------------------------------------------------------------------
const { send } = page;
const js = page.jsOrThrow;
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const t = checker();
const check = (label, got, want) => t.equal(label, got, want);
const count = (seen, method) => seen.filter((m) => m === method).length;

// The approval notice is anchored under the account button while the menu is
// CLOSED, so the whole document is read rather than `[role="menu"]`.
const approvalNotice = () => js(`/Waiting for you to approve in your signer/.test(document.body.innerText || '')`);
const hasWindowNostr = () => js(`typeof window.nostr?.signEvent === 'function'`);

const bootstrap = () => `(() => { localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'bunker');
  localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${pk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hex(clientSk) }))});
  return 1; })()`;

async function coldLoad() {
  await send('Page.navigate', { url: `${APP}/robots.txt` }); // no app code: nothing writes after the seed
  await js(bootstrap());
  realSeen.length = 0;
  imposterSeen.length = 0;
  await send('Page.navigate', { url: APP });
}

/** Ask for a signature through the adapter the app publishes, and record the outcome. */
async function startSign(content) {
  await js(`(() => {
    window.__signed = null;
    window.__signedAt = null;
    // Scenario 1 failing leaves no adapter; say so rather than crash the run.
    if (!window.nostr) { window.__signed = { ok: false, err: 'no window.nostr' }; return 1; }
    const t0 = Date.now();
    window.nostr.signEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: ${JSON.stringify(content)} })
      .then((e) => { window.__signed = { ok: true, pubkey: e.pubkey, content: e.content }; window.__signedAt = Date.now() - t0; })
      .catch((e) => { window.__signed = { ok: false, err: String(e && e.message ? e.message : e) }; window.__signedAt = Date.now() - t0; });
    return 1;
  })()`);
}

await send('Page.enable'); await send('Runtime.enable');

// ---- 1. the restore, with the imposter answering first ---------------------
console.log('\n1. a cold-load restore while a second signer app answers "no permission" first');
await coldLoad();
await pause(9000);
check('the real signer saw the restore connect', count(realSeen, 'connect') >= 1, true);
check('...and the imposter saw it too — both hold the key', count(imposterSeen, 'connect') >= 1, true);
check('connect went out ONCE — no re-issue', count(realSeen, 'connect'), 1);
check('get_public_key went out ONCE — no re-issue', count(realSeen, 'get_public_key'), 1);
check('no approval notice for a request the real signer answered', await approvalNotice(), false);
check('the restore completed: window.nostr is live', await hasWindowNostr(), true);

// ---- 2. a signature, with the imposter answering first ---------------------
console.log('\n2. a signature while the imposter answers "no permission" first');
await startSign('two-signers probe');
await pause(4000);
const signed = await js(`window.__signed`);
check('the signature completed', signed?.ok, true);
check('...signed by the user key, through the real signer', signed?.pubkey, pk);
check('...on the FIRST request', count(realSeen, 'sign_event'), 1);
check('...and no approval notice', await approvalNotice(), false);

// ---- 3. MUST STILL WORK: a real refusal is still a refusal -----------------
console.log('\n3. the real signer refuses — the refusal still lands, in its own words');
realMode = 'reject-sign';
realSeen.length = 0;
await startSign('two-signers refusal');
await pause(GRACE_MS + 4000);
const refused = await js(`window.__signed`);
const refusedAt = await js(`window.__signedAt`);
check('the call failed', refused?.ok, false);
check('...with the REAL signer\'s words, not the imposter\'s', /user rejected/.test(refused?.err ?? ''), true);
check('...at the end of the grace window, not after a re-issue',
  typeof refusedAt === 'number' && refusedAt >= GRACE_MS && refusedAt < GRACE_MS + 2000, true);
check('...and it was not re-issued', count(realSeen, 'sign_event'), 1);
check('...and no approval notice was raised for it', await approvalNotice(), false);

// ---- 4. MUST STILL WORK: only the imposter answers -------------------------
//
// The real signer is gone (or is holding the request for its user, which looks
// identical from here). The imposter's `no permission` is the ONLY answer, so
// after the grace window it must reach `withApprovalWait` exactly as before —
// the notice up, Stop waiting on it — rather than vanishing into the hold.
console.log('\n4. only the imposter answers — the old approval path is intact');
realMode = 'silent';
realSeen.length = 0;
imposterSeen.length = 0;
await startSign('two-signers silent');
// The window, then the first 2.5 s gap, then the re-issue's own round trip.
await pause(GRACE_MS + 5000);
check('the approval notice is up', await approvalNotice(), true);
check('the request was re-issued after the grace window', count(imposterSeen, 'sign_event') >= 2, true);
check('the call is still outstanding, not failed', await js(`window.__signed`), null);
await js(`(() => { const b = [...document.querySelectorAll('button')].find((el) => /^Stop waiting/i.test((el.innerText || '').trim())); if (b) b.click(); return !!b; })()`);
await pause(7000);
check('Stop waiting ends it', (await js(`window.__signed`))?.ok, false);
check('...and the notice is gone', await approvalNotice(), false);

// ---- the bug report's signer lines -----------------------------------------
const plog = async () => (await js(`JSON.parse(localStorage.getItem('bmb:plog:device') || '[]')`)) ?? [];
const signerLines = async () => (await plog()).filter((l) => / signer\./.test(l));
const codeOf = (l) => l.split(' ')[1];
const fieldsOf = (l) => Object.fromEntries(l.split(' ').slice(2).map((kv) => kv.split('=')));
const linesWith = async (re) => (await signerLines()).filter((l) => re.test(l));
/** `ms` is the page's time. */
const until = async (fn, ms) => (await page.skipUntil(fn, ms, { step: 500, rate: 10 })) !== null;

// ---- 5. Clave slower than the window, Amber up ------------------------------
//
// The open item of the Clave PR, as the log sees it: Amber's `no permission`
// goes through at 5 s, the app waits for an approval, and Clave's signature
// comes 6.5 s after the request — a `reply_late after=grace` with that number.
console.log('\n5. the real signer answers after the window while the imposter is up');
await js(`(() => { const b = [...document.querySelectorAll('button')].find((el) => /^Stop waiting/i.test((el.innerText || '').trim())); if (b) b.click(); return 1; })()`);
realMode = 'answer';
imposterOn = true;
signDelayMs = 6500;
await startSign('two-signers slow');
const late = await until(async () => (await linesWith(/signer\.reply_late after=grace/)).length > 0, 20_000);
check('a result after the window writes signer.reply_late after=grace', late, true);
const lateMs = Number(fieldsOf((await linesWith(/signer\.reply_late after=grace/))[0] ?? '').ms);
check('...with the signer\'s reply time from the request (about 6.5 s)', lateMs >= 6400 && lateMs < 9000, true);
console.log(`  (recorded, not asserted: the approval notice is ${await approvalNotice() ? 'UP' : 'down'} — the open item of the Clave PR)`);
await js(`(() => { const b = [...document.querySelectorAll('button')].find((el) => /^Stop waiting/i.test((el.innerText || '').trim())); if (b) b.click(); return 1; })()`);
await pause(8000);

// ---- 6. a timeout with a live link, and its late answer ---------------------
console.log('\n6. no imposter; the signature comes after its 90 s budget, pings answer');
imposterOn = false;
// BUNKER_APPROVAL_BUDGET_MS (90 s) is a signature's deadline: a 30 s slice that
// ends in a pong keeps waiting, so only the end of the budget gives up.
signDelayMs = 93_000;
await startSign('two-signers timeout');
await pause(40_000);
check('a pong at 30 s keeps the signature waiting: no timeout line yet', (await linesWith(/signer\.timeout /)).length, 0);
const timedOut = await until(async () => (await linesWith(/signer\.timeout /)).length > 0, 60_000);
check('the timeout writes signer.timeout', timedOut, true);
check('...naming the method and that the link answered its ping',
  (await linesWith(/signer\.timeout /)).at(-1)?.endsWith('signer.timeout m=sign_event ping=pong'), true);
check('...and the call failed', (await js(`window.__signed`))?.ok, false);
const lateTimeout = await until(async () => (await linesWith(/signer\.reply_late after=timeout/)).length > 0, 10_000);
check('the answer after the timeout writes signer.reply_late after=timeout', lateTimeout, true);
const lt = fieldsOf((await linesWith(/signer\.reply_late after=timeout/))[0] ?? '');
check('...with the reply time and the method', Number(lt.ms) >= 93_000 && Number(lt.ms) < 100_000 && lt.m === 'sign_event', true);
signDelayMs = REAL_DELAY_MS;

// ---- 7. a wake finds the link dead ------------------------------------------
console.log('\n7. a wake whose ping goes unanswered rebuilds the link');
const wake = () => js(`(() => { window.dispatchEvent(new Event('focus')); return 1; })()`);
dropPings = 1;
await wake();
let rebuilt = await until(async () => (await linesWith(/signer\.reconnect /)).length > 0, 25_000);
if (!rebuilt) {
  // A wake within 30 s of the last one is throttled (BUNKER_REVIVE_MIN_GAP_MS).
  dropPings = 1;
  await pause(31_000);
  await wake();
  rebuilt = await until(async () => (await linesWith(/signer\.reconnect /)).length > 0, 25_000);
}
check('the wake writes signer.reconnect', rebuilt, true);
const rc = fieldsOf((await linesWith(/signer\.reconnect /)).at(-1) ?? '');
check('...via=wake res=ok, after the 10 s ping', rc.via === 'wake' && rc.res === 'ok' && Number(rc.ms) >= 10_000, true);
check('...and the link works again', await hasWindowNostr(), true);

// ---- 8. the audit ------------------------------------------------------------
console.log('\n8. the signer lines in the ring');
const all = await plog();
const sl = all.filter((l) => / signer\./.test(l));
console.log(sl.map((l) => `    ${l}`).join('\n'));
// This run restores a session that works. Other tests pin the line of a NEW sign-in
// (e2e:bunkerrelays), and of a key that did not open or a session that ended by itself
// (e2e:lockedphone).
const ELSEWHERE = ['signer.pair', 'signer.local', 'signer.end'];
for (const code of SIGNER_LOG_CODES.filter((c) => !ELSEWHERE.includes(c))) {
  check(`${code} was written by the app`, sl.some((l) => codeOf(l) === code), true);
}
check('the restore wrote signer.connect via=app res=ok', sl.some((l) => / signer\.connect via=app res=ok ms=\d+$/.test(l)), true);
check('ONE reply_held, the first of the page: the 700 ms holds after it write nothing',
  sl.filter((l) => codeOf(l) === 'signer.reply_held').length, 1);
const SETS = { via: SIGNER_VIA_WORDS, res: [...SIGNER_RESULT_WORDS, 'wait', 'end'], m: SIGNER_METHOD_WORDS,
  ping: SIGNER_PING_WORDS, after: SIGNER_AFTER_WORDS };
const notClosed = sl.filter((l) => !isPlaybackLogLine(l) || Object.entries(fieldsOf(l)).some(([k, v]) =>
  (SETS[k] ? !SETS[k].includes(v) : !/^\d{1,7}$/.test(v)) || !['via', 'res', 'm', 'ping', 'after', 'ms', 'held', 'n'].includes(k)));
check('every signer line passes isPlaybackLogLine and holds closed words or numbers only', notClosed, []);
const text = all.join('\n');
const LEAKS = [pk, clientPk, npub, npub.slice(0, 20), `_${PORT}`, `:${PORT}`, '127_0_0_1', '127.0.0.1', 'ws_', 'wss', 'bunker',
  'nostrconnect', 'permission', 'rejected', 'unsupported', 'probe'];
check('the WHOLE ring names no key, npub, relay or signer text', LEAKS.filter((w) => text.includes(w)), []);
// `kind` is a field of a playback line too (`cold kind=episode`), so it is asked of the signer lines.
check('no signer line names the kind of an event', sl.filter((l) => l.includes('kind')), []);

console.log(t.fails === 0 ? '\nAll two-signer checks passed.\n' : `\n${t.fails} FAILED\n`);
await exit(t.fails === 0 ? 0 : 1);
