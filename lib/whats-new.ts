/**
 * The "What's new" note: a small card that tells a RETURNING visitor what
 * changed since their last visit (Chad, 2026-12-12: "when someone comes back
 * at first some kind of meaningful change we made maybe have a little what's
 * new pop-up ... nothing too detailed").
 *
 * To announce a change, ADD ONE ENTRY AT THE TOP of `WHATS_NEW` with a new
 * `id`. That is all: every device that saw an older entry (or used the app
 * before any entry existed) shows the new one once. Keep it short — a title
 * and two to four plain lines — and write it for BOTH brands: the Buddy site
 * shows the same words, so never name the app (`BRAND` is not imported here,
 * on purpose: this file is an import-free leaf that `check:whatsnew` loads
 * under plain Node).
 *
 * Only the NEWEST entry is ever shown. A device three entries behind sees the
 * newest one, not a stack of three: this is a nudge, not a changelog.
 *
 * Docs: docs/ui.md ("The What's new note"), docs/storage.md (`bmb:whats_new`).
 */

export interface WhatsNewEntry {
  /** Stored in `bmb:whats_new` once shown and closed. Never reuse or rename an
   *  id: a changed id shows the entry again on every device. */
  id: string;
  title: string;
  /** Two to four short lines, one idea each. Plain text. */
  lines: string[];
}

/** NEWEST FIRST. Add a new entry above the others. */
export const WHATS_NEW: readonly WhatsNewEntry[] = [
  {
    id: '2027-01-02-keep-my-place',
    title: 'Go on where you stopped, on any device',
    lines: [
      'Start an episode on your phone, and go on at the same place on your computer. Turn it on in Settings, Nostr: "My place in an episode".',
      'You need a Nostr sign-in with a signer that answers by itself, so not Amber. Only you can read the place, but others can see when you listen.',
      // Only the newest entry is shown, and the entry below was on the main site for some hours only: its two facts stay.
      'Also new there: My settings. Your theme, speeds, amounts and boost choices can be the same on all of your devices. You can turn it off.',
      'Streaming sats is per minute or per track now. If you had both on, it is per minute. Per track also pays that amount for each part of the talk. Change it in Settings, Wallet and payments.',
    ],
  },
  {
    id: '2027-01-01-settings-everywhere',
    title: 'Your settings on every device',
    lines: [
      'Signed in with Nostr? Your theme, speeds, amounts and boost choices can be the same on all of your devices.',
      'If two devices differ, the app asks which settings to use. Only you can read them.',
      'Some signers need a press first: SYNC NOW in Settings, Nostr. You can turn My settings off there too.',
      // Only the newest entry is shown, and the one below is of the same day and about sats.
      'Streaming sats is per minute or per track now. If you had both on, it is per minute. Per track also pays that amount for each part of the talk. Change it in Settings, Wallet and payments.',
    ],
  },
  {
    id: '2027-01-01-minute-or-track',
    title: 'Streaming sats: per minute or per track',
    lines: [
      'You stream sats per minute or per track now, not both. If you had both on, it is per minute.',
      '"Per track" is for shows that play music.',
      'It now also pays for the talk between the songs, the same amount for each part.',
      'If "Per track" is on for you, that starts by itself. You can change it in Settings, Wallet and payments.',
    ],
  },
  {
    id: '2026-12-12-new-tabs',
    title: 'A new look',
    lines: [
      'New tabs at the bottom: Home, Music, Podcasts, Live and Up Next.',
      'Music and Podcasts each have Following, Top and Library.',
      'Following shows what is new from the artists, albums and shows you follow.',
      'We build this in the open. Find a problem? Report a bug in the top right menu.',
    ],
  },
];

export type WhatsNewDecision =
  /** Show this entry; store its id when the card closes. */
  | { kind: 'show'; entry: WhatsNewEntry }
  /** Store this id now and show nothing: a first visit has nothing to compare. */
  | { kind: 'stamp'; id: string }
  | { kind: 'none' };

/**
 * What to do on this load.
 *
 * - `seen`: the id stored in `bmb:whats_new`, or null when the key is absent.
 * - `hasPast`: whether this device used the app before this load
 *   (`storage.hasPastUse()`: a `bmb:*` setting or record, not a cache).
 *
 * The rules:
 * 1. Up to date (`seen` is the newest id): nothing.
 * 2. No stored id and no past use: a NEW visitor. Everything is new to them,
 *    so "what changed" means nothing — store the newest id silently, so they
 *    see only the NEXT entry.
 * 3. No stored id but past use: a returning visitor from before this note
 *    existed. Show the newest.
 * 4. An older KNOWN id: show the newest.
 * 5. An UNKNOWN id: nothing, and keep it. It can be a newer build's entry
 *    (beta runs ahead of production; a rollback), and a nudge about an older
 *    change to somebody who already saw a newer one is noise.
 */
export function whatsNewDecision(
  seen: string | null,
  hasPast: boolean,
  entries: readonly WhatsNewEntry[] = WHATS_NEW,
): WhatsNewDecision {
  const newest = entries[0];
  if (!newest) return { kind: 'none' };
  if (seen === newest.id) return { kind: 'none' };
  if (seen === null) return hasPast ? { kind: 'show', entry: newest } : { kind: 'stamp', id: newest.id };
  if (entries.some((e) => e.id === seen)) return { kind: 'show', entry: newest };
  return { kind: 'none' };
}

/** Routes where the note never opens: a signer's return page, the admin page
 *  and the privacy policy. A path SEGMENT match, never a bare prefix. */
export const WHATS_NEW_SKIP_ROUTES: readonly string[] = ['/amber-callback', '/admin', '/privacy'];

export function whatsNewSkipsRoute(pathname: string): boolean {
  return WHATS_NEW_SKIP_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}
