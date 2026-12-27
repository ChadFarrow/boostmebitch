// End-to-end for the PRIVATE half of the favorites list, against nothing but
// this machine: what this device does when that half comes back empty, how many
// prompts one "unlock" press costs, the size warning, and a remote signer that
// holds a decrypt until its user taps.
//
// Usage:
//   npm run e2e:server -- dev -p 4012 -H 127.0.0.1     # in another terminal
//   APP_URL=http://127.0.0.1:4012 npm run e2e:favprivate
//   APP_URL=… npm run e2e:favprivate -- --only=1,4      # some sections only
//
// A throwaway key in this process signs for the page — over a CDP binding, so
// `window.nostr` behaves like an extension, and in section 4 as a NIP-46 bunker
// on the same local relay. The relay is scripts/local-relay.mjs on 127.0.0.1.
// NOTHING REACHES A PUBLIC RELAY; Chrome resolves no host but loopback.
//
// What it pins:
//   1. A list whose private half came back EMPTY, while this device still holds
//      the private favorites it last agreed were in it, is a QUESTION — nothing
//      is painted over this device's copy and nothing is published. "restore
//      them" puts them back into the encrypted half; "remove them here" takes
//      them off this device, and publishes nothing.
//   2. One "unlock" press whose decrypt fails sends ONE decrypt request, not
//      two (the publish after it re-read the list and asked again).
//   3. A private half past 40,960 bytes says so in "Who can see them".
//   4. A bunker that answers a decrypt 15 s late (its user tapped approve)
//      still opens the half, of the favorites AND of the mute list: the cap
//      was 10 s, and the notice said the signer "couldn't open" a list the user
//      had just approved. One decrypt per list, no second prompt.
//   5. Amber with `list_unlock` set: the unattended decrypt is refused before
//      it leaves the page, for the favorites half (NIP-44) AND the mute list's
//      NIP-04 half, and both notices say "wasn't opened on load", never
//      "couldn't open". No Amber intent is opened. The refusal needs no phone.
//   6. A list another app rewrote as `visibility: public` with the private
//      half gone: the question offers no "restore them" (a restore would
//      publish the private entries as plaintext tags) and says why; nothing is
//      published. "remove them here" takes them off this device, with no tag.
//   7. ONE private favorite here: still a question, private list or public.
//   8. What the notice of 6 and 7 tells the user to do: "Switch to Private". It
//      puts the entries back ENCRYPTED, for one and for five. When the signer
//      denies that list, nothing goes out and the question is still there.
//   9. An entry another app adds while this tab is open stays in the list after
//      two heart presses, private and public, and after a switch to Private.
//  10. "Not on Nostr" while the question is up: it ends there, and the entries
//      stay known as private, so a later public setting asks. Only the user's
//      own "Public" in the dialog publishes them. And when no relay returns
//      the list, that press reports it and changes nothing.
//  11. A sign-out while the signer holds the read: the late list is not painted.
//  12. The mode turns public with no press here, and the encrypted half still
//      holds the entries: neither a page load nor a heart press moves them out.
//      Nor does a press on "Private" while that half does not open: the dialog
//      says so and puts the setting back, with and without NIP-44.
//  13. "Also remove my entries" when another device moved the list to the other
//      half: they come off, both ways, with a reload and without one, and
//      another app's entry stays. And a load that paints the encrypted half
//      knows it as private, also when the signer denies the publish after it.
//      The one favorited here meanwhile, in Private mode, is private too.
//  14. "Private" as the FIRST answer, over a list that states public with a half
//      that does not open: nothing goes out, then or after a reload. And "move
//      them into my public list" does what its confirmation says.
//  15. A press while a page load's read waits for the signer. "Private" over a
//      list that states public: nothing goes out as a tag, and the list ends up
//      encrypted. "Just stop syncing": the setting stays "Not on Nostr", also
//      with an older settings backup that says Public.
//  16. "move them into my public list" moves what its confirmation counted and
//      nothing else: not a private favorite that only this device holds, not one
//      that another app encrypted meanwhile, and not after a later "Not on Nostr",
//      with or without "Also remove my entries". Two shows with one item guid are
//      two favorites, and an old row that names no show takes it from the list.
//  17. Two tabs, and a sign-out in a running cycle. Another tab took the private
//      entries and their marks off the disk while this tab still holds them: a ♡
//      here asks its own question and puts none of them in a tag, also after a
//      reload, and in a tab that was opened with "Not on Nostr". With no rows on
//      the disk, "Also remove my entries" removes nothing and says so. And a user who
//      signs out while the signer holds a ♡'s read: the cycle stops there.
//  18. An entry that ANOTHER APP keeps private never gets a tag from here: its heart
//      is a mark with no control on the album page, in a track's row menu and on the
//      track's page. Also when that app adds it while the page is open, and when this
//      browser held it before it saw the list. A new favorite still goes out.
//  19. The encrypted half does not open (denied, no answer): a favorite known as
//      another app's keeps its mark, and a new one waits behind a notice. "unlock"
//      sorts it with one request; "add it as public" sends that one and no other.
//  20. No answer of the user: with "Open my private lists by themselves" off, a heart
//      and a page load send no request; a list with no stated mode gets nothing before
//      "public or private?", which a heart opens and a page load does not; a browser that holds only another
//      app's entries paints them.
//  21. A bunker that comes back late: the favorites that waited are settled by themselves.
//   E2E_SHOTS=<dir> also saves the notices and the size line (`shots` below).
// The planner half of 1 is pinned in `check:favsync` too.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = localAppUrl('http://localhost:3000');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const runs = (n) => ONLY.length === 0 || ONLY.includes(String(n));

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- dev -p 4012 -H 127.0.0.1\`.`);

const { page } = await launchChrome({
  name: 'favprivate',
  clock: true,
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ${new URL(APP).hostname}`],
});
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

const LIST_ALT = 'PC 2.0 Favorites';
const uuid = (n) => `6d1c0f2a-3b4c-5d6e-8f70-${String(n).padStart(12, '0')}`;
const FEEDS = [1, 2, 3, 4, 5].map(uuid);

const published = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => { if (e.kind === 10333) published.push(e); } });
const PORT = await relay.ready;
const { events } = relay;
const latest = () => [...events.values()].filter((e) => e.kind === 10333 && e.pubkey === pk)
  .sort((a, b) => b.created_at - a.created_at)[0] ?? null;

/** Replace the list on the relay, as another writer would. */
function seed({ tags = [['alt', LIST_ALT]], privateTags = null, createdAt }) {
  for (const [id, e] of events) if (e.kind === 10333) events.delete(id);
  const content = privateTags ? nip44.v2.encrypt(JSON.stringify(privateTags), convo) : '';
  const ev = finalizeEvent({ kind: 10333, created_at: createdAt, tags, content }, sk);
  events.set(ev.id, ev);
  return ev;
}
const privateList = (ids) => [['alt', LIST_ALT], ...ids.map((f) => ['i', `podcast:guid:${f}`])];
const privateTagsOf = (ev) => (ev?.content ? JSON.parse(nip44.v2.decrypt(ev.content, convo)) : []);
/** On the page's clock: an event dated by this script must not be older than one of the page. */
const now = () => Math.floor((Date.now() + page.ahead()) / 1000);

const { send } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable');
const pageLog = [];
page.on((m) => {
  if (m.method !== 'Runtime.consoleAPICalled') return;
  pageLog.push((m.params.args || []).map((a) => (typeof a.value === 'string' ? a.value : a.description ?? '')).join(' '));
});

// The extension stand-in. `decryptFails` makes every decrypt throw, as a
// signer that refused or lost its background would.
let signFails = false; // §8: the signer denies the list
const calls = [];
let decryptFails = false;
let decryptHoldMs = 0; // §11: the signer waits for its user
let signHoldMs = 0; // §16: the same, for a signature
let encryptHoldMs = 0; // §16: and for an encryption
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  calls.push(fn);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') {
      if (signHoldMs) await page.hold(signHoldMs);
      if (signFails) throw new Error('user rejected');
      out = finalizeEvent(args[0], sk);
    }
    else if (fn === 'nip44.encrypt') {
      if (encryptHoldMs) await page.hold(encryptHoldMs);
      out = nip44.v2.encrypt(args[1], convo);
    }
    else if (fn === 'nip44.decrypt') {
      if (decryptHoldMs) await page.hold(decryptHoldMs);
      if (decryptFails) throw new Error('user rejected');
      out = nip44.v2.decrypt(args[1], convo);
    } else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  // A navigation can land between the request and this answer; the new page
  // has no such request, so the answer is dropped, as a real signer's would be.
  try { await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`); } catch { /* page gone */ }
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    if (localStorage.getItem('e2e:no-ext') === '1') return;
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
    };
    if (localStorage.getItem('e2e:no-nip44') === '1') delete window.nostr.nip44;
  })();
` });

const t = checker();
const check = (l, a, b) => t.equal(l, a, b);

/** No app-settings copy on the relay. A switch to another mode leaves one, and it sets the mode
 *  of every browser that opens after it. */
const dropSettings = () => { for (const [id, e] of events) if (e.kind === 30078) events.delete(id); };
/** A browser with no history, of an account with no app-settings copy. */
const bootstrap = (extra = '') => (dropSettings(), `(() => { localStorage.clear(); ${SEEN_WHATS_NEW}
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'nip07');
  ${extra}
  return 1; })()`);

/** On /favorites: "Your favorites", the mode menu, `label`, and the confirmation. */
const switchMode = async (label = 'Private') => {
  await js(`document.querySelector('[data-fav-settings-open]').click()`);
  const TRIGGER = `document.querySelector('button[aria-haspopup="menu"][aria-label^="Favorites are"]')`;
  await until(`!!${TRIGGER}`, 8000);
  await js(`${TRIGGER}.click()`);
  const ITEM = `[...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})`;
  await until(`!!(${ITEM})`, 5000);
  await js(`${ITEM}.click()`);
  const OK = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Switch')`;
  const up = await until(`!!(${OK})`, 5000);
  await js(`${OK}?.click()`);
  return up;
};

/** The favorites notice on the home page, or null. */
const notice = () => js(`(() => {
  const el = [...document.querySelectorAll('main [role="status"]')].find((e) => /favorit|private/i.test(e.textContent || ''));
  return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null;
})()`);
const press = (label) => js(`(() => {
  const el = [...document.querySelectorAll('main [role="status"]')].find((e) => /favorit|private/i.test(e.textContent || ''));
  const b = el && [...el.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(label)});
  if (b) b.click();
  return !!b;
})()`);
/** What the open privacy dialog reports, or ''. */
const dialogAlert = async () => (await js(`[...document.querySelectorAll('[role="dialog"] [role="alert"]')].map((e) => e.textContent).join(' ')`)) ?? '';
const storedMode = () => js(`localStorage.getItem('bmb:fav_privacy:' + ${JSON.stringify(npub)})`);
const cachedFeeds = () => js(`Object.keys(JSON.parse(localStorage.getItem('bmb:favorites:' + ${JSON.stringify(npub)}) || '{}')).length`);
const privateClaims = () => js(`(JSON.parse(localStorage.getItem('bmb:favbaseline:' + ${JSON.stringify(npub)}) || '{}').privateFeeds || []).length`);
/**
 * E2E_SHOTS=<dir>: `selector`'s element centred, at phone and desktop width, dark
 * and light, for the review gate. Each shot also checks for sideways scroll and
 * 24×24 buttons (WCAG 2.5.8).
 */
