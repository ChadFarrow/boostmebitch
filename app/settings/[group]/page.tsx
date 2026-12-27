import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppHeader } from '@/components/app-header';
import { SettingsPage } from '@/components/settings/settings-page';
import { BRAND } from '@/lib/brand';
import { SETTINGS_GROUPS, isSettingsGroup } from '@/lib/settings-groups';

type Params = { params: Promise<{ group: string }> };

// Static shells, one per group: the service worker keeps them for a start with no network
// (app/sw.js), so nothing here may depend on the visitor.
export const dynamicParams = false;
export const generateStaticParams = () => Object.keys(SETTINGS_GROUPS).map((group) => ({ group }));

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { group } = await params;
  const name = isSettingsGroup(group) ? SETTINGS_GROUPS[group] : 'Settings';
  return { title: `${name}, settings — ${BRAND.displayName}`, robots: { index: false } };
}

export default async function Page({ params }: Params) {
  const { group } = await params;
  if (!isSettingsGroup(group)) notFound();
  return (
    <>
      <AppHeader />
      <SettingsPage group={group} />
    </>
  );
}
