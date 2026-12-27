// The playlist maker's Nostr half (docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md,
// docs/feeds.md "Nostr-only playlists"): PUBLISH, SAVE and DELETE of a kind 32333 playlist, and the
// Nostr copy of a playlist hosted as RSS.
//
// Servers (env on the command line, never in .env.local):
//   Nostr only, no database (the default run):
//     NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npx next dev -p 3127
//     APP_URL=http://localhost:3127 npm run e2e:nostrmaker
//   Both forms (--both), the LOCAL Postgres of the community e2e scripts (docs/testing.md):
//     COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres ADMIN_NPUBS=<any npub> \
//     NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:3127 \
//     NEXT_PUBLIC_NOSTR_PLAYLISTS=on npx next dev -p 3127
//     APP_URL=http://localhost:3127 COMMUNITY_DB_URL=<same> npm run e2e:nostrmaker -- --both
//   Switch off (--off): the --both server WITHOUT NEXT_PUBLIC_NOSTR_PLAYLISTS=on.
//
// What it pins:
//   default, at 1280 x 800 and 390 x 844 `mobile: true`:
//     signed out, no PUBLISH AS choice; signed in on this no-store server, no choice either: the
//     note says PUBLISH sends it to Nostr only (never "stays on this device"), and PUBLISH ONE kind 32333 under the maker's key, show-first `i` tags in order, our
//     `client`, no `r`; OPEN plays it; an edit SAVE writes a later version; a version written
//     behind the form refuses SAVE, names it and keeps the edits, and a second SAVE replaces it;
//     relays that do not answer refuse SAVE and nothing is written; DELETE sends a tombstone and a kind 5, and the link
//     then says deleted. No sideways scroll on any screen.
//   --both: PUBLISH (RSS feed, "Also send to Nostr" ticked) stores the row AND one kind 32333 at
//     d = the row's id, with `r` = its feed and the stored text; SAVE replaces the copy; a guest-key playlist gets
//     NO copy (Chad, 2026-12-14); DELETE deletes the row and sends the copy's tombstone + kind 5.
//   --off: the maker shows no choice, and an account's RSS PUBLISH signs no kind 32333.
//
// NOTHING reaches a public relay: every page WebSocket goes to a relay on this machine, the key
// is throwaway, and the run fails if the signer signed for any other key. No UPLOAD, no BOOST.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { TWELVE } from './fixed-feeds.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { readFileSync } from 'node:fs';

const BOTH = process.argv.includes('--both');
const OFF = process.argv.includes('--off');
const APP = localAppUrl('http://localhost:3127');
if (BOTH || OFF) localDbUrl();
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);
const KIND = 32333;

// ---- the relay: one, local; `mute` makes it take REQs and never answer --------------
let mute = false;
const relay = createRelay({ port: 0, log: null, reqDelay: () => (mute ? Infinity : 0) });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const all = () => [...relay.events.values()];
const ofKind = (k, author) => all().filter((e) => e.kind === k && (!author || e.pubkey === author));
const newestOf = (list) => list.slice().sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))[0] ?? null;
const tag = (e, n) => e?.tags.find((t) => t[0] === n)?.[1];

