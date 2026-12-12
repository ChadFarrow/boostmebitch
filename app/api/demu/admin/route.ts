import { getDemuRoster } from '@/lib/pi';
import { hidesAdminRoutes } from '@/lib/demu-admin-api';

// The DeMu tab of /admin (lib/demu-admin.ts): every generator tag on the /demu
// roster, grouped, each album under its tag, with Chad's red X's. The handlers
// are shared with the New music tab (`/api/new-music/admin`), because both save
// into the same `demu_hides` rows: lib/demu-admin-api.ts has the guard order,
// the answers and the reasons.

export const runtime = 'nodejs';
// With no list anywhere the roster waits up to 8 s, then the database. The refresh that runs
// after an answer is a rebuild (~5 s) at most.
export const maxDuration = 60;

export const { GET, POST } = hidesAdminRoutes({ limitKey: 'demu:admin', name: 'DeMu', roster: getDemuRoster });
