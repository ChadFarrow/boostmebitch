// Exercises the indexer against a scripted local relay: does a live
// subscription actually land an event in Postgres, does backfill page, does a
// kind:5 arriving later tombstone a note already stored, and does a forbidden
// kind pushed by a hostile relay stay OUT even though no filter asked for it.
//
// That last one is the reason ingest re-checks the kind rather than trusting
// the subscription filter. A filter is a REQUEST. A relay can send anything.

import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { getPool, closePool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { Indexer, fingerprintOf } from '../src/indexer.ts';
import { startMockRelay } from './mock-relay.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(1); }

let failures = 0, checks = 0;
const ok = (cond, what) => { checks++; if (!cond) { failures++; console.error(`FAIL ${what}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return ok(true, what);
    await sleep(100);
  }
  return ok(false, `${what} (timed out after ${timeoutMs}ms)`);
}

const db = getPool(DATABASE_URL);
await migrate(DATABASE_URL);
await db.query('truncate events, event_tags, profiles, tracked_pubkeys, pi_queue, pi_podcasts, pi_episodes, indexer_state, deletion_requests, live_heads cascade');

const SK = generateSecretKey();
const PK = getPublicKey(SK);
const FEED = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const NOW = Math.floor(Date.now() / 1000);
const sign = (tpl, sk = SK) => finalizeEvent({ created_at: NOW, content: '', tags: [], ...tpl }, sk);

// Three pages worth of history, so backfill has to actually page.
const history = [];
for (let i = 0; i < 5; i++) {
  history.push(sign({
    kind: 1, created_at: NOW - 1000 - i * 60, content: `historic boost ${i}`,
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  }));
}

const relay = await startMockRelay(history);
const cfg = {
  relays: [relay.url()],
  profileRelays: [],
  backfillDays: 365,
  piKey: '', piSecret: '', appName: 'test',
  piTtlHours: 168,
  // Drive the rebuild in milliseconds. In production this is 60s; a check that
  // waited that out would be a check nobody runs.
  resubscribeIntervalMs: 300,
  connectivityCheckMs: 300,
  // The retention run has its own check (check-retention.mjs).
  livePrune: false,
};

const indexer = new Indexer(db, cfg);
await indexer.start();

const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].n);

// --- backfill ---------------------------------------------------------------
await waitFor(
  async () => (await count('select count(*)::int as n from events where kind = 1')) === history.length,
  `backfill paged in all ${history.length} historic notes`,
);
await waitFor(
  async () => (await db.query(`select backfill_done from indexer_state where key = 'backfill:podcast-notes'`)).rows[0]?.backfill_done === true,
  'backfill recorded itself complete so a restart resumes instead of re-walking',
);

// --- live subscription ------------------------------------------------------
const live = sign({
  kind: 1, created_at: NOW, content: 'live boost',
  tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`], ['p', 'ab'.repeat(32)]],
});
relay.push(live);
await waitFor(
  async () => (await count('select count(*)::int as n from events where id = $1', [live.id])) === 1,
  'a live subscription delivered a pushed event into Postgres',
);
await waitFor(
  async () => (await count('select count(*)::int as n from pi_queue')) > 0,
  'the podcast identifier on that note was queued for Podcast Index warm-fill',
);
ok(
  (await count('select count(*)::int as n from tracked_pubkeys where pubkey = $1', ['ab'.repeat(32)])) === 1,
  'the p-tagged pubkey is tracked, so its zaps can be indexed later',
);

// --- what the tracked subscription delivers must not widen it ---------------
//
// PK is tracked now (it wrote `live`), so the tracked subscription asks for its
// reposts — ALL of them, whatever they repost. A repost p-tags the reposted
// note's author. Letting that join the set is the loop production ran from its
// first deploy: a stranger in, someone out, a full rebuild, more strangers.
// The repost itself is stored; only its p-tag must not be tracked.
const strangerPk = 'cd'.repeat(32);
const repostOfStranger = sign({
  kind: 6, created_at: NOW + 1, content: '',
  tags: [['e', 'ef'.repeat(32)], ['p', strangerPk]],
});
await waitFor(async () => {
  relay.push(repostOfStranger);
  return (await count('select count(*)::int as n from events where id = $1', [repostOfStranger.id])) === 1;
}, 'a repost by a tracked author arrived through the tracked subscription and was stored', 12_000);
ok(
  (await count('select count(*)::int as n from tracked_pubkeys where pubkey = $1', [strangerPk])) === 0,
  'and the stranger it p-tags is NOT tracked',
);

