// End-to-end for the NIP-51 mute list's PRIVATE HALF, against nothing but this
// machine.
//
// Usage:
//   npm run dev                  # in another terminal
//   npm run e2e:mutes            # headless
//   npm run e2e:mutes -- --headed --keep
//   npm run e2e:mutes -- --only=6
//
// WHAT MAKES THIS WORTH HAVING. `check:mutes` pins `classifyMuteContent` and
// `parseMuteTags`, which are pure. Neither can see the WIRING, and the wiring is
// the whole bug: a cold start that fires `nip04_decrypt` at a payload written in
// NIP-44, a republish that re-encodes another client's list into a cipher that
// client cannot open, a blob that is dropped instead of carried. Every one of
// those looks correct on screen and is invisible to a unit test — which is
// exactly what `e2e-favorites.mjs` says about the feature it covers.
//
// So this drives the real app in a real browser with a REAL signer (a throwaway
// key in this process, reached over a CDP binding, so `window.nostr` is
// indistinguishable from an extension and both ciphers are nostr-tools' actual
// implementations) and a REAL relay (the same ~40 lines of NIP-01 that
// `npm run relay` starts, with replaceable-event semantics).
//
// NOTHING REACHES A PUBLIC RELAY and the key is generated per run.
//
// What it pins, in order of what it costs when wrong:
//   1. A NIP-44 private half is READ. This is the reported bug: it was sent to
//      nip04_decrypt and came back `Invalid base64`.
//   2. A NIP-44 list is REPUBLISHED AS NIP-44. Re-encoding it as NIP-04 makes
//      it unreadable to the client that wrote it, from a publish that looks
//      entirely successful here.
//   3. A NIP-04 private half still works, and still republishes as NIP-04.
//   4. A half we cannot open is carried BYTE FOR BYTE, and says so on screen.
//   5. A REAL NIP-46 bunker is not asked to decrypt on a cold start, and an
//      error it ANSWERS with does not get reported as a dead transport.
//
// Scenario 5 stands up an actual remote signer — 60-odd lines of NIP-46 against
// the same local relay — rather than just writing `bmb:signer = 'bunker'`. That
// shortcut does not work and the reason is worth recording: with no stored
// session, `restoreBunkerSigner()` fails immediately and
// `abandonRestoredSession()` clears `bmb:signer` and `bmb:npub` inside a
// second, so the app is signed OUT before the gate is ever read. Measured: both
// keys null at the 1000 ms mark. A test built on that shortcut asserts nothing
// about bunkers, and would have reported a failure in code that is correct.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { REST_MS } from './page-clock.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = localAppUrl('http://localhost:3000'); // APP_URL overrides it, on this machine only
const KEEP = process.argv.includes('--keep');
// `--only=6` or `--only=2,2b`: these parts alone. Each part seeds its own state.
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const section = (id, title) => {
  if (ONLY && !ONLY.includes(id)) return false;
  console.log(`\n--- ${id}. ${title} ---`);
  return true;
};
// NIP46_ERROR_GRACE_MS in lib/nostr/nip46-errors.ts: an ERROR answer waits this
// long for a result on the same id before the caller hears it, because a second
// signer app holding the same key may be the one that answered (see
// scripts/e2e-two-signers.mjs). Every timing below that follows a denial carries
// it. A plain .mjs cannot import the .ts constant, so `check:nip46error` asserts
// the value instead — change both together.
const GRACE_MS = 5000;

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.
(and \`rm -rf .next\` first if you have just run a production build)`);

// The browser comes from scripts/cdp.mjs: muted, on a free debug port, closed
// on any exit, `--no-sandbox` only when actually running as root, and left
// open by `--keep`.
const { page } = await launchChrome({ name: 'mutes', clock: true, args: ['--disable-gpu'] });

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);

// Two accounts to mute: one public tag, one hidden in the encrypted half. The
// private one is the whole point — if the read fails, it silently vanishes.
const PUBLIC_MUTE = '1'.repeat(64);
const PRIVATE_MUTE = '2'.repeat(64);
const ADDED = '5'.repeat(64); // blocked on this device, on no relay yet
const FOREIGN_WORD = 'a?iv=b'; // the trap: a keyword mute holding the NIP-04 separator

const published = [];
let muteReads = 0;
// The kind:10333 lists the app publishes (5k E).
const favPublished = [];
const relay = createRelay({
  port: 0,
  log: null,
  onEvent: (e) => { if (e.kind === 10000) published.push(e); if (e.kind === 10333) favPublished.push(e); },
  onReq: (filters) => { if (filters.some((f) => f.kinds?.includes(10000))) muteReads += 1; },
});
const { events } = relay;
// Port 0 and read back, never a fixed port: another run can already hold one.
const PORT = await relay.ready;

// Seed the relay directly rather than dialling it — `events` is exposed for
// exactly this. Each scenario replaces the last, which is what a replaceable
// event does and what the app has to cope with.
// A kind:10333 favorites list with ONLY a private half, for the steps that
// check that the favorites half opens with the mute list (5l, 5k).
function seedFavorites(content, createdAt) {
  for (const [id, e] of events) if (e.kind === 10333) events.delete(id);
  const ev = finalizeEvent({ kind: 10333, created_at: createdAt, tags: [], content }, sk);
  events.set(ev.id, ev);
  return ev;
}

function seedMuteList(content, createdAt) {
  for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
  const ev = finalizeEvent({
    kind: 10000,
    created_at: createdAt,
    tags: [['p', PUBLIC_MUTE]],
    content,
  }, sk);
  events.set(ev.id, ev);
  return ev;
}

// SEED TIMESTAMPS MUST BE IN THE PAST. `publishMuteList` stamps a republish with
// the real clock, and the relay enforces NIP-01 replacement — so a seed dated in
// the future makes the app's own publish the OLDER event, which the relay
// rejects with `OK false`. Nothing reaches `onEvent`, and the test reads it as
// "it never republished". Cost an entirely misleading failure once.
const T0 = Math.floor(Date.now() / 1000) - 3600;

const privateTags = [['p', PRIVATE_MUTE], ['word', FOREIGN_WORD]];
const privateJson = JSON.stringify(privateTags);

// ---- CDP -----------------------------------------------------------------
const { send } = page;
const js = page.jsOrThrow;
// @noble/hashes does not export ./utils in this version's `exports` map, so
// this stays local rather than dragging in a dependency for eight characters.
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---- the account menu ------------------------------------------------------
//
// TWO BANNERS THIS SUITE ASSERTS ON RENDER INSIDE IT — `<BunkerHealthBanner>`
// ("Signer disconnected") and `<BunkerApprovalNotice>` ("Waiting for you to
// approve") — and neither is in the document until the menu is opened. So an
// assertion over `document.body.innerText` is not a weaker version of this one,
// it is a different assertion: it can never see either banner, and it CAN see
// the feed. One of them failed on a Nostr note reading *"You can just build
// things, no permissions asked."*
//
// The trigger is found by role rather than by position: the header has more
// than one popup button, so each is clicked in turn until the menu holding
// "sign out" is the one on screen.
const accountMenuText = () => js(`(() => {
  const m = [...document.querySelectorAll('[role="menu"]')]
    .find((el) => /sign out/i.test(el.innerText || ''));
  return m ? m.innerText : null;
})()`);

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

/** Is the "Signer disconnected — …" reconnect banner showing? */
async function bannerInAccountMenu() {
  if (!await openAccountMenu()) return null; // reported as a failure, not a pass
  return /signer disconnected/i.test(await accountMenuText() ?? '');
}

await send('Page.enable'); await send('Runtime.enable');
const pageLog = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageLog.push('EXCEPTION: ' + (m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method !== 'Runtime.consoleAPICalled') return;
  const text = (m.params.args || []).map((a) => {
    if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
    return a.description ?? a.preview?.description ?? '';
  }).join(' ');
  pageLog.push(`${m.params.type}: ${text.slice(0, 300)}`);
});

// Counts what the page actually ASKS the signer for. This is how "the app fired
// nip04_decrypt at a NIP-44 payload" becomes an assertion instead of a guess.
const calls = [];
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  calls.push(fn);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});

await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    // Scenario 5k turns the extension OFF for some loads: an iPhone signed in
    // with Clave has no window.nostr at all until the bunker adapter installs.
    if (localStorage.getItem('e2e:no-ext') === '1') return;
    // Scenario 6: a NIP-07 signer that signs but has no cipher at all.
    const noCipher = localStorage.getItem('e2e:no-cipher') === '1';
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
    };
    if (noCipher) { delete window.nostr.nip44; delete window.nostr.nip04; }
  })();
