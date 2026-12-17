# The person picks the wallet; a WebLN pick stays — design

2026-12-17. Repo `boostmebitch`. Follows #958 (the looping `getBalance` box).

## Intent

Chad, 2026-12-17: "when the user connects the wallet or sends a boost, they should
just pick what wallet they want. And then we honor that. We shouldn't be trying to
auto connect. WebLN." And: "If the user picked WebLN, and they refresh the page,
then that's still what they picked, and we stick with it until they pick something
else."

Why: WebLN has "taken over" twice. #712 stopped a stored `webln` preference from
beating a connected NWC after a reload. The #958 report came from the other half:
`railWhenUnnamed`'s last line pays through any present extension, so a visitor who
never chose a wallet paid through Alby, and that payment turned the balance reads on.

## Goals

- WebLN pays only when the person chose it by a press on THIS device: the wallet
  modal's WebLN row or "Enable for this site", the WebLN row under "Switch wallet",
  or WebLN under "Pay via" in a boost modal.
- The choice survives a reload, and lasts until the person picks another wallet
  (connecting NWC or Spark, which disconnects WebLN through `clearOtherWallets`) or
  presses Disconnect.
- With no choice, a present extension is NOT a wallet: BOOST, a note zap and a
  streaming settle find no rail. The person picks in the wallet modal (main: the
  boost sheet's "⚡ NO WALLET — CONNECT ONE"; ui-batch: `useWalletFirst` opens it).

## Non-goals

- No change to NWC or Spark, to the rail order (pref while connected, then NWC >
  Spark > WebLN), or to the balance rules of #958 beyond the stored choice.
- No new UI. The WebLN card, the picker rows and "Pay via" stay as they are.

## Anti-goals (a failure even if it works)

- Any call to the extension when a page loads: no `enable()`, no `getBalance()`
  without a press or a payment.
- An old stored `railPref` of `webln` (written by every old fallback payment, and
  copied to other devices by the kind:30078 settings backup) counting as a choice.
- A present extension paying for someone who never picked it.

## Approaches

1. **A new device setting that records only a press on WebLN (picked).** Set by the
   presses above, cleared by Disconnect and by connecting another wallet. WebLN
   counts as the person's wallet when the setting is on AND the extension is
   present, or when it is enabled in this page load.
2. Reuse `railPref === 'webln'` as the choice. Rejected: every old fallback payment
   wrote it, and the settings backup copies it to the person's other devices, so
   the take-over would come back.
3. Call `enable()` on load when the setting is on (reconnect like NWC's restore).
   Rejected: that is the auto-connect Chad does not want, and Alby can show a box.

Chad picked 1 (2026-12-17, "yes").

## Decided

- One new `bmb:*` key, device-wide (an extension belongs to the browser, not to an
  npub), not in `EVICTABLE_PREFIXES` (a setting, not a cache). Its accessor in
  `lib/storage.ts`, its line in `docs/storage.md`.
- One function in `lib/v4v/webln.ts`, `isWeblnChosen()` = enabled in this page load,
  or (setting on and extension present). Every check that now means "WebLN is the
  person's wallet" uses it: `pickRail`/`railWhenUnnamed` (its input becomes
  `weblnChosen`; the presence line goes), `hasAnyWallet`, the wallet modal's
  `railConnected`/`getActiveRail`, `useWalletBalance`'s ready flag, the WebLN card,
  and the Spark restore's `otherWallet`. A check that means "the extension already
  answered `enable()`" keeps `isWeblnEnabled()`.
- `weblnEnable()` (after `enable()` succeeds) and `weblnPicked()` set the setting;
  `weblnDisable()` clears it. A change notifies `subscribeWebln`.
- After a reload with the setting on, the first payment calls `enable()` (a press of
  SEND, or a streaming settle the person turned on). The balance (#958) may be read
  once WebLN is enabled in this page load, because the stored choice is the
  person's own press; never before.

## Left to the builder

- The key's name, and whether a refused `enable()` at a payment keeps the choice
  (proposal: keep it; Disconnect is the way out, and each later ask follows a press
  or a settle the person turned on).
- The tests: `check:nwcerror`'s `railWhenUnnamed` vectors encode the presence line
  and change with this decision (name that in the PR). `e2e:weblnrail` section 3 and
  `e2e:weblnprompt` sections 2 and 6 drive the fallback and change to drive "no
  choice, no payment" and "a choice survives a reload". `WEBLN_PRESENT` in
  `scripts/cdp.mjs` and the e2e scripts with their own stub that need the extension
  to count as a wallet set the new key.
- `docs/wallets.md` ("The rail that pays when no rail is named"), the doc comments
  of `railWhenUnnamed` and `webln.ts`, and `use-wallet-first.ts` on ui-batch (its
  "Such a person pays, so is never sent to connect" becomes false).
- Where it lands: a PR against `main`, left for Chad's merge (as #958); after his
  merge, main into `ui-batch`.