async function shots(name, el) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const theme of ['dark', 'light']) {
    for (const [size, width, height, mobile] of [['phone', 390, 844, true], ['desktop', 1280, 800, false]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
      const fit = JSON.parse(await js(`(() => { const d = document.documentElement;
        if (${JSON.stringify(theme)} === 'light') d.setAttribute('data-theme', 'light'); else d.removeAttribute('data-theme');
        const n = ${el}; n?.scrollIntoView({ block: 'center' });
        const r0 = n?.getBoundingClientRect();
        const top = r0 && document.elementFromPoint(r0.left + r0.width / 2, r0.top + r0.height / 2);
        return JSON.stringify({ seen: !!top && n.contains(top), scroll: d.scrollWidth, client: d.clientWidth, buttons: [...(n?.querySelectorAll('button') ?? [])].map((b) => { const r = b.getBoundingClientRect(); return [b.textContent.trim(), Math.round(r.width), Math.round(r.height)]; }) }); })()`));
      check(`${name} ${size} ${theme}: nothing covers it`, fit.seen, true);
      check(`${name} ${size} ${theme}: no sideways scroll`, fit.scroll <= fit.client, true);
      check(`${name} ${size} ${theme}: buttons are at least 24x24 ${JSON.stringify(fit.buttons)}`, fit.buttons.every(([, w, h]) => w >= 24 && h >= 24), true);
      await wait(400);
      const s = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(`${dir}/${name}-${size}${theme === 'light' ? '-light' : ''}.png`, Buffer.from((s.result ?? s).data, 'base64'));
    }
  }
  await js(`(() => { document.documentElement.removeAttribute('data-theme'); return 1; })()`);
  await send('Emulation.clearDeviceMetricsOverride');
}
const QUESTION = `[...document.querySelectorAll('main [role="status"]')].find((e) => /no longer in your list/.test(e.textContent || ''))`;
/** `ms` of the APP's time (its debounce, its retries, a signer's late answer: `page.hold`),
 *  at an even 10 times the speed (docs/testing.md, "Skip a wait"). */
const pause = (ms) => page.skip(ms, { rate: 10 });
async function untilAsync(fn, ms) {
  const time = () => Date.now() + page.ahead();
  const [from, t0] = [time(), Date.now()];
  // `ms` on the page's clock, then up to 3 s of ours: a busy machine is not a late app.
  for (;;) {
    if (await fn()) return true;
    const late = time() - from >= ms;
    if (late && Date.now() - t0 >= 3000) return false;
    await (late ? wait(250) : pause(250));
  }
}
const until = (expr, ms) => untilAsync(() => js(expr), ms);

console.log(`\n  throwaway npub ${npub.slice(0, 20)}…  relay ws://127.0.0.1:${PORT}\n`);

// ---------------------------------------------------------------------------
if (runs(1)) {
  console.log('--- 1. An emptied private half is a question, not a deletion ---');
  // This device opens a private list of five and agrees with the relay on it.
  const T0 = now() - 3600;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS), createdAt: T0 });
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(bootstrap());
  await send('Page.navigate', { url: APP });
  check('the device opened the list and claims the five, privately',
    await untilAsync(async () => (await privateClaims()) === 5, 20000), true);
  check('...and holds them', await cachedFeeds(), 5);

  // Another writer rewrites the list WITHOUT carrying `content`, and adds a
  // show of its own.
  const THEIRS = uuid(6);
  seed({ tags: [['alt', LIST_ALT], ['i', `podcast:guid:${THEIRS}`]], createdAt: T0 + 60 });
  const before = published.length;
  await send('Page.navigate', { url: APP });
  const asked = await untilAsync(async () => /no longer in your list on Nostr/.test((await notice()) ?? ''), 20000);
  check('the question is on screen', asked, true);
  console.log(`        notice: ${await notice()}`);
  check('...naming five', /\b5 private favorites/.test((await notice()) ?? ''), true);
  check('this device still holds all five', await cachedFeeds(), 5);
  await pause(4000); // longer than the publish debounce
  check('nothing was published over the question', published.length, before);
  await shots('question-private-list', QUESTION);

  // "restore them", and the signer DENIES the list: nothing stored changes, so
  // the question stays and a later cycle has nothing new to publish.
  signFails = true;
  check('"restore them" is pressed, and the signer denies it', await press('restore them'), true);
  await pause(4000);
  check('...nothing went out', published.length, before);
  check('...the claims and the entries are still here', [await privateClaims(), await cachedFeeds()], [5, 5]);
  check('...and so is the question', /no longer in your list/.test((await notice()) ?? ''), true);
  signFails = false;

  // "restore them": back into the encrypted half.
  check('"restore them" is offered first', await press('restore them'), true);
  const restored = await untilAsync(async () => latest()?.content !== '' && latest()?.pubkey === pk, 20000);
  check('the list on the relay has an encrypted half again', restored, true);
  const back = privateTagsOf(latest()).filter((x) => x[0] === 'i').map((x) => x[1]).sort();
  check('...holding the five, and the one the other app added', back, [...FEEDS, THEIRS].map((f) => `podcast:guid:${f}`).sort());
  check('...and no plaintext entry', latest().tags.filter((x) => x[0] === 'i').length, 0);
  check('the question is gone', await untilAsync(async () => (await notice()) === null, 10000), true);
  check('...and the other app\'s show is on this device, with no reload', await untilAsync(async () => (await cachedFeeds()) === 6, 10000), true);

  // Emptied again; this time the user lets them go.
  seed({ tags: [['alt', LIST_ALT]], createdAt: now() + 1 });
  const before2 = published.length;
  await send('Page.navigate', { url: APP });
  check('asked again', await untilAsync(async () => /no longer in your list/.test((await notice()) ?? ''), 20000), true);
  check('"remove them here" is offered', await press('remove them here'), true);
  check('...and this device lets them go', await untilAsync(async () => (await cachedFeeds()) === 0, 15000), true);
  check('...with no question left', await untilAsync(async () => (await notice()) === null, 10000), true);
  check('...and no longer claims them', await privateClaims(), 0);
  await pause(4000);
  check('...and nothing was published for it', published.length, before2);
}

// ---------------------------------------------------------------------------
if (runs(2)) {
  console.log('\n--- 2. One unlock press whose decrypt fails asks the signer once ---');
  const T1 = now() - 1800;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS.slice(0, 3)), createdAt: T1 });
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(bootstrap(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'private');`));
  decryptFails = true;
  await send('Page.navigate', { url: APP });
  const shut = await untilAsync(async () => /couldn.t open the private half/.test((await notice()) ?? ''), 20000);
  check('the failed load says so', shut, true);
  calls.length = 0;
  check('unlock is offered', await press('unlock'), true);
  await pause(8000);
  check('ONE decrypt request for one press', calls.filter((c) => c === 'nip44.decrypt').length, 1);
  check('...and the notice is still up, nothing pretended', /couldn.t open/.test((await notice()) ?? ''), true);
  decryptFails = false;
}

// ---------------------------------------------------------------------------
if (runs(3)) {
  console.log('\n--- 3. A private half past 40,960 bytes says so ---');
  // Long item guids under one feed: about 45 KB of plaintext.
  const items = [];
  const longGuid = (i) => `https://example.invalid/episodes/${'x'.repeat(200)}-${i}`;
  for (let i = 0; i < 145; i += 1) items.push(['i', `podcast:guid:${FEEDS[0]}`, `podcast:item:guid:${longGuid(i)}`]);
  const tags = [['alt', LIST_ALT], ...items];
  const bytes = new TextEncoder().encode(JSON.stringify(tags)).length;
  check('the fixture is past the line', bytes > 40_960 && bytes < 60_000, true);
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: tags, createdAt: now() - 900 });
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(bootstrap());
  await send('Page.navigate', { url: `${APP}/favorites` });
  await until(`!!document.querySelector('[data-fav-settings-open]')`, 20000);
  await pause(4000); // the hydrate measures the half it opened
  await js(`document.querySelector('[data-fav-settings-open]').click()`);
  const shown = await until(`!!document.querySelector('[data-private-size-warning]')`, 10000);
  check('the warning is in "Who can see them"', shown, true);
  const text = await js(`document.querySelector('[data-private-size-warning]')?.textContent ?? ''`);
  console.log(`        warning: ${text.replace(/\s+/g, ' ').trim()}`);
  check('...with the size', text.includes(`${Math.ceil(bytes / 1024)} KB`), true);
  await shots('size-warning', `document.querySelector('[data-private-size-warning]')`);
}

/**
 * A minimal NIP-46 signer on the same relay (the shape scripts/e2e-mutes.mjs uses).
 * `holdMs` holds every nip44_decrypt, as a phone signer that waits for its user. While
 * `silent` it answers nothing, as one whose phone sleeps, and `wake()` answers it all.
 * `signIn` is the script that makes it this browser's signer.
 */
async function localBunker({ holdMs = 0, silent = false } = {}) {
  const [bunkerSk, clientSk] = [generateSecretKey(), generateSecretKey()];
  const bunkerPk = getPublicKey(bunkerSk);
  const rpcKey = nip44.v2.utils.getConversationKey(bunkerSk, getPublicKey(clientSk));
  const seen = [];
  const late = [];
  const relayWs = new WebSocket(`ws://127.0.0.1:${PORT}`);
  await new Promise((r) => relayWs.addEventListener('open', r));
  relayWs.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
  const answer = (req) => {
    let reply;
    if (req.method === 'connect') reply = { id: req.id, result: 'ack' };
    else if (req.method === 'get_public_key') reply = { id: req.id, result: pk };
    else if (req.method === 'ping') reply = { id: req.id, result: 'pong' };
    else if (req.method === 'sign_event') reply = { id: req.id, result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), sk)) };
    else if (req.method === 'nip44_encrypt') reply = { id: req.id, result: nip44.v2.encrypt(req.params[1], convo) };
    else if (req.method === 'nip44_decrypt') reply = { id: req.id, result: nip44.v2.decrypt(req.params[1], convo) };
    else reply = { id: req.id, error: `unsupported: ${req.method}` };
    const out = finalizeEvent({
      kind: 24133, created_at: now(), tags: [['p', getPublicKey(clientSk)]],
      content: nip44.v2.encrypt(JSON.stringify(reply), rpcKey),
    }, bunkerSk);
    const emit = () => relayWs.send(JSON.stringify(['EVENT', out]));
    if (req.method === 'nip44_decrypt' && holdMs) page.hold(holdMs).then(emit); else emit();
  };
  relayWs.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 'bunker') return;
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(msg[2].content, rpcKey)); } catch { return; }
    seen.push(req.method);
    if (silent) late.push(req); else answer(req);
  });
  return {
    seen,
    wake: () => { silent = false; late.splice(0).forEach(answer); },
    close: () => relayWs.close(),
    signIn: `localStorage.setItem('bmb:signer', 'bunker');
      localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=ws://127.0.0.1:${PORT}`, clientSk: hex(clientSk) }))});`,
  };
}

// ---------------------------------------------------------------------------
if (runs(4)) {
  console.log('\n--- 4. A bunker that answers a decrypt 15 s late still opens the half ---');
  const bunker = await localBunker({ holdMs: 15_000 });
  const { seen } = bunker;

  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS.slice(0, 4)), createdAt: now() - 600 });
  // The private MUTE list loads the same way, through the same late signer.
  const PRIVATE_MUTE = '2'.repeat(64);
  for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
  const mutes = finalizeEvent({
    kind: 10000, created_at: now() - 600, tags: [['p', '1'.repeat(64)]],
    content: nip44.v2.encrypt(JSON.stringify([['p', PRIVATE_MUTE]]), convo),
  }, sk);
  events.set(mutes.id, mutes);
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(`(() => { localStorage.clear();
    localStorage.setItem('e2e:no-ext', '1');
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    ${bunker.signIn}
    return 1; })()`);
  pageLog.length = 0;
  await send('Page.navigate', { url: APP });
  const opened = await untilAsync(async () => (await cachedFeeds()) === 4, 45000);
  check('the bunker was asked to decrypt', seen.includes('nip44_decrypt'), true);
  check('the half opened after the late answer', opened, true);
  check('no "couldn\'t open" notice', /couldn.t open/.test((await notice()) ?? ''), false);
  check('no decrypt failure in the console', pageLog.some((l) => /private half decrypt failed/.test(l)), false);
  const mutedPrivate = () => js(`(JSON.parse(localStorage.getItem('bmb:muted:' + ${JSON.stringify(npub)}) || '{}').privatePubkeys || [])`);
  check('the private mute list opened after the late answer too',
    await untilAsync(async () => (await mutedPrivate()).includes(PRIVATE_MUTE), 20000), true);
  check('...with no mute decrypt failure in the console', pageLog.some((l) => /\[mutes\] nip44 decrypt failed/.test(l)), false);
  check('two decrypts in all, one per list', seen.filter((m) => m === 'nip44_decrypt').length, 2);
  bunker.close();
}

// The mute notice lives in the account menu, so it is read there.
async function muteNotice() {
  const MENU = `[...document.querySelectorAll('[role="menu"]')].find((el) => /sign out/i.test(el.innerText || ''))`;
  if (!await js(`!!${MENU}`)) {
    const n = await js(`document.querySelectorAll('button[aria-haspopup="menu"]').length`);
    for (let i = 0; i < n && !await js(`!!${MENU}`); i += 1) {
      await js(`(() => { const b = document.querySelectorAll('button[aria-haspopup="menu"]')[${i}]; if (b) b.click(); return 1; })()`);
      await wait(400);
    }
  }
  return js(`(() => { const m = ${MENU}; if (!m) return 'THE ACCOUNT MENU WOULD NOT OPEN';
    const el = [...m.querySelectorAll('[role="status"]')].find((e) => /mute/i.test(e.textContent || ''));
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
}

// ---------------------------------------------------------------------------
if (runs(5)) {
  console.log('\n--- 5. Amber with list_unlock set: refused before it is sent, said as withheld ---');
  const T5 = now() - 300;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS.slice(0, 2)), createdAt: T5 });
  for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
  const mutes = finalizeEvent({
    kind: 10000, created_at: T5, tags: [['p', '1'.repeat(64)]],
    content: await nip04.encrypt(sk, pk, JSON.stringify([['p', '3'.repeat(64)]])),
  }, sk);
  events.set(mutes.id, mutes);
  // Any navigation away from the app is an Amber intent (`intent:` or
  // `nostrsigner:`): the decrypt left the page.
  const away = [];
  page.on((m) => {
    if (m.method !== 'Page.frameRequestedNavigation' && m.method !== 'Page.frameScheduledNavigation') return;
    const u = m.params.url || '';
    if (!u.startsWith(APP)) away.push(u.slice(0, 40));
  });
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(`(() => { localStorage.clear();
    localStorage.setItem('e2e:no-ext', '1');
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'amber');
    localStorage.setItem('bmb:list_unlock:' + ${JSON.stringify(npub)}, '1');
    return 1; })()`);
  pageLog.length = 0;
  calls.length = 0;
  await send('Page.navigate', { url: APP });
  const favShown = await untilAsync(async () => /favorites/i.test((await notice()) ?? ''), 25000);
  const fav = await notice();
  console.log(`        favorites: ${fav}`);
  check('the favorites notice is up', favShown, true);
  check('...and says "weren\'t opened on load"', /weren.t opened on load/.test(fav ?? ''), true);
  check('...not "couldn\'t open"', /couldn.t open/.test(fav ?? ''), false);
  await pause(4000);
  const mute = await muteNotice();
  console.log(`        mutes: ${mute}`);
  check('the mute notice says "wasn\'t opened on load"', /wasn.t opened on load/.test(mute ?? ''), true);
  check('...not "couldn\'t open"', /couldn.t open/.test(mute ?? ''), false);
  check('no Amber intent was opened', away, []);
  check('no decrypt failure in the console', pageLog.some((l) => /decrypt failed/.test(l)), false);
  check('the extension stand-in was asked nothing', calls, []);
}

