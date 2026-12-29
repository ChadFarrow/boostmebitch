// End-to-end for the favorites privacy choice, against NOTHING but this machine.
//
// Usage:
//   npm run dev                     # in another terminal
//   npm run e2e:favorites           # headless
//   npm run e2e:favorites -- --headed --keep   # watch it, and leave the browser open
//
// WHAT MAKES THIS WORTH HAVING. Everything else guarding this feature is either
// a pure function (`check:favsync`) or a DOM assertion. Neither can see the
// wiring BETWEEN them, and the wiring is where this feature kept breaking: a
// background cycle that never decrypted, a planner that answered "nothing
// changed" about a half it could not read, a hydrator that recorded a baseline
// for a publish it had refused. Each of those was invisible to a unit test and
// looked correct on screen.
//
// So this drives the real app in a real browser with:
//   - a REAL signer. A throwaway key lives in this process and is reached from
//     the page over a CDP binding, so `window.nostr` is indistinguishable from
//     an extension and the NIP-44 is nostr-tools' actual implementation.
//   - a REAL relay. ~40 lines of NIP-01 on 127.0.0.1, in-memory, with
//     replaceable-event semantics — which is the behaviour under test, since
//     the whole feature turns on one event replacing another.
//
// NOTHING REACHES A PUBLIC RELAY, and the key is generated per run, so no
// account of yours is involved at any point.
//
// The four things it pins, in order of how much they cost when wrong:
//   1. A public list publishes plaintext tags and an EMPTY `content`.
//   2. Switching to private MOVES the entries: out of the tags, into an
//      encrypted `content`, with an item guid carrying a `?` surviving intact
//      (Amber splits the signer URI on that character, and item guids are
//      routinely permalink URLs).
//   3. IDEMPOTENCE. Two reloads must not republish. NIP-44 draws a fresh nonce
//      per encryption, so a ciphertext comparison here would republish forever
//      — the first thing the spec says a private half breaks.
//   4. The library still renders, decrypted, with no "nothing saved yet".
//
// SIX ASSERTIONS ARE RED AND NOT YET DIAGNOSED, AND THEY ARE NOT SANCTIONED —
// they are a debt, recorded here so the next reader starts from the measurement
// rather than from scratch. This harness had been driving `[aria-label="Where
// your favorites are stored"]`, a segmented button row the mode control stopped
// being when it became a `<SelectMenu>`, so every click was a no-op and the run
// died on the first assertion. With the selectors repaired it reaches the end,
// and these are what it finds:
//
//   2   the `?`-bearing track guid does not survive the move into `content`
//   2b  the partial-acceptance notice is not on screen, and does not name the
//       relay that refused — the panel reads empty
//   5   a second origin renders BOTH entries where this file expects only the
//       item, so the expectation may simply predate the feed-guid revision,
//       under which an item names its own feed and a feed entry on the wire is
//       a favorite in its own right
//
// MEASURED ON BOTH SIDES: identical, assertion for assertion, at `7503ac5` and
// on the branch that adopted PC20-Nostr#47. So none of them is that change, and
// each is either an app defect or an expectation this file never updated. Do
// not mark one green without finding out which.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = process.env.BMB_APP ?? 'http://localhost:3000';
const KEEP = process.argv.includes('--keep');

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.
(and \`rm -rf .next\` first if you have just run a production build)`);

// The browser comes from scripts/cdp.mjs: CHROME_PATH (which is what lets this
// run anywhere but a Mac), muted, on a free debug port, closed on any exit, and
// `--no-sandbox` only when actually running as root. `--keep` leaves it open.
const { page } = await launchChrome({ name: 'favorites', clock: true, args: ['--disable-gpu'] });
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);

// ---- relay ---------------------------------------------------------------
// The SAME relay `npm run relay` starts, not a second copy of it. This test
// asserts on replacement — one publish superseding another is the whole
// mechanism the favorites feature rests on — so a reimplemented relay here
// would let the test and the tool a human runs by hand drift apart, and the
// test would keep passing while proving something else.
//
// It already had: the inline copy deleted whatever occupied a slot without
// comparing `created_at`, so an OLDER event replaced a newer one — the exact
// opposite of NIP-01, in the file whose job is to prove replacement works.
const published = [];
const relay = createRelay({
  port: 0,
  log: null, // this script's own output is the report
  onEvent: (e) => { if (e.kind === 10333) published.push(e); },
});
/** `ms` of the page's time, then REST_MS of real time for what a skip does not wait for. */
const pause = async (ms) => { await page.skip(ms); await wait(REST_MS); };
// Port 0 and read back, never a fixed port: another run can already hold one.
const PORT = await relay.ready;


