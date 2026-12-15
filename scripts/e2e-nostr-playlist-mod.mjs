// Nostr-only playlists on /playlists, their moderation, and Buddy's masking
// (docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md, "How /playlists
// and search find them", "Moderation without the database"; docs/feeds.md).
//
// Servers (env on the command line, never in .env.local). The moderator is a
// throwaway key this script derives from a fixed string, so the server can name it:
//   node scripts/e2e-nostr-playlist-mod.mjs --print-moderator      → <hex>
//   NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//   NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST=<hex> npx next dev -p 3127
//   APP_URL=http://localhost:3127 npm run e2e:nostrmod
//   --shipped: the same server WITHOUT NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST.
//   --buddy:  the default server plus NEXT_PUBLIC_BRAND=buddy.
//
// What it pins, at 1280 x 800 and 390 x 844 `mobile: true` (the default run):
//   signed out: Featured holds the featured playlist; Everyone holds the rest
//   minus the hidden one, each address once, and never the Nostr copy of an RSS
//   playlist; the hidden one's link says "hidden on this site"; the find box
//   filters, and a pasted naddr offers OPEN. Signed in as a maker: Yours with
//   EDIT by naddr. As the moderator on /admin › Nostr playlists: BAN MAKER
//   publishes the moderator's list with the `p`, and every playlist of that maker
//   leaves /playlists; UNBAN brings them back; with the relay silent, HIDE says
//   nothing was changed and publishes nothing; a non-moderator sees no controls.
//   --shipped: the shipped moderator (Chad's key) is the only one read: the test
//   moderator's hide and feature count for nothing, so Everyone lists all four and
//   the hidden link opens, and the moderation REQ names Chad's key alone. (The
//   no-moderator state is pinned in check:nostrplaylist section 16.)
//   --buddy: the row and the player mask a rude title; the
//   maker's edit form keeps the raw words.
//
// NOTHING reaches a public relay: every page WebSocket goes to a relay on this
// machine, and every key is throwaway.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const KIND = 30333;
const MOD_KIND = 30078;
const MOD_D = 'boostmebitch:playlist-moderation';
// A throwaway moderator the dev server can name: derived, never a real key.
const modSk = createHash('sha256').update('bmb e2e:nostrmod throwaway moderator').digest();
const modPk = getPublicKey(modSk);
if (process.argv.includes('--print-moderator')) { console.log(modPk); process.exit(0); }

const SHIPPED = process.argv.includes('--shipped');
const CHAD = 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788';
const BUDDY = process.argv.includes('--buddy');
const APP = localAppUrl('http://localhost:3127');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

let mute = false;
const reqKinds = [];
const modAuthors = [];
const relay = createRelay({
  port: 0, log: null,
  reqDelay: () => (mute ? Infinity : 0),
  onReq: (filters) => { for (const f of filters) { reqKinds.push(...(f.kinds ?? [])); if (f.kinds?.includes(MOD_KIND)) modAuthors.push(...(f.authors ?? [])); } },
});
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const all = () => [...relay.events.values()];