` });

const t = checker();
const check = (l, a, b) => t.equal(l, a, b);

// Everything the app needs to consider itself signed in with a NIP-07
// extension, minus any favorites, so nothing else publishes during the run.
const bootstrap = (signerKind) => `(() => { localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', ${JSON.stringify(signerKind)});
  return 1; })()`;

// A page of this origin with NO APP on it, to set the storage of the next step on. A load
// of the app itself runs under the step before, and publishes that step's list, dated now,
// over the seed of this one: that was 8 of the 10 failures of 2026-12-20.
async function blank() {
  await send('Page.navigate', { url: `${APP}/manifest.json` });
  await page.until('document.readyState === "complete"');
}
/** `ms` of the page's time, then REST_MS of real time for what a skip does not wait for: the signers here. */
const pause = async (ms, how) => { await page.skip(ms, how); await wait(REST_MS); };
// Load the app and wait until it is done with the mute list: it has read it, and for 4 s
// nothing was read, asked of the signer or published. (A publish waits 1.5 s, then reads.)
// Those 4 s are the app's, so they are skipped, evenly: the relay and the signer answer in between.
async function loadApp() {
  const had = muteReads;
  await send('Page.navigate', { url: APP });
  const time = () => Date.now() + page.ahead();
  let last = ''; let since = time();
  for (const end = time() + 40000; time() < end; await page.skip(200, { rate: 10 })) {
    const now = [muteReads, calls.length, published.length].join();
    if (now !== last) { last = now; since = time(); }
    if (muteReads > had && time() - since > 4000) return;
  }
}
/** What this device changed and no relay has: the app's own record beside its saved list. */
const editsJs = (e) => `localStorage.setItem('bmb:mutes_edits:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify(e))});`;

// The store is not reachable from here — it is module state inside the bundle,
// not on `window` — so every assertion is made against what the app actually
// EMITS: the DOM for the notice, the relay for the events, and the signer
// binding for which cipher was asked for. That is a better boundary anyway:
// each of those is something a user or another client can observe.
//
// The notice is in the ACCOUNT MENU (2026-12-03), so it is not in the document
// until that menu is open. `noticeText` opens it first: read with the menu
// closed, "no notice is up" passes on nothing. A menu that will not open answers
// a string no assertion here accepts.
const noticeText = async () => {
  if (!await openAccountMenu()) return 'THE ACCOUNT MENU WOULD NOT OPEN';
  return js(`(() => {
    const m = [...document.querySelectorAll('[role="menu"]')].find((el) => /sign out/i.test(el.innerText || ''));
    const el = [...m.querySelectorAll('[role="status"]')].find((e) => /mute/i.test(e.textContent));
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null;
  })()`);
};
/** Press the notice's own load/retry button, in the open menu. */
// Unmute one account through the account menu: "Muted accounts" opens the
// list in place on main; on ui-batch it is a row that opens its own screen.
async function unmuteViaMenu(pubkeyHex) {
  if (!await openAccountMenu()) return false;
  await js(`(() => {
    const m = [...document.querySelectorAll('[role="menu"]')].find((el) => /sign out/i.test(el.innerText || ''));
    const row = m && (m.querySelector('[data-menu-row="muted"]')
      || [...m.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith('Muted accounts (')));
    if (row) row.click();
    return !!row;
  })()`);
  await wait(500);
  return js(`(() => {
    const span = document.querySelector('li span[title=${JSON.stringify(nip19.npubEncode(pubkeyHex))}]');
    const b = span && [...span.closest('li').querySelectorAll('button')].find((x) => /unmute/i.test(x.textContent || ''));
    if (b) b.click();
    return !!b;
  })()`);
}

async function pressLoad() {
  await noticeText();
  return js(`(() => {
    const n = [...document.querySelectorAll('[role="menu"] [role="status"]')].find((e) => /mute/i.test(e.textContent));
    const b = n && [...n.querySelectorAll('button')].find((x) => /load|retry/i.test(x.textContent));
    if (b) b.click();
    return !!b;
  })()`);
}
/** What a CLOSED menu shows: the dot, and the account button's accessible name. */
const closedSigns = () => js(`(() => {
  const b = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((x) => /^Account:/.test(x.getAttribute('aria-label') || ''));
  return { dot: !!b?.querySelector('[data-account-dot]'), named: /private mute list not opened/.test(b?.getAttribute('aria-label') || ''),
    onPage: [...document.querySelectorAll('main [role="status"]')].some((e) => /mute/i.test(e.textContent)) };
})()`);

console.log(`\n  throwaway npub ${npub.slice(0, 20)}…  relay ws://127.0.0.1:${PORT}\n`);

// ---------------------------------------------------------------------------
if (section('1', 'A NIP-44 private half is READ (the reported bug)')) {
  const nip44Content = nip44.v2.encrypt(privateJson, convo);
  const seeded = seedMuteList(nip44Content, T0);
  check('the seeded content is NIP-44 shaped (no "?iv=")', seeded.content.includes('?iv='), false);

  await blank();
  await js(bootstrap('nip07'));
  calls.length = 0;
  await loadApp();

  // THE ASSERTION THE BUG WOULD FAIL. Before this change the app called
  // nip04.decrypt on these bytes and the signer answered "Invalid base64".
  check('the app asked for nip44.decrypt', calls.includes('nip44.decrypt'), true);
  check('...and NEVER asked nip04.decrypt for a NIP-44 payload',
    calls.includes('nip04.decrypt'), false);

  const notice = await noticeText();
  check('no "couldn\'t open" notice is up', notice, null);
}

// ---------------------------------------------------------------------------
if (section('2', '...and is republished AS NIP-44, never downgraded to NIP-04')) {
  // Driven through a saved copy that is AHEAD, as every build before 2026-12-21
  // left it (a change inside the list, and its time in `updatedAt`), rather than
  // by clicking a mute button: a fresh home page has no notes on it and therefore
  // no mute control. (`e2e:mutesafe` presses MUTE.) It exercises one more
  // thing on the way: the cache round-trips through `coerceToMuteState`, so a
  // `privateCipher` that field-whitelist drops would show up here as a
  // downgrade rather than as a missing field.
  const relayAt = T0 + 100;
  seedMuteList(nip44.v2.encrypt(privateJson, convo), relayAt);

  const cache = JSON.stringify({
    publicPubkeys: [PUBLIC_MUTE],
    publicOtherTags: [],
    privatePubkeys: [PRIVATE_MUTE, ADDED],
    privateOtherTags: [['word', FOREIGN_WORD]],
    privateCipher: 'nip44',
    updatedAt: relayAt + 50, // local is ahead → republish
  });

  const before = published.length;
  await blank();
  await js(`${bootstrap('nip07')}; localStorage.setItem('bmb:muted:' + ${JSON.stringify(npub)}, ${JSON.stringify(cache)});`);
  await loadApp();

  check('it republished', published.length > before, true);
  const last = published[published.length - 1];
  if (last) {
    check('`content` is NOT NIP-04 — no "?iv=" appeared', last.content.includes('?iv='), false);
    let round = null;
    try { round = JSON.parse(nip44.v2.decrypt(last.content, convo)); } catch { /* stays null */ }
    check('the republished half is readable as NIP-44', Array.isArray(round), true);
    check('the private mute survived the round trip',
      !!round?.some((t) => t[0] === 'p' && t[1] === PRIVATE_MUTE), true);
    check('...with the block this device added', !!round?.some((t) => t[1] === ADDED), true);
    check('...and so did the "?iv="-bearing keyword mute',
      !!round?.some((t) => t[0] === 'word' && t[1] === FOREIGN_WORD), true);
    check('the public tag is still public',
      last.tags.some((t) => t[0] === 'p' && t[1] === PUBLIC_MUTE), true);
    check('the private mute did NOT leak into the public tags',
      last.tags.some((t) => t[1] === PRIVATE_MUTE), false);
  }
}

// ---------------------------------------------------------------------------
if (section('2b', 'a NIP-04 list is republished AS NIP-04, never upgraded')) {
  // The mirror image. Silently "upgrading" to NIP-44 is the same interop break
  // pointed the other way: unreadable to the client that wrote it.
  const relayAt = T0 + 300;
  seedMuteList(await nip04.encrypt(sk, pk, privateJson), relayAt);

  const cache = JSON.stringify({
    publicPubkeys: [PUBLIC_MUTE],
    publicOtherTags: [],
    privatePubkeys: [PRIVATE_MUTE, ADDED],
    privateOtherTags: [],
    privateCipher: 'nip04',
    updatedAt: relayAt + 50,
  });

  const before = published.length;
  await blank();
  await js(`${bootstrap('nip07')}; localStorage.setItem('bmb:muted:' + ${JSON.stringify(npub)}, ${JSON.stringify(cache)});`);
  await loadApp();

  check('it republished', published.length > before, true);
  const last = published[published.length - 1];
  if (last) {
    check('`content` is still NIP-04', last.content.includes('?iv='), true);
    let round = null;
    try { round = JSON.parse(await nip04.decrypt(sk, pk, last.content)); } catch { /* stays null */ }
    check('the republished half is readable as NIP-04', Array.isArray(round), true);
    check('the private mute survived, and the added one is there',
      [PRIVATE_MUTE, ADDED].every((p) => round?.some((t) => t[1] === p)), true);
  }
}

// ---------------------------------------------------------------------------
if (section('3', 'A NIP-04 private half still works')) {
  const nip04Content = await nip04.encrypt(sk, pk, privateJson);
  const seeded = seedMuteList(nip04Content, T0 + 500);
  check('the seeded content is NIP-04 shaped', seeded.content.includes('?iv='), true);

  await blank();
  await js(bootstrap('nip07'));
  calls.length = 0;
  await loadApp();

  check('the app asked for nip04.decrypt', calls.includes('nip04.decrypt'), true);
  check('...and did NOT ask nip44.decrypt for a NIP-04 payload',
    calls.includes('nip44.decrypt'), false);
  check('no "couldn\'t open" notice is up', await noticeText(), null);
}

// ---------------------------------------------------------------------------
if (section('4', 'A half we cannot open is carried BYTE FOR BYTE, and says so')) {
  // Neither cipher, and not a tag array: the "unknown" branch. It must reach no
  // signer at all and survive any republish unchanged.
  const opaque = 'this is not a ciphertext this app can classify';
  const relayAt = T0 + 600;
  seedMuteList(opaque, relayAt);

  // An unblock of a public entry waits here, so this scenario actually REPUBLISHES
  // and the carry-verbatim claim below is tested rather than assumed. (A block could
  // not: it belongs in the half that is shut, so it waits.) Without it there
  // is no new event and the assertion silently reads the previous scenario's —
  // which is what it did, and it reported a NIP-04 payload as a corrupted blob.
  const cache = JSON.stringify({
    publicPubkeys: [PUBLIC_MUTE],
    publicOtherTags: [],
    privatePubkeys: [],
    privateOtherTags: [],
    updatedAt: relayAt,
  });

  const before = published.length;
  await blank();
  await js(`${bootstrap('nip07')}; localStorage.setItem('bmb:muted:' + ${JSON.stringify(npub)}, ${JSON.stringify(cache)}); ${editsJs({ at: relayAt, add: [ADDED], remove: [PUBLIC_MUTE] })}`);
  calls.length = 0;
  await loadApp();

  check('no decrypt was attempted on an unrecognized shape',
    calls.some((c) => c.endsWith('.decrypt')), false);

  check('the closed menu shows it: the dot, the name, and no box on the home page',
    await closedSigns(), { dot: true, named: true, onPage: false });
  const notice = await noticeText();
  check('the withholding is ON SCREEN, not just in the console', /mute/i.test(notice ?? ''), true);
  if (notice) console.log(`        notice: ${notice}`);

  check('it republished', published.length > before, true);
  const after = published[published.length - 1];
  // THE POINT OF THE WHOLE PARK BRANCH: a half we could not read goes back up
  // exactly as it came down. Anything else destroys private mutes set in
  // another client, on someone else's device, with no undo.
  check('the opaque blob was carried byte for byte', after?.content, opaque);
  check('...the unblocked one is out', after?.tags.some((t) => t[1] === PUBLIC_MUTE), false);
  check('...and the block waits, in no public tag', [after?.tags.some((t) => t[1] === ADDED),
    await js(`JSON.parse(localStorage.getItem('bmb:mutes_edits:' + ${JSON.stringify(npub)})).add`)], [false, [ADDED]]);
}

// ---------------------------------------------------------------------------
if (section('5', 'A REAL NIP-46 bunker: after "ask me again instead", no cold-start decrypt; an error is not a disconnect')) {
  // A minimal remote signer speaking NIP-46 over the same local relay. It has
  // to be real: see the header for why writing `bmb:signer = 'bunker'` alone
  // signs the app out before the gate is read.
  //
  // The transport is kind:24133 with NIP-44-encrypted content — nostr-tools
  // 2.19.4's nip46.js uses the same chacha/HKDF construction `nip44.v2` exposes,
  // so the conversation key between the bunker key and the client key is all
  // that is needed to speak it.
  const bunkerSk = generateSecretKey();
  const bunkerPk = getPublicKey(bunkerSk);
  const clientSk = generateSecretKey();
  const clientPk = getPublicKey(clientSk);
  const rpcKey = nip44.v2.utils.getConversationKey(bunkerSk, clientPk);

  const seen = [];
  const seenIds = [];
  const seenAt = []; // when each of `seenIds` came in, on this process's clock
  // The ciphertext of each `nip44_decrypt`, so a step can tell the favorites
  // half from the mute half.
  const decrypted = [];
  let answerWithError = null; // when set, every RPC is answered with this error
  // Scenario 5d/5e: answer the first N requests of one method with an error and
  // then behave normally. This is Clave's shape — it does not hold a request
  // open while its user decides, it refuses immediately and delivers the real
  // result only once the tap happens. `denyFirst.left` counts DOWN.
  let denyFirst = null; // { method, left, error }
  // OFF until scenario 5d turns it on, and that is deliberate rather than
  // cautious. Scenarios 1-5c were written against a stub that answered
  // `sign_event` with "unsupported", so silently teaching it to sign would
  // change what lands on the relay underneath assertions that were not written
  // for it — the fixture-editing antipattern CLAUDE.md names. New behaviour goes
  // behind a flag the new scenario turns on.
  let signEnabled = false;
  // Scenario 5h: hold the answer on the wire for this long. The bug it
  // reproduces needs a cancel to land while a request is UNANSWERED, and a
  // local relay round trip is a few milliseconds — far too short to aim at.
  // Zero everywhere else, so no other scenario changes timing.
  let replyDelayMs = 0;
  // Scenario 5k: hold the NEXT `connect` answer (one only), so the page-load
  // restore finishes this long after the page starts. That is the iPhone shape:
  // Clave is woken by a push and answers seconds after the mute list was read.
  let connectDelayMs = 0;

  const relayWs = new WebSocket(`ws://127.0.0.1:${PORT}`);
  await new Promise((r) => relayWs.addEventListener('open', r));
  relayWs.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
  relayWs.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 'bunker') return;
    const ev = msg[2];
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(ev.content, rpcKey)); } catch { return; }
    seen.push(req.method);
    seenIds.push(req.id); seenAt.push(Date.now());
    if (req.method === 'nip44_decrypt') decrypted.push(req.params[1]);

    // The signer's ANSWER. `error` is what nostr-tools rejects with, unwrapped
    // as a bare string — which is exactly what makes it distinguishable from a
    // transport failure, and what scenario 5b turns on.
    let reply;
    if (denyFirst && denyFirst.method === req.method && denyFirst.left > 0) {
      denyFirst.left -= 1;
      reply = { id: req.id, error: denyFirst.error };
    } else if (answerWithError && req.method !== 'connect' && req.method !== 'get_public_key') {
      reply = { id: req.id, error: answerWithError };
    } else if (req.method === 'connect') reply = { id: req.id, result: 'ack' };
    else if (req.method === 'get_public_key') reply = { id: req.id, result: pk };
    else if (req.method === 'ping') reply = { id: req.id, result: 'pong' };
    else if (req.method === 'sign_event' && signEnabled) {
      // A bunker holds the user's key, so it can sign. NIP-46 passes the
      // template as a JSON string in params[0]; the answer is the finalized
      // event, also JSON-stringified.
      try { reply = { id: req.id, result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), sk)) }; }
      catch (e) { reply = { id: req.id, error: String((e && e.message) || e) }; }
    }
    else if (req.method === 'nip44_encrypt' && signEnabled) {
      // Behind the same flag as signing, for the same reason: 5k D needs a
      // bunker that can write a list, and nothing before it was written for one.
      try { reply = { id: req.id, result: nip44.v2.encrypt(req.params[1], convo) }; }
      catch (e) { reply = { id: req.id, error: String((e && e.message) || e) }; }
    }
    else if (req.method === 'nip44_decrypt') {
      // A bunker holds the user's key, so it can open a payload encrypted to
      // self. NIP-46 params are [third_party_pubkey, ciphertext]. Answering for
      // real is what lets scenario 5c test the SUCCESS path — 5b only ever
      // proved that an error answer is not a dead transport.
      try { reply = { id: req.id, result: nip44.v2.decrypt(req.params[1], convo) }; }
      catch (e) { reply = { id: req.id, error: String((e && e.message) || e) }; }
    }
    else reply = { id: req.id, error: `unsupported: ${req.method}` };

    const out = finalizeEvent({
      kind: 24133,
      created_at: Math.floor((Date.now() + page.ahead()) / 1000),
      tags: [['p', clientPk]],
      content: nip44.v2.encrypt(JSON.stringify(reply), rpcKey),
    }, bunkerSk);
    const emit = () => relayWs.send(JSON.stringify(['EVENT', out]));
    const holdMs = req.method === 'connect' && connectDelayMs > 0 ? connectDelayMs : replyDelayMs;
    if (req.method === 'connect') connectDelayMs = 0;
    if (holdMs > 0) page.hold(holdMs).then(emit); else emit(); // on the page's clock, so a skip skips it too
  });

  const nip44Content = nip44.v2.encrypt(privateJson, convo);
  seedMuteList(nip44Content, T0 + 700);

  await blank();
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'bunker');
    localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hex(clientSk) }))});
    // "ask me again instead", pressed: since 2026-12-06 a bunker opens the
    // private halves on load when nothing was chosen (5l). This step and the
    // ones after it pin the press path, which that choice brings back.
    localStorage.setItem(${JSON.stringify(`bmb:list_unlock:${npub}`)}, '0');
    return 1; })()`);
  // See the note in scenario 1: clear after the bootstrap load, not before it.
  calls.length = 0;
  seen.length = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);

  check('the bunker session survived the restore (not signed out)',
    await js(`localStorage.getItem('bmb:signer')`), 'bunker');
  check('the bunker really connected', seen.includes('connect'), true);

  // THE POLICY. `window.nostr` is now the bunker adapter, which declares both
  // ciphers, so a decrypt WOULD have gone out. It must not, because the signer
  // lives outside the browser.
  check('no unattended decrypt was sent to the bunker',
    seen.some((m) => m.endsWith('_decrypt')), false);
  check('...and none reached the extension stub either',
    calls.some((c) => c.endsWith('.decrypt')), false);

  check('the closed menu shows it: the dot, the name, and no box on the home page',
    await closedSigns(), { dot: true, named: true, onPage: false });
  const notice = await noticeText();
  check('the user is told the private half was withheld', /mute/i.test(notice ?? ''), true);
  if (notice) console.log(`        notice: ${notice}`);
  check('...and it is the "withheld" wording, not the "couldn\'t open" one',
    /wasn/i.test(notice ?? ''), true);

  console.log('\n  5b. an error the signer ANSWERS with is not a dead transport');
  // The unlock button spends the prompt on purpose. Answer it with an error and
  // the app must NOT conclude the link is down: `trackBunkerCall` distinguishes
  // a remote error (a bare string, so not an Error) from a timeout.
  //
  // The answer is held for a moment first: the notice unmounts with the menu, and
  // a menu closed and opened again mid-wait must not offer a second request.
  answerWithError = 'nip04_decrypt failed: Invalid base64';
  replyDelayMs = 6000;
  const loadButton = () => js(`(() => {
    const n = [...document.querySelectorAll('[role="menu"] [role="status"]')].find((e) => /mute/i.test(e.textContent));
    const b = n?.querySelector('button');
    return b ? { text: b.textContent, disabled: b.disabled } : null;
  })()`);
  const waiting = { text: 'loading…', disabled: true };
  const decryptsSeen = () => seen.filter((m) => m.endsWith('_decrypt')).length;
  await pressLoad();
  await wait(1500);
  check('while the signer is asked, the button waits', await loadButton(), waiting);
  // The way back ("ask me again instead") is one row down since the menu
  // cleanup: the "Keys & private lists" row shows in this same open menu, and
  // its value says the lists now open by themselves (e2e:accountmenu §5
  // presses it). The row only, so the notice above stays on screen.
  check('...and the way back is in the same open menu', await js(`(() => {
    const m = [...document.querySelectorAll('[role="menu"]')].find((el) => /sign out/i.test(el.innerText || ''));
    return m?.querySelector('[data-menu-row="keys"] [data-row-value]')?.textContent ?? null;
  })()`), 'Private lists open by themselves');
  check('...and the signer was asked once', decryptsSeen(), 1);
  await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || '')).click()`);
  await wait(300);
  check('the menu closed', await accountMenuText(), null);
  await noticeText();
  check('opened again, the button still waits', await loadButton(), waiting);
  await pressLoad();
  await wait(1000);
  check('...and a second press asks nothing more', decryptsSeen(), 1);
  await wait(14000);
  replyDelayMs = 0;
  check('the button is back once the signer answered', (await loadButton())?.disabled, false);

  check('the unlock did reach the bunker as a decrypt',
    seen.some((m) => m.endsWith('_decrypt')), true);
  check('...routed to nip44_decrypt, since the payload is NIP-44',
    seen.includes('nip44_decrypt'), true);

  const disconnected = await js(`/signer disconnected/i.test(document.body.innerText)`);
  check('the app does NOT claim the signer is disconnected', disconnected, false);

  console.log('\n  5c. opening the half once STICKS — it is not re-asked on the next load');
  // THE REPORTED BUG, and the reason this scenario exists at all. Everything
  // above was already true: the gate held, the notice appeared, the button sent
  // the right decrypt. And it still could not be fixed by pressing the button,
  // because nothing remembered the answer — the next load parked the identical
  // bytes and said the half stayed shut again.
  //
  // No pure check can see this. It is three separate modules agreeing across a
  // page load: the read records which ciphertext it opened, storage carries that
  // field, and the hydrator compares it to what the wire is holding now.
  answerWithError = null;
  seen.length = 0;
  const mutedKey = `localStorage.getItem('bmb:muted:' + ${JSON.stringify(npub)})`;
  const readMuted = async () => { const raw = await js(mutedKey); return raw ? JSON.parse(raw) : null; };

  await pressLoad();
  await pause(12000, { rate: 10 });

  check('the half opened, so the notice is gone', await noticeText(), null);
  check('...and the dot and the name went with it', await closedSigns(), { dot: false, named: false, onPage: false });
  const opened = await readMuted();
  check('the private mute is applied', opened?.privatePubkeys?.includes(PRIVATE_MUTE), true);
  check('the park is gone', opened?.unreadablePrivateContent ?? null, null);
  check('...and the ciphertext it was opened from is remembered',
    opened?.knownPrivateContent, nip44Content);

  seen.length = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);

  check('after a reload the dot does NOT come back', await closedSigns(), { dot: false, named: false, onPage: false });
  check('after a reload the notice does NOT come back', await noticeText(), null);
  // No prompt, even though pressing load granted a standing permission to
  // decrypt on load (`listDecryptOnLoadOk`): these are the bytes this device
  // already decoded, and `fetchMutedPubkeys` asks `alreadyOpened` before the
  // signer. Red on main from #316 until that check existed — every cold start
  // decrypted the unchanged half again.
  check('...and the bunker was not asked to decrypt again',
    seen.some((m) => m.endsWith('_decrypt')), false);
  const reloaded = await readMuted();
  check('...and the private mute survived the reload',
    reloaded?.privatePubkeys?.includes(PRIVATE_MUTE), true);

  // THE OTHER HALF, and what stops "never ask again" passing this scenario.
  // Another client rewrites the private half — same entries, but encryption is
  // non-deterministic, so the bytes are new — and that is a document this
  // device has never read. With the permission granted above it must be
  // DECRYPTED, not reused and not parked, and the new bytes become the ones
  // remembered.
  const rewritten = nip44.v2.encrypt(privateJson, convo);
  seedMuteList(rewritten, T0 + 800);
  seen.length = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);
  check('a REWRITTEN private half is decrypted, not reused',
    seen.includes('nip44_decrypt'), true);
  const afterRewrite = await readMuted();
  check('...and the new ciphertext is the one remembered now',
    afterRewrite?.knownPrivateContent, rewritten);
  check('...with the private mute still applied',
    afterRewrite?.privatePubkeys?.includes(PRIVATE_MUTE), true);
  check('...and no notice, since the permission covered it', await noticeText(), null);

  console.log('\n  5l. NOTHING chosen: a bunker opens BOTH private halves on load, once per version');
  // Chad, 2026-12-06, asked whether to decrypt on load with no press: "Both,
  // yes. Because I guess the user could set permissions in their signer for
  // this … the pop-up thing is kind of annoying." So with `bmb:list_unlock`
  // absent, `listDecryptOnLoadOk` is true for 'bunker'. He was told it costs
  // one request per new version of a list, not one per load, as Jumble does:
  // the second load below is what proves that, for BOTH lists.
  const unlockKey = `bmb:list_unlock:${npub}`;
  const favPlainKey = `bmb:fav_private_plain:${npub}`;
  const readFavPlain = async () => { const raw = await js(`localStorage.getItem(${JSON.stringify(favPlainKey)})`); return raw ? JSON.parse(raw) : null; };
  const FAV_ID = 'podcast:guid:5e0d6d1e-7a43-4c5b-9a43-2f3f1c0d6b11';
  const favPlain = JSON.stringify([['i', FAV_ID]]);
  let favContent = nip44.v2.encrypt(favPlain, convo);
  seedFavorites(favContent, T0 + 850);
  let muteContent = nip44.v2.encrypt(privateJson, convo);
  seedMuteList(muteContent, T0 + 850);
  await js(`(() => { localStorage.removeItem(${JSON.stringify(unlockKey)}); return 1; })()`);
  calls.length = 0;
  seen.length = 0;
  decrypted.length = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);
  check('5l: no press, and the bunker opened the mute half once', decrypted.filter((c) => c === muteContent).length, 1);
  check('5l: ...and the favorites half once', decrypted.filter((c) => c === favContent).length, 1);
  check('5l: ...and nothing went to the page\'s own window.nostr', calls.some((c) => c.endsWith('.decrypt')), false);
  check('5l: no mute notice', await noticeText(), null);
  check('5l: the private mute is applied', (await readMuted())?.privatePubkeys?.includes(PRIVATE_MUTE), true);
  check('5l: this device keeps the favorites plaintext of that ciphertext', await readFavPlain(), { content: favContent, plaintext: favPlain });

  seen.length = 0;
  decrypted.length = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);
  check('5l: a second load of the same two lists asks the bunker NOTHING', seen.filter((m) => m.endsWith('_decrypt')), []);
  check('5l: ...and the private mute is still applied', (await readMuted())?.privatePubkeys?.includes(PRIVATE_MUTE), true);
  check('5l: ...and no notice', await noticeText(), null);

  // The way back, for a user who pressed "load" once (so the block shows):
  // "ask me again instead" writes an explicit '0', so the bunker default
  // cannot turn itself back on. New versions of both lists then stay shut,
  // calmly. The block is inline in the menu on main, and behind the "Keys &
  // private lists" row on ui-batch. That row opens a sub-screen with no "Sign
  // out" on it, so the menu is found by its keys screen too.
  await js(`(() => { localStorage.setItem(${JSON.stringify(unlockKey)}, '1'); return 1; })()`);
  await send('Page.navigate', { url: APP }); await pause(8000);
  await openAccountMenu();
  const pressAskAgain = () => js(`(() => {
    const m = [...document.querySelectorAll('[role="menu"]')].find((el) => /sign out/i.test(el.innerText || '') || el.querySelector('[data-menu-screen="keys"]'));
    const b = m && [...m.querySelectorAll('button')].find((x) => /ask me again instead/i.test(x.textContent || ''));
    if (b) { b.click(); return 'pressed'; }
    const row = m && m.querySelector('[data-menu-row="keys"]');
    if (row) { row.click(); return 'row'; }
    return null;
  })()`);
  let askAgain = await pressAskAgain();
  if (askAgain === 'row') { await wait(500); askAgain = await pressAskAgain(); }
  const optedOut = askAgain === 'pressed';
  check('5l: "ask me again instead" was pressed', optedOut, true);
  check('5l: ...and it is stored as an explicit no', await js(`localStorage.getItem(${JSON.stringify(unlockKey)})`), '0');
  favContent = nip44.v2.encrypt(favPlain, convo);
  seedFavorites(favContent, T0 + 860);
  muteContent = nip44.v2.encrypt(privateJson, convo);
  seedMuteList(muteContent, T0 + 860);
  seen.length = 0;
  decrypted.length = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);
  check('5l: after it, new versions of both lists are NOT decrypted', seen.filter((m) => m.endsWith('_decrypt')), []);
  check('5l: ...and the mute notice is the calm one', /wasn/i.test(await noticeText() ?? ''), true);
  // "Mute list" off: the bunker is not asked for the mute half, whatever the reading switch says.
  await js(`(() => { localStorage.setItem(${JSON.stringify(unlockKey)}, '1'); localStorage.setItem('bmb:nostr_sync:mutes:${npub}', '0'); return 1; })()`);
  decrypted.length = 0; muteReads = 0;
  await send('Page.navigate', { url: APP }); await pause(20000);
  check('5l: with "Mute list" off the bunker opens the favorites half only, and the list is not read', [decrypted.filter((c) => c === muteContent).length, decrypted.filter((c) => c === favContent).length, muteReads], [0, 1, 0]);
  check('5l: ...with no mute notice', await noticeText(), null);
  await js(`(() => { localStorage.removeItem('bmb:nostr_sync:mutes:${npub}'); return 1; })()`);
  // Back to the permission 5c granted, which 5k is written against.
  await js(`(() => { localStorage.setItem(${JSON.stringify(unlockKey)}, '1'); return 1; })()`);

  console.log('\n  5k. a bunker that answers LATE at a cold start: the half opens from the BUNKER');
  // THE RACE BEHIND "IT SAYS MY MUTE LIST WASN'T OPENED" ON AN iPHONE. The
  // page-load restore installs the bunker adapter only once the signer answers
  // `connect` — Clave answers after a push wakes it, seconds in — while the mute
  // list is read as soon as the relays answer. Everything above ran on a local
  // relay where the restore wins by a mile, so the decrypt always found the
  // adapter. Hold the `connect` answer and the read gets there first:
  //  - with an extension in the page (Chad's Safari has one), the decrypt went
  //    to THAT signer, `activeNostr()` falling back to `window.nostr`;
  //  - with none, there was no cipher at all, and the half parked as
  //    "⚠ Your signer couldn't open your private mute list" — a fault claimed
  //    about a signer nobody had asked.
  // Each load seeds a NEW ciphertext, so the device has not opened it before
  // and the permission from 5c must spend a real decrypt.
  // The late answers and these waits run on the page's clock, evenly at 10 times the speed.
  const EVEN = { rate: 10 };
  // LIST_SIGNER_WAIT_MS in lib/nostr/signer.ts: how long the read waits for a
  // restore still on the wire. A plain .mjs cannot import the .ts constant.
  const SIGNER_WAIT_MS = 20000;
  // Each load also seeds a NEW favorites ciphertext: the favorites half takes
  // the same wait, and the same "open it when the signer is back".
  let lateFav = null;
  const lateLoad = async ({ ext, delayMs, at }) => {
    const content = nip44.v2.encrypt(privateJson, convo);
    seedMuteList(content, at);
    lateFav = nip44.v2.encrypt(favPlain, convo);
    seedFavorites(lateFav, at);
    await js(`(() => { ${ext ? `localStorage.removeItem('e2e:no-ext')` : `localStorage.setItem('e2e:no-ext', '1')`}; return 1; })()`);
    connectDelayMs = delayMs;
    calls.length = 0;
    seen.length = 0;
    await send('Page.navigate', { url: APP });
    return content;
  };

  // A. An extension in the page, and the bunker 5 s late.
  let lateContent = await lateLoad({ ext: true, delayMs: 5000, at: T0 + 900 });
  await pause(18000, EVEN);
  check('A: no decrypt reached the page\'s own window.nostr',
    calls.some((c) => c.endsWith('.decrypt')), false);
  check('A: the BUNKER was asked, once it answered', seen.includes('nip44_decrypt'), true);
  check('A: the new ciphertext is the one remembered', (await readMuted())?.knownPrivateContent, lateContent);
  check('A: no notice', await noticeText(), null);
  check('A: the favorites half was opened by the BUNKER too', decrypted.includes(lateFav) && (await readFavPlain())?.content === lateFav, true);

  // B. No extension (an iPhone with Clave), the bunker 5 s late.
  lateContent = await lateLoad({ ext: false, delayMs: 5000, at: T0 + 950 });
  await pause(18000, EVEN);
  check('B: the bunker was asked', seen.includes('nip44_decrypt'), true);
  check('B: the new ciphertext is the one remembered', (await readMuted())?.knownPrivateContent, lateContent);
  check('B: no notice, and no "couldn\'t open" claim', await noticeText(), null);
  check('B: no dot on the closed menu either', (await closedSigns()).dot, false);
  check('B: the favorites half opened after the wait', (await readFavPlain())?.content, lateFav);

  // C. The bunker later than the read will wait — later, in fact, than the
  // restore itself waits (BUNKER_CALL_TIMEOUT_MS, 30 s), so the restore ends
  // `unreachable`: what an iPhone relaunch often gets. The half stays shut for
  // now and says so CALMLY, since nothing failed. The reconnect ladder tries
  // again 2 s after the failure (BUNKER_RETRY_GAPS_MS), the signer answers that
  // one at once, and the half must then open BY ITSELF, with no press.
  // The read's wait starts when it reaches the decrypt, after the relays have
  // answered — not at the navigation — so the notice is polled for rather than
  // read at a guessed moment.
  const lateDelay = SIGNER_WAIT_MS + 15000;
  const time = () => Date.now() + page.ahead();
  const lateStarted = time();
  lateContent = await lateLoad({ ext: false, delayMs: lateDelay, at: T0 + 1000 });
  await page.skip(SIGNER_WAIT_MS - 2000, EVEN);
  let lateNotice = null;
  while (lateNotice === null && time() - lateStarted < lateDelay - 2000) {
    lateNotice = await noticeText();
    if (lateNotice === null) await page.skip(1000, EVEN);
  }
  await wait(REST_MS);
  check('C: while the signer is away, the calm wording', /wasn/i.test(lateNotice ?? ''), true);
  check('...never the "couldn\'t open" one', /couldn/i.test(lateNotice ?? ''), false);
  check('...and nothing was asked of anyone yet', seen.some((m) => m.endsWith('_decrypt')), false);
  // Polled, not a fixed wait: the half opens on the reconnect ladder's retry,
  // a few seconds after the held answer, and a fixed 10 s margin failed once
  // on a busy machine with nothing wrong.
  await page.skip(Math.max(0, lateDelay - (time() - lateStarted)), EVEN);
  for (let i = 0; i < 30; i++) {
    if (seen.includes('nip44_decrypt') && (await readMuted())?.knownPrivateContent === lateContent
      && decrypted.includes(lateFav) && (await noticeText()) === null) break;
    await page.skip(1000, EVEN);
  }
  check('C: once it answered, the bunker was asked', seen.includes('nip44_decrypt'), true);
  check('C: the half opened with no press', (await readMuted())?.knownPrivateContent, lateContent);
  check('C: the notice went by itself', await noticeText(), null);
  check('C: the favorites half opened by itself too, from the bunker', decrypted.includes(lateFav) && (await readFavPlain())?.content === lateFav, true);

  // D. A PUBLISH in the same window. `publishMuteList` writes decoded private
  // entries as PUBLIC p-tags when the signer has no cipher — right for a signer
  // that lacks one, a leak for a bunker that is merely reconnecting, because the
  // page's extension (same key here) would still SIGN it. The load publishes by
  // itself when a change waits on this device and the half is one it has
  // opened: seed the remembered ciphertext again, leave a block waiting, and hold
  // `connect`. Every kind:10000 that lands must keep the private mute private.
  signEnabled = true;
  // C's ciphertext when C opened it; else the same bytes, so D still runs.
  const knownNow = (await readMuted())?.knownPrivateContent ?? lateContent;
  const dSeed = seedMuteList(knownNow, T0 + 1100);
  await js(`(() => { ${editsJs({ at: T0 + 1000, add: [ADDED], remove: [] })} localStorage.removeItem('e2e:no-ext'); return 1; })()`);
  const publishedBefore = published.length;
  // Long enough that the load's publish has fired and is waiting when the
  // unmute below lands, short of LIST_SIGNER_WAIT_MS and the 30 s call timeout.
  connectDelayMs = 14000;
  calls.length = 0;
  seen.length = 0;
  await send('Page.navigate', { url: APP });
  // A CHANGE DURING THE WAIT. The debounce does not make runs take turns, so
  // the unmute fires a second publish that waits beside the first, and both
  // wake together when the bunker is back. A run that read the list before
  // its wait signs the list as it was before the unmute, in the same second
  // as the newer one, so the relay may keep either.
  await pause(7000, EVEN);
  const dUnmuteAt = published.length;
  const unmuted = await unmuteViaMenu(PUBLIC_MUTE);
  check('D: the unmute was pressed while the bunker was still away', unmuted && !seen.includes('nip44_decrypt') && published.length === dUnmuteAt, true);
  await pause(16000, EVEN);
  const dPublished = published.slice(publishedBefore);
  const dAfterUnmute = published.slice(dUnmuteAt);
  check('D: lists were published after the unmute', dAfterUnmute.length > 0, true);
  check('D: no list published after the unmute still names the unmuted account',
    dAfterUnmute.some((e) => e.tags.some((t) => t[0] === 'p' && t[1] === PUBLIC_MUTE)), false);
  check('D: the load published the list (a block was waiting)', dPublished.length > 0, true);
  check('D: no published list names the private mute in a PUBLIC tag',
    dPublished.some((e) => e.tags.some((t) => t[0] === 'p' && t[1] === PRIVATE_MUTE)), false);
  check('D: every published list carries it in the encrypted half',
    dPublished.every((e) => { try { return nip44.v2.decrypt(e.content, convo).includes(PRIVATE_MUTE); } catch { return false; } }), true);
  check('D: signed by the account, not left to the page\'s signer',
    dPublished.every((e) => e.pubkey === pk) && !calls.includes('signEvent'), true);
  check('...and the relay holds a newer list than the seed', dPublished.some((e) => e.created_at > dSeed.created_at), true);

  // E. The FAVORITES half in the same window. The list on the relay is the
  // one C left in this device's plaintext cache, so opening it needs no
  // decrypt — and a favorite added on this device makes the load publish. The
  // cache must not open the half before the bunker is back: the publish
  // encrypts and signs, and only the bunker may. (Asked before the wait, the
  // half opened at once, the publish found no cipher, refused as "couldn't
  // open", and nothing tried again.)
  const E_GUID = 'fce40d63-ef30-5c85-af07-d99b3c759807';
  const favBefore = favPublished.length;
  await js(`(() => { const n = ${JSON.stringify(npub)};
    localStorage.setItem('bmb:fav_privacy:' + n, 'private');
    const k = 'bmb:favorites:' + n; const v = JSON.parse(localStorage.getItem(k) || '{}');
    v[${JSON.stringify(E_GUID)}] = { id: 0, podcastGuid: ${JSON.stringify(E_GUID)}, title: 'E2E local favorite', medium: 'music', addedAt: 1 };
    localStorage.setItem(k, JSON.stringify(v)); localStorage.removeItem('e2e:no-ext'); return 1; })()`);
  check('E: the relay list is the one this device holds the plaintext of', (await readFavPlain())?.content, lateFav);
  connectDelayMs = 10000;
  calls.length = 0;
  seen.length = 0;
  await send('Page.navigate', { url: APP });
  await pause(7000, EVEN);
  check('E: while the bunker is away, no favorites list was published', favPublished.length, favBefore);
  check('E: ...and the page\'s own signer was not used', calls.filter((c) => /signEvent|crypt/.test(c)), []);
  await pause(20000, EVEN);
  const ePublished = favPublished.slice(favBefore);
  check('E: once it answered, the favorite added here was published, in the private half',
    ePublished.some((e) => { try { return nip44.v2.decrypt(e.content, convo).includes(E_GUID); } catch { return false; } }), true);
  check('E: ...encrypted and signed by the bunker, not the page',
    seen.includes('nip44_encrypt') && seen.includes('sign_event') && !calls.some((c) => /signEvent|crypt/.test(c)), true);
  check('E: ...and the unchanged half was not decrypted again', seen.includes('nip44_decrypt'), false);
  signEnabled = false;

  // Back to the footing 5d onward was written for: the extension stub in the
  // page and the bunker installed. These bytes are known, so this load asks
  // nothing.
  connectDelayMs = 0;
  await js(`(() => { localStorage.removeItem('e2e:no-ext'); return 1; })()`);
  await send('Page.navigate', { url: APP }); await pause(20000);

  console.log('\n  5d. a QUEUED approval is asked again, on a NEW request id');
  // THE CLAVE SHAPE, and the only automated proof of it there can be.
  // lib/nostr/bunker.ts imports nostr-tools and touches browser globals, so it
  // will never load under `node --experimental-strip-types` and can never have
  // a check:* script — the predicate it branches on (lib/nostr/nip46-errors.ts)
  // is pinned by check:nip46error, but the RE-ISSUE is only observable here.
  //
  // Driven straight at `window.nostr` rather than through a UI toggle. The unit
  // under test is adaptToWindowNostr -> withApprovalWait, and going through the
  // mute publisher would add a debounce, a relay read and a merge between the
  // assertion and the thing it is asserting about.
  //
  // Clave answers `permission denied` and then, once the user approves, sends
  // the real result on the SAME id — which nostr-tools 2.19.4 has already
  // deleted the listener for (`delete listeners[id]` right after
  // `handler.reject`). So the only way through is a fresh request, and that is
  // what the id assertion below is really checking.
  answerWithError = null;
  seen.length = 0;
  seenIds.length = 0; seenAt.length = 0;
  signEnabled = true;
  denyFirst = { method: 'sign_event', left: 1, error: 'permission denied' };

  const signStart = Date.now();
  const signed = await js(`(async () => {
    try {
      const ev = await window.nostr.signEvent({ kind: 1, created_at: 1700000000, tags: [], content: 'clave retry probe' });
      return JSON.stringify({ ok: true, id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at });
    } catch (e) { return JSON.stringify({ ok: false, err: String(e) }); }
  })()`);
  const signRes = JSON.parse(signed);
  const signMs = Date.now() - signStart;

  check('the denied signature still came back', signRes.ok, true);
  check('...signed by the account\'s own key', signRes.pubkey, pk);
  // The whole point: re-issuing must not disturb the template. A signer that
  // re-stamped created_at would produce a different event than the one the
  // caller built, which is the assumption every publisher in lib/nostr rests on.
  check('...over the template we handed in, unaltered', signRes.created_at, 1700000000);
  const signRequests = seen.filter((m) => m === 'sign_event');
  check('the request was issued twice', signRequests.length, 2);
  const signIds = seenIds.filter((_, i) => seen[i] === 'sign_event');
  check('...on two DIFFERENT request ids', signIds[0] !== signIds[1], true);
  // THE FIRST GAP IN BUNKER_APPROVAL_GAPS_MS IS 2.5 s, and this floor moved
  // down with it from 7000. What the assertion is for has not changed: the loop
  // must SLEEP between asks. A re-issue is a fresh approval prompt on a signer
  // that did not queue the request, so a loop that does not sleep hammers the
  // very screen the user is being asked to look at. The schedule still widens
  // to 8 s from the third ask; only the first two are dense, and only because
  // the user is demonstrably standing at the signer for those.
  check('...with the retry interval actually waited out', signMs >= 2000, true);
  const stillOk = await js(`/signer disconnected/i.test(document.body.innerText)`);
  check('a queued approval is not reported as a disconnect', stillOk, false);

  console.log('\n  5e. a terminal refusal is NOT retried — it fails fast');
  // The over-match direction, which is the expensive one: a signer that means
  // "no" must not be asked eleven more times over ninety seconds. Only the five
  // approval-pending phrasings may loop; everything else propagates at once.
  seen.length = 0;
  seenIds.length = 0; seenAt.length = 0;
  denyFirst = { method: 'sign_event', left: 1, error: 'user rejected the request' };

  const refusedStart = Date.now();
  const refused = await js(`(async () => {
    try { await window.nostr.signEvent({ kind: 1, created_at: 1700000001, tags: [], content: 'x' }); return 'resolved'; }
    catch (e) { return 'rejected:' + String(e); }
  })()`);
  const refusedMs = Date.now() - refusedStart;

  check('a refusal reaches the caller', String(refused).startsWith('rejected:'), true);
  check('...carrying the signer\'s own words', /user rejected the request/.test(String(refused)), true);
  check('...after exactly one request', seen.filter((m) => m === 'sign_event').length, 1);
  // The refusal waits out the error grace window — a result from another signer
  // app could still beat it — and nothing more. Under window + 2 s rather than
  // window + the first 2.5 s gap: the point is that a terminal refusal never
  // entered the loop at all, and "exactly one request" above is the proof.
  check('...and without waiting out the approval interval', refusedMs < GRACE_MS + 2000, true);

  console.log('\n  5g. the wait ends when the tab comes BACK, not when the timer says so');
  // THE iOS HALF OF THE RE-ISSUE, and the only place it can be exercised
  // without a phone. Approving happens in another app, so the switch back is
  // part of the act — and Safari suspends timers in a backgrounded tab, so a
  // plain setTimeout resumes on return with an arbitrary remainder still to
  // run. `waitBeforeReissue` therefore ends on the first of the timer, a
  // visibilitychange to visible, or a cancel.
  //
  // The page here is always visible, so a SYNTHETIC visibilitychange is what
  // stands in for the return — the listener's own test is
  // `visibilityState === 'visible'`, which is exactly the state a real return
  // arrives in. Scenario 5d above still covers the timer path, so the two
  // together pin both arms.
  seen.length = 0;
  seenIds.length = 0; seenAt.length = 0;
  denyFirst = { method: 'sign_event', left: 1, error: 'permission denied' };
  // Assert the premise rather than let it silently turn this into a slow copy
  // of 5d: if the harness ever runs the page hidden, the synthetic event is
  // ignored and the timer answers instead.
  check('the harness page is visible, so the wake is reachable',
    await js(`document.visibilityState`), 'visible');
  const wokeRaw = await js(`(async () => {
    const started = Date.now();
    const p = window.nostr.signEvent({ kind: 1, created_at: 1700000002, tags: [], content: 'clave wake probe' });
    // Lands inside the sleep. The denial is a local relay round trip, but it is
    // HELD for the error grace window before withApprovalWait sees it, so the
    // sleep starts at about GRACE_MS — fire 400 ms into it, not 400 ms in.
    setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), ${GRACE_MS} + 400);
    try { const ev = await p; return JSON.stringify({ ok: true, ms: Date.now() - started, created_at: ev.created_at }); }
    catch (e) { return JSON.stringify({ ok: false, err: String(e) }); }
  })()`);
  const woke = JSON.parse(wokeRaw);
  check('the denied signature still came back', woke.ok, true);
  check('...over the template we handed in, unaltered', woke.created_at, 1700000002);
  check('...on two requests, so it really was a re-issue',
    seen.filter((m) => m === 'sign_event').length, 2);
  const wokeIds = seenIds.filter((_, i) => seen[i] === 'sign_event');
  check('...on two DIFFERENT request ids', wokeIds[0] !== wokeIds[1], true);
  // The whole assertion: the first gap is 2.5 s and the return beat it. The
  // timer arm would answer at GRACE_MS + 2.5 s.
  check('...woken by the return rather than the 2.5 s gap', woke.ms < GRACE_MS + 2000, true);

  console.log('\n  5h. STOP WAITING clears the notice, and it STAYS clear');
  // THE REGRESSION TEST FOR A NOTICE THAT STUCK. Reported as: press Stop
  // waiting, the box goes, then it comes back and never leaves.
  //
  // The order is the whole bug, which is why this scenario is fiddly. A cancel
  // can only land while an attempt is UNANSWERED, and the generation check used
  // to sit after the sleep instead of before the re-arm — so the held answer
  // arrived, the catch put the notice back up, the loop slept, woke on a moved
  // generation and left through a `finally` whose generation guard refused to
  // clear what it had just set. Nothing waiting, notice on screen.
  //
  // Two denials and a held reply are what make that window aimable: the first
  // denial arms the notice, the second is stalled by `replyDelayMs` so the
  // press lands in the middle of it.
  seen.length = 0;
  seenIds.length = 0; seenAt.length = 0;
  denyFirst = { method: 'sign_event', left: 2, error: 'permission denied' };
  await js(`(() => {
    window.__bmbStuck = window.nostr.signEvent({ kind: 1, created_at: 1700000003, tags: [], content: 'stop waiting probe' });
    // It is MEANT to reject — the user cancels it. Nothing must be left holding
    // that rejection or the page logs an unhandled one over the assertions.
    window.__bmbStuck.catch(() => {});
    return true;
  })()`);
  // The first denial reaches withApprovalWait only after the error grace window.
  await wait(GRACE_MS + 900);
  // The account menu is where <BunkerApprovalNotice> renders outside the boost
  // modal, and every read below is scoped to that menu — see accountMenuText.
  const noticeShowing = async () =>
    /waiting for you to approve/i.test(await accountMenuText() ?? '');
  check('the account menu opened', await openAccountMenu(), true);
  check('the waiting notice reaches it', await noticeShowing(), true);
  // It names WHICH request, carrying the event kind from the adapter's label.
  // Without it a user whose signer is set to approve everything cannot tell
  // what is being refused, and neither can their bug report.
  check('...and names the request it is waiting on',
    /request: signing a note \(kind 1\)/i.test(await accountMenuText() ?? ''), true);
  // Stall the NEXT answer so the press below lands while it is on the wire.
  // Set now, before the 2.5 s gap elapses and the second ask goes out.
  replyDelayMs = 1500;
  await wait(2200);
  check('the signer was asked a second time', seen.filter((m) => m === 'sign_event').length, 2);
  const stopped = await js(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /stop waiting/i.test(x.textContent || ''));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  check('Stop waiting was pressed while the request was unanswered', stopped, true);
  await wait(300);
  check('the notice goes at once', await noticeShowing(), false);
  // The held denial lands inside this window — 1.5 s on the wire, then the
  // error grace window before the loop sees it. Before the fix it re-armed the
  // notice here and nothing ever took it down again.
  await wait(GRACE_MS + 4000);
  check('...and is STILL gone once the held answer arrives', await noticeShowing(), false);
  // The signer answered, so the transport is demonstrably alive — cancelling a
  // wait must not be dressed up as a disconnect. Readable here because the menu
  // holding both banners is open.
  check('a cancelled wait is not reported as a disconnect either',
    /signer disconnected/i.test(await accountMenuText() ?? ''), false);
  replyDelayMs = 0;
  denyFirst = null;
  // Put the menu back the way 5f expects to find it.
  await js(`(() => { document.body.click(); return true; })()`);
  await wait(200);

  // Deliberately NOT asserted: the give-up path at the end of the budget. A stub
  // that never relents costs 90 s of wall clock here, and adding a test-only
  // backdoor to the budget in a module on the money path is worse than leaving
  // that bound to review.
  console.log('\n  5f. a PAIRING denied once still signs in — the handshake retries too');
  // THE SECOND HALF OF 5d, AND IT SHIPPED MISSING. withApprovalWait was applied
  // to the adapter's methods only, on the reasoning that the connect paths own
  // their own timeouts and a retry underneath one would stall sign-in. The
  // handshake's `get_public_key` takes the same answers a signature does, so it
  // needs the same retry.
  //
  // `no permission` is the exact string a phone produced — and the field report
  // that supplied it blamed Clave for it, wrongly. Clave's source has never sent
  // it; it was Amber, holding the same key on another device, answering a
  // client it was never paired with (scripts/e2e-two-signers.mjs). The pattern
  // stays: with only such a signer answering, the call must still reach the
  // approval loop rather than fail outright, and that is what this pins.
  seen.length = 0;
  seenIds.length = 0; seenAt.length = 0;
  denyFirst = { method: 'get_public_key', left: 1, error: 'no permission' };

  // A record with no `pubkey`, as builds before #927 wrote it. Since then a saved
  // session holds the key and the restore asks `connect` alone, so with the record
  // 5e left `get_public_key` is never sent.
  await blank();
  await js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:bunker')); delete r.pubkey;
    localStorage.setItem('bmb:bunker', JSON.stringify(r)); return 1; })()`);
  seen.length = 0;
  seenIds.length = 0; seenAt.length = 0;
  await send('Page.navigate', { url: APP }); await wait(25000); // real time: the gap below is measured here

  check('the session came up despite the refusal', await js(`localStorage.getItem('bmb:signer')`), 'bunker');
  // SCOPED TO THE ACCOUNT MENU, and the whole-body version this replaces was
  // wrong twice over. `<BunkerHealthBanner>` renders INSIDE the menu, which is
  // closed — so scanning `document.body.innerText` could never have seen the
  // thing it names, and passed vacuously. What it COULD see is the feed: the
  // assertion failed on a Nostr note reading *"You can just build things, no
  // permissions asked."* An assertion over the whole page is an assertion over
  // whatever strangers published that day.
  check('...and the account menu is not offering a reconnect',
    await bannerInAccountMenu(), false);
  const pkRequests = seen.filter((m) => m === 'get_public_key');
  check('get_public_key was issued more than once', pkRequests.length >= 2, true);
  const pkIds = seenIds.filter((_, i) => seen[i] === 'get_public_key');
  check('...on DIFFERENT request ids', pkIds[0] !== pkIds[1], true);
  // The gap between the two requests: the error grace, then the first 2.5 s of
  // BUNKER_APPROVAL_GAPS_MS. It timed the script's own 25 s sleep before, so it could not fail.
  const pkAt = seenAt.filter((_, i) => seen[i] === 'get_public_key');
  check('...with the retry interval waited out', pkAt[1] - pkAt[0] >= GRACE_MS + 2000, true);

  console.log('\n  5j. A LOCKED window.nostr does not stop a signer installing');
  // THE EXTENSION CASE, injected the way an extension actually behaves.
  //
  // Several NIP-07 extensions install their provider with
  // `Object.defineProperty(window, 'nostr', { … writable: false })`, or as a
  // getter with no setter. Assigning to that from module code — strict mode —
  // throws `TypeError: "nostr" is read-only`, and every signer this app
  // installs ended in exactly that bare assignment.
  //
  // Reported from a desktop: the QR was scanned, **Clave paired successfully**,
  // the ack came back and `get_public_key` answered — then the last line of
  // `activateBunkerSigner` threw, so the words *"nostr" is read-only* appeared
  // under the QR and the app stayed signed out. Everything that mattered had
  // already worked.
  //
  // `Page.addScriptToEvaluateOnNewDocument` is what makes this faithful: the
  // lock has to exist BEFORE any app script runs, which is the one thing a
  // `Runtime.evaluate` after load cannot reproduce.
  // TWO LOCK SHAPES, TWO CORRECT OUTCOMES, and running only one of them is how
  // the first version of this scenario asserted the wrong thing.
  //
  //   writable:false, configurable:TRUE   — the common shape. `defineProperty`
  //     can still replace it, so the polyfill DOES take the global.
  //   writable:false, configurable:FALSE  — Sidecar's shape, the one reported.
  //     Nothing on the page can replace it, so the extension keeps the global
  //     and the app has to work anyway.
  //
  // The second is the case the accessor exists for; the first proves the
  // fallback in `setWindowNostr` is not dead code.
  for (const shape of [
    { configurable: true, label: 'configurable — the polyfill takes the global' },
    { configurable: false, label: 'NON-configurable (Sidecar) — the extension keeps it' },
  ]) {
    console.log(`\n     lock: ${shape.label}`);
    const lockScript = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(window, 'nostr', {
        value: { __lockedByFakeExtension: true },
        writable: false,
        configurable: ${shape.configurable},
        enumerable: true,
      });`,
    });
    await blank();
    await js(`(() => { localStorage.clear();
      localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
      localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
      localStorage.setItem('bmb:signer', 'bunker');
      localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hex(clientSk) }))});
      // The press below is the discriminating step, so keep the halves shut on
      // load ("ask me again instead"), as step 5 does.
      localStorage.setItem(${JSON.stringify(`bmb:list_unlock:${npub}`)}, '0');
      return 1; })()`);
    seen.length = 0;
    await send('Page.navigate', { url: APP }); await pause(20000);

    check('the bunker connected through the lock', seen.includes('connect'), true);
    check('...and the session is live', await js(`localStorage.getItem('bmb:signer')`), 'bunker');
    // Who owns the global differs by shape, and BOTH answers are correct.
    check('...global ownership is what the shape allows',
      await js(`!!(window.nostr && window.nostr.__lockedByFakeExtension)`), !shape.configurable);

    // THE DISCRIMINATING ASSERTION, and the only one of these that is.
    // Everything above passes on a build where the signer is unreachable: the
    // relay handshake is independent of the polyfill and `bmb:signer` is just a
    // string in localStorage. Only an operation that has to REACH the signer
    // tells the difference — so unlock the private mute half, the same control
    // scenario 5b uses, and require that a decrypt actually arrived.
    seen.length = 0;
    await pressLoad();
    await pause(12000, { rate: 10 });
    check('...and the app can still USE it — the unlock reached the bunker',
      seen.some((m) => m.endsWith('_decrypt')), true);

    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: lockScript.result.identifier });
  }

  console.log('\n  5i. SIGNING OUT tells the signer to forget this client');
  // THE PAIRING LIVES ON THE SIGNER'S SIDE TOO, and closing our socket does not
  // touch it — the app goes on listing this site as connected. Clave caps a user
  // at five connections, so every sign-in/sign-out cycle that does not revoke
  // burns one of five slots that only the user can reclaim, by hand, in another
  // app.
  //
  // `logout` is the NIP-46 method for it (nips#2373, Amber #460) and Clave
  // implements it. What this pins is the half that is ours: that the request is
  // actually PUT ON THE WIRE before the transport is torn down. Getting the
  // order wrong — closing first, as every other teardown path correctly does —
  // is silent, because sign-out succeeds either way and the leftover connection
  // is only visible inside the signer app.
  //
  // The stub answers `unsupported: logout`, which is deliberate: a signer that
  // does not implement it must not keep anyone signed in, so the assertion is
  // about the request going out, never about the answer.
  denyFirst = null;
  signEnabled = false;
  seen.length = 0;
  check('the session is still live before we sign out',
    await js(`localStorage.getItem('bmb:signer')`), 'bunker');
  check('the account menu opened', await openAccountMenu(), true);
  const signedOut = await js(`(() => {
    const m = [...document.querySelectorAll('[role="menu"]')].find((el) => /sign out/i.test(el.innerText || ''));
    if (!m) return false;
    const b = [...m.querySelectorAll('button')].find((x) => /^sign out$/i.test((x.textContent || '').trim()));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  check('sign out was pressed', signedOut, true);
  await wait(1500);
  check('the session is gone locally', await js(`localStorage.getItem('bmb:signer')`), null);
  check('...and a logout reached the signer', seen.includes('logout'), true);

  relayWs.close();
}

// ---------------------------------------------------------------------------
if (section('6', 'a signer with no cipher: a private mute stays private')) {
  const NEW_PRIVATE = '3'.repeat(64);
  const KEPT = /can.t keep a mute private on Nostr/;
  const noCipher = `localStorage.setItem('e2e:no-cipher', '1');`;
  const leaked = (e) => !!e && e.tags.some((t) => t[1] === PRIVATE_MUTE || t[1] === NEW_PRIVATE);
  const ciphered = () => calls.some((c) => /^nip(04|44)\./.test(c));

  // The relays' list, and what this device has beside it: a private block, and the unblock
  // of a public entry, which is the one thing this signer can send.
  const GONE = '6'.repeat(64);
  const seedWith = (tags, content, at) => {
    for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
    const ev = finalizeEvent({ kind: 10000, created_at: at, tags, content }, sk);
    events.set(ev.id, ev);
  };
  const state = (over) => ({ publicPubkeys: [PUBLIC_MUTE, GONE], publicOtherTags: [], privatePubkeys: [], privateOtherTags: [], ...over });
  const start = async (cache, edits, extra = noCipher) => {
    await blank();
    await js(`${bootstrap('nip07')}; ${extra} localStorage.setItem('bmb:muted:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify(cache))}); ${edits ? editsJs(edits) : ''}`);
    calls.length = 0;
    before = published.length;
    await loadApp();
    return published.length > before ? published[published.length - 1] : null;
  };
  // What this device filters by in private: the saved half with its own blocks in it.
  const kept = async () => js(`(() => { const get = (k) => JSON.parse(localStorage.getItem(k + ${JSON.stringify(npub)}) || 'null');
    const m = get('bmb:muted:'); return { p: [...m.privatePubkeys, ...(get('bmb:mutes_edits:')?.add ?? [])].sort(), w: m.privateOtherTags, flag: localStorage.getItem('bmb:mutes_kept_here:' + ${JSON.stringify(npub)}) }; })()`);
  const pOf = (e) => e?.tags.filter((t) => t[0] === 'p').map((t) => t[1]);
  let before = 0;

  // 6a. The relays' list has no private half.
  seedWith([['p', PUBLIC_MUTE], ['p', GONE]], '', T0 + 900);
  let last = await start(state(), { at: T0 + 900, add: [PRIVATE_MUTE], remove: [GONE] });
  check('6a: it published the unblock, and no private entry', pOf(last), [PUBLIC_MUTE]);
  check('6a: ...and an empty content: the relays had no private half', last?.content, '');
  check('6a: no cipher was asked for', ciphered(), false);
  check('6a: the menu says the private mutes stay on this device', KEPT.test(await noticeText() ?? ''), true);
  check('6a: ...and this device still has them', (await kept()).p, [PRIVATE_MUTE]);

  // 6a, reloaded. The relays now hold a NEWER copy without the private entries;
  // the load must keep them, not take that copy as it is.
  before = published.length;
  await loadApp();
  let k = await kept();
  check('6a reload: this device still has the private mute', k.p, [PRIVATE_MUTE]);
  check('6a reload: ...and remembers why', k.flag, '1');
  check('6a reload: the menu says so from the load', KEPT.test(await noticeText() ?? ''), true);
  check('6a reload: and nothing new is published', published.length, before);

  // 6a, the copy an older build left: the private entries INSIDE the list, the time of
  // the change in it, and the flag beside it. Nothing of it may be lost.
  seedWith([['p', PUBLIC_MUTE]], '', T0 + 920);
  await start({ ...state(), publicPubkeys: [PUBLIC_MUTE], privatePubkeys: [PRIVATE_MUTE], privateOtherTags: [['word', FOREIGN_WORD]], updatedAt: T0 + 910 }, null,
    `${noCipher} localStorage.setItem('bmb:mutes_kept_here:' + ${JSON.stringify(npub)}, '1');`);
  k = await kept();
  check('6a older copy: this device still has the private mute and the word', [k.p, k.w, k.flag], [[PRIVATE_MUTE], [['word', FOREIGN_WORD]], '1']);

  // 6b. The relays hold a NIP-44 private half this device read before, and a new
  // private mute was added here: the half goes out BYTE FOR BYTE as it was.
  const half = nip44.v2.encrypt(privateJson, convo);
  seedWith([['p', PUBLIC_MUTE], ['p', GONE]], half, T0 + 950);
  last = await start(state({ privatePubkeys: [PRIVATE_MUTE], privateOtherTags: [['word', FOREIGN_WORD]], privateCipher: 'nip44', knownPrivateContent: half, updatedAt: T0 + 950 }),
    { at: T0 + 950, add: [NEW_PRIVATE], remove: [GONE] });
  check('6b: it published', !!last, true);
  check('6b: ...the private half exactly as the relays had it', last?.content === half, true);
  check('6b: ...and the new private mute is not in its tags', leaked(last), false);
  check('6b: the menu says so', KEPT.test(await noticeText() ?? ''), true);

  // 6c. The one relay has lost the list, and this device does not know the bytes of the
  // private half it had: an empty content would delete it, so nothing is published.
  for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
  last = await start(state({ privatePubkeys: [PRIVATE_MUTE], privateCipher: 'nip44', updatedAt: T0 + 1100 }),
    { at: T0 + 1100, add: [NEW_PRIVATE], remove: [GONE] });
  check('6c: nothing is published', last, null);
  check('6c: the menu says the private mutes stay on this device', KEPT.test(await noticeText() ?? ''), true);
  check('6c: ...and that the unblock is not saved', /not saved to Nostr/.test(await js(`[...document.querySelectorAll('[role="menu"] [role="status"]')].map((e) => e.textContent).join(' ')`)), true);

  // 6e. A PLAINTEXT private half on the relays (malformed, but readable without a
  // cipher): it goes out as it was, the private mute made here does not join it,
  // and a reload keeps both.
  const OTHER = '4'.repeat(64);
  const plain = JSON.stringify([['p', OTHER]]);
  seedWith([['p', PUBLIC_MUTE], ['p', GONE]], plain, T0 + 1120);
  last = await start(state({ privatePubkeys: [OTHER], privateCipher: 'plaintext', knownPrivateContent: plain, updatedAt: T0 + 1120 }),
    { at: T0 + 1120, add: [PRIVATE_MUTE], remove: [GONE] });
  check('6e: it published the plaintext half as it was', last?.content, plain);
  check('6e: ...and the private mute is in neither its content nor its tags', leaked(last) || !!last?.content.includes(PRIVATE_MUTE), false);
  await loadApp();
  k = await kept();
  check('6e reload: this device keeps both private mutes', k.p, [OTHER, PRIVATE_MUTE].sort());
  check('6e reload: the menu says so', KEPT.test(await noticeText() ?? ''), true);

  // 6d. An older build's copy, with a signer that can encrypt: the private half goes out
  // encrypted and the line is gone.
  seedMuteList(half, T0 + 1150);
  last = await start({ ...state(), publicPubkeys: [PUBLIC_MUTE], privatePubkeys: [PRIVATE_MUTE, NEW_PRIVATE], privateCipher: 'nip44', knownPrivateContent: half, updatedAt: T0 + 1200 }, null,
    `localStorage.setItem('bmb:mutes_kept_here:' + ${JSON.stringify(npub)}, '1');`);
  let round = null;
  try { round = JSON.parse(nip44.v2.decrypt(last.content, convo)); } catch { /* stays null */ }
  check('6d: with a cipher, the new private mute goes out encrypted', !!round?.some((t) => t[1] === NEW_PRIVATE) && !leaked(last), true);
  check('6d: ...and the line is gone', KEPT.test(await noticeText() ?? ''), false);
  check('6d: ...and the device no longer keeps them alone', (await kept()).flag, null);
  await js(`localStorage.removeItem('e2e:no-cipher'), 1`);
}