// ---- a relay that REFUSES, so the publish is genuinely partial -------------
//
// A single always-accepting relay is not the shape this feature meets. Real
// publish sets are PARTIAL: measured on a live account on 2026-09-03, three of
// seven relays held the current kind:10333, one held a copy twenty hours older,
// two answered and held nothing, and one never answered. `assertPublished`
// enforces a floor of ONE relay, so with a single fixture relay every scenario
// below runs against the only case where the floor and the ceiling coincide.
//
// This one accepts the connection and answers every EVENT with `OK false`,
// which is how an operator's write policy actually reads on the wire. Two
// things then get proved that one relay cannot: the whole cycle still succeeds
// when a relay refuses, and `<FavoritesSyncNotice>` says so (scenario 2b).
import { WebSocketServer } from 'ws';
const bad = new WebSocketServer({ host: '127.0.0.1', port: 0 });
bad.on('connection', (sock) => {
  sock.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m[0] === 'EVENT') sock.send(JSON.stringify(['OK', m[1].id, false, 'blocked: test policy']));
    if (m[0] === 'REQ') sock.send(JSON.stringify(['EOSE', m[1]]));
  });
});
await new Promise((resolve, reject) => { bad.once('listening', resolve); bad.once('error', reject); });
const BAD_PORT = bad.address().port;

// ---- CDP -----------------------------------------------------------------
const { send, until } = page;
const js = page.jsOrThrow;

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
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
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

// A window.nostr indistinguishable from an extension, from the app's side.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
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
  })();
` });

const t = checker();
// THE MODE CONTROL AND THE RELAY TOOLS LIVE IN THE "YOUR FAVORITES" WINDOW
// (components/favorites-settings.tsx, since PR 4), not on the page. /favorites
// opens it from its header button. The window is a `role="dialog"` too, so every
// read of "the dialog" below means the topmost one that is NOT the window.
const SWITCH_DIALOG = `[...document.querySelectorAll('[role="dialog"]')].filter((d) => !d.querySelector('[data-fav-settings]')).at(-1)`;
async function openSettings() {
  if (await js(`!!document.querySelector('[data-fav-settings]')`)) return true;
  await until(`!!document.querySelector('[data-fav-settings-open]')`, 15000);
  await js(`(() => { document.querySelector('[data-fav-settings-open]')?.click(); return 1; })()`);
  return until(`!!document.querySelector('[data-fav-settings]')`, 5000);
}
async function chooseMode(label) {
  // Dismiss whatever is open first. The first-favorite prompt and a switch
  // confirmation can both be up, and clicking "the first Switch button in a
  // [role=dialog]" then means whichever the DOM happens to hold first.
  await js(`(() => { document.querySelectorAll('[role="dialog"]').forEach(d => { const c=[...d.querySelectorAll('button')].find(b=>b.textContent.trim()==='Cancel'); if(c) c.click(); }); return 1; })()`);
  await pause(600);
  // The mode control is a `<SelectMenu>`, so this is two clicks: open the
  // trigger, then pick the `role="menuitemradio"`. It was a segmented row of
  // buttons under `aria-label="Where your favorites are stored"` when this
  // harness was written, and that selector had silently matched nothing since —
  // every click a no-op, every scenario after the first driving an app in a
  // state it had not been put into.
  await openSettings();
  await js(`(() => { const t=document.querySelector('button[aria-haspopup="menu"][aria-label^="Favorites are"]'); if (t) t.click(); return 1; })()`);
  await pause(400);
  await js(`(() => { const b=[...document.querySelectorAll('[role="menuitemradio"]')].find(x=>x.textContent.trim()===${JSON.stringify(label)}); if (b && !b.disabled) b.click(); return 1; })()`);
  await pause(1200);
  const heading = await js(`(() => { const d=${SWITCH_DIALOG}; return d ? d.querySelector('h3')?.textContent.trim() : null; })()`);
  check(`the dialog is about ${label}`, heading, `Switch to ${label}?`);
  await js(`(() => { const d=${SWITCH_DIALOG}; const b=[...d.querySelectorAll('button')].find(x=>['Switch','Save'].includes(x.textContent.trim())); b.click(); return 1; })()`);
}
// What the mode control says WITHOUT being opened — the trigger's own
// `aria-label`, which is `${label}: ${triggerText}` and reads "Favorites are:
// Not set" for an account that has not chosen.
const modeControlSays = async () => (await openSettings(), js(`(() => { const t=document.querySelector('button[aria-haspopup="menu"][aria-label^="Favorites are"]'); return t ? t.getAttribute('aria-label') : null; })()`));
const check = (l, a, b) => t.equal(l, a, b);

// Is the private-half control on screen, and what does its panel say?
//
// It is gated on `favoritesPrivateHalf`, which the HYDRATOR writes off
// `content` being non-empty — no decrypt, no signer prompt. That wiring spans
// three modules (store, hydrator, component) and no `check:*` can see it: a
// pure-function pin sees one function, and the failure here is a control that
// is simply absent from a page that renders correctly in every other respect.
const privateTool = async () => (await openSettings(), js(`(() => {
  const b = [...document.querySelectorAll('button')]
    .find((x) => x.textContent.trim().includes('check private favorites'));
  return JSON.stringify({ present: !!b, panel: b ? (b.parentElement?.innerText ?? '') : '' });
})()`).then(JSON.parse));
const pressPrivateTool = async () => (await openSettings(), js(`(() => {
  const b = [...document.querySelectorAll('button')]
    .find((x) => x.textContent.trim().includes('check private favorites'));
  if (b) b.click();
  return !!b;
})()`));

// The seed goes in on a page with no app code (docs/testing.md, "Skip a wait").
await send('Page.navigate', { url: `${APP}/robots.txt` });
await js(`(() => { localStorage.clear();
  ${SEEN_WHATS_NEW} // the card is a dialog over the page, and step 1 asks for none
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`, `ws://127.0.0.1:${BAD_PORT}`]))});
  localStorage.setItem('bmb:fav_private_optin', '1');
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'nip07');
  localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, JSON.stringify({
    'fce40d63-ef30-5c85-af07-d99b3c759807': { id: 0, podcastGuid: 'fce40d63-ef30-5c85-af07-d99b3c759807', title: 'Homegrown Hits', medium: 'music', addedAt: 1 },
  }));
  localStorage.setItem('bmb:favepisodes:' + ${JSON.stringify(npub)}, JSON.stringify({
    'https://example.com/ep?id=42&utm=x': { itemGuid: 'https://example.com/ep?id=42&utm=x', feedGuid: 'fce40d63-ef30-5c85-af07-d99b3c759807', medium: 'music', title: 'A track with a ? in its guid', addedAt: 2 },
  }));
  return 1; })()`);

console.log(`\n  throwaway npub ${npub.slice(0, 20)}…  relay ws://127.0.0.1:${PORT}\n`);
console.log('--- 1. PUBLIC: an empty list needs no choice, and this device publishes ---');
await send('Page.navigate', { url: `${APP}/favorites` }); await pause(15000);