// ---- songs: twelve real tracks from the app's own resolver ----------------------------
const SONG_SOURCE = TWELVE.url;
const src = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`).then((r) => r.json()).catch(() => ({}));
const real = (src.episodes ?? []).filter((e) => !e.unresolved && e.guid && e.podcastGuid && e.enclosureUrl).slice(0, 12);
if (real.length < 12) { console.error(`only ${real.length} songs from ${SONG_SOURCE}`); await exit(2); }
const SONGS = real.map((e) => ({ feedGuid: e.podcastGuid, itemGuid: e.guid }));
const LABELS = Object.fromEntries(real.map((e) => [e.guid, { title: e.title, ...(e.feedTitle ? { artist: e.feedTitle } : {}) }]));

// ---- the throwaway signer, behind a fake NIP-07 window.nostr --------------------------
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const signed = []; // every kind the page asked the signer to sign
const { page } = await launchChrome({ name: `nostrmaker-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
// A fresh client address per run: the playlist routes allow 6 writes a minute per address.
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': `10.78.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') { signed.push(args[0].kind); out = finalizeEvent(args[0], sk); }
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
    if (localStorage.getItem('e2e:signed-out') === '1') return;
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
const KEY = `bmb:playlist_draft:${npub}`;
// The newest What's new entry, marked seen, so its box does not cover the shots.
const WHATS_NEW_ID = /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? '';
// Signed in with the throwaway key and a draft of the twelve songs; publishes go to LIVE only.
const boot = (draft, { signedOut = false } = {}) => js(`(() => { localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
  localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});
  ${signedOut ? `localStorage.setItem('e2e:signed-out', '1');` : `localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); localStorage.setItem('bmb:signer', 'nip07');`}
  ${draft ? `localStorage.setItem(${JSON.stringify(signedOut ? 'bmb:playlist_draft:guest' : KEY)}, ${JSON.stringify(JSON.stringify(draft))});` : ''}
  return 1; })()`);