// ---- songs and seed playlists -----------------------------------------------------
const SONG_SOURCE = 'https://v4vmusic.com/playlist/334bb12d-1f72-4c0e-88e1-266bd1e2dff9.xml';
const src = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`).then((r) => r.json()).catch(() => ({}));
const real = (src.episodes ?? []).filter((e) => !e.unresolved && e.guid && e.podcastGuid && e.enclosureUrl).slice(0, 12);
if (real.length < 12) { console.error(`only ${real.length} real songs from ${SONG_SOURCE}`); await exit(2); }
const songTags = real.map((e) => ['i', `podcast:guid:${e.podcastGuid}`, `podcast:item:guid:${e.guid}`]);

const skA = generateSecretKey(); const pkA = getPublicKey(skA);
const skB = generateSecretKey(); const pkB = getPublicKey(skB);
const now = Math.floor(Date.now() / 1000);
const put = (e) => { relay.events.set(e.id, e); return e; };
const playlist = (sk, d, title, extra = [], ago = 300) => put(finalizeEvent({
  kind: KIND, created_at: now - ago, content: '',
  tags: [['d', d], ['title', title], ['maker', 'E2E Maker'], ...extra, ...songTags, ['client', 'BoostMeBitch']],
}, sk));
const RUDE = 'E2E shit mix';
playlist(skA, 'a1', BUDDY ? RUDE : 'E2E Mod A1', [], 100);
playlist(skA, 'a2', 'E2E Mod A2', [], 200);
playlist(skB, 'b1', 'E2E Mod B1', [], 300);
playlist(skB, 'b2', 'E2E Mod B2', [], 400);
const COPY_FEED = 'http://localhost:3127/feeds/playlists/c1.xml';
playlist(skA, 'c1', 'E2E Mod Copy', [['r', COPY_FEED]], 50);
const addr = (pk, d) => `${KIND}:${pk}:${d}`;
const naddr = (pk, d) => nip19.naddrEncode({ kind: KIND, pubkey: pk, identifier: d });
const modEvent = (tags, ago) => put(finalizeEvent({ kind: MOD_KIND, created_at: now - ago, content: '', tags: [['d', MOD_D], ...tags] }, modSk));
modEvent([['a', addr(pkA, 'a2')], ['a', addr(pkB, 'b1'), '', 'featured']], 500);
// Buddy's own list hides B2: Buddy reads it, BMB must not.
put(finalizeEvent({ kind: MOD_KIND, created_at: now - 400, content: '', tags: [['d', 'boostmebuddy:playlist-moderation'], ['a', addr(pkB, 'b2')]] }, modSk));
// Maker A follows B (People you follow).
put(finalizeEvent({ kind: 3, created_at: now - 600, content: '', tags: [['p', pkB]] }, skA));
// A list signed by a key that is not a moderator: counts for nothing.
put(finalizeEvent({ kind: MOD_KIND, created_at: now - 10, content: '', tags: [['d', MOD_D], ['p', pkA]] }, generateSecretKey()));

// ---- the browser, with a fake NIP-07 signer whose key the script picks ---------------
let signer = null; // a secret key, or null (signed out)
const { page } = await launchChrome({ name: `nostrmod-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable');
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (!signer) err = 'no signer';
    else if (fn === 'getPublicKey') out = getPublicKey(signer);
    else if (fn === 'signEvent') out = finalizeEvent(args[0], signer);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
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
    if (!localStorage.getItem('bmb:npub')) return;
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  })();
` });

const t = checker();
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const overflowFree = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
const shot = async (name, label) => {
  if (!process.env.SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(process.env.SHOTS, { recursive: true });
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${label.startsWith('phone') ? 'phone' : 'desktop'}.png`, Buffer.from(result.data, 'base64'));
};
const WHATS_NEW_ID = /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? '';
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await wait(400); };
const as = async (sk) => {
  signer = sk;
  await go('/');
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
    localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});
    ${sk ? `localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(getPublicKey(sk)))}); localStorage.setItem('bmb:signer', 'nip07');` : ''}
    return 1; })()`);
};
const titlesIn = (row) => js(`[...document.querySelectorAll('[data-nostr-row=${row}] li')].map((li) => li.innerText.split('\\n').find((l) => l.startsWith('E2E')) ?? '')`);
const SECTION = `document.querySelector('[data-nostr-playlists]')`;
const EVERYONE_DONE = `document.querySelector('[data-nostr-row=everyone]') && !document.querySelector('[data-nostr-row=everyone]').innerText.includes('loading')`;

async function signedOut(label) {
  await as(null);
  await go('/playlists');
  t.ok(`${label}: the Nostr block shows`, await waitFor(SECTION, 30000));
  t.ok(`${label}: Everyone loads`, await waitFor(`${EVERYONE_DONE} && document.querySelectorAll('[data-nostr-row=everyone] li').length > 0`, 40000));
  t.ok(`${label}: Featured holds the featured playlist`, await waitFor(`document.querySelector('[data-nostr-row=featured] li')`, 20000));
  t.equal(`${label}: Featured`, await titlesIn('featured'), ['E2E Mod B1']);
  t.equal(`${label}: Everyone: the rest, minus the hidden one and the copy (BMB ignores Buddy's hide)`, (await titlesIn('everyone')).sort(), ['E2E Mod A1', 'E2E Mod B2']);
  t.ok(`${label}: no Yours row signed out`, !(await js(`!!document.querySelector('[data-nostr-row=yours]')`)));
  t.ok(`${label}: no overflow`, await overflowFree());
  await shot('nostr-playlists', label);

  // The find box filters; a pasted naddr offers OPEN.
  const typeIn = (v) => js(`(() => { const el = document.querySelector('[data-nostr-find]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
    el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await typeIn('b2');
  await wait(300);
  t.equal(`${label}: the find box filters by title`, await titlesIn('everyone'), ['E2E Mod B2']);
  await typeIn(`${APP}/?playlist=${naddr(pkA, 'a1')}`);
  t.ok(`${label}: a pasted link offers OPEN`, await waitFor(`document.querySelector('[data-nostr-open-pasted]')`, 3000));
  await js(`(() => { document.querySelector('[data-nostr-open-pasted]').click(); return 1; })()`);
  t.ok(`${label}: OPEN plays it`, await waitFor(`document.querySelectorAll('li button[data-row-play]').length === 12`, 40000));

  // The hidden one, by its link.
  await go(`/?playlist=${naddr(pkA, 'a2')}`);
  t.ok(`${label}: the hidden playlist's link says so`,
    await waitFor(`document.querySelector('[data-testid=nostr-playlist-link]')?.innerText.includes('hidden on this site')`, 30000));
  await shot('nostr-hidden-link', label);

  // The Nostr copy of an RSS playlist opens through its feed: the row is the authority,
  // so an admin delete or ban that closes the feed closes the copy's link too.
  await go(`/?playlist=${naddr(pkA, 'c1')}`);
  t.ok(`${label}: a copy's link asks for its feed`,
    await waitFor(`performance.getEntriesByType('resource').some((e) => e.name.includes('/api/playlist?url=' + encodeURIComponent(${JSON.stringify(COPY_FEED)})))`, 30000));
  await wait(3000);
  t.equal(`${label}: and never plays the copy's own songs (its feed does not answer here)`, await js(`document.querySelectorAll('li button[data-row-play]').length`), 0);
}

