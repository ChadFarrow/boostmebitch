// A Nostr-only playlist (kind 32333) opened by its link: read from relays and
// played (docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md).
//
// Server (the switch ON):
//   NEXT_PUBLIC_NOSTR_PLAYLISTS=on npx next dev -p 3127
//   APP_URL=http://localhost:3127 npm run e2e:nostrplaylist
// Switch-off half: restart the server WITHOUT the variable, then
//   APP_URL=http://localhost:3127 npm run e2e:nostrplaylist -- --off
//
// What it pins, at 1280 x 800 and at 390 x 844 `mobile: true`:
//   1. `/?playlist=naddr1…` opens the playlist: its title, its rows resolved
//      through the batch route, the URL kept, no RSS address offered, and two
//      rows play.
//   2. The NEWEST version is shown (an older one with another title sits on the
//      same relay).
//   3. A tombstoned playlist, and one with a kind 5 from its maker, say
//      "deleted"; one with an nsec in its title and an unknown address say "not
//      found"; a relay that connects and never answers says the relays did not
//      answer, with RETRY — never "not found".
//   4. --off: the same link opens nothing, asks no relay, and shows no line.
//
// NOTHING reaches a public relay: every page WebSocket goes to a relay on this
// machine (a page script replaces `WebSocket`), the keys are throwaway, and the
// run fails if the page asked for any socket that was not redirected. The
// songs are real (Podcast Index answers the batch route), so it needs the
// network.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait, MINI_BAR } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { nsecEncode } from 'nostr-tools/nip19';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';

const OFF = process.argv.includes('--off');
const APP = localAppUrl('http://localhost:3127');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);
const KIND = 32333;

// ---- relays ------------------------------------------------------------------
// Every REQ that names the playlist kind, so the switch-off half can prove it asked none.
let kindReqs = 0;
const relay = createRelay({ port: 0, log: null, onReq: (filters) => { if (filters.some((f) => f.kinds?.includes(32333))) kindReqs += 1; } });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
// Accepts, then never answers: the read waits its ceiling and must say so.
const silent = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((r) => silent.on('listening', r));
const SILENT = `ws://127.0.0.1:${silent.address().port}`;

// ---- songs: twelve real tracks from the app's own resolver ---------------------
const SONG_SOURCE = 'https://v4vmusic.com/playlist/334bb12d-1f72-4c0e-88e1-266bd1e2dff9.xml';
const src = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`).then((r) => r.json()).catch(() => ({}));
const real = (src.episodes ?? []).filter((e) => !e.unresolved && e.guid && e.podcastGuid && e.enclosureUrl).slice(0, 12);
if (real.length < 12) { console.error(`only ${real.length} real songs from ${SONG_SOURCE}`); await exit(2); }

// ---- events --------------------------------------------------------------------
const maker = generateSecretKey();
const PK = getPublicKey(maker);
const now = Math.floor(Date.now() / 1000);
const CLIENT = ['client', 'BoostMeBitch'];
const store = (e) => { relay.events.set(e.id, e); return e; };
const sign = (t) => store(finalizeEvent(t, maker));
const songTags = (list, form = 'show') => list.map((e) => (form === 'show'
  ? ['i', `podcast:guid:${e.podcastGuid}`, `podcast:item:guid:${e.guid}`]
  : ['i', `podcast:item:guid:${e.guid}`, '', `podcast:guid:${e.podcastGuid}`]));
const playlist = (d, title, created_at, songs, extra = []) => sign({
  kind: KIND, created_at, content: '',
  tags: [['d', d], ['title', title], ['maker', 'E2E Maker'], ...songs, ...extra, CLIENT, ['alt', `Music playlist: ${title}`]],
});
const naddr = (d) => nip19.naddrEncode({ kind: KIND, pubkey: PK, identifier: d, relays: [] });

const A = randomUUID();
const TITLE = 'E2E Nostr Brunch';
playlist(A, 'An Older Title', now - 600, songTags(real.slice(0, 3)));
// Half the songs in each tag form: the reader takes both.
playlist(A, TITLE, now - 60, [...songTags(real.slice(0, 6)), ...songTags(real.slice(6, 12), 'episode')], [['description', 'Played from relays only']]);
const B = randomUUID();
playlist(B, 'Tombstoned', now - 300, songTags(real.slice(0, 3)));
sign({ kind: KIND, created_at: now - 200, content: '', tags: [['d', B], ['title', ''], ['deleted', '1'], CLIENT] });
const C = randomUUID();
playlist(C, 'Deleted By Kind 5', now - 300, songTags(real.slice(0, 3)));
sign({ kind: 5, created_at: now - 100, content: '', tags: [['a', `${KIND}:${PK}:${C}`], ['k', String(KIND)]] });
const D = randomUUID();
playlist(D, `mix ${nsecEncode(generateSecretKey())}`, now - 300, songTags(real.slice(0, 3)));
const MISSING = randomUUID();

// ---- the browser ----------------------------------------------------------------
const { page } = await launchChrome({ name: `nostrplaylist-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    window.__relayTarget = localStorage.getItem('e2e:relay') || ${JSON.stringify(LIVE)};
    window.__relayAsked = [];
    const Real = window.WebSocket;
    function Redirected(url, protocols) {
      const u = String(url);
      const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
      if (!local) window.__relayAsked.push(u);
      const target = local ? u : window.__relayTarget;
      return protocols === undefined ? new Real(target) : new Real(target, protocols);
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
  })();
