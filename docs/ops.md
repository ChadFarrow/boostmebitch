# Ops — Google OAuth verification, DNS, deploys

Read before touching the Google Cloud console, DNS records, or OAuth consent-screen config.

Core rules live in [`../CLAUDE.md`](../CLAUDE.md); this file holds the reasoning.

## Google OAuth verification surfaces

**Verification is complete** (2026-07-29): brand verification approved, branding published, Audience set to *In production*. The consent screen shows `BoostMeBitch` + logo, any Google account can authorize, and there is nothing left to submit. The 7-day deadline in Google's docs applied only to clicking *Publish branding* after approval — done, and it doesn't recur.

**Whether the button renders is a separate switch: `NEXT_PUBLIC_GOOGLE_CLIENT_ID` in the Vercel Production environment.** The entry point is gated on `isGoogleAuthConfigured()`, so with that variable unset nothing about Google sign-in is user-visible. Check the Vercel env var before concluding the feature is reachable in production.

**Two bits of UI exist for verification, not for their own sake — don't tidy either away:**

- **`app/privacy/page.tsx`**, linked from the **layout footer**. Google requires the policy to be on the homepage's domain, linked *from* the homepage, at the identical URL entered on the consent screen — the footer lives in the layout precisely so it's on the homepage. Several claims ("we never receive your name or email", "we cannot decrypt your backup") are only true because of specific implementation choices; change those and the page must change. It carries the required Limited Use statement.
- **The homepage description paragraph** in `components/home-page.tsx`. Google requires the home page to describe the app's functionality and the purpose of the data it requests; a three-word headline carries neither. Gated on the browse view (`!inDetailView && !inEpisodeDetail && !inDiscussion`), deliberately **not** on `showLeftRightLayout` — that flips on stored favorites, and a compliance-critical string must not vanish based on localStorage.
  - **It now carries only the FUNCTIONALITY half.** The sentence naming the optional Google sign-in, the Nostr identity it mints, the encrypted Drive backup and "we never see the key or your PIN" was **removed on request, 2026-08-20**. That sentence was the *purpose for which your app requests user data* half, and the app still requests the Drive scope, so the home page no longer satisfies that requirement on its own. `app/privacy/page.tsx` still carries the full disclosure — that meets the separate privacy-policy-URL requirement above and is **not** a substitute for the home-page one. **Restore it before any re-submission or scope change**, either of which re-opens the review.

**Console facts worth not re-deriving:**

- **Both scopes are non-sensitive** (`openid` + `drive.appdata`), so brand verification was the only review — no demo video, no scope justification, no annual CASA assessment. The restricted Drive scopes are `drive`, `drive.readonly`, `drive.metadata`, `drive.activity`, `drive.scripts`; the only sensitive one is `drive.apps.readonly`. **Adding a sensitive or restricted scope later moves the app onto the heavy path** — check a scope's classification on the Data Access page *before* building against it, and register every scope you request there (the GIS token client requests them at runtime, so the console can't discover them; `openid` is absent from the picker because it's OIDC, which is normal).
- **The apex 307-redirects to `www`**, so `https://www.boostmebitch.com` is the origin GIS sees and the `www` form is in the console's App-domain fields. Authorized JavaScript origins: `https://www.boostmebitch.com`, `https://boostmebitch.com`, `http://localhost`, `http://localhost:3000`, **and the `boostmebuddy.com` forms** — one client serves both brands, settled and not drift. No redirect URIs; the token client is origin-scoped. Read *ONE Google Cloud project serves both brands* below before you change anything here: the origins, the consent screen and every user's Drive backup are one question, not three.
- **A refused origin and a cancelled popup are the SAME GIS code, so separate them by SHAPE before you touch the console.** Google refuses an origin the OAuth client does not list, and it does so *after* the account chooser: a popup opens, the user taps their account, an error page appears, the window closes. GIS reports `popup_closed` — the identical code it sends when the user simply closes the window, and when the popup dies on a network fault. Nothing on screen tells them apart. **The discriminator is repeatability: a refused origin fails 100% of the time, on every device, for everyone.** Measured on 2026-08-31: a "cancelled" on `boostmebuddy.com` on desktop, with the same account working on mobile minutes later and on the same desktop after that. **`boostmebuddy.com` was already an authorized origin when that failure happened**, which is what makes the reading conclusive rather than merely likely — it was the transport, and the first read of it in this repo said console and was wrong. Read the `[google]` console line (`lib/nostr/google-auth.ts`), which names the fault type, the origin and the client id the build actually used.
- **The consent screen is per PROJECT, so one client cannot show two brand names.** Google verifies the app name, logo, home page and privacy policy as a set, per project — there is no per-origin variant. That is the standing cost of the shared client, and it was accepted deliberately; the reasoning, and what a split would destroy, are in *ONE Google Cloud project serves both brands* below.
- **`*.vercel.app` can't be an authorized domain** (you can't Search-Console-verify a domain Vercel owns), so **Google sign-in does not work on preview deployments.** Test on localhost or production.
- **DNS is at Namecheap, not Vercel** — nameservers `dns1/dns2.registrar-servers.com`, apex A record and `www` CNAME pointing at Vercel. `boostmebitch.com` is verified as a Search Console **domain property** via a TXT record at host `@`, alongside Namecheap's pre-existing email-forwarding SPF record. **Never delete that record or fold it into the SPF one** — it un-verifies the domain and invalidates the brand approval.
- **Editing branding re-opens the review.** App name, logo (`public/icons/icon-120.png` — 120×120 is what Google wants; deliberately not in `manifest.json`, since no browser asks for that size), home page URL and privacy policy URL are verified as a set.

### ONE Google Cloud project serves both brands — settled, 2026-08-31

`boostmebuddy.com` is an authorized JavaScript origin on the **boostmebitch**
OAuth client, and it stays that way. **This is a decision, not drift.** The two
deploys are the same application under two names, for the same people, so the
thing worth protecting is that one Google account holds ONE key backup.

That is the whole argument, and it is the same one already written on the
kind:30078 d-tags. Drive `appDataFolder` is **per-app** private space, and "app"
means the Cloud project, not the domain (`lib/nostr/drive-backup.ts`). One
project therefore means one appdata: a person who onboards through Google on
buddy recovers the same key on bitch, exactly as `boostmebitch:wallet:spark`,
`…:wallet:nwc` and `boostmebitch:settings` already give them one wallet and one
settings record across both. A second project would make the Drive blob the ONLY
per-brand backup in the app, which is the odd one out, not the tidy one.

**Two costs come with it. Both are accepted, and neither is a bug to fix.**

- The buddy consent screen says **`BoostMeBitch`**, with that logo and that
  privacy policy, because Google verifies those four as a set per project. A
  consent screen contradicting the address bar is the pattern users are taught
  to abort on, and an abort reaches us as `popup_closed` — indistinguishable
  from every other fault on that path, so this cost is real and permanently
  invisible from our side. The `Boost Me` rename below removes the leak half of
  it; the mismatch with the address bar stays. **Do not "fix" it by branding a d-tag or by minting a
  second project** — the rename below is the fix that keeps the wallet shared.
- Verification, quota and suspension attach to the PROJECT, so one complaint or
  one failed re-review takes Google sign-in off BOTH sites together. Adding a
  domain to a verified project can itself re-open the review — see the branding
  entry above.

**The wanted arrangement — a per-brand consent screen AND one wallet from either
site — is not available, so do not go looking for it.** `appDataFolder` is per
project, and nothing opens one project's folder to another. The encryption is not
what blocks it: `sub` identifies the Google ACCOUNT, not the client, so
`deriveBackupKey(sub, pin)` returns the same key under either project and only
the blob's LOCATION is out of reach. Every way of putting the blob somewhere both
projects can read costs more than the naming problem it solves:

| Route | What it costs |
|---|---|
| Derive the nsec from `sub` + PIN, no blob | **Breaks the identity outright.** The npub is public, so 10⁶ candidates are checked against it directly. See the prohibition in [`signers.md`](signers.md) — this is the one that will be proposed, because it is the only construction needing no shared storage |
| Blob on a relay at a `sub`-derived address, or on our own server | Deletes the app-private-storage layer that `backup-crypto.ts` names as one of the two mitigations carrying this construction, leaving a 6-digit PIN in front of a blob anyone can fetch. A server also means a user datastore this app deliberately does not have, and a privacy-policy edit re-opens verification |
| Full `drive` scope so a second app can read the file | **Restricted** scope: annual CASA assessment, and the app could read the user's entire Drive |

**So it is resolved at the consent screen instead: the shared project's app name
is `Boost Me` — decided 2026-08-31, APPLIED in the console 2026-09-03.** Both
brands begin with those two words, so the screen reads correctly on either site
and puts NEITHER brand's exclusive word in front of the other's users, which is
the actual leak rather than the mismatch.
The wallet stays shared because the project stays shared. It costs a console
field instead of a weaker backup.

**Change the app name and NOTHING ELSE.** Kept to on 2026-09-03 — the name was
the only field touched. The name, logo, home page URL and privacy policy URL are
verified as one set, so every field touched widens the re-review (see the
branding entry above). The home page stays
`https://www.boostmebitch.com` and the privacy policy stays that domain's
`/privacy` — both already verified, and moving either buys nothing. A reviewer
opening that home page finds `Boost Me` as the leading words of the wordmark and
as `short_name` in `public/manifest.json`, so the shortened name corroborates
rather than conflicts.

Two consequences, neither a fault, and BOTH ARE NOW LIVE rather than expected:
the rename re-opened brand verification on 2026-09-03, so until it clears both
sites may show the unverified-app notice with a 100-user cap — a working sign-in,
not a broken one. **Do not read that notice as this change having failed**, and do
not try to "fix" it by editing another branding field, which only widens the
re-review. And a visitor on `boostmebuddy.com` sees a privacy link to the other
domain. Both pages carry the same text; `app/privacy/page.tsx` renders from
`BRAND`.

