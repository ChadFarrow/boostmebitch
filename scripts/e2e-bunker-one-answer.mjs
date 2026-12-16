// End-to-end for the ONE-ANSWER RESTORE: a saved NIP-46 session reconnects with
// `connect` alone, never `get_public_key`, once the session record names the
// user's key. Against nothing but this machine.
//
// Usage:
//   npm run dev                         # in another terminal (or APP_URL=…)
//   npm run e2e:bunkeroneanswer
//   npm run e2e:bunkeroneanswer -- --headed --keep
//
// WHY (Chad, 2026-12-16: "1-step"). On Clave every NIP-46 request is a push the
// phone must wake for and answer, and #922/#923 were restores that got no answer
// in 30 s. The restore asked two questions (`connect`, then `get_public_key`)
// for a key that cannot change under one session. A sign-in now writes the
// pubkey into `bmb:bunker`, and the restore sends `connect` alone.
//
// THE STAND-IN SIGNER NEVER ANSWERS `get_public_key` in scenario 2. That is the
// red half: before the change the restore waited on that answer, so the page
// never got a `window.nostr`. A count alone could pass against a restore that
// simply had not reached the second question yet.
//
// What it pins:
//   1. A paste sign-in writes the user's pubkey into `bmb:bunker`.
//   2. A reload signs in through a signer that answers `connect` and never
//      `get_public_key`; `window.nostr.getPublicKey()` answers from the known
//      key without a request; a signature still goes to the signer.
//   3. A record from an earlier build (no pubkey) asks once and is rewritten
//      with the answer; the next reload asks nothing.
//   4. A malformed pubkey counts as none: it asks, and the record is repaired.
//   5. A well-formed pubkey that is not the signed-in user's (`bmb:npub`) counts
//      as none too: it asks, answers the signer's key, and repairs the record.
//
// NOTHING REACHES A PUBLIC RELAY: every host but this machine resolves to
// nothing, and every key is generated per run.

import { readFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://localhost:3000';

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.
(and \`rm -rf .next\` first if you have just run a production build)`);

// The newest "What's new" entry, marked as seen: on a tree that has the note it
// opens as a dialog on a first visit, and the sign-in sheet never opens behind
// it. A tree without the note has no file: '' then.
const WHATS_NEW_ID = (() => {
  try { return /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? ''; } catch { return ''; }
})();

const { page } = await launchChrome({
  name: 'bunker-one-answer',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});

// The user's key (what the signer holds) and the signer's own transport key.
const userSk = generateSecretKey();
const userPk = getPublicKey(userSk);
const bunkerSk = generateSecretKey();
const bunkerPk = getPublicKey(bunkerSk);

// Port 0 and read back, never a fixed port: another run can already hold one.
const PORT = await createRelay({ port: 0, log: null }).ready;
const RELAY = `ws://127.0.0.1:${PORT}`;
const BUNKER_URI = `bunker://${bunkerPk}?relay=${encodeURIComponent(RELAY)}`;

// ---- the stand-in signer ----------------------------------------------------
//
// It answers ANY client key (the conversation key is per sender), because the
// paste sign-in makes a fresh one. `deafToPubkey` is scenario 2's switch.
let deafToPubkey = false;
const seen = [];
const relayWs = new WebSocket(RELAY);
await new Promise((r) => relayWs.addEventListener('open', r));
relayWs.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
relayWs.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'bunker') return;
  const ev = msg[2];
  const key = nip44.v2.utils.getConversationKey(bunkerSk, ev.pubkey);
  let req;
  try { req = JSON.parse(nip44.v2.decrypt(ev.content, key)); } catch { return; }
  seen.push(req.method);
  if (deafToPubkey && req.method === 'get_public_key') return; // the silence under test
  const reply = replyFor(req);
  relayWs.send(JSON.stringify(['EVENT', finalizeEvent({
    kind: 24133,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['p', ev.pubkey]],
    content: nip44.v2.encrypt(JSON.stringify(reply), key),
  }, bunkerSk)]));
});

function replyFor(req) {
  if (req.method === 'connect') return { id: req.id, result: 'ack' };
  if (req.method === 'get_public_key') return { id: req.id, result: userPk };
  if (req.method === 'ping') return { id: req.id, result: 'pong' };
  if (req.method === 'sign_event') {
    return { id: req.id, result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), userSk)) };
  }
  return { id: req.id, error: `unsupported: ${req.method}` };
}

// ---- CDP ---------------------------------------------------------------------
const { send } = page;
const js = page.jsOrThrow;
const until = (expr, ms) => page.until(expr, ms);
const t = checker();
const count = (method) => seen.filter((m) => m === method).length;
const record = () => js(`localStorage.getItem('bmb:bunker')`).then((v) => (v ? JSON.parse(v) : null));
const restored = `!!window.nostr && localStorage.getItem('bmb:signer') === 'bunker'`;

await send('Page.enable'); await send('Runtime.enable');