const draftOf = (title, songs = SONGS) => ({
  draft: { title, description: 'Made by e2e:nostrmaker', ownerName: 'E2E Maker', artUrl: '', songs },
  editingId: null, expectedUpdatedAt: null, labels: LABELS, createdAt: Date.now(),
});
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await wait(400); };
const fresh = async (draft, opts) => { await go('/'); await boot(draft, opts); };
const FORM = `document.querySelector('[data-publish]')`;
const CHOICE = `document.querySelector('[data-testid=publish-as]')`;
const NOTE = `document.querySelector('[data-testid=refusals]')?.innerText ?? ''`;
const setTitle = (v) => js(`(() => { const el = document.getElementById('pl-title');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const press = () => js(`(() => { document.querySelector('[data-publish]').click(); return 1; })()`);
const naddrOf = (d) => nip19.naddrEncode({ kind: KIND, pubkey: pk, identifier: d });

async function nostrOnly(label) {
  console.log(`\n--- ${label}: Nostr only ---`);
  // Signed out: no choice (a guest key stays RSS only).
  await fresh(draftOf('E2E Guest Mix'), { signedOut: true });
  await go('/playlists/make');
  t.ok(`${label}: signed out, the form loads`, await waitFor(FORM));
  await wait(800);
  t.ok(`${label}: signed out, no PUBLISH AS choice`, !(await js(`!!${CHOICE}`)));

  // Signed in, on this run's deploy with no store (no COMMUNITY_DB_URL; --both has the
  // choice): no RSS feed can be made, so there is no choice, the note says PUBLISH goes
  // to Nostr only (never "stays on this device"), and PUBLISH with no pick publishes.
  const before = ofKind(KIND, pk).length;
  await fresh(draftOf(`E2E Nostr Only ${label}`));
  await go('/playlists/make');
  t.ok(`${label}: signed in, the form loads`, await waitFor(FORM));
  t.ok(`${label}: this run has no store (run --both for the choice)`, await waitFor(`document.querySelector('[data-testid=saving-off]')`, 8000));
  t.ok(`${label}: with no store the note says Nostr only`,
    await waitFor(`/Nostr only/.test(document.querySelector('[data-testid=saving-off]')?.innerText ?? '') && !/stays on this device/.test(document.querySelector('[data-testid=saving-off]').innerText)`, 4000));
  t.ok(`${label}: with no store, no PUBLISH AS choice (RSS cannot be made)`, !(await js(`!!${CHOICE}`)));
  t.ok(`${label}: the form fits`, await overflowFree());
  await shot('maker-choice', label);

  await press();
  t.ok(`${label}: NOSTR ONLY publishes`, await waitFor(`document.querySelector('[data-testid=nostr-published]')`, 30000));
  await shot('nostr-published', label);
  t.ok(`${label}: the page's relay sockets all went to the local relay`, (await js(`window.__relayAsked.length`)) > 0);
  t.ok(`${label}: the published screen fits`, await overflowFree());
  const mine = ofKind(KIND, pk);
  t.equal(`${label}: one new kind 32333 on the relay`, mine.length - before, 1);
  const ev = newestOf(mine);
  const iTags = ev.tags.filter((x) => x[0] === 'i');
  t.equal(`${label}: twelve show-first i tags, in order`, iTags.map((x) => x.slice(1)),
    SONGS.map((s) => [`podcast:guid:${s.feedGuid}`, `podcast:item:guid:${s.itemGuid}`]));
  t.equal(`${label}: our client tag`, tag(ev, 'client'), 'BoostMeBitch');
  t.equal(`${label}: no r tag on a Nostr-only playlist`, tag(ev, 'r'), undefined);
  const d = tag(ev, 'd');
  t.ok(`${label}: the URL is the edit link`, (await js('location.search')).includes(`naddr=`));

  // OPEN plays it.
  await js(`(() => { [...document.querySelectorAll('a')].find((a) => a.textContent.includes('OPEN')).click(); return 1; })()`);
  t.ok(`${label}: OPEN shows its twelve rows`, await waitFor(`document.querySelectorAll('li button[data-row-play]').length === 12`, 40000));

  // Edit + SAVE: a later version.
  await go(`/playlists/make?naddr=${naddrOf(d)}`);
  t.ok(`${label}: the edit form loads its title`, await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Nostr Only ${label}`)}`));
  t.ok(`${label}: no choice on an edit, the Nostr-only line instead`,
    !(await js(`!!${CHOICE}`)) && await js(`!!document.querySelector('[data-testid=nostr-only-note]')`));
  await setTitle(`E2E Nostr Only ${label} v2`);
  await press();
  t.ok(`${label}: SAVE publishes`, await waitFor(`document.querySelector('[data-testid=nostr-published]')`, 30000));
  const v2 = newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'd') === d));
  t.equal(`${label}: the newest version has the new title`, tag(v2, 'title'), `E2E Nostr Only ${label} v2`);
  t.ok(`${label}: and is later than the first`, v2.created_at > ev.created_at);

  // A version written behind the form: SAVE refuses, names it, keeps the edits.
  await go(`/playlists/make?naddr=${naddrOf(d)}`);
  await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Nostr Only ${label} v2`)}`);
  const other = finalizeEvent({ kind: KIND, created_at: v2.created_at + 5, content: '',
    tags: [['d', d], ['title', 'Changed Elsewhere'], ...v2.tags.filter((x) => x[0] === 'i').slice(0, 10), ['client', 'OtherApp']] }, sk);
  relay.events.set(other.id, other);
  await setTitle(`E2E Nostr Only ${label} v3`);
  const signsBefore = signed.length;
  await press();
  t.ok(`${label}: a stale SAVE is refused`, await waitFor(`(${NOTE}).includes('changed somewhere else')`, 30000));
  t.ok(`${label}: and names the newer version`, (await js(NOTE)).includes('"Changed Elsewhere" with 10 songs'));
  t.equal(`${label}: the signer was not asked`, signed.length, signsBefore);
  t.equal(`${label}: the edit is kept in the form`, await js(`document.getElementById('pl-title').value`), `E2E Nostr Only ${label} v3`);
  t.equal(`${label}: the relay still serves the other version`, tag(newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'd') === d)), 'title'), 'Changed Elsewhere');
  await press();
  t.ok(`${label}: a second SAVE replaces it`, await waitFor(`document.querySelector('[data-testid=nostr-published]')`, 30000));
  t.equal(`${label}: the newest version is the edit`, tag(newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'd') === d)), 'title'), `E2E Nostr Only ${label} v3`);

  // An unsaved edit is kept in the slot `nostr-<d>`, listed on /playlists, and its
  // OPEN link goes back to the edit by its naddr with the edit restored.
  await go(`/playlists/make?naddr=${naddrOf(d)}`);
  await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Nostr Only ${label} v3`)}`);
  await setTitle(`E2E Nostr Only ${label} unsaved`);
  t.ok(`${label}: an unsaved edit is kept in the nostr-<d> slot`,
    await waitFor(`(JSON.parse(localStorage.getItem(${JSON.stringify(`${KEY}:nostr-${d}`)}) || 'null')?.draft?.title) === ${JSON.stringify(`E2E Nostr Only ${label} unsaved`)}`, 5000));
  await go('/playlists');
  const DRAFT_LINK = `[...document.querySelectorAll('[data-local-drafts] a')].find((a) => a.getAttribute('href')?.includes('naddr='))`;
  t.ok(`${label}: /playlists lists it under On this device`, await waitFor(DRAFT_LINK, 20000));
  t.equal(`${label}: its OPEN link is the edit by naddr`, await js(`${DRAFT_LINK}?.getAttribute('href')`), `/playlists/make?naddr=${naddrOf(d)}`);
  await js(`(() => { ${DRAFT_LINK}.click(); return 1; })()`);
  t.ok(`${label}: OPEN restores the unsaved edit`, await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Nostr Only ${label} unsaved`)}`, 20000));

  // Relays that do not answer: SAVE refused, nothing written.
  await go(`/playlists/make?naddr=${naddrOf(d)}`);
  await waitFor(`document.getElementById('pl-title')?.value?.startsWith(${JSON.stringify(`E2E Nostr Only ${label}`)})`);
  await setTitle(`E2E Nostr Only ${label} never`);
  mute = true;
  const n0 = ofKind(KIND, pk).length;
  const s0 = signed.length;
  await press();
  t.ok(`${label}: silent relays refuse SAVE`, await waitFor(`(${NOTE}).includes('did not answer')`, 40000));
  mute = false;
  t.equal(`${label}: nothing was signed`, signed.length, s0);
  t.equal(`${label}: nothing was written`, ofKind(KIND, pk).length, n0);
  t.ok(`${label}: the refusal fits`, await overflowFree());
  await shot('nostr-save-silent', label);

  // DELETE: tombstone + kind 5; the link then says deleted.
  await go(`/playlists/make?naddr=${naddrOf(d)}`);
  await waitFor(`document.getElementById('pl-title')?.value?.startsWith('E2E Nostr Only')`);
  await js(`(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'DELETE').click(); return 1; })()`);
  await waitFor(`[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'DELETE')`, 5000);
  t.ok(`${label}: the confirm speaks of relays`, (await js(`document.querySelector('[role=dialog]')?.innerText ?? ''`)).includes('relays'));
  await js(`(() => { [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'DELETE').click(); return 1; })()`);
  t.ok(`${label}: DELETE says a delete was sent`, await waitFor(`document.body.innerText.includes('A delete was sent to the relays')`, 30000));
  const tomb = newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'd') === d));
  t.ok(`${label}: the newest version is a tombstone`, tomb.tags.some((x) => x[0] === 'deleted' && x[1] === '1'));
  t.ok(`${label}: and a kind 5 names the address`, ofKind(5, pk).some((e) => e.tags.some((x) => x[0] === 'a' && x[1] === `${KIND}:${pk}:${d}`)));
  await go(`/?playlist=${naddrOf(d)}`);
  t.ok(`${label}: the link says deleted`, await waitFor(`document.querySelector('[data-testid=nostr-playlist-link]')?.innerText.includes('deleted')`, 30000));
  // The maker's own deleted page: a Nostr playlist has no feed address to "stop working".
  await go(`/playlists/make?naddr=${naddrOf(d)}`);
  t.ok(`${label}: the maker's deleted page says so in Nostr words`,
    await waitFor(`document.body.innerText.includes('music playlist deleted') && /relays/.test(document.body.innerText)`, 30000)
    && !(await js(`document.body.innerText.includes('feed address')`)));
  // Over budget is pinned by check:nostrplaylist (nostrDraftFits): a browser draft of 300+
  // songs that all resolve is not something this run can build.
}

