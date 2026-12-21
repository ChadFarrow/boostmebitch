// `npm run e2e:livechatresync`: the live chat's re-sync backstop backs off while
// it finds nothing, and comes back when it finds a message the subscription missed.
//
//   npm run e2e:server -- start -p 4031          # after `npm run build`, or `dev`
//   APP_URL=http://127.0.0.1:4031 npm run e2e:livechatresync
//
// WHY (lib/nostr/live-chat.ts, `nextResyncDelay`). The backstop re-queried every
// live relay every 12 s for as long as a stream page was open. Measured on a quiet
// stream (`e2e:nostrperf`, 2026-12-20): 84 REQs and 336 events in three minutes,
// every event a repeat of what the subscription had already pushed.
//
// HOW A STALE SUBSCRIPTION IS MADE. The local relay pushes a new EVENT to every open
// subscription. A message written straight into its store skips that push, so the
// page's subscription never hears of it and only a re-sync can find it, which is
// the case the backstop exists for.
//
// THE CLOCK. The waits are 12 to 60 s, so the page's `setTimeout` runs those (and only
// those) SPEED times faster, and records what was asked for. The test reads the exact
// waits from the record and the REQs from the relay. About a minute in all; at real speed
// (2026-12-20) the re-syncs came 12, 36 and 84 s after the chat opened.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:4031');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- start -p 4031\`.`);
const t = checker();
const SPEED = 6;

const ADDR_D = 'resync-live';
const host = generateSecretKey();
const hostPk = getPublicKey(host);
const chatter = generateSecretKey();
// Twenty more people in the room, each with a profile: their names come from ONE
// profile query per burst (components/live-chat.tsx, PROFILE_BATCH_MS).
const room = [...Array(20)].map(() => generateSecretKey());
const addr = `30311:${hostPk}:${ADDR_D}`;
const now = () => Math.floor(Date.now() / 1000);

// Every re-sync is a kind:1311 REQ with `since` and `limit: 200`; the backfill has no
// `since`, and a subscription has `limit: 100`. One re-sync asks every live relay, and the page fence
// sends them all here, so a re-sync is a burst of REQs within a second.
const resyncReqs = [];
const roomPks = new Set([chatter, ...room].map((sk) => getPublicKey(sk)));
const profileReqs = []; // the authors of each kind:0 REQ about people in the chat (the host's own asks for one)
const relay = createRelay({
  port: 0, log: null, capAt: 500,
  onReq: (filters) => {
    if (filters.some((f) => f.kinds?.includes(1311) && f.since !== undefined && f.limit === 200)) resyncReqs.push(Date.now());
    for (const f of filters) if (f.kinds?.includes(0) && f.authors?.length > 1) profileReqs.push(f.authors);
  },
});
const PORT = await relay.ready;
const put = (e) => relay.events.set(e.id, e);
put(finalizeEvent({
  kind: 30311, created_at: now() - 600, content: '',
  tags: [['d', ADDR_D], ['title', 'A live show'], ['status', 'live'], ['streaming', 'https://stream.example.test/live.m3u8'], ['starts', String(now() - 1800)]],
}, host));
for (let i = 0; i < 10; i++) {
  put(finalizeEvent({ kind: 1311, created_at: now() - 300 + i, tags: [['a', addr]], content: `chat line ${i}` }, chatter));
}
for (const [i, sk] of room.entries()) {
  put(finalizeEvent({ kind: 0, created_at: now() - 86400, tags: [], content: JSON.stringify({ name: `roomie${i}x` }) }, sk));
  put(finalizeEvent({ kind: 1311, created_at: now() - 200 + i, tags: [['a', addr]], content: `hello from ${i}` }, sk));
}
// One message that mentions 300 strangers, dated tomorrow: the mentions must not cost
// the room its names or start a string of queries, and the date must not move the
// `since` of the re-sync that section 2 needs.
const strangers = [...Array(300)].map(() => nip19.npubEncode(getPublicKey(generateSecretKey())));
put(finalizeEvent({ kind: 1311, created_at: now() + 86400, tags: [['a', addr]], content: strangers.map((n) => `nostr:${n}`).join(' ') }, chatter));

/** The re-syncs so far: REQ bursts at least 1 s apart, as times in ms. */
const resyncs = () => {
  const out = [];
  for (const at of resyncReqs) if (!out.length || at - out.at(-1) > 1000) out.push(at);
  return out;
};

