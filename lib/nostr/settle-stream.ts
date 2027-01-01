import { useApp } from '../store';
import { resolveStreamV4VRetrying, streamToEpisode, type NostrLiveStream } from './live-streams';

let starts = 0;

/**
 * The payee of a Nostr live show that is in the player already: `/live`, `/live/<npub>` and
 * `/stream/<naddr>` start the show first and read the relays after that. Call it right after the
 * start. It outlives the page that called it, because the show does too: the listener closes the
 * player or opens another page, and the show plays on in the bar. It stops when something else
 * plays, or the same show for another host, and at the next start of any show.
 *
 * `known`: the caller had a sure payee at the start, so there is nothing to ask.
 */
export async function settleStream(stream: NostrLiveStream, known = false): Promise<void> {
  const mine = ++starts;
  if (known) return;
  const payees = stream.payees.map((p) => p.pubkey).join();
  const cancelled = () => {
    const playing = useApp.getState().current?.episode;
    return mine !== starts || playing?.guid !== stream.id || playing.livePayeePubkeys?.join() !== payees;
  };
  const read = await resolveStreamV4VRetrying(stream, { cancelled });
  if (!cancelled()) useApp.getState().settleCurrentStream(streamToEpisode(stream, read));
}
