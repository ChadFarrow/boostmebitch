// A minimal NIP-01 relay, in-process, for exercising the indexer wiring.
//
// CLAUDE.md's note about check:readtrust applies here too: the arithmetic and
// the predicates can be pinned pure, but "does a subscription actually deliver
// an event into the database" needs a relay to talk to. Relays on the public
// internet are the wrong thing to test against - they are slow, they rate
// limit, and they cannot be made to replay a deletion on command.
//
// Implements only what the indexer uses: REQ with kinds / authors / #tag
// filters and `until`+`limit` paging, EVENT, EOSE, CLOSE.
//
// It tracks live subscription ids per connection, which is not decoration: a
// client routes an incoming EVENT by the subscription id it names, and drops
// one it does not recognise. A mock that pushes under an invented id looks like
// a relay that delivers nothing.

import { WebSocketServer } from 'ws';

/**
 * `opts.maxSubsPerConnection` reproduces what nos.lol and relay.primal.net do
 * past their limit, as measured on 2026-09-19: the REQ gets a NOTICE "ERROR:
 * too many concurrent REQs" AND its stored matches AND an EOSE — and is never
 * registered, so no live event ever reaches it. A client sees an open
 * subscription. `opts.maxMessageBytes` reproduces nos.lol closing the whole
 * socket on an oversized REQ.
 *
 * `opts.readBudget` ({ bytes, perMs }) models relay.damus.io's read throttle
 * (damus-io/noteguard `read_bandwidth`, 1,048,570 bytes a minute): one byte
 * bucket for the whole server — damus keys it per client IP, so a reconnect
 * does not refill it — charged with the wire size of every EVENT delivered,
 * refilled at `bytes` per `perMs`. A REQ opened on a bucket under 512 bytes
 * gets `CLOSED "ERROR: rate-limited: ..."` and is dropped, as in noteguard's
 * source. A subscription whose next event the bucket cannot cover is CLOSED
 * too: the source only stops such a replay, but one probe of the live relay on
 * 2026-12-01 got a CLOSED 1.3 s into a large one, and either way the REQs
 * opened after it find the bucket empty. `bytes: 0` closes every REQ.
 *
 * `refuse(true)` answers every new WebSocket upgrade 503 while it is set, as
 * damus did while it was "down"; open sockets stay.
 */
