/**
 * The ONE relay that gets boost notes and nothing else.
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
 * The relay a boost note goes to BESIDE `relays`, or null.
 *
 * `exact`: somebody named the list, so it is the whole list. That is a test on its
 * local relay (117 test notes reached public relays in 2026-11), or a person's
 * `bmb:relays` override for a note under their OWN key. The site path never reads
 * that override: such a note goes to `DEFAULT_RELAYS`, and here too.
 *
 * Beside, never in, the list: `resolvePublishRelays` caps at 20, and a fifth
 * relay pushed into a full list would drop one of the person's own. A person
 * who already lists it gets null, so the note is not sent there twice.
 */
export function boostRelayBeside(relays: readonly string[], exact: boolean): string | null {
  if (exact) return null;
  const same = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase() === BOOST_NOTE_RELAY;
  return relays.some(same) ? null : BOOST_NOTE_RELAY;
}
