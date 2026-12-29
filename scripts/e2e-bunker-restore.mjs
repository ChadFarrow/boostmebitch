// End-to-end for the WINDOW BEFORE THE BUNKER RESTORE SETTLES, against nothing
// but this machine.
//
// Usage:
//   npm run dev                  # in another terminal
//   npm run e2e:bunkerrestore    # headless
//   APP_URL=http://127.0.0.1:4042 npm run e2e:bunkerrestore   # an app on another port
//   npm run e2e:bunkerrestore -- --headed --keep
//
// WHAT MAKES THIS WORTH HAVING. Nothing pure can see it. The fault is a
// SILENCE: `restoreBunkerSigner` sets `bunkerStale` only once the attempt
// settles, so a signer that never answers leaves the app looking signed in,
// with no `window.nostr`, for the whole `BUNKER_CALL_TIMEOUT_MS` — 30 s in
// which anything the user touches that signs fails with a generic error and
// nothing on screen says why. A unit test cannot observe "nothing rendered for
// thirty seconds", and no `check:*` can load `lib/nostr/bunker.ts` at all: it
// imports nostr-tools and touches browser globals.
//
// So this drives the real app in a real browser against a REAL relay (the same
// ~40 lines of NIP-01 `npm run relay` starts) and a stub remote signer that
// SUBSCRIBES AND SAYS NOTHING. That is the exact shape of the failure — the
// relay connects, the publish succeeds, and the answer never comes — and it is
// not the same as an unreachable relay, which rejects in milliseconds.
//
// NOTHING REACHES A PUBLIC RELAY and every key is generated per run.
//
// What it pins, in order of what it costs when wrong:
//   1. The wait SAYS SO. <BunkerRestoreNotice> is on screen while the handshake
//      hangs, with the menu CLOSED — the surface a cold load actually has.
//   2. It is not frozen. The elapsed count moves.
//   3. It gives way to the settled answer: once the connect times out the
//      notice is gone and <BunkerHealthBanner> has taken over.
//   4. RECONNECT stays disabled ACROSS A MENU CLOSE while its restore is still
//      on the wire. `busy` cannot do that — it dies with the panel — and a
//      pressable button there invites the competing transport this coalesces
//      away.
//   5. A HEALTHY restore raises none of it. This is the must-still-work half —
//      a notice on every cold load is its own bug.
//   6. A SIGN-IN WITH A PASTED LINK gives its person 90 s to approve. It gave 30 from
//      #378 on, so an approval after half a minute reached a page that had stopped
//      listening.
//   7. THE PERSON WHO LEFT IS NOT SIGNED IN by a late approval, and an account that signed in
//      meanwhile keeps the page (review of #1101). Closing the window did not end the attempt.
//      Coming back from the signer app asks once more, and the older question's end is silent.
//   8. A REOPEN does not wait 90 s: its first question can be lost, and only asking again helps, so
//      it gives up at 30 s and the ladder asks again.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://localhost:3000');

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.
(and \`rm -rf .next\` first if you have just run a production build)`);

// The browser comes from scripts/cdp.mjs: muted, on a free debug port, closed
// on any exit, `--no-sandbox` only as root, and left open by `--keep`.
const { page } = await launchChrome({ name: 'bunker-restore', clock: true, args: ['--disable-gpu'] });

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);

// Port 0 and read back, never a fixed port: another run can already hold one.
const PORT = await createRelay({ port: 0, log: null }).ready;

// ---- the stub signer -------------------------------------------------------
//
// One subscription over the local relay, exactly like the mutes suite's. The
// difference is the whole test: `answer` starts false, so every request is READ
// and none is replied to. Flipping it to true is scenario 3's healthy signer.
const bunkerSk = generateSecretKey();
const bunkerPk = getPublicKey(bunkerSk);
const clientSk = generateSecretKey();

let answer = false;
/**
 * CLAVE'S CURRENT BEHAVIOUR, and the whole point of scenario 4.
 *
 * Clave `dc59364` (2026-06-14) stopped answering `permission denied` at
 * prompt-time — a populated `error` is TERMINAL under NIP-46, so every compliant
 * client stops listening — and now HOLDS the request, sending nothing until the
 * user taps approve. It keeps answering `ping` throughout, which it auto-allows.
 * So: everything replies, `sign_event` does not.
 */