// ---------------------------------------------------------------------------
if (runs(6)) {
  console.log('\n--- 6. Rewritten as public: no "restore them", nothing published ---');
  const T6 = now() - 3000;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS), createdAt: T6 });
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(bootstrap());
  await send('Page.navigate', { url: APP });
  check('the device claims the five, privately',
    await untilAsync(async () => (await privateClaims()) === 5, 20000), true);
  // First emptied, still private: the question offers "restore them". The list
  // goes public BEHIND that question, so the press must publish nothing and
  // leave the public form of the question, not the same button again.
  const before = published.length;
  seed({ tags: [['alt', LIST_ALT]], createdAt: T6 + 30 });
  await send('Page.navigate', { url: APP });
  check('emptied, still private: the question is on screen',
    await untilAsync(async () => /no longer in your list on Nostr/.test((await notice()) ?? ''), 20000), true);
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], createdAt: T6 + 60 });
  check('the list goes public, then "restore them" is pressed', await press('restore them'), true);
  check('...the question now says the list is public', await untilAsync(async () => /public now/.test((await notice()) ?? ''), 15000), true);
  check('...and nothing went out', published.length, before);

  await send('Page.navigate', { url: APP });
  const asked = await untilAsync(async () => /no longer in your list on Nostr/.test((await notice()) ?? ''), 20000);
  const said = await notice();
  console.log(`        notice: ${said}`);
  check('the question is on screen', asked, true);
  check('...saying the list is public now', /public now/.test(said ?? ''), true);
  check('...with no "restore them"', await js(`(() => { const el = [...document.querySelectorAll('main [role="status"]')].find((e) => /no longer in your list/.test(e.textContent || '')); return !!el && [...el.querySelectorAll('button')].some((b) => /restore/.test(b.textContent || '')); })()`), false);
  check('...and "remove them here"', await js(`(() => { const el = [...document.querySelectorAll('main [role="status"]')].find((e) => /no longer in your list/.test(e.textContent || '')); return !!el && [...el.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === 'remove them here'); })()`), true);
  check('this device still holds all five', await cachedFeeds(), 5);
  await pause(4000);
  check('nothing was published', published.length, before);

  await shots('question-public-list', QUESTION);

  // The answer: "remove them here" takes them off this device and sends
  // nothing. In public mode every entry this device holds feeds the PUBLIC
  // merge, so an answer that only lifts the question would publish the five
  // as plaintext `i` tags.
  check('"remove them here" is pressed', await press('remove them here'), true);
  check('...and this device lets them go', await untilAsync(async () => (await cachedFeeds()) === 0, 15000), true);
  check('...with no question left', await untilAsync(async () => (await notice()) === null, 10000), true);
  check('...and no longer claims them', await privateClaims(), 0);
  await pause(4000);
  const named = published.slice(before).flatMap((e) => e.tags).filter((tg) => tg[0] === 'i' && FEEDS.some((f) => tg[1] === `podcast:guid:${f}`));
  check('...and none of them went out as a tag', named.length, 0);
  check('...and nothing was published for it', published.length, before);
  await send('Page.navigate', { url: APP });
  await pause(6000);
  check('a reload asks nothing again', await notice(), null);
  check('...and publishes nothing', published.length, before);
}

// ---------------------------------------------------------------------------
if (runs(7)) {
  // No floor: in a private list a wrong guess drops the last copy, in a public
  // one it publishes a plaintext tag.
  console.log('\n--- 7. ONE private favorite here: still a question, private list or public ---');
  const T7 = now() - 2400;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS.slice(0, 1)), createdAt: T7 });
  await send('Page.navigate', { url: APP }); await pause(1500);
  await js(bootstrap());
  await send('Page.navigate', { url: APP });
  check('the device claims the one, privately',
    await untilAsync(async () => (await privateClaims()) === 1, 20000), true);
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], createdAt: T7 + 30 });
  await send('Page.navigate', { url: APP });
  check('emptied, still private: the question names the one',
    await untilAsync(async () => /\b1 private favorite on this device is no longer/.test((await notice()) ?? ''), 20000), true);
  console.log(`        notice: ${await notice()}`);
  check('...and this device still holds it', await cachedFeeds(), 1);
  await shots('question-private-list-one', QUESTION);

  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], createdAt: T7 + 60 });
  const before = published.length;
  await send('Page.navigate', { url: APP });
  const asked = await untilAsync(async () => /no longer in your list on Nostr/.test((await notice()) ?? ''), 20000);
  console.log(`        notice: ${await notice()}`);
  check('the question is on screen', asked, true);
  await pause(6000);
  const tagged = () => published.slice(before).flatMap((e) => e.tags).filter((tg) => tg[0] === 'i' && tg[1] === `podcast:guid:${FEEDS[0]}`).length;
  check('it did not go out as a tag', tagged(), 0);
  check('nothing was published', published.length, before);
  check('this device still holds it', await cachedFeeds(), 1);
  await shots('question-public-list-one', QUESTION);
  check('"remove it here" is pressed', await press('remove it here'), true);
  check('...and this device lets it go', await untilAsync(async () => (await cachedFeeds()) === 0, 15000), true);
  await pause(4000);
  check('...with no tag for it', tagged(), 0);
}

// ---------------------------------------------------------------------------
if (runs(8)) {
  console.log('\n--- 8. "Switch to Private" puts them back encrypted ---');
  const lastPrivate = () => {
    const e = published.at(-1);
    return e?.content ? JSON.parse(nip44.v2.decrypt(e.content, convo)).filter((tg) => tg[0] === 'i').length : 0;
  };
  /** The mode menu of "Your favorites", then the confirmation's own button. */
  const switchToPrivate = async () => {
    await send('Page.navigate', { url: `${APP}/favorites` });
    await until(`!!document.querySelector('[data-fav-settings-open]')`, 20000);
    await untilAsync(async () => /no longer in your list on Nostr/.test((await notice()) ?? ''), 20000);
    return switchMode();
  };
  const alert = () => js(`[...document.querySelectorAll('[role="dialog"] [role="alert"]')].map((e) => e.textContent.trim()).join(' | ')`);
  let T8 = now() - 1800;
  for (const n of [5, 1]) {
    const ids = FEEDS.slice(0, n);
    signFails = false;
    seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(ids), createdAt: T8 });
    await send('Page.navigate', { url: APP }); await pause(1000);
    await js(bootstrap(`localStorage.setItem('bmb:fav_private_optin', '1');`));
    await send('Page.navigate', { url: APP });
    check(`${n}: the device claims them, privately`, await untilAsync(async () => (await privateClaims()) === n, 20000), true);
    seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], createdAt: T8 + 60 });
    T8 += 600;
    const before = published.length;
    if (n === 5) {
      signFails = true;
      check('5: the switch is confirmed, and the signer DENIES the list', await switchToPrivate(), true);
      check('5: ...the dialog says it did not go through', await untilAsync(async () => (await alert()) !== '', 15000), true);
      console.log(`        alert: ${await alert()}`);
      check('5: ...nothing went out', published.length, before);
      check('5: ...this device still holds them, and still claims them', [await cachedFeeds(), await privateClaims()], [5, 5]);
      signFails = false;
    }
    check(`${n}: the switch is confirmed`, await switchToPrivate(), true);
    check(`${n}: the list goes out`, await untilAsync(async () => published.length > before, 15000), true);
    console.log(`        alert: ${await alert()}`);
    check(`${n}: ...with all of them in the ENCRYPTED half`, lastPrivate(), n);
    check(`${n}: ...and none as a tag`, published.slice(before).flatMap((e) => e.tags).filter((tg) => tg[0] === 'i').length, 0);
    check(`${n}: ...the list says private`, published.at(-1)?.tags.find((tg) => tg[0] === 'visibility')?.[1], 'private');
    await pause(3000);
    check(`${n}: this device still holds them`, await cachedFeeds(), n);
    await send('Page.navigate', { url: APP }); await pause(5000);
    check(`${n}: a reload asks nothing`, await notice(), null);
    check(`${n}: ...and still holds them`, await cachedFeeds(), n);
  }
}

