'use client';

import { useState } from 'react';
import type { NostrIdentity } from '@/lib/nostr';
import { storage } from '@/lib/storage';
import { MenuRowFrame, RowChevron } from '../menu-row';
import { SignOutIcon } from '../icons';
import { ExportKeySection } from '../nostr-auth/export-key';
import { ReadingRow } from '../nostr-auth/nostr-settings';
import { useSignOut } from '../nostr-auth/use-sign-out';
import { ProfileEditor } from '../profile-editor';
import { Section } from './parts';

const KEY_IS_IN: Record<string, string> = {
  amber: 'Your key is in Amber',
  bunker: 'Your key is in your remote signer',
};

export function AccountGroup({ identity }: { identity: NostrIdentity }) {
  const [editing, setEditing] = useState(false);
  const [signOut, confirmEl] = useSignOut();
  const signer = storage.signer.get();
  return (
    <>
      <Section title="Account">
        <MenuRowFrame id="edit-profile" glyph="◆" label="Edit profile" value="Name, picture, Lightning address" onClick={() => setEditing(true)} trailing={<RowChevron />} />
        <MenuRowFrame id="my-boosts" glyph="⚡" glyphClass="text-bolt" label="My boosts" value="Your public boost page" href={`/npub/${identity.npub}`} trailing={<RowChevron />} />
      </Section>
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
      {editing && <ProfileEditor identity={identity} onClose={() => setEditing(false)} />}
    </>
  );
}