export async function startMockRelay(events = [], opts = {}) {
  let refusing = false;
  const wss = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    verifyClient: (_info, cb) => (refusing ? cb(false, 503) : cb(true)),
  });
  const store = [...events];
  // ws -> Map<subId, filters[]>
  const subs = new Map();
  let delivered = 0;
  let reqs = 0;
  let refusals = 0;
  let oversize = 0;
  let peakSubs = 0;
  let budgetClosed = 0;
  // Every REQ as received, so a check can read what was asked (a `since`).
  const reqLog = [];

  const budget = opts.readBudget ? { tokens: opts.readBudget.bytes, at: Date.now() } : null;
  const refill = () => {
    if (!budget) return Infinity;
    const now = Date.now();
    budget.tokens = Math.min(opts.readBudget.bytes, budget.tokens + ((now - budget.at) / opts.readBudget.perMs) * opts.readBudget.bytes);
    budget.at = now;
    return budget.tokens;
  };
  const BUDGET_REASON = 'ERROR: rate-limited: read bandwidth budget exhausted (mock)';
  /** Deliver one event under the budget, or CLOSE the subscription. */
  const deliver = (ws, subId, event) => {
    const msg = JSON.stringify(['EVENT', subId, event]);
    if (budget && refill() < msg.length) {
      subs.get(ws)?.delete(subId);
      budgetClosed++;
      ws.send(JSON.stringify(['CLOSED', subId, BUDGET_REASON]));
      return false;
    }
    if (budget) budget.tokens -= msg.length;
    ws.send(msg);
    delivered++;
    return true;
  };

  // `port: 0` means the OS picks one, and it is only knowable once the server
  // is listening. Await that here rather than making every caller remember to.
  await new Promise((resolve) => wss.once('listening', resolve));

  wss.on('connection', (ws) => {
    subs.set(ws, new Map());
    ws.on('close', () => subs.delete(ws));
    ws.on('message', (raw) => {
      if (opts.maxMessageBytes && raw.length > opts.maxMessageBytes) {
        oversize++;
        ws.terminate();
        return;
      }
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const [type, subId, ...filters] = msg;
      if (type === 'CLOSE') { subs.get(ws)?.delete(subId); return; }
      if (type !== 'REQ') return;
      reqs++;
      reqLog.push({ at: Date.now(), subId, filters });

      if (budget && refill() < 512) {
        budgetClosed++;
        ws.send(JSON.stringify(['CLOSED', subId, BUDGET_REASON]));
        return;
      }

      const bySub = subs.get(ws);
      if (bySub && opts.maxSubsPerConnection && !bySub.has(subId) && bySub.size >= opts.maxSubsPerConnection) {
        refusals++;
        ws.send(JSON.stringify(['NOTICE', 'ERROR: too many concurrent REQs']));
      } else {
        bySub?.set(subId, filters);
        peakSubs = Math.max(peakSubs, bySub?.size ?? 0);
      }
      for (const filter of filters) {
        const matched = store
          .filter((e) => matches(e, filter))
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, filter.limit ?? 500);
        for (const e of matched) {
          if (!deliver(ws, subId, e)) return;
        }
      }
      ws.send(JSON.stringify(['EOSE', subId]));
    });
  });

  return {
    url: () => `ws://127.0.0.1:${wss.address().port}`,
    /** Publish to every live subscription whose filter matches, the way a relay
     *  pushes a new event to the clients that asked for it. */
    push(event) {
      store.push(event);
      for (const [ws, bySub] of subs) {
        if (ws.readyState !== ws.OPEN) continue;
        for (const [subId, filters] of [...bySub]) {
          if (!filters.some((f) => matches(event, f))) continue;
          deliver(ws, subId, event);
        }
      }
    },
    /** Push under EVERY live subscription regardless of its filter - a relay
     *  answering a question nobody asked. Used to prove the ingest kind check
     *  is a rule and not just a restatement of the subscription filter. */
    pushUnsolicited(event) {
      store.push(event);
      for (const [ws, bySub] of subs) {
        if (ws.readyState !== ws.OPEN) continue;
        for (const subId of bySub.keys()) {
          ws.send(JSON.stringify(['EVENT', subId, event]));
          delivered++;
        }
      }
    },
    delivered: () => delivered,
    /** REQs received, refused for the per-connection limit, and closed for size. */
    reqs: () => reqs,
    refusals: () => refusals,
    oversize: () => oversize,
    /** The most subscriptions one connection has held LIVE at once. */
    peakSubs: () => peakSubs,
    /** Subscriptions closed by `readBudget` (at open or mid-delivery). */
    budgetClosed: () => budgetClosed,
    /** Every REQ received: `{ at, subId, filters }`. */
    reqLog: () => reqLog,
    /** While true, every new WebSocket upgrade is refused with 503. */
    refuse(on) { refusing = on; },
    /** Every filter currently registered live, across connections. */
    liveFilters: () => [...subs.values()].flatMap((bySub) => [...bySub.values()].flat()),
    /** How many clients are connected right now. */
    connections: () => subs.size,
    /**
     * Kill every client socket WITHOUT closing the server, so the port stays
     * put and a reconnecting client finds the same url.
     *
     * `wss.close()` is the wrong tool for that: it frees the port, and the
     * server was opened on `port: 0`, so a replacement would come back on a
     * different one and the client would be reconnecting to nothing. The whole
     * point of this helper is to reproduce the ONE failure that stalled the
     * deployed indexer — a dropped socket, same relay, still there.
     *
     * `terminate()` rather than `close()`: a clean close handshake is the easy
     * case, and an abrupt drop is what a load balancer or an idle timeout
     * actually does.
     */
    dropConnections() {
      let n = 0;
      for (const ws of subs.keys()) { try { ws.terminate(); n++; } catch { /* already gone */ } }
      subs.clear();
      return n;
    },
    close: () => new Promise((r) => wss.close(r)),
  };
}

function matches(event, filter) {
  if (filter.ids && !filter.ids.includes(event.id)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (typeof filter.until === 'number' && event.created_at > filter.until) return false;
  if (typeof filter.since === 'number' && event.created_at < filter.since) return false;
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith('#')) continue;
    const name = key.slice(1);
    if (!event.tags.some((t) => t[0] === name && values.includes(t[1]))) return false;
  }
  return true;
}
