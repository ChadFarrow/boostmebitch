import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { adminSectionsHere } from '@/lib/admin-gate';
import { adminHref, sectionOfPath, type AdminSectionId } from '@/lib/admin-sections';
import { BRAND } from '@/lib/brand';

type Props = { params: Promise<{ section: string }> };

const find = async ({ params }: Props) => sectionOfPath(adminHref((await params).section as AdminSectionId), adminSectionsHere());

export async function generateMetadata(props: Props): Promise<Metadata> {
  const s = await find(props);
  return { title: `${s ? `${s.label} — ` : ''}Admin — ${BRAND.displayName}` };
}

// <AdminShell> in the layout draws the section; an address this deploy has no section
// for is a 404.
export default async function Page(props: Props) {
  if (!(await find(props))) notFound();
  return null;
}