let holdSign = false;
/** The same for the first `connect` of a sign-in: the signer waits for its person. */
let holdConnect = false;
/** The older kind of signer: it answers the first `connect` with an error that means "not yet". */
let notYet = false;
/** Requests read but deliberately left unanswered, so a later flip can settle
 *  the one already in flight rather than a re-issued copy. */
const held = [];
const seen = [];
const relayWs = new WebSocket(`ws://127.0.0.1:${PORT}`);
await new Promise((r) => relayWs.addEventListener('open', r));
relayWs.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
relayWs.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'bunker') return;
  // A sign-in makes a client key of its own, so each answer goes to the key that asked.
  const from = msg[2].pubkey;
  let req;
  try { req = { ...JSON.parse(nip44.v2.decrypt(msg[2].content, nip44.v2.utils.getConversationKey(bunkerSk, from))), from }; } catch { return; }
  seen.push(req.method);
  if (!answer) return; // the silence under test
  if ((holdSign && req.method === 'sign_event') || (holdConnect && req.method === 'connect')) { held.push(req); return; }
  send46(replyFor(req), from);
});

function replyFor(req) {
  if (req.method === 'connect') return notYet ? { id: req.id, error: 'permission denied' } : { id: req.id, result: 'ack' };
  if (req.method === 'get_public_key') return { id: req.id, result: pk };
  if (req.method === 'ping') return { id: req.id, result: 'pong' };
  if (req.method === 'sign_event') {
    // A real signature, so the app's own verification is exercised rather than
    // bypassed — `signEvent`'s caller treats an unverifiable event as a failure.
    return { id: req.id, result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), sk)) };
  }
  return { id: req.id, error: `unsupported: ${req.method}` };
}

function send46(reply, to) {
  relayWs.send(JSON.stringify(['EVENT', finalizeEvent({
    kind: 24133,
    created_at: Math.floor(time() / 1000),
    tags: [['p', to]],
    content: nip44.v2.encrypt(JSON.stringify(reply), nip44.v2.utils.getConversationKey(bunkerSk, to)),
  }, bunkerSk)]));
}

// ---- CDP -------------------------------------------------------------------
const { send } = page;
const js = page.jsOrThrow;
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

const t = checker();
/** The page's time in ms: what this script dates or times must be on the same clock as the app's timers. */
const time = () => Date.now() + page.ahead();
/** `ms` of that time, ten times as fast and evenly: the signer and the relay answer in real time. */
const pause = async (ms) => { await page.skip(ms, { rate: 10 }); await wait(REST_MS); };
const check = (label, got, want) => t.equal(label, got, want);

// THE NOTICE RENDERS OUTSIDE THE MENU, which is the point of it, so this reads
// the whole document rather than `[role="menu"]`. The elapsed count comes back
// too: "not frozen" is the second assertion and a boolean cannot carry it.
const restoreNotice = () => js(`(() => {
  const m = (document.body.innerText || '').match(/Reconnecting to your signer…\\s*\\((\\d+)s\\)/);
  return m ? Number(m[1]) : null;
})()`);
const staleBanner = () => js(`/Signer disconnected/i.test(document.body.innerText || '')`);

const accountMenuText = () => js(`(() => {
  const m = [...document.querySelectorAll('[role="menu"]')]
    .find((el) => /sign out/i.test(el.innerText || ''));
  return m ? m.innerText : null;
})()`);
// `mousedown`, not `click`: the dismiss-on-outside listener is on mousedown.
async function closeAccountMenu() {
  await js(`(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return 1; })()`);
  await wait(300);
}
async function openAccountMenu() {
  if (await accountMenuText() !== null) return true;
  const triggers = await js(`document.querySelectorAll('button[aria-haspopup="menu"]').length`);
  for (let i = 0; i < triggers; i += 1) {
    await js(`(() => { const b = document.querySelectorAll('button[aria-haspopup="menu"]')[${i}]; if (b) b.click(); return true; })()`);
    await wait(300);
    if (await accountMenuText() !== null) return true;
  }
  return false;
}
/** The RECONNECT button's disabled state, or null when it is not rendered. */
const reconnectDisabled = () => js(`(() => {
  const b = [...document.querySelectorAll('button')].find((el) => /^Reconnect/i.test((el.innerText || '').trim()));
  return b ? b.disabled : null;
})()`);