async function maker(label) {
  await as(skA);
  await go('/playlists');
  t.ok(`${label}: Yours loads for the maker`, await waitFor(`document.querySelectorAll('[data-nostr-row=yours] li').length >= 2`, 40000));
  t.equal(`${label}: Yours holds the maker's two, not the copy`, (await titlesIn('yours')).sort(), ['E2E Mod A1', 'E2E Mod A2']);
  t.equal(`${label}: EDIT goes to the edit by naddr`,
    await js(`[...document.querySelectorAll('[data-nostr-row=yours] a[data-edit-playlist]')].map((a) => a.getAttribute('href')).sort()`),
    [`/playlists/make?naddr=${naddr(pkA, 'a1')}`, `/playlists/make?naddr=${naddr(pkA, 'a2')}`].sort());
  t.ok(`${label}: People you follow loads`, await waitFor(`document.querySelectorAll('[data-nostr-row=follows] li').length > 0`, 40000));
  t.equal(`${label}: People you follow holds B2 (B1 is in Featured, shown once)`, await titlesIn('follows'), ['E2E Mod B2']);
  await waitFor(`${EVERYONE_DONE}`, 40000);
  t.equal(`${label}: a playlist shows once: A1 is not in Everyone too`, (await titlesIn('everyone')).includes('E2E Mod A1'), false);
}

async function moderator(label) {
  // A non-moderator first.
  await as(skB);
  await go('/admin#nostr');
  t.ok(`${label}: a non-moderator sees no controls`, await waitFor(`document.querySelector('[data-testid=nostr-not-moderator]')`, 30000));

  await as(modSk);
  await go('/admin#nostr');
  t.ok(`${label}: the moderator's tab lists the playlists`, await waitFor(`document.querySelectorAll('[data-admin-nostr-row]').length >= 4`, 40000));
  t.ok(`${label}: A2 reads HIDDEN, B1 FEATURED`, await js(`document.querySelector('[data-admin-nostr-row=a2]').innerText.includes('HIDDEN')
    && document.querySelector('[data-admin-nostr-row=b1]').innerText.includes('FEATURED')`));
  t.ok(`${label}: no overflow`, await overflowFree());
  await shot('admin-nostr', label);

  // The relay keeps one version per address (it is addressable): the new one replaces it.
  const modList = () => all().filter((e) => e.kind === MOD_KIND && e.pubkey === modPk).sort((a, b) => b.created_at - a.created_at)[0];
  const before = modList();
  await js(`(() => { document.querySelector('[data-admin-nostr-row=b2] [data-act=ban]').click(); return 1; })()`);
  t.ok(`${label}: BAN MAKER shows the ban`, await waitFor(`document.querySelector('[data-admin-nostr-row=b2]')?.innerText.includes('MAKER BANNED')`, 40000));
  const after = modList();
  t.ok(`${label}: a newer version of the moderator's list`, after.id !== before.id && after.created_at > before.created_at);
  t.ok(`${label}: it bans B and keeps the hide and the feature`, after.tags.some((x) => x[0] === 'p' && x[1] === pkB)
    && after.tags.some((x) => x[0] === 'a' && x[1] === addr(pkA, 'a2') && x[3] !== 'featured')
    && after.tags.some((x) => x[0] === 'a' && x[1] === addr(pkB, 'b1') && x[3] === 'featured'));

  await as(null);
  await go('/playlists');
  await waitFor(`${EVERYONE_DONE} && document.querySelectorAll('[data-nostr-row=everyone] li').length > 0`, 40000);
  t.ok(`${label}: Featured settles`, await waitFor(`${SECTION}?.dataset.featured === 'done'`, 40000));
  t.equal(`${label}: after the ban, Everyone holds only A1`, await titlesIn('everyone'), ['E2E Mod A1']);
  t.equal(`${label}: and Featured is gone (its maker is banned)`, await js(`!!document.querySelector('[data-nostr-row=featured]')`), false);
  // People you follow loads before the list, and drops the banned maker once it is read.
  await as(skA);
  await go('/playlists');
  await waitFor(`${EVERYONE_DONE}`, 40000);
  t.ok(`${label}: People you follow drops the banned maker`,
    await waitFor(`document.querySelector('[data-nostr-row=follows]') && ![...document.querySelectorAll('[data-nostr-row=follows] li')].some((li) => li.innerText.includes('E2E Mod B'))`, 40000));

  await as(modSk);
  await go('/admin#nostr');
  await waitFor(`document.querySelector('[data-admin-nostr-row=b2] [data-act=unban]')`, 40000);
  await js(`(() => { document.querySelector('[data-admin-nostr-row=b2] [data-act=unban]').click(); return 1; })()`);
  t.ok(`${label}: UNBAN clears it`, await waitFor(`document.querySelector('[data-admin-nostr-row=b2] [data-act=ban]')`, 40000));

  // A silent relay: HIDE refuses, nothing is published.
  const n0 = modList().id;
  mute = true;
  await js(`(() => { document.querySelector('[data-admin-nostr-row=a1] [data-act=hide]').click(); return 1; })()`);
  t.ok(`${label}: with the relay silent, HIDE changes nothing and says so`,
    await waitFor(`document.querySelector('[data-testid=nostr-admin-note]')?.innerText.includes('Nothing was changed')`, 40000));
  mute = false;
  t.equal(`${label}: nothing was published`, modList().id, n0);

  // No relay reached at all (closed): still nothing changes. Zero reached is not an answer.
  await go('/admin#nostr');
  await waitFor(`document.querySelector('[data-admin-nostr-row=a1] [data-act=hide]')`, 40000);
  relay.kill();
  await js(`(() => { document.querySelector('[data-admin-nostr-row=a1] [data-act=hide]').click(); return 1; })()`);
  t.ok(`${label}: with the relay closed, HIDE changes nothing and says so`,
    await waitFor(`document.querySelector('[data-testid=nostr-admin-note]')?.innerText.includes('Nothing was changed')`, 60000));
  t.ok(`${label}: and A1 is not hidden`, !(await js(`document.querySelector('[data-admin-nostr-row=a1]').innerText.includes('HIDDEN')`)));
}

