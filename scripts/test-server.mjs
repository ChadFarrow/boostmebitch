// `npm run e2e:server -- dev|start [next's own flags]`: the app server for a test. It is
// `next` with scripts/no-public-relays.mjs preloaded, so no route of it can post to
// BoostBox, podping, Podcast Index's hub, a webhook or a relay (docs/testing.md).
//
//   npm run e2e:server -- dev -p 3000
//   npm run build && npm run e2e:server -- start -p 3417 -H 127.0.0.1
//
// Give a test's own values on the command line, as before (`SITE_NOSTR_SK=<throwaway>`):
// they stay. The values that SEND or SIGN and are only in `.env.local` are set to empty,
// which Next keeps over the file. That is the first lock; the preload is the second one.
//
// A script that starts its own server spawns `next` itself with `testServerEnv(env)`.

import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** What makes a server send, sign as the site, or write to the sites' shared database. */
export const SENDING_ENV = [
  'SITE_NOSTR_SK', 'BOOSTBOX_URL', 'BOOSTBOX_API_KEY', 'GITHUB_BUG_TOKEN', 'GITHUB_ARCHIVE_TOKEN',
  'PLAYLIST_ARCHIVE_API', 'COMMUNITY_PI_NOTIFY', 'PI_NOTIFY_API', 'COMMUNITY_PODPING', 'PODPING_ENDPOINT_URL', 'PODPING_BEARER_TOKEN',
  'COMMUNITY_DB_URL',
];

/** `env` for a fenced `next` process. */
export function testServerEnv(env) {
  const guard = new URL('./no-public-relays.mjs', import.meta.url).href;
  return {
    ...Object.fromEntries(SENDING_ENV.map((k) => [k, ''])),
    ...env,
    BMB_TEST_SERVER: '1',
    NEXT_TELEMETRY_DISABLED: '1',
    NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import ${guard}`.trim(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args[0] !== 'dev' && args[0] !== 'start') {
    console.error('Usage: npm run e2e:server -- dev|start [-p <port>] [-H <host>]');
    process.exit(2);
  }
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', ...args], { env: testServerEnv(process.env), stdio: 'inherit' });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
