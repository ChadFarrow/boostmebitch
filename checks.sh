#!/usr/bin/env bash
# The review gate's checks for boostmebitch (vibe-kit skills/review-gate/SKILL.md).
#
#   bash checks.sh            # from the repo root (or a worktree's root)
#
# The gate runs the copy of this file on origin/main, from the job folder, with
# the worktree as the current directory — so nothing here may find a file
# relative to $0. Every path is relative to the current directory.
#
# What it runs, in order, and why each is here:
#   1. deps       node_modules matches package-lock.json. A stale install passes
#                 check:spark against the OLD Spark SDK, and that check exists
#                 because an SDK bump moves every derived wallet. Refuses; never
#                 installs (`npm ci` downloads, and this file must not).
#   2. typecheck  npm run typecheck (tsc --noEmit, strict)
#   3. lint       npm run lint (ESLint 9; warnings do not fail it, as on main)
#   4. check      npm run check: every check:* script in package.json, read from
#                 package.json by scripts/run-checks.mjs (check:conformance is
#                 reported, never gating — that script says why)
# Steps 2-4 all run even when one fails, so one gate round shows every failure.
#
# What it leaves out (each is named again in the PR that added this file):
#   - `next build`: next/font/google fetches the two fonts at build time, it
#     takes minutes and ~500 MB of .next, and it collides with a dev server in
#     the same folder. Vercel builds BOTH brands on every PR as a check, and the
#     merge waits for those checks (rule 7, `gh pr checks --watch`).
#   - every e2e:* script: each needs a running app and Chrome, most need Podcast
#     Index or public relays, and several sign or publish. They stay the
#     builder's rule 10 test, recorded in the job's notes.md.
#   - services/nostr-index: its own package (own npm ci), and its `verify`
#     needs DATABASE_URL.
#   - probe:*, publish:*, beta, android:* — network, secrets or a release.
#
# No network: on macOS every step runs under `sandbox-exec` with outbound
# traffic denied except to localhost, so a check that starts to reach the
# internet FAILS here instead of passing on a good day. Elsewhere (the Linux
# sandbox), or when sandbox-exec refuses to start (a shell that is already
# sandboxed), the steps run as they are, and the summary says so.
#
# Exit 0: every step passed. Exit 1: a step failed, or the folder is not ready.

set -u

export TZ=UTC
export NO_UPDATE_NOTIFIER=1 npm_config_update_notifier=false npm_config_fund=false

if [ ! -f package.json ] || ! grep -q '"name": "boostmebitch"' package.json; then
  echo "checks.sh: run me from the boostmebitch repo root (cwd is $(pwd))."
  exit 1
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/bmb-checks.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

NO_NET='(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))'
if [ "$(uname -s)" = Darwin ] && [ -x /usr/bin/sandbox-exec ] && /usr/bin/sandbox-exec -p "$NO_NET" /usr/bin/true 2>/dev/null; then
  net="blocked (sandbox-exec, localhost only)"
  run() { /usr/bin/sandbox-exec -p "$NO_NET" "$@"; }
elif [ "$(uname -s)" = Darwin ]; then
  # A process already inside a sandbox cannot start another one.
  net="NOT blocked: sandbox-exec is missing or refused (already sandboxed?)"
  run() { "$@"; }
else
  net="NOT blocked on $(uname -s): no sandbox-exec"
  run() { "$@"; }
fi

names=() results=() secs=() logs=()
step() { # step <name> <command...>
  local name=$1; shift
  local log="$tmp/$name.log" t0=$SECONDS rc
  echo "=== $name"
  run "$@" >"$log" 2>&1 < /dev/null
  rc=$?
  cat "$log"
  names+=("$name") secs+=($((SECONDS - t0))) logs+=("$log")
  if [ $rc -eq 0 ]; then results+=(PASS); else results+=("FAIL (exit $rc)"); fi
  echo
}

summary() {
  local i failed=0
  for i in "${!names[@]}"; do
    case ${results[$i]} in
      PASS) ;;
      *) failed=1
         # run-checks.mjs prints `FAIL  check:x` and the script's output under
         # it; any other step's error is at its end.
         if grep -q '^FAIL ' "${logs[$i]}"; then
           echo "--- failed scripts in ${names[$i]} ---"
           grep -A 12 '^FAIL ' "${logs[$i]}" | head -n 40
         else
           echo "--- last lines of ${names[$i]} ---"
           tail -n 25 "${logs[$i]}"
         fi
         echo ;;
    esac
  done
  echo "=== checks.sh summary (network: $net)"
  for i in "${!names[@]}"; do
    printf '%-10s %-14s %4ss\n' "${names[$i]}" "${results[$i]}" "${secs[$i]}"
  done
  echo "total ${SECONDS}s"
  if [ $failed -eq 0 ]; then echo "CHECKS: PASS"; else echo "CHECKS: FAIL"; fi
  return $failed
}

# 1. deps — every package the lockfile installs is in node_modules at the
# locked version, and nothing installed is missing from the lockfile. Optional
# packages the lockfile names for other platforms are not installed, so only
# what npm installed is compared both ways.
step deps node -e '
  const fs = require("node:fs");
  const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")).packages; } catch { return null; } };
  const lock = read("package-lock.json");
  const have = read("node_modules/.package-lock.json");
  if (!lock) { console.error("package-lock.json is missing or unreadable."); process.exit(1); }
  if (!have) { console.error("node_modules is missing (no node_modules/.package-lock.json): run npm ci."); process.exit(1); }
  const bad = [];
  for (const [k, v] of Object.entries(lock)) {
    if (!k || v.optional || v.link) continue;
    if (!have[k]) bad.push(`missing  ${k}@${v.version}`);
    else if (have[k].version !== v.version) bad.push(`version  ${k}: installed ${have[k].version}, locked ${v.version}`);
  }
  for (const [k, v] of Object.entries(have)) {
    if (!lock[k]) bad.push(`extra    ${k}@${v.version}`);
    else if (lock[k].version !== v.version && lock[k].optional) bad.push(`version  ${k}: installed ${v.version}, locked ${lock[k].version}`);
  }
  if (bad.length) {
    console.error(`node_modules does not match package-lock.json (${bad.length}): run npm ci.`);
    for (const b of bad.slice(0, 20)) console.error("  " + b);
    process.exit(1);
  }
  console.log(`node_modules matches package-lock.json (${Object.keys(have).length} packages). Node ${process.version}.`);
'
if [ "${results[0]}" != PASS ]; then
  summary
  exit 1
fi

step typecheck npm run -s typecheck
step lint npm run -s lint
step check npm run -s check

summary
exit $?
