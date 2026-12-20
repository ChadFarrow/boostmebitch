'use client';

// What ⚡ ZAP opens on YOUR OWN playlist (Chad, 2026-12-20: "I know you cannot zap
// yourself, but … can we still show the zap button just so I know that it is pulling
// that information in?"). Information only: this file imports no payment code, so there
// is no amount, no Send and no path that pays. docs/money-boosts.md, "A playlist
// maker's ZAP".

import { ModalShell } from '../modal-shell';
import type { MakerRead } from './maker-read';

export function OwnZapInfo({ read, playlistTitle, onClose }: {
  /** The settled read of the maker's own kind:0, the one that pays for everybody else. */
  read: MakerRead;
  playlistTitle: string;
  onClose: () => void;
}) {
  const address = read.state === 'found' ? read.lud16 || read.lud06 : undefined;
  return (
    <ModalShell onClose={onClose} label="Zaps for your playlist" className="p-4 [--modal-pad:1rem] max-w-sm w-full" closeButton>
      <header className="mb-3 pr-8">
        <h3 className="font-display text-lg">⚡ Zaps for your playlist</h3>
        <p className="text-xs text-muted mt-1 break-words"><bdi>{playlistTitle}</bdi></p>
      </header>
      {/* One region, always rendered: the read can land while the box is open (WCAG 4.1.3). */}
      <div role="status" className="space-y-3 text-sm" data-own-zap={read.state}>
        {read.state === 'reading' && <p className="text-muted">Reading the Lightning address from your Nostr profile…</p>}
        {read.state === 'unread' && <p>Could not read your Nostr profile: the relays did not answer. Close this and try again.</p>}
        {read.state === 'none' && (
          <>
            <p>Nobody can zap this playlist: your Nostr profile has no Lightning address. Other people see no ZAP button here.</p>
            <p className="text-bone/80">Add a Lightning address to your Nostr profile, and the button comes by itself.</p>
          </>
        )}
        {address && (
          <>
            <p>This is your playlist, so you cannot zap it. Other people can, and their zaps go to:</p>
            <p className="border border-bone/30 px-3 py-2 font-mono break-all" data-own-zap-address><bdi>{address}</bdi></p>
            <p className="text-xs text-muted">This is the Lightning address on your Nostr profile. We did not check that it can receive zaps.</p>
          </>
        )}
      </div>
    </ModalShell>
  );
}