// --- replies -----------------------------------------------------------------
//
// A reply is a kind:1 with an `e` tag to its parent and NOTHING else naming it
// — no `k: podcast:guid`, no `t: boostagram`. It matches neither core filter,
// and the tracked filter asks its authors for kinds 0/6/5 rather than 1. So the
// only filter shape that finds one is `#e` on the parent id, and without a
// subscription of that shape the index served `replies: []` forever while
// `replyForest`'s recursive CTE ran correctly over an empty set. Measured on
// production 2026-08-25: 50 notes, 0 replies.
//
// The reply watcher rebuilds on `resubscribeIntervalMs`, so wait for it to pick
// the parent up rather than racing it.
const replier = generateSecretKey();
const reply = finalizeEvent({
  kind: 1, created_at: NOW + 5, content: 'replying to that boost', tags: [['e', live.id]],
}, replier);
await waitFor(async () => {
  relay.push(reply);
  return (await count('select count(*)::int as n from events where id = $1', [reply.id])) === 1;
}, 'a reply carrying only an `e` tag was subscribed and stored', 12_000);

// The bundle is what the app actually reads, so assert through it rather than
// through the events table: a stored reply that the query cannot reach is the
// same nothing as a reply never stored.
const { bundle: bundleFor, globalNotes: globalFor } = await import('../src/queries.ts');
const bundled = await bundleFor(db, await globalFor(db, 50), 0);
ok(bundled.replies.some((r) => r.id === reply.id),
   'and /feed/global carries it in `replies`, which is what the client reads');

// --- a relay sending what nobody asked for ---------------------------------
//
// No filter here requests kind:10333 or kind:3. The relay sends them anyway.
const favorites = sign({ kind: 10333, tags: [['i', `podcast:guid:${FEED}`]] });
const follows = sign({ kind: 3, tags: [['p', PK]] });
relay.pushUnsolicited(favorites);
relay.pushUnsolicited(follows);
await sleep(1200);
ok((await count('select count(*)::int as n from events where kind = 10333')) === 0,
   'kind:10333 favorites pushed by a relay are REFUSED - a filter is a request, not a guarantee');
ok((await count('select count(*)::int as n from events where kind = 3')) === 0,
   'kind:3 follows pushed by a relay are REFUSED');

// --- forged event -----------------------------------------------------------
// nostr-tools verifies on its own before handing an event to `onevent`, so
// this proves the pipeline end to end rather than our own check specifically -
// verify/check-ingest.mjs pins `classify` directly for that.
const forged = JSON.parse(JSON.stringify({ ...live, id: 'ff'.repeat(32), content: 'Boosted 1000000 sats' }));
relay.pushUnsolicited(forged);
await sleep(1200);
ok((await count('select count(*)::int as n from events where id = $1', ['ff'.repeat(32)])) === 0,
   'a forged event from the relay never reaches the database');

// --- deletion arriving after the note ---------------------------------------
const tombstone = sign({ kind: 5, created_at: NOW + 10, tags: [['e', live.id]] });
relay.push(tombstone);
await waitFor(
  async () => (await count('select count(*)::int as n from events where id = $1 and deleted_at is not null', [live.id])) === 1,
  'a kind:5 arriving later tombstones a note already stored',
);

// --- deletion arriving BEFORE the note --------------------------------------
//
// Relays serve history out of order, and the kind:5 reaches this index through
// the tracked group while its note may still be a backfill page away. The
// kind:5 used to be applied to the rows that existed and then forgotten, so the
// note landed live afterwards. Driven through `ingestEvent` directly, because
// the arrival ORDER is the whole case and a relay round trip cannot pin it.
{
  const { ingestEvent, emptyStats } = await import('../src/store.ts');
  const early = sign({
    kind: 1, created_at: NOW - 5000, content: 'deleted before we saw it',
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  });
  const earlyDeletion = sign({ kind: 5, created_at: NOW - 4000, tags: [['e', early.id]] });
  await ingestEvent(db, earlyDeletion, emptyStats());
  await ingestEvent(db, early, emptyStats());
  ok((await count('select count(*)::int as n from events where id = $1 and deleted_at is not null', [early.id])) === 1,
     'a note arriving AFTER its own kind:5 is stored tombstoned');

  // The must-still-work half: a request from someone else is remembered under
  // THEIR pubkey and must never match this author's note.
  const other = sign({
    kind: 1, created_at: NOW - 5001, content: 'a stranger asked to delete this',
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  });
  await ingestEvent(db, finalizeEvent({ kind: 5, created_at: NOW - 4000, content: '', tags: [['e', other.id]] }, generateSecretKey()), emptyStats());
  await ingestEvent(db, other, emptyStats());
  ok((await count('select count(*)::int as n from events where id = $1 and deleted_at is null', [other.id])) === 1,
     'a kind:5 from a DIFFERENT author that arrived first does not tombstone the note');

  // Concurrent arrival: the indexer's `take` is fire-and-forget, so the two
  // reach the store at once. Run many pairs in parallel; the advisory lock is
  // what keeps every one of them tombstoned.
  const pairs = Array.from({ length: 40 }, (_, i) => {
    const n = sign({ kind: 1, created_at: NOW - 6000 - i, content: `race ${i}`, tags: [['k', 'podcast:guid']] });
    return [n, sign({ kind: 5, created_at: NOW - 3000, tags: [['e', n.id]] })];
  });
  await Promise.all(pairs.flatMap(([n, d], i) =>
    i % 2 ? [ingestEvent(db, d, emptyStats()), ingestEvent(db, n, emptyStats())]
          : [ingestEvent(db, n, emptyStats()), ingestEvent(db, d, emptyStats())]));
  const raced = await count('select count(*)::int as n from events where id = any($1::text[]) and deleted_at is not null',
    [pairs.map(([n]) => n.id)]);
  ok(raced === pairs.length, `every note raced against its own kind:5 ends tombstoned (${raced}/${pairs.length})`);
}

