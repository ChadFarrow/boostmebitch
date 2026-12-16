// Run the PC20-Nostr kind 30333 playlist vectors against this app's reader.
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
// is absent: the spec is PC20-Nostr#60, open on its branch `spec/playlists-30333`,
// so a checkout of the spec's `main` has no playlist vectors yet.
//
// MEASURED AGAINST PC20-Nostr@cc992c7 (2026-12-16, 10 vectors): 10 pass. A red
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
    + 'It is on PC20-Nostr branch spec/playlists-30333 (PR #60) until that merges; set PC20_NOSTR_DIR to a checkout of it.',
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