// NOTHING IS ASKED HERE ANY MORE, AND THAT IS THE ASSERTION. PC20-Nostr#47:
// an empty, untagged list is public. The relay holds no event, so there is no
// mode to read off the wire and nothing anybody could be disclosing — which is
// where every new user starts. `seedModeFromWire` answers 'public', the cycle
// publishes into the tags, and it states no `visibility` tag, because a default
// is the absence of a choice.
//
// This scenario used to call `chooseMode('Public')` and could not tell a seeded
// mode from a chosen one. A dialog in front of a brand-new account's first ♡ is
// now a REGRESSION, so it is checked for rather than driven.
check('no dialog stands in front of the first favorite',
  await js(`(() => !!document.querySelector('[role="dialog"]'))()`), false);
check('and the control already shows Public', await modeControlSays(), 'Favorites are: Public');
// A PAGE LOAD DOES NOT CREATE THE LIST ON ITS OWN ANY MORE (issue #600). The
// read found no list, so this publish would make one, and a create cannot know
// what it replaces — a sign-in made one over an 81-entry list that the read had
// missed. The notice asks instead; the user's "save as new list" is the publish.
check('nothing is published before the user answers', published.length, 0);
const asks = await js(`(() => { const n = [...document.querySelectorAll('[role="status"]')].find((x) => /No favorites list was found/.test(x.textContent)); return !!n; })()`);
check('the notice asks before creating the list', asks, true);
await js(`(() => { const b = [...document.querySelectorAll('[role="status"] button')].find((x) => x.textContent.trim() === 'save as new list'); if (b) b.click(); return !!b; })()`);
await pause(16000);

let last = published[published.length - 1];
check('a kind:10333 reached the relay', !!last, true);
check('and it states no mode, because nobody chose one',
  last?.tags.some((t) => t[0] === 'visibility'), false);
check('the entries are PUBLIC tags', last?.tags.filter((t) => t[0] === 'i').length, 2);
check('and `content` is empty', last?.content, '');