// --- a deletion naming someone else own note --------------------------------
const stranger = generateSecretKey();
const target = history[0];
const hostileDeletion = finalizeEvent({ kind: 5, created_at: NOW + 20, content: '', tags: [['e', target.id]] }, stranger);
relay.push(hostileDeletion);
await sleep(1200);
ok((await count('select count(*)::int as n from events where id = $1 and deleted_at is null', [target.id])) === 1,
   'a kind:5 from a DIFFERENT author cannot delete this author note');

// --- the socket drops, and ingestion has to come back -----------------------
//
// This is the one that matters, and it is why this file drives a real relay
// rather than pinning a predicate. The deployed indexer stalled for hours with
// no error anywhere: nostr-tools 2.19.4 defaults `enableReconnect` to false, so
// a dropped socket closed every subscription on that relay and deleted the
// relay from the pool. Core subscriptions are created once in `start()`;
// `subscribeTracked` returns early unless the tracked set changed, which needs
// events, which needs the sockets. Nothing in the process could break that
// loop, and `/health` said `{ok:true}` throughout.
//
// So: prove a reconnect happens, and prove ingestion RESUMES through it. The
// second half is the real assertion — a relay can be reconnected while its
// subscriptions are not re-fired, which looks healthy and indexes nothing.
ok(relay.connections() > 0, 'the indexer holds a connection before the drop');
const droppedFrom = relay.connections();
ok(relay.dropConnections() === droppedFrom, 'every client socket was terminated');
ok(relay.connections() === 0, 'the relay sees no client immediately after the drop');

await waitFor(
  async () => relay.connections() > 0,
  'the indexer reconnected on its own after the socket dropped',
  20_000, // nostr-tools backs off 10s before its first retry
);
ok(indexer.connectedRelays().connected.length === 1,
   'and the pool reports the relay connected, which is what /health reads');

const afterDrop = sign({
  kind: 1, created_at: NOW + 30, content: 'boost published after the socket dropped',
  tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
});
relay.push(afterDrop);
await waitFor(
  async () => (await count('select count(*)::int as n from events where id = $1', [afterDrop.id])) === 1,
  'INGESTION RESUMED: an event pushed after the drop reached Postgres',
  20_000,
);

// /health has to be able to tell the difference. A static {ok:true} could not,
// and that is why the stall went unnoticed.
const h = await indexer.health();
ok(h.relaysConnected === 1 && h.relaysConfigured === 1, 'health reports relay connectivity');
ok(h.relaysDown.length === 0, 'health names no relay as down while one is connected');
ok(h.relaysWithoutSubscriptions.length === 0,
   'health reports no connected-but-unsubscribed relay, the state that stalled the service');
ok(typeof h.indexedThrough === 'number' && h.indexedThrough > 0, 'health reports indexedThrough');
ok(h.subscriptions > 0, 'health reports live subscriptions');

indexer.stop();
await relay.close();

