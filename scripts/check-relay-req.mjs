// Pins `reqOnce` (lib/relay-req.ts): one REQ from the server to one relay, which
// the Most favorited count runs against every relay it reads.
//
// Usage:
//   npm run check:relayreq
//
// It loads the SHIPPING function (`--experimental-strip-types`; its only import is
// `nostr-tools/pure`) and drives it against a relay on 127.0.0.1 that misbehaves on
// purpose, one way per path. What it catches:
//   - an event of another kind, one `accept` refuses, or one with a bad signature
//     counted (a stranger's forged favorite would move the list);
//   - a relay that never sends EOSE holding the count past the time cap, or a
//     timeout, a CLOSED or a dropped socket reported as "holds nothing" (eose: true),
//     which lets a degraded count replace a full one;
//   - a flood past the event cap, or past the byte cap, read to the end;
//   - one oversized message parsed instead of skipped;
//   - an EVENT or EOSE for another subscription taken as ours;
//   - the socket not named with the app's User-Agent, or named on a relay that
//     refuses the header.
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { WebSocketServer } from 'ws';
import { BRAND } from '../lib/brand.ts';
import { reqOnce } from '../lib/relay-req.ts';

let failures = 0;
const equal = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n        expected ${JSON.stringify(want)}\n        actual   ${JSON.stringify(got)}`}`);
};

const sk = generateSecretKey();
const ev = (kind, content = '', at = 1_765_000_000) => finalizeEvent({ kind, created_at: at, tags: [], content }, sk);
const fav = (n) => ev(10333, `fav ${n}`, 1_765_000_000 + n);
const forged = { ...fav(9), content: 'changed after signing' };
const send = (ws, ...msgs) => { for (const m of msgs) ws.send(typeof m === 'string' ? m : JSON.stringify(m)); };

const LIMITS = { waitMs: 700, maxEvents: 3, maxBytes: 20_000, maxMessageBytes: 4_000 };
const seenUa = new Map();

/** What the relay does on each path, once it has the REQ. */
const PLAYS = {
  good: (ws) => send(ws, ['EVENT', 'mf', fav(1)], ['EVENT', 'mf', fav(2)], ['EOSE', 'mf']),
  silent: () => {},
  wrongkind: (ws) => send(ws, ['EVENT', 'mf', ev(0, '{"name":"x"}')], ['EVENT', 'mf', fav(1)], ['EOSE', 'mf']),
  badsig: (ws) => send(ws, ['EVENT', 'mf', forged], ['EVENT', 'mf', { kind: 10333 }], ['EVENT', 'mf', null], ['EOSE', 'mf']),
  flood: (ws) => send(ws, ...Array.from({ length: 10 }, (_, i) => ['EVENT', 'mf', fav(i + 1)])),
  oversize: (ws) => send(ws, ['EVENT', 'mf', ev(10333, 'x'.repeat(5_000))], ['EVENT', 'mf', fav(1)], ['EOSE', 'mf']),
  bytes: (ws) => send(ws, ...Array.from({ length: 6 }, () => ['NOTICE', 'y'.repeat(3_900)]), ['EVENT', 'mf', fav(1)], ['EOSE', 'mf']),
  binflood: (ws) => { for (let i = 0; i < 6; i++) ws.send(Buffer.alloc(3_900, 1)); send(ws, ['EVENT', 'mf', fav(1)], ['EOSE', 'mf']); },
  closed: (ws) => send(ws, ['EVENT', 'mf', fav(1)], ['CLOSED', 'mf', 'blocked: no']),
  othersub: (ws) => send(ws, ['EVENT', 'other', fav(1)], ['EOSE', 'other']),
  junk: (ws) => { send(ws, 'not json', '{"a":1}', ['EVENT'], ['EVENT', 'mf', fav(1)]); ws.send(Buffer.from('binary')); send(ws, ['EOSE', 'mf']); },
  drop: (ws) => { send(ws, ['EVENT', 'mf', fav(1)]); ws.terminate(); },
};

