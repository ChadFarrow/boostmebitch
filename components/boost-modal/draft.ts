import type { MentionNpub } from '@/lib/nostr/mention-tags';
import type { GifPick } from '@/lib/gifs/pick';

/**
 * The boostagram a person typed and did not send, kept for its item until the
 * boost is paid (Apple HIG check 2026-12-10, finding 3; Chad, 2026-12-11:
 * "3 keep the text"). CANCEL, ×, Escape and a backdrop tap all close the boost
 * sheet with `onClose`, and the text was local state in the sheet, so it was
 * gone with no warning. Chad chose to KEEP it rather than ask "Discard
 * message?" on each close: nothing new on screen, and a reopen shows the words.
 *
 * - **Memory only, never `localStorage`.** A draft is a few minutes of typing;
 *   a reload drops it. It is not a `bmb:*` key, so it never reaches disk, a
 *   backup or another tab, and it holds nothing that is not on screen already.
 * - **Per item, per account.** The key is the show and the episode the sheet
 *   was opened for, so another item's sheet opens empty. The draft also names
 *   the npub that typed it (null signed out), and a different account never
 *   gets it back: a shared device must not hand one person's words, or the
 *   people they @mentioned, to the next.
 * - **The words, the mentions and the GIF together, or nothing.** A mention
 *   whose `@name` is not in the text is still tagged and notified
 *   (live-chat.tsx has the same rule), so the two never come back apart.
 * - **Deleted AT EVERY PRESS THAT SENDS — SEND (`go()`), RETRY
 *   (`retryFailed`), a one-leg RETRY — and put back only while no leg went
 *   out** (`settleDraft`, after each of them and after each leg check): a send
 *   that fails before its first leg, or whose every leg failed with a definite
 *   answer. A `?` leg counts as gone out (the wallet may have paid it). Not in
 *   a render effect: HIDE unmounts the sheet while the legs still go out, and
 *   a draft left behind came back beside an armed SEND, so one tap paid every
 *   recipient twice (review of #886; RETRY shows HIDE too, round 2).
 * - **The key follows the item AS SENT** (`sentView`), never props that move
 *   with a live show's songs, and a key that moves before the press takes its
 *   copy with it: one copy of the text at a time.
 * - **Bounded:** the oldest of more than `MAX_DRAFTS` is dropped.
 */
export interface BoostDraft {
  msg: string;
  mentions: MentionNpub[];
  gifPick: GifPick | null;
}

interface Stored extends BoostDraft {
  npub: string | null;
}

const MAX_DRAFTS = 20;
const drafts = new Map<string, Stored>();

/** The item a boost sheet is for: the show, and the episode when there is one. */
export function boostDraftKey(podcastId: number | string, episodeId?: number | string): string {
  return `${podcastId}|${episodeId ?? ''}`;
}

/** The draft for this item, typed by this account; null when there is none. */
export function readBoostDraft(key: string, npub: string | null | undefined): BoostDraft | null {
  const d = drafts.get(key);
  if (!d || d.npub !== (npub ?? null)) return null;
  return { msg: d.msg, mentions: d.mentions, gifPick: d.gifPick };
}

/** Keep the draft, or drop it when the sheet holds nothing to keep. */
export function saveBoostDraft(key: string, npub: string | null | undefined, draft: BoostDraft): void {
  drafts.delete(key);
  if (!draft.msg.trim() && !draft.gifPick && draft.mentions.length === 0) return;
  drafts.set(key, { ...draft, npub: npub ?? null });
  while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

export function clearBoostDraft(key: string): void {
  drafts.delete(key);
}