// ---------------------------------------------------------------------------
if (runs(9)) {
  console.log('\n--- 9. What another app adds while this tab is open stays in the list ---');
  const idsOf = (tags) => (tags ?? []).filter((tg) => tg[0] === 'i').map((tg) => FEEDS.indexOf(tg[1].slice('podcast:guid:'.length)) + 1).sort();
  const wire = () => { const e = latest(); return { pub: idsOf(e.tags), priv: idsOf(privateTagsOf(e)) }; };
  const HEARTS = `[...document.querySelectorAll('[aria-label^="Unfavorite"]')]`;
  const heartOff = async () => {
    const before = published.length;
    await js(`${HEARTS}[0]?.click()`);
    return untilAsync(async () => published.length > before, 15000);
  };
  const T9 = now() - 900;
  for (const mode of ['private', 'public']) {
    const list = (ids) => (mode === 'private'
      ? { tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(ids) }
      : { tags: [...privateList(ids), ['visibility', 'public']] });
    seed({ ...list(FEEDS.slice(0, 4)), createdAt: T9 + (mode === 'private' ? 0 : 300) });
    // Off the app first: its page sends the setting of the step before to the relay half a second
    // after it starts, and on a busy machine that landed after `bootstrap` had cleared it.
    await send('Page.navigate', { url: `${APP}/llms.txt` }); await wait(300);
    await js(bootstrap());
    await send('Page.navigate', { url: `${APP}/favorites` });
    check(`${mode}: the page shows the four`, await untilAsync(async () => (await js(`${HEARTS}.length`)) === 4, 25000), true);
    await pause(1500);
    seed({ ...list(FEEDS), createdAt: T9 + (mode === 'private' ? 60 : 360) }); // the other app adds the fifth
    check(`${mode}: one heart off goes out`, await heartOff(), true);
    const one = wire()[mode === 'private' ? 'priv' : 'pub'];
    check(`${mode}: ...with three of ours and the other app's`, [one.length, one.includes(5)], [4, true]);
    await pause(1500);
    check(`${mode}: a second heart off goes out`, await heartOff(), true);
    const two = wire()[mode === 'private' ? 'priv' : 'pub'];
    check(`${mode}: ...with two of ours and STILL the other app's`, [two.length, two.includes(5)], [3, true]);
    const count = published.length;
    await send('Page.navigate', { url: `${APP}/favorites` });
    check(`${mode}: a reload shows it here`, await untilAsync(async () => (await cachedFeeds()) === 3, 20000), true);
    await pause(4000);
    check(`${mode}: ...and publishes nothing`, published.length, count);
  }

  // A public list whose encrypted part holds an entry of ANOTHER app: a switch
  // to Private moves ours in beside it, and the hydrate after it keeps it.
  seed({ tags: privateList(FEEDS.slice(0, 2)), privateTags: privateList([FEEDS[4]]), createdAt: now() - 60 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap(`localStorage.setItem('bmb:fav_private_optin', '1'); localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public');`));
  await send('Page.navigate', { url: `${APP}/favorites` });
  await until(`${HEARTS}.length > 1`, 20000);
  await pause(3000);
  const before = published.length;
  check('mixed: the switch to Private is confirmed', await switchMode(), true);
  check('mixed: the list goes out', await untilAsync(async () => published.length > before, 15000), true);
  await pause(5000);
  check('mixed: ...ours and the other app\'s are encrypted, none is public', wire(), { pub: [], priv: [1, 2, 5] });
  await send('Page.navigate', { url: `${APP}/favorites` });
  await pause(6000);
  check('mixed: a reload keeps all three in the list', wire(), { pub: [], priv: [1, 2, 5] });
  check('mixed: ...and shows them here', await cachedFeeds(), 3);
}

// ---------------------------------------------------------------------------
if (runs(10)) {
  // The other thing the notice's menu offers. Another app already took the
  // entries off, so "Also remove my entries" has nothing to publish: the press
  // must still end in "Not on Nostr", and must not forget that what stays on
  // this device is private.
  console.log('\n--- 10. "Not on Nostr" while the question is up: private stays private ---');
  const MODE = `localStorage.getItem('bmb:fav_privacy:' + ${JSON.stringify(npub)})`;
  const goFavorites = async () => {
    await send('Page.navigate', { url: `${APP}/favorites` });
    return until(`!!document.querySelector('[data-fav-settings-open]')`, 20000);
  };
  const asks = () => untilAsync(async () => /5 private favorites on this device are no longer/.test((await notice()) ?? ''), 20000);
  const T10 = now() - 1200;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS), createdAt: T10 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap());
  await send('Page.navigate', { url: APP });
  check('the device claims the five, privately', await untilAsync(async () => (await privateClaims()) === 5, 20000), true);
  const before = published.length;

  // No relay returns the list, but this device saw one: the entries can still be
  // on a relay that did not answer, so "Not on Nostr" may not report them gone.
  for (const [id, e] of events) if (e.kind === 10333) events.delete(id);
  await goFavorites();
  await pause(2000);
  const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].filter((d) => !d.querySelector('[data-fav-settings]'))`;
  check('no list found: "Not on Nostr" is confirmed', await switchMode('Not on Nostr'), true);
  check('...the dialog stays and says so', await untilAsync(async () => /Could not find your list on Nostr/.test((await js(`${DIALOG}[0]?.textContent`)) ?? ''), 15000), true);
  await shots('off-no-list', `${DIALOG}[0]?.querySelector('[role="alert"]')`);
  check('...the setting is unchanged', await js(MODE), 'private');
  check('...the five are still claimed', await privateClaims(), 5);
  check('...and nothing went out', published.length, before);

  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], createdAt: T10 + 60 });
  await goFavorites();
  check('the question is on screen', await asks(), true);
  check('"Not on Nostr" is confirmed, with "Also remove my entries" on', await switchMode('Not on Nostr'), true);
  check('...the dialog closes, there is nothing to report', await untilAsync(async () => (await js(`${DIALOG}.length`)) === 0, 15000), true);
  check('...the setting is "Not on Nostr"', await js(MODE), 'off');
  check('...the five stay on this device', await cachedFeeds(), 5);
  check('...and nothing went out', published.length, before);

  // The setting is synced: another device answers "Public", and this one follows
  // it on the next load. That is not an answer about these five.
  await js(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public')`);
  await goFavorites();
  check('the setting turns public from elsewhere: the question is back', await asks(), true);
  await js(`document.querySelector('[aria-label^="Unfavorite"]')?.click()`);
  await pause(5000);
  check('...a heart press publishes nothing either', published.length, before);
  check('...four are left here', await cachedFeeds(), 4);

  // The user's own answer in the dialog is one: "Public" is what it says.
  await js(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'off')`);
  await goFavorites(); await pause(1500);
  check('the user switches to Public', await switchMode('Public'), true);
  check('...and the list goes out', await untilAsync(async () => published.length > before, 15000), true);
  check('...with the four as tags', (published.at(-1)?.tags ?? []).filter((tg) => tg[0] === 'i').length, 4);
  await send('Page.navigate', { url: APP }); await pause(5000);
  check('...and a reload asks nothing', await notice(), null);
}

// ---------------------------------------------------------------------------
if (runs(11)) {
  console.log('\n--- 11. A sign-out while the signer holds the read: the late list is nobody\'s ---');
  const guest = () => js(`Object.keys(JSON.parse(localStorage.getItem('bmb:favorites:guest') || '{}')).length`);
  seed({ tags: privateList(FEEDS.slice(0, 3)), privateTags: privateList([FEEDS[3]]), createdAt: now() - 30 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'private');`));
  decryptHoldMs = 7000;
  calls.length = 0;
  await send('Page.navigate', { url: APP });
  check('the signer has the request', await untilAsync(async () => calls.includes('nip44.decrypt'), 15000), true);
  const TRIGGER = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`;
  await js(`${TRIGGER}?.click()`);
  const OUT = `[...document.querySelectorAll('[role="menu"] button')].find((b) => /^sign out$/i.test(b.textContent.trim()))`;
  await until(`!!(${OUT})`, 4000);
  await js(`${OUT}?.click()`);
  check('the user signs out', await untilAsync(async () => (await js(`localStorage.getItem('bmb:npub')`)) === null, 4000), true);
  await pause(9000);
  check('the late list is not painted into the signed-out app', await guest(), 0);
  decryptHoldMs = 0;
}

// ---------------------------------------------------------------------------
if (runs(12)) {
  console.log('\n--- 12. Public with no press here, the encrypted half intact: nothing moves out of it ---');
  const PRIV = FEEDS.slice(0, 4);
  const leaked = (from) => published.slice(from).flatMap((e) => e.tags).filter((tg) => tg[0] === 'i' && PRIV.includes(tg[1].slice('podcast:guid:'.length))).length;
  const HEARTS = `[...document.querySelectorAll('[aria-label^="Unfavorite"]')]`;
  const open = async (n) => {
    await send('Page.navigate', { url: `${APP}/favorites` });
    const shown = await untilAsync(async () => (await js(`${HEARTS}.length`)) === n, 25000);
    if (!shown) t.ok(`the page shows ${n}`, false, String(await js(`${HEARTS}.length`)));
    return shown;
  };
  /** The device agreed that the four are private, and its first load is over. */
  const claimed = async () => {
    const ok = await untilAsync(async () => (await privateClaims()) === 4, 15000);
    if (!ok) t.ok('the device claims the four, privately', false, String(await privateClaims()));
    await pause(3000);
  };
  const pub = [['i', `podcast:guid:${FEEDS[4]}`]];
  const T12 = now() - 600;

  // a. Another writer changed only the stated mode, and put one in the tags.
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(PRIV), createdAt: T12 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap());
  await open(4);
  await claimed();
  const cipher = seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], ...pub], privateTags: privateList(PRIV), createdAt: now() - 30 }).content;
  let before = published.length;
  check('stated public: the page still shows the five', await open(5), true);
  await pause(6000);
  check('...a page load publishes nothing', published.length, before);
  for (let n = 0; n < 5 && published.length === before; n += 1) {
    await js(`${HEARTS}[0]?.click()`);
    await pause(3500);
  }
  check('...the heart of the public one goes out', published.length > before, true);
  check('...no private one went out as a tag', leaked(before), 0);
  check('...and the encrypted half is the same bytes', latest().content === cipher, true);

  // The same while the tab is open: this device is in Private mode, so its heart
  // press opens the encrypted half, and then reads that the list is public.
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(PRIV), createdAt: now() - 25 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap());
  await open(4);
  await claimed();
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], ...pub], privateTags: privateList(PRIV), createdAt: now() - 1 });
  before = published.length;
  await js(`${HEARTS}[0]?.click()`);
  await pause(6000);
  check('stated public while this tab is open: a heart press moves no private one out', leaked(before), 0);

  // b. The same, and the signer does not open the half.
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(PRIV), createdAt: now() - 20 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap());
  await open(4);
  await claimed();
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], ...pub], privateTags: privateList(PRIV), createdAt: now() - 10 });
  before = published.length;
  decryptFails = true;
  await open(4);
  check('the half does not open: the notice says so', await untilAsync(async () => /open/.test((await notice()) ?? ''), 15000), true);
  console.log(`        notice: ${await notice()}`);
  check('...the four stay on this device', await cachedFeeds(), 4);
  await js(`${HEARTS}[0]?.click()`); await pause(4000);
  check('...neither the load nor a heart press puts a private one in a tag', leaked(before), 0);

  // The notice names "Private", so the user presses it, and the half stays shut:
  // the signer denies the decrypt, then it has no NIP-44 at all.
  for (const [label, key] of [['the signer denies the decrypt', '0'], ['the signer has no NIP-44', '1']]) {
    await js(`localStorage.setItem('e2e:no-nip44', ${JSON.stringify(key)})`);
    await open(3); // the heart press above took one off
    await pause(4000);
    before = published.length;
    check(`"Private" is pressed, and ${label}`, await switchMode('Private'), true);
    check('...the dialog says that nothing changed', await untilAsync(async () => /Nothing was changed: your signer could not open/.test(await dialogAlert()), 15000), true);
    await pause(3000);
    check('...nothing went out', published.length, before);
    check('...the setting is back at Public', await storedMode(), 'public');
    check('...the three are here, and no claim is lost', [await cachedFeeds(), await privateClaims()], [3, 4]);
  }
  await js(`localStorage.removeItem('e2e:no-nip44')`);
  decryptFails = false;

  // c. The setting turns public on another device, over a list with no stated mode.
  seed({ tags: [['alt', LIST_ALT]], privateTags: privateList(PRIV), createdAt: now() - 5 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap());
  await open(4);
  await claimed();
  await js(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public')`);
  before = published.length;
  await js(`${HEARTS}[0]?.click()`);
  await pause(6000);
  check('a synced public setting: a heart press puts no private one in a tag', leaked(before), 0);
}