// --- 004_tracked_from_corpus.sql ---------------------------------------------
//
// The migration that clears what the loop left behind. It already ran on the
// empty database at the top of this file, which proves nothing, so it is run
// again here over a table seeded the way production looked: every pubkey the
// loop touched stamped `now()`, corpus and stranger alike.
{
  await db.query('truncate events, event_tags, profiles, tracked_pubkeys, live_heads cascade');
  const T = NOW - 30 * 86_400;
  const skA = generateSecretKey(), A = getPublicKey(skA);    // corpus author
  const skZ = generateSecretKey(), Z = getPublicKey(skZ);    // LNURL server
  const skL = generateSecretKey(), L = getPublicKey(skL);    // live host
  const skF = generateSecretKey(), F = getPublicKey(skF);    // future-dated note
  const skD = generateSecretKey(), D = getPublicKey(skD);    // deleted note
  const B = '1b'.repeat(32), C = '1c'.repeat(32), H = '1d'.repeat(32), X = '1e'.repeat(32);
  const at = (sk, tpl) => finalizeEvent({ content: '', tags: [], ...tpl }, sk);
  const deletedNote = at(skD, { kind: 1, created_at: T + 50, tags: [['k', 'podcast:guid']] });
  const seed = [
    at(skA, { kind: 1, created_at: T, tags: [['k', 'podcast:guid'], ['p', B]] }),
    // LATER than A's note, and must not count: a repost is not corpus.
    at(skA, { kind: 6, created_at: T + 100, tags: [['e', 'ef'.repeat(32)], ['p', C]] }),
    at(skZ, { kind: 9735, created_at: T + 200, tags: [['p', A]] }),
    at(skL, { kind: 30311, created_at: T + 300, tags: [['d', 's'], ['p', H, '', 'host']] }),
    at(skF, { kind: 1, created_at: NOW + 10 * 86_400, tags: [['k', 'podcast:guid']] }),
    deletedNote,
    at(skD, { kind: 5, created_at: T + 60, tags: [['e', deletedNote.id]] }),
  ];
  const { ingestEvent, emptyStats } = await import('../src/store.ts');
  for (const e of seed) await ingestEvent(db, e, emptyStats());
  ok((await count(`select count(*)::int as n from events where id = $1 and deleted_at is not null`, [deletedNote.id])) === 1,
     'seed: the kind:5 tombstoned its own note');

  // The state the loop left: everyone the old rule would have written, all "now".
  await db.query(
    `insert into tracked_pubkeys (pubkey, reason) select unnest($1::text[]), 'author'
     on conflict (pubkey) do update set seen_at = now()`,
    [[A, B, C, Z, L, H, F, D, X]],
  );

  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../migrations/004_tracked_from_corpus.sql', import.meta.url), 'utf8');
  const client = await db.connect();
  try {
    await client.query('begin');
    await client.query(sql);
    await client.query('commit');
  } finally {
    client.release();
  }

  const rows = new Map((await db.query(
    'select pubkey, extract(epoch from seen_at)::bigint as s from tracked_pubkeys',
  )).rows.map((r) => [r.pubkey, Number(r.s)]));
  const kept = (pk) => rows.has(pk);
  ok(kept(A) && kept(B), '004 keeps a corpus note\'s author and the pubkey it p-tags');
  ok(kept(L) && kept(H), '004 keeps a live activity\'s author and its p-tagged host');
  ok(kept(D), '004 keeps the author of a DELETED note - a tombstone does not un-see them');
  ok(!kept(C), '004 drops the stranger a repost p-tagged - the loop\'s own rows');
  ok(!kept(Z), '004 drops a zap receipt\'s LNURL-server author');
  ok(!kept(X), '004 drops a pubkey no stored event names at all');
  ok(rows.get(A) === T,
     `004 dates A by its NOTE (${T}), not by the later repost or the "now" the loop stamped (got ${rows.get(A)})`);
  ok(rows.get(H) === T + 300, '004 dates a p-tagged host by the event that tagged it');
  ok(kept(F) && rows.get(F) <= Math.floor(Date.now() / 1000) + 1,
     '004 clamps a future-dated event to now(), so it cannot pin a pubkey to the top of the window');
}

// --- the relay budget ---------------------------------------------------------
//
// nos.lol and relay.primal.net keep 20 subscriptions live per connection and
// answer the 21st with a NOTICE and an EOSE — so it looks open and never
// delivers. The indexer held 37, and opened a rebuilt group BESIDE the old one,
// so the whole tracked set went dead on those two relays at its first rebuild.
// This drives a FULL-size index — 5,000 tracked pubkeys, 2,000 watched notes —
// against a relay that enforces both limits the way they do, through a start
// and a rebuild of both dynamic groups.
{
  const { RELAY_SUB_CAP, MAX_REQ_BYTES, PLANNED_SUBS_PER_RELAY, trackedReqs, replyReqs } =
    await import('../src/indexer.ts');
  const hexN = (n, pad = '0') => n.toString(16).padStart(64, pad);
  // The bytes nostr-tools puts on the wire for one subscription.
  const reqBytes = (filters) => JSON.stringify(['REQ', 'sub:99999', ...filters]).length;

  ok(PLANNED_SUBS_PER_RELAY + 2 <= RELAY_SUB_CAP,
     `plan: ${PLANNED_SUBS_PER_RELAY} REQs per relay, plus a ping and a backfill page, fit under ${RELAY_SUB_CAP}`);
  const biggestTracked = Math.max(...trackedReqs(Array.from({ length: 5000 }, (_, i) => hexN(i))).map(reqBytes));
  const biggestReply = Math.max(...replyReqs(Array.from({ length: 2000 }, (_, i) => hexN(i))).map(reqBytes));
  ok(biggestTracked <= MAX_REQ_BYTES && biggestReply <= MAX_REQ_BYTES,
     `the largest REQs (tracked ${biggestTracked} B, replies ${biggestReply} B) fit MAX_REQ_BYTES`);
  ok(MAX_REQ_BYTES < 134_064, 'MAX_REQ_BYTES is under the 134,064-byte REQ that made nos.lol drop the socket');

  await db.query('truncate events, event_tags, profiles, tracked_pubkeys, indexer_state, live_heads cascade');
  await db.query(
    `insert into tracked_pubkeys (pubkey, reason, seen_at)
     select lpad(to_hex(g), 64, '0'), 'author', now() - make_interval(secs => g) from generate_series(1, 5000) g`,
  );
  await db.query(
    `insert into events (id, pubkey, kind, created_at, content, tags, sig)
     select lpad(to_hex(g), 64, '0'), repeat('a', 64), 1, $1::bigint - g, '', '[]'::jsonb, repeat('0', 128)
       from generate_series(1, 2000) g`,
    [NOW],
  );

  const capped = await startMockRelay([], { maxSubsPerConnection: RELAY_SUB_CAP, maxMessageBytes: 131_072 });
  const full = new Indexer(db, { ...cfg, relays: [capped.url()], profileRelays: [] });
  await full.start();
  await sleep(1000);

  // One pubkey in at the top (the oldest falls out) and one newer note: both
  // dynamic groups must rebuild on the next 300 ms tick — and the proof that
  // the rebuilt REQs are LIVE, not refused-but-answered, is the relay holding a
  // filter that names each newcomer.
  const newPubkey = hexN(1, 'c');
  const newNote = hexN(1, 'd');
  await db.query(`insert into tracked_pubkeys (pubkey, reason, seen_at) values ($1, 'author', now() + interval '1 second')`, [newPubkey]);
  await db.query(
    `insert into events (id, pubkey, kind, created_at, content, tags, sig) values ($1, $2, 1, $3, '', '[]'::jsonb, $4)`,
    [newNote, 'a'.repeat(64), NOW + 100, '0'.repeat(128)],
  );
  const liveNames = (key, value) => capped.liveFilters().some((f) => f[key]?.includes(value));
  await waitFor(async () => liveNames('authors', newPubkey) && liveNames('#p', newPubkey) && liveNames('#e', newNote),
    'both dynamic groups rebuilt, and the relay holds the newcomers LIVE (authors, #p and #e)');

  ok(capped.oversize() === 0, 'no REQ was big enough for the relay to drop the socket');
  ok(capped.refusals() === 0,
     `the relay refused NO REQ through start and rebuild (refused ${capped.refusals()}, peak ${capped.peakSubs()} live on one connection)`);
  ok(capped.peakSubs() <= PLANNED_SUBS_PER_RELAY + 2,
     `peak ${capped.peakSubs()} live subscriptions on the connection, never old and new together`);

  full.stop();
  await capped.close();
}

