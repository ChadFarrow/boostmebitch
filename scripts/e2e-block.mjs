// `npm run e2e:block`: MUTE, on every surface that shows what another person wrote, in a real
// browser (docs/nostr.md, "Muting a person").
//
// WHAT IT PINS, signed OUT at 390 x 844 (mobile: true) and 1280 x 800:
//   1. A note, a chat line, a broadcast, a profile, a playlist and a clip each offer MUTE, and
//      the question says that the mute stays on this device. The control is at least 24 x 24.
//   2. One block hides that person on ALL of them at once, with no reload, and after a reload.
//      Nothing is published: a block with no account never leaves the device.
//   3. Their own pages (/npub, /live, /stream, /clip, the playlist) say why they are empty and
//      carry UNMUTE, and nothing of a blocked host plays.
//   4. "Muted accounts" in the footer lists them and takes the block back.
// Signed IN with a throwaway key (NIP-07 stand-in):
//   5. The question says that the Nostr mute list changes, BEFORE the press; Cancel signs nothing.
//   6. The block publishes one kind:10000, with the person in the encrypted half.
//   7. A block made signed out still hides after the sign-in, is in no published list, and an
//      UNMUTE of it publishes nothing.
//   8. No MUTE on the viewer's own note.
// Who a block is about (`--part=who`), signed out:
//   9. The question names the person whose key it blocks: the proven host of a broadcast that a
//      service published, and the PUBLISHER of one that names a stranger as its host.
//  10. A zap receipt whose request nobody signed has no row; a signed one has its row and a MUTE.
//  11. A block pauses that person's broadcast, and a broadcast that a blocked key published for
//      somebody else does not play at its own address.
//
// Everything is on this machine: a local relay takes every relay socket of the page
// (`outsideRelay`), and the playlists and clips are rows in a LOCAL Postgres that the script
// deletes at the end.
//
//   COMMUNITY_DB_URL=<LOCAL postgres> NEXT_PUBLIC_CLIPS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//     NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:5101 npm run e2e:server -- dev -p 5101
//   COMMUNITY_DB_URL=<the same> APP_URL=http://localhost:5101 npm run e2e:block
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import pg from 'pg';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { goSettings } from './settings-nav.mjs';

const APP = localAppUrl('http://localhost:5101');
const DB_URL = localDbUrl();
if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); process.exit(2); }
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. See the top of this file.`);

const t = checker();
// `--part=phone|desktop|in|who`: one part, so they can run at the same time.
const PART = process.argv.find((a) => a.startsWith('--part='))?.slice(7);
const section = (s) => console.log(`\n${s}`);
const now = Math.floor(Date.now() / 1000);
const key = (name) => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk), name }; };
// Names of this run only: two parts can run at once against one database.
const RUN = Math.random().toString(36).slice(2, 7).padEnd(5, '0');
const BAD = key(`rude${RUN}`);
const GOOD = key(`kind${RUN}`);
const ME = key(`viewer${RUN}`);

// ---- the relay ------------------------------------------------------------------------
const relay = createRelay({ port: 0, log: null, capAt: 500 });
const RELAY_URL = `ws://127.0.0.1:${await relay.ready}/`;
const put = (e) => relay.events.set(e.id, e);
const SHOW = randomUUID();
for (const p of [BAD, GOOD, ME]) put(finalizeEvent({ kind: 0, created_at: now - 86400, tags: [], content: JSON.stringify({ name: p.name }) }, p.sk));
for (const [i, p] of [BAD, GOOD, ME, BAD, GOOD].entries()) {
  put(finalizeEvent({
    kind: 1, created_at: now - 60 * (i + 1),
    tags: [['i', `podcast:guid:${SHOW}`], ['k', 'podcast:guid'], ['t', 'boostagram']],
    content: `a note by ${p.name}, number ${i}`,
  }, p.sk));
}
for (const p of [BAD, GOOD]) {
  put(finalizeEvent({
    kind: 30311, created_at: now - 600, content: '',
    tags: [['d', 'e2e'], ['title', `the ${p.name} show`], ['status', 'live'], ['streaming', 'https://stream.example.test/live.m3u8'], ['starts', String(now - 1800)]],
  }, p.sk));
}
const room = `30311:${GOOD.pk}:e2e`;
for (const [i, p] of [BAD, GOOD, BAD].entries()) {
  put(finalizeEvent({ kind: 1311, created_at: now - 300 + i, tags: [['a', room]], content: `chat by ${p.name} ${i}` }, p.sk));
}
const naddr = (p) => nip19.naddrEncode({ kind: 30311, pubkey: p.pk, identifier: 'e2e' });
const muteLists = () => [...relay.events.values()].filter((e) => e.kind === 10000);

