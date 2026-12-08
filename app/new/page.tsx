import { redirect } from 'next/navigation';

// /new was the New tab of layout E (2026-12-05 to 2026-12-08): its Episodes half
// is Podcasts now, its Music half (`?view=music`) Music › For you. A redirect, so
// an old link, a bookmark or a page the installed app kept still lands on the
// list it showed. `tabForPath` lights Podcasts on `/new` for the one frame
// before the redirect lands.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { view } = await searchParams;
  redirect(view === 'music' ? '/music/for-you' : '/podcasts');
}