const bootstrap = () => `(() => { localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'bunker');
  localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hex(clientSk) }))});
  return 1; })()`;

await send('Page.enable'); await send('Runtime.enable');

// ---- 1. the signer that never answers --------------------------------------
console.log('\n1. a signer that subscribes and says nothing');
await send('Page.navigate', { url: `${APP}/robots.txt` }); // no app code: nothing writes after the seed
await js(bootstrap());
seen.length = 0;
const t0 = time();
await send('Page.navigate', { url: APP });

// The quiet period: a healthy handshake settles inside it, so nothing may be on
// screen yet. Read at 3 s — before the notice's own 5 s threshold.
await pause(3000);
check('nothing on screen during the quiet period', await restoreNotice(), null);
check('and no stale banner either — nothing has settled', await staleBanner(), false);

// Past the threshold the wait must be visible with the menu CLOSED.
await pause(5000);
const first = await restoreNotice();
check('the wait is on screen, menu closed', typeof first === 'number', true);
check('the connect really went out', seen.includes('connect'), true);

await pause(4000);
const second = await restoreNotice();
check('the count moves — the sentence is not frozen', typeof second === 'number' && second > first, true);

check('the notice is inside the open menu too',
  await openAccountMenu() ? /Reconnecting to your signer/.test(await accountMenuText() ?? '') : 'menu would not open', true);
// No RECONNECT yet, and that is correct rather than a gap: <BunkerHealthBanner>
// renders off `bunkerStale`, which nothing has set — the attempt has not
// settled. The button is scenario 2's subject, once it has.
check('no reconnect button while nothing has settled', await reconnectDisabled(), null);
await closeAccountMenu();

// ---- 2. the settled answer takes over --------------------------------------
//
// The whole claim is that the notice covers the window and then GETS OUT OF THE WAY.
// The window, measured in real time on 2026-12-27: BUNKER_CALL_TIMEOUT_MS ends the restore
// at 30 s, the revive's first rung starts another one, and that ends at 63 s for good.
console.log('\n2. once it settles, the notice gives way to the banner');
await pause(Math.max(0, 28_000 - (time() - t0)));
check('the notice still stands at 28 s, before the app gives up', typeof await restoreNotice(), 'number');
await pause(Math.max(0, 95_000 - (time() - t0)));
check('the notice is gone', await restoreNotice(), null);
check('the session was not signed out', await js(`localStorage.getItem('bmb:signer')`), 'bunker');
check('the reconnect banner has taken over',
  await openAccountMenu() ? /signer disconnected/i.test(await accountMenuText() ?? '') : 'menu would not open', true);
check('and RECONNECT is pressable again', await reconnectDisabled(), false);

// THE PRESS, AND THE CLOSE. `busy` alone would report this button as pressable
// again the moment the panel is re-rendered, with the restore it started still
// on the wire for another 30 s.
await js(`(() => { const b = [...document.querySelectorAll('button')].find((el) => /^Reconnect/i.test((el.innerText || '').trim())); b.click(); return 1; })()`);
await wait(500);
check('RECONNECT is disabled while its own restore runs', await reconnectDisabled(), true);
await closeAccountMenu();
await openAccountMenu();
check('still disabled after the menu was closed and reopened', await reconnectDisabled(), true);
await closeAccountMenu();

// ---- 3. the must-still-work half -------------------------------------------
console.log('\n3. a healthy restore raises none of it');
answer = true;
await send('Page.navigate', { url: `${APP}/robots.txt` }); // no app code: nothing writes after the seed
await js(bootstrap());
seen.length = 0;
await send('Page.navigate', { url: APP });
await pause(8000);
check('no notice on a cold load that connected', await restoreNotice(), null);
check('no stale banner either', await staleBanner(), false);
check('the bunker really connected', seen.includes('connect'), true);