const browser = await launchChrome({
  name: 'live-chat-resync',
  outsideRelay: `ws://127.0.0.1:${PORT}/`,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const real = window.setTimeout; const realEvery = window.setInterval;
  window.__waits = [];
  const fast = (ms) => (ms >= 12000 && ms <= 60000 ? ms / ${SPEED} : ms);
  window.setTimeout = (fn, ms, ...a) => { if (ms >= 12000 && ms <= 60000) window.__waits.push(ms); return real(fn, fast(ms), ...a); };
  window.setInterval = (fn, ms, ...a) => realEvery(fn, fast(ms), ...a);
})();` });

const naddr = nip19.naddrEncode({ kind: 30311, pubkey: hostPk, identifier: ADDR_D });
await send('Page.navigate', { url: `${APP}/stream/${naddr}` });
const shows = (text) => `document.body.textContent.includes(${JSON.stringify(text)})`;
t.ok('the chat shows the stored lines', await until(shows('chat line 9'), 30000));
const opened = Date.now();

console.log('--- 0. the room\'s names: one profile query for the burst ---');
const named = await until(`[...Array(20).keys()].every((i) => document.body.textContent.includes('roomie' + i + 'x'))`, 20000);
t.ok('all twenty names show', named);
// One query sends the same filter to each of the seven live relays
// (`fetchProfilesFor` with LIVE_STREAM_RELAYS, plus the profile outbox), so a
// query is one distinct filter here. Per render, it was one per arriving author.
await wait(1200); // a second batch would come 250 ms after the first
const queries = [...new Set(profileReqs.map((a) => a.join()))].map((q) => q.split(','));
t.ok(`the names came in at most two profile queries (${profileReqs.length} REQs)`, queries.length >= 1 && queries.length <= 2, `${queries.length} queries`);
t.ok('a query names nobody twice, and at most 100 of the 300 mentioned strangers',
  queries.every((q) => new Set(q).size === q.length && q.length <= 21 + 100), `sizes ${queries.map((q) => q.length)}`);
t.ok('the people who wrote are in the first query', [...roomPks].every((pk) => queries[0]?.includes(pk)));

console.log('--- 1. a quiet room: the re-sync backs off ---');
// 12 + 24 + 48 s of the page's clock is 14 s here; the old fixed 12 s makes seven.
await wait(92_000 / SPEED - (Date.now() - opened));
const quiet = resyncs().map((at) => Math.round(((at - opened) * SPEED) / 1000));
console.log(`         re-syncs at ${quiet.join(', ')} s of the page's clock`);
t.ok('three re-syncs in 92 s, not seven', quiet.length === 3, `got ${quiet.length}`);
const chatWaits = () => js(`window.__waits.filter((ms) => [12000, 24000, 48000, 60000].includes(ms))`);
const waits = await chatWaits();
t.ok('the waits were 12, 24, 48 and then 60 s', [12000, 24000, 48000, 60000].every((ms) => waits.includes(ms)), JSON.stringify(waits));

console.log('--- 2. a message the subscription missed is found, and the cadence resets ---');
const before = resyncs().length;
put(finalizeEvent({ kind: 1311, created_at: now(), tags: [['a', addr]], content: 'the missed line' }, chatter));
const found = await until(shows('the missed line'), 75_000 / SPEED);
t.ok('the missed line shows, within the 60 s cap', found);
await wait(16_000 / SPEED);
const after = resyncs();
const next = after.length > before + 1 ? ((after[before + 1] - after[before]) * SPEED) / 1000 : null;
t.ok('the next re-sync comes 12 s after the one that found it', next !== null && next >= 11 && next <= 16, `next ${next}`);

console.log('--- 3. a return to the tab fires `visibilitychange` and `focus`: one re-sync ---');
await wait(1500); // clear of the timer's own re-sync (the wait is 24 s now, 4 s here)
const n0 = resyncReqs.length;
await js(`(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); return 1; })()`);
await wait(700);
const burst = resyncReqs.length - n0;
// One re-sync is one REQ per live relay; the page fence sends each to this relay.
const perResync = resyncReqs.filter((at) => Math.abs(at - after[0]) < 1000).length;
t.ok(`one re-sync (${burst} REQs), not two`, burst > 0 && burst === perResync, `${burst} REQs, one re-sync is ${perResync}`);

console.log('--- 4. every socket drops while the wait is long: the subscriptions come back ---');
// A new EVENT by the wire, so the relay pushes it to whoever is subscribed.
const say = (content) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  ws.onopen = () => ws.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 1311, created_at: now(), tags: [['a', addr]], content }, chatter)]));
  ws.onmessage = () => { ws.close(); resolve(); };
  ws.onerror = () => reject(new Error('the local relay did not take the event'));
});
await until(`window.__waits.filter((ms) => ms === 60000).length > 1`, 60_000 / SPEED + 12_000);
relay.drop();
await wait(16_000 / SPEED); // the drop brings the 60 s wait forward to 12 s
await until(`window.__waits.at(-1) >= 24000`, 10_000); // a quiet re-sync since: the next is far off
await say('pushed after the drop');
t.ok('a line sent after the drop comes by push, with no wait for a re-sync', await until(shows('pushed after the drop'), 1500));

console.log('--- 5. the network comes back: a re-sync at once ---');
const n1 = resyncReqs.length;
await js(`(() => { window.dispatchEvent(new Event('online')); return 1; })()`);
await wait(700);
t.ok('`online` makes one re-sync', resyncReqs.length - n1 === perResync, `${resyncReqs.length - n1} REQs`);

await browser.close();
relay.close?.();
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
