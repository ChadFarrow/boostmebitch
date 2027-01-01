'use client';

import { useState, useSyncExternalStore } from 'react';
import { IS_ALPHA } from '@/lib/beta';
import { sparkBackupOn } from '@/lib/nostr';
import { plainPress, putStep } from '@/lib/page-step';
import { useApp } from '@/lib/store';
import { subscribeNostrSettings } from '@/lib/storage';
import { settingsHref } from '@/lib/settings-groups';
import { useWalletChange } from '@/lib/use-wallet-change';
import { pickRail } from '@/lib/v4v/boost';
import { DefaultAmounts } from '../boost-modal/default-amounts';
import { MenuRowFrame, RowChevron } from '../menu-row';
import { NwcBackupRow } from '../nostr-auth/nostr-settings';
import { useKnownBackup } from '../spark-backup-switch';
import { MissedRow, StreamRate, StreamedRow } from '../streaming-settings';
import { Section } from './parts';

const RAIL_NAME = { nwc: 'NWC', spark: 'Spark', webln: 'WebLN' } as const;

/** The wallet that pays now, by name, or null. No balance: the header shows it, and each more
 *  reader of it is one more connection to the wallet (docs/wallets.md). */
export function useWalletName(): string | null {
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1), { railPref: true });
  const rail = pickRail();
  return rail ? RAIL_NAME[rail] : null;
}

export function WalletGroup() {
  const identity = useApp((s) => s.identity);
  const restoring = useApp((s) => s.walletRestoring);
  const setWalletOpen = useApp((s) => s.setWalletOpen);
  const wallet = useWalletName();
  return (
    <>
      <Section title="Wallet">
        <MenuRowFrame
          id="wallet"
          glyph="⚡"
          glyphClass="text-bolt"
          label={wallet ? `${wallet} wallet` : restoring ? 'Your wallet is connecting…' : 'Connect a wallet'}
          value={wallet ? 'Balance, top up, switch wallet, disconnect' : 'To boost, and to stream sats while you listen'}
          onClick={() => setWalletOpen(true)}
          trailing={<RowChevron />}
        />
        {identity && wallet === 'NWC' && <NwcBackupRow npub={identity.npub} />}
        {identity && wallet === 'Spark' && <SparkBackupLink npub={identity.npub} />}
      </Section>
      {/* The one link to it: the podcast search box takes an npub, and nobody has their own to hand. */}
      {identity && (
        <Section title="Your boosts">
          <MenuRowFrame id="my-boosts" glyph="⚡" glyphClass="text-bolt" label="My boosts" value="Your public boost page" href={`/npub/${identity.npub}`} trailing={<RowChevron />} />
        </Section>
      )}
      <Section title="While you listen">
        <StreamRate hasWallet={!!wallet || restoring} />
        <StreamedRow npub={identity?.npub} />
        {IS_ALPHA && <MissedRow npub={identity?.npub} />}
      </Section>
      <Section title="Amounts to start with">
        <DefaultAmounts />
      </Section>
    </>
  );
}

/** The switch is in Nostr: it is something the app sends there. This row says how it stands. */
function SparkBackupLink({ npub }: { npub: string }) {
  const on = useSyncExternalStore(subscribeNostrSettings, () => sparkBackupOn(npub), () => true);
  const known = useKnownBackup(npub);
  return (
    <MenuRowFrame
      id="spark-backup-link"
      glyph="◆"
      label="Wallet backup"
      value={`${on ? (known ? 'On.' : 'On, but this device knows of no backup of this wallet.') : 'Off.'} Its switch is in Nostr.`}
      valueWarn={on && !known}
      href={settingsHref('nostr')}
      onClick={(e) => { if (plainPress(e)) putStep(settingsHref('nostr'), { path: settingsHref('wallet'), label: 'wallet' }); }}
      trailing={<RowChevron />}
    />
  );
}