// ---------------------------------------------------------------------------
if (runs(13)) {
  console.log('\n--- 13. "Also remove my entries" when the list moved to the other half ---');
  const THEIRS = uuid(6);
  const guids = (tags) => tags.filter((x) => x[0] === 'i').map((x) => x[1].slice('podcast:guid:'.length));
  const MODE = `localStorage.getItem('bmb:fav_privacy:' + ${JSON.stringify(npub)})`;
  const publicClaims = () => js(`(JSON.parse(localStorage.getItem('bmb:favbaseline:' + ${JSON.stringify(npub)}) || '{}').feeds || []).length`);
  const go = async (to = APP) => { await send('Page.navigate', { url: to }); await pause(1500); };
  const priv = (ids, at) => seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(ids), createdAt: at });
  const pub = (ids, at) => seed({ tags: [...privateList(ids), ['visibility', 'public']], createdAt: at });
  /** On /favorites with the five on this device, claimed in the half `claims` reads. */
  const ready = async (claims) => {
    await go(); await js(bootstrap());
    await go(`${APP}/favorites`);
    const ok = await untilAsync(async () => (await claims()) === 5, 20000);
    if (!ok) t.ok('the device claims the five', false, String(await claims()));
    await pause(3000);
  };
  const withdraw = async (label) => {
    const before = published.length;
    check(`${label}: "Not on Nostr" is confirmed`, await switchMode('Not on Nostr'), true);
    check('...the list goes out once', [await untilAsync(async () => published.length > before, 15000), published.length - before], [true, 1]);
    check('...the setting is "Not on Nostr"', await untilAsync(async () => (await js(MODE)) === 'off', 5000), true);
    check('...the five stay on this device', await cachedFeeds(), 5);
  };

  priv(FEEDS, now() - 900);
  await ready(privateClaims);
  pub([THEIRS, ...FEEDS.slice(0, 4)], now() - 800);
  await go(`${APP}/favorites`);
  check('public now, one is missing: the question is on screen', await untilAsync(async () => /1 private favorite on this device/.test((await notice()) ?? ''), 20000), true);
  await withdraw('private here, public there');
  check('...none of the five is in a tag, and the other app\'s stays', guids(latest().tags), [THEIRS]);

  priv(FEEDS, now() - 700);
  await ready(privateClaims);
  pub([THEIRS, ...FEEDS], now() - 1);
  await withdraw('the same while this tab is open');
  check('...none of the five is in a tag', guids(latest().tags), [THEIRS]);

  pub(FEEDS, now() - 600);
  await ready(publicClaims);
  priv([THEIRS, ...FEEDS], now() - 1);
  await withdraw('public here, private there');
  check('...none of the five is in the encrypted half', guids(privateTagsOf(latest())), [THEIRS]);

  // A first load with something new here: the list goes to the signer, which
  // denies it. Later another writer states the list public.
  const PRIV = FEEDS.slice(0, 4);
  seed({ tags: [['alt', LIST_ALT]], privateTags: privateList(PRIV), createdAt: now() - 500 });
  await go();
  await js(bootstrap(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'private');
    localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, JSON.stringify({ [${JSON.stringify(FEEDS[4])}]: { id: 0, podcastGuid: ${JSON.stringify(FEEDS[4])}, title: 'New here', addedAt: 1 } }));`));
  signFails = true;
  calls.length = 0;
  const before = published.length;
  await go();
  check('a first load asks for a signature', await untilAsync(async () => calls.includes('signEvent'), 20000), true);
  await pause(3000);
  check('...it is denied, and nothing goes out', published.length, before);
  check('...the four from the encrypted half are here, known as private', [await cachedFeeds(), await privateClaims()], [5, 4]);
  signFails = false;
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], privateTags: privateList(PRIV), createdAt: now() - 1 });
  await go();
  check('stated public: the new one is asked about', await untilAsync(async () => /1 private favorite on this device/.test((await notice()) ?? ''), 20000), true);
  await pause(4000);
  check('...none of the five went out as a tag', published.slice(before).flatMap((e) => guids(e.tags)), []);
  check('...the four are still in the encrypted half', guids(privateTagsOf(latest())).sort(), [...PRIV].sort());
  await go(`${APP}/favorites`);
  await pause(3000);
  check('...and "Private", which the notice names, adds the fifth to them', await switchMode('Private'), true);
  check('...encrypted', await untilAsync(async () => guids(privateTagsOf(latest())).length === 5 && guids(latest().tags).length === 0, 15000), true);
}

// ---------------------------------------------------------------------------
if (runs(14)) {
  console.log('\n--- 14. "Private" as the first answer, and "move them into my public list" ---');
  const guids = (tags) => tags.filter((x) => x[0] === 'i').map((x) => x[1].slice('podcast:guid:'.length)).sort();
  const PRIV = FEEDS.slice(0, 3);
  const LIVE = JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]));
  const DEAD = JSON.stringify(JSON.stringify(['ws://127.0.0.1:9']));
  const held = JSON.stringify(JSON.stringify(Object.fromEntries(FEEDS.slice(3).map((f) => [f, { id: 0, podcastGuid: f, title: `New ${f.slice(-1)}`, addedAt: 1 }]))));

  // Stated public, and only the encrypted half holds entries: the setting stays
  // what the list says, load after load, and a new device shows the three. First
  // here: an answer in the dialog also syncs, and would hide a wrong setting.
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], privateTags: privateList(PRIV), createdAt: now() - 350 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap());
  let before = published.length;
  const seen = [];
  for (let n = 0; n < 3; n += 1) {
    await send('Page.navigate', { url: `${APP}/favorites` });
    await pause(7000);
    seen.push([await storedMode(), await cachedFeeds()]);
  }
  check('stated public, entries only in the encrypted half: three loads agree', seen, [['public', 3], ['public', 3], ['public', 3]]);
  check('...and publish nothing', published.length, before);

  // No relay answers the load, so no setting is recorded, and a press asks.
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], privateTags: privateList(PRIV), createdAt: now() - 400 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap(`localStorage.setItem('bmb:relays', ${DEAD}); localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${held});`));
  await send('Page.navigate', { url: `${APP}/favorites` });
  const HEARTS = `[...document.querySelectorAll('[aria-label^="Unfavorite"]')]`;
  check('two favorites are here, and no setting', [await untilAsync(async () => (await js(`${HEARTS}.length`)) === 2, 25000), await storedMode()], [true, null]);
  await untilAsync(async () => (await notice()) !== null, 25000);
  await js(`${HEARTS}[0]?.click()`);
  const SAVE = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Save')`;
  check('a heart press asks where they should live', await until(`!!(${SAVE})`, 15000), true);
  await js(`localStorage.setItem('bmb:relays', ${LIVE})`);
  decryptFails = true;
  before = published.length;
  await js(`[...document.querySelectorAll('[role="dialog"] label')].find((l) => /^Private/.test(l.textContent.trim()))?.querySelector('input').click()`);
  await js(`${SAVE}.click()`);
  check('"Private" is the answer, and the half does not open: the dialog says so',
    await untilAsync(async () => /nothing on Nostr has moved yet: your signer could not open/.test(await dialogAlert()), 20000), true);
  console.log(`        alert: ${(await dialogAlert()).trim()}`);
  await pause(3000);
  check('...nothing went out', published.length, before);
  await send('Page.navigate', { url: APP });
  check('...after a reload the list says Public', await untilAsync(async () => (await storedMode()) === 'public', 20000), true);
  await pause(6000);
  check('...and the favorite still does not go out', published.length, before);
  decryptFails = false;

  // The repair tool: public mode, three entries in the encrypted half only.
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], ['i', `podcast:guid:${FEEDS[3]}`]], privateTags: privateList(PRIV), createdAt: now() - 300 });
  await send('Page.navigate', { url: APP }); await pause(1000);
  await js(bootstrap(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public');`));
  await send('Page.navigate', { url: `${APP}/favorites` });
  await until(`!!document.querySelector('[data-fav-settings-open]')`, 20000);
  await pause(4000);
  before = published.length;
  await js(`document.querySelector('[data-fav-settings-open]').click()`);
  const B = (re) => `[...document.querySelectorAll('[role="dialog"] button')].find((b) => ${re}.test(b.textContent.trim()))`;
  check('"check private favorites" is there', await until(`!!(${B('/check private favorites/')})`, 10000), true);
  await js(`${B('/check private favorites/')}.click()`);
  check('...and offers the move', await until(`!!(${B('/^move them into my public list$/')})`, 20000), true);
  await js(`${B('/^move them into my public list$/')}.click()`);
  check('...it says 4 favorites go out as public tags', await until(`/publish 4\\s+favorites as public tags/.test(document.body.innerText)`, 5000), true);
  await js(`${B('/^move$/')}.click()`);
  check('the move goes out once', [await untilAsync(async () => published.length > before, 15000), published.length - before], [true, 1]);
  check('...the four are tags', guids(latest().tags), FEEDS.slice(0, 4).sort());
  check('...and the encrypted half is empty', latest().content, '');
  check('...which is what the window says', await until(`/in the public tags only, and the encrypted half is now\\s+empty/.test(document.body.innerText)`, 8000), true);
}

// ---------------------------------------------------------------------------
if (runs(15)) {
  console.log('\n--- 15. A press while the page load still waits for the signer ---');
  const guids = (tags) => tags.filter((x) => x[0] === 'i').map((x) => x[1].slice('podcast:guid:'.length)).sort();
  const PRIV = FEEDS.slice(0, 4);
  const stated = (mode, at) => seed({ tags: [['alt', LIST_ALT], ['visibility', mode]], privateTags: privateList(PRIV), createdAt: at });
  /** The four are known as private, the list states public, and a new version of it waits for the signer. */
  const waiting = async (at) => {
    decryptHoldMs = 0;
    stated('private', at);
    // Off the app first: its page sends the setting of the step before to the relay half a second
    // after it starts, and on a busy machine that landed after `bootstrap` had cleared it.
    await send('Page.navigate', { url: `${APP}/llms.txt` }); await wait(300);
    await js(bootstrap());
    await send('Page.navigate', { url: `${APP}/favorites` });
    const ok = await untilAsync(async () => (await privateClaims()) === 4, 20000);
    if (!ok) t.ok('the device claims the four, privately', false, String(await privateClaims()));
    await pause(3000);
    stated('public', at + 10);
    await send('Page.navigate', { url: `${APP}/favorites` });
    check('the list states public: so does the setting', await untilAsync(async () => (await storedMode()) === 'public', 20000), true);
    await pause(4000);
    stated('public', at + 20);
  };
  const reload = async () => {
    decryptHoldMs = 9000;
    calls.length = 0;
    await send('Page.navigate', { url: `${APP}/favorites` });
    check('a page load waits for the signer', await untilAsync(async () => calls.includes('nip44.decrypt'), 20000), true);
  };

  await waiting(now() - 900);
  let before = published.length;
  await reload();
  check('"Private" is pressed meanwhile', await switchMode('Private'), true);
  check('...before the signer answered', [published.length, await storedMode()], [before, 'private']);
  decryptHoldMs = 0;
  check('...a list goes out', await untilAsync(async () => published.length > before, 30000), true);
  await pause(4000);
  check('...with none of the four in a tag', published.slice(before).flatMap((e) => guids(e.tags)), []);
  check('...it states private and holds the four, encrypted', [latest().tags.find((x) => x[0] === 'visibility')?.[1], guids(privateTagsOf(latest()))], ['private', PRIV]);
  check('...and the setting is Private', await storedMode(), 'private');

  await waiting(now() - 600);
  const old = finalizeEvent({ kind: 30078, created_at: now() - 5000, tags: [['d', 'boostmebitch:settings']], content: nip44.v2.encrypt(JSON.stringify({ favPrivacy: 'public' }), convo) }, sk);
  events.set(old.id, old);
  before = published.length;
  await reload();
  await js(`document.querySelector('[data-fav-settings-open]').click()`);
  const TRIGGER = `document.querySelector('button[aria-haspopup="menu"][aria-label^="Favorites are"]')`;
  await until(`!!${TRIGGER}`, 8000);
  await js(`${TRIGGER}.click()`);
  await js(`[...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim() === 'Not on Nostr').click()`);
  await until(`document.querySelectorAll('input[name="fav-withdraw"]').length === 2`, 5000);
  await js(`document.querySelectorAll('input[name="fav-withdraw"]')[1].click()`);
  await js(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Switch').click()`);
  check('"Just stop syncing from now on" is pressed meanwhile', await untilAsync(async () => (await storedMode()) === 'off', 4000), true);
  const asked = calls.filter((c) => c === 'nip44.decrypt').length;
  await pause(12000);
  check('...the signer answers, and the setting is still "Not on Nostr"', await storedMode(), 'off');
  check('...the settings backup was read too', asked >= 2 || calls.filter((c) => c === 'nip44.decrypt').length >= 2, true);
  check('...nothing goes out', published.length, before);
  check('...and the four stay on this device', await cachedFeeds(), 4);
  decryptHoldMs = 0;
}

// ---------------------------------------------------------------------------
if (runs(16)) {
  console.log('\n--- 16. "move them into my public list" moves what it counted ---');
  const guids = (tags) => tags.filter((x) => x[0] === 'i').map((x) => x[1].slice('podcast:guid:'.length)).sort();
  const FOUR = FEEDS.slice(0, 4);
  const [FIFTH, OTHERS, SIXTH] = [FEEDS[4], uuid(8), uuid(9)];
  const B = (re) => `[...document.querySelectorAll('[role="dialog"] button')].find((b) => ${re}.test(b.textContent.trim()))`;
  const list = (mode, priv, at, pub = []) => seed({ tags: [['alt', LIST_ALT], ['visibility', mode], ...pub.map((f) => ['i', `podcast:guid:${f}`])], privateTags: privateList(priv), createdAt: at });
  const TITLED = JSON.stringify(JSON.stringify({ [FIFTH]: { id: 0, podcastGuid: FIFTH, title: 'The Fifth', addedAt: 1 } }));
  const fresh = async (extra) => {
    await send('Page.navigate', { url: APP }); await pause(1000);
    await js(bootstrap(extra));
  };
  /** The ♡ of a public show: the nearest one to its title. */
  const FIFTH_HEART = `[...document.querySelectorAll('[aria-label^="Unfavorite"]')].map((h) => {
    let [n, up] = [h, 0]; while (n && !n.textContent.includes('The Fifth')) { n = n.parentElement; up += 1; }
    return [up, h]; }).sort((a, b) => a[0] - b[0])[0]?.[1]`;
  /** Open the window, look, and stop at the confirmation. */
  const look = async (n) => {
    await until(`!!document.querySelector('[data-fav-settings-open]')`, 20000);
    await js(`document.querySelector('[data-fav-settings-open]').click()`);
    await until(`!!(${B('/check private favorites/')})`, 15000);
    await js(`${B('/check private favorites/')}?.click()`);
    // Enabled, not only there: it is disabled until the titles are in, and a press on it then does nothing.
    await until(`${B('/^move them into my public list$/')}?.disabled === false`, 20000);
    await js(`${B('/^move them into my public list$/')}?.click()`);
    check(`the confirmation says ${n}`, await until(`/publish ${n}\\s+favorites as public tags/.test(document.body.innerText)`, 5000), true);
  };

  // Five opened from a private list. Another writer states it public, and one of
  // the five is on neither half: the notice promises that it is not put there.
  await fresh();
  list('private', FEEDS, now() - 900);
  await send('Page.navigate', { url: `${APP}/favorites` });
  check('the device claims five, privately', await untilAsync(async () => (await privateClaims()) === 5, 20000), true);
  await pause(3000);
  list('public', FOUR, now() - 890);
  await send('Page.navigate', { url: `${APP}/favorites` });
  check('the notice asks about one', await untilAsync(async () => /\b1 private favorite\b/.test((await notice()) ?? ''), 25000), true);
  let before = published.length;
  await look(4);
  await js(`${B('/^move$/')}.click()`);
  check('"move": the window names the one it did not count',
    await until(`[...document.querySelectorAll('[role="dialog"] [role="alert"]')].some((e) => /also holds a private favorite that is not in this\\s+list/.test(e.textContent))`, 15000), true);
  await pause(3000);
  check('...nothing went out', published.length, before);
  check('...the notice still asks about one', /\b1 private favorite\b/.test((await notice()) ?? ''), true);
  check('...and all five are here', await cachedFeeds(), 5);
  await send('Page.navigate', { url: `${APP}/favorites` });
  check('...after a reload too', await untilAsync(async () => /\b1 private favorite\b/.test((await notice()) ?? ''), 25000), true);
  await pause(3000);
  check('...and the fifth is in no tag', published.slice(before).flatMap((e) => guids(e.tags)).includes(FIFTH), false);

  // Another app encrypts one more between the look and the press.
  await fresh();
  list('public', FOUR, now() - 600);
  await send('Page.navigate', { url: `${APP}/favorites` });
  await pause(6000);
  before = published.length;
  await look(4);
  list('public', [...FOUR, OTHERS], now() - 590);
  await js(`${B('/^move$/')}.click()`);
  check('one more is encrypted meanwhile: the move goes out', await untilAsync(async () => published.length > before, 15000), true);
  check('...with the four it counted', guids(latest().tags), FOUR);
  check('...the other one stays encrypted', guids(privateTagsOf(latest())), [OTHERS]);
  check('...and the window says that the half is not empty', await until(`/the encrypted half is not empty/.test(document.body.innerText)`, 8000), true);

  // Two shows use one item guid, one public and one private: they are two
  // favorites, and this device can hold one of them.
  await fresh();
  const pair = (feed) => ['i', `podcast:guid:${feed}`, 'podcast:item:guid:track-1'];
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], pair(uuid(21))], privateTags: [...privateList(FOUR), pair(uuid(22))], createdAt: now() - 500 });
  await send('Page.navigate', { url: `${APP}/favorites` });
  await pause(6000);
  before = published.length;
  await look(6);
  await js(`${B('/^move$/')}.click()`);
  check('one item guid in two shows: the move goes out', await untilAsync(async () => published.length > before, 15000), true);
  const pairs = (tags) => tags.filter((x) => x[2]).map((x) => x[1]);
  check('...the public one is still a tag, the private one is still encrypted', [pairs(latest().tags), pairs(privateTagsOf(latest()))], [[`podcast:guid:${uuid(21)}`], [`podcast:guid:${uuid(22)}`]]);
  check('...and the window says that the half is not empty', await until(`/the encrypted half is not empty/.test(document.body.innerText)`, 8000), true);

  // An old row of an episode that names no show; the encrypted half names it. The
  // half does not open at the load, so the load does not repaint the row.
  const SHOW = uuid(23);
  const ROWS = JSON.stringify(JSON.stringify(Object.fromEntries(FOUR.map((f) => [f, { id: 0, podcastGuid: f, addedAt: 1 }]))));
  decryptFails = true;
  await fresh(`localStorage.setItem('bmb:favepisodes:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify({ 'track-9': { itemGuid: 'track-9', addedAt: 1 } }))});
    localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${ROWS});
    localStorage.setItem('bmb:favbaseline:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify({ feeds: [], items: [], privateFeeds: FOUR.map((f) => `podcast:guid:${f}`), privateItems: [`podcast:guid:${SHOW}|podcast:item:guid:track-9`] }))});`);
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], privateTags: [...privateList(FOUR), ['i', `podcast:guid:${SHOW}`, 'podcast:item:guid:track-9']], createdAt: now() - 450 });
  before = published.length;
  await send('Page.navigate', { url: `${APP}/favorites` });
  await pause(6000);
  check('an old row names no show: the load publishes nothing', published.length, before);
  decryptFails = false;
  await look(5);
  await js(`${B('/^move$/')}.click()`);
  check('...the move goes out', await untilAsync(async () => published.length > before, 15000), true);
  check('...and the episode keeps its show', latest().tags.filter((x) => x.includes('podcast:item:guid:track-9')), [['i', `podcast:guid:${SHOW}`, 'podcast:item:guid:track-9']]);
  check('...the encrypted half is empty', latest().content, '');

  // "Not on Nostr" comes after "move", first while the move waits for the signer,
  // then in the queue behind a heart that does, then while the signer holds the
  // encryption of what stays, then the signature. The last time with the choice that stands first:
  // "Also remove my entries".
  const HOLDS = { encrypt: 'nip44.encrypt', sign: 'signEvent' };
  for (const how of ['decrypt', 'queue', 'encrypt', 'sign', 'remove']) {
    const [queued, keep] = [how === 'queue', how !== 'remove'];
    console.log(`    (${how})`);
    await fresh(`localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${TITLED});`);
    list('public', FOUR, now() - (queued ? 300 : 400), [FIFTH, SIXTH]);
    await send('Page.navigate', { url: `${APP}/favorites` });
    await pause(6000);
    await look(6);
    before = published.length;
    calls.length = 0;
    if (queued) {
      signHoldMs = 9000;
      await js(`${FIFTH_HEART}.click()`);
      check('a heart waits for the signer', await untilAsync(async () => calls.includes('signEvent'), 15000), true);
    } else {
      list('public', how === 'encrypt' ? [...FOUR, uuid(10)] : FOUR, now() - 390, [FIFTH, SIXTH, OTHERS]);
      if (how === 'encrypt') encryptHoldMs = 9000; else if (how === 'sign') signHoldMs = 9000; else decryptHoldMs = 9000;
    }
    await js(`${B('/^move$/')}.click()`);
    if (!queued) check('the move waits for the signer', await untilAsync(async () => calls.includes(HOLDS[how] ?? 'nip44.decrypt'), 15000), true);
    const TRIGGER = `document.querySelector('button[aria-haspopup="menu"][aria-label^="Favorites are"]')`;
    await js(`${TRIGGER}.click()`);
    await js(`[...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim() === 'Not on Nostr').click()`);
    await until(`document.querySelectorAll('input[name="fav-withdraw"]').length === 2`, 5000);
    if (keep) await js(`document.querySelectorAll('input[name="fav-withdraw"]')[1].click()`);
    await js(`${B('/^Switch$/')}.click()`);
    if (keep) check('..."Not on Nostr" is the later answer', await untilAsync(async () => (await storedMode()) === 'off', 4000), true);
    else check('..."Also remove my entries" is the later answer', await until(`!!document.querySelector('input[name="fav-withdraw"]')`, 1000), true);
    check('...given before the signer answered', published.length, before);
    [decryptHoldMs, signHoldMs, encryptHoldMs] = [0, 0, 0];
    check('...the window says that nothing was merged', await until(`/The merge was not published/.test(document.body.innerText)`, 20000), true);
    if (!keep) check('...the entries come off, and the setting follows', await untilAsync(async () => (await storedMode()) === 'off', 15000), true);
    await pause(3000);
    if (!keep) check('...in one update', [published.length - before, guids(latest().tags)], [1, [OTHERS]]);
    check('...none of the four is in a tag', published.slice(before).flatMap((e) => guids(e.tags)).filter((g) => FOUR.includes(g)), []);
    check('...and the setting is still "Not on Nostr"', await storedMode(), 'off');
  }
}

