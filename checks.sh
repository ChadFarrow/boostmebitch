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
#   2. net        Only where the network is blocked (below): a DNS lookup of
#                 example.com must fail on both resolver paths (dns.lookup, the
#                 getaddrinfo path that fetch and safeFetch use, and
#                 dns.resolve4, c-ares straight to the nameserver), a connect to
#                 192.0.2.1 (TEST-NET-1, never routed) must get EPERM, and a
#                 connect to a server on 127.0.0.1 must work. So a sandbox that
#                 stops blocking fails here instead of letting a check reach the
#                 internet unseen. The script is written from this file, not
#                 kept in scripts/: the gate runs main's copy of this file in
#                 every branch's worktree, older branches too.
#   3. typecheck  npm run typecheck (tsc --noEmit, strict)
#   4. lint       npm run lint (ESLint 9; warnings do not fail it, as on main)
#   5. check      npm run check: every check:* script in package.json, read from
#                 package.json by scripts/run-checks.mjs (check:conformance is
#                 reported, never gating — that script says why)
# Steps 2-5 all run even when one fails, so one gate round shows every failure.
#
# What it leaves out (each is named again in the PR that added this file):
#   - `next build`: next/font/google fetches the two fonts at build time, it
#     takes minutes and ~500 MB of .next, and it collides with a dev server in
#     the same folder. The GitHub Actions workflow .github/workflows/build.yml
#     builds BOTH brands on every PR as a check (since 2026-12-13; before, the
#     Vercel preview builds did), and the merge waits for those checks (rule 7,
#     `gh pr checks --watch`). Vercel builds only main, alpha and beta now.
#   - every e2e:* script: each needs a running app and Chrome, most need Podcast
#     Index or public relays, and several sign or publish. They stay the
#     builder's rule 10 test, recorded in the job's notes.md.
#   - services/nostr-index: its own package (own npm ci), and its `verify`
#     needs DATABASE_URL.
#   - probe:*, publish:*, beta, android:* — network, secrets or a release.
#
# No network: on macOS every step runs under `sandbox-exec` with outbound
# traffic denied except to localhost, and DNS denied too (the mDNSResponder
# socket: getaddrinfo goes through it, not through an IP rule, so with the IP
# rule alone every name still resolved). A check that starts to reach the
# internet, or only to resolve a name, FAILS here instead of passing on a good
# day. No check:* needs DNS: they stub fetch, and the ones that dial use
# 127.0.0.1. Elsewhere (the Linux sandbox, which reaches the internet), or when
# sandbox-exec refuses to start (a shell that is already sandboxed), no guard
# applies: the steps run as they are, the net step does not run, and the
# summary says so.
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
trap 'rm -rf "${tmp:?}"' EXIT

# The mDNSResponder rule must come first: with it last, the localhost allow
# stops matching and every test server on 127.0.0.1 gets EPERM (measured
# 2026-11-28 on macOS 27, stablekraft-app checks.sh).
NO_NET='(version 1)(allow default)(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))'
if [ "$(uname -s)" = Darwin ] && [ -x /usr/bin/sandbox-exec ] && /usr/bin/sandbox-exec -p "$NO_NET" /usr/bin/true 2>/dev/null; then
  net="blocked (sandbox-exec: localhost only, no DNS)"
  blocked=1
  run() { /usr/bin/sandbox-exec -p "$NO_NET" "$@"; }
elif [ "$(uname -s)" = Darwin ]; then
  # A process already inside a sandbox cannot start another one.
  net="NOT blocked: sandbox-exec is missing or refused (already sandboxed?); net step not run"
  blocked=0
  run() { "$@"; }
else
  net="NOT blocked on $(uname -s): no sandbox-exec; net step not run"
  blocked=0
  run() { "$@"; }
fi

# The network block, tested from inside it. 192.0.2.1 is TEST-NET-1 (RFC 5737):
# no host answers there, so even a sandbox that leaks reaches nobody. EPERM is
# the sandbox's own refusal; any other answer means the packet left.
cat >"$tmp/net.cjs" <<'JS'
const dns = require("node:dns");
const net = require("node:net");
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r("no answer in 5 s"), ms).unref())]);
const connect = (host, port) => new Promise((r) => {
  const s = net.connect({ host, port });
  s.on("connect", () => { s.destroy(); r("connected"); });
  s.on("error", (e) => r(`error ${e.code}`));
});
(async () => {
  const errors = [];
  // getaddrinfo, through the mDNSResponder socket: fetch, safeFetch's lookup()
  // and every connect by name go this way. The IP rule alone lets it through.
  const look = await within(new Promise((r) => dns.lookup("example.com", (e, a) => r(e ? `error ${e.code}` : `resolved to ${a}`))), 5000);
  console.log(`dns.lookup("example.com"): ${look}`);
  if (!look.startsWith("error")) errors.push("dns.lookup answered inside the sandbox: DNS is not blocked (is the mDNSResponder rule missing?).");
  // c-ares, straight to the nameserver over UDP: the IP rule blocks it.
  const res = await within(new Promise((r) => dns.resolve4("example.com", (e, a) => r(e ? `error ${e.code}` : `resolved to ${a.join(", ")}`))), 5000);
  console.log(`dns.resolve4("example.com"): ${res}`);
  if (!res.startsWith("error")) errors.push("dns.resolve4 answered inside the sandbox: DNS is not blocked.");
  const out = await within(connect("192.0.2.1", 443), 5000);
  console.log(`connect 192.0.2.1:443: ${out}`);
  if (out !== "error EPERM") errors.push("A connect to an internet address did not get EPERM: outbound traffic is not blocked.");
  const srv = net.createServer((s) => s.end());
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const local = await within(connect("127.0.0.1", srv.address().port), 5000);
  srv.close();
  console.log(`connect 127.0.0.1 (a local server): ${local}`);
  if (local !== "connected") errors.push("localhost is blocked too: fix the sandbox profile (the mDNSResponder rule must come first).");
  if (errors.length) { for (const e of errors) console.error(e); process.exit(1); }
  console.log("The sandbox blocks DNS and outbound traffic, and lets localhost through.");
})();
JS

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

[ "$blocked" = 1 ] && step net node "$tmp/net.cjs"
step typecheck npm run -s typecheck
step lint npm run -s lint
step check npm run -s check

summary
exit $?
