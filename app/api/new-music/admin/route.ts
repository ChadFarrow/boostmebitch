import { getNewMusicRoster } from '@/lib/pi';
import { hidesAdminRoutes } from '@/lib/demu-admin-api';

// The New music tab of /admin: every album of the /music New list (every host,
// value block only), grouped by generator tag, with the SAME red X's as the DeMu
// tab (Chad, 2026-12-08: "a New music list in /admin, so you can red X spam
// there too"). An X saved here hides the album on /music AND on /demu, because
// both lists read every row of `demu_hides`. lib/demu-admin-api.ts has the guard
// order, the answers and the reasons.

export const runtime = 'nodejs';
// With no list anywhere the request waits for a rebuild, which reads ~28 MB from Podcast
// Index and asks the value questions, as /api/new-music does.
export const maxDuration = 60;

export const { GET, POST } = hidesAdminRoutes({ limitKey: 'new-music:admin', name: 'New music', roster: getNewMusicRoster });
