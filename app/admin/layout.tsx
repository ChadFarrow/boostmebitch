import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { AdminShell } from '@/components/admin/admin-shell';
import { adminCollecting, adminPageOn, adminSectionsHere } from '@/lib/admin-gate';
import { BRAND } from '@/lib/brand';

// The admin dashboard: a place of its own, not a page of the listener site (Chad,
// 2026-12-18: "Admin should be a dashboard for backend stuff"). The root layout hides
// its tab bar, player, hero and footer on these routes (<ListenerChrome>).
//
// The SHELL draws every section, from the address, so a section stays mounted while
// Chad moves around the menu and a return to it signs nothing. The pages below only
// decide which addresses exist.
export const metadata: Metadata = {
  title: `Admin — ${BRAND.displayName}`,
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  if (!adminPageOn()) notFound();
  return (
    <>
      <AdminShell sections={adminSectionsHere()} collecting={adminCollecting()} />
      {children}
    </>
  );
}