// An account with no encrypted half must not be shown the control that
// repairs one. This is the whole clutter fix, and it is asserted against the
// state the app is genuinely in rather than a seeded flag.
check('with no private half, the private-half control is hidden',
  (await privateTool()).present, false);
check('...and the page says nothing about an encrypted half',
  await js(`!!document.querySelector('[data-fav-private-half]')`), false);

// ⇩ BACKUP moved into the "Your favorites" window (PR 4). It reads the relays
// and saves the event; the sentence under it is what this pins (the download
// itself is denied, so no file lands on this machine).
await openSettings();
await send('Page.setDownloadBehavior', { behavior: 'deny' });
await js(`(() => { const b = [...document.querySelectorAll('[data-fav-settings] button')].find((x) => x.textContent.trim().toLowerCase() === '⇩ backup'); if (b) b.click(); return !!b; })()`);
check('BACKUP in the window reads the list and says what it saved',
  await until(`/saved 2 public entries/.test(document.querySelector('[data-fav-settings]')?.innerText ?? '')`, 20000), true);

console.log('\n--- 2. SWITCH TO PRIVATE: the entries move ---');
const before = published.length;
check('the control shows Public as chosen before the switch',
  await modeControlSays(), 'Favorites are: Public');
await chooseMode('Private');
await pause(22000);
const dlgErr = await js(`(() => { const d=${SWITCH_DIALOG}; return d ? (d.querySelector('[role="alert"]')?.textContent ?? 'still open, no error shown') : null; })()`);
check('the dialog closed (null) rather than reporting a problem', dlgErr, null);

last = published[published.length - 1];
check('it published again', published.length > before, true);
check('nothing of ours is left in the public tags', last?.tags.filter((t) => t[0] === 'i').length, 0);
check('`content` now carries a private half', (last?.content ?? '').length > 0, true);
check('the ciphertext contains no "?"', (last?.content ?? '').includes('?'), false);

let plain = '', tags = [];
if (last?.content) { plain = nip44.v2.decrypt(last.content, convo); tags = JSON.parse(plain); }
else { console.log('   (no private half to decrypt — skipping its assertions)'); }
check('it decrypts to a tag array', Array.isArray(tags), true);
check('the album is in it', tags.some((t) => t[1] === 'podcast:guid:fce40d63-ef30-5c85-af07-d99b3c759807'), true);
// POSITION 1 IS THE FEED, NOT THE ITEM, and reading it as the item is what made
// this assertion fail for months on correct code. An item entry is the
// THREE-element tag `['i', <showId>, <itemId>]` — the feed-guid migration's
// stages 2 + 4, which this app both reads and writes — so the item id is the
// entry's LAST identifier. CLAUDE.md states the rule outright: "an entry is told
// apart by LENGTH, never position 1, and its kind is its LAST identifier."
// The guid was surviving intact the whole time, `?` and `&` and all; the test
// was looking in the feed's slot for it.
const ITEM_ID = 'podcast:item:guid:https://example.com/ep?id=42&utm=x';
const itemEntry = tags.find((t) => t[0] === 'i' && t[t.length - 1] === ITEM_ID);
check('the "?"-bearing track guid survived intact', !!itemEntry, true);
// Asserting the SHAPE as well, because "the id is somewhere in the tags" would
// pass against a two-element entry that had lost its parent — which is the
// migration regression this format exists to prevent.
check('...and it rides the three-element item tag, naming its parent feed',
  itemEntry ? [itemEntry.length, itemEntry[1]] : null,
  [3, 'podcast:guid:fce40d63-ef30-5c85-af07-d99b3c759807']);
check('and the plaintext we signed carried no raw "?"', plain.includes('?'), false);

// The mirror image, and the one that matters: the moment a private half
// exists, the control comes back by itself. A gate that only ever hides is
// indistinguishable from a deleted feature.
console.log('\n--- 2c. THE PRIVATE-HALF CONTROL APPEARS, AND REFUSES TO MERGE IN PRIVATE MODE ---');
check('with a private half, the control is on screen', (await privateTool()).present, true);
// In Private mode the half IS the list: the page's "also has an encrypted
// half" line would never leave, so it stays hidden here.
check('...but in Private mode the page line about it stays hidden',
  await js(`!!document.querySelector('[data-fav-private-half]')`), false);
await pressPrivateTool();
await pause(9000);
const toolPanel = (await privateTool()).panel;
check('it reports the halves', /Private: \d+ favorite/.test(toolPanel), true);
// In Private mode the merge would put everything back INTO the encrypted half,
// so the button whose label promises the opposite must not be offered.
check('and offers no move button in Private mode',
  toolPanel.toLowerCase().includes('move them into my public list'), false);
