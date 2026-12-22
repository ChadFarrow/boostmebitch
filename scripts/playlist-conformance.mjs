// Run the PC20-Nostr kind 32333 playlist vectors against this app's reader.
//
//   npm run check:playlistconformance
//
// The vectors live in the spec's repo (`conformance/playlists.test.mjs`), found
// at `../PC20-Nostr` beside this checkout or wherever `PC20_NOSTR_DIR` points,
// as `check:conformance` finds the favorites suite. The adapter they drive is
// `scripts/fixtures/playlists-adapter.mjs`, a shim over lib/playlist-pointer.ts
// and `playlistFeedFacts`.
//
// REPORTED, never gating (scripts/run-checks.mjs), and it exits 2 when the suite
// is absent. A checkout older than PC20-Nostr#62 has the vectors at kind 30333.
//
// MEASURED AGAINST PC20-Nostr@f41f1c4 (2026-12-21, 12 vectors): 12 pass. A red
// against a later spec revision is the spec moving (a PR there, then a commit
// here); a red against this one is a regression.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = process.env.PC20_NOSTR_DIR ?? path.resolve('..', 'PC20-Nostr');
const suite = path.join(dir, 'conformance', 'playlists.test.mjs');

if (!existsSync(suite)) {
  console.error(
    `playlist conformance: ${suite} not found.\n`
    + 'Set PC20_NOSTR_DIR to a checkout of ChadFarrow/PC20-Nostr main.',
  );
  process.exit(2);
}

const head = spawnSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout?.trim() || 'unknown';
console.log(`playlist conformance: spec ${head}`);
const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', suite], {
  stdio: 'inherit',
  env: { ...process.env, PC20_PLAYLISTS_ADAPTER: path.resolve('scripts/fixtures/playlists-adapter.mjs') },
});
process.exit(r.status ?? 1);