// ---- 4. the signer that QUEUES the signature -------------------------------
//
// THE FIELD BUG, driven end to end. Reported from an iPhone on an auto-Clave
// (`nostrconnect://`) pairing: sign-in works, the account menu says "Signer
// disconnected", RECONNECT succeeds, and the next action puts the banner back.
//
// Before the fix this failed at the first assertion below. `trackBunkerCall`
// bounded the call at BUNKER_CALL_TIMEOUT_MS (30 s), the expiry is an `Error`,
// so `isRemoteSignerError` was false and `markBunkerStale()` ran — the reconnect
// banner over a signer that was answering `ping` the whole time.
//
// The signature is requested through `window.nostr` rather than by driving a
// control, because that IS the adapter under test: the app publishes the
// signer's `nostrApi` there and reaches it the same way. It keeps the scenario
// about the transport instead of about whichever button happens to sign today.
console.log('\n4. a signer that answers ping but QUEUES the signature');
answer = true;
holdSign = true;
held.length = 0;
await send('Page.navigate', { url: `${APP}/robots.txt` }); // no app code: nothing writes after the seed
await js(bootstrap());
seen.length = 0;
await send('Page.navigate', { url: APP });
await pause(8000);
check('the session connected before anything is signed', seen.includes('connect'), true);

await js(`(() => {
  window.__signed = null;
  window.nostr.signEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'queued-approval probe' })
    .then((e) => { window.__signed = { ok: true, id: e.id }; })
    .catch((e) => { window.__signed = { ok: false, err: String(e && e.message ? e.message : e) }; });
  return 1;
})()`);
// PAST THE 30 s BOUND ON PURPOSE. That is the whole point: the old code gave up
// here, and the user has not tapped approve yet.
await pause(38000);

check('the signature is still outstanding, not failed', await js(`window.__signed`), null);
// THE MENU MUST BE OPEN to read the banner: <BunkerHealthBanner> renders inside
// <AccountMenu>, so `document.body.innerText` does not contain it while the menu
// is closed and the assertion would pass whatever the flag said. Scenario 2
// opens it for the same reason; this one nearly shipped without it, and a
// trivially-passing assertion is worse than none.
await openAccountMenu();
check('...and the banner does NOT claim the signer is disconnected', await staleBanner(), false);
// The probe is what earns that: a pong proves both directions of a link a bare
// timeout can only guess about.
check('...because it pinged the signer instead of accusing it', seen.includes('ping'), true);
check('...and it did NOT re-issue, which would queue a second approval',
  seen.filter((m) => m === 'sign_event').length, 1);

// The user taps approve. The request already in flight is the one that settles.
for (const req of held.splice(0)) send46(replyFor(req), req.from);
await pause(4000);
const signed = await js(`window.__signed`);
check('a late approval completes the signature that was waiting', signed?.ok, true);
check('...and the banner never went up', await staleBanner(), false);
await closeAccountMenu();

