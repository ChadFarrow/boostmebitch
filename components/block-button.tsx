'use client';
import type { ReactNode } from 'react';
import { nip19 } from 'nostr-tools';
import { shortNpub } from '@/lib/nostr';
import { useApp } from '@/lib/store';

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * MUTE, wherever the app shows what another person wrote (docs/nostr.md,
 * "Muting a person"). The user reads "mute", never "block" (Chad, 2026-12-21);
 * near a player the text says WHO, because a bare "mute" is the sound. It asks through the one dialog in the layout
 * (`<BlockHost>`), signed in or not.
 *
 * Renders nothing for the viewer's own key, and nothing without a key: a clip
 * whose maker hid their name carries none, and a control that cannot name its
 * target must not be offered.
 */
export function BlockButton({
  pubkey,
  name,
  className = 'btn-mini min-h-6 min-w-6',
  children = '⊖ mute',
}: {
  pubkey: string | null | undefined;
  name: string;
  className?: string;
  children?: ReactNode;
}) {
  const askBlock = useApp((s) => s.askBlock);
  const own = useApp((s) => !!pubkey && s.identity?.pubkey === pubkey);
  if (!pubkey || own || !HEX64.test(pubkey)) return null;
  return (
    <button
      type="button"
      // A row or a card around it may be a control of its own.
      onClick={(e) => { e.stopPropagation(); askBlock({ pubkey, name }); }}
      className={className}
      aria-haspopup="dialog"
      aria-label={`Mute ${name}`}
      title={`Mute ${name}`}
      data-block={pubkey}
    >
      {children}
    </button>
  );
}

/**
 * What stands where a muted person's own page, playlist, clip or stream was.
 * It says why the place is empty and carries the way back. The short npub says whom
 * UNMUTE takes off the list: a broadcast can name a host who never confirmed it.
 * `who` ends the button's word where something plays (UNMUTE HOST).
 */
export function BlockedNotice({ pubkey, who, children }: { pubkey: string; who?: 'HOST' | 'MAKER'; children: ReactNode }) {
  const unmutePubkey = useApp((s) => s.unmutePubkey);
  return (
    <div className="card p-3 flex flex-wrap items-center gap-3 text-sm" data-blocked-notice={pubkey} role="status">
      <p className="min-w-0 flex-1 basis-48 text-bone/80">
        {children}
        {HEX64.test(pubkey) && <span className="block mt-1 font-mono text-xs text-muted">{shortNpub(nip19.npubEncode(pubkey))}</span>}
      </p>
      <button type="button" className="btn-ghost btn-compact" onClick={() => unmutePubkey(pubkey)}>UNMUTE{who ? ` ${who}` : ''}</button>
    </div>
  );
}
