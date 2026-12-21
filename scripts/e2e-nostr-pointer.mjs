// The POINTER form of kind 32333 (PC20-Nostr `pc20-playlists.md`; the switch
// `NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS`): what an account's PUBLISH, SAVE and DELETE of
// an RSS playlist send, and what a reader trusts of a pointer.
//
// Servers (env on the command line, never in .env.local). The feed origin stays the
// DEFAULT https one: a pointer's `r` must be https, and this app reads a feed of its
// own origin from the store, so nothing here fetches a public feed.
//   Both switches (the default run):
//     COMMUNITY_DB_URL=postgres://postgres@127.0.0.1:54339/postgres NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//     NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS=on npm run e2e:server -- dev -p 3141
//     APP_URL=http://localhost:3141 COMMUNITY_DB_URL=<same> npm run e2e:nostrpointer
//   Pointers only (--pointers-only): the same server WITHOUT NEXT_PUBLIC_NOSTR_PLAYLISTS=on.
//   Switch off (--off): the same server WITHOUT NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS=on (and
//     `npm run e2e:nostrmaker -- --both` against it: the full copy, as before this switch).
//   The network read (--network): a server with the pointer switch and NO COMMUNITY_DB_URL,
//     so even a feed of this app's origin is fetched through `safeFetch`:
//     NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS=on npm run e2e:server -- dev -p 3141
//     APP_URL=http://localhost:3141 npm run e2e:nostrpointer -- --network
//
// What it pins:
//   default, at 1280 x 800 and 390 x 844 `mobile: true`:
//     PUBLISH stores the row and sends ONE pointer at d = the row's id: `r` = its https feed,
//     `["i","podcast:guid:<the STORED guid>"]`, the title, the cover, no song tag. A SAVE that
//     changes nothing signs nothing, but over alpha's old full copy it sends the pointer.
//     A SAVE that changes the title sends a later version,
//     also after a version ahead of the clock. The pointer's naddr opens the playlist (the
//     trust route says trusted). A pointer that another key signs for the same feed, and one
//     that claims the GUID from another feed, are not shown. The trust route refuses an http
//     feed, answers a private address as unreadable, and stays out of the page's way; a feed
//     whose redirect goes to plain http is unreadable (the shipping module, `fetch` stubbed,
//     DNS lookups only), and so is any pointer while the store does not answer (a child
//     process on a dead database: the GUID claim fails closed). DELETE
//     sends a tombstone and a kind 5 with ["k","32333"]; then a pointer to the deleted feed
//     (a 410) reads as deleted, with no delete event of its own. No sideways scroll.
//   --pointers-only: no PUBLISH AS choice, the note says PUBLISH tells Nostr apps, PUBLISH
//     sends the pointer, an unchanged SAVE signs nothing, DELETE sends tombstone + kind 5.
//   --off: the trust route answers 404.
//   --network: one live playlist from www.boostmebitch.com's list (GETs only), its feed read
//     through the trust route's own fetch: the maker's key is trusted, a throwaway key and
//     another GUID are refused; a private and a link-local address answer unreadable at once
//     (the guard, not the 8 s timeout); the http-redirect case as in the default run.
//
// NOTHING reaches a public relay: every page WebSocket goes to a relay on this machine,
// the keys are throwaway, and the run fails if the signer signed for any other key.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { BRAND } from '../lib/brand.ts';

// For `hopCases`: it imports the shipping lib/playlist-trust.ts, whose imports are extensionless.
register('./e2e-resolve-hook.mjs', import.meta.url);

