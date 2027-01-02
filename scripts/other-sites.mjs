// Run a test of the app's own relay again as a build of other sites (`--site=<name>`), side by
// side: `e2e:ownrelay`, `e2e:ownlists` and `e2e:ownposts` do so at their end.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** One line per site in the checker `t`, with the whole output of a run that is not all green. */
export async function asOtherSites(t, script, sites, env = {}) {
  await Promise.all(sites.map((site) => new Promise((done) => {
    execFile(process.execPath, [...process.execArgv, fileURLToPath(script), `--site=${site}`], { env: { ...process.env, ONLY: '', ...env }, maxBuffer: 2 ** 26 }, (failed, out, err) => {
      const ok = !failed && /\n(\d+)\/\1 passed/.test(out);
      t.ok(`${site}: the same${ok ? '' : `\n${out}${err}`}`, ok);
      done();
    });
  })));
}