// --- a write that FAILS is tried again, never lost ------------------------
//
// Finding 16 (full-code review 2026-11-19). `take` marked the id seen BEFORE
// the write, so a write that failed left it marked and every later copy was
// skipped as a duplicate: the event was gone for the life of the process.
// Here the first two connections the indexer asks for fail, as a Postgres
// restart does, and the note has to land anyway — from the retry, since the
// one relay sends it once. Against the code before the fix the row never comes.
{
  let failConnects = 2;
  const flaky = new Proxy(db, {
    get(target, prop) {
      if (prop === 'connect') {
        return async (...args) => {
          if (failConnects > 0) { failConnects--; throw new Error('e2e: the connection was refused'); }
          return target.connect(...args);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const note = sign({
    kind: 1, created_at: NOW + 200, content: 'a boost written while Postgres was away',
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  });
  const lone = await startMockRelay([]);
  const retrying = new Indexer(flaky, { ...cfg, relays: [lone.url()], ingestRetryMs: 200 });
  await retrying.start();
  // Wait until the indexer's backfill reads have used up the failures — they
  // go through `query`, not `connect`, so only the note's write can fail.
  lone.push(note);
  await waitFor(async () => failConnects === 0, 'the note\'s first write failed (twice)', 10_000);
  await waitFor(
    async () => (await count('select count(*)::int as n from events where id = $1', [note.id])) === 1,
    'the note landed on a RETRY, though the relay sent it once',
    10_000,
  );
  retrying.stop();
  await lone.close();
}

// --- a relay that CLOSES what it cannot afford, and one that was down -------
//
// relay.damus.io meters what it DELIVERS per client IP (damus-io/noteguard
// `read_bandwidth`, 1,048,570 bytes a minute) and answers a REQ it cannot
// afford with CLOSED "rate-limited: ..." (`readBudget` in mock-relay.mjs). One
// core REQ with no `since` replays 1.42 MB of stored notes (measured on
// relay.primal.net, 2026-12-01). nostr-tools drops a CLOSED subscription; the
// pool told the indexer only when EVERY relay of a group had closed, so nothing
// noticed one relay's close, and the watchdog re-sent the same REQs every two
// minutes — `/health` named damus in `relaysWithoutSubscriptions` for as long
// as the process ran.
//
// Three relays: a healthy one, a budgeted one (CLOSED on replay), and one that
// refuses every connection at start and then comes back. Then the budgeted one
// drops its sockets and refuses the reconnect for a while — the acceptance
// check of the deploy: damus keeps a subscription after a reconnect.
{
  const { setState } = await import('../src/store.ts');
  await db.query('truncate events, event_tags, profiles, tracked_pubkeys, pi_queue, indexer_state, live_heads cascade');
  // Backfill pages through `querySync`, a separate path; marked done so only the
  // live subscriptions talk to these relays.
  for (const name of ['podcast-notes', 'boostagrams']) {
    await setState(db, `backfill:${name}`, { backfillDone: true, status: 'done' });
  }
  // Stored notes an hour and more old: 40 of ~1.2 KB is a replay six times the
  // budget below, so a REQ that asks for it from the start is always closed.
  const heavy = Array.from({ length: 40 }, (_, i) => sign({
    kind: 1, created_at: NOW - 3600 - i * 60, content: `old note ${i} ${'x'.repeat(1000)}`,
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  }));
  // Older than any retry window: only a REQ asked from the start gets it.
  const onlyOnDown = sign({
    kind: 1, created_at: NOW - 7200, content: 'only on the relay that was down at start',
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  });

  const healthy = await startMockRelay(heavy);
  const budgeted = await startMockRelay(heavy, { readBudget: { bytes: 8_000, perMs: 1_000 } });
  const wasDown = await startMockRelay([onlyOnDown]);
  wasDown.refuse(true);

  const urls = [healthy.url(), budgeted.url(), wasDown.url()];
  const three = new Indexer(db, { ...cfg, relays: urls, profileRelays: [], relayRetryMs: 200 });
  await three.start();

  await waitFor(async () => budgeted.budgetClosed() > 0, 'the budgeted relay CLOSED the replay it could not afford');
  await sleep(500);
  wasDown.refuse(false);

  const holdsCore = (relay) => relay.liveFilters().some((f) => f['#k']?.includes('podcast:guid'));
  await waitFor(async () => holdsCore(budgeted), 'the budgeted relay holds the core subscription LIVE again', 10_000);
  const retried = budgeted.reqLog().filter((r) => r.filters.some((f) => f['#k']));
  ok(retried.length >= 2 && typeof retried.at(-1).filters[0].since === 'number' && retried.at(-1).filters[0].since >= NOW - 3600,
     `the core REQ asked again after a CLOSED carries a recent \`since\`, not the whole replay (since ${retried.at(-1)?.filters[0].since})`);

  const fresh = sign({
    kind: 1, created_at: Math.floor(Date.now() / 1000), content: 'pushed only to the budgeted relay',
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  });
  budgeted.push(fresh);
  await waitFor(
    async () => (await count('select count(*)::int as n from events where id = $1', [fresh.id])) === 1,
    'an event pushed ONLY to the budgeted relay reached Postgres',
  );

  await waitFor(
    async () => (await count('select count(*)::int as n from events where id = $1', [onlyOnDown.id])) === 1,
    'the relay that refused connections at start was asked from the start once it came back',
    15_000,
  );

  // Subless clears and STAYS clear, over several watchdog ticks (300 ms each),
  // and the healthy relay is not re-asked for everything while that happens.
  // Core REQs only: the reply and tracked groups legitimately rebuild as notes
  // land, and only a watchdog rebuild sends the core group again.
  await waitFor(async () => (await three.health()).relaysWithoutSubscriptions.length === 0,
    'no relay is left connected without subscriptions');
  const coreReqs = (relay) => relay.reqLog().filter((r) => r.filters.some((f) => f['#k'])).length;
  const healthyCore = coreReqs(healthy);
  for (let i = 0; i < 4; i++) {
    await sleep(400);
    const h = await three.health();
    ok(h.relaysWithoutSubscriptions.length === 0 && h.relaysConnected === 3,
       `tick ${i + 1}: all three relays connected, none without subscriptions`);
    const perRelay = h.subscriptionsByRelay ?? {};
    ok(urls.every((u) => (perRelay[u] ?? 0) >= 2),
       `tick ${i + 1}: /health counts core and live open on every relay (${JSON.stringify(perRelay)})`);
  }
  ok(healthyCore === 1 && coreReqs(healthy) === healthyCore,
     `the healthy relay was asked for the core group once, and not again while the others recovered (${healthyCore}, then ${coreReqs(healthy)})`);

  // A reconnect: every socket dropped, the next connections refused, then back.
  budgeted.refuse(true);
  budgeted.dropConnections();
  await sleep(1_000);
  ok(!holdsCore(budgeted), 'the budgeted relay lost its subscriptions with its sockets');
  budgeted.refuse(false);
  await waitFor(async () => holdsCore(budgeted),
    'after a dropped connection and refused reconnects, the budgeted relay holds the core subscription again', 15_000);
  const afterReconnect = sign({
    kind: 1, created_at: Math.floor(Date.now() / 1000), content: 'pushed only to the budgeted relay after its reconnect',
    tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`]],
  });
  budgeted.push(afterReconnect);
  await waitFor(
    async () => (await count('select count(*)::int as n from events where id = $1', [afterReconnect.id])) === 1,
    'an event pushed ONLY to the budgeted relay after its reconnect reached Postgres',
  );
  await waitFor(async () => (await three.health()).relaysWithoutSubscriptions.length === 0,
    'no relay is left connected without subscriptions after the reconnect');

  three.stop();
  await healthy.close();
  await budgeted.close();
  await wasDown.close();
}

// --- a relay's CLOSED reason in the log --------------------------------------
//
// The reason is whatever JSON the relay sent. `String()` throws on
// `{"toString":1}`, and it ran inside `onclose`, before the re-ask.
{
  const { logText } = await import('../src/indexer.ts');
  let out;
  try { out = logText(JSON.parse('{"toString":1}')); } catch { out = undefined; }
  ok(typeof out === 'string', `logText does not throw on a reason a relay crafted (${out})`);
  const forged = logText('rate-limited\n[indexer] forged line\u2028\u202Eevil');
  ok(!/[\n\r\u2028\u2029\u202a-\u202e]/.test(forged), `logText keeps one line in one direction (${JSON.stringify(forged)})`);
  ok(logText('x'.repeat(500)).length === 200, 'logText keeps at most 200 characters');
}

// --- a relay that closes EVERY subscription is left to its own re-ask --------
//
// The watchdog rebuilds every subscription on every relay when one relay is
// connected and holds none. For a relay that CLOSED them, that rebuild sends it,
// at once and with no `since`, the same REQs it closed, and churns the healthy
// relays too. So a relay with a re-ask waiting is left to it. The re-ask wait
// here (3 s) is longer than ten watchdog ticks (300 ms), which is what makes
// the old rebuild visible: it would ask the healthy relay for the core group a
// second time.
{
  const healthy = await startMockRelay([]);
  const closer = await startMockRelay([], { readBudget: { bytes: 0, perMs: 1_000 } });
  const urls = [healthy.url(), closer.url()];
  const two = new Indexer(db, { ...cfg, relays: urls, profileRelays: [], relayRetryMs: 3_000 });
  const coreReqs = (relay) => relay.reqLog().filter((r) => r.filters.some((f) => f['#k']));
  await two.start();

  await waitFor(async () => coreReqs(closer).length === 1 && closer.budgetClosed() >= 2,
    'the closing relay CLOSED the core and live subscriptions');
  for (let i = 0; i < 6; i++) {
    await sleep(300);
    const h = await two.health();
    ok(h.relaysWithoutSubscriptions.includes(closer.url()) && !h.relaysWithoutSubscriptions.includes(healthy.url()),
       `tick ${i + 1}: /health names the closing relay, and only it, as holding no subscriptions`);
  }
  ok(coreReqs(healthy).length === 1,
     `the watchdog did not rebuild the healthy relay while the closing one waited on its re-ask (${coreReqs(healthy).length} core REQs)`);
  ok(coreReqs(closer).length === 1,
     `the closing relay was not asked again before its re-ask wait (${coreReqs(closer).length} core REQs)`);
  await waitFor(async () => coreReqs(closer).length >= 2, 'the closing relay is asked again after its wait', 5_000);
  ok(typeof coreReqs(closer)[1].filters[0].since === 'number',
     'that re-ask carries a `since`');

  two.stop();
  await healthy.close();
  await closer.close();
}

// --- a relay that holds boost notes only --------------------------------------
//
// relay.onlyboosts.social takes boosts and refuses every other kind, so it is
// asked for the core group and for nothing else: no tracked, reply or live REQ,
// and no backfill page. A note that both relays send is stored once.
{
  process.env.INDEX_API_KEY ??= 'check'; // config.ts does not load without one
  const { BOOST_RELAYS, DEFAULT_RELAYS, config } = await import('../src/config.ts');
  ok(BOOST_RELAYS.join() === 'wss://relay.onlyboosts.social' && config.boostRelays.join() === BOOST_RELAYS.join(),
     'relay.onlyboosts.social is the boost relay when INDEX_BOOST_RELAYS is unset');
  ok(!DEFAULT_RELAYS.some((r) => BOOST_RELAYS.includes(r)), 'and it is not one of the relays asked for every kind');

  await db.query('truncate events, event_tags, profiles, tracked_pubkeys, pi_queue, indexer_state, live_heads cascade');
  const boost = (content, at) => sign({
    kind: 1, created_at: NOW - at, content, tags: [['k', 'podcast:guid'], ['i', `podcast:guid:${FEED}`], ['t', 'boostagram']],
  });
  const onBoth = boost('on both relays', 300), onlyThere = boost('only on the boost relay', 200);
  const wide = await startMockRelay([onBoth]);
  const boosts = await startMockRelay([onBoth, onlyThere]);
  const beside = new Indexer(db, { ...cfg, relays: [wide.url()], boostRelays: [boosts.url(), `${wide.url()}/`], liveResubscribeMs: 300 });
  await beside.start();
  const stored = (e) => count('select count(*)::int as n from events where id = $1', [e.id]);
  await waitFor(async () => (await stored(onlyThere)) === 1, 'a boost that only the boost relay holds is stored');
  await waitFor(async () => (await stored(onBoth)) === 1, 'a boost that both relays hold is stored');
  const pushed = boost('pushed to both', 0);
  wide.push(pushed);
  boosts.push(pushed);
  await waitFor(async () => (await stored(pushed)) === 1, 'a new boost sent by both relays is stored');
  // The boost relay has this app's boosts first. A copy there that somebody broke
  // must not hide the good one: nostr-tools notes the id before it checks it. After
  // the backfill, which would bring the good copy in by another way.
  await waitFor(async () => (await count('select count(*)::int as n from indexer_state where backfill_done')) === 2, 'the backfill of both filters is done');
  const good = boost('good on the wide relay', 0);
  boosts.push({ ...good, content: 'broken on the boost relay' });
  await sleep(300);
  ok((await stored(good)) === 0, 'a broken copy from the boost relay is not stored');
  wide.push(good);
  await waitFor(async () => (await stored(good)) === 1, 'and it does not hide the good copy of another relay');

  // The other groups are open on the wide relay by now, so their absence on the
  // boost relay is a choice and not a race.
  const asks = (relay, test) => relay.reqLog().some((r) => r.filters.some(test));
  await waitFor(
    async () => asks(wide, (f) => f.authors) && asks(wide, (f) => f['#e']) && asks(wide, (f) => f.kinds?.includes(30311)),
    'the wide relay was asked for the tracked, reply and live groups',
  );
  await sleep(700);
  const reqs = boosts.reqLog().filter((r) => !r.subId.startsWith('forced-ping'));
  ok(reqs.length === 1 && JSON.stringify(reqs[0].filters.map((f) => Object.keys(f).sort().join())) === '["#k,kinds","#t,kinds"]'
     && reqs[0].filters.every((f) => f.kinds.join() === '1'),
     `the boost relay got ONE REQ, the core group (${JSON.stringify(reqs.map((r) => r.filters))})`);
  ok(asks(wide, (f) => f.until !== undefined), 'backfill pages the wide relay');
  const n = await count('select count(*)::int as n from events where kind = 1');
  ok(n === 4, `four notes in seven copies are four rows (${n})`);
  const h = await beside.health();
  ok(h.relaysConfigured === 2 && h.relaysConnected === 2 && h.boostOnlyConnected === 1 && h.subscriptionsByRelay[boosts.url()] === 1,
     `/health counts the boost relay, and a relay named in both lists once (${JSON.stringify(h.subscriptionsByRelay)})`);
  beside.stop();

  // The boost relay alone is up: an empty backfill page still proves nothing.
  await db.query('truncate indexer_state');
  wide.refuse(true);
  wide.dropConnections();
  const alone = new Indexer(db, { ...cfg, relays: [wide.url()], boostRelays: [boosts.url()] });
  await alone.start();
  await waitFor(async () => (await alone.health()).relaysConnected === 1, 'only the boost relay is connected');
  await sleep(1500);
  ok((await count(`select count(*)::int as n from indexer_state where backfill_done`)) === 0,
     'a connected boost relay does not make an unanswered backfill "complete"');
  alone.stop();
  await wide.close();
  await boosts.close();
}

await closePool();

// ---------------------------------------------------------------------------
// fingerprintOf — the tracked-set comparison that decides whether to rebuild
// ---------------------------------------------------------------------------
//
// This is the #301 leak. `trackedPubkeys` reads `order by seen_at desc`, so the
// ORDER churns every time an already-tracked pubkey posts while the membership
// barely moves. A digest that folded the list sequentially therefore differed on
// every 60-second tick, and the indexer tore down all 30 tracked subscriptions
// across every relay to rebuild the identical ones — 33 times in 39 minutes,
// about 4.6 MB of REQ payload each, into relays that were not draining it.
//
// Both halves are asserted, because either one alone is a bug: order-blind and
// it never rebuilds when it should; order-sensitive and it rebuilds when it
// should not.
{
  const set = Array.from({ length: 500 }, (_, i) => i.toString(16).padStart(64, '0'));

  ok(fingerprintOf(set) === fingerprintOf([...set]),
     'the same list gives the same fingerprint');

  // Exactly what `order by seen_at desc` does when one tracked pubkey posts
  // again: it moves to the front. Same members, same count, no rebuild wanted.
  const moved = [set[321], ...set.filter((_, i) => i !== 321)];
  ok(fingerprintOf(set) === fingerprintOf(moved),
     'moving one pubkey to the front does NOT change the fingerprint');

  ok(fingerprintOf(set) === fingerprintOf([...set].reverse()),
     'a fully reversed list does NOT change the fingerprint');

  // The case the digest exists for, and the reason it is not a length check:
  // one in, one out, count unchanged, membership different.
  const swapped = [...set.slice(1), 'f'.repeat(64)];
  ok(fingerprintOf(set) !== fingerprintOf(swapped),
     'one pubkey in and one out DOES change it, though the count is identical');

  ok(fingerprintOf(set) !== fingerprintOf(set.slice(0, -1)),
     'a shorter list changes it');

  // XOR alone lets a pair of equal hashes cancel; the sum is carried so a swap
  // that preserves the XOR still has to preserve the sum.
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  ok(fingerprintOf([a, a, b]) !== fingerprintOf([b, b, b]),
     'duplicate hashes do not cancel out of the digest');
}

console.log(`\n${checks} checks`);
if (failures) { console.error(`${failures} FAILED`); process.exit(1); }
console.log('ok');