/** A feed that passes every check for `key` and `guid`: their npub, their GUID, `musicL`. */
const trustFeed = (key, guid) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>t</title><podcast:guid>${guid}</podcast:guid><podcast:medium>musicL</podcast:medium><podcast:txt purpose="npub">${nip19.npubEncode(key)}</podcast:txt></channel></rss>`;

// The dead database, in a child process (the pool is made once per process): the SHIPPING
// lib/playlist-trust.ts with a store configured that never answers, and `fetch` stubbed
// with a feed that passes every other check. The store claim fails CLOSED, so the verdict
// is `unreadable`, never `trusted` (Chad, 2026-12-17). DNS lookups only, no request.
if (process.argv.includes('--db-down')) {
  const { trustPlaylistPointer } = await import('../lib/playlist-trust.ts');
  const key = getPublicKey(generateSecretKey());
  const guid = crypto.randomUUID();
  globalThis.fetch = async () => new Response(trustFeed(key, guid), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
  const verdict = await trustPlaylistPointer({ pubkey: key, feedUrl: 'https://example.com/feed.xml', feedGuid: guid });
  console.log(`RESULT ${JSON.stringify({ verdict })}`);
  process.exit(0);
}

const ONLY = process.argv.includes('--pointers-only');
const OFF = process.argv.includes('--off');
const NETWORK = process.argv.includes('--network');
const APP = localAppUrl('http://localhost:3141');
if (!NETWORK) localDbUrl();
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);
const KIND = 32333;
const t = checker();
// A fresh client address per run: the routes count per address.
const IP = `10.79.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const trustOf = async (q) => {
  const res = await fetch(`${APP}/api/nostr/playlist-trust?${new URLSearchParams(q)}`, { headers: { 'x-real-ip': IP } });
  return { status: res.status, verdict: (await res.json().catch(() => ({}))).verdict };
};

// A private or link-local feed: the guard refuses it before a socket opens. Without the
// guard both would wait out the 8 s timeout, so the time tells the two apart.
async function guardCases(label) {
  for (const url of ['https://10.1.2.3/feed.xml', 'https://169.254.169.254/latest/feed.xml']) {
    const t0 = Date.now();
    const r = await trustOf({ url, pubkey: 'a'.repeat(64), guid: `g-${Date.now()}` });
    t.ok(`${label}: ${new URL(url).hostname} is unreadable at once (${Date.now() - t0} ms)`, r.verdict === 'unreadable' && Date.now() - t0 < 3000);
  }
}