check('it says why instead', toolPanel.includes('set to Private'), true);



// ---- the partial acceptance must not read as a fault ----------------------
//
// THIS USED TO ASSERT A LINE THAT WAS DELETED ON PURPOSE. Two assertions here
// required *"Saved to 1 of 2 relays"* on screen and the refusing relay named in
// it. `components/favorites-sync-notice.tsx` records why that line went, on
// request: a relay declining on its own write policy is an ordinary Nostr
// outcome the user cannot act on — no retry could succeed and the list IS
// stored — so a permanent informational box on the home page and the favorites
// page read as a fault. The assertions were never updated, so they failed
// against exactly the behaviour that was asked for.
//
// The scenario still earns its place, because the refusing relay is still here
// and the thing worth proving is the other half of that decision: a partial
// publish must leave NO alarm behind. `publishSignedEvent` still returns
// `acceptedRelays`/`failedRelays` for any caller that wants the fact, and a
// TOTAL refusal still surfaces as 'degraded' — which is what the third
// assertion has always guarded and still does.
console.log('\n--- 2b. PARTIAL ACCEPTANCE: one relay refuses, and it must NOT read as a fault ---');
const reach = JSON.parse(await js(`JSON.stringify({
  degraded: /couldn.t (confirm|open)/i.test(document.body.innerText),
  rows: document.querySelectorAll('main li').length,
})`));
console.log('    ', JSON.stringify(reach));
check('a refused relay does NOT raise a degraded warning', reach.degraded, false);
// `>= 2`, NOT `=== 2`: the private-favorites tool panel is still open from the
// scenario above and its own entries are `main li` too, so an exact count here
// pins the panel's markup rather than the thing under test. What must hold is
// that a refused relay took nothing off the screen.
check('...and the list did not vanish with it', reach.rows >= 2, true);


console.log('\n--- 3. IDEMPOTENCE: reload twice, created_at must not move ---');
const at = last.created_at, count = published.length;
await send('Page.navigate', { url: `${APP}/favorites` }); await pause(14000);
await send('Page.navigate', { url: `${APP}/favorites` }); await pause(14000);
check('no republish on reload', published.length, count);
check('created_at is unchanged', published[published.length - 1].created_at, at);

console.log('\n--- 4. THE LIST STILL RENDERS, decrypted from `content` ---');
// **Read the heart's ACCESSIBLE NAME, not the page text.** This scanned
// `innerText` for /favorited/i, which coupled the one browser harness this repo
// has to a word on a chip: dropping FAVORITED for a layout reason (the glyph and
// the word both changed width, so toggling a heart shunted its neighbours) turned
// both of these assertions red on a change that broke nothing. It was also weak —
// it matched the string anywhere on the page, including copy that has nothing to
// do with a row. `aria-label` is `Unfavorite <label>` exactly when a heart is in
// the favorited state, it is what a screen reader announces, and counting the
// ROWS that carry one proves what these scenarios actually care about: every row
// that rendered is a favorite.
// innerText is uppercased by CSS on this page, so match case-insensitively.
const shown = await js(`JSON.stringify({
  saved: (document.body.innerText.match(/([0-9]+)\\s+saved/i) || [])[1] ?? null,
  rows: document.querySelectorAll('main li').length,
  favorited: [...document.querySelectorAll('main li')]
    .filter((li) => li.querySelector('[aria-label^="Unfavorite"]')).length,
  placeholder: /couldn.t load this/i.test(document.body.innerText),
  emptyClaim: /nothing saved yet|nothing on this device/i.test(document.body.innerText),
  notice: /couldn.t (confirm|open)/i.test(document.body.innerText),
})`);
console.log('   ', shown);
const sh = JSON.parse(shown);
check('the count still says 2', sh.saved, '2');
// The title on screen comes from Podcast Index, not from the fixture — a
// resolved title outranks the cache, which is the documented behaviour.
check('both rows render, decrypted out of `content`', sh.rows, 2);
check('...and BOTH read as favorited', sh.favorited, 2);
check('...and neither is an unresolved placeholder', sh.placeholder, false);
check('it does NOT claim the library is empty', sh.emptyClaim, false);
check('and no degraded notice is up', sh.notice, false);