const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
wss.on('connection', (ws, req) => {
  const path = (req.url ?? '/').slice(1);
  seenUa.set(path, req.headers['user-agent'] ?? null);
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let d;
    try { d = JSON.parse(String(raw)); } catch { return; }
    // `good-accept` plays `good`: each run has its own path, so each UA is its own.
    if (Array.isArray(d) && d[0] === 'REQ' && d[1] === 'mf') PLAYS[path.split('-')[0]]?.(ws);
  });
});
await new Promise((resolve) => wss.once('listening', resolve));
const base = `ws://127.0.0.1:${wss.address().port}`;

const UA = BRAND.userAgent;
const run = async (path, opts = {}) => {
  const t0 = Date.now();
  const r = await reqOnce(`${base}/${path}`, { kinds: [10333] }, 10333, { limits: LIMITS, headers: { 'User-Agent': BRAND.userAgent }, ...opts });
  return { contents: r.events.map((e) => e.content), eose: r.eose, ms: Date.now() - t0 };
};

const [good, silent, wrongkind, badsig, flood, oversize, bytes, binflood, closed, othersub, junk, drop, refused, noUa, gone] = await Promise.all([
  run('good'), run('silent'), run('wrongkind'), run('badsig'), run('flood'), run('oversize'), run('bytes'), run('binflood'),
  run('closed'), run('othersub'), run('junk'), run('drop'),
  run('good-accept', { accept: (e) => e.content !== 'fav 1' }),
  run('good-noua', { headers: undefined }),
  reqOnce('ws://127.0.0.1:9/', {}, 10333, { limits: LIMITS }).then((r) => ({ n: r.events.length, eose: r.eose })),
]);

console.log('reqOnce — one REQ to one relay, against a relay that misbehaves');
equal('a relay that answers: its events, and eose', [good.contents, good.eose], [['fav 1', 'fav 2'], true]);
equal('a relay that never answers: nothing, not eose, at the time cap', [silent.contents, silent.eose, silent.ms >= LIMITS.waitMs - 50 && silent.ms < LIMITS.waitMs + 1500], [[], false, true]);
equal('an event of another kind does not count', [wrongkind.contents, wrongkind.eose], [['fav 1'], true]);
equal('a forged, a partial or a null event does not count', [badsig.contents, badsig.eose], [[], true]);
equal('a flood stops at the event cap, and is not eose', [flood.contents.length, flood.eose], [LIMITS.maxEvents, false]);
equal('one oversized message is skipped, the rest still count', [oversize.contents, oversize.eose], [['fav 1'], true]);
equal('past the byte cap the query stops, not eose', [bytes.contents, bytes.eose], [[], false]);
equal('...binary frames count against the byte cap too (review of #854)', [binflood.contents, binflood.eose], [[], false]);
equal('a CLOSED is "did not answer", even after an event', [closed.contents, closed.eose], [['fav 1'], false]);
equal('an EVENT or EOSE of another subscription is not ours', [othersub.contents, othersub.eose], [[], false]);
equal('junk, a short array and a binary frame are ignored', [junk.contents, junk.eose], [['fav 1'], true]);
equal('a dropped socket is "did not answer"', [drop.contents, drop.eose], [['fav 1'], false]);
equal('`accept` refuses an event', [refused.contents, refused.eose], [['fav 2'], true]);
equal('nothing listening: nothing, not eose', gone, { n: 0, eose: false });
equal('the socket names the app with the User-Agent it is given', [seenUa.get('good'), seenUa.get('silent')], [UA, UA]);
equal('...and sends none of ours when it is given none (relay.damus.io)', [noUa.contents, noUa.eose, seenUa.get('good-noua') !== UA], [['fav 1', 'fav 2'], true, true]);

wss.close();
for (const c of wss.clients) c.terminate();
console.log(failures ? `\n${failures} relay-req check(s) FAILED` : '\nall relay-req checks pass');
process.exit(failures ? 1 : 0);
