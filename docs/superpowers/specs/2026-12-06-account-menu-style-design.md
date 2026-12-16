# Account menu: one row style, like the wallet

**Asked for (Chad, 2026-12-06, from the phone):** the account (avatar ▾) menu
"needs to be more consistent ... each little setting has its own color scheme
and style"; "each little submenu ... needs to reflect the same style"; some
"Posting to Nostr" settings need better descriptions ("I wasn't sure what they
were"); "Put a little bug in front of" Report a bug. The wallet menu is the
model ("lightning one here is nice and consistent"). Keep the touch that
Lightning settings are yellow and Nostr settings are magenta. Then: "I think
the placement of the menu items is good, just the style needs to be a little
more consistent." On the receipts switch: "it was hard to tell what that is."

## Approaches

- **A (chosen, Chad: "a").** Keep every item where it is. The three switches
  (Hide likely spam, New count on the tab, Light mode) stay on the first
  screen, restyled to the wallet row: one glyph column, one label line, one
  value line, a divider, and an ON/OFF box on the right where there was one.
- **B.** Move the switches into a new "Display ›" screen, so the first screen
  has only › rows, exactly like the wallet. One more tap per switch. Not chosen.

## Design

- **One row look** for every row of the first screen, in a leaf
  `components/menu-row.tsx`: at least 52px, a `w-4` glyph cell, the label, the
  value under it, a `border-b`, and a trailing slot (`›`, an ON/OFF box, or
  nothing). `MenuRow` and the account look of the three switch rows use it.
- **The switch rows are shared** with the signed-out "Sign in ▾" dropdown
  (`auth-control.tsx`). They take a `look` prop: the dropdown keeps its own
  look (default, unchanged); the account menu passes `look="account"`.
- **Colour follows the host screen.** In the account menu every glyph and
  every ON box is magenta (`nostr`). The one Lightning row, Wallet backup, has
  a yellow (`bolt`) glyph. The receipts switches take a `tone` prop: magenta
  on "Posting to Nostr", yellow (default, unchanged) on the wallet's Streaming
  screen.
- **The header** gets the wallet's stamp: `◆ NOSTR ACCOUNT` in magenta, as the
  wallet has `⚡ LIGHTNING WALLET` in yellow. The name, npub, EDIT PROFILE and
  MY BOOSTS stay.
- **Report a bug and Sign out** get SVG icons (a bug, a door with an arrow).
  SVG, never a text glyph: tests find each button by its exact text.
- **Hover colour only where hover exists.** The rows' `hover:text-nostr` is
  limited to `(hover: hover)`, on these rows only. iOS keeps `:hover` on the
  last tapped element, which coloured one row's label magenta in Chad's photo
  (a known WebKit behaviour; not reproduced on a device here). Tailwind's
  `hoverOnlyWhenSupported` is NOT set: it would change every `hover:` in the app.
- **Sub-screens** keep "← Account" and the title. Each block gets the wallet's
  small uppercase label: "Boost notes", the receipts switch, "Your data on
  Nostr" (Favorites list, Wallet backup). On Keys, the private-lists block gets
  a "Private lists" label and a button that looks like the export key's.
- **Receipts copy** (same facts as `docs/value-playback.md`, plainer words):
  "Public record of my streaming payments" — "While streaming sats is on, each
  payment posts a small Nostr event: the show or song, the sats and the time.
  Nostr apps do not show it in a feed, but anyone can read it. Together the
  events are a public list of what you listen to." Totals: "Also publish a total per show or album" — "Anyone can see in one look
  how much you streamed to a show or album. One lookup also lists everyone who
  streamed to that show. A total can only go up, never down." The Posting row says
  "streaming record on". Each switch's accessible name is its own title (both
  were "Streaming payments").
- **Not changed:** `<ShareNostrPicker>` (also the boost modals' picker, a money
  surface), the wallet, `export-key.tsx`, the item order, any storage key.

## Left to the builder

Glyph choices for the switch rows (keep ⊘, ●), the exact SVG paths, spacing
inside the sub-screen blocks.