console.log('\n--- 5. A SECOND ORIGIN: same account, empty device, list must still render ---');
// One repo, two deploys, and `localStorage` is PER-ORIGIN — so an account that
// arrives at boostmebuddy.com with a full list on the relay has no cache, no
// baseline and no recorded mode. `local` is empty, `localFed` is 0 on both
// halves, and `planFavoritesPublish` says `wholesale-delete`, which is correct:
// it must not publish an empty list over a full one. What it must ALSO not do
// is withhold the list from the screen — there is nothing on this device for
// that refusal to protect. Measured live on boostmebuddy.com: 880 private
// entries read, 0 rendered.
//
// Dropping exactly the per-account favorites keys is what makes this a NEW
// ORIGIN rather than a signed-out browser: the signer here rides a CDP binding,
// so sign-in survives, which is the real shape. `bmb:fav_privacy` goes too —
// its absence is why `seedFavoritesMode` has to read the mode off the wire.
//
// WHAT THIS SCENARIO DOES AND DOES NOT PROVE. It asserts the cacheless device
// renders the list and publishes nothing. It does NOT drive the
// `wholesale-delete` branch, and it passes with that fix reverted — measured,
// not assumed. `planFavoritesPublish` returns `'unchanged'` (line ~206) BEFORE
// it reaches the wipe guard (~line 270) whenever the merge re-serializes byte
// for byte to what the relay holds, which is exactly what a list this harness
// wrote itself does. Reaching the guard needs a read that does NOT round-trip
// identically — a list another app wrote, which is the reported case — and
// forging one here is impossible on purpose, since SimplePool verifies every
// signature. So this is a REGRESSION guard for the render path. The proof that
// the fix bites is `check:favsync`'s `mayAdoptRefusedRead` vectors, two of
// which fail against `naive()`.
const beforeAdopt = published.length;
await js(`(() => {
  for (const k of Object.keys(localStorage)) {
    if (/^bmb:(favorites|favepisodes|favbaseline|fav_cleared|fav_privacy)/.test(k)) {
      localStorage.removeItem(k);
    }
  }
  return true;
})()`);
await send('Page.navigate', { url: `${APP}/favorites` }); await pause(14000);
const adopted = await js(`JSON.stringify({
  rows: document.querySelectorAll('main li').length,
  rowText: [...document.querySelectorAll('main li')].map(li => li.innerText.slice(0, 60)),
  // See the note in scenario 4: the heart's accessible name, not page text.
  favorited: [...document.querySelectorAll('main li')]
    .filter((li) => li.querySelector('[aria-label^="Unfavorite"]')).length,
  emptyClaim: /nothing saved yet|nothing on this device/i.test(document.body.innerText),
  notice: /couldn.t (confirm|open)/i.test(document.body.innerText),
})`);
console.log('   ', adopted);
const ad = JSON.parse(adopted);
// ONE row, not two, and that is the CORRECT contract rather than a shortfall.
// `runHydrate` skips a group that is not `itemless` when this device has no
// cache entry for it (`if (!feed.itemless && !hit) continue`): a group holding
// a favorited item may exist only to NAME that item's parent, and reading it as
// an album favorite manufactures albums the user never chose — 159 of 197
// groups on the list that rule was written against.
//
// TWO ROWS, AND THIS ASSERTED ONE — which is the fixture being misread, not the
// rule. The fixture favorites the ALBUM in its own right AND a track from it, so
// the planner emits TWO entries, and the dump proves it:
//
//   ["i","podcast:guid:fce40d63-…"]                        <- itemless: a real favorite
//   ["i","podcast:guid:fce40d63-…","podcast:item:guid:…"]  <- the track, naming its parent
//
// **Only an ITEMLESS group is a feed favorite**, and the first entry is one. It
// needs no local cache to be believed, because the wire states it outright — so
// it renders on a device that has never seen this account, and that is correct.
// The placement rule this comment used to invoke applies to the SECOND entry:
// `if (!feed.itemless && !hit) continue;` skips that one, which is why the album
// is not counted twice. Both halves of the hydrator are working.
//
// Scenario 6 below is the one that actually drives the placement rule, with a
// list that has no itemless entry at all — which is what this scenario's older
// comment believed it was testing.
check('the list renders on a device that has never seen it', ad.rows, 2);
check('...including the ITEM, which a cacheless device can be sure of',
  ad.rowText.some((t) => /example\.com\/ep/.test(t)), true);
check('...and both read as favorited', ad.favorited, 2);
check('it does NOT claim the library is empty', ad.emptyClaim, false);
check('and no degraded notice is up', ad.notice, false);
// The adoption is RENDER-ONLY. Publishing an empty local list over a full relay
// list is the wipe this guard exists for, and it stays refused.
check('and it published NOTHING while adopting', published.length, beforeAdopt);


