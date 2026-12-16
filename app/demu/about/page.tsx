import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { DemuAboutPage } from '@/components/demu-about-page';
import { BRAND } from '@/lib/brand';

// How the /demu list is made, and who is on it (Chad, 2026-12-02): the artists
// who host their own music, in the words of "shining light on the people that
// host their own music", not of a rule list. Same shell as /demu.
export const metadata: Metadata = {
  title: `How the DeMu list is made — ${BRAND.displayName}`,
  description: 'DeMu is Decentralized Music from artists who host their own feed, on their own site, with their own wallet.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <DemuAboutPage />
      </main>
    </>
  );
}
