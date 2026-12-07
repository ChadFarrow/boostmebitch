#!/usr/bin/env node
// Rebuilds the `beta` branch: `origin/main` plus a list of PR branches.
// `beta.boostmebitch.com` serves that branch. See docs/ops.md, "The beta site".
//
//   npm run beta -- list
//   npm run beta -- add <pr-or-branch>...
//   npm run beta -- drop <pr-or-branch>...
//   npm run beta -- rebuild
//
// WHY THE BRANCH IS REBUILT AND NEVER MERGED INTO: dropping a PR from a
// long-lived branch needs a revert, and docs/ops.md records how a later re-merge
// of a reverted feature loses code on a green build. A rebuild leaves no trace.
//
// WHY THIS NEVER PUSHES: every push in this workspace goes through a hook that
// reads the command line. A script that pushes from inside itself is invisible
// to that hook, so this one prints the command and stops.
//
// WHY THE RESULT IS A NEW COMMIT ON TOP OF `origin/beta`: the rebuilt tree goes
// into a commit whose first parent is the `origin/beta` the list was read from,
// and whose second parent is the rebuild itself (so `origin/main` stays its
// ancestor). The push is then a fast-forward, the same method as `alpha`:
// - a plain push of `beta` runs with no box (Chad's exception in the push
//   guard), so an agent rebuilds beta after each merge into `main` (CLAUDE.md);
// - a stale rebuild cannot overwrite the list the other machine pushed: git
//   refuses it as a non-fast-forward. A force push needed a lease with a sha for
//   that, because a bare `--force-with-lease` follows every fetch.
// The tree is still built from scratch, so a dropped PR leaves no trace in it.
//
// WHY THE LIST LIVES ON `beta` AND IS READ FROM `origin/beta`: a change to the
// list needs no PR into `main`, and the two machines read one list. The cost is
// that a second `add` before a push starts from the old list, so it warns.
//
// WHY A TEMPORARY WORKTREE: this runs from wherever the work is, usually a
// feature branch with uncommitted files. Nothing here touches that checkout.
//
// WHY A MERGED PR LEAVES THE LIST BEFORE ANYTHING MERGES: a squash merge changes
// the patch id, so merging that branch again conflicts with its own change on
// `main`. A `gh` failure stops the run for the same reason: a guess here reads
// as a real conflict between two PRs.
//
// WHY `rebuild` LEAVES A BROKEN BRANCH OUT AND GOES ON: it runs after every
// merge into `main`, from a task that is about something else. A listed branch
// that no longer merges, or is gone from origin, must not hold beta back from
// `main`. It stays on the list, so the next rebuild tries it again, and the run,
// the list file and the commit name it. `add` and `drop` still stop: there a
// person chose the list and waits for the answer.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIST_FILE = '.beta-branches';
const USAGE = 'usage: npm run beta -- list | add <pr-or-branch>... | drop <pr-or-branch>... | rebuild';
const RESERVED = new Set(['main', 'beta']);

/** A refusal. Printed without a stack, and the run exits 1 with nothing moved. */
class Stop extends Error {}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: r.status === 0,
    out: (r.stdout ?? '').trim(),
    err: (r.stderr ?? '').trim() || (r.error ? String(r.error.message) : ''),
  };
}

const rootProbe = run('git', ['rev-parse', '--show-toplevel'], process.cwd());
const root = rootProbe.out;

function git(args, cwd = root) {
  const r = run('git', args, cwd);
  if (!r.ok) throw new Stop(`git ${args.join(' ')} failed: ${r.err}`);
  return r.out;
}
const shaOf = (ref) => {
  const r = run('git', ['rev-parse', '--verify', '--quiet', ref], root);
  return r.ok ? r.out : null;
};

function ghJson(args) {
  const r = run('gh', args, root);
  if (!r.ok) throw new Stop(`gh ${args.join(' ')} failed: ${r.err}`);
  try {
    return JSON.parse(r.out);
  } catch {
    throw new Stop(`gh ${args.join(' ')} did not answer with JSON: ${r.out}`);
  }
}

