// A browser's memory, read from /proc, for `e2e:dlmemory` and `e2e:dlprobe`.
//
// Linux only. PSS (`/proc/<pid>/smaps_rollup`), not RSS: a shared page is split
// between the processes that map it, so the sum over a browser's processes does
// not count it twice. A browser is a process TREE (Chrome's renderers, WebKit's
// web and network processes), so `sampleTree` walks every descendant of the
// root it is given, by parent pid, at each sample: a renderer that starts in
// the middle of a case is counted from the sample after it starts.
import { existsSync, readFileSync, readdirSync } from 'node:fs';

export const MB = 1_000_000;

export const procAvailable = () => existsSync('/proc/self/smaps_rollup');

/** `root` and every descendant, with its command line. */
export function processTree(root) {
  const parent = new Map();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      // The command name sits in parentheses and may hold spaces: read after the last `)`.
      parent.set(Number(d), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch { /* gone */ }
  }
  const mine = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of parent) if (!mine.has(pid) && mine.has(ppid)) { mine.add(pid); grew = true; }
  }
  return [...mine].map((pid) => {
    let args = '';
    try { args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { /* gone */ }
    return { pid, args };
  });
}

/** A process's PSS in MB, 0 when it is gone. */
export function pssMB(pid) {
  try {
    const kb = Number(/^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
    return kb * 1024 / MB;
  } catch {
    return 0;
  }
}

/** Chrome's process kinds. The page's own process is `renderer`. */
export function chromeKind(pid, args, root) {
  if (pid === root) return 'browser';
  if (/--type=renderer/.test(args)) return 'renderer';
  if (/--type=gpu-process/.test(args)) return 'gpu';
  if (/--type=utility/.test(args)) return 'utility';
  return 'other';
}

/**
 * WebKit's: the web content process is reported as `renderer`, so the two browsers
 * read alike. Playwright's Linux build is WPE (`WPEWebProcess`, `WPENetworkProcess`).
 */
export function webkitKind(pid, args, root) {
  if (pid === root) return 'browser';
  if (/W(?:PE|ebKit)WebProcess/.test(args)) return 'renderer';
  if (/W(?:PE|ebKit)NetworkProcess/.test(args)) return 'network';
  return 'other';
}

/** One sample of the tree under `root`: MB per kind, and `total`. */
export function sampleTree(root, kindOf) {
  const s = { renderer: 0, total: 0 };
  for (const p of processTree(root)) {
    const v = pssMB(p.pid);
    const k = kindOf(p.pid, p.args, root);
    s[k] = (s[k] ?? 0) + v;
    s.total += v;
  }
  return s;
}

/** The pid of the Chrome that `launchChrome` started on `profile` (its browser process). */
export function chromeRootPid(profile) {
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    let args = '';
    try { args = readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { continue; }
    if (args.includes(`--user-data-dir=${profile}`) && !/--type=/.test(args)) return Number(d);
  }
  return 0;
}

/** The first child of `parent` whose command line matches `re`, or 0. */
export function childPid(parent, re) {
  for (const p of processTree(parent)) {
    if (p.pid === parent) continue;
    try {
      const stat = readFileSync(`/proc/${p.pid}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (ppid === parent && re.test(p.args)) return p.pid;
    } catch { /* gone */ }
  }
  return 0;
}
