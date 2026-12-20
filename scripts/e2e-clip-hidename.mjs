// e2e for "hide my name" on a clip (docs/feeds.md, "Clips"; Chad, 2026-12-17: "Yes hide my
// name"). A Nostr maker can save a clip with no public name: every public read then has no
// name, no profile and no owner key, the server keeps the key so only the owner can change or
// delete the clip, and the owner can switch it back on My clips.
//
// Needs a dev server with the clips switch and a LOCAL Postgres with
// scripts/community-schema.sql applied (it saves clips and deletes them):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres NEXT_PUBLIC_CLIPS=on \
//   npm run dev -- -p 3144
//   APP_URL=http://localhost:3144 npm run e2e:cliphidename
// It refuses a non-local APP_URL (scripts/local-target.mjs). It needs the network for Podcast
// Index (the clip's episode) only.
//
// RUN IT ON A PRODUCTION BUILD (`npm run build && npm start -- -p 3144`, same env). `npm run dev`
// fails the /clip/<id> byte checks on purpose-free noise: React's dev RSC payload carries the
// awaited DB row (owner_pubkey, owner_name in snake case) as debug info. A production build sends
// only the props, which is what a reader gets.
//
// NOTHING REACHES A PUBLIC RELAY: every relay socket the page opens goes to a relay on this
// machine, which records what each page asks. All keys are made here and thrown away.
//
// WHAT IT PINS, ON THE RAW BYTES (not the DOM):
//   1. A clip saved with hideName by key A, and a normal clip by key B, on one episode. In
//      GET /api/clips/<id>, the item, feed, recent and home lists, and the /clip/<id> HTML,
//      A's hex key, A's npub, A's typed name and the word hideName never appear; B's key and
//      name DO (the control: without it a broken test would pass). ?mine=1 signed by A gives
//      A the key, the name and hideName: true.
//   2. A stranger's PUT { hideName } is refused (403). A's full SAVE with no hideName keeps
//      it hidden. A's PUT { hideName: false } shows the name again; true hides it again. A can
//      delete it.
//   3. A stranger's browser on A's /clip/<id> (390 x 844, mobile): no "Clipped by", no ZAP,
//      and no relay frame names A's key. On B's page the frames DO name B (control).
//   4. Signed in as A (fake NIP-07): My clips marks the clip "name hidden"; the switch turns it
//      off and on, and the public read follows.
//   5. The clip sheet: signed in, "Hide my name" is under "Clipped by"; a save with it on is
//      stored hidden. A guest has no such switch.
import { checker, exit, launchChrome, requireApp, wait, MINI_BAR } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const APP = localAppUrl('http://localhost:3144');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

/** Chad and Reed (candr) 017. */
const FEED = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const ITEM = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';
/** Bowl After Bowl 456: the sheet test (as e2e:clips). */
const POD = '2d418249-453a-5714-8abc-5b657570b641';
const EPISODE_GUID = 'https://bowlafterbowl.com/episodes/episode-456/';

const A = generateSecretKey(); const aHex = getPublicKey(A); const aNpub = nip19.npubEncode(aHex);
const B = generateSecretKey(); const bHex = getPublicKey(B);
const S = generateSecretKey();
const A_NAME = `HiddenMaker${randomBytes(3).toString('hex')}`;
const B_NAME = `ShownMaker${randomBytes(3).toString('hex')}`;

const t = checker();
const SHOTS = process.env.SHOTS_DIR;
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let ipn = 0;
async function call(sk, method, path, body) {
  const h = { 'x-real-ip': `10.${IP_RUN}.94.${++ipn}` };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (sk) h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, sk), true, body);
  const res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* HTML */ }
  return { status: res.status, text, json };
}
const draft = (o) => ({
  feedGuid: FEED, itemGuid: ITEM, enclosureUrl: 'https://example.invalid/x.mp3', durationSec: 3600,
  startSec: 60, endSec: 90, visibility: 'public', snapshot: { episodeTitle: 'x', showTitle: 'x' }, ...o,
});
const made = [];
const cleanup = async () => {
  for (const [sk, id] of made) await call(sk, 'DELETE', `/api/clips/${id}`).catch(() => {});
};

