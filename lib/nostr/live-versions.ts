// IMPORT-FREE LEAF. `check:liveversions` loads this file under plain Node
// (`node --experimental-strip-types`), so it may import nothing, not even a
// type: see scripts/import-free.mjs. `LiveVersion` below is the structural
// slice of a nostr-tools `Event` this file reads, so an `Event` passes as one.

/** The fields of one kind:30311 version that the address and the merge read. */
export interface LiveVersion {
  id: string;
  pubkey: string;
  created_at: number;
  tags: string[][];
}

/** The NIP-33 address a kind:30311 event belongs to. A `d` tag is optional, and
 *  the event id stands in when it is absent — the same fallback the index's own
 *  query makes, so the two sides agree about what one broadcast is. */
export function streamAddrOf(e: LiveVersion): string {
  return `${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1] ?? e.id}`;
}

/**
 * Fold kind:30311 versions into `into`, keeping the NEWEST per address —
 * WHATEVER ITS STATUS. Returns `into`.
 *
 * The status test belongs AFTER this, never before it, and that order is the
 * whole point of the function. A broadcast is replaceable: its `ended` version
 * is how the host takes it off the air, and it can only do that if it is in the
 * set when the newest version is chosen. Filter first and an `ended` version
 * never meets the `live` one it replaces, so whichever `live` copy any source
 * still holds wins.
 *
 * That is what shipped. Measured 2026-12-05 on Stream Road's "New Music Nudge
 * Unit": broadcast `b932be87` went `live` at 14:21:43 UTC and `ended` at
 * 14:23:43 when the host restarted the stream as `cb73deec`. The read index
 * serves the newest `live`-or-`planned` version per address (it never stores
 * an `ended` one as a head), so it kept handing over 14:21:43. Every relay held
 * 14:23:43 `ended` — but `<NostrLiveStreams>` merged what each source had
 * already SHAPED, and shaping drops `ended`, so the relays' answer arrived with
 * that broadcast simply missing. `/live` showed the restarted show twice, both
 * LIVE, for up to `LIVE_FRESH_SECS`, and the dead one played nothing.
 *
 * Ties keep the version already held (a strict `>`), as every copy of this
 * merge in the app always has.
 */
export function keepNewestVersions<E extends LiveVersion>(
  into: Map<string, E>,
  events: Iterable<E>,
): Map<string, E> {
  for (const e of events) {
    const addr = streamAddrOf(e);
    const held = into.get(addr);
    if (!held || e.created_at > held.created_at) into.set(addr, e);
  }
  return into;
}