// ---------------------------------------------------------------------------
if (runs(17)) {
  console.log('\n--- 17. Another tab answered, or the user left, while this tab still holds the list ---');
  const guids = (tags) => tags.filter((x) => x[0] === 'i').map((x) => x[1].slice('podcast:guid:'.length)).sort();
  const OTHER = uuid(8);
  const HEART = `document.querySelector('main [aria-label^="Unfavorite"]')`;
  const B = (re) => `[...document.querySelectorAll('[role="dialog"] button')].find((b) => ${re}.test(b.textContent.trim()))`;
  const opened = async (at) => {
    // Off the app first: its page sends the setting of the step before to the relay half a second
    // after it starts, and on a busy machine that landed after `bootstrap` had cleared it.
    await send('Page.navigate', { url: `${APP}/llms.txt` }); await wait(300);
    await js(bootstrap());
    seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList(FEEDS), createdAt: at });
    await send('Page.navigate', { url: `${APP}/favorites` });
    check('this tab opens five private favorites', await untilAsync(async () => (await privateClaims()) === 5, 20000), true);
    await pause(3000);
  };

  // Another app made the list public without them. A second tab of this browser
  // read that, and "remove them here" there took them and their marks off the disk.
  const otherTab = () => js(`(() => { const k = (n) => n + ':' + ${JSON.stringify(npub)};
    localStorage.setItem(k('bmb:fav_privacy'), 'public');
    localStorage.setItem(k('bmb:favorites'), JSON.stringify({ ${JSON.stringify(OTHER)}: { id: 0, podcastGuid: ${JSON.stringify(OTHER)}, addedAt: 1 } }));
    localStorage.setItem(k('bmb:favbaseline'), JSON.stringify({ feeds: ['podcast:guid:${OTHER}'], items: [], privateFeeds: [], privateItems: [] }));
    return 1; })()`);
  const wentPublic = (at) => seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], ['i', `podcast:guid:${OTHER}`]], createdAt: at });
  await opened(now() - 900);
  wentPublic(now() - 800);
  await otherTab();
  let before = published.length;
  await js(`${HEART}.click()`);
  check('a heart in this tab: the notice asks about the other four', await untilAsync(async () => /\b4 private favorites\b/.test((await notice()) ?? ''), 20000), true);
  await pause(2000);
  const tagged = () => published.slice(before).flatMap((e) => guids(e.tags)).filter((g) => FEEDS.includes(g));
  check('...and none of the five is in a tag', tagged(), []);
  // No answer, a reload: the rows are on the disk again, and their marks too.
  await send('Page.navigate', { url: `${APP}/favorites` });
  check('a reload in place of an answer: the question comes back', await untilAsync(async () => /\b4 private favorites\b/.test((await notice()) ?? ''), 20000), true);
  await pause(3000);
  check('...and none of the five is in a tag', tagged(), []);
  check('"remove them here" is offered here too', await press('remove them here'), true);
  check('...it takes the four off this tab', await untilAsync(async () => (await cachedFeeds()) === 1, 15000), true);
  check('...the question is over', await untilAsync(async () => !/private favorite/.test((await notice()) ?? ''), 8000), true);
  check('...and still none of them is in a tag', tagged(), []);

  // The same, in a tab that never read the list: it was opened with "Not on Nostr".
  await opened(now() - 780);
  await js(`localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'off')`);
  await send('Page.navigate', { url: `${APP}/favorites` });
  check('a tab opened with "Not on Nostr" shows the five', await until(`!!${HEART}`, 20000), true);
  await pause(3000);
  wentPublic(now() - 750);
  await otherTab();
  before = published.length;
  await js(`${HEART}.click()`);
  check('...a heart there asks about the other four', await untilAsync(async () => /\b4 private favorites\b/.test((await notice()) ?? ''), 20000), true);
  await pause(2000);
  check('...and none of the five is in a tag', tagged(), []);

  // Another tab emptied the rows on the disk, so the claims cannot be trusted.
  // "Also remove my entries" may then not take off a part and report all of them.
  await opened(now() - 740);
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private'], ['i', `podcast:guid:${OTHER}`]], privateTags: privateList(FEEDS), createdAt: now() - 730 });
  await js(`(() => { const k = (n) => n + ':' + ${JSON.stringify(npub)};
    const b = JSON.parse(localStorage.getItem(k('bmb:favbaseline')));
    localStorage.setItem(k('bmb:favbaseline'), JSON.stringify({ ...b, feeds: ['podcast:guid:${OTHER}'] }));
    localStorage.setItem(k('bmb:favorites'), '{}');
    return 1; })()`);
  before = published.length;
  check('no rows on the disk: "Not on Nostr" is confirmed', await switchMode('Not on Nostr'), true);
  check('...the dialog says that nothing was removed', await untilAsync(async () => /Could not remove your entries/.test((await js(`[...document.querySelectorAll('[role="dialog"]')].map((d) => d.textContent).join(' ')`)) ?? ''), 15000), true);
  check('...and says what to do', /Reload the page, and try again when your favorites are back/.test(await dialogAlert()), true);
  await shots('removal-no-rows', `document.querySelector('[role="dialog"] [role="alert"]')`);
  check('...the setting is unchanged', await storedMode(), 'private');
  // The answer must not cost the offer: a cycle that records its own empty claims
  // makes the dialog say "nothing to take down", and the next press ends the sync.
  const OFFER = `document.querySelectorAll('input[name="fav-withdraw"]').length`;
  check('...the dialog still offers the removal', await js(OFFER), 2);
  await js(`${B('/^Switch$/')}.click()`);
  await until(`!(${B('/^working…$/')})`, 15000);
  await pause(1500);
  check('a second press there: the same answer', [/Reload the page, and try again when your favorites are back/.test(await dialogAlert()), await js(OFFER), await storedMode()], [true, 2, 'private']);
  check('...and nothing went out', published.length, before);
  await send('Page.navigate', { url: `${APP}/favorites` });
  check('after a reload the five are on this device again', await untilAsync(async () => (await cachedFeeds()) >= 5, 20000), true);
  await pause(3000);
  before = published.length;
  await switchMode('Not on Nostr');
  check('...the same press takes them off Nostr', await untilAsync(async () => (await storedMode()) === 'off' && published.length > before, 20000), true);
  check('...none of the five is left there', [latest().content, guids(latest().tags).filter((g) => FEEDS.includes(g))], ['', []]);
  check('...the public entry counts as another app\'s since the reload, and stays', guids(latest().tags), [OTHER]);
  check('...and they are still on this device', (await cachedFeeds()) >= 5, true);

  // The signer holds the read of a heart's cycle, and the user signs out.
  await opened(now() - 700);
  seed({ tags: [['alt', LIST_ALT], ['visibility', 'private']], privateTags: privateList([...FEEDS, OTHER]), createdAt: now() - 600 });
  before = published.length;
  decryptHoldMs = 8000;
  calls.length = 0;
  await js(`${HEART}.click()`);
  check('a heart waits for the signer', await untilAsync(async () => calls.includes('nip44.decrypt'), 15000), true);
  await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))?.click()`);
  const OUT = `[...document.querySelectorAll('[role="menu"] button')].find((b) => /^sign out$/i.test(b.textContent.trim()))`;
  await until(`!!(${OUT})`, 4000);
  const logged = pageLog.length;
  await js(`${OUT}?.click()`);
  const ANYWAY = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => /^sign out anyway$/i.test(b.textContent.trim()))`;
  check('the app asks first, the change is not saved', await until(`!!(${ANYWAY})`, 4000), true);
  await js(`${ANYWAY}?.click()`);
  check('the user signs out', await untilAsync(async () => (await js(`localStorage.getItem('bmb:npub')`)) === null, 4000), true);
  await pause(9000);
  check('...the signer is asked for nothing more', calls.filter((c) => c !== 'nip44.decrypt'), []);
  check('...nothing goes out', published.length, before);
  check('...and the cycle reports nothing about the guest\'s list', pageLog.slice(logged).filter((l) => /^\[favorites\]/.test(l)), []);
  decryptHoldMs = 0;
}