` });

const t = checker();
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const NOTE = `document.querySelector('[data-testid=nostr-playlist-link]')`;
const ROWS = `document.querySelectorAll('li button[data-row-play]')`;
const open = async (d, relayTarget = LIVE) => {
  await send('Page.navigate', { url: `${APP}/` });
  await wait(500);
  await js(`(() => { localStorage.clear(); localStorage.setItem('e2e:relay', ${JSON.stringify(relayTarget)}); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/?playlist=${naddr(d)}` });
};
// SHOTS=<dir> saves each state as <page>-<desktop|phone>.png (the review gate's screens).
const shot = async (name, label) => {
  if (!process.env.SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(process.env.SHOTS, { recursive: true });
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${label.startsWith('phone') ? 'phone' : 'desktop'}.png`, Buffer.from(result.data, 'base64'));
};
const overflowFree = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);

if (OFF) {
  console.log('--- switch OFF: the link opens nothing and asks no relay ---');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await open(A);
  await wait(8000);
  t.ok('no playlist title', !(await js(`document.body.innerText.includes(${JSON.stringify(TITLE)})`)));
  t.ok('no Nostr link line', !(await js(`!!${NOTE}`)));
  t.equal('no REQ for kind 32333 reached the relay', kindReqs, 0);
  silent.close();
  relay.close();
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

for (const [label, metrics] of [
  ['desktop 1280', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
  ['phone 390', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
]) {
  console.log(`\n--- ${label} ---`);
  await send('Emulation.setDeviceMetricsOverride', metrics);

  await open(A);
  t.ok(`${label}: the newest title shows`, await waitFor(`document.body.innerText.includes(${JSON.stringify(TITLE)})`));
  t.ok(`${label}: the older title does not`, !(await js(`document.body.innerText.includes('An Older Title')`)));
  t.ok(`${label}: twelve rows, both tag forms`, await waitFor(`${ROWS}.length === 12`), `rows: ${await js(`${ROWS}.length`)}`);
  t.ok(`${label}: the first song's title is on a row`, await js(`document.body.innerText.includes(${JSON.stringify(real[0].title)})`));
  t.ok(`${label}: the last song (episode-first tag) too`, await js(`document.body.innerText.includes(${JSON.stringify(real[11].title)})`));
  t.ok(`${label}: the URL keeps the naddr`, (await js(`location.search`)).includes(`playlist=${naddr(A)}`), await js(`location.search`));
  t.ok(`${label}: no RSS address is offered`, !(await js(`[...document.querySelectorAll('button,a')].some((b) => /^RSS$/.test(b.textContent.trim()) && !b.disabled)`)));
  t.ok(`${label}: stamped NOSTR ONLY, not NOT IN PI · PREVIEW`, await js(`[...document.querySelectorAll('.stamp')].some((e) => e.textContent.trim() === 'NOSTR ONLY') && !document.body.innerText.includes('PREVIEW')`));
  t.ok(`${label}: no sideways scroll`, await overflowFree());
  await shot('playlist', label);
  for (const k of [0, 1]) {
    await js(`(() => { ${ROWS}[${k}].click(); return 1; })()`);
    t.ok(`${label}: row ${k + 1} plays`, await waitFor(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes(${JSON.stringify(real[k].title)})`, 15000));
  }
  await js(`(() => { document.querySelectorAll('audio,video').forEach((m) => m.pause()); return 1; })()`);

  for (const [d, want, name] of [
    [B, 'This playlist was deleted', 'tombstone'],
    [C, 'This playlist was deleted', 'kind 5'],
    [D, 'This playlist was not found on the relays', 'nsec in the title'],
    [MISSING, 'This playlist was not found on the relays', 'unknown address'],
  ]) {
    await open(d);
    t.ok(`${label}: ${name} says so`, await waitFor(`${NOTE}?.innerText.includes(${JSON.stringify(want)})`, 20000), await js(`${NOTE}?.innerText ?? '(no line)'`));
    t.ok(`${label}: ${name}: no RETRY`, !(await js(`!!${NOTE}?.querySelector('button')`)));
    if (d === B) await shot('deleted-link', label);
  }

  await open(A, SILENT);
  t.ok(`${label}: a silent relay says the relays did not answer`, await waitFor(`${NOTE}?.innerText.includes('did not answer')`, 30000), await js(`${NOTE}?.innerText ?? '(no line)'`));
  t.ok(`${label}: ...never "not found"`, !(await js(`${NOTE}?.innerText.includes('not found')`)));
  t.ok(`${label}: ...with RETRY`, await js(`!!${NOTE}?.querySelector('button')`));
  t.ok(`${label}: the line fits`, await overflowFree());
  await shot('relays-silent', label);

  const asked = await js(`window.__relayAsked`);
  t.ok(`${label}: every relay socket was redirected to this machine`, Array.isArray(asked));
}

silent.close();
relay.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
