'use client';

import type { ReactNode } from 'react';
import { useFlash } from '@/lib/use-flash';
import { ShareIcon } from './icons';

const COPIED_FLASH_MS = 1800;

/**
 * "SHARE" → copies `url`, flashes "COPIED" for ~1.8 s, reverts.
 *
 * Shared because `components/lists.tsx` and `components/fullscreen-player.tsx`
 * each had a private `ShareButton` doing exactly this, and the copies had
 * already produced two different links for the same show: one built
 * `new URL(origin + pathname)` and set a `podcast` search param, the other
 * interpolated `${origin}/?podcast=`. Those agree only while the app is served
 * from `/`, and they disagree silently everywhere else.
 *
 * URL BUILDING STAYS AT THE CALL SITE. The fullscreen player's is genuinely
 * different — a live stream shares as `/live/<npub>`, not as a podcast link —
 * so this component takes a finished string and owns only the copy interaction
 * and the chrome. A caller with nothing to share passes `null` and renders
 * nothing, which is what both originals did via an early return.
 *
 * The timeout is cleared on unmount, which NEITHER original did: both could
 * reset the flash after the component was gone. Harmless in React 18 (the
 * warning was removed) but a real leak of a pending timer, and the fullscreen
 * player unmounts on every collapse. That fix now lives in `useFlash`
 * (lib/use-flash.ts), which the wallet panels and the key export share.
 */
export function CopyLinkButton({
  url,
  title,
  word = 'SHARE',
  className = 'btn-ghost',
  icon,
}: {
  /** Finished URL to copy. `null` renders nothing. */
  url: string | null;
  /** Tooltip + accessible name, e.g. "Copy link to this show". */
  title: string;
  /**
   * The visible word. Defaults to the ACTION ("SHARE"), which is right
   * wherever the surface has one thing to share. Where two of these sit in one
   * cluster the caller passes the TARGET instead — `targetWord` (`lib/util.ts`)
   * — for the same reason the hearts do: two buttons reading SHARE side by
   * side say nothing about which link each copies, and the difference is
   * invisible until someone opens what you sent them. `title` spells out the
   * whole action either way, so the accessible name never gets shorter.
   */
  word?: string;
  className?: string;
  /**
   * The mark beside the word. Defaults to the share mark. A button that copies
   * something other than a share link passes its own, so two of these side by
   * side do not look like two SHARE buttons (Chad, 2026-11-25, of a playlist's
   * SHARE and RSS tiles).
   */
  icon?: ReactNode;
}) {
  const [copied, flash] = useFlash<'ok' | 'failed'>(COPIED_FLASH_MS);

  if (!url) return null;

  async function onClick() {
    try {
      await navigator.clipboard.writeText(url!);
      flash('ok');
    } catch {
      // Clipboard blocked (insecure context, denied permission). There is no
      // recovery to offer, but a button that does NOTHING is indistinguishable
      // from one that worked — so the failure flashes in the same slot, for
      // the same time, and then the button reads SHARE again.
      flash('failed');
    }
  }

  const flashWord = copied === 'ok' ? 'COPIED' : copied === 'failed' ? 'COPY FAILED' : null;
  return (
    <button onClick={onClick} className={className} title={title} aria-label={title}>
      {icon ?? <ShareIcon />}{' '}
      {/* The word that is PAINTED. Hidden from the accessibility tree: the
          button's name is `title`, so this text was never part of it. */}
      <span aria-hidden>{flashWord ?? word}</span>
      {/* The live region holds the FLASH and nothing else, so the flash is
          announced, not only painted — and a word that changes on its own
          is not. `[↗ AT 30:00]` (`<ShareAtTimeButton>`) ticks once a second
          while the episode plays; inside the region it was read aloud every
          second (review of #898). It also stops "SHARE" being announced
          when the flash reverts. `sr-only`, not `hidden`: a region that is
          not rendered announces nothing. Always mounted, because a region
          inserted together with its text is not reliably announced. */}
      <span role="status" className="sr-only">{flashWord ?? ''}</span>
    </button>
  );
}