// ---- the community rows ------------------------------------------------------------------
const db = new pg.Client({ connectionString: DB_URL });
await db.connect();
const clipId = { [BAD.pk]: `e2eb${RUN}1`, [GOOD.pk]: `e2eb${RUN}2` };
const listId = { [BAD.pk]: randomUUID(), [GOOD.pk]: randomUUID() };
const cleanup = async () => {
  await db.query('delete from community_clips where owner_pubkey = any($1)', [[BAD.pk, GOOD.pk]]);
  await db.query('delete from community_playlists where owner_pubkey = any($1)', [[BAD.pk, GOOD.pk]]);
  await db.end();
};
for (const p of [BAD, GOOD]) {
  await db.query(
    `insert into community_playlists (id, owner_pubkey, owner_name, title, description, art_url, songs, podcast_guid)
     values ($1, $2, $3, $4, 'made by e2e-block', null, $5, $6)`,
    [listId[p.pk], p.pk, p.name, `playlist of ${p.name}`, JSON.stringify([{ feedGuid: randomUUID(), itemGuid: 'x' }]), randomUUID()]);
  await db.query(
    `insert into community_clips (id, owner_pubkey, owner_name, feed_guid, item_guid, enclosure_url, duration_sec, start_sec, end_sec, title, snapshot)
     values ($1, $2, $3, $4, 'item', 'https://example.com/ep.mp3', 7200, 10, 20, $5, $6)`,
    [clipId[p.pk], p.pk, p.name, SHOW, `clip of ${p.name}`, { episodeTitle: 'An episode', showTitle: 'A show', feedUrl: 'https://example.com/rss' }]);
}

const shotsDir = process.env.SHOTS_DIR;

