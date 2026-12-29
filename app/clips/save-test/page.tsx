import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppHeader } from '@/components/app-header';
import { SaveVideoTest } from '@/components/clips/save-video-test';
import { BRAND } from '@/lib/brand';
import { CLIPS_ON } from '@/lib/clips-flag';

// `/clips/save-test`: a TEST page, not a feature (Chad, 2026-12-29). It answers one question:
// can a phone make the video file of a clip by itself, and how fast? Alpha only, no link to it
// from any page, and it goes away when SAVE VIDEO is on the clip page.

export const metadata: Metadata = {
  title: `Save video test — ${BRAND.displayName}`,
  robots: { index: false, follow: false },
};

export default function Page() {
  if (!CLIPS_ON) notFound();
  return (
    <>
      <AppHeader />
      <main className="max-w-2xl mx-auto px-safe pt-8 pb-8">
        <SaveVideoTest />
      </main>
    </>
  );
}
