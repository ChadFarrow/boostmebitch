// Run the PC20-Nostr kind 32334 queue vectors against this app's reader and writer.
//
//   npm run check:queuevectors
//
// The vectors live in the spec's repo (`conformance/queue.test.mjs`), found at `../PC20-Nostr`
// beside this checkout or wherever `PC20_NOSTR_DIR` points, as `check:playlistconformance`
// finds its own. The adapter is `scripts/fixtures/queue-adapter.mjs`, over lib/queue-sync.ts.
//
// REPORTED, never gating (scripts/run-checks.mjs), and it exits 2 when the suite is absent.
//
// MEASURED AGAINST PC20-Nostr@10db8ee (the draft PC20-Nostr#55, 2026-12-25, 65 vectors): 53
// pass and 3 are skipped, 46, 47 and 54, which are for an app that only SENDS add notes.
// RED, not built yet: 55 to 59, 64 and 65 (add notes, kind 8334, which this app does not read)
// and 61 and 62: what plays is first is done in the store (lib/store.ts, `e2e:queueorder`),
// not in `plan`. Any other red against this revision is a
// regression; a red against a later one is the spec moving (a PR there, then a commit here).

import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = process.env.PC20_NOSTR_DIR ?? path.resolve('..', 'PC20-Nostr');
const suite = path.join(dir, 'conformance', 'queue.test.mjs');

if (!existsSync(suite)) {
  console.error(`queue conformance: ${suite} not found.\nSet PC20_NOSTR_DIR to a checkout of ChadFarrow/PC20-Nostr that has PR #55.`);
  process.exit(2);
}

const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', suite], {
  stdio: 'inherit',
  env: { ...process.env, PC20_QUEUE_ADAPTER: path.resolve('scripts/fixtures/queue-adapter.mjs') },
});
process.exit(r.status ?? 1);
