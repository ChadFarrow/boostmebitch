// Test files that several parts of one test need (videos that ffmpeg makes), made ONCE in a run
// of `npm run e2e`. The first part makes them, the others wait for them and read them. They
// stand in the run's own folder, and the runner deletes that at its end, so no old file can
// come into a later run. A script that runs by itself makes them for itself.
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** Longer than any maker needs. After it a part makes its own files, so a fault here costs time and no test. */
const WAIT_MS = 120_000;

const read = (dir) => Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n))]));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** `make(dir)` writes the files; the answer is `{ name: Buffer }` of all of them. */
export async function madeOnce(name, make) {
  const own = mkdtempSync(join(tmpdir(), `bmb-${name}-`));
  const run = process.env.BMB_E2E_RUN;
  const shared = run && basename(dirname(tmpdir())).startsWith(`be-${run}`) ? join(dirname(tmpdir()), `made-${name}`) : null;
  const claim = `${shared}.pid`;
  try {
    for (const end = Date.now() + WAIT_MS; shared && Date.now() < end;) {
      if (existsSync(shared)) return read(shared);
      try { writeFileSync(claim, String(process.pid), { flag: 'wx' }); break; } catch { /* another part makes them */ }
      // The runner may stop a part and run it again later: the claim of a dead one goes.
      let maker = 0;
      try { maker = Number(readFileSync(claim, 'utf8')); } catch { /* it went just now */ }
      if (maker && !alive(maker)) rmSync(claim, { force: true });
      await new Promise((r) => setTimeout(r, 200));
    }
    make(own);
    const files = read(own);
    // In one step, so nobody reads half of them. It fails when another part was first: these are as good.
    if (shared) try { renameSync(own, shared); } catch { /* theirs stay */ }
    return files;
  } finally { rmSync(own, { recursive: true, force: true }); }
}
