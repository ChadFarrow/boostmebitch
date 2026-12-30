import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { SettingsPage } from '@/components/settings/settings-page';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Settings — ${BRAND.displayName}`,
  description: 'How the app looks, what it pays, and what it sends to Nostr.',
  robots: { index: false },
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <SettingsPage group={null} />
    </>
  );
}
