'use client';

import type { NostrIdentity } from '@/lib/nostr';
import { storage } from '@/lib/storage';
import { MenuRowFrame } from '../menu-row';
import { SignOutIcon } from '../icons';
import { ExportKeySection } from '../nostr-auth/export-key';
import { ReadingRow } from '../nostr-auth/nostr-settings';
import { useSignOut } from '../nostr-auth/use-sign-out';
import { Section } from './parts';

const KEY_IS_IN: Record<string, string> = {
  amber: 'Your key is in Amber',
  bunker: 'Your key is in your remote signer',
};

export function AccountGroup({ identity }: { identity: NostrIdentity }) {
  const [signOut, confirmEl] = useSignOut();
  const signer = storage.signer.get();
  return (
    <>
      <Section title="Key">
        {signer === 'local'
          ? <ExportKeySection />
          : <MenuRowFrame id="key" glyph="⚿" label={KEY_IS_IN[signer ?? ''] ?? 'Your key is in your browser extension'} value="This app never sees it." />}
        <ReadingRow npub={identity.npub} />
      </Section>
      <Section title="This device">
        <MenuRowFrame id="signout" glyph={<SignOutIcon />} label="Sign out" onClick={() => void signOut()} />
      </Section>
      {confirmEl}
    </>
  );
}
