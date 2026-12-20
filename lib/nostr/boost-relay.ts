/**
 * The relays that get boost notes and nothing else: this one and `OWNER_RELAY`.
 *
 * `relay.onlyboosts.social` is Reed's: a central store of podcast boosts that
 * feeds onlyboosts.social, so a note sent there shows on that site at once
 * instead of when its collector finds it on another relay (Chad, 2026-12-19).
 *
 * NEVER put it in `DEFAULT_RELAYS`. Its write policy (github.com/ReedBTC/onlyboosts,
 * relay/policy/policy.py) refuses ordinary notes, reposts, clips, playlists (30333)
 * and every zap receipt but the OnlyBoosts bot's, so each of those would carry a
 * relay that always says no. A REPLY to a podcast note it would take, and keep as a
 * boost: the inherited `i` tag and the `e` tag are all that it asks for (measured with
 * its `decide()`, 2026-12-19). `DEFAULT_RELAYS` also drives the reads, the NIP-05
 * file and the site's kind:10002.
 *
 * IMPORT-FREE on purpose (`scripts/import-free.mjs`): `check:boostrelay` loads it.
 */
export const BOOST_NOTE_RELAY = 'wss://relay.onlyboosts.social';

/**
 * Chad's own relay. He wants a copy of every boost note of his apps there (2026-12-19).
 *
 * It takes a note only from a key on its whitelist: his own and the site keys he
 * added. It refuses the note of any other listener, which is normal here too.
 * It is his personal relay, so it is no default and no zap receipt goes there:
 * `/api/nostr/zap-receipt-sign` signs for anybody who asks.
 */
export const OWNER_RELAY = 'wss://chadf.nostr1.com';

const BESIDE = [BOOST_NOTE_RELAY, OWNER_RELAY] as const;

/**
 * The relays a boost note goes to BESIDE `relays`.
 *
 * `exact`: somebody named the list, so it is the whole list. That is a test on its
 * local relay (117 test notes reached public relays in 2026-11), or a person's
 * `bmb:relays` override for a note under their OWN key. The site path never reads
 * that override: such a note goes to `DEFAULT_RELAYS`, and here too.
 *
 * Beside, never in, the list: `resolvePublishRelays` caps at 20, and one more
 * relay pushed into a full list would drop one of the person's own. A relay
 * that the person already lists is left out, so the note is not sent there twice.
 */
export function boostRelaysBeside(relays: readonly string[], exact: boolean): string[] {
  if (exact) return [];
  const listed = new Set(relays.map((url) => url.trim().replace(/\/+$/, '').toLowerCase()));
  return BESIDE.filter((url) => !listed.has(url));
}