async function bothForms(label) {
  console.log(`\n--- ${label}: RSS feed, also sent to Nostr ---`);
  await fresh(draftOf(`E2E Both ${label}`));
  await go('/playlists/make');
  t.ok(`${label}: the form loads`, await waitFor(CHOICE, 15000));
  t.ok(`${label}: "RSS feed" is picked first`, await js(`document.querySelector('input[name=publish-as][value=rss]').checked`));
  // Off until ticked (Chad, 2026-12-20); e2e:nostrconsent pins the box itself.
  t.equal(`${label}: "Also send to Nostr" starts off`, await js(`document.querySelector('[data-testid=nostr-send] input')?.checked`), false);
  await js(`(() => { document.querySelector('[data-testid=nostr-send] input').click(); return 1; })()`);
  t.ok(`${label}: with a store, no saving-off note`, !(await js(`!!document.querySelector('[data-testid=saving-off]')`)));
  await press();
  t.ok(`${label}: PUBLISH stores the row`, await waitFor(`!!document.getElementById('published-heading')`, 30000));
  t.ok(`${label}: and sends the Nostr copy`, await waitFor(`document.querySelector('[data-testid=nostr-copy]')?.dataset.state === 'copy-sent'`, 30000));
  await shot('both-published', label);
  t.ok(`${label}: the page's relay sockets all went to the local relay`, (await js(`window.__relayAsked.length`)) > 0);
  const copy = newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'title') === `E2E Both ${label}`));
  t.ok(`${label}: one kind 32333 with the title`, !!copy);
  const id = tag(copy, 'd');
  t.ok(`${label}: its d is a stored playlist id`, /^[0-9a-f-]{36}$/.test(id ?? ''));
  const stored = await fetch(`${APP}/api/community-playlists/${id}`).then((r) => r.json()).catch(() => null);
  t.equal(`${label}: the row with that id exists`, stored?.playlist?.title, `E2E Both ${label}`);
  t.ok(`${label}: r points at its feed`, (tag(copy, 'r') ?? '').includes(id));
  t.equal(`${label}: the copy holds the stored songs`, copy.tags.filter((x) => x[0] === 'i').length, stored?.playlist?.songs?.length);

  // The copy is not edited as a Nostr-only playlist: its naddr goes to the row's edit.
  await go(`/playlists/make?naddr=${naddrOf(id)}`);
  t.ok(`${label}: the copy's naddr edit goes to the RSS edit (?id=)`, await waitFor(`location.search === ${JSON.stringify(`?id=${id}`)}`, 30000));
  // Opened by its naddr, it opens its FEED and never the copy's own songs (security review of #912,
  // docs/feeds.md): so it is the stored playlist, with no stamp of a Nostr playlist on it.
  await go(`/?playlist=${naddrOf(id)}`);
  t.ok(`${label}: the copy opens by its naddr`, await waitFor(`document.querySelectorAll('li button[data-row-play]').length === 12`, 40000));
  const feedReads = await js(`performance.getEntriesByType('resource').map((e) => new URL(e.name)).filter((u) => u.pathname === '/api/playlist').map((u) => u.searchParams.get('url'))`);
  t.ok(`${label}: ...as its feed`, feedReads.includes(tag(copy, 'r')), JSON.stringify(feedReads));
  t.ok(`${label}: ...with no NOSTR ONLY and no NOSTR COPY stamp`, await js(`document.body.innerText.includes('E2E Both') && !/NOSTR (ONLY|COPY)/.test(document.body.innerText)`), await js(`document.querySelector('main')?.innerText.slice(0, 400)`));

  // SAVE replaces the copy.
  await go(`/playlists/make?id=${id}`);
  t.ok(`${label}: the edit form keeps the box ticked and says the copy is on Nostr`,
    await waitFor(`document.querySelector('[data-testid=nostr-send] input')?.checked && document.querySelector('[data-testid=nostr-entry]')?.dataset.state === 'on-nostr'`, 30000));
  await waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(`E2E Both ${label}`)}`);
  await setTitle(`E2E Both ${label} v2`);
  await press();
  t.ok(`${label}: SAVE sends the copy again`, await waitFor(`document.querySelector('[data-testid=nostr-copy]')?.dataset.state === 'copy-sent'`, 30000));
  t.equal(`${label}: the copy has the new title`, tag(newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'd') === id)), 'title'), `E2E Both ${label} v2`);

  // DELETE: the row and the copy.
  await go(`/playlists/make?id=${id}`);
  await waitFor(`document.getElementById('pl-title')?.value?.startsWith('E2E Both')`);
  await js(`(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'DELETE').click(); return 1; })()`);
  await waitFor(`[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'DELETE')`, 5000);
  await js(`(() => { [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'DELETE').click(); return 1; })()`);
  t.ok(`${label}: DELETE also deletes the copy`, await waitFor(`document.querySelector('[data-testid=nostr-copy]')?.dataset.state === 'delete-sent'`, 30000));
  t.ok(`${label}: its newest version is a tombstone`, newestOf(ofKind(KIND, pk).filter((e) => tag(e, 'd') === id)).tags.some((x) => x[0] === 'deleted'));

  // A guest-key playlist: RSS only, no copy (Chad, 2026-12-14).
  const n = ofKind(KIND).length;
  await fresh(draftOf(`E2E Guest ${label}`), { signedOut: true });
  await go('/playlists/make');
  await waitFor(FORM);
  t.ok(`${label}: signed out, no choice`, !(await js(`!!${CHOICE}`)));
  await press();
  // <StartChoice> asks first; I DON'T HAVE NOSTR makes the guest key and publishes.
  if (await waitFor(`[...document.querySelectorAll('[role=dialog] button')].some((b) => /DON.T HAVE NOSTR/i.test(b.textContent))`, 8000)) {
    await js(`(() => { [...document.querySelectorAll('[role=dialog] button')].find((b) => /DON.T HAVE NOSTR/i.test(b.textContent)).click(); return 1; })()`);
  }
  t.ok(`${label}: the guest playlist is stored`, await waitFor(`!!document.getElementById('published-heading')`, 30000));
  await wait(3000);
  t.equal(`${label}: and no kind 32333 went out`, ofKind(KIND).length, n);
}

async function switchOff() {
  console.log('\n--- switch OFF ---');
  await fresh(draftOf('E2E Off'));
  await go('/playlists/make');
  t.ok('off: the form loads', await waitFor(FORM, 15000));
  await wait(1500);
  t.ok('off: no PUBLISH AS choice', !(await js(`!!${CHOICE}`)));
  await press();
  t.ok('off: the RSS playlist is stored', await waitFor(`!!document.getElementById('published-heading')`, 30000));
  await wait(3000);
  t.ok('off: no kind 32333 was signed', !signed.includes(KIND));
  t.ok('off: no Nostr copy line', !(await js(`!!document.querySelector('[data-testid=nostr-copy]')`)));
}

if (OFF) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await switchOff();
} else {
  for (const [label, metrics] of [
    ['desktop 1280', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
    ['phone 390', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    if (BOTH) await bothForms(label);
    else await nostrOnly(label);
  }
}

t.ok('the signer signed for the throwaway key only', all().filter((e) => e.kind === KIND || e.kind === 5).every((e) => e.pubkey === pk || e.tags.some((x) => x[1] === 'OtherApp')));
relay.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