async function shippedModerator() {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await as(null);
  modAuthors.length = 0;
  await go('/playlists');
  t.ok('shipped: Everyone loads', await waitFor(`${EVERYONE_DONE} && document.querySelectorAll('[data-nostr-row=everyone] li').length > 0`, 40000));
  t.ok('shipped: Featured settles', await waitFor(`${SECTION}?.dataset.featured === 'done'`, 40000));
  t.equal("shipped: the test moderator's hide and feature count for nothing", (await titlesIn('everyone')).sort(), ['E2E Mod A1', 'E2E Mod A2', 'E2E Mod B1', 'E2E Mod B2']);
  t.equal('shipped: the moderation REQ names Chad alone', [...new Set(modAuthors)], [CHAD]);
  await go(`/?playlist=${naddr(pkA, 'a2')}`);
  t.ok('shipped: the test-hidden link opens', await waitFor(`document.querySelectorAll('li button[data-row-play]').length === 12`, 40000));
}

async function buddy() {
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await as(null);
  await go('/playlists');
  t.ok('buddy: Everyone loads', await waitFor(`${EVERYONE_DONE} && document.querySelectorAll('[data-nostr-row=everyone] li').length > 0`, 40000));
  const text = await js(`document.querySelector('[data-nostr-playlists]').innerText`);
  t.ok('buddy: the row masks the rude word', text.includes('E2E **** mix') && !text.includes('shit'));
  t.equal("buddy: Everyone also obeys Buddy's own hide (B2 gone)", (await titlesIn('everyone')).sort(), ['E2E **** mix']);
  await go(`/?playlist=${naddr(pkA, 'a1')}`);
  await waitFor(`document.querySelectorAll('li button[data-row-play]').length === 12`, 40000);
  t.ok('buddy: the player header masks it', !(await js(`document.body.innerText.includes('shit')`)));
  await as(skA);
  await go(`/playlists/make?naddr=${naddr(pkA, 'a1')}`);
  t.ok("buddy: the maker's edit form keeps the raw words", await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(RUDE)}`, 30000));
}

if (SHIPPED) await shippedModerator();
else if (BUDDY) await buddy();
else {
  for (const [label, metrics] of [
    ['desktop 1280', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
    ['phone 390', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    console.log(`\n--- ${label} ---`);
    await signedOut(label);
    await maker(label);
  }
  console.log('\n--- moderator ---');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await moderator('phone 390');
}

try { relay.close(); } catch { /* closed by the moderator run */ }
console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
