# The alpha site

**Asked for (Chad, 2026-12-06):** "let's build out an alpha, because I would like one that if I'm doing drastic changes I can have, and then it's something I'll remember ... park this new UI version on the alpha." The stages, in his words: alpha is "stuff that I'm testing currently to see how it works", beta is "the public release of the new stuff", the main site is "when it's good enough". Earlier test branches (queueing, downloads) each had a preview address for a week; alpha gives them one address to remember. He does not want the address tied to a branch "that could change", and "I don't know if I need this much stuff ... more it's for myself".

## Approaches

- **A. `alpha` holds the code of one branch (chosen).** `alpha.boostmebitch.com` serves the branch `alpha`, whose tree an agent sets to the branch under test (today `ui-batch`). No list file, no script: a few git commands.
- **B. `alpha` is `main` plus a list, like beta (`scripts/beta.mjs`).** More machinery than one tester needs; Chad said "too much".
- **C. Bind the domain straight to `ui-batch`.** Chad declined: the address must not depend on a branch name that changes with the work.

## Design

- **The branch `alpha`** holds the tree of the branch under test, in a commit of its own (`git commit-tree '<source>^{tree}' -p origin/alpha -p <source>`). Measured 2026-12-06: Vercel builds nothing for a commit it built before, so `alpha` at `ui-batch`'s own commit got no deployment. The first parent is the old `alpha`, so every update, also a move to another branch, is a fast-forward and a plain push; `alpha` is not a release branch to the push guard, so there is no box. Not `git merge`: it can conflict or keep old lines.
- **The marker:** `NEXT_PUBLIC_ALPHA=1`, set in Vercel for the Preview environment scoped to the branch `alpha` only, does what `NEXT_PUBLIC_BETA=1` does: an `ALPHA` tag on the screen edge, `noindex`, and `alpha.boostmebitch.com` as the bug report's `site`. One stage per build; if both are set, alpha wins (the less finished one).
- **Vercel:** the domain `alpha.boostmebitch.com` on the `boostmebitch` project, bound to the branch `alpha`. Boost Me Bitch only. The variable exists before the first `alpha` build, because Next inlines it.
- **Chad's step, once:** the DNS record at Namecheap (A, `alpha`, `76.76.21.21`, as beta). Then he installs the app from the new address.
- **Not on alpha (on purpose):** the bug-report token, the IRC gateway, the read index, community playlists (all scoped to `beta` or Production), Google sign-in (not an authorized origin), and the cross-brand CORS list (`lib/cross-brand-cors.ts` lists beta, and only Buddy's production deploy can widen it).
- **Who moves `alpha`:** the agent that merges into the branch `alpha` copies. The rule goes in `CLAUDE.md` (it governs a step after a merge, in no file the agent opens) and `docs/ops.md` names the current source.

## Tests

`e2e:beta` gains `BETA_EXPECT=alpha` (tag says ALPHA, `noindex` in the robots meta, report site `alpha.boostmebitch.com`, no report filed), and `on`/`off` must still pass. After Vercel is set up, the same run against the `…-git-alpha-…vercel.app` alias.