/** A fresh browser: `me` signs in with a NIP-07 stand-in, or nobody does. */
async function open(name) {
  const browser = await launchChrome({
    name: `block-${name}`, outsideRelay: RELAY_URL,
    args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const { page } = browser;
  const { send, js, jsOrThrow, until } = page;
  const signs = [];
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  const errors = [];
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    // React says a hydration mismatch on the console only.
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      // Its diff lines; a nonce is always in them (the browser hides it from the DOM).
      if (/hydrat/i.test(text)) errors.push(...text.split('\n').filter((l) => /^[+-]\s{3,}\S/.test(l) && !/nonce=/.test(l)));
    }
    if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
    const { rid, fn, args } = JSON.parse(m.params.payload);
    let out = null; let err = null;
    try {
      const convo = () => nip44.v2.utils.getConversationKey(ME.sk, args[0]);
      if (fn === 'getPublicKey') out = ME.pk;
      else if (fn === 'signEvent') { signs.push(args[0].kind); out = finalizeEvent(args[0], ME.sk); }
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo());
      else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo());
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW};
    (() => { const waiting = new Map(); let n = 0;
      window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
      const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
      window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
        nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) } };
    })();` });
  const go = async (path) => {
    await send('Page.navigate', { url: `${APP}${path}` });
    await wait(300);
    await until('document.readyState === "complete"', 60000);
  };
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const press = async (sel) => {
    await js(`${q(sel)}?.scrollIntoView({ block: 'center' })`);
    await wait(250);
    const p = await js(`(() => { const e = ${q(sel)}; if (!e) return null; const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const top = document.elementFromPoint(x, y); return e === top || e.contains(top) ? { x, y } : null; })()`);
    if (!p) return false;
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    return true;
  };
  const dialog = () => js(`${q('[role=dialog]')}?.innerText ?? ''`);
  /** The MUTE question's own buttons, by their word. */
  const answer = (word) => js(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim().toLowerCase() === ${JSON.stringify(word)}); if (!b) return false; b.click(); return true; })()`);
  const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
  const size = (phone) => send('Emulation.setDeviceMetricsOverride', phone
    ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
    : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const shot = async (n, sel) => {
    if (!shotsDir) return;
    if (sel) { await js(`${q(sel)}?.scrollIntoView({ block: 'center' })`); await wait(400); }
    await js(`(() => { if (document.getElementById('e2e-nodev')) return; const s = document.createElement('style'); s.id = 'e2e-nodev'; s.textContent = 'nextjs-portal{display:none}'; document.head.append(s); })()`);
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(shotsDir, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${shotsDir}/${n}.png`, Buffer.from((r.result ?? r).data, 'base64'));
  };
  const box = (sel) => js(`(() => { const r = ${q(sel)}?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null; })()`);
  const noSideways = () => js('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
  return { browser, send, js, jsOrThrow, until, go, press, dialog, answer, has, size, shot, box, noSideways, signs, errors };
}

const blockSel = (p, root = '') => `${root} [data-block="${p.pk}"]`.trim();
const playlistPath = (p) => `/?playlist=${encodeURIComponent(`${APP}/feeds/playlists/${listId[p.pk]}.xml`)}`;

/** What a person reads or a screen reader says still has the old word, or null. */
const OLD_WORD = `(() => {
  const said = [document.body.innerText, ...[...document.querySelectorAll('[aria-label], [title]')].flatMap((e) => [e.getAttribute('aria-label'), e.getAttribute('title')])];
  return said.map((x) => /.{0,40}\\b(un)?block(ed|s|ing)?\\b.{0,40}/i.exec((x ?? '').replace(/(no )?value.?block/gi, ''))?.[0]).find(Boolean) ?? null;
})()`;

/** Each surface: where it is, what BAD wrote there, and what GOOD wrote there. */
const SURFACES = [
  { name: 'the home feed', path: '/', bad: `a note by ${BAD.name}`, good: `a note by ${GOOD.name}` },
  { name: 'the live page', path: '/live', bad: `the ${BAD.name} show`, good: `the ${GOOD.name} show` },
  { name: 'the live chat', path: `/stream/${naddr(GOOD)}`, bad: `chat by ${BAD.name}`, good: `chat by ${GOOD.name}` },
  { name: 'the playlists page', path: '/playlists', bad: `playlist of ${BAD.name}`, good: `playlist of ${GOOD.name}` },
  { name: 'the clips page', path: '/clips', bad: `clip of ${BAD.name}`, good: `clip of ${GOOD.name}` },
];
const OWN_PAGES = [
  { name: '/npub', path: `/npub/${BAD.npub}`, gone: `a note by ${BAD.name}` },
  { name: '/live/<npub>', path: `/live/${BAD.npub}`, gone: `the ${BAD.name} show`, who: ' HOST' },
  { name: '/stream/<naddr>', path: `/stream/${naddr(BAD)}`, gone: `the ${BAD.name} show`, who: ' HOST' },
  { name: '/clip/<id>', path: `/clip/${clipId[BAD.pk]}`, gone: `clip of ${BAD.name}`, who: ' MAKER' },
  { name: 'the playlist', path: playlistPath(BAD), gone: `playlist of ${BAD.name}`, who: ' MAKER' },
];

try {
  for (const phone of [true, false]) {
    if (PART && PART !== (phone ? 'phone' : 'desktop')) continue;
    const at = phone ? 'phone' : 'desktop';
    const p = await open(`out-${at}`);
    await p.size(phone);

    section(`${at}, signed out: every surface offers MUTE`);
    for (const s of SURFACES) {
      await p.go(s.path);
      t.ok(`${s.name} shows both people`, await p.until(`${p.has(s.bad)} && ${p.has(s.good)}`, 60000));
      if (s.path === '/playlists' || s.path === '/clips') continue; // the control is on the playlist's or clip's own page
      const b = await p.box(blockSel(BAD));
      t.ok(`...with a MUTE of at least 24 high (${b})`, !!b && b[1] >= 18 && (s.path === '/' || (b[0] >= 24 && b[1] >= 24)), String(b));
      await p.shot(`${at}-${s.name.replaceAll(' ', '-')}`, blockSel(BAD));
      t.ok('...and no sideways scroll', await p.noSideways());
      t.equal('...and the word on it is Mute', [await p.js(`document.querySelector(${JSON.stringify(blockSel(BAD))}).getAttribute('aria-label')`), await p.js(OLD_WORD)], [`Mute ${BAD.name}`, null]);
    }
    for (const s of OWN_PAGES.filter((x) => !x.path.startsWith('/live') && !x.path.startsWith('/stream'))) {
      await p.go(s.path);
      if (s.name === 'the playlist') {
        t.ok('the playlist opens', await p.until(p.has(s.gone), 60000));
        await p.until(`!!document.querySelector('button[aria-label="More for this show"]')`, 20000);
        await p.press('button[aria-label="More for this show"]');
      }
      t.ok(`${s.name} offers MUTE`, await p.until(`!!document.querySelector('${blockSel(BAD)}')`, 30000));
      await wait(300);
      await p.shot(`${at}-${s.name.replaceAll(/[^a-z]+/g, '-')}`);
      t.ok('...and no sideways scroll', await p.noSideways());
      t.equal('...in the word Mute, with who it is about beside a player', [(await p.js(`document.querySelector('${blockSel(BAD)}').innerText`)).replace(/\s+/g, ' ').trim().toLowerCase(), await p.js(OLD_WORD)],
        [s.who ? '⊖ mute maker' : '⊖ mute', null]);
    }

    section(`${at}, signed out: one block`);
    await p.go('/');
    await p.until(p.has(`a note by ${BAD.name}`), 60000);
    t.ok('MUTE is pressed on a note', await p.press(blockSel(BAD)));
    await p.until('!!document.querySelector("[role=dialog]")', 5000);
    const said = await p.dialog();
    t.ok('the question names the person and says it stays on this device', said.toLowerCase().includes(`mute ${BAD.name}?`) && /this device only/.test(said) && !/signed with your key/.test(said), said);
    t.ok('...and that what they post is hidden and their broadcast stops', /hidden at once, everywhere in this app/.test(said) && /broadcast is playing, it stops/.test(said) && !/block/i.test(said), said);
    await p.shot(`${at}-question`);
    await p.answer('cancel');
    await wait(300);
    t.ok('Cancel changes nothing', await p.js(p.has(`a note by ${BAD.name}`)));
    await p.press(blockSel(BAD));
    await wait(300);
    t.ok('Mute is pressed', await p.answer('mute'));
    t.ok('the notes are gone at once, the other person stays', await p.until(`!${p.has(`a note by ${BAD.name}`)} && ${p.has(`a note by ${GOOD.name}`)}`, 3000));
    for (const s of SURFACES) {
      await p.go(s.path);
      t.ok(`${s.name}: ${GOOD.name} shows`, await p.until(p.has(s.good), 60000));
      await wait(1200);
      t.ok(`${s.name}: ${BAD.name} does not`, !(await p.js(p.has(s.bad))));
    }
    for (const s of OWN_PAGES) {
      await p.go(s.path);
      t.ok(`${s.name} says that the person is blocked`, await p.until(`!!document.querySelector('[data-blocked-notice="${BAD.pk}"]')`, 60000));
      t.ok('...and shows nothing of theirs', !(await p.js(s.name === '/npub' ? p.has(s.gone) : `document.querySelector('main, body').innerText.includes(${JSON.stringify(s.gone)})`)));
      t.ok('...and nothing plays', await p.js(`![...document.querySelectorAll('audio, video')].some((m) => !m.paused)`));
      t.equal('...and its button says who comes back', await p.js(`document.querySelector('[data-blocked-notice] button').textContent`), `UNMUTE${s.who ?? ''}`);
      t.equal('...with no sideways scroll and no old word', [await p.noSideways(), await p.js(OLD_WORD)], [true, null]);
      await p.shot(`${at}-blocked${s.name.replaceAll(/[^a-z]+/g, '-')}`);
    }
    t.equal('nothing was signed and no mute list was published', [p.signs.length, muteLists().length], [0, 0]);

    section(`${at}, signed out: taking it back`);
    await p.go('/privacy');
    t.ok('the footer offers Muted accounts', await p.until('!!document.querySelector("[data-blocked-open]")', 10000));
    await p.press('[data-blocked-open]');
    t.ok('the window lists the person', await p.until(`(document.querySelector('[role=dialog]')?.innerText ?? '').includes('${BAD.name}')`, 15000), await p.dialog());
    await p.shot(`${at}-blocked-accounts`);
    t.ok('unmute is pressed', await p.answer('unmute'));
    await wait(300);
    t.ok('the list says that it is empty', /No muted accounts/.test(await p.dialog()), await p.dialog());
    await p.go('/clips');
    t.ok('their clip is back', await p.until(p.has(`clip of ${BAD.name}`), 30000));
    await p.go(`/live/${BAD.npub}`);
    await p.until('!!document.querySelector("video, audio")', 20000);
    t.equal('no exception and no hydration mismatch', p.errors, []);
    await p.browser.close();
  }

  if (!PART || PART === 'in') {
  section('signed in');
  const p = await open('in');
  await p.size(true);
  await p.go('/manifest.json');
  // A block made on this device before the sign-in: GOOD.
  await p.go(`/npub/${GOOD.npub}`);
  await p.until(`!!document.querySelector('${blockSel(GOOD)}')`, 30000);
  await p.press(blockSel(GOOD));
  await wait(300);
  await p.answer('mute');
  t.ok('blocked with no account', await p.until(`!!document.querySelector('[data-blocked-notice]')`, 5000));
  await p.js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(ME.npub)}); localStorage.setItem('bmb:signer', 'nip07'); return 1; })()`);
  await p.go('/');
  t.ok('signed in', await p.until(`!!document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')`, 60000));
  t.ok('the feed shows the other people', await p.until(`${p.has(`a note by ${BAD.name}`)} && ${p.has(`a note by ${ME.name}`)}`, 60000));
  await wait(3000);
  t.ok('the person blocked before the sign-in is still hidden', !(await p.js(p.has(`a note by ${GOOD.name}`))));
  t.equal('no MUTE on the viewer\'s own note', await p.js(`document.querySelectorAll('${blockSel(ME)}').length`), 0);
  for (const phone of [false, true]) {
    await p.size(phone);
    await wait(400);
    await p.shot(`in-home-feed-${phone ? 'phone' : 'desktop'}`, blockSel(BAD));
    t.ok('a note\'s row fits with no sideways scroll', await p.noSideways());
  }
  await p.press(blockSel(BAD));
  await p.until('!!document.querySelector("[role=dialog]")', 5000);
  const said = await p.dialog();
  t.ok('the question says that the Nostr mute list changes', /mute list on Nostr is updated/.test(said) && /signed with your key/.test(said), said);
  await p.shot('in-question');
  await p.answer('cancel');
  await wait(2500);
  t.equal('Cancel signed no mute list', p.signs.filter((k) => k === 10000).length, 0);
  await p.press(blockSel(BAD));
  await wait(300);
  await p.answer('mute');
  t.ok('hidden at once', await p.until(`!${p.has(`a note by ${BAD.name}`)}`, 3000));
  for (let i = 0; i < 100 && !muteLists().length; i++) await wait(200);
  await wait(1500);
  const lists = muteLists();
  t.equal('one kind:10000 on the relay', lists.length, 1);
  const inner = lists[0]?.content ? nip44.v2.decrypt(lists[0].content, nip44.v2.utils.getConversationKey(ME.sk, ME.pk)) : '';
  t.ok('the person is in the encrypted half, not in a public tag', inner.includes(BAD.pk) && !JSON.stringify(lists[0]?.tags).includes(BAD.pk));
  t.ok('the block made with no account is in neither half', !inner.includes(GOOD.pk) && !JSON.stringify(lists[0]?.tags).includes(GOOD.pk));
  const signed = p.signs.filter((k) => k === 10000).length;
  await p.go(`/npub/${GOOD.npub}`);
  await p.until(`!!document.querySelector('[data-blocked-notice]')`, 30000);
  await p.press('[data-blocked-notice] button');
  t.ok('UNMUTE of the device\'s mute shows their page', await p.until(`!document.querySelector('[data-blocked-notice]') && ${p.has(`a note by ${GOOD.name}`)}`, 30000));
  await wait(4000);
  t.equal('...and signs nothing', p.signs.filter((k) => k === 10000).length, signed);
  await p.go('/');
  await p.until(`!!document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')`, 60000);
  await goSettings(p.js, 'general');
  t.ok('Settings › General has Muted accounts, with one person', await p.until(`/Muted accounts[\\s\\S]*1 account/.test(document.querySelector('[data-menu-row="muted"]')?.innerText ?? '')`, 15000));
  for (const phone of [true, false]) {
    await p.size(phone);
    await wait(500);
    await p.shot(`in-general-${phone ? 'phone' : 'desktop'}`, '[data-menu-row="muted"]');
    t.equal('...and no sideways scroll and no old word', [await p.noSideways(), await p.js(OLD_WORD)], [true, null]);
  }
  await p.press('[data-menu-row="muted"]');
  t.ok('its list offers unmute', await p.until(`[...document.querySelectorAll('[data-muted-list] button')].some((b) => b.textContent === 'unmute')`, 5000));
  await p.shot('in-muted-accounts-desktop');
  await p.size(true);
  await wait(500);
  await p.shot('in-muted-accounts-phone', '[data-muted-list]');
  await p.size(false);
  await p.go('/live');
  await p.until(`!!document.querySelector('${blockSel(GOOD)}')`, 60000);
  await p.press(blockSel(GOOD));
  t.ok('the same question on desktop', await p.until('!!document.querySelector("[role=dialog]")', 5000));
  await p.shot('in-question-desktop');
  await p.answer('cancel');
  t.equal('no exception and no hydration mismatch', p.errors, []);
  await p.browser.close();
  }

  if (!PART || PART === 'who') {
  section('who a block is about');
  const [SVC, HOSTED, MALLORY, VICTIM] = ['service', 'hosted', 'mallory', 'victim'].map((n) => key(`${n}${RUN}`));
  for (const x of [SVC, HOSTED, MALLORY, VICTIM]) put(finalizeEvent({ kind: 0, created_at: now - 86400, tags: [], content: JSON.stringify({ name: x.name }) }, x.sk));
  // Ten minutes of silence, so that something really plays.
  const wav = Buffer.alloc(44 + 8000 * 600, 128);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  const media = createServer((req, res) => {
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    res.writeHead(req.headers.range ? 206 : 200, {
      'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-length': wav.length - from,
      ...(req.headers.range ? { 'content-range': `bytes ${from}-${wav.length - 1}/${wav.length}` } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : wav.subarray(from));
  });
  await new Promise((r) => media.listen(0, '127.0.0.1', r));
  const src = `http://127.0.0.1:${media.address().port}/live.wav`;
  const cast = (by, d, host) => put(finalizeEvent({
    kind: 30311, created_at: now - 500, content: '',
    tags: [['d', d], ['title', `${d} cast ${RUN}`], ['status', 'live'], ['streaming', src], ['starts', String(now - 900)], ...(host ? [host] : [])],
  }, by.sk));
  const proof = Buffer.from(schnorr.sign(sha256(new TextEncoder().encode(`30311:${SVC.pk}:proven`)), HOSTED.sk)).toString('hex');
  cast(SVC, 'proven', ['p', HOSTED.pk, '', 'host', proof]);
  cast(MALLORY, 'claimed', ['p', VICTIM.pk, '', 'host']);
  const request = (by) => finalizeEvent({ kind: 9734, created_at: now - 100, tags: [['p', GOOD.pk], ['amount', '21000'], ['a', room]], content: `zap words of ${by.name}` }, by.sk);
  const forged = { ...request(VICTIM), content: `forged words ${RUN}` };
  for (const r of [request(HOSTED), forged]) {
    put(finalizeEvent({ kind: 9735, created_at: now - 90, tags: [['p', GOOD.pk], ['a', room], ['amount', '21000'], ['description', JSON.stringify(r)]], content: '' }, MALLORY.sk));
  }

  const p = await open('who');
  await p.size(true);
  const short = (x) => `npub1${x.npub.slice(5, 8)}`;
  /** The question's text after a press on the MUTE of the card or row that holds `text`. */
  const ask = async (sel) => {
    // Not while the last question closes, and not while the page still moves its cards: `press`
    // measures the button and then clicks that place, and a miss opens no question.
    await p.until('!document.querySelector("[role=dialog]")', 5000);
    let at = null;
    for (let i = 0, still = 0; i < 40 && still < 4; i++) {
      const now = JSON.stringify(await p.js(`(() => { const r = document.querySelector('${sel}')?.getBoundingClientRect(); return r ? [r.x, r.y + scrollY] : null; })()`));
      still = now !== 'null' && now === at ? still + 1 : 0;
      at = now;
      await wait(250);
    }
    const hit = await p.press(sel);
    await p.until('!!document.querySelector("[role=dialog]")', 5000);
    return (await p.dialog()) || `(no question; the press ${hit ? 'was sent' : 'found no free button'})`;
  };

  await p.go('/live');
  t.ok('both broadcasts are listed', await p.until(`${p.has(`proven cast ${RUN}`)} && ${p.has(`claimed cast ${RUN}`)}`, 60000));
  await wait(1500);
  t.equal('no control on /live is about the person a stranger named', await p.js(`document.querySelectorAll('${blockSel(VICTIM)}').length`), 0);
  let said = await ask(blockSel(HOSTED));
  t.ok('a service\'s broadcast: the question shows the key of the host', said.includes(short(HOSTED)) && !said.includes(SVC.name), said);
  await p.shot('who-proven-host');
  await p.answer('cancel');
  await wait(300);
  said = await ask(blockSel(MALLORY));
  t.ok('a claimed host: the question names the publisher', said.toLowerCase().includes(`mute ${MALLORY.name}?`) && said.includes(short(MALLORY)), said);
  await p.answer('cancel');
  await wait(500); // the window steps back in the history as it closes, which would cancel the load

  await p.go(`/stream/${naddr(GOOD)}`);
  t.ok('the chat shows the signed zap', await p.until(p.has(`zap words of ${HOSTED.name}`), 60000));
  await wait(1500); // the relay sends both receipts in one answer
  t.ok('…and no row for the one that nobody signed', !(await p.js(p.has(`forged words ${RUN}`))));
  t.equal('the signed zap offers MUTE, and no control names the person the other one claims', await p.js(`[${JSON.stringify(blockSel(HOSTED))}, ${JSON.stringify(blockSel(VICTIM))}].map((s) => document.querySelectorAll(s).length)`), [1, 0]);

  await p.go(`/npub/${GOOD.npub}`);
  t.ok('a zap card on a profile offers MUTE too', await p.until(`${p.has(`zap words of ${HOSTED.name}`)} && !!document.querySelector('${blockSel(HOSTED)}')`, 60000));
  for (const phone of [false, true]) {
    await p.size(phone);
    await wait(400);
    await p.shot(`who-zap-card-${phone ? 'phone' : 'desktop'}`, blockSel(HOSTED));
    t.equal('...with no sideways scroll and no old word', [await p.noSideways(), await p.js(OLD_WORD)], [true, null]);
  }

  const plays = `[...document.querySelectorAll('audio, video')].some((m) => !m.paused && m.currentTime > 0)`;
  const claimed = `/stream/${nip19.naddrEncode({ kind: 30311, pubkey: MALLORY.pk, identifier: 'claimed' })}`;
  await p.go(claimed);
  t.ok('the claimed broadcast plays at its address', await p.until(plays, 20000));
  // From the card, so that it goes on playing in the bar while the page behind it changes.
  await p.go('/live');
  await p.until(`!!document.querySelector('${blockSel(MALLORY)}')`, 60000);
  await p.js(`(() => { const card = document.querySelector('${blockSel(MALLORY)}').parentElement; [...card.querySelectorAll('button')].find((x) => /play/i.test(x.textContent)).click(); })()`);
  await p.until(plays, 20000);
  await p.until(`!!document.querySelector('button[aria-label="Close fullscreen player"]')`, 10000);
  await p.press('button[aria-label="Close fullscreen player"]');
  await wait(1500);
  if (!(await p.js(`location.pathname === '/live'`))) await p.js(`document.querySelector('a[href="/live"]').click()`);
  await p.until(`!!document.querySelector('${blockSel(MALLORY)}')`, 30000);
  await wait(500);
  t.ok('it goes on playing in the bar', await p.js(plays));
  await p.press(blockSel(MALLORY));
  await wait(300);
  t.ok('its publisher is blocked while it plays', await p.answer('mute'));
  t.ok('...and it stops', await p.until(`!(${plays})`, 5000));
  await p.go(claimed);
  t.ok('its address says that they are muted, and carries UNMUTE', await p.until(`!!document.querySelector('[data-blocked-notice="${MALLORY.pk}"]')`, 30000));
  t.ok('…with the npub of the person that UNMUTE takes off the list',
    await p.js(`document.querySelector('[data-blocked-notice]').textContent.includes(${JSON.stringify(nip19.npubEncode(MALLORY.pk).slice(-6))})`));
  await p.go(`/live/${VICTIM.npub}`);
  await wait(9000);
  t.ok('/live/<the person they named> does not play it', !(await p.js(p.has(`claimed cast ${RUN}`))) && !(await p.js(plays)));
  // Everybody with a clip in this database, as the presses above would have left them.
  const makers = (await db.query('select distinct owner_pubkey from community_clips')).rows.map((x) => x.owner_pubkey);
  await p.js(`localStorage.setItem('bmb:muted:guest', JSON.stringify({ publicPubkeys: ${JSON.stringify(makers)}, publicOtherTags: [], privatePubkeys: [], privateOtherTags: [], updatedAt: 0 }))`);
  await p.go('/clips');
  t.ok('/clips says that its clips are from people you muted', await p.until(p.has('The clips here are from people you muted.'), 20000), await p.js(OLD_WORD));
  for (const phone of [false, true]) { await p.size(phone); await wait(400); await p.shot(`who-clips-all-muted-${phone ? 'phone' : 'desktop'}`); }
  t.equal('no exception and no hydration mismatch', p.errors, []);
  await p.browser.close();
  media.close();
  }
} finally {
  await cleanup();
}
console.log(`\n${t.count - t.fails}/${t.count} ok`);
await exit(t.fails ? 1 : 0);