// ---- 1. the raw bytes -----------------------------------------------------------------
console.log('--- 1. public reads carry no hidden maker (raw bytes) ---');
const sa = await call(A, 'POST', '/api/clips', { draft: draft({ title: 'E2E hidden name', ownerName: A_NAME, hideName: true }) });
const sb = await call(B, 'POST', '/api/clips', { draft: draft({ title: 'E2E shown name', ownerName: B_NAME }) });
if (sa.status !== 201 || sb.status !== 201) {
  console.error(`could not save: ${sa.status} ${sa.text.slice(0, 200)} / ${sb.status} ${sb.text.slice(0, 200)}`);
  process.exit(2);
}
const ID_A = sa.json.id; const ID_B = sb.json.id;
made.push([A, ID_A], [B, ID_B]);
t.ok('the owner\'s own POST answer keeps the key, the name and hideName', sa.json.clip.ownerPubkey === aHex && sa.json.clip.ownerName === A_NAME && sa.json.clip.hideName === true);

const leaks = (text) => [aHex, aNpub, A_NAME, 'hideName'].filter((s) => text.includes(s));
const reads = [
  ['GET /api/clips/<id>', `/api/clips/${ID_A}`],
  ['the item list', `/api/clips?item=${encodeURIComponent(ITEM)}&fresh=1`],
  ['the feed list', `/api/clips?feed=${encodeURIComponent(FEED)}&fresh=1`],
  ['the recent list', '/api/clips?recent=1'],
  ['the home list', '/api/clips?recent=1&home=1&fresh=1'],
  ['the /clip/<id> HTML', `/clip/${ID_A}`],
];
for (const [name, path] of reads) {
  const r = await call(null, 'GET', path);
  t.equal(`${name}: answers 200 and names no hidden key, npub, name or flag`, { status: r.status, leaks: leaks(r.text) }, { status: 200, leaks: [] });
  if (name.includes('list')) t.ok(`...and still lists the hidden clip`, r.text.includes(ID_A));
  // The control: B's clip is in the lists and on its page, with its key and name.
  if (name.includes('list')) t.ok(`...while B's key and name ARE there (control)`, r.text.includes(bHex) && r.text.includes(B_NAME));
}
const pageB = await call(null, 'GET', `/clip/${ID_B}`);
t.ok('control: B\'s /clip/<id> HTML carries B\'s key and name', pageB.text.includes(bHex) && pageB.text.includes(B_NAME));
const oneB = await call(null, 'GET', `/api/clips/${ID_B}`);
t.ok('control: GET /api/clips/<B> carries B\'s key and name', oneB.json?.clip?.ownerPubkey === bHex && oneB.json?.clip?.ownerName === B_NAME);
const mine = await call(A, 'GET', '/api/clips?mine=1');
const mineA = mine.json?.clips?.find((c) => c.id === ID_A);
t.ok('?mine=1 signed by A: the key, the name and hideName: true', mineA?.ownerPubkey === aHex && mineA?.ownerName === A_NAME && mineA?.hideName === true);

