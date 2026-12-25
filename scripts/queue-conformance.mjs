// Run the PC20-Nostr kind 10334 queue vectors against this app's reader and writer.
//
//   npm run check:queuevectors
//
// The vectors live in the spec's repo (`conformance/queue.test.mjs`), found at `../PC20-Nostr`
// beside this checkout or wherever `PC20_NOSTR_DIR` points, as `check:playlistconformance`
// finds its own. The adapter is `scripts/fixtures/queue-adapter.mjs`, over lib/queue-sync.ts.
//
// REPORTED, never gating (scripts/run-checks.mjs), and it exits 2 when the suite is absent.
//
// MEASURED AGAINST PC20-Nostr@8523c8a (the draft PC20-Nostr#55, 2026-12-25, 52 vectors): 50
// pass and 2 are skipped, 46 and 47, which are for an app that only SENDS add notes. A red
// against a later revision is the spec moving (a PR there, then a commit here); a red
// against this one is a regression.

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