async function load(path = '/') {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"', 30000);
}
const clickText = (sel, re) => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${re}.test((x.innerText || x.textContent || '').trim())); if (!b || b.disabled) return false; b.click(); return true; })()`);

// ---- 1. a paste sign-in writes the pubkey -----------------------------------
console.log('\n1. a paste sign-in writes the user\'s pubkey into bmb:bunker');
await load('/privacy');
await js(`(() => { localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([RELAY]))});
  if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});
  return 1; })()`);
await load('/');
await wait(1500);
let input = false;
for (let i = 0; i < 20 && !input; i += 1) {
  if (!(await js(`!!document.querySelector('[role="dialog"]')`))) {
    if (!(await clickText('header button, header a', '/^Sign in/i'))) await clickText('button', '/^Sign in/i');
    await wait(500);
    await clickText('[role="menuitem"], button', '/Sign in with Nostr/i');
    await wait(500);
  }
  await clickText('[role="dialog"] button, [role="dialog"] a', '/^Bunker URI/i');
  await wait(400);
  input = await js(`!!document.querySelector('input[aria-label="bunker:// URI"]')`);
}
t.ok('the Bunker URI field is open', input);
await js(`document.querySelector('input[aria-label="bunker:// URI"]').focus(), 1`);
await send('Input.insertText', { text: BUNKER_URI });
await wait(300);
seen.length = 0;
t.ok('Connect is pressed', await clickText('[role="dialog"] button', '/^Connect$/i'));
t.ok('signed in through the pasted URI', await until(restored, 20000));
const r1 = await record();
t.equal('the record names the user\'s pubkey', r1?.pubkey, userPk);
t.equal('the sign-in asked the signer for it (once)', count('get_public_key'), 1);

// ---- 2. a reload asks one question -------------------------------------------
console.log('\n2. a reload signs in through a signer that never answers get_public_key');
deafToPubkey = true;
seen.length = 0;
await load('/');
t.ok('signed in again', await until(restored, 20000), JSON.stringify(seen));
t.ok('the restore sent connect', count('connect') >= 1, JSON.stringify(seen));
t.equal('...and no get_public_key', count('get_public_key'), 0);
t.equal('window.nostr.getPublicKey() answers the known key', await js(`window.nostr ? window.nostr.getPublicKey() : null`), userPk);
t.equal('...without a request', count('get_public_key'), 0);
const signed = await js(`!window.nostr ? { ok: false, err: 'no window.nostr' } : window.nostr.signEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'one-answer probe' })
  .then((e) => ({ ok: true, pubkey: e.pubkey }), (e) => ({ ok: false, err: String(e && e.message ? e.message : e) }))`);
t.ok('a signature still goes to the signer', signed?.ok === true, JSON.stringify(signed));
t.equal('...signed with the user\'s key', signed?.pubkey, userPk);
t.equal('...and still no get_public_key', count('get_public_key'), 0);

// ---- 3. a record from an earlier build ---------------------------------------
console.log('\n3. a record with no pubkey asks once, then is rewritten');
deafToPubkey = false;
await js(`localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: r1?.uri ?? BUNKER_URI }))}), 1`);
seen.length = 0;
await load('/');
t.ok('signed in', await until(restored, 20000), JSON.stringify(seen));
t.equal('it asked get_public_key once', count('get_public_key'), 1);
t.ok('the record now names the pubkey', await until(`JSON.parse(localStorage.getItem('bmb:bunker') ?? 'null')?.pubkey === ${JSON.stringify(userPk)}`, 5000));
deafToPubkey = true;
seen.length = 0;
await load('/');
t.ok('the next reload signs in without it', await until(restored, 20000), JSON.stringify(seen));
t.equal('...asking no get_public_key', count('get_public_key'), 0);

// ---- 4. a malformed pubkey ----------------------------------------------------
console.log('\n4. a malformed pubkey counts as none');
deafToPubkey = false;
await js(`localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: r1?.uri ?? BUNKER_URI, pubkey: 'not-a-key' }))}), 1`);
seen.length = 0;
await load('/');
t.ok('signed in', await until(restored, 20000), JSON.stringify(seen));
t.equal('it asked get_public_key once', count('get_public_key'), 1);
t.ok('the record is repaired', await until(`JSON.parse(localStorage.getItem('bmb:bunker') ?? 'null')?.pubkey === ${JSON.stringify(userPk)}`, 5000));

// ---- 5. a pubkey that is not the signed-in user's ----------------------------
console.log('\n5. a pubkey that is not the signed-in user\'s counts as none');
deafToPubkey = false;
const otherPk = getPublicKey(generateSecretKey());
await js(`localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: r1?.uri ?? BUNKER_URI, pubkey: otherPk }))}), 1`);
seen.length = 0;
await load('/');
t.ok('signed in', await until(restored, 20000), JSON.stringify(seen));
t.equal('it asked get_public_key once', count('get_public_key'), 1);
t.equal('window.nostr.getPublicKey() answers the signer\'s key, not the record\'s', await js(`window.nostr ? window.nostr.getPublicKey() : null`), userPk);
t.ok('the record is repaired', await until(`JSON.parse(localStorage.getItem('bmb:bunker') ?? 'null')?.pubkey === ${JSON.stringify(userPk)}`, 5000));

console.log(t.fails === 0 ? '\nAll one-answer checks passed.\n' : `\n${t.fails} FAILED\n`);
await exit(t.fails === 0 ? 0 : 1);