// ---- 2. who can switch it ---------------------------------------------------------------
console.log('--- 2. only the owner switches it ---');
const stranger = await call(S, 'PUT', `/api/clips/${ID_A}`, { hideName: false });
t.equal('a stranger\'s PUT { hideName: false } is refused', stranger.status, 403);
t.equal('...and the clip stays hidden', leaks((await call(null, 'GET', `/api/clips/${ID_A}`)).text), []);
const save = await call(A, 'PUT', `/api/clips/${ID_A}`, { patch: { startSec: 61, endSec: 90, title: 'E2E hidden name 2', visibility: 'public', ownerName: A_NAME } });
t.ok('the owner\'s full SAVE with no hideName answers 200 and keeps it hidden', save.status === 200 && save.json?.clip?.hideName === true);
t.equal('...the public read still names nobody', leaks((await call(null, 'GET', `/api/clips/${ID_A}`)).text), []);
const off = await call(A, 'PUT', `/api/clips/${ID_A}`, { hideName: false });
const shownNow = await call(null, 'GET', `/api/clips/${ID_A}`);
t.ok('the owner\'s PUT { hideName: false }: the public read names A again', off.status === 200 && shownNow.json?.clip?.ownerPubkey === aHex && shownNow.json?.clip?.ownerName === A_NAME);
const on = await call(A, 'PUT', `/api/clips/${ID_A}`, { hideName: true });
t.ok('PUT { hideName: true } hides it again', on.status === 200 && leaks((await call(null, 'GET', `/api/clips/${ID_A}`)).text).length === 0);
const bad = await call(A, 'PUT', `/api/clips/${ID_A}`, { hideName: 'false' });
t.ok('PUT { hideName: "false" } (a string) is refused and changes nothing', bad.status >= 400 && bad.status < 500 && leaks((await call(null, 'GET', `/api/clips/${ID_A}`)).text).length === 0, `${bad.status} ${bad.text.slice(0, 120)}`);

// ---- browsers -----------------------------------------------------------------------------
const frames = [];
const relay = createRelay({ port: 0, log: null, onEvent: () => {} });
const PORT = await relay.ready;
const LIVE = `ws://127.0.0.1:${PORT}`;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };

async function browser(name, signerSk) {
  const signer = signerSk ? { sk: signerSk, pk: getPublicKey(signerSk), convo: nip44.v2.utils.getConversationKey(signerSk, getPublicKey(signerSk)) } : null;
  const { page } = await launchChrome({ name: `${name}-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, autoplay: true, args: ['--disable-gpu'] });
  const exceptions = [];
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    if (m.method === 'Network.webSocketFrameSent') frames.push(String(m.params.response?.payloadData ?? ''));
    if (signer && m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      let out, err = null;
      try {
        if (fn === 'getPublicKey') out = signer.pk;
        else if (fn === 'signEvent') out = finalizeEvent(args[0], signer.sk);
        else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], signer.convo);
        else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], signer.convo);
        else if (fn === 'nip04.encrypt') out = await nip04.encrypt(signer.sk, args[0], args[1]);
        else if (fn === 'nip04.decrypt') out = await nip04.decrypt(signer.sk, args[0], args[1]);
        else err = `no such method ${fn}`;
      } catch (e) { err = String(e?.message ?? e); }
      await page.js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
    }
  });
  await page.send('Page.enable'); await page.send('Runtime.enable'); await page.send('Network.enable');
  if (signer) await page.send('Runtime.addBinding', { name: 'bmbSigner' });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      ${signer ? `
      const waiting = new Map(); let n = 0;
      window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
      const call = (fn, ...args) => new Promise((resolve, reject) => {
        const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
        window.bmbSigner(JSON.stringify({ rid, fn, args }));
      });
      window.nostr = {
        getPublicKey: () => call('getPublicKey'),
        signEvent: (e) => call('signEvent', e),
        nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
        nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
      };` : ''}
      const Real = window.WebSocket;
      function Redirected(url, protocols) {
        const u = String(url);
        const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
        const target = local ? u : ${JSON.stringify(LIVE)};
        return protocols === undefined ? new Real(target) : new Real(target, protocols);
      }
      Redirected.prototype = Real.prototype;
      Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
      window.WebSocket = Redirected;
    })();
  ` });
  await page.send('Emulation.setDeviceMetricsOverride', PHONE);
  const waitFor = async (expr, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await page.js(`!!(${expr})`).catch(() => false)) return true; await wait(250); }
    return false;
  };
  const shot = async (file) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    const r = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/${file}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  };
  /** The phone shot, then the same screen at 1280 x 800, then back to the phone. */
  const shotBoth = async (file) => {
    if (!SHOTS) return;
    await shot(`${file}-phone`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await wait(700);
    await shot(`${file}-desktop`);
    await page.send('Emulation.setDeviceMetricsOverride', PHONE);
    await wait(500);
  };
  const signIn = async () => {
    await page.send('Page.navigate', { url: `${APP}/privacy` });
    await waitFor(`document.readyState === 'complete'`);
    await page.js(`(() => { localStorage.clear();
      localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
      localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(signer.pk))});
      localStorage.setItem('bmb:signer', 'nip07');
      localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(nip19.npubEncode(signer.pk))}, 'public');
      localStorage.setItem('bmb:share_nostr', '0');
      return 1; })()`);
  };
  return { page, exceptions, waitFor, shot, shotBoth, signIn };
}