`BMB` was considered and rejected. It is genuinely ambiguous between the two
brands, which is the hard part, but it appears nowhere a visitor or a reviewer
can see it — only in code comments and the `bmb:` storage prefix. An app name
that matches nothing on the page reads closer to a phishing redirect than a wrong
name does, which is the problem the rename exists to solve. It becomes a good
choice only if it is first put on both sites.

**If this is ever revisited, the split ORPHANS every existing backup by default.** A
new project gets a new, EMPTY appdata, so every blob written under the shared
client goes invisible from whichever deploy moves. Nothing is deleted, which is
what makes it dangerous: `<GoogleAuthPanel>` reads `files.length === 0` — its one
legitimate route to `setupPin` — and walks a returning user into minting a SECOND
identity beside their orphaned first. The files-listed-but-none-downloaded hard
stop cannot catch it, because the list genuinely is empty. So the cost equals the
number of people who onboarded through Google on the moving deploy, it only ever
grows, and the count is due BEFORE the client id changes, not after.

A migration is buildable and nobody has built it: `sub` identifies the Google
ACCOUNT rather than the client, so the derived key is unchanged across projects
and the blob would copy verbatim — but a copier needs a token for each client in
one page session, which is two consent popups, and it only helps the people who
come back and run it. Verify that `sub` claim against both projects before
relying on it; nothing here has tested it. Treat the cutover as orphaning until
such a tool exists and has been run. The rest is
ordinary: new project, Drive API, consent screen (name, 120×120 logo, that
brand's home page and `/privacy`), scopes `openid` + `drive.appdata`, the domain
verified as a Search Console property via a Namecheap TXT record kept separate
from the SPF one, an OAuth client carrying that brand's two origins plus
localhost, then `NEXT_PUBLIC_GOOGLE_CLIENT_ID` on that Vercel project.

## The Nostr read index (Railway)

`services/nostr-index` is a second deployable. It is **not** on Vercel, and
cannot be: its job is to hold WebSocket subscriptions to several relays open
continuously, and a serverless function has no persistent process to do that in.
A cron-driven poller was considered and rejected — staler, noisier against the
relays, and unable to catch up on a burst.

**Everything it stores is a rebuildable cache and relays stay authoritative.**
Dropping the database loses speed and nothing else. Its own README carries the
list of kinds it refuses to index and why; the short version is that kind:10333
favorites, kind:10000 mutes, kind:3 follows and kind:30078 backups are never
stored, because each drives a destructive replaceable-event write on the client
or carries ciphertext.

### Railway setup

One project, two components on the **private** network so the database is never
exposed to the internet:

1. **Postgres** — Railway's managed plugin. Take the *private* connection
   string for `DATABASE_URL`, not the public proxy one.
2. **Service** — root directory `services/nostr-index`, start command
   `npm start`. Migrations run automatically on boot.

Set `INDEX_API_KEY` to a long random secret, and `PODCAST_INDEX_KEY` /
`PODCAST_INDEX_SECRET` to the same values Vercel holds so the warm-fill worker
can populate the shared metadata cache. Everything else has a working default;
see the service README for the full table.

`INDEX_ROLE` splits the API and the indexer into two Railway services later
without a code change. One process (`all`, the default) is the cheapest thing
that works and is the right starting point.

### Vercel side

Two variables, and they are required **together** — one alone leaves the feature
off:

| Variable | Value |
|---|---|
| `NOSTR_INDEX_URL` | the Railway service's public URL |
| `NOSTR_INDEX_KEY` | the same secret as `INDEX_API_KEY` |

Absent either one, `/api/nostr/index` answers 503 and every client path falls
back to relays and to the single-guid Podcast Index routes — which is exactly
how the app behaved before the index existed. **This is the rollback**: unset
`NOSTR_INDEX_URL` and redeploy. There is no migration to undo and no client
state to clean up.

Neither variable may ever be `NEXT_PUBLIC`. The key is server-only, and the
whole reason the app proxies the index through its own route rather than letting
the page call Railway directly is so the browser never holds it. The proxy also
puts Vercel's CDN in front, which matters more than it looks: the global feed is
byte-identical for every visitor, so `s-maxage` means the edge serves it rather
than the Railway box.


### Deploy checklist

The order matters, and each step has a check that proves it worked before the
next one depends on it. The variable tables above and in
[`services/nostr-index/README.md`](../services/nostr-index/README.md) say what
each value *is*; this says when to set it.

**0. Measure first, before anything is provisioned.**

```bash
npm run probe:index
```

Keep the output. It times the relay path stage by stage and counts the corpus.
Without it the whole change is a performance claim with no before number, and
this repo has no test runner to fall back on. It also sizes the database: the
corpus is the network-wide podcast boost stream, which is small — a published
measurement of the same stream puts it near 22,000 notes across ~1,300 shows.

**1. Railway Postgres.** Add the managed plugin. Copy the **private** connection
string, not the public proxy one — the database has no reason to be reachable
from the internet.

**2. Railway service.** Root directory `services/nostr-index`, start command
`npm start`; there is no build step. Then set the restart policy, the 100 retries
and the 1 GB memory limit by hand: the settings table and the paragraph on memory
below say why.

> **The root directory is not optional, and getting it wrong is silent.**
> `railway up` archives from the **git repository root**, not the working
> directory — so running it from inside `services/nostr-index` still uploads the
> whole repo. Railpack then finds the repo's own `package.json` first and runs
> `next start`: the Next.js app boots, binds the port, passes the health check,
> and the deployment reports **SUCCESS** while serving the wrong application on
> the index's URL. Nothing anywhere says so. It happened on the first deploy of
> this service and was caught only by reading the runtime log and noticing the
> package name.
>
> **A failed upload still creates a deployment, and it looks like a slow build.**
> `railway up` can die with a TLS error — `received fatal alert: BadRecordMac`,
> twice in one session on 2026-09-03 — after it has already registered the
> deployment. The record sits at **INITIALIZING** forever. The tells, all from
> `railway status --json` and the GraphQL API rather than the dashboard:
> `deploymentStopped: true`, `canRedeploy: false`, and **zero rows of build
> log**, which is what says the archive never arrived rather than that the build
> is slow. There is nothing to salvage; run `railway up` again. The second
> attempt has succeeded both times.
>
> Do not reach for `railway redeploy` here. It redeploys the last archive that
> ARRIVED, so on a failed upload it silently ships the previous code while
> reporting success — the same shape as the root-directory trap above.

> Set `rootDirectory` on the service instance before the first deploy, and
> confirm the deploy log names `boostmebitch-nostr-index`, never
> `boostmebitch`. **A green deployment is not evidence the right thing is
> running** — the package name in the log is.

**The deploy settings of the index stand on its Railway service, and nowhere in
this repo.** `services/nostr-index/railway.json` held them until 2026-12-28. It is
gone because Railway stops reading `railway.json` and `railway.toml` on 1 January
2027 ([their docs](https://docs.railway.com/infrastructure-as-code)): a file that
nothing reads would look like a pin and hold nothing. The service had the same
values already (read from the service itself on 2026-12-28). **So a
re-created service starts with Railway's defaults: set these by hand** (service,
Settings, Deploy), with `rootDirectory`:

| Setting | Why this value |
| --- | --- |
| Restart retries (`restartPolicyMaxRetries`): 100 | **This is the field that turned an OOM into a three-day outage** (#301). Railway's default is 10 and the leak took hours to develop, so the container spent its ten retries and set `deploymentStopped: true` rather than restarting. A re-created service silently goes back to 10. |
| Restart policy (`restartPolicyType`): On Failure | Deliberately not Always. A persistent failure has to be able to stop eventually: a container that restarts forever on a bad variable produces nothing that reads as an error. |
| Start command: `npm start` | It is the other half of the wrong-application trap above. |

**There is no health check.** The service runs with `healthcheckPath: null` (read
on 2026-09-07 and on 2026-12-28). The comment in `src/api.ts` about
"Railway's check sends a bare `/health`", and the note below about a health check
that cannot restart-loop the container, both describe a safeguard that is not
currently wired up. The route is built for it and answers HTTP 200 in every case,
so turning it on is a small change on the service.

There is deliberately **no `--max-old-space-size`**. It changes when the process
dies, never whether it leaks, and the #301 leak is fixed in `src/node-yield.ts`.
Adding one would only move the crash.

**Both services carry a 1 GB memory limit, set on the instance on 2026-09-19.**
RAM is billed by use, and the plan default
of 32 GB is also how far a leak can grow before anything kills it: about $10 a
day at the top. The Postgres figure is mostly page cache for a 1.7 GB database,
which a limit makes the kernel give back — 1.35 → 0.90 GB the moment it applied.
Set in the dashboard or with `serviceInstanceLimitsUpdate` (GraphQL), a limit
applies to the running container with no redeploy and no restart. A re-created
service goes back to 32 GB: set the limit again. 1 GB for Postgres is a
choice, not a measured floor: lower trades cache for disk reads.

**3. Set the service variables.** `DATABASE_URL` (the private string),
`INDEX_API_KEY` (a long random secret), and `PODCAST_INDEX_KEY` /
`PODCAST_INDEX_SECRET` — the same pair Vercel already holds, so the warm-fill
worker can populate the shared metadata cache.

*Check:* the boot log prints `[migrate] applied 001_init.sql`, then
`[index] api listening`. `GET /health` answers without a key, and every other
route answers **401** without one.

**Read what `/health` returns, not just that it answered.** It used to be a
static `{"ok":true}` that never touched the database, which is how this service
came to sit stalled for hours in August 2026 while reporting itself healthy. It
now carries `indexedThrough`, `secondsBehind`, `relaysConnected` /
`relaysConfigured`, `relaysDown`, `relaysWithoutSubscriptions` and
`subscriptionsByRelay`. `ok` is false
when no relay is connected (one for boost notes only does not count), or when a connected relay carries no subscriptions —
the shape of that stall. A relay that closed only some of its subscriptions
reads `ok`; its count in `subscriptionsByRelay` is lower than the others'. The
log names every subscription a relay closes, with its reason, as
`[indexer] <relay> closed it: <reason> (<group>); asking again in <n> s`. It is **not** false merely because `secondsBehind` is
large: this corpus is quiet enough that hours can pass between notes.

It answers HTTP 200 either way on purpose, so Railway's health check cannot
restart-loop the container during a relay-side outage while the in-process
watchdog is already recovering. If `ok` is false and stays false, restart it —
but read the log first, because `reportStats` now prints an `idle:` line every
minute naming the connected relay count.

**Checking freshness through the app needs a cache-buster.** `/api/nostr/index`
sets `s-maxage` and Vercel's CDN serves it, so reading `indexedThrough` from
`https://www.boostmebitch.com/api/nostr/index?path=/feed/global` can hand back a
response cached before whatever you just did. On 2026-08-25 that produced three
consecutive readings of "186 minutes behind" from an index that was in fact
0.1 minutes behind — the number even drifted upward between reads, which looks
exactly like a stalled indexer rather than a frozen cache. Add a changing query
parameter, or check `x-vercel-cache` in the response headers, before believing
a freshness number.

**Deploying the service is a separate act from merging.** It is CLI-uploaded,
not repo-connected, so a merged PR touching `services/nostr-index/` changes
nothing until `railway up` runs from that directory. See the note in CLAUDE.md
under the server/client boundary.

**Shipping a merged commit without touching anyone's checkout** (how #423 went
out). `railway up` uploads the nearest git ROOT: from a worktree that is the main
checkout, and from a plain folder inside a home directory that is itself a git
repository it is the WHOLE HOME DIRECTORY. So export the commit to a folder
outside every repository and deploy from there:

```bash
git archive <merged-sha> | tar -x -C /tmp/<unique>  # at the REPO ROOT: from a subdirectory it exports only that subtree
git -C /tmp/<unique> rev-parse                       # must FAIL: no repository above the folder
cd /tmp/<unique> && railway link -w <workspace> -p <project> -e <environment> -s <service>
railway up --ci      # "Failed to stream build logs" is not a failure: poll the deployment's status instead
railway unlink && rm -rf /tmp/<unique>
```

Then read the **deploy** log for `> boostmebitch-nostr-index@0.1.0 start` — the
build log never prints the package name.

**3b. Trim the relay set to what actually answers.** `INDEX_RELAYS` and
`INDEX_PROFILE_RELAYS` default to eight relays, and on 2026-08-25 three of them
served nothing when asked with the indexer's own two filters — not with a
generic `kinds:[1]` query, which is misleading for a specialist relay and will
tell you `purplepag.es` is broken when it is doing its job.

| Relay | podcast-notes | boostagrams | Verdict |
|---|---|---|---|
| `relay.damus.io` | 50 | 50 | keep |
| `relay.fountain.fm` | 50 | 50 | keep — it carries this corpus |
| `nos.lol` | 50 | 50 | keep |
| `relay.primal.net` | 50 | 9 | keep |
| `relay.nostr.band` | 0 | 0 | connects, serves nothing |
| `purplepag.es` | — | kind:0 = 20 | keep (profiles) |
| `nostr.bitcoiner.social` | — | kind:0 = 0 | serves nothing |
| `eden.nostr.land` | — | kind:0 = 0 | times out; the source of every `NOTICE ... closed: timeout` |

The deployed set is therefore four core relays and one profile relay, plus the default
`INDEX_BOOST_RELAYS` (`relay.onlyboosts.social`, boost notes only). This is
two environment variables and a redeploy, never a code change — re-measure
before trusting the table, because a relay that is dead today may not be
tomorrow, and the cost of keeping a dead one is a socket and some log noise,
not correctness.

**4. Watch the backfill.** It walks history backwards and logs a cursor per page.
It records progress in `indexer_state`, so a restart resumes rather than
re-walking from the top.

*Check:* `select kind, count(*) from events group by kind` climbs, and
`backfill_done` eventually goes true for both core filters.

**5. Vercel PREVIEW only.** Set `NOSTR_INDEX_URL` and `NOSTR_INDEX_KEY` on a
preview deployment, never production first. Compare the preview against
production side by side — same show, same `/npub` page, same favorites list.
**A pushed branch no longer gets a preview by itself** (since 2026-12-13, "Which
branches Vercel builds" below). Get one with a rule on that branch only: add
`"<branch>": true` to `vercel.json`'s `git.deploymentEnabled`, scope the two
variables to that branch, and take the line out before it merges. Not
`vercel deploy` from a checkout: the repo has no `.vercelignore`, so it
uploads every untracked file the CLI does not skip by default (it skips
`.env.local`, but not a plain `.env` or other local files).

*Check:* the feeds paint in well under a second, and the favorites list is
**identical** to production. A list that differs is a stop, not a rounding
error.

**6. Promote to production**, then re-run the probe with the index:

```bash
npm run probe:index -- --index https://<railway-host> --key <INDEX_API_KEY>
```

That prints the before and after side by side. Put both numbers in the PR.

**7. Prove the rollback, once.** Unset `NOSTR_INDEX_URL` and redeploy. Every
surface must still work — slower, and otherwise unchanged.

This is the most important step and the easiest to skip. It is the difference
between an accelerator and a dependency, and the only moment you find out which
one you built is the moment you need it to be the first.

## The second Vercel project — its environment is its own, and BoostBox proved it

One repo builds two Vercel projects: `boostmebitch` (`prj_70009zf…`) and
`boostmebuddy` (`prj_ds2CBCB…`), both linked to `ChadFarrow/boostmebitch` on
`main`. A push deploys **both** with the same code. **Nothing else is shared:
each project holds its own environment variables**, and a variable set on one
project is simply absent on the other, with no error at build time and none at
request time either — the code falls back, exactly as it is written to.

**The reported instance: "boostmebuddy isn't sending TLV info."** Same commit
on both projects. Runtime logs, same week:

| Project | `POST /api/lightning/boostbox` |
|---|---|
| `boostmebitch` | 200, every call |
| `boostmebuddy` | `401 {"error":"unauthorized"}` from the upstream, every call, five of five in the retained log window (one day on this Vercel plan) |

That route is the whole metadata channel for an **LNURL** leg (a keysend leg
carries the boostagram inline in TLV `7629169` and never touches it; see
[`money-boosts.md`](money-boosts.md)). A 401 there is non-fatal by design —
`storeBoostMetadata` returns `null`, the leg pays, the modal shows ✓ — so every
LNURL leg from the buddy deploy paid fine and carried **no `rss::payment`
descriptor**: no `sender_id`, no `remote_feed_guid`, no episode. On the
receiving side that is indistinguishable from an app that sends no metadata at
all, which is how it was reported.

The cause is not in the diff. The route reads `BOOSTBOX_URL` and
`BOOSTBOX_API_KEY` and falls back to `https://tardbox.com` and `v4v4me`, and
`tardbox.com` is the fork that **runs its own key** (`.env.example` says so).
The `boostmebitch` project carries the real key; the `boostmebuddy` project was
created later and either never had it set or holds a different value. Either
way, the fix is in the Vercel dashboard, not here:

1. Copy `BOOSTBOX_URL` and `BOOSTBOX_API_KEY` from the `boostmebitch` project's
   Production environment onto the `boostmebuddy` project, both environments.
2. Redeploy `boostmebuddy` — a variable change does not redeploy on its own.
3. Boost one LNURL recipient from boostmebuddy.com and read the runtime log:
   the line must be `POST /api/lightning/boostbox 200`, and the browser console
   must print `[lnurl] <addr> → comment (desc "rss::payment::boost …")` rather
   than `NO DESCRIPTOR`.

Only `BOOSTBOX_API_KEY` actually needs copying. `BOOSTBOX_URL` is unset even in
the working local environment, and its default is already the right instance.

**A synthetic `curl` at that route CANNOT tell you whether the key is right, and
it looks like it can.** tardbox validates the request body BEFORE the API key, so
a stub payload returns `400` whether the key is real, absent, or invented —
measured 2026-09-03 with a deliberately bogus key and with the public `v4v4me`
fallback, both identical to the real one. Only a schema-valid body reaches the
auth check, and a bad key then answers `401 {"error":"unauthorized"}`. The
required fields are `action`, `split`, `value_msat`, `value_msat_total` and
`timestamp` — but a probe that passes them also STORES a metadata row nothing
will ever reference, which is why step 3 is a real boost rather than a `curl`.
The general form of the trap: a control that returns the same answer as the test
case means the test discriminates nothing. Run the control first.

**Why it stayed invisible.** The client-side warning exists
(`[boostbox] <addr> — metadata NOT stored … proxy returned 401`), but it is a
console line on the sender's device, and the sender's own `<BoostCard>` still
renders a BoostBox link from a URL that was never stored. The server log is the
only place the word `unauthorized` appears. **When the two deploys behave
differently on identical code, read the buddy project's runtime log for
`[boostbox] upstream` before opening a file** — the code cannot see its own
environment, and neither can a diff.

**The same trap applies to every server-only variable in `.env.example`**, and
the list is not short: `PODCAST_INDEX_KEY`/`SECRET`, `SITE_NOSTR_SK` (a
*different* key per deploy, see `lib/brand.ts`), `NOSTR_INDEX_URL`/`KEY`,
`PLAYLIST_DB_URL`/`CA`, `GITHUB_BUG_TOKEN` (the in-app bug report — unset, the modal answers *"bug reports are not set up on this site"*), `GIPHY_API_KEY` (the GIF picker in both boost modals — unset, `/api/gifs` answers 503 and the picker says *"GIF search is not set up on this site"*), and `NEXT_PUBLIC_BRAND=buddy` itself. A variable added
for a feature is set on the project the person is looking at; the other project
gets it when someone notices the feature is missing there. Treat "set the
variable" as a two-project step, and `.env.example`'s warning about the
**copied** `ANDROID_*` pair as the one exception where copying is the bug.

## The note stamp's Lightning address — one per project, set before the merge

`/api/nostr/site-sign` signs a boost note under the site's name only with a
paid stamp of 1% of the boost (`docs/security.md`, "The stamp"). Two server-only variables,
each set on **both** Vercel projects separately — the previous section is why
"separately" matters. Set them on Preview too wherever beta runs there:

| Variable | Value | Missing |
| --- | --- | --- |
| `SITE_STAMP_LNADDRESS` | a Lightning address the site's owner receives at, `name@domain` | every site note posts from a one-time key |
| `SITE_SIGN_REQUIRE_STAMP` | `on` only in phase 2 | phase 1: a bare template is still signed |

It was an LNbits wallet and an invoice/read key until Chad's "Remove the lnbits
part" (2026-11-17). An address needs no key: it can be paid and asked, never
spent from, so nothing on Vercel can move money.

- **Set the address BEFORE the merge deploys.** Without it
  `/api/nostr/site-stamp` answers 503 and every anonymous and signed-out note
  goes out from a one-time key: nothing breaks, but the site's name is gone
  from those notes until it is set.
- **The provider must support LUD-21 `verify`, on its own domain.** The site
  confirms each stamp through the invoice's verify link, and refuses a callback
  or verify link on any domain but the address's own (that is the SSRF rule).
  `hello@getalby.com` did both on 2026-11-17: callback and verify on
  `getalby.com`, `commentAllowed: 255`, 1 sat accepted. A provider without them
  is refused, and the Vercel log says why in a `[site-stamp]` line. **Test one
  address before setting it:** one real signed-out boost per deploy, whose note
  shows the site's name, is the check.
- **Which address.** Any the owner controls; the stamps arrive there as
  payments of 1% of each boost (at least 1 sat, no maximum, so its
  `maxSendable` must allow a large one — Alby's is 10,000,000 sats) with the
  comment `<brand> note stamp`. Buddy's note pays Buddy's
  setting: a hosted-playlist note signed by Buddy's key (PR #540) asks Buddy's
  deploy for both the stamp and the signature. The two projects may name the
  same address. Chad plans an address for the stamps only, separate from his
  main Alby address (2026-11-17), so stamps do not mix with boosts he receives.
- **This site serves no Lightning address, so the stamp cannot be paid to one
  of its own.** `chadf@boostmebitch.com` was a test address: a `vercel.json`
  rewrite to an LNbits instance at `pay.boostmebitch.com`. Chad turned that
  instance off, and PR #591 removed the rewrite and the keysend route
  (`docs/money-boosts.md`, "Serving our own lightning address"). Any address
  whose `.well-known/lnurlp` is a rewrite to another host cannot be it either:
  that host builds the callback on its own domain, and the same-origin rule
  refuses it.
- **Phase 2.** When production on both brands AND beta run the stamping client,
  set `SITE_SIGN_REQUIRE_STAMP=on` on both projects and redeploy. From then a
  bare template is 402. A tab opened before the deploy gets 402 until it
  reloads, and its note posts from nobody — which is why this waits. Unset it
  to go back.

## Which branches Vercel builds

**Since 2026-12-13 Vercel builds three branches, and every PR is built by GitHub
Actions instead** (Chad, 2026-12-13: "Do I even need Preview builds since I have
alpha and beta sites now?", then option "3"). Each Vercel build is billed at the
2-minute minimum on the plan's standard 4-vCPU machine, 8 CPU minutes, though it
takes 50-80 s, so only the NUMBER of builds costs money; a smaller machine or a
faster build saves nothing. Nov 13 - Dec 12 was 2,776 builds (about $26), and
76% of them were branches nobody opens; the cut takes about 72% off the bill.

| Project | Builds | How |
|---|---|---|
| `boostmebitch` | `main` (www), `alpha`, `beta` | `vercel.json` `git.deploymentEnabled`: `"**": false`, then `true` for the three |
| `boostmebuddy` | `main` (www) only | the same `vercel.json`, plus the project's Ignored Build Step (Settings, Git): `echo "ignore-step ref=$VERCEL_GIT_COMMIT_REF env=$VERCEL_ENV"; [ "$VERCEL_GIT_COMMIT_REF" = "alpha" ] \|\| [ "$VERCEL_GIT_COMMIT_REF" = "beta" ]`, which exits 0 (skip) on `alpha` and `beta` only |

- **A branch that `deploymentEnabled` turns off gets no Vercel deployment and
  no Vercel status at all**, so a PR shows only the Actions checks of
  `.github/workflows/build.yml`: `next build` of both brands, with no secret.
  **Vercel can refuse a build that is green there:** a route packed the build
  cache into `/sw.js` (4.79 GB, limit 250 MB; #1021, 2026-12-22). After a change to
  a route that reads a file, run `node scripts/function-files.mjs` after the build.
  That workflow must run on every `pull_request`, to `main` and to `ui-batch`:
  the push guard keeps the box for a PR with no check while `main` has checks.
- **The Ignored Build Step is the dearer tool, so it covers only what
  `vercel.json` cannot**: Buddy's `alpha` and `beta` (one file serves both
  projects). Measured 2026-12-13 on a probe branch: a skipped build still starts
  a container and is billed 1 minute (4 CPU minutes, half a build), and it posts
  the status `Vercel – boostmebuddy` as `success`, "Canceled by Ignored Build
  Step", so it never blocks a merge. A branch off in `deploymentEnabled` costs
  nothing.
- **The Ignored Build Step skips only on a POSITIVE match, so it fails open.**
  The first version, `[ "$VERCEL_ENV" != "production" ]`, canceled the
  production build of `main` (55047565, 2026-12-13, "Canceled by Ignored Build
  Step", empty build log; cause not found), so www.boostmebuddy.com missed that
  merge until a production deploy by API. A later production build logged
  `ref=main env=production` with the current command. A missing or odd variable
  now builds, never skips: never write this step as "skip unless production".
  After a change to it, check that the next `main` merge is READY on
  `boostmebuddy`, not CANCELED.
- **When several rules match, any `true` wins** (Vercel's rule), so `"**": false`
  cannot switch off `main`. `"**"`, not `"*"`: a branch name with a `/` matches
  `**` only.
- **The rule is read from the PUSHED commit's `vercel.json`.** A branch made
  before this change still builds until it has `main` merged in; `ui-batch`
  stops once the standing `main` merge reaches it. `alpha` keeps building
  whatever tree it holds, because it is named.
- **Never add `ignoreCommand` to `vercel.json`**: it overrides the project
  setting of BOTH projects, and `boostmebuddy` would build `alpha` and `beta`
  again (or `boostmebitch` would stop building them).
- **A preview by hand**: a `"<branch>": true` line in `vercel.json` on that
  branch only, taken out before it merges. Never `vercel deploy` from a
  checkout: with no `.vercelignore` it uploads untracked files such as a plain
  `.env`. Google sign-in still does not work on a `*.vercel.app` preview.
- **Undo**: in `vercel.json`, delete the `"**": false` line (and the three `true`
  lines with it), and empty the Ignored Build Step of `boostmebuddy`. Every branch
  then builds in both projects again, as before 2026-12-13. Keep the workflow: it
  costs nothing.

## The beta site

`beta.boostmebitch.com` is a domain on the `boostmebitch` Vercel project, bound
to the branch `beta`, so it builds with the Preview environment and a push to it
never changes the production deployment. **`beta` is `origin/main` plus the PR
branches listed in `.beta-branches`, and it is rebuilt from scratch each time.**
That file exists only on `beta`.

**Three sites, three jobs (Chad, 2026-12-07):** `www` (`main`) is the live
site, and a major site change goes straight to `main`; alpha (`ui-batch`) is for
really crazy experiments; beta is for things people can check out that Chad is
not sure are needed yet. **So beta is `main` plus the branches Chad picks to show
people.** On 2026-12-07 Chad dropped `ui-batch` from the list; **on 2026-12-12 he
put it back** ("Can we move the alpha changes over to beta?"), so beta now shows
the alpha changes too. **Beta follows `main`, and `ui-batch` while it is listed**:
after every merge into `main` or into `ui-batch`, the agent that merged rebuilds it
(Chad, 2026-12-07: "an agent makes beta rebuild from main after each merge, like
alpha").

**`ui-batch` stays listed only while a PR with head `ui-batch` is open** (now the
batch PR into `main`). The script finds a branch's PR by its head, and a branch
whose PRs are all merged leaves the list. So when Chad merges the batch PR, the
next rebuild removes `ui-batch` from the list (its code is then on `main`). When
the next batch PR into `main` is open, add it again: `npm run beta -- add ui-batch`.

```bash
npm run beta -- list
npm run beta -- add 512 507 505     # a PR number or a branch name
npm run beta -- drop 505
npm run beta -- rebuild             # after each merge into main or ui-batch (CLAUDE.md), or when a listed branch moved
git push origin beta                # the plain push each command prints
npm run beta:test                   # the script against real git, no network
```

**After your PR merges into `main` or into `ui-batch`, rebuild beta.** After the
standing step for `ui-batch` (merge `main` into it, then push the new `alpha`
commit), so the rebuild takes the new `origin/ui-batch`, run
`npm run beta -- rebuild` and the `git push origin beta` it prints, each as its own
command. It is a plain fast-forward, the same method as `alpha`, so the push guard
shows no box (Chad's exception for `beta`, 2026-11-17) and Chad has no step. If git
refuses it, another rebuild reached `origin/beta` first: run the rebuild again. **A
merge that Chad makes on GitHub himself starts no rebuild**: beta gets it at the
next agent merge, or run the two commands by hand.

The script works in a temporary worktree, so the checkout it runs from does not
change, and it moves only the local `beta`. **It never pushes**: a push from inside
a script is invisible to the hook that reads each command. **The rebuilt tree goes
into a commit whose first parent is the `origin/beta` the list was read from** (the
second parent is the rebuild, so `origin/main` stays an ancestor). So the push is a
fast-forward: no force, no box, and a stale rebuild from the other machine is
refused as a non-fast-forward instead of overwriting the list it pushed. The tree
is still built from scratch, so a dropped PR leaves no trace in it. It drops an
entry whose PR is merged, because a squash merge changes the patch id and merging
that branch again conflicts with its own change on `main`.

- **`rebuild` leaves a broken branch out and goes on.** A listed branch that no
  longer merges on top of `main`, or that is gone from origin, is left out of that
  build. It stays on the list, so the next rebuild tries it again, and the output,
  the commit and the list file (`# Left out of this build: ...`) name it;
  `npm run beta -- list` shows it too. Tell Chad which branch was left out. Beta
  never holds a half-merged branch. `add` and `drop` still stop on such a branch.
- **Fix a conflict on the PR branch**, usually by merging `main` into it, so the
  next rebuild takes it again. A rebuild keeps no resolutions.
- **`beta` never merges into `main`.** Each feature still lands through its own
  PR. The script refuses to run if `.beta-branches` ever appears on `origin/main`.
- **The list is read from `origin/beta`**, so both machines agree. A second `add`
  before a push starts from the old list, and each command warns, naming what local
  `beta` holds.
- **Each rebuild is a new commit, so Vercel builds beta after every merge into
  `main`**, on the `boostmebitch` project only (`boostmebuddy` skips it: "Which
  branches Vercel builds").

**Beta protects the code, not the data.** It uses the same relays, the same
`SITE_NOSTR_SK` and real sats. Favorites (kind:10333) and the kind:30078 wallet
and settings backups have one copy per user across all deploys, so a beta bug can
damage them. Boost notes keep `BRAND.origin`, so their links open `www`. A note
for a song from a beta community playlist is a BUDDY note: beta leaves
`NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN` unset, so every playlist it publishes lives at
`www.boostmebuddy.com`, and `noteBrandFor` gives the note Buddy's words, Buddy's
`via` and, when the site signs, Buddy's key (see "Community playlists database"
below). Only a playlist on a test feed origin keeps the bitch words. Its Heard-on
line carries no link (`docs/nostr.md`). Browser
storage is per origin, so on beta you sign in and connect the wallet again.

**`NEXT_PUBLIC_BETA=1` marks the build** (`lib/beta.ts`), and it is inert anywhere
else. It shows a `BETA` tag on the screen edge, because an installed app has no
address bar; it sets `noindex`, because Vercel adds no `X-Robots-Tag` to a preview
on a custom domain; and it makes the bug report's `site` say
`beta.boostmebitch.com`. It does NOT change `BRAND.domain`, which a NIP-05 and
every boost note read. `npm run e2e:beta` drives all three at phone size, in each
mode (`BETA_EXPECT=on`, `alpha` for the alpha site below, `off`), and never files
a report.

**Its variables are scoped to the branch `beta`**, so PR previews do not get them.
The Preview environment already holds the rest.

| Variable | Why beta needs it |
|---|---|
| `NEXT_PUBLIC_BETA` | the marker above |
| `GITHUB_BUG_TOKEN` | the bug report; sensitive, so it is pasted by hand |
| `NOSTR_INDEX_URL`, `NOSTR_INDEX_KEY` | beta reads like production; the app sends no write to the index |
| `PLAYLIST_DB_URL`, `PLAYLIST_DB_CA` | same; `lib/playlist-db.ts` is read-only |
| `COMMUNITY_DB_URL`, `NEXT_PUBLIC_COMMUNITY_PLAYLISTS`, `ADMIN_NPUBS` (and `COMMUNITY_DB_CA`) | community playlists on the REAL store, the one production reads; see "Community playlists database" below |
| `NEXT_PUBLIC_IRC_GATEWAY_URL` | the IRC chat beside an opted-in live show (`docs/irc.md`), set on beta since 2026-11-21 and on Production of both projects since 2026-11-26; the chat leaves beta with #646 (Chad, 2026-11-27). The gateway's `wss://` address on Chad's box (thelounge-candr). Unset or not `wss://`: no chat anywhere. `NEXT_PUBLIC_`, so a change needs a rebuild, and each origin that serves it (both brands' sites and beta) must be in the gateway's `[allowed_origins]` |
| `VERCEL_FORCE_NO_BUILD_CACHE` | `1` since 2026-12-30: each beta build starts with an empty cache (below) |

The `boostmebuddy` project does not build `beta` (since 2026-12-13): its Ignored
Build Step skips every branch but `main`.

**A beta or alpha build that runs out of memory: the restored build cache.** On 30 December 2026
three beta builds and one alpha build ran out of memory on Vercel with the restored build cache; the
same files built without the cache. It happened on 23 December too. So `VERCEL_FORCE_NO_BUILD_CACHE=1`
is set for the Preview branches `beta` and `alpha` of the project `boostmebitch`, and for nothing
else: Vercel then skips the restore at the start of the build, and still saves a cache at its end
([Vercel's page](https://vercel.com/docs/deployments/troubleshoot-a-build)). A build takes
longer for it. If one still runs out of memory, the cache is not the cause: do not start it again
and again. In GitHub's status it reads only "Deployment has failed"; `vercel inspect <dpl id> --logs`
names the memory. The site keeps its last good build.

## What is on where

**`GET /api/site-features` says which switched features a site has**, on or off: `{ site, build, features: [{ id, name,
on }] }` (`lib/site-features.ts`). It is public, takes no input, and is made once per build, so the answer is that of
the build that serves it. Chad's Mac app reads it to show how alpha and beta differ from the main site, so an `id` is
never renamed. Each `on` is the switch that the code asks. **A new switch takes a line there**: `check:sitefeatures` is
red for a new `NEXT_PUBLIC_` variable, a new value in `lib/beta.ts`, and a new file that asks `IS_ALPHA`. Google sign-in
has no line: it is an account at Google that a site has or has not. A site whose build is older than the route answers 404.

## The alpha site

**Three stages (Chad, 2026-12-06):** alpha is what Chad is testing now
("drastic changes"), beta is the public release of new things, the main site is
what is good enough. `alpha.boostmebitch.com` is the address of the first stage,
so a test branch no longer needs a new preview address each time.

**The branch `alpha` holds the CODE of one branch, the branch under test, in a
commit of its own.** No list, no script (Chad: "I don't know if I need this much
stuff"). It follows **`ui-batch`** since 2026-12-06. The domain is bound to
`alpha`, so the address never changes when the work does.

- **Vercel builds nothing for a commit it built before (measured 2026-12-06).**
  `alpha` pushed at `ui-batch`'s own commit got no deployment; the same tree in a
  new commit built in about a minute. So `alpha` never holds another branch's
  commit: each update is a NEW commit whose tree is the source's tree.
- **After a merge into the branch that `alpha` follows**, write that commit and
  push it. Its first parent is the old `alpha`, so the push is a fast-forward;
  `alpha` is not a release branch to the push guard, so there is no box. Make the
  push a Bash call of its own: beside other commands the guard cannot tell the
  branch, and Chad gets a box. Do not use `git merge`: a merge can conflict, and after `ui-batch` is made again from
  `main` it can keep old lines with no message (see "Re-landing a reverted
  feature" below). This writes the source's tree exactly:
  ```bash
  git fetch origin
  C=$(git commit-tree 'origin/ui-batch^{tree}' -p origin/alpha -p origin/ui-batch \
      -m "alpha: ui-batch at $(git rev-parse --short origin/ui-batch)")
  git branch -f alpha "$C"                 # never while `alpha` is checked out
  ```
  ```bash
  git push origin alpha                    # alone, in its own call
  ```
  ```bash
  git diff --quiet origin/alpha origin/ui-batch && echo same
  ```
  The last line is the check before you say a build is Ready: `alpha` holds the
  code under test, not an older copy.
- **To follow another branch** (a new test, or a new `ui-batch` after a batch
  merged into `main`), use the same lines with that branch's name. The push is
  still a fast-forward. Then change the branch name in this section and in
  `CLAUDE.md`.
- **`NEXT_PUBLIC_ALPHA=1`** (`lib/beta.ts`, `SITE_STAGE`) marks the build as
  `NEXT_PUBLIC_BETA=1` marks beta: an `ALPHA` tag, `noindex`, and
  `alpha.boostmebitch.com` as the bug report's `site`. It also turns on the repair of
  old favorites copies (`docs/nostr.md`, "An older copy on a relay"), alpha only. The flag
  is set on the `boostmebitch` project, Preview, **scoped to the branch `alpha` only**, and
  it must exist before an `alpha` build: Next inlines it. `BETA_EXPECT=alpha npm run
  e2e:beta` checks a build.
- **Alpha shows every screen `www` has (Chad, 2026-12-08: "add all the UI
  items to the site so I can see them. I don't really need that to work right
  now").** So it has every setting an agent can copy, and a feature still
  missing its secret says it is off, never a 404, a crash or an empty spot.
  Each is on the `boostmebitch` project, Preview, **scoped to the branch
  `alpha`**, copied by pipe from beta's record or the source of truth (compared
  by hash, never printed), and needs a new `alpha` build after a change:
  `NEXT_PUBLIC_COMMUNITY_PLAYLISTS`, `ADMIN_NPUBS`, `COMMUNITY_FEEDS`,
  `NOSTR_INDEX_URL`, `NOSTR_INDEX_KEY`, `NEXT_PUBLIC_IRC_GATEWAY_URL`,
  `PODPING_ENDPOINT_URL`, `PLAYLIST_DB_URL` and `PLAYLIST_DB_CA` (2026-12-08;
  the last two from `.env.local`, see vibe-kit `secrets-map.md`).
- **`COMMUNITY_DB_URL` is on alpha since 2026-12-12** (type sensitive, so
  Vercel could not give beta's copy back: Chad pasted it from the Neon console
  with `~/Vibe/agent-dispatcher/handoffs/alpha-community-db-url.sh`, hidden
  input, and an agent rebuilt `alpha`; the Railway address since the move, see
  "Community playlists database"). Saving playlists and clips works there;
  checked with one clip on a candr episode, saved and deleted by its owner
  (`/api/clips?recent=1` lost its `configured: false`, `/api/clips/admin` went
  from 503 to 401). **It is the ONE real database** that `www` and beta serve
  (Chad's yes, 2026-12-08), so a playlist or clip made on alpha is real data and
  an unfinished maker on alpha writes it: test a publish on the local Postgres
  (`docs/testing.md`), never on alpha; a one-off check on alpha deletes what it
  made (a clip delete keeps its row, so `/clip/<id>` answers 410). A Podcast
  Index notice never leaves alpha (`piNotifyBase` allows production and the branch
  `beta` only); a podping does since 2026-12-19 (`podpingEndpoint`). A new value needs a new `alpha`
  commit, as every server value does.
- **Not on alpha yet, each a line in Chad's To do note:**
  - `GITHUB_BUG_TOKEN` (sensitive): a report says reports are not set up.
  - Google sign-in: `https://alpha.boostmebitch.com` is not an authorized
    JavaScript origin of the OAuth client (Google Cloud console).
  - The IRC chat: the gateway's `[allowed_origins]` (thelounge-candr
    `gateway/config.conf`) does not name alpha, so the socket is refused.
- **Off on alpha on purpose:** `COMMUNITY_PI_NOTIFY` (a Podcast Index add is public
  and permanent). Same relays, same
  `SITE_NOSTR_SK`, real sats, as beta.
- **Buddy's cross-brand CORS list names alpha** (#846, Chad's yes, 2026-12-08):
  `lib/cross-brand-cors.ts` lists www, beta and alpha, and only Buddy's production
  deploy serves it, so a boost note in Buddy's words on alpha gets Buddy's stamp and
  site key, as on www. Buddy's real key thereby signs notes that alpha's unfinished
  code builds; that is the trade Chad accepted. Measured after the merge: Buddy's
  three signing routes answer alpha's preflight with its origin, and a page on
  alpha reads their 400 answers.
- **Chad's one step:** the DNS record at Namecheap: type A, host `alpha`, value
  `76.76.21.21`, as beta's. Boost Me Bitch only; Buddy has no alpha.
- **Retiring alpha, in this order:** first merge into `main` the removal of the
  origin from `lib/cross-brand-cors.ts` (with its `check:brand` vector and the alpha
  mentions in `docs/security.md` and `docs/nostr.md`), and wait until Buddy's
  production deploy of it is live. Then remove the Vercel domain and the DNS record
  together, but only when no old link needs its redirect any more (the next
  section). A record left behind lets another party claim the host, and a listed
  origin would then read Buddy's signing routes from it.

## A feature moves to another site: its old links redirect

Chad, 2026-12-24: "anytime we move a feature but shares a link or has a link to the site
baked into it. We set up a redirect for it". When a feature goes from alpha or beta to
another site:

- **Find every link that it already gave out:** a share link, a link inside a Nostr event
  (its author signed it, so we cannot change it), an RSS feed, a boost note.
- **In the same change**, the new links use the new address, and the old address redirects
  to the same page there, with the same path and id. The old host stays alive for that.
- **A new feature that gives out a link has its origin in ONE constant**, as
  `lib/clip-links.ts` does, so that the move is one line.
- **The example is clips:** `CLIP_EVENT_ORIGIN` becomes `CLIP_LINK_ORIGIN`, and alpha's
  `/clip/<id>` redirects there. Not built yet: clips stay on alpha until Chad says so. They
  can then go straight to the main site, with no stop on beta (Chad, same message).

## Re-landing a reverted feature: the merge will not tell you what it dropped

**Measured 2026-09-13, merging `feat/favorites-new` (downloads + listen queue +
new episodes + an audit pass) onto a `main` that had reverted downloads (#389).**
`git merge` reported **seven** conflicts. The damage was in the files it said
nothing about.

**A merge only conflicts where BOTH sides touched a file.** A revert is a commit
like any other: it deletes and edits files. Where the feature branch had not also
touched those exact files — which is most of them, since the branch is *newer*
than the code it built on — the revert's deletions and edits apply **unopposed**,
silently, and the result builds green.

That merge silently:

- **deleted twelve files** the feature needs — `app/downloads/page.tsx`,
  `app/sw.js/route.ts`, `components/download-button.tsx`,
  `components/downloads-page.tsx`, `docs/downloads.md`, `lib/build-id.ts`, all
  five of `lib/downloads/`, and `scripts/e2e-downloads.mjs`;
- **stripped the wiring out of eighteen more** — `next.config.mjs`'s `BUILD_ID`,
  `components/sw-register.tsx`, `<Player>`'s local-source branch, `lib/store.ts`,
  `lib/types.ts`;
- **re-added `public/sw.js`**, a static file that SHADOWS the route at
  `app/sw.js/route.ts` which serves the worker with its build id.

Only `scripts/check-downloads.mjs` conflicted, and only because the audit pass had
independently edited it.

**Resolve it by computing the set, never by reading the conflict list.**

```bash
git show --name-only --format="" <the-revert-sha>          # every file it touched
git show --name-only --format="" <each-commit-since>       # main's real new work
comm -12 <(sort revert.txt) <(sort new.txt)                # the only hand merges
```

Every file the revert touched takes the feature branch's side; the **overlap**
with main's genuine new work is the only part needing judgement. On that merge the
overlap was one file, `CLAUDE.md`. Then check the other direction too — files the
revert *added back* — with `git diff --diff-filter=A --name-only <base> origin/main`,
which is how `public/sw.js` was caught.

**Typecheck, lint and `next build` all passed on the broken merge.** The four e2e
suites are what would have caught it, and only because the features have them.

## Dependency advisories — which ones are actually reachable

`npm audit` is noisy here because Next bundles its own copies of things, so the
useful question is never the count. It is *which decoder or parser does an
attacker's bytes actually reach.* Two answers this repo has already had to work
out, both easy to get backwards:

**`sharp` IS reachable and must be kept current.** `app/api/art/route.ts` fetches
a feed-supplied URL and hands the body to sharp on every cover it resizes — the
busiest route in the app. The comment in `next.config.mjs` explaining why
`images.remotePatterns` is empty says the `/_next/image` pipeline only ever
decodes `public/hero.jpg`; that is true **of that pipeline** and is not a
statement about sharp overall. Read as one, it is a licence to sit on a libvips
advisory while the art route feeds the same library arbitrary bytes all day.
sharp was pinned at `^0.34.5` against four high-severity libvips CVEs for
exactly that reason. The route's own guards (`safeFetch`, the 12 MB cap,
`limitInputPixels`, `artTypeVerdict`) bound *what* reaches the decoder; they do
not patch the decoder.

**Verify a sharp major before believing it.** 0.34 → 0.35 is a major bump, and
what matters is not the changelog but whether the exact pipeline still runs:
`sharp(bytes, { animated: false, limitInputPixels })` → `.resize(w, w, { fit:
'cover', position: 'centre', withoutEnlargement: true })` → `.webp({ quality:
78, effort: 4 })` → `.toBuffer()`, across every allowed width, plus the two
failure directions that are *supposed* to throw (an over-`limitInputPixels`
input, and bytes that are not an image). A blank cover on twelve surfaces is
what a silent regression here looks like, and `npm run check:art` will not see
it — that script pins `artWidth`/`artCandidates`/`artTypeVerdict`, which are
pure functions that never touch sharp.

**`postcss` inside `next` is overridden, not forced.** `next@15.5.29` pins
`postcss@8.4.31`, and only `next@16` — a breaking major — moves it. Since
2026-12-10 `package.json` `overrides` (`next > postcss: "$postcss"`) gives Next the
top-level `postcss` instead, with Next still on 15; the built CSS was
byte-identical. The advisories were build-time source-map and stringifier issues
against the CSS being compiled, which here is our own `app/globals.css` and
Tailwind's output, not anything a feed or a visitor supplies. Remove the
override with the Next 16 upgrade. The `ws` override beside it and the reasons:
`docs/security.md` ("Known advisories").

## Community playlists database

`lib/community/store.ts` is the one writer of the community-playlist tables. Run `npm run community:schema` once on each database: with `COMMUNITY_DB_URL` set to a local one, or with it unset for the live one (it asks first; `scripts/community-db-tool.mjs`). It refuses any other address. The script is idempotent: a second run changes nothing, and it also moves the timestamp defaults of a table made by an older copy of the file. **Run it on the test database and on the production database BEFORE you set `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on`**: with the switch on and no tables, every write fails.

| Variable | Use |
|---|---|
| `COMMUNITY_DB_URL` | Postgres connection string. Unset: the list route answers `{ playlists: [], configured: false }` and the other routes answer 503 `playlists are not configured`; with the switch on, the maker and `/playlists` then say "Saving playlists is off on this site for now" and the maker signs and sends nothing (`communityStoreOff`, `e2e:communityui --nodb`) |
| `COMMUNITY_DB_CA` | Root CA (PEM, or one line with `\n`) of a hosted database: the real one needs it. Unset: a database on this machine is reached without TLS, any other host only with a certificate of a public CA (`lib/community/db-tls.ts`) |
| `ADMIN_NPUBS` | npubs (comma or space separated) that may use `/api/admin/overview`, `/api/community-playlists/admin`, `/api/clips/admin` (with `NEXT_PUBLIC_CLIPS=on`) and the red X routes (`/api/demu/admin`, `/api/new-music/admin`, `/api/most-favorited/admin`). With the playlists switch OFF, a valid npub here is also what makes `/admin` exist, with its red X tabs alone (`adminPageOn`, `lib/admin-gate.ts`); unset there, `/admin` and those routes are a 404. The page reads it at BUILD time, the routes per request |
| `NEXT_PUBLIC_COMMUNITY_PLAYLISTS` | `on` turns every community-playlist route and surface on; anything else answers 404, except the reads `COMMUNITY_FEEDS` keeps |
| `COMMUNITY_FEEDS` | Server only. `on` keeps a published playlist working with the feature off: its feed and cover (`/feeds/playlists/*`), playing it from its feed URL, and finding it by guid. The maker, the list, search, admin and every write stay 404 |
| `NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN` | Origin of the public feed URLs. Default `https://www.boostmebuddy.com`; local tests set `http://localhost:3123` |
| `NEXT_PUBLIC_NOSTR_PLAYLISTS` | `on` lets the deploy read and write kind 32333 playlists (docs/feeds.md, "Nostr-only playlists"): a `?playlist=naddr1…` link opens one, the maker offers Nostr only, and an account's RSS playlist gets a Nostr copy at a PUBLISH or SAVE with "Also send to Nostr" ticked (off until the account ticks it). Anything else: the deploy neither reads nor writes the kind. Inlined at BUILD time. Set on alpha only: the `boostmebitch` project, Preview, scoped to the branch `alpha` (Chad, 2026-12-15: he released #912 for alpha). Not on beta, `www` or Buddy (Chad, 2026-12-14: "I'm not ready to put this on a site yet") |
| `NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS` | `on` makes an account's PUBLISH and SAVE of an RSS playlist, with "Also send to Nostr" ticked, send a POINTER (its feed URL, feed GUID, title and cover, no songs; docs/feeds.md, "The pointer form") in place of the full copy, and opens `/api/nostr/playlist-trust`. Independent of `NEXT_PUBLIC_NOSTR_PLAYLISTS`. Anything else: no pointer is written or read, and the trust route is a 404. Inlined at BUILD time. Set on alpha only since 2026-12-20 (Chad): the `boostmebitch` project, Preview, scoped to the branch `alpha`. Never Production, `beta` or the `boostmebuddy` project without a new yes. |
| `NEXT_PUBLIC_CLIP_EVENTS` | `on` shows POST TO NOSTR under a made clip video (kinds 35333 and 1), and draws a clip note in the comments as a card with ▶ (docs/feeds.md, "Clips on Nostr"). It needs `NEXT_PUBLIC_CLIPS=on` too. Anything else: the deploy sends neither, and a clip note is an ordinary comment with a link. Inlined at BUILD time. Set on ALPHA ONLY (Chad, 2026-12-20): the `boostmebitch` project, Preview, scoped to the branch `alpha`. The form is a draft, so it stays off on beta, `www` and Buddy also when the clips go live there, until Chad says so. |
| `COMMUNITY_PI_NOTIFY` | `on` announces each published or saved community playlist to Podcast Index (`lib/community/pi-notify.ts`: a keyless `hub/pubnotify`, a second one 15 s later, then a read-key lookup of the PI id; within the rules of `piNoticeAllowed`), test playlists included. PUBLIC AND PERMANENT: PI has no delete. It also needs the feed origin `https://www.boostmebuddy.com` and Vercel production or the branch `beta`; a PR preview and a laptop never send. Set it on the `boostmebitch` Preview environment scoped to branch `beta`, and on Production of both projects, ONLY when Chad says so: it is off everywhere since 2026-11-29 ("Turning on Podcast Index" below). The pubnotify needs no key; the lookups use the read-only `PODCAST_INDEX_KEY`. Needs the three `pi_*` columns (`npm run community:schema`), or it sends nothing. `PI_NOTIFY_API` and `PI_NOTIFY_SETTLE_MS` (tests only) point it at a loopback stub and shorten the wait |
| `COMMUNITY_PODPING` | `on` is the podping's OWN switch (since 2026-12-16; `COMMUNITY_PI_NOTIFY` no longer turns it on or off): with the two `PODPING_*` below, each published, saved or deleted community playlist gets a podping, one per feed in 10 minutes at most, the first under the same daily caps as the Podcast Index notice (`podpingAllowed`; a delete's podping asks no throttle and no caps, and goes only for a feed that had a podping before). With `COMMUNITY_PI_NOTIFY` off, no Podcast Index call is made at all. PUBLIC AND PERMANENT (Hive). The first podping makes its two `podping_*` columns. On for every deploy that saves playlists (Chad, 2026-12-19: "across all versions"): Production of both projects, and the `boostmebitch` Preview environment scoped to `beta` and to `alpha` |
| `PODPING_ENDPOINT_URL`, `PODPING_BEARER_TOKEN` | Both set, and `COMMUNITY_PODPING=on`, send a podping (medium `musicL`) through Chad's msp-podping-service when a community playlist is published, saved or deleted, within the rules of `COMMUNITY_PODPING` above (`lib/community/podping-notify.ts`). PUBLIC AND PERMANENT: it is written to Hive. The endpoint is the pusher's address (`https://…`, the `musicL-playlist-updater` value) and the token is `PODPING_BEARER_TOKEN` there, the Railway `PODPING_SHARED_SECRET`; mark the token *sensitive*. Same places as `COMMUNITY_PODPING`. A PR preview and a laptop never send. Tests use a loopback stub and a test token |
| `GITHUB_ARCHIVE_TOKEN` | Optional, sensitive. After each publish, edit and delete, the server asks GitHub to run `playlist-archive.yml`, which copies every playlist feed to the `playlists` branch (`lib/community/archive-notify.ts`). A fine-grained token on this repo only, with Actions: Read and write and nothing else; sent only where the feed origin is `https://www.boostmebuddy.com`. Set it on the `boostmebitch` Preview environment (branch `beta`) and on Production of both projects. Unset: no request, and the workflow's schedule still copies (set to 15 minutes, really hours apart: "The GitHub copy of the playlists"). `PLAYLIST_ARCHIVE_API` (tests only) points it at a loopback stub |
| `COMMUNITY_COLLECT_LISTS`, `COMMUNITY_COLLECT_POINTERS`, `COMMUNITY_COLLECT_PODPING`, `PODPING_VIEWER_URL` | Server only, each `on` only for the exact value `on`, OFF everywhere but `COMMUNITY_COLLECT_LISTS` on BETA (Chad, 2026-12-19; the sites are then read only from `/admin/found`): the playlist collector's three sources (docs/feeds.md, "Collected playlists"; #947, parked). Any one on adds `/admin`'s Found tab (read at build time, so redeploy) and its route; beta has both with every switch off (`foundTabOn`), and then asks no source; `COMMUNITY_COLLECT_PODPING` also needs `PODPING_VIEWER_URL`, the podping viewer's base URL. The first SHOW or HIDE creates `playlist_collect_decisions`, the first check `playlist_collect_lists`. Chad sets them |

### Where the database is: StableKraft's Postgres server on Railway

Since 2026-12-23 it is the database `bmb_community` on the Railway project "Postgres" (service Postgres, Postgres 17), the server that also holds StableKraft's own database. It was the Neon project `bmb-community-test` before; that project's free 100 CU-hours of December were used up by the 23rd. Chad chose the shared server because it already runs and has room.

- **The role `bmb_community` owns this one database and nothing else**: no superuser, 100 connections at most (the server takes 500), a session idle for 5 minutes is closed. It can open a connection to StableKraft's database (Postgres lets every role do that until its owner revokes it) and read none of its tables there, only 2 relations that are open to every login (measured 2026-12-23). The extension `pg_stat_statements`, installed there, opens exactly two views to PUBLIC, and they hide other logins' query texts (`e2e:dbmove` holds that count). The copy script prints the names on each run. **Never change StableKraft's database, its roles or the server's settings for this app.**
- **TLS is pinned.** Railway's certificate comes from its own root CA, so `COMMUNITY_DB_CA` is needed beside the URL (the same value as `PLAYLIST_DB_CA`). Put no `sslmode` in the URL: in `pg` it replaces the CA setting. A hosted address with no CA fails, it does not go on in clear text (`lib/community/db-tls.ts`, `check:community`).
- **The address is in the Mac mini Keychain**, item `shared/boostmebitch-community-db-url` (vibe-kit `secrets-map.md` lists the copies). Each site's copy ends in its own `application_name` (`bmb-www`, `bmb-buddy`, `bmb-beta`, `bmb-alpha`), so `pg_stat_activity` names the site behind a connection. To run the schema file on it: `npm run community:schema` with `COMMUNITY_DB_URL` unset. **Never give `psql` or `pg_dump` the address as an argument** (`ps` shows it), and never `PGSSLMODE=require` (it does not check the certificate): that script does both right.
- **Count CONNECTIONS now, not wakes.** This server does not sleep, so there is no monthly allowance. Each serverless instance holds up to 3 connections (`max: 3`), so the limit is about 33 busy instances over the four sites. **The caches made for Neon stay** (the feeds' CDN copy, the shared live list, the 2-hourly cron): they keep a feed up while the database is down, and StableKraft's server quiet.
- **It goes down with StableKraft's server.** A restart, an upgrade or a full volume (5 GB) there takes saving, `/playlists` and `/clips` with it; the feeds answer from the CDN for up to a day.

**Backups.** Railway backs up the whole volume each day and each week. **Restoring such a backup puts StableKraft's data back too**, so never use one for this database alone: restore it to another service and copy this database out. For a copy of this database alone, on the Mac mini (it holds private rows: npubs, bans; keep it out of every repo):

    node scripts/community-db-tool.mjs backup    # ~/.local/state/boostmebitch/backup/, mode 600

`pg_restore` puts it back into an EMPTY database. The published feeds are also on the `playlists` branch ("The GitHub copy of the playlists").

**How it was moved, and the way back.** `scripts/community-db-copy.mjs` made the database and copied Neon into it; `scripts/community-db-switch.mjs` moved the four sites (2026-12-23, 10 tables, 154 rows, no row lost; the playlist list, the feeds and the API answers were byte for byte the same after it). Chad runs both in a Terminal window; they print names, counts and checksums only. The copy is a three-way merge against the last run (schema `bmb_move` in the new database), so it is safe to run again at any time (it never changes a password: a database that does not answer stops it), and it brings a late write from an old deploy (Vercel keeps an open tab on its old deploy for 12 hours). `npm run e2e:dbmove` tests both on two local servers.

- **Back to Neon: `node scripts/community-db-switch.mjs --back`.** Neon still has its data as of the move. What was saved after it (playlists, edits, deletes, clips, bans, hides) is NOT there and stays on Railway, so a deleted playlist would be public again. It works only while Neon answers, and with the Neon address in the Keychain: after a new password there, delete the item `shared/boostmebitch-community-neon-url` and run the copy script, which asks for the new address.
- **A new password for the live database**: `node scripts/community-db-tool.mjs password`, then at once `node scripts/community-db-switch.mjs --neon-stopped`. Neither needs Neon. The four sites have no saving, no `/playlists` and no `/clips` between the two, about 6 minutes; the feeds answer from the CDN. A tab that is still on an old deploy cannot save until a reload. The first is refused from Wednesday 14:00, so that the second is still allowed. After a LEAK also end the role's old sessions (`pg_terminate_backend`): a new password does not close an open one.
- **When Chad has deleted the Neon project**: remove the Keychain item `shared/boostmebitch-community-neon-url`, the files `community-db-neon-*` and `community-db-switch.json` in `~/.local/state/boostmebitch` (not `backup/`), and `drop schema bmb_move cascade` in the new database.

### Where each setting goes: beta and production

**There is one database, and it is real.** Beta writes the playlists, and production serves them, from the same `COMMUNITY_DB_URL`. Chad decided on 2026-11-12 that a playlist made on beta must keep working on the main site at launch, with no move and no redirect. **The maker is live on both production sites since 2026-12-02.** Beta's playlists are real data: never wipe that database, and never point beta at a test one.

**`NEXT_PUBLIC_*` values are compiled into the build.** Changing one in Vercel changes nothing until the project is deployed again, so redeploy after every change to the switch or the feed origin. The server-only values (`COMMUNITY_DB_URL`, `COMMUNITY_FEEDS`, `ADMIN_NPUBS`) also need a new deployment to reach the functions.

**Production.** BOTH projects' Production environment, because every feed address is on `www.boostmebuddy.com` (served by `boostmebuddy`) and a link to a playlist can open on either site:

1. `COMMUNITY_DB_URL` (the same database on both, and the one beta uses), `COMMUNITY_DB_CA`, and `COMMUNITY_FEEDS=on`.
2. `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on` (set 2026-12-02). Leave `NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN` UNSET: the feed origin defaults to `https://www.boostmebuddy.com`.
3. `buddy-sign-cors` must be deployed on `boostmebuddy`: the bitch site's notes (and beta's) for these playlists are Buddy notes, signed by Buddy's site key from the bitch origin. Without it a site-signed note for a playlist song fails (the payment is unaffected).
4. `ADMIN_NPUBS` on both: Chad's npub alone (Chad, 2026-12-01: "admin is just me"), set on `boostmebitch` 2026-12-01 and on `boostmebuddy` 2026-12-02. With the switch on, `/admin` has the playlist tabs and the DeMu tab; with it off, the DeMu tab alone.
5. Not set on Production (2026-12-02): `GITHUB_ARCHIVE_TOKEN` (Chad's secret, see "The GitHub copy of the playlists"), and `COMMUNITY_PI_NOTIFY`.

**Beta.** The `boostmebitch` project, Preview environment, every variable scoped to the branch `beta`, so a PR preview gets none of them and the feature is off there: `COMMUNITY_DB_URL` (the real database), `COMMUNITY_DB_CA`, `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on` and `ADMIN_NPUBS`. Leave `NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN` UNSET, so beta publishes every playlist at its final Buddy address. Then redeploy `beta` (`npm run beta -- rebuild` and the push it prints, or a redeploy in Vercel).

**Launch: done 2026-12-02.** Chad merged #673, #674 and #772 (`4e96b053`); then the switch was set on both Production projects, with `ADMIN_NPUBS` on `boostmebuddy`, and `boostmebuddy` was redeployed before `boostmebitch`. Nothing moved: every feed already had its final address. `COMMUNITY_FEEDS=on` stays, for the next paragraph.

**Turning the maker off.** In a spam flood, ban and delete in `/admin` first: the playlist tabs go away with the switch. Then remove `NEXT_PUBLIC_COMMUNITY_PLAYLISTS` from Production of both projects and redeploy both, which keeps every later fix; prefer it. Instant Rollback in Vercel is faster and works only with a build from BEFORE the switch, because the value is compiled in: `boostmebuddy-2yrgooo06` and `boostmebitch-j30d1wq7d` (2026-12-02) are the last ones. It drops every fix merged since, one project at a time, and later merges do not go live until it is undone. **Beta has its own switch**, on the Preview environment (branch `beta`), and writes the same database, so a rollback leaves it open to anyone: remove it there too and redeploy beta, or leave it on to keep its `/admin`. Published feeds, covers, stored playlists, GitHub copies, notes and favorites stay. While it is off a maker cannot edit or delete, and the playlist tabs of `/admin` are gone from that site.

**No daily limit on new playlists, by Chad's choice (2026-12-02):** "we're just gonna leave it off. Till It becomes an issue." What limits a flood today is 6 writes a minute per IP (in memory, per server instance), then ban and delete in `/admin`. Both are weak against a determined person: a guest gets a new key by clearing site data, so a ban stops one key, and the public list and `/admin` both show only the newest 200.

**The feeds are part of every playlist's address.** With both `NEXT_PUBLIC_COMMUNITY_PLAYLISTS` and `COMMUNITY_FEEDS` off on `boostmebuddy`, every `/feeds/playlists/*` answers 404, so every podcast app subscribed to a playlist loses it. To stop new playlists and keep the feeds, turn the feature switch off and leave `COMMUNITY_FEEDS=on`.

**Turning on Podcast Index (Chad's step).** **Done for beta on 2026-11-22, and turned OFF again on 2026-11-29** (Chad: "If that's what sends them to Podcast Index, then that needs to stay off, because I don't have write keys yet"): `COMMUNITY_PI_NOTIFY` was removed from the `boostmebitch` Preview environment (branch `beta`) and beta redeployed. The podping has its own switch (below). No environment of `boostmebitch` or `boostmebuddy` has the switch. The steps below are how to turn it back on. Chad's PI key is read-only and a keyless `hub/pubnotify` did not add a playlist (measured 2026-11-23), so Chad adds each playlist by hand from the `/admin` list "Not in Podcast Index" (docs/feeds.md, "NO KEY HERE CAN ADD A FEED"); since #666 the app never calls `add/byfeedurl`. **The three `pi_*` columns (#666) must be in the shared database before the notices work**: run `npm run community:schema` with `COMMUNITY_DB_URL` unset, on the Mac mini (beta and production share that database). Without them every feed still works and no notice goes out. No playlist on beta may come from a test: the playlist e2e scripts refuse any server or database that is not on this machine (`scripts/local-target.mjs`, docs/testing.md). Each submission is public and permanent, so the switch goes on only when Chad says so. (1) Run `npm run community:schema` that way. (2) Add `COMMUNITY_PI_NOTIFY=on` to the `boostmebitch` Preview environment, scoped to branch `beta`, and redeploy beta. (3) Nothing is sent yet: the existing playlists go only when someone presses SAVE on them, and new ones when they are published. So the first playlist in PI is the one Chad saves or publishes first. (4) Read the `[community-pi]` lines in the Vercel runtime log of that request: `first notice`, then two `hub/pubnotify … 200`, then `in Podcast Index as feed <id>` or `not in Podcast Index yet`. `no notice (<reason>)` names the rule that stopped it. The `[community-feed] read` lines of the feed origin's project show whether PI's crawler came. Remove the variable and redeploy to stop.

**The podping is on for every deploy** (Chad, 2026-12-19: "Let's start sending pod pings out for any playlist creation or update across all versions"). It is public and permanent, and it has its own switch, so it runs while `COMMUNITY_PI_NOTIFY` stays off. Three variables, on Production of `boostmebitch` and of `boostmebuddy`, and on the `boostmebitch` Preview environment scoped to `beta` and to `alpha`: `COMMUNITY_PODPING=on`, `PODPING_ENDPOINT_URL`, and `PODPING_BEARER_TOKEN` (sensitive). Copy the token only by a pipe from the Mac mini Keychain item `shared/podping-token` (vibe-kit `secrets-map.md` lists every copy), never through a chat. No manual database step: the first podping makes `podping_at` and `podping_first_at` (`ensurePodpingColumns`). Nothing goes out by itself: an existing playlist gets its first podping at its next SAVE, and a SAVE inside 10 minutes of the last podping sends none. In the Vercel runtime log of that request the `[community-podping]` line says `enqueued <feed url>` for success; `pusher answered 401` means the token is wrong. To stop: remove `COMMUNITY_PODPING` and redeploy.

### The GitHub copy of the playlists

`.github/workflows/playlist-archive.yml` copies every playlist feed to the `playlists` branch of this repo (docs/feeds.md, "The GitHub copy"). It is set to run every 15 minutes (GitHub runs it hours apart, see below) from the copy of the file on `main`, so it starts the day that file merges; the first run makes the branch. **Run workflow** on the Actions page starts one by hand. A red run is a failed push (the branch moved: the next run starts from its new tip) or a git error; a feed that could not be read is a yellow warning, and its old copy stays.

**Done for beta on 2026-11-22** (Chad made the token, named "Boost Me Buddy playlist copy"; `~/Vibe/agent-dispatcher/handoffs/set-github-archive-token.mjs` tested it and piped it to Vercel; a SAVE started the copy one second later). **Production of both projects: not yet** (the maker launched there on 2026-12-02 without it), so a publish there waits for the schedule. `GITHUB_ARCHIVE_TOKEN` makes the copy follow a publish within about a minute. The schedule alone is far slower than its 15 minutes: GitHub ran it 5 to 23 hours apart between 2026-11-27 and 2026-12-02. The site sends one `workflow_dispatch` after each publish, edit and delete. Unset, nothing is sent and the schedule alone keeps the copy. Make it a **fine-grained** personal access token: repository access **only `ChadFarrow/boostmebitch`**, permission **Actions: Read and write**, nothing else (Metadata: Read is added by GitHub). It cannot push, read code that is not public, or read secrets. What a leaked one CAN do: start, re-run or cancel this repo's workflows, at a branch or tag that already exists. That includes `android-release.yml`: on a branch it only builds, and on an old release tag with `publish` it releases that tag's APKs again. Set it as **sensitive** on the `boostmebitch` Preview environment (branch `beta`) and on Production of both projects, and redeploy. A fine-grained token expires: when it does, the dispatch fails in the function log (`[playlist-archive]`) and the schedule still copies, late.