// ---------------------------------------------------------------------------
// 18 and 19: a public list whose encrypted half ANOTHER APP wrote, seen from the
// pages that have a heart. `/api` is answered here, so the pages need no network.
async function albumPages() {
  const album = (n, title) => ({
    id: 990000 + n, podcastGuid: uuid(n), title, author: 'e2e', url: `https://feeds.e2e.invalid/${n}.xml`, medium: 'music',
  });
  const track = (a, k) => ({
    id: a.id * 10 + k, guid: `e2e-track-${a.id}-${k}`, title: `${a.title} Track ${k}`, podcastGuid: a.podcastGuid, feedId: a.id,
    enclosureUrl: `https://media.e2e.invalid/${a.id}-${k}.mp3`, enclosureType: 'audio/mpeg', duration: 30, datePublished: 1700000000 + k,
  });
  const HELD = album(21, 'Held Album'); // private, from the other app
  const HOME = album(22, 'Home Album'); // on no list; its track 1 is private, from the other app
  const FRESH = album(23, 'Fresh Album'); // on no list
  const SEEN = album(24, 'Seen Album'); // public
  const ALBUMS = [HELD, HOME, FRESH, SEEN];
  const T1 = track(HOME, 1);
  const show = (a) => ['i', `podcast:guid:${a.podcastGuid}`];
  const theirs = [['alt', LIST_ALT], show(HELD), [...show(HOME), `podcast:item:guid:${T1.guid}`]];
  const tagged = (ev, guid) => (ev?.tags ?? []).some((x) => x[0] === 'i' && x.slice(1).some((v) => v.endsWith(`:${guid}`)));

  const answer = (u) => {
    const q = u.searchParams;
    const a = ALBUMS.find((x) => x.podcastGuid === q.get('guid') || String(x.id) === q.get('id') || x.url === q.get('url'));
    if (u.pathname === '/api/feed') return a && { podcast: { ...a, description: '' }, episodes: [track(a, 1), track(a, 2)] };
    if (u.pathname === '/api/by-guid') return a && { podcast: a };
    if (u.pathname === '/api/by-guid/batch') {
      return { podcasts: Object.fromEntries((q.get('guids') ?? '').split(',').map((g) => [g, ALBUMS.find((x) => x.podcastGuid === g) ?? null])) };
    }
    return undefined;
  };
  page.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const body = answer(new URL(m.params.request.url));
    try {
      await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: body ? 200 : 404, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(body ?? { error: 'not found' })).toString('base64') });
    } catch { /* the page navigated away */ }
  });
  await send('Fetch.enable', { patterns: ['feed', 'by-guid', 'episode-by-guid', 'item-value', 'live-shows', 'value-splits', 'art'].map((p) => ({ urlPattern: `*/api/${p}*`, requestStage: 'Request' })) });

  let at = now() - 4000;
  /** The public list on the relay, with `half` as the other app wrote it. Newer on every call.
   *  In the form this app writes: a list without its `medium` or `k` line is published once to add them. */
  const list = (half = theirs) => seed({ tags: [['alt', LIST_ALT], ['visibility', 'public'], ['medium', 'music'], show(SEEN), ['k', 'podcast:guid']], privateTags: half, createdAt: at += 10 });
  /** A browser with no history, and that list. */
  const start = async (extra = '') => {
    decryptFails = false; decryptHoldMs = 0;
    await send('Page.navigate', { url: `${APP}/privacy` }); await wait(800);
    // `sessionStorage` too: an earlier section, with no Podcast Index, can have left the app's breaker open.
    await js(`sessionStorage.clear(); ${bootstrap(extra)}`);
    // The mute list of an earlier section has a private half too, and its notice is no favorites notice.
    for (const [id, e] of events) if (e.kind === 10000) events.delete(id);
    list();
  };
  const open = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"', 15000); };
  const saved = (a) => js(`(JSON.parse(localStorage.getItem('bmb:${a.guid ? 'favepisodes' : 'favorites'}:' + ${JSON.stringify(npub)}) || '{}'))[${JSON.stringify(a.guid ?? a.podcastGuid)}] ?? null`);
  const HEART = `[...document.querySelectorAll('button[aria-pressed]')].find((b) => /^(Un)?favorite (?!track)/i.test(b.getAttribute('aria-label') ?? '') && b.offsetParent !== null)`;
  const MARK = `[...document.querySelectorAll('[data-fav-elsewhere]')].find((e) => e.offsetParent !== null)`;
  /** Open the ⋯ menu `label` of this page, and say what stands where the heart is. */
  const heartIn = async (label) => {
    const DOTS = `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} && b.offsetParent !== null)`;
    if (!await until(`!!(${DOTS})`, 20000)) return 'no menu';
    if (!await js(`!!(${HEART}) || !!(${MARK})`)) await js(`${DOTS}.click()`);
    await until(`!!(${HEART}) || !!(${MARK})`, 5000);
    return js(`(${HEART})?.getAttribute('aria-label') ?? (${MARK} ? 'in favorites, no control' : 'nothing')`);
  };
  const CYCLE = 5500; // the publish debounce, the read, the signer
  const MORE = 'More for this show';
  return { HELD, HOME, FRESH, SEEN, T1, theirs, show, tagged, list, start, open, saved, HEART, MARK, heartIn, CYCLE, MORE,
    page: (a) => `/?podcast=${a.podcastGuid}` };
}
const ELSEWHERE = 'in favorites, no control';

