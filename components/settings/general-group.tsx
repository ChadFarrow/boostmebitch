'use client';

import { useState } from 'react';
import { useApp } from '@/lib/store';
import { MenuRowFrame, RowChevron } from '../menu-row';
import { NewBadgeRow } from '../new-badge-toggle';
import { MutedAccountsSection } from '../nostr-auth/muted-accounts';
import { SpamRow } from '../spam-toggle';
import { ThemeRow } from '../theme-toggle';
import { Section, UnderRow } from './parts';

export function GeneralGroup() {
  const muted = useApp((s) => s.mutedPubkeys.size);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Section title="Look">
        <ThemeRow />
        <NewBadgeRow />
      </Section>
      <Section title="What you see">
        <SpamRow />
        <MenuRowFrame
          id="muted"
          glyph="⊖"
          glyphClass="text-bone"
          label="Muted accounts"
          value={muted === 0 ? 'None' : `${muted} ${muted === 1 ? 'account' : 'accounts'}`}
          onClick={muted > 0 || open ? () => setOpen(!open) : undefined}
          expanded={open}
          controls="settings-muted"
          trailing={muted > 0 || open ? <RowChevron open={open} /> : undefined}
        />
        {open && <div id="settings-muted"><UnderRow><MutedAccountsSection /></UnderRow></div>}
      </Section>
    </>
  );
}