console.log('\n--- 6. PLACEMENT-ONLY: a feed named only as an item\'s parent is NOT a favorite ---');
// THE RULE SCENARIO 5 CANNOT REACH, and the one that costs a user most when it
// breaks. CLAUDE.md: an item's group names its parent feed so the item can be
// found, and reading that feed as a favorite "manufactures albums the user never
// chose — 159 of 197 groups on the list this was written against". Inventing a
// favorite never self-corrects; skipping one does, the moment its last item goes.
//
// WHICH GUARD THIS ACTUALLY PINS, because there are two and they cover different
// wire shapes. A lone three-element `['i', show, item]` parses as an ITEM node,
// not a group, and `partitionList`'s item branch is what refuses to manufacture a
// `ListFeed` from it — "manufacturing one here would invent an album favorite out
// of another app's saved track." The hydrator's `!feed.itemless && !hit` guard
// covers the other shape, a real GROUP whose feed entry exists only to host its
// items. **Disabling the hydrator guard does NOT fail this scenario** — measured,
// not assumed, which is how the mis-attribution above was caught.
//
// PROVED AGAINST THE WRONG VERSION: with `partitionList`'s item branch pushing a
// `ListFeed` as well, this scenario fails with exactly the symptom the rule
// names — 2 rows and 2 filled hearts, the second being "Birdfeeder … - 2014
// Release", an album nobody favorited.
//
// Scenario 5's fixture cannot drive it, because this harness favorites the album
// in its own right, so an itemless entry is always on the wire beside the item's.
// The only way to get a list with no itemless entry is to write one — which is
// possible here and nowhere else, because this script holds the account's key
// and can sign a kind:10333 itself. The app then reads a list exactly as another
// app would have left it.
//
// PUBLIC tags, not the private half: the discriminator under test is the ENTRY
// SHAPE, and encrypting it would only add a decrypt to the thing that can fail.
// `created_at` is NOW, on the page's clock, rather than the future — it beats the events published
// earlier in this run, and it leaves the app free to republish over it.
const placementOnly = finalizeEvent({
  kind: 10333,
  created_at: Math.floor((Date.now() + page.ahead()) / 1000),
  tags: [
    ['alt', 'PC 2.0 Favorites'],
    // NO itemless `['i', showId]` entry. That absence IS the fixture.
    ['i', 'podcast:guid:fce40d63-ef30-5c85-af07-d99b3c759807', ITEM_ID],
    ['k', 'podcast:item:guid'],
  ],
  content: '',
}, sk);
await new Promise((resolve, reject) => {
  const w = new WebSocket(`ws://127.0.0.1:${PORT}`);
  w.addEventListener('open', () => w.send(JSON.stringify(['EVENT', placementOnly])));
  w.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'OK') return;
    w.close();
    if (msg[2]) resolve();
    else reject(new Error(`relay refused: ${msg[3]}`));
  });
  w.addEventListener('error', reject);
  setTimeout(() => reject(new Error('relay never answered the placement-only seed')), 8000);
});
// A second cacheless device: the caches this device just rebuilt would otherwise
// vouch for the album exactly as scenario 5's did.
await js(`(() => {
  for (const k of Object.keys(localStorage)) {
    if (/^bmb:(favorites|favepisodes|favbaseline|fav_cleared|fav_privacy)/.test(k)) {
      localStorage.removeItem(k);
    }
  }
  return true;
})()`);
const beforePlacement = published.length;
await send('Page.navigate', { url: `${APP}/favorites` }); await pause(14000);
const placement = JSON.parse(await js(`JSON.stringify({
  rows: document.querySelectorAll('main li').length,
  rowText: [...document.querySelectorAll('main li')].map((li) => li.innerText.slice(0, 60)),
  favorited: [...document.querySelectorAll('main li')]
    .filter((li) => li.querySelector('[aria-label^="Unfavorite"]')).length,
  elsewhere: [...document.querySelectorAll('main li')].filter((li) => /saved in another app/i.test(li.innerText)).length,
  emptyClaim: /nothing saved yet|nothing on this device/i.test(document.body.innerText),
})`));
console.log('    ', JSON.stringify(placement));
check('the parent feed is NOT rendered as a favorite', placement.rows, 1);
check('...and the row that survives is the ITEM',
  placement.rowText.some((t) => /example\.com\/ep/.test(t)), true);
// This account keeps its own favorites in the encrypted half (scenario 2), so a public
// entry is another writer's: marked, and with no heart, as every other such row.
check('...which still reads as a favorite, saved in another app, with no control on it', [placement.elsewhere, placement.favorited], [1, 0]);
check('...and it does not claim the library is empty', placement.emptyClaim, false);
check('...and nothing was published over the read', published.length, beforePlacement);