if (runs(18)) {
  console.log('\n--- 18. A private favorite that another app saved stays private, at every heart ---');
  const { HELD, HOME, FRESH, SEEN, T1, theirs, show, tagged, list, start, open, saved, HEART, MARK, heartIn, CYCLE, MORE, page: at } = await albumPages();
  for (const [name, path, label, entry, shot] of [
    ['the album page', at(HELD), MORE, HELD, 'album'],
    ['a track in an album\'s list', at(HOME), `More actions for ${T1.title}`, T1, 'row-menu'],
    ['a track\'s own page', `${at(HOME)}&episode=${encodeURIComponent(T1.guid)}`, 'More actions', T1, 'track'],
  ]) {
    await start();
    const [before, content] = [published.length, latest().content];
    await open(path);
    await untilAsync(async () => (await saved(entry))?.carried === true, 20000);
    const says = await heartIn(label);
    check(`${name}: a favorite, and no control on it`, says, ELSEWHERE);
    if (says === ELSEWHERE) await shots(`elsewhere-${shot}`, MARK);
    // Where there is a control, use it: whatever it does, the entry stays private.
    for (let i = 0; i < 2 && /avorite/.test(says) && says !== ELSEWHERE; i += 1) { await js(`(${HEART})?.click()`); await wait(400); }
    await pause(says === ELSEWHERE ? 1000 : CYCLE);
    check('...no tag names it', published.slice(before).filter((e) => tagged(e, entry.guid ?? entry.podcastGuid)).length, 0);
    check('...the encrypted half is as the other app wrote it', latest().content === content, true);
    check('...and it is still on this device', !!await saved(entry), true);
  }

  // The player has two hearts in its ⋯ menu, each with the name of what it is for.
  await start();
  await open(at(HOME));
  await untilAsync(async () => (await saved(T1))?.carried === true, 20000);
  const ROW = `document.querySelector('li button[data-row-play][aria-label=${JSON.stringify(`Play ${T1.title}`)}]')`;
  await until(`!!${ROW}`, 20000);
  await js(`${ROW}?.click()`);
  await until(`!!document.querySelector('[aria-label^="Open fullscreen player"]')`, 10000);
  await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
  const IN_PLAYER = `document.querySelector('[data-fullscreen-player]')`;
  await until(`(() => { const x = ${IN_PLAYER}?.querySelector('[aria-label="Close fullscreen player"]'); return !!x && getComputedStyle(x).visibility !== 'hidden'; })()`, 10000);
  await js(`${IN_PLAYER}?.querySelector('button[aria-label="More actions for this episode"]')?.click()`);
  const marks = `[...document.querySelectorAll('[data-fav-elsewhere]')].filter((e) => e.offsetParent !== null).map((e) => e.getAttribute('aria-label'))`;
  await until(`${marks}.length > 0`, 5000);
  check('the player: the track has the mark, and the album its heart', [await js(marks), await js(`(${HEART})?.getAttribute('aria-label') ?? null`)],
    [['track in favorites, saved in another app'], 'Favorite album']);
  await shots('elsewhere-player', MARK);

  // Must still work: a new favorite of this device goes out as before.
  await start();
  await open(at(FRESH));
  await untilAsync(async () => (await saved(HELD))?.carried === true, 20000);
  calls.length = 0;
  const content = latest().content;
  check('an album on no list has its heart', await heartIn(MORE), 'Favorite album');
  await js(`(${HEART}).click()`);
  check('...it goes into the public list', await untilAsync(async () => tagged(latest(), FRESH.podcastGuid), 12000), true);
  check('...the encrypted half is carried byte for byte', latest().content === content, true);
  check('...with one signature, and no request to open what this device opened before', calls, ['signEvent']);
  check('...and the heart is still a control', await js(`(${HEART})?.getAttribute('aria-label') ?? null`), 'Unfavorite album');

  // Another app saves an album in private while its page is open here.
  await start();
  await open(at(FRESH));
  await untilAsync(async () => (await saved(HELD))?.carried === true, 20000);
  check('a page that opened earlier', await heartIn(MORE), 'Favorite album');
  const before = published.length;
  list([...theirs, show(FRESH)]);
  await js(`(${HEART}).click()`);
  check('...another app saved the album in private since: the heart turns into the mark, with no reload', await until(`!!(${MARK}) && !(${HEART})`, 12000), true);
  await pause(1500);
  check('...nothing went out', published.length, before);

  // Favorites that this browser held before it saw the list (made signed out).
  await start(`localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify({ [HELD.podcastGuid]: { ...HELD, addedAt: 5 }, [FRESH.podcastGuid]: { ...FRESH, addedAt: 6 } }))});`);
  await open('/favorites');
  check('held before the first read: the new one goes out', await untilAsync(async () => tagged(latest(), FRESH.podcastGuid), 20000), true);
  check('...the private one does not', tagged(latest(), HELD.podcastGuid), false);
  check('...it has the mark of another app\'s', (await saved(HELD))?.carried, true);
  check('...and /favorites says so, with no heart', await until(`/saved in another app/i.test(document.querySelector('main')?.innerText ?? '')`, 8000), true);
  check('...the public one of the list is untouched', tagged(latest(), SEEN.podcastGuid), true);
}

// ---------------------------------------------------------------------------
if (runs(19)) {
  console.log('\n--- 19. The encrypted half does not open: nothing is taken for public ---');
  const { HELD, FRESH, SEEN, tagged, list, start, open, saved, HEART, heartIn, CYCLE, MORE, page: at } = await albumPages();
  const seen = async () => (await notice()) ?? '';
  const WAITS = /1 new favorite is on this device only/;

  // This device opened the half before; the list is newer now, and the signer says no.
  await start();
  await open(at(HELD));
  await untilAsync(async () => (await saved(HELD))?.carried === true, 20000);
  decryptFails = true;
  list();
  let before = published.length;
  await open(at(HELD));
  await pause(CYCLE);
  let says = await heartIn(MORE);
  check('the signer says no: a favorite of another app keeps its mark', says, ELSEWHERE);
  if (says !== ELSEWHERE) await js(`(${HEART})?.click()`);
  await pause(says === ELSEWHERE ? 1000 : CYCLE);
  check('...and no tag names it', published.slice(before).filter((e) => tagged(e, HELD.podcastGuid)).length, 0);

  // A browser that never opened it. The app cannot know what is in there.
  for (const [name, hold] of [['the signer says no', 0], ['the signer does not answer', 25_000]]) {
    await start();
    decryptFails = !hold; decryptHoldMs = hold;
    before = published.length;
    await open(at(HELD));
    await pause(hold ? 13_000 : 3000);
    check(`${name}, on a new browser: the album has a heart`, await heartIn(MORE), 'Favorite album');
    await js(`(${HEART}).click()`);
    await pause(hold ? CYCLE + 11_000 : CYCLE);
    check('...it is a favorite here, and nothing went out', [!!await saved(HELD), published.length], [true, before]);
    if (hold) continue;
    calls.length = 0;
    await open('/favorites');
    check('...the notice says that it waits', await untilAsync(async () => WAITS.test(await seen()), 15000), true);
    console.log(`        notice: ${await seen()}`);
    await pause(CYCLE);
    check('...a page load asks the signer once', calls, ['nip44.decrypt']);
    calls.length = 0;
    check('...unlock is offered', await press('unlock'), true);
    await pause(CYCLE);
    check('...a no there: one request, the notice is back, nothing went out', [calls.length, WAITS.test(await seen()), published.length], [1, true, before]);
    await shots('private-unknown', `document.querySelector('[data-favorites-question]')`);
    decryptFails = false;
    await press('unlock');
    check('...a yes: it is private there, and gets the mark', await untilAsync(async () => (await saved(HELD))?.carried === true, 15000), true);
    await pause(CYCLE);
    check('...the notice is gone, and nothing went out', [await notice(), published.length], [null, before]);
  }

  // The user can answer for the entry that waits, and for no other.
  await start();
  decryptFails = true;
  const content = latest().content;
  await open(at(FRESH));
  await pause(3000);
  await heartIn(MORE);
  await js(`(${HEART}).click()`);
  await pause(CYCLE);
  await open('/favorites');
  check('another album waits the same way', await untilAsync(async () => WAITS.test(await seen()), 15000), true);
  calls.length = 0;
  check('..."add it as public" is offered', await press('add it as public'), true);
  check('...it goes out', await untilAsync(async () => tagged(latest(), FRESH.podcastGuid), 12000), true);
  check('...with one signature and no other request', calls, ['signEvent']);
  check('...the encrypted half is carried byte for byte, and the rest of the list is there', [latest().content === content, tagged(latest(), SEEN.podcastGuid), tagged(latest(), HELD.podcastGuid)], [true, true, false]);
  check('...the notice is gone', await untilAsync(async () => (await notice()) === null, 8000), true);
  decryptFails = false;
}

// ---------------------------------------------------------------------------
if (runs(20)) {
  console.log('\n--- 20. No answer of the user: no request they turned off, and no public tag ---');
  const { HELD, FRESH, SEEN, tagged, start, open, saved, HEART, heartIn, CYCLE, MORE, theirs, show, page: at } = await albumPages();
  const seen = async () => (await notice()) ?? '';
  const WAITS = /1 new favorite is on this device only/;
  const heart = async (a) => { await open(at(a)); await pause(3000); await heartIn(MORE); await js(`(${HEART})?.click()`); await pause(CYCLE); };

  // "Open my private lists by themselves" is off: this browser asks for nothing alone.
  await start(`localStorage.setItem('bmb:list_unlock:' + ${JSON.stringify(npub)}, '0');`);
  calls.length = 0;
  let before = published.length;
  await heart(HELD);
  check('the list may not open by itself: a heart sends no request, and waits', [calls, !!await saved(HELD), published.length], [[], true, before]);
  await open('/favorites');
  check('...the notice says so', await untilAsync(async () => WAITS.test(await seen()), 15000), true);
  await pause(CYCLE);
  check('...and a page load sends no request either', calls, []);
  await press('unlock');
  check('..."unlock" opens it: the entry gets the mark', await untilAsync(async () => (await saved(HELD))?.carried === true, 15000), true);
  await pause(CYCLE);
  check('...with one request, and nothing went out', [calls, published.length], [['nip44.decrypt'], before]);

  // Both halves hold entries, the list states no mode and this browser has none. The
  // favorite was made signed out. The signer says no, then yes.
  await start(`localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify({ [FRESH.podcastGuid]: { ...FRESH, addedAt: 6 } }))});`);
  seed({ tags: [['alt', LIST_ALT], ['medium', 'music'], show(SEEN), ['k', 'podcast:guid']], privateTags: theirs, createdAt: now() - 60 });
  decryptFails = true;
  before = published.length;
  await open('/favorites');
  await pause(3000 + CYCLE);
  check('no mode is known: nothing goes out on the load', [await storedMode(), published.length], [null, before]);
  // Until 2026-12-26 the question opened here by itself.
  check('...and no question opens by itself: a notice says where to choose', [await js(`document.querySelectorAll('[role="dialog"]').length`), /choose one in favorites settings/.test(await seen())], [0, true]);
  decryptFails = false;
  await heart(SEEN);
  check('...nor does a heart send anything', published.length, before);
  check('...it asks "public or private?"', await until(`[...document.querySelectorAll('[role="dialog"]')].some((d) => /public/i.test(d.innerText) && /private/i.test(d.innerText))`, 8000), true);
  check('...and the favorite is still here', !!await saved(FRESH), true);

  // The public half is empty, and this browser holds only what another app keeps private:
  // an album, an artist that the other app wrote as `podcast:publisher:guid:`, and a show
  // that it wrote in capitals.
  const ARTIST = { ...HELD, id: 0, podcastGuid: uuid(25), title: 'Held Artist', medium: 'publisher' };
  const LOUD = { ...HELD, podcastGuid: 'abcdef00-0000-4000-8000-000000000026', title: 'Loud Show' };
  await start(`localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify({ [HELD.podcastGuid]: { ...HELD, addedAt: 5 }, [ARTIST.podcastGuid]: { ...ARTIST, addedAt: 6 }, [LOUD.podcastGuid]: { ...LOUD, addedAt: 7 } }))});`);
  const rows = () => js(`Object.keys(JSON.parse(localStorage.getItem('bmb:favorites:' + ${JSON.stringify(npub)}) || '{}')).length`);
  for (const name of ['with an empty public half', '...and on the next load']) {
    seed({ tags: [['alt', LIST_ALT], ['visibility', 'public']], privateTags: [['alt', LIST_ALT], show(HELD), ['i', `podcast:publisher:guid:${ARTIST.podcastGuid}`], ['i', `podcast:guid:${LOUD.podcastGuid.toUpperCase()}`]], createdAt: now() - 50 });
    before = published.length;
    await open('/favorites');
    await untilAsync(async () => (await saved(HELD))?.carried === true, 15000);
    await pause(CYCLE);
    check(`${name}: each row has the mark, one row for each, with no warning, and nothing went out`,
      [(await saved(HELD))?.carried, (await saved(ARTIST))?.carried, (await saved(LOUD))?.carried, await rows(), await notice(), published.length], [true, true, true, 3, null, before]);
  }
}

// ---------------------------------------------------------------------------
if (runs(21)) {
  console.log('\n--- 21. The bunker comes back late: what waited is settled with no press ---');
  const { HELD, FRESH, tagged, start, open, saved } = await albumPages();
  const bunker = await localBunker({ silent: true });
  const held = { [HELD.podcastGuid]: { ...HELD, addedAt: 5 }, [FRESH.podcastGuid]: { ...FRESH, addedAt: 6 } };
  await start(`localStorage.setItem('e2e:no-ext', '1'); ${bunker.signIn}
    localStorage.setItem('bmb:favorites:' + ${JSON.stringify(npub)}, ${JSON.stringify(JSON.stringify(held))});`);
  const before = published.length;
  await open('/favorites');
  check('the bunker is silent: two new favorites wait', await untilAsync(async () => /2 new favorites are on this device only/.test((await notice()) ?? ''), 60000), true);
  check('...nothing went out', published.length, before);
  bunker.wake();
  check('it answers: the new one goes out', await untilAsync(async () => tagged(latest(), FRESH.podcastGuid), 30000), true);
  check('...the private one does not, and has the mark', [tagged(latest(), HELD.podcastGuid), (await saved(HELD))?.carried], [false, true]);
  check('...the notice is gone', await untilAsync(async () => (await notice()) === null, 8000), true);
  bunker.close();
}

relay.close?.();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