// ---- 3. a stranger's view ---------------------------------------------------------------
console.log('--- 3. a stranger\'s browser (390, mobile) ---');
{
  const { page, exceptions, waitFor, shotBoth } = await browser('hidename-stranger', null);
  frames.length = 0;
  await page.send('Page.navigate', { url: `${APP}/clip/${ID_A}` });
  t.ok('A\'s hidden clip page opens', await waitFor(`document.querySelector('[data-clip-page] h1')`, 45000));
  await wait(6000);
  const dom = await page.js(`(() => ({ credit: (document.querySelector('[data-clip-credit]')?.innerText ?? '').trim(),
    maker: !!document.querySelector('[data-clip-maker]'), zap: !!document.querySelector('[data-clip-zap]'),
    npubLink: !!document.querySelector('a[href^="/npub/"]'), html: document.documentElement.outerHTML.includes(${JSON.stringify(aHex)}) }))()`);
  t.equal('...no "Clipped by", no ZAP, no npub link, no key in the DOM', dom, { credit: '', maker: false, zap: false, npubLink: false, html: false });
  t.ok('...and no relay frame names A\'s key', !frames.some((f) => f.includes(aHex)), `${frames.length} frames`);
  await page.js(`document.querySelector('nextjs-portal')?.remove(), 1`);
  await shotBoth('hidden-clip-stranger');
  frames.length = 0;
  await page.send('Page.navigate', { url: `${APP}/clip/${ID_B}` });
  await waitFor(`document.querySelector('[data-clip-page] h1')`, 45000);
  await wait(6000);
  t.ok('control: on B\'s page a relay frame DOES ask for B\'s profile', frames.some((f) => f.includes(bHex)), `${frames.length} frames`);
  t.ok('control: B\'s page says "Clipped by" B\'s typed name', (await page.js(`document.querySelector('[data-clip-credit]')?.innerText ?? ''`)).includes(B_NAME));
  t.equal('no page exception (stranger)', exceptions, []);
}

