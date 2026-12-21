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
//   - The box beside the type's SAVE and the switch on "Posting to Nostr" (the account menu)
//     show and change that one value (`useNostrSend`, lib/use-nostr-send.ts).
//   - A type is OFFERED only where it can do something: its feature is on in this build and
//     this build writes its Nostr event. Signed out, and under the browser's own key for
//     playlists, there is no account to send as, so there is no box and no switch.
//
// A NEW TYPE IS ONE LINE in `NOSTR_SEND_TYPES`, then one `maySendToNostr(type, npub)` (or
// `useNostrSend`) before its publish. Nothing else reads the storage key. Clips came here from
// their own key, `bmb:clip_nostr:<npub>` (#987): `storage.nostrSend` still reads an account's
// saved choice there until the first change writes the new key, so a person who ticked it
// before the move finds it ticked.
// docs/nostr.md, "What this app signs, and who asked".

import { storage } from './storage';
import { COMMUNITY_PLAYLISTS_ON } from './curated-playlists';
import { NOSTR_PLAYLISTS_ON, NOSTR_PLAYLIST_POINTERS_ON } from './nostr-playlists-flag';
import { CLIP_EVENTS_ON } from './clips-flag';

export interface NostrSendType {
  /** The storage key's part, and `data-nostr-send` on the switch. Never renamed: a saved yes lives under it. */
  id: string;
  /** The switch's label on "Posting to Nostr". */
  label: string;
  /** The switch's glyph: one character, in the menu's glyph cell. */
  glyph: string;
  /** What goes out, in one short line, while it is on. */
  sends: string;
  /** False where this build cannot send the type: no switch and no box. */
  offered: boolean;
}

export const NOSTR_SEND_TYPES = [
  {
    id: 'playlists',
    label: 'Playlists',
    glyph: '♫',
    sends: NOSTR_PLAYLIST_POINTERS_ON
      ? 'PUBLISH and SAVE also tell Nostr apps about the playlist: a short public note, signed with your key, that points to its feed.'
      : 'PUBLISH and SAVE also send a public copy of the playlist, signed with your key. Each SAVE replaces it, also a change made to it in another app.',
    offered: COMMUNITY_PLAYLISTS_ON && (NOSTR_PLAYLISTS_ON || NOSTR_PLAYLIST_POINTERS_ON),
  },
  {
    id: 'clips',
    label: 'Clips',
    glyph: '✂', // the menu draws ScissorsIcon instead (SEND_ICONS in account-menu.tsx)
    sends: 'SAVE also sends the clip to your relays with your Nostr name. A clip with a hidden name is never sent.',
    offered: CLIP_EVENTS_ON,
  },
] as const satisfies readonly NostrSendType[];

export type NostrSendTypeId = (typeof NOSTR_SEND_TYPES)[number]['id'];

export function nostrSendType(id: NostrSendTypeId): NostrSendType {
  return NOSTR_SEND_TYPES.find((x) => x.id === id)!;
}

/** True when a save of this type may also go to Nostr for this account: offered, and ticked. */
export function maySendToNostr(id: NostrSendTypeId, npub: string | null | undefined): boolean {
  return nostrSendType(id).offered && storage.nostrSend.get(id, npub);
}
