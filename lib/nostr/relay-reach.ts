// WHICH RELAY DID NOT ANSWER — for the two halves of a NIP-46 sign-in.
// Pinned by `npm run check:relayreach` and `npm run e2e:bunkerrelays`; see
// docs/signers.md ("A relay that is down").
//
// THE REPORT (#1042, Chad, 2026-12-24, iPhone). He scanned his Bunker46's code
// and the sheet said "bunker connect failed". The link had ONE relay,
// offchain.pub, and it was down. The app knew that: nostr-tools 2.19.4 sends
// the first request with `Promise.any(pool.publish(relays))`, which rejects
// with an `AggregateError` holding one reason per relay. But WebKit gives that
// error an EMPTY message (V8 writes "All promises were rejected"), so
// `getErrorMessage` had nothing to show and fell back to its own words.
//
// IMPORT-FREE: the check loads this file under plain Node.

const SHOWN_HOSTS = 3;
const HOST_MAX = 60;

/** The host (and port) of a relay address, and nothing else of it: a path or a
 *  query can hold a token. The link is a third party's text, so it is capped. */
export function relayHost(url: string): string {
  let host = '';
  try { host = new URL(url).host; } catch { /* not an address */ }
  return host ? host.slice(0, HOST_MAX) : 'an address that is not valid';
}

function list(hosts: string[]): string {
  const shown = hosts.slice(0, SHOWN_HOSTS);
  const more = hosts.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0];
}

/**
 * Is this reason a relay's own "no", rather than no answer? nostr-tools wraps
 * the words of an `OK false` in a plain `Error`. A connect that fails rejects
 * with a bare string, an address the browser will not open with a
 * `DOMException` (its `name` is not `Error`), and a publish nobody confirmed
 * with `publish timed out`.
 */
function relaySaidNo(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'Error'
    && !/^publish timed out$|^relay connection /i.test(reason.message);
}

/**
 * The sentence for a request that NO relay of the link took, or null when `e`
 * is any other failure (a signer's own words, a timeout), which keeps its text.
 *
 * `relays` is the list the request was published to, in that order: nostr-tools
 * makes one promise per entry, so `errors[i]` belongs to `relays[i]`. The
 * relay's own reason is not quoted; only that it refused.
 */
export function noRelayText(e: unknown, relays: readonly string[]): string | null {
  const errors = (e as { errors?: unknown } | null | undefined)?.errors;
  if (!(e instanceof Error) || !Array.isArray(errors) || !relays.length) return null;
  const silent: string[] = [];
  const refused: string[] = [];
  relays.forEach((url, i) => {
    if (errors[i] === 'duplicate url') return;
    const host = relayHost(url);
    if (!silent.includes(host) && !refused.includes(host)) (relaySaidNo(errors[i]) ? refused : silent).push(host);
  });
  const word = (n: number) => (n === 1 ? 'relay' : 'relays');
  return [
    silent.length ? `No answer from the ${word(silent.length)} ${list(silent)}.` : '',
    refused.length ? `The ${word(refused.length)} ${list(refused)} refused the request.` : '',
    silent.length + refused.length === 1 ? 'Your signer’s link has no other relay.' : '',
    'Check your connection. If it is fine, choose another relay in your signer and make a new link.',
  ].filter(Boolean).join(' ');
}

/**
 * Which relays a new `nostrconnect://` pairing should name, from the connects
 * already under way (`connects`: address → its connect).
 *
 * WHY. Clave connects to EVERY relay in the URI, with a 10 s timeout, before it
 * acks. One dead relay there holds the ack back, and on an iPhone the switch
 * back to this page suspends Clave before it is sent: the sign-in hangs with
 * the other relay up (measured in September and November 2026, docs/signers.md).
 *
 * `must` is never left out: a Clave pairing cannot complete without its own
 * relay. Another relay is left out only when `must` ANSWERED and the other one
 * failed, or was still silent `graceMs` later, or at `maxMs` (relay.powr.build
 * itself can take 2.5 s, and a dead relay must not stay in the code for that).
 * The grace counts from that answer, never from the start: on a slow network
 * both relays are late, and a clock from the start left a healthy one out by a
 * few ms. With no answer from `must` by `maxMs` — a phone with no network — the
 * full list stands.
 *
 * It resolves as soon as the answer cannot change, so a healthy pair costs the
 * connect of the other relay and no more: `must` can take seconds and is not
 * waited for then.
 */
export function relaysThatAnswer(
  connects: ReadonlyMap<string, Promise<unknown>>,
  must: string,
  { graceMs = 1_000, maxMs = 3_000 }: { graceMs?: number; maxMs?: number } = {},
): Promise<string[]> {
  const all = [...connects.keys()];
  const others = all.filter((url) => url !== must);
  return new Promise((resolve) => {
    const up = new Set<string>();
    const down = new Set<string>();
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(graceTimer);
      clearTimeout(maxTimer);
      resolve(up.has(must) ? all.filter((url) => url === must || up.has(url)) : all);
    };
    const look = () => {
      if (others.every((url) => up.has(url)) || down.has(must)) finish();
      else if (up.has(must)) {
        if (others.every((url) => up.has(url) || down.has(url))) finish();
        else graceTimer ??= setTimeout(finish, graceMs);
      }
    };
    const maxTimer = setTimeout(finish, maxMs);
    for (const [url, connect] of connects) {
      connect.then(() => { up.add(url); look(); }, () => { down.add(url); look(); });
    }
  });
}
