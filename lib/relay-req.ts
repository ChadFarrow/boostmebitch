/**
 * One REQ to one relay from the SERVER, on Node's own WebSocket (`reqOnce`).
 * `lib/most-favorited-server.ts` counts kind:10333 with it.
 *
 * Not the nostr-tools pool: 2.19.4 leaks a MessagePort per message in Node
 * (docs/nostr.md, "The yielded MessagePort"), and a count reads thousands of
 * events. Not browser code either: Node's WebSocket takes a `headers` init, which
 * is how a socket names itself (rule 17); a browser's does not.
 *
 * Its only import is `nostr-tools/pure`, so `check:relayreq` loads the shipping
 * function under `node --experimental-strip-types` and drives it against a local
 * relay that misbehaves on purpose.
 */
import { verifyEvent, type Event } from 'nostr-tools/pure';

/** How much one relay may cost one query. A cap reached is "did not answer". */
export type ReqLimits = {
  /** The whole query, from the connect to the last event. */
  waitMs: number;
  /** Events kept; at the cap the query stops. */
  maxEvents: number;
  /** Characters of every text message and bytes of every binary one, together; past it the query stops. */
  maxBytes: number;
  /** One message longer than this is skipped, not parsed. */
  maxMessageBytes: number;
};

type OpenSocket = new (url: string, init?: { headers: Record<string, string> }) => WebSocket;

/**
 * One REQ to one relay, closed at EOSE, at a cap, or after `limits.waitMs`. `eose` is
 * true only when the relay said it sent everything: a timeout, an error, a CLOSED or a
 * cap is "did not answer", never "holds nothing". Each event is checked for its kind,
 * `accept` and its signature before it counts. `headers` go on the connect: the caller
 * names the socket there with `BRAND.userAgent` (rule 17), and leaves them out for a
 * relay that refuses the header (relay.damus.io).
 */
export function reqOnce(
  url: string,
  filter: Record<string, unknown>,
  kind: number,
  { limits, headers, accept = () => true }: { limits: ReqLimits; headers?: Record<string, string>; accept?: (e: Event) => boolean },
): Promise<{ events: Event[]; eose: boolean }> {
  return new Promise((resolve) => {
    const events: Event[] = [];
    let bytes = 0;
    let settled = false;
    let ws: WebSocket | undefined;
    const finish = (eose: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // Already closed.
      }
      resolve({ events, eose });
    };
    const timer = setTimeout(() => finish(false), limits.waitMs);
    try {
      ws = headers ? new (WebSocket as unknown as OpenSocket)(url, { headers }) : new WebSocket(url);
    } catch {
      finish(false);
      return;
    }
    // A binary frame counts against `maxBytes` too, by its byteLength: skipping it
    // uncounted let a relay stream binary forever under the cap (review of #854).
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      try {
        ws?.send(JSON.stringify(['REQ', 'mf', filter]));
      } catch {
        finish(false);
      }
    };
    ws.onmessage = (m: MessageEvent) => {
      if (settled) return;
      const data: unknown = m.data;
      bytes += typeof data === 'string' ? data.length : data instanceof ArrayBuffer ? data.byteLength : limits.maxMessageBytes;
      if (bytes > limits.maxBytes) return finish(false);
      if (typeof data !== 'string' || data.length > limits.maxMessageBytes) return;
      let d: unknown;
      try {
        d = JSON.parse(data);
      } catch {
        return;
      }
      if (!Array.isArray(d) || d[1] !== 'mf') return;
      if (d[0] === 'EOSE') return finish(true);
      if (d[0] === 'CLOSED') return finish(false);
      if (d[0] !== 'EVENT') return;
      const e = d[2] as Event;
      let good = false;
      try {
        good = !!e && typeof e === 'object' && e.kind === kind && accept(e) && verifyEvent(e);
      } catch {
        good = false;
      }
      if (!good) return;
      events.push(e);
      if (events.length >= limits.maxEvents) finish(false);
    };
    ws.onerror = () => finish(false);
    ws.onclose = () => finish(false);
  });
}