function readList(ref) {
  const r = run('git', ['show', `${ref}:${LIST_FILE}`], root);
  if (!r.ok) return [];
  return r.out.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

const LEFT_NOTE = '# Left out of this build: ';
/** The branches the last rebuild could not merge, as its list file names them. */
function readLeft(ref) {
  const r = run('git', ['show', `${ref}:${LIST_FILE}`], root);
  if (!r.ok) return null;
  const line = r.out.split('\n').find((l) => l.startsWith(LEFT_NOTE));
  return line ? line.slice(LEFT_NOTE.length) : null;
}

/**
 * Local `beta` is either an unpushed rebuild or an older copy from before the
 * other machine pushed, and this cannot tell which. So it names what is there.
 */
function warnIfLocalDiffers(originBeta) {
  const localBeta = shaOf('refs/heads/beta');
  if (!localBeta || localBeta === originBeta) return;
  const held = readList('refs/heads/beta').join(', ') || '(nothing)';
  console.log(`Warning: local beta differs from origin/beta. The list comes from origin/beta. Local beta lists: ${held}. If that is unpushed work, the next rebuild replaces it.`);
}

function refuseIfCheckedOut() {
  const held = git(['worktree', 'list', '--porcelain']).split('\n').includes('branch refs/heads/beta');
  if (held) throw new Stop('beta is checked out in a worktree. Switch to another branch, and run this again.');
}

/** A PR number names its head branch; anything else is already a branch name. */
function prHead(arg) {
  return ghJson(['pr', 'view', arg, '--json', 'headRefName,isCrossRepository,state']);
}

function resolveForAdd(arg) {
  let name = arg;
  if (/^\d+$/.test(arg)) {
    const pr = prHead(arg);
    if (pr.isCrossRepository) throw new Stop(`PR ${arg} comes from a fork, so its branch is not on origin.`);
    if (pr.state !== 'OPEN') throw new Stop(`PR ${arg} is ${pr.state}, not OPEN.`);
    name = pr.headRefName;
  }
  if (RESERVED.has(name)) throw new Stop(`${name} cannot go on the list.`);
  if (!shaOf(`refs/remotes/origin/${name}`)) throw new Stop(`${name} is not a branch on origin.`);
  return name;
}

function applyChange(cmd, names, list) {
  const next = [...list];
  for (const arg of names) {
    if (cmd === 'add') {
      const name = resolveForAdd(arg);
      if (next.includes(name)) console.log(`${name} is already on the list.`);
      else next.push(name);
    } else {
      const name = /^\d+$/.test(arg) ? prHead(arg).headRefName : arg;
      const at = next.indexOf(name);
      if (at < 0) throw new Stop(`${arg} is not on the list.`);
      next.splice(at, 1);
    }
  }
  return next;
}

/** OPEN beats MERGED, because a branch name can be used again for a new PR. */
function pruneMerged(list) {
  return list.filter((name) => {
    const prs = ghJson(['pr', 'list', '--head', name, '--state', 'all', '--json', 'state,number']);
    if (prs.some((pr) => pr.state === 'OPEN')) return true;
    const merged = prs.find((pr) => pr.state === 'MERGED');
    if (!merged) return true;
    console.log(`Removed ${name}: PR ${merged.number} is merged.`);
    return false;
  });
}

/**
 * Builds the rebuild in a temporary worktree and returns its sha, with the
 * branches it left out. With `keepGoing` a branch that is gone from origin or
 * does not merge is left out; without it, the run stops.
 */
function buildBeta(list, keepGoing) {
  const left = [];
  const leaveOut = (name, why) => {
    if (!keepGoing) throw new Stop(why);
    left.push({ name, why });
  };
  const present = list.filter((name) => {
    if (shaOf(`refs/remotes/origin/${name}`)) return true;
    leaveOut(name, `${name} is on the list, but it is not a branch on origin. Drop it, or push it again.`);
    return false;
  });
  const dir = mkdtempSync(join(tmpdir(), 'bmb-beta-'));
  try {
    git(['worktree', 'add', '--quiet', '--detach', dir, 'origin/main']);
    const merged = [];
    for (const name of present) {
      const r = run('git', ['merge', '--quiet', '--no-ff', '--no-edit', '-m', `beta: merge ${name}`, `origin/${name}`], dir);
      if (!r.ok) {
        const files = run('git', ['diff', '--name-only', '--diff-filter=U'], dir).out;
        run('git', ['merge', '--abort'], dir);
        leaveOut(name, `${name} does not merge. Fix this on the PR branch (merge main into it), and run this again.\n${files || r.err}`);
        continue;
      }
      merged.push(name);
      console.log(`Merged ${name}.`);
    }
    const header = '# Written by scripts/beta.mjs. One branch per line, merged in this order.\n';
    const note = left.length ? `${LEFT_NOTE}${left.map((l) => l.name).join(', ')}\n` : '';
    writeFileSync(join(dir, LIST_FILE), header + note + list.map((n) => `${n}\n`).join(''));
    git(['add', LIST_FILE], dir);
    const subject = left.length ? `beta: ${merged.length} of ${list.length} branches` : `beta: ${list.length} branches`;
    const body = (merged.join('\n') || '(none)') + (left.length ? `\n\nLeft out:\n${left.map((l) => l.name).join('\n')}` : '');
    git(['commit', '--quiet', '-m', subject, '-m', body], dir);
    return { sha: git(['rev-parse', 'HEAD'], dir), subject, body, left };
  } finally {
    run('git', ['worktree', 'remove', '--force', dir], root);
    run('git', ['worktree', 'prune'], root);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The rebuild's tree in a commit on top of `origin/beta`, so the push is a fast-forward. */
function onTopOf(originBeta, built) {
  if (!originBeta) return built.sha;
  return git(['commit-tree', `${built.sha}^{tree}`, '-p', originBeta, '-p', built.sha, '-m', built.subject, '-m', built.body]);
}

function main() {
  if (!rootProbe.ok) throw new Stop('run this inside the repository.');
  const [cmd, ...names] = process.argv.slice(2);
  if (!['list', 'add', 'drop', 'rebuild'].includes(cmd)) {
    throw new Stop(cmd ? `unknown command ${cmd}. ${USAGE}` : USAGE);
  }
  if ((cmd === 'add' || cmd === 'drop') && names.length === 0) throw new Stop(USAGE);

  git(['fetch', '--quiet', '--prune', 'origin']);
  if (run('git', ['cat-file', '-e', `origin/main:${LIST_FILE}`], root).ok) {
    throw new Stop(`${LIST_FILE} is on origin/main, so beta reached main. Remove it from main first.`);
  }

  const originBeta = shaOf('refs/remotes/origin/beta');
  const list = originBeta ? readList('origin/beta') : [];
  warnIfLocalDiffers(originBeta);
  if (cmd === 'list') {
    console.log(list.length ? list.join('\n') : '(the list is empty)');
    const left = originBeta ? readLeft('origin/beta') : null;
    if (left) console.log(`Left out of the last build (they did not merge): ${left}`);
    return;
  }

  refuseIfCheckedOut();

  const changed = cmd === 'rebuild' ? list : applyChange(cmd, names, list);
  const next = pruneMerged(changed);
  const built = buildBeta(next, cmd === 'rebuild');
  const sha = onTopOf(originBeta, built);
  git(['branch', '--force', 'beta', sha]);

  const inBuild = next.filter((name) => !built.left.some((l) => l.name === name));
  console.log(`\nLocal beta is ${sha.slice(0, 7)}, with ${inBuild.length} branches:`);
  for (const name of inBuild) console.log(`  ${name}`);
  for (const l of built.left) console.log(`\nLeft out ${l.name}. It stays on the list, so the next rebuild tries it again.\n${l.why}`);
  console.log(`\nPush it with a plain push (a fast-forward; if git refuses it, origin/beta moved: run this again):\ngit push origin beta`);
}

try {
  main();
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(`beta: ${e.message}`);
  process.exitCode = 1;
}
