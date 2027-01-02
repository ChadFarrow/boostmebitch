// What a SAVE on this site may also send to Nostr, and the one test for it.
//
// Chad, 2026-12-20: "if someone makes a playlist or a clip, it automatically gets saved on
// Boost Me Bitch, but then somewhere in there we should have like a check box ... that also
// lets the user send it to Nostr, cause we shouldn't be just sending stuff to Nostr for the
// user". And on the box: "similar to how Fountain works. Like you click it on and then it
// just stays on". So:
//
//   - The save on our own site always works, with or without Nostr.
//   - Each type has ONE choice per account (`storage.nostrSend`), OFF until the person ticks
//     it. Once ticked it stays ticked for every next save, also after a reload, until they
//     untick it. No second question, no reminder.
//   - The box beside the type's SAVE and the type's row on Settings › Nostr show and change
//     that one value (`useNostrSend`, lib/use-nostr-send.ts; `<PostChoice>`).
//   - A type is OFFERED only where it can do something: its feature is on in this build and
//     this build writes its Nostr event. Signed out, and under the browser's own key for
//     playlists, there is no account to send as, so there is no box and no row.
//
// A NEW TYPE IS ONE LINE in `NOSTR_SEND_TYPES`, then one `maySendToNostr(type, npub)` (or
// `useNostrSend`) before its publish. Nothing else reads the storage key. Its row on Settings ›
// Nostr comes by itself, on None, also for somebody whose choice for all posts is My feed.
//
// THE PUBLIC RECORD OF A STREAMED PAYMENT IS NOT HERE (kind 3369, alpha only): it is a choice of
// three, `storage.streamRecordAs` (docs/value-playback.md).
//
// A YES IS FOR WHAT THE WORDS SAID. When a type begins to send something that more people see,
// it gets a NEW id, so that nobody's old yes covers it.
//
// CLIPS ARE NOT HERE since 2026-12-29: a clip is posted by a button once its video is made, and SAVE
// sends nothing. Their old ids (`clips`, `clipposts`, `clipvideos`) are read by nothing. Never use one again.
// docs/nostr.md, "What this app signs, and who asked".

import { IS_ALPHA } from './beta';
import { storage } from './storage';
import { COMMUNITY_PLAYLISTS_ON } from './curated-playlists';
import { NOSTR_PLAYLISTS_ON, NOSTR_PLAYLIST_POINTERS_ON } from './nostr-playlists-flag';

export interface NostrSendType {
  /** The storage key's part, and `data-choice` on its row. Never renamed: a saved yes lives under it. */
  id: string;
  /** Its plural name. In lower case it stands in the words of the choice for all posts. */
  label: string;
  /** Its name as a row of Settings › Nostr: "Playlists I save". */
  row: string;
  /** What goes out, in two or three words under that name. */
  what: string;
  /** The same in a sentence or two. */
  sends: string;
  /** False where this build cannot send the type: no row and no box. */
  offered: boolean;
}

export const NOSTR_SEND_TYPES = [
  {
    id: 'playlists',
    label: 'Playlists',
    row: 'Playlists I save',
    what: NOSTR_PLAYLIST_POINTERS_ON ? 'a link to the playlist' : 'a copy of the playlist',
    sends: NOSTR_PLAYLIST_POINTERS_ON
      ? 'PUBLISH and SAVE also tell Nostr apps about the playlist: a short public note, signed with your key, that points to its feed.'
      : 'PUBLISH and SAVE also send a public copy of the playlist, signed with your key. Each SAVE replaces it, also a change made to it in another app.',
    offered: COMMUNITY_PLAYLISTS_ON && (NOSTR_PLAYLISTS_ON || NOSTR_PLAYLIST_POINTERS_ON),
  },
] as const satisfies readonly NostrSendType[];

/** "What I post to Nostr" has one choice for all kinds. With boosts alone there is nothing to set all
 *  at once: that site keeps the row "When I boost". */
export const ONE_CHOICE: boolean = IS_ALPHA || NOSTR_SEND_TYPES.some((x) => x.offered);

export type NostrSendTypeId = (typeof NOSTR_SEND_TYPES)[number]['id'];

export function nostrSendType(id: NostrSendTypeId): NostrSendType {
  return NOSTR_SEND_TYPES.find((x) => x.id === id)!;
}

/** True when a save of this type may also go to Nostr for this account: offered, and ticked. */
export function maySendToNostr(id: NostrSendTypeId, npub: string | null | undefined): boolean {
  return nostrSendType(id).offered && storage.nostrSend.get(id, npub);
}