// A redirect to plain `http`: the trust rule reads no answer that crossed in clear text.
// The SHIPPING lib/playlist-trust.ts with `fetch` stubbed. `safeFetch` still resolves each
// host, so this sends DNS lookups only, no request: https to https is trusted, https to
// http is unreadable.
async function hopCases(label) {
  const { trustPlaylistPointer } = await import('../lib/playlist-trust.ts');
  const key = getPublicKey(generateSecretKey());
  const guid = crypto.randomUUID();
  const feed = trustFeed(key, guid);
  const from = 'https://example.com/feed.xml';
  const real = globalThis.fetch;
  const ask = async (to) => {
    globalThis.fetch = async (url) => String(url) === from
      ? new Response(null, { status: 302, headers: { location: to } })
      : new Response(feed, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    try {
      return await trustPlaylistPointer({ pubkey: key, feedUrl: from, feedGuid: guid });
    } finally {
      globalThis.fetch = real;
    }
  };
  t.equal(`${label}: a redirect to https is followed`, await ask('https://example.org/feed.xml'), 'trusted');
  t.equal(`${label}: a redirect to plain http is unreadable`, await ask('http://example.org/feed.xml'), 'unreadable');
}

/** The `--db-down` child above, judged here. */
async function dbDownCase(label) {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', new URL(import.meta.url).pathname, '--db-down'], {
    env: { ...process.env, COMMUNITY_DB_URL: 'postgres://postgres@127.0.0.1:9/postgres' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  t.equal(`${label}: a store that does not answer makes the pointer unreadable, never trusted`, line ? JSON.parse(line.slice(7)).verdict : r.stderr.slice(0, 200), 'unreadable');
}

if (NETWORK) {
  const list = await fetch('https://www.boostmebitch.com/api/community-playlists', { headers: { 'User-Agent': BRAND.userAgent }, signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => null);
  const pl = (list?.playlists ?? [])[0];
  if (!pl?.feedUrl || !pl?.ownerNpub || !pl?.podcastGuid) { console.error('no live playlist to read'); await exit(2); }
  const owner = nip19.decode(pl.ownerNpub).data;
  const t0 = Date.now();
  t.equal('network: the maker\'s key is trusted', (await trustOf({ url: pl.feedUrl, pubkey: owner, guid: pl.podcastGuid })).verdict, 'trusted');
  console.log(`  (the feed read took ${Date.now() - t0} ms)`);
  t.equal('network: a throwaway key is refused', (await trustOf({ url: pl.feedUrl, pubkey: getPublicKey(generateSecretKey()), guid: pl.podcastGuid })).verdict, 'refused');
  t.equal('network: another GUID is refused', (await trustOf({ url: pl.feedUrl, pubkey: owner, guid: '00000000-0000-4000-8000-000000000000' })).verdict, 'refused');
  await guardCases('network');
  await hopCases('network');
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

if (OFF) {
  const r = await trustOf({ url: 'https://www.boostmebuddy.com/feeds/playlists/x.xml', pubkey: 'a'.repeat(64), guid: 'g' });
  t.equal('off: the trust route answers 404', r.status, 404);
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

// ---- the relay: one, local -----------------------------------------------------------
const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const all = () => [...relay.events.values()];
const ofKind = (k, author) => all().filter((e) => e.kind === k && (!author || e.pubkey === author));
const newestOf = (list) => list.slice().sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))[0] ?? null;
const atD = (d, author) => ofKind(KIND, author).filter((e) => tag(e, 'd') === d);
const tag = (e, n) => e?.tags.find((x) => x[0] === n)?.[1];

// ---- songs: twelve real tracks from the app's own resolver ----------------------------
const SONG_SOURCE = 'https://v4vmusic.com/playlist/334bb12d-1f72-4c0e-88e1-266bd1e2dff9.xml';
const src = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`).then((r) => r.json()).catch(() => ({}));
const real = (src.episodes ?? []).filter((e) => !e.unresolved && e.guid && e.podcastGuid && e.enclosureUrl).slice(0, 12);
if (real.length < 12) { console.error(`only ${real.length} real songs from ${SONG_SOURCE}`); await exit(2); }
const SONGS = real.map((e) => ({ feedGuid: e.podcastGuid, itemGuid: e.guid }));
const LABELS = Object.fromEntries(real.map((e) => [e.guid, { title: e.title, ...(e.feedTitle ? { artist: e.feedTitle } : {}) }]));

// ---- two throwaway keys: the maker, and another key ----------------------------------
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const otherSk = generateSecretKey();
const otherPk = getPublicKey(otherSk);
const signed = []; // every Nostr EVENT kind the page asked the signer to sign (not the 27235 request signature)
const { page } = await launchChrome({ name: `nostrpointer-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') { if (args[0].kind !== 27235) signed.push(args[0].kind); out = finalizeEvent(args[0], sk); }
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const Real = window.WebSocket;
    window.__relayAsked = [];
    function Redirected(url, protocols) {
      const u = String(url);
      const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
      if (!local) window.__relayAsked.push(u);
      const target = local ? u : ${JSON.stringify(LIVE)};
      return protocols === undefined ? new Real(target) : new Real(target, protocols);
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  })();
` });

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
const KEY = `bmb:playlist_draft:${npub}`;
const WHATS_NEW_ID = /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? '';
const boot = (draft) => js(`(() => { localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
  localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); localStorage.setItem('bmb:signer', 'nip07');
  ${draft ? `localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(draft))});` : ''}
  return 1; })()`);
const draftOf = (title) => ({
  draft: { title, description: 'Made by e2e:nostrpointer', ownerName: 'E2E Pointer', artUrl: '', songs: SONGS },
  editingId: null, expectedUpdatedAt: null, labels: LABELS, createdAt: Date.now(),
});
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await wait(400); };
const FORM = `document.querySelector('[data-publish]')`;
const CHOICE = `document.querySelector('[data-testid=publish-as]')`;
const MIRROR = `document.querySelector('[data-testid=nostr-copy]')?.dataset.state`;
const setTitle = (v) => js(`(() => { const el = document.getElementById('pl-title');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const setArt = (v) => js(`(() => { const el = document.getElementById('pl-art');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const press = () => js(`(() => { document.querySelector('[data-publish]').click(); return 1; })()`);
// A real picture: the SAVE route reads the maker's cover link and refuses a dead one.
const ART = 'https://feeds.fountain.fm/a43Ic3kG9KZNwtwOqTWP/files/COVER_ART---DEFAULT---54639a46-e3df-4612-8b81-f18785109ae2.jpg';
const naddrOf = (d, key = pk) => nip19.naddrEncode({ kind: KIND, pubkey: key, identifier: d });
const LINK = `document.querySelector('[data-testid=nostr-playlist-link]')?.innerText ?? ''`;
const ROWS = `document.querySelectorAll('li button[data-row-play]').length`;
const pointerTags = (e) => e.tags.filter((x) => x[0] === 'i');

async function run(label) {
  console.log(`\n--- ${label} ---`);
  await go('/'); await boot(draftOf(`E2E Pointer ${label}`));
  await go('/playlists/make');
  t.ok(`${label}: the form loads`, await waitFor(FORM, 15000));
  if (ONLY) {
    await wait(1200);
    t.ok(`${label}: no PUBLISH AS choice with the Nostr-only switch off`, !(await js(`!!${CHOICE}`)));
  } else {
    t.ok(`${label}: the choice shows`, await waitFor(CHOICE, 15000));
  }
  // "Also send to Nostr" is off until ticked (Chad, 2026-12-20; e2e:nostrconsent pins it).
  // Ticked once here, it stays ticked for this account's every later SAVE in the run.
  t.ok(`${label}: "Also send to Nostr" shows, off`, await waitFor(`document.querySelector('[data-testid=nostr-send] input')?.checked === false`, 5000));
  await js(`(() => { document.querySelector('[data-testid=nostr-send] input').click(); return 1; })()`);
  t.ok(`${label}: ticked, its line says PUBLISH tells Nostr apps`,
    await waitFor(`/PUBLISH and SAVE also tell Nostr apps/.test(document.querySelector('[data-testid=nostr-send]')?.innerText ?? '')`, 5000));
  await js(`(() => { document.querySelector('[data-publish]').scrollIntoView({ block: 'center' }); return 1; })()`);
  await wait(300);
  await shot('pointer-form', label);

  // PUBLISH: the row, and ONE pointer at d = its id.
  const s0 = signed.length;
  await press();
  t.ok(`${label}: PUBLISH stores the row`, await waitFor(`!!document.getElementById('published-heading')`, 30000));
  t.ok(`${label}: and tells Nostr apps`, await waitFor(`${MIRROR} === 'point-sent'`, 30000));
  t.equal(`${label}: one event signed, a kind 32333 (the 27235 of the request aside)`, signed.slice(s0), [KIND]);
  t.ok(`${label}: every page relay socket went to the local relay`, (await js(`window.__relayAsked.length`)) > 0);
  t.ok(`${label}: the published screen fits`, await overflowFree());
  await shot('pointer-published', label);
  const ev = newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'title') === `E2E Pointer ${label}`));
  t.ok(`${label}: the pointer is on the relay`, !!ev);
  const id = tag(ev, 'd');
  const stored = await fetch(`${APP}/api/community-playlists/${id}`, { headers: { 'x-real-ip': IP } }).then((r) => r.json()).catch(() => null);
  t.equal(`${label}: its d is the row`, stored?.playlist?.title, `E2E Pointer ${label}`);
  const feedUrl = tag(ev, 'r');
  t.equal(`${label}: r is the https feed of the row`, feedUrl, `https://www.boostmebuddy.com/feeds/playlists/${id}.xml`);
  t.equal(`${label}: one two-element i with the STORED guid`, pointerTags(ev), [['i', `podcast:guid:${stored?.playlist?.podcastGuid}`]]);
  t.ok(`${label}: a cover`, /^https:\/\/www\.boostmebuddy\.com\//.test(tag(ev, 'image') ?? ''));
  t.equal(`${label}: our client tag`, tag(ev, 'client'), 'BoostMeBitch');
  const guid = stored?.playlist?.podcastGuid;

  // An unchanged SAVE signs nothing.
  await go(`/playlists/make?id=${id}`);
  await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Pointer ${label}`)}`);
  const s1 = signed.length;
  const n1 = atD(id, pk).length;
  await press();
  t.ok(`${label}: an unchanged SAVE saves`, await waitFor(`!!document.getElementById('published-heading')`, 30000));
  await wait(4000);
  t.equal(`${label}: and signs nothing`, signed.length, s1);
  t.equal(`${label}: and sends nothing`, atD(id, pk).length, n1);
  t.ok(`${label}: and shows no Nostr line`, !(await js(`!!document.querySelector('[data-testid=nostr-copy]')`)));

  // The old full copy alpha sent before this switch, and a SAVE with NO change (what its
  // maker does to repair it): the relays do not hold this pointer, so one goes out.
  const oldCopy = finalizeEvent({ kind: KIND, created_at: newestOf(atD(id, pk)).created_at + 1, content: '',
    tags: [['d', id], ['title', `E2E Pointer ${label}`], ['r', feedUrl], ...SONGS.slice(0, 10).map((s) => ['i', `podcast:guid:${s.feedGuid}`, `podcast:item:guid:${s.itemGuid}`]), ['client', 'BoostMeBitch']] }, sk);
  relay.events.set(oldCopy.id, oldCopy);
  await go(`/playlists/make?id=${id}`);
  await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Pointer ${label}`)}`);
  await press();
  t.ok(`${label}: an unchanged SAVE over the old full copy tells Nostr apps`, await waitFor(`${MIRROR} === 'point-sent'`, 30000));
  const fixed = newestOf(atD(id, pk));
  t.ok(`${label}: with a later version`, fixed.created_at > oldCopy.created_at);
  t.equal(`${label}: that is the pointer, with no song`, pointerTags(fixed), [['i', `podcast:guid:${guid}`]]);

  // A version ahead of the clock (the old full copy, from a slow-clock app): the next
  // SAVE replaces it with a later pointer.
  const ahead = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000) + 600, content: '',
    tags: [['d', id], ['title', 'Old full copy'], ['r', feedUrl], ...SONGS.slice(0, 10).map((s) => ['i', `podcast:guid:${s.feedGuid}`, `podcast:item:guid:${s.itemGuid}`]), ['client', 'OtherApp']] }, sk);
  relay.events.set(ahead.id, ahead);
  await go(`/playlists/make?id=${id}`);
  await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Pointer ${label}`)}`);
  t.ok(`${label}: the edit form says SAVE updates its entry on Nostr`,
    await waitFor(`/SAVE updates its entry there/.test(document.querySelector('[data-testid=nostr-entry]')?.innerText ?? '')`, 20000));
  await setTitle(`E2E Pointer ${label} v2`);
  await setArt(ART);
  await press();
  t.ok(`${label}: a changed SAVE tells Nostr apps`, await waitFor(`${MIRROR} === 'point-sent'`, 30000));
  const v2 = newestOf(atD(id, pk));
  t.equal(`${label}: the newest version is the new title`, tag(v2, 'title'), `E2E Pointer ${label} v2`);
  t.equal(`${label}: the maker's own cover link, as the feed has it`, tag(v2, 'image'), ART);
  t.ok(`${label}: later than the version ahead of the clock`, v2.created_at > ahead.created_at);
  t.equal(`${label}: still a pointer`, pointerTags(v2), [['i', `podcast:guid:${guid}`]]);

  // The trust route: what the reader asks.
  t.equal(`${label}: trust: our key`, (await trustOf({ url: feedUrl, pubkey: pk, guid })).verdict, 'trusted');
  t.equal(`${label}: trust: another key`, (await trustOf({ url: feedUrl, pubkey: otherPk, guid })).verdict, 'refused');
  t.equal(`${label}: trust: another GUID`, (await trustOf({ url: feedUrl, pubkey: pk, guid: 'not-the-guid' })).verdict, 'refused');
  t.equal(`${label}: trust: our GUID claimed by another feed`, (await trustOf({ url: 'https://evil.example/f.xml', pubkey: otherPk, guid })).verdict, 'refused');
  t.equal(`${label}: trust: an http feed is a 400`, (await trustOf({ url: feedUrl.replace('https:', 'http:'), pubkey: pk, guid })).status, 400);
  t.equal(`${label}: trust: a loopback feed is never fetched`, (await trustOf({ url: `https://127.0.0.1:${new URL(APP).port}/feeds/x.xml`, pubkey: pk, guid: 'g-1' })).verdict, 'unreadable');
  t.equal(`${label}: trust: a private feed is never fetched`, (await trustOf({ url: 'https://10.1.2.3/feed.xml', pubkey: pk, guid: 'g-2' })).verdict, 'unreadable');
  await guardCases(label);
  await hopCases(label);
  await dbDownCase(label);
  t.equal(`${label}: trust: no row for an own-origin feed is a 404, unreadable`,
    (await trustOf({ url: 'https://www.boostmebuddy.com/feeds/playlists/00000000-0000-4000-8000-000000000000.xml', pubkey: pk, guid: 'g-3' })).verdict, 'unreadable');

  if (!ONLY) {
    // The reader: our pointer opens; another key's pointer to the same feed does not.
    await go(`/?playlist=${naddrOf(id)}`);
    t.ok(`${label}: the pointer's naddr opens the playlist`, await waitFor(`${ROWS} === 12`, 40000));
    t.ok(`${label}: the open playlist fits`, await overflowFree());
    await shot('pointer-open', label);
    const evilD = `evil-${label.replace(/\W/g, '')}`;
    const evil = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000), content: '',
      tags: [['d', evilD], ['title', 'Stolen'], ['r', feedUrl], ['i', `podcast:guid:${guid}`]] }, otherSk);
    relay.events.set(evil.id, evil);
    await go(`/?playlist=${naddrOf(evilD, otherPk)}`);
    t.ok(`${label}: a pointer from another key is not shown`, await waitFor(`/does not match its feed/.test(${LINK})`, 30000));
    t.equal(`${label}: and no row of it plays`, await js(ROWS), 0);
    await shot('pointer-refused', label);
  }

  // DELETE: the row, a tombstone, a kind 5 with k.
  await go(`/playlists/make?id=${id}`);
  await waitFor(`document.getElementById('pl-title')?.value?.startsWith('E2E Pointer')`);
  await js(`(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'DELETE').click(); return 1; })()`);
  await waitFor(`[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'DELETE')`, 5000);
  await js(`(() => { [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'DELETE').click(); return 1; })()`);
  t.ok(`${label}: DELETE tells Nostr apps`, await waitFor(`${MIRROR} === 'delete-sent'`, 30000));
  const tomb = newestOf(atD(id, pk));
  t.ok(`${label}: the newest version is a tombstone`, tomb.tags.some((x) => x[0] === 'deleted' && x[1] === '1') && tag(tomb, 'title') === '');
  t.ok(`${label}: after the version ahead of the clock`, tomb.created_at > v2.created_at);
  t.ok(`${label}: a kind 5 names the address with k 32333`, ofKind(5, pk).some((e) =>
    e.tags.some((x) => x[0] === 'a' && x[1] === `${KIND}:${pk}:${id}`) && e.tags.some((x) => x[0] === 'k' && x[1] === '32333')));
  t.equal(`${label}: trust: the deleted feed is a 410, deleted`, (await trustOf({ url: feedUrl, pubkey: pk, guid })).verdict, 'deleted');

  if (!ONLY) {
    // The 410 rule alone: a pointer at ANOTHER address, to the deleted feed, with no
    // tombstone or kind 5 of its own, reads as deleted.
    const orphanD = `orphan-${label.replace(/\W/g, '')}`;
    const orphan = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000), content: '',
      tags: [['d', orphanD], ['title', 'Orphan'], ['r', feedUrl], ['i', `podcast:guid:${guid}`]] }, sk);
    relay.events.set(orphan.id, orphan);
    await go(`/?playlist=${naddrOf(orphanD)}`);
    t.ok(`${label}: a pointer to a 410 feed reads as deleted`, await waitFor(`/deleted/.test(${LINK})`, 30000));
  }
}

for (const [label, metrics] of [
  ['desktop 1280', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
  ['phone 390', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
]) {
  await send('Emulation.setDeviceMetricsOverride', metrics);
  await run(ONLY ? `${label} pointers only` : label);
}

t.ok('the signer signed for the throwaway key only', ofKind(KIND).concat(ofKind(5)).every((e) => e.pubkey === pk || e.pubkey === otherPk));
relay.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