console.log(`
--- 9. A DEGRADED READ RETRIES ITSELF, because the radio is the thing that was late ---`);
// Reported from an Android phone on 2026-09-23, signed in with Amber:
//   "I still get this retry message but the Amber login seems to reconnect ok.
//    I notice it has a red light on my avatar for 5/10secs each time and the
//    retry message gets displayed before the red light disappears."
// Two readers start at t=0 on a cold launch — the NIP-46 restore and this read —
// and the radio is up for neither. #428 gave the signer a ladder; the read had
// none, so its notice outlived the fault that raised it.
//
// THE FIXTURE IS A RELAY THAT CONNECTS AND ANSWERS NOTHING, which is what a
// radio mid-association looks like from the page: `reached` 1, `answered` 0, so
// the read is untrustworthy and the notice is raised — correctly. Two shapes
// that look the same from the screen are deliberately NOT used here, and each
// was tried first:
//   - blocking every WebSocket: the app then never gets far enough to read at
//     all, so nothing fails and nothing is proved;
//   - this suite's `bad` relay, which answers EOSE: that read is trustworthy
//     and EMPTY, so over the cache left by the scenarios above it raises
//     `wholesale-delete` — the same sentence on screen, a refusal that must
//     never be retried on a timer, and the reason this section clears the
//     account's local keys first.
{
  const silent = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  silent.on('connection', () => { /* connects, says nothing, ever */ });
  await new Promise((resolve, reject) => { silent.once('listening', resolve); silent.once('error', reject); });
  const SILENT_PORT = silent.address().port;

  const degradedReads = () => pageLog.filter((l) => /read was degraded/.test(l)).length;
  const before = degradedReads();
  const noticeUp = () => js(`/couldn.t confirm your list/i.test(document.body.innerText)`);
  const hasRetry = () => js(`(() => [...document.querySelectorAll('button,a')].some((x) => /^retry$/i.test(x.textContent.trim())))()`);

  // Nothing local for this account, so the only way to the notice is the read.
  await js(`(() => {
    Object.keys(localStorage).filter((k) => k.startsWith('bmb:fav')).forEach((k) => localStorage.removeItem(k));
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${SILENT_PORT}`]))});
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/favorites` });

  // The read runs to its own ceiling before it can call itself untrustworthy.
  let raised = false;
  for (let i = 0; i < 50 && !raised; i++) { await page.skip(500); raised = await noticeUp(); }
  check('a read nothing answered raises the notice', raised, true);
  check('...because the READ failed, not because a merge was refused',
    degradedReads() > before, true);
  check('...and it offers a retry', await hasRetry(), true);

  // THE RADIO COMES UP: the same page, no reload, the working relay. Nothing is
  // pressed from here on — that is the whole assertion.
  await js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))})`);
  const startedAt = Date.now() + page.ahead();
  let cleared = false;
  for (let i = 0; i < 90; i++) {
    await page.skip(500);
    if (!(await noticeUp())) { cleared = true; break; }
  }
  const took = Math.round((Date.now() + page.ahead() - startedAt) / 100) / 10;
  console.log(`     ${cleared ? `notice cleared by itself after ${took}s` : `notice STILL up after ${took}s`} (degraded reads: ${degradedReads() - before})`);
  check('the notice clears with nothing pressed, once a relay answers', cleared, true);
  check('...and no other notice replaced it',
    await js(`/couldn.t (confirm|open)/i.test(document.body.innerText)`), false);
  // The ladder is BOUNDED: three rungs and silence, or a page left open on a
  // dead radio re-reads for ever. The first version reset its budget on the
  // 'loading' its own retry caused — measured at two reads every four seconds,
  // for as long as the page was open.
  check('...and it spent at most its three rungs', degradedReads() - before <= 4, true);
  silent.close();
}

console.log('\n--- publish timeline ---');
published.forEach((e, i) => {
  const iTags = e.tags.filter((t) => t[0] === 'i').length;
  let inside = '';
  if (e.content) {
    try { inside = ` privateEntries=${JSON.parse(nip44.v2.decrypt(e.content, convo)).filter((t) => t[0] === 'i').length}`; }
    catch { inside = ' private=UNREADABLE'; }
  }
  console.log(`  ${i}  created_at=${e.created_at}  publicEntries=${iTags}  content=${e.content ? e.content.length + 'B' : 'empty'}${inside}`);
});
console.log('\n--- page log ---');
pageLog.filter((l) => /favorites|nostr|relay|error|warn/i.test(l)).slice(-30).forEach((l) => console.log('  ' + l));

if (KEEP) console.log(`\nbrowser left open on ${APP} (--keep)`);
console.log(t.fails ? `\n${t.fails} FAILED` : '\nall end-to-end checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