// ---- 4. My clips, signed in as A --------------------------------------------------------
console.log('--- 4. My clips switch (signed in as A) ---');
{
  const { page, exceptions, waitFor, shotBoth, signIn } = await browser('hidename-owner', A);
  await signIn();
  await page.send('Page.navigate', { url: `${APP}/podcasts/clips` });
  const row = `document.querySelector('[data-my-clip="${ID_A}"]')`;
  const box = `${row}?.querySelector('[data-my-clip-hide-name]')`;
  t.ok('My clips lists the clip', await waitFor(row, 45000));
  t.ok('...marked "name hidden", the switch on', await page.js(`!!${row}.querySelector('[data-my-clip-hidden]') && ${box}.checked === true`));
  const r = await page.js(`(() => { const l = ${box}.closest('label').getBoundingClientRect(); return { w: Math.round(l.width), h: Math.round(l.height) }; })()`);
  t.ok('...the switch\'s label is at least 44 high on a phone', r.h >= 44 && r.w >= 24, JSON.stringify(r));
  await page.js(`document.querySelector('nextjs-portal')?.remove(), 1`);
  await page.js(`${row}.scrollIntoView({ block: 'center' }), 1`);
  await wait(400);
  await shotBoth('my-clips-hidden');
  await page.js(`${box}.click(), 1`);
  t.ok('a press turns it off', await waitFor(`${box}?.checked === false && !${row}.querySelector('[data-my-clip-hidden]')`, 15000));
  const after = await call(null, 'GET', `/api/clips/${ID_A}`);
  t.ok('...and the public read names A again', after.json?.clip?.ownerPubkey === aHex && after.json?.clip?.ownerName === A_NAME);
  await page.js(`${box}.click(), 1`);
  t.ok('a second press turns it on again', await waitFor(`${box}?.checked === true`, 15000));
  t.equal('...and the public read names nobody', leaks((await call(null, 'GET', `/api/clips/${ID_A}`)).text), []);

  // ---- 5. the sheet ---------------------------------------------------------------------
  console.log('--- 5. the clip sheet (signed in as A, then a guest) ---');
  const openSheet = async () => {
    await page.send('Page.navigate', { url: `${APP}/?podcast=${POD}&episode=${encodeURIComponent(EPISODE_GUID)}` });
    const playBtn = `[...document.querySelectorAll('button')].find(b => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
    if (!(await waitFor(playBtn, 45000))) return false;
    await page.js(`(${playBtn}).click(), 1`);
    await waitFor(`(() => { const a = document.querySelector('audio'); return a && a.readyState >= 2; })()`, 30000);
    await page.js(`(() => { const a = document.querySelector('audio'); a.currentTime = 300; return 1; })()`);
    await wait(1500);
    await page.js(`(() => { const d = document.querySelector(${JSON.stringify(MINI_BAR)}); d.click(); return 1; })()`);
    const more = `document.querySelector('button[aria-label="More actions for this episode"]')`;
    if (!(await waitFor(more, 10000))) return false;
    await page.js(`${more}.click(), 1`);
    if (!(await waitFor(`document.querySelector('[data-clip-tile]')`, 5000))) return false;
    await page.js(`document.querySelector('[data-clip-tile]').click(), 1`);
    return waitFor(`document.querySelector('[data-clip-sheet]')`, 5000);
  };
  t.ok('signed in, the clip sheet opens', await openSheet());
  const sw = `document.querySelector('[data-clip-sheet] [data-clip-hide-name]')`;
  t.ok('..."Hide my name" is under "Clipped by", off', await page.js(`(() => { const s = ${sw}; const by = document.querySelector('[data-clip-by]');
    return !!s && !!by && s.checked === false && by.getBoundingClientRect().bottom <= s.getBoundingClientRect().top + 1; })()`));
  await page.js(`${sw}.click(), 1`);
  await page.js(`(() => { const i = document.querySelector('[data-clip-title]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'E2E sheet hidden'); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await page.js(`document.querySelector('nextjs-portal')?.remove(), 1`);
  await shotBoth('sheet-hide-name');
  await page.js(`document.querySelector('[data-clip-save]').click(), 1`);
  t.ok('...SAVE with it on saves', await waitFor(`document.querySelector('[data-clip-saved]')`, 30000));
  const savedId = (await page.js(`document.querySelector('[data-clip-url]')?.innerText ?? ''`)).split('/clip/')[1]?.trim();
  if (savedId) made.push([A, savedId]);
  const pub = savedId ? await call(null, 'GET', `/api/clips/${savedId}`) : null;
  t.ok('...and the new clip is hidden in the public read', !!pub && pub.status === 200 && leaks(pub.text).length === 0 && pub.json?.clip?.ownerPubkey === '', savedId);
  const mine2 = await call(A, 'GET', '/api/clips?mine=1');
  t.ok('...stored with hideName: true (A\'s own read)', mine2.json?.clips?.find((c) => c.id === savedId)?.hideName === true);
  t.equal('no page exception (owner)', exceptions, []);

  // A guest: the same sheet has no switch.
  await page.send('Page.navigate', { url: `${APP}/privacy` });
  await waitFor(`document.readyState === 'complete'`);
  await page.js(`(() => { localStorage.clear(); indexedDB.deleteDatabase('bmb-guest'); return 1; })()`);
  t.ok('as a guest, the clip sheet opens', await openSheet());
  t.ok('...with the name field and no "Hide my name"', await page.js(`!!document.querySelector('[data-clip-sheet] [data-clip-name]') && !${sw}`));
}

relay.close();
await cleanup();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