// ---- 5. a pasted link, and a person who needs a minute ----------------------
//
// The signer shows its person "approve this connection?" and says nothing meanwhile. The page
// waits BUNKER_CONNECT_TIMEOUT_MS, 90 s. #378 put the connect inside a call that gave up at 30 s,
// so the approval of a person who had to find the app and unlock it came to a closed connection.
const CARD = `document.querySelector('[role="dialog"]')`;
const inCard = (re) => `[...(${CARD}?.querySelectorAll('button') ?? [])].find((b) => b.offsetParent !== null && ${re}.test((b.innerText || b.getAttribute('aria-label') || '').trim()))`;
const cardText = () => js(`(${CARD}?.innerText ?? '')`);
const signedInAs = () => js(`localStorage.getItem('bmb:signer') === 'bunker' ? localStorage.getItem('bmb:npub') : null`);
/** A signed-out page that has just sent the pasted link. Returns the page's time then. */
async function pasteLink() {
  seen.length = 0; held.length = 0;
  await send('Page.navigate', { url: `${APP}/robots.txt` });
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))}); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/listen` });
  await openSheet();
  return connectLink();
}
async function openSheet() {
  const item = `[...document.querySelectorAll('[role="menu"] button, [role="menu"] a')].find((b) => /Sign in with Nostr/i.test(b.innerText))`;
  for (let i = 0; i < 40 && !(await js(`!!${item}`)); i += 1) {
    await js(`(document.querySelector('header button[aria-haspopup="menu"]')?.click(), 1)`);
    await wait(250);
  }
  await js(`(${item}.click(), 1)`);
  await page.until(`!!${inCard('/^Bunker URI/i')}`, 8000, 50);
}
async function connectLink() {
  await js(`(${inCard('/^Bunker URI/i')}.click(), 1)`);
  const box = `${CARD}?.querySelector('input[aria-label="bunker:// URI"]')`;
  await page.until(`!!${box}`, 5000, 50);
  await js(`(() => { const b = ${box}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(b, ${JSON.stringify(`bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}&secret=e2e`)}); b.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await page.until(`${inCard('/^Connect$/i')}?.disabled === false`, 3000, 50);
  await js(`(${inCard('/^Connect$/i')}.click(), 1)`);
  const at = time();
  for (let i = 0; i < 100 && !seen.includes('connect'); i += 1) await wait(50);
  return at;
}
const waiting = async () => /Connecting…/i.test(await cardText()) && !/Connection dropped/i.test(await cardText());

console.log('\n5. a pasted link, approved after 60 s');
answer = true; holdSign = false; holdConnect = true;
let pressed = await pasteLink();
check('the signer got the question', seen.filter((m) => m === 'connect').length, 1);
await pause(Math.max(0, 60_000 - (time() - pressed)));
check('after 60 s the window still waits, with no error', await waiting(), true);
for (const req of held.splice(0)) send46(replyFor(req), req.from);
await page.skipUntil(`localStorage.getItem('bmb:signer') === 'bunker'`, 10_000, { rate: 10 });
check('the approval signs the person in', await signedInAs(), npub);
check('...and the signer was asked once: one approval, not two', seen.filter((m) => m === 'connect').length, 1);

console.log('\n   the same link, never approved');
pressed = await pasteLink();
await pause(Math.max(0, 86_000 - (time() - pressed)));
check('at 86 s it still waits', await waiting(), true);
await pause(Math.max(0, 93_000 - (time() - pressed)));
check('at 93 s it says so, and Connect can be pressed again', [/Connection dropped/i.test(await cardText()), await js(`${inCard('/^Connect$/i')}?.disabled ?? null`)], [true, false]);
check('...nobody is signed in', await signedInAs(), null);
holdConnect = false;

// ---- 6. why a reopen does NOT wait 90 s --------------------------------------
//
// A phone signer that slept through the question never sees it: relays do not keep kind:24133.
// Only a second question reaches it, and the retry ladder sends that 2 s after the first gives up.
console.log('\n6. a reopen whose first question was lost');
answer = false;
await send('Page.navigate', { url: `${APP}/robots.txt` });
await js(bootstrap());
seen.length = 0;
const reopened = time();
await send('Page.navigate', { url: APP });
for (let i = 0; i < 100 && !seen.includes('connect'); i += 1) await wait(50);
await pause(5000);
answer = true; // awake now, and it knows nothing of a question
await page.skipUntil('!!window.nostr', 110_000, { rate: 10 });
const back = Math.round((time() - reopened) / 1000);
check(`the session is back before 45 s (${back} s)`, await js('!!window.nostr') && back < 45, true);
check('...because the app asked a second time', seen.filter((m) => m === 'connect').length, 2);

// ---- 7. an approval that comes after the person left --------------------------
//
// The attempt went on after its window was closed, and its approval then stored and installed the
// link's account over whoever had signed in by then, with that person's wallet still connected.
const approve = () => { for (const req of held.splice(0)) send46(replyFor(req), req.from); };
const session = () => js(`(async () => [localStorage.getItem('bmb:npub'), localStorage.getItem('bmb:signer'), localStorage.getItem('bmb:bunker'), (await window.nostr?.getPublicKey?.()) ?? null, localStorage.getItem('bmb:nwc_id')])()`);
const NOBODY = [null, null, null, null, null];
answer = true; holdConnect = true;

console.log('\n7. the window closed, another account signed in, and then the approval');
const other = getPublicKey(generateSecretKey()); const otherNpub = nip19.npubEncode(other);
const wallet = 'ab'.repeat(32);
pressed = await pasteLink();
await js(`(${inCard('/^(×|Close)$/i')}.click(), 1)`);
check('the window is closed', await page.until(`!${CARD}`, 3000, 50), true);
await js(`(window.nostr = { getPublicKey: async () => ${JSON.stringify(other)}, signEvent: async () => { throw new Error('User rejected the request'); } }, 1)`);
await openSheet();
await js(`(${inCard('/^Browser Extension/i')}.click(), 1)`);
check('another account signs in', await page.until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(otherNpub)}`, 5000, 50), true);
await js(`(localStorage.setItem('bmb:nwc_id', ${JSON.stringify(wallet)}), 1)`);
await pause(Math.max(0, 60_000 - (time() - pressed)));
check('the first question is still open at the signer', held.length, 1);
approve();
await pause(5000);
check('the account, its signer and its wallet stay', await session(), [otherNpub, null, null, other, wallet]);

console.log('\n   Back, and then the approval');
await pasteLink();
await js(`(${inCard('/Back$/i')}.click(), 1)`);
await pause(10_000);
approve();
await pause(5000);
check('nobody is signed in', await session(), NOBODY);
await js(`(${inCard('/^Bunker URI/i')}?.click(), 1)`);
check('...and the link can be connected again', await page.until(`${inCard('/^Connect$/i')}?.disabled === false`, 3000, 50), true);

console.log('\n   the link in the field is changed while its question waits');
await pasteLink();
await js(`(() => { const b = ${CARD}.querySelector('input[aria-label="bunker:// URI"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(b, b.value + '2'); b.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
check('Connect is ready for the other link', await page.until(`${inCard('/^Connect$/i')}?.disabled === false`, 1000, 50), true);
await js(`(document.dispatchEvent(new Event('visibilitychange')), 1)`);
await pause(10_000);
check('nothing is asked for it before a press', held.length, 1);
approve();
await pause(5000);
check('the approval of the old link signs nobody in', await session(), NOBODY);

console.log('\n   Back, with a signer that said "not yet"');
holdConnect = false; notYet = true;
await pasteLink();
const asked = () => seen.filter((m) => m === 'connect').length;
for (let i = 0; i < 600 && asked() < 3; i += 1) await pause(200);
// The app keeps a "not yet" for about 5 s, in case another answer comes, and then pauses for 8 s.
await pause(7000);
check('the third question is out, and the app pauses', [asked(), await waiting()], [3, true]);
await js(`(${inCard('/Back$/i')}.click(), 1)`);
await page.until(`!!${inCard('/^Bunker URI/i')}`, 2000, 50);
await js(`(${inCard('/^Bunker URI/i')}?.click(), 1)`);
await wait(200);
check('Connect is ready at once, not after the pause', await js(`${inCard('/^Connect$/i')}?.disabled ?? null`), false);
const before = asked();
await pause(12_000);
check('...and the signer is asked nothing more', asked(), before);
notYet = false; holdConnect = true;

console.log('\n   back from the signer app while the first question waits');
pressed = await pasteLink();
await pause(Math.max(0, 60_000 - (time() - pressed)));
await js(`(document.dispatchEvent(new Event('visibilitychange')), 1)`);
for (let i = 0; i < 100 && held.length < 2; i += 1) await wait(50);
check('the app asks once more', held.length, 2);
await pause(Math.max(0, 95_000 - (time() - pressed)));
check('the end of the first question says nothing: the second one waits', await waiting(), true);
approve();
await page.skipUntil(`localStorage.getItem('bmb:signer') === 'bunker'`, 10_000, { rate: 10 });
await pause(3000);
check('the approval signs in, once, and the window closes', [await signedInAs(), await js(`!${CARD}`), await js('window.nostr.getPublicKey()')], [npub, true, pk]);
holdConnect = false;

console.log(t.fails === 0 ? '\nAll bunker-restore checks passed.\n' : `\n${t.fails} FAILED\n`);
await exit(t.fails === 0 ? 0 : 1);