// ---------------------------------------------------------------------------
if (section('7', '"Mute list" off, then on again: the private half is not touched, and keeps its cipher')) {
  const syncKey = `bmb:nostr_sync:mutes:${npub}`;
  // Section 5 leaves a favorites list with a private half on the relay, and the app opens it
  // on a page load: that request of the signer is not the mute list's.
  for (const [id, e] of events) if (e.kind === 10333) events.delete(id);
  for (const [cipher, sealed, open] of [
    ['nip44', nip44.v2.encrypt(privateJson, convo), (c) => nip44.v2.decrypt(c, convo)],
    ['nip04', await nip04.encrypt(sk, pk, privateJson), (c) => nip04.decrypt(sk, pk, c)],
  ]) {
    const at = T0 + (cipher === 'nip44' ? 1300 : 1400);
    const seeded = seedMuteList(sealed, at);
    const cache = JSON.stringify({ publicPubkeys: [PUBLIC_MUTE], publicOtherTags: [], privatePubkeys: [PRIVATE_MUTE], privateOtherTags: [['word', FOREIGN_WORD]], privateCipher: cipher, knownPrivateContent: sealed, updatedAt: at });
    await blank();
    await js(`${bootstrap('nip07')}; localStorage.setItem(${JSON.stringify(syncKey)}, '0'); localStorage.setItem('bmb:muted:' + ${JSON.stringify(npub)}, ${JSON.stringify(cache)}); ${editsJs({ at, add: [ADDED], remove: [] })}`);
    calls.length = 0; muteReads = 0;
    const before = published.length;
    await send('Page.navigate', { url: APP }); await pause(9000);
    check(`${cipher}, off: the list is not read, the signer is asked nothing, nothing goes out`, [muteReads, calls.filter((c) => c !== 'getPublicKey'), published.length - before], [0, [], 0]);
    check(`${cipher}, off: no notice and no dot`, [await noticeText(), (await closedSigns()).dot], [null, false]);
    check(`${cipher}, off: the event on the relay is the same one`, [...events.values()].filter((e) => e.kind === 10000).map((e) => e.id), [seeded.id]);
    await js(`(() => { localStorage.setItem(${JSON.stringify(syncKey)}, '1'); return 1; })()`);
    await loadApp();
    check(`${cipher}, on again: one publish`, published.length - before, 1);
    const last = published[published.length - 1];
    let round = null;
    try { round = JSON.parse(await open(last.content)); } catch { /* stays null */ }
    check(`${cipher}, on again: in its own cipher, the private half with the word, and the one added while off`, round?.map((x) => x[1]).sort(), [PRIVATE_MUTE, FOREIGN_WORD, ADDED].sort());
    check(`${cipher}, on again: nothing private in a tag`, last?.tags.map((x) => x[1]), [PUBLIC_MUTE]);
  }
}

console.log('\n--- publish timeline ---');
published.forEach((e, i) => {
  let inside = '';
  if (e.content) {
    if (e.content.includes('?iv=')) inside = ' cipher=nip04';
    else { try { nip44.v2.decrypt(e.content, convo); inside = ' cipher=nip44'; } catch { inside = ' cipher=UNREADABLE'; } }
  }
  console.log(`  ${i}  created_at=${e.created_at}  pTags=${e.tags.filter((t) => t[0] === 'p').length}  content=${e.content ? e.content.length + 'B' : 'empty'}${inside}`);
});
console.log('\n--- page log ---');
pageLog.filter((l) => /mute|nostr|relay|error|warn/i.test(l)).slice(-30).forEach((l) => console.log('  ' + l));

if (KEEP) console.log(`\nbrowser left open on ${APP} (--keep)`);
console.log(t.fails ? `\n${t.fails} FAILED` : '\nall end-to-end checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
