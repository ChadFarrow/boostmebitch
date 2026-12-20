'use client';

import { useApp } from '@/lib/store';
import { fmt } from '@/lib/format';
import { epKey, showShareUrl, targetWord } from '@/lib/util';
import type { Episode, Podcast } from '@/lib/types';
import { CopyLinkButton } from './copy-link-button';

/**
 * `[↗ AT 30:00]` — copies the link to this episode that STARTS at the second
 * the player is at now (`&t=<seconds>`, `showShareUrl`). Asked for by Chad on
 * 2026-12-12: "share a link from the site and have the show start at a certain
 * time … it starts at the 30-minute mark."
 *
 * A tile beside the plain episode SHARE rather than a "start at" checkbox that
 * changes what SHARE copies: every share in this app is one press, and a
 * checkbox is a second state a person has to read before they know which link
 * the other button copies. The label IS the time the link carries — it is
 * rendered from the same `positionSec` the URL is built from, so what the tile
 * reads is what lands on the clipboard.
 *
 * Renders NOTHING when it has no honest link to give:
 * - **the episode is not the one in the player.** `positionSec` belongs to
 *   `current`, so on another episode's page it is a different episode's place;
 * - **no guid** — `showShareUrl(show, undefined, t)` is the SHOW link, the trap
 *   `<ShareTargets>` documents;
 * - **a live item** — it has no timeline to start inside, and its guid goes
 *   away when the broadcast ends;
 * - **0:00** — that link is the plain episode link, already one tile over.
 */
export function ShareAtTimeButton({ podcast, episode }: { podcast: Podcast; episode: Episode }) {
  const current = useApp((s) => s.current);
  // Whole seconds, so the tile re-renders once a second rather than on every
  // `timeupdate` the store may ever carry.
  const sec = useApp((s) => Math.floor(s.positionSec));
  if (!episode.guid || episode.liveStatus) return null;
  if (!current || epKey(current.episode) !== epKey(episode)) return null;
  if (!(sec > 0)) return null;
  const at = fmt(sec);
  // "episode" or "track", as the SHARE tile beside it names it.
  const itemWord = targetWord('item', podcast).toLowerCase();
  return (
    <CopyLinkButton
      url={showShareUrl(podcast, episode.guid, sec)}
      title={`Copy link that starts this ${itemWord} at ${at}`}
      word={`AT ${at}`}
      className="tile"
    />
  );
}
