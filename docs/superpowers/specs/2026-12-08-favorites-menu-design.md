# Favorites settings move to the account menu (PR 4)

Part of the split approved by Chad on 2026-12-08 through bob (mockup B "no Library tab",
`~/Vibe/agent-dispatcher/handoffs/img/bmb-music/2026-12-08-podcasts-B-no-library.png`,
right-hand panel "Account menu": "Public/private, Backup, Restore, OPML move here. 'All
favorites' keeps the mixed list"). bob's brief: the settings go to the account menu with
"All favorites · N", and `/favorites` keeps only the list.

## Approaches

- **A. The controls inline in the menu, as the mockup draws them.** Rejected: the menu is
  a dropdown that closes on any press outside it and on Escape, and the controls publish
  the shared kind:10333 event (the mode switch, the private-half repair, RESTORE) from
  dialogs that render as their children. A dialog is portaled to `<body>`, outside the
  menu, so a press inside it closes the menu and unmounts the dialog mid-publish. A
  refusal from the cycle is a `null` the dialog shows; unmounted, nobody sees it.
- **B (picked). The menu shows the state and opens one root-hosted window.** The rows
  live in the menu; every control that publishes lives in "Your favorites", a
  `<ModalShell>` mounted once in `app/layout.tsx` beside `<FavoritesPrivacyPrompt>` and
  opened by a store flag, as `walletOpen` and `favPrivacyPrompt` are. Nothing that
  publishes is a child of the menu, the player, or a page.
- **C. A settings page.** Rejected: nobody asked for one, and it is one more route.

## Design

- **Account menu, first screen** (both forms, the header and the player): a "Your
  favorites" group above the existing rows, in the one row look (`MenuRowFrame`):
  - `♡ All favorites` — value: the same total `/favorites` counts (shows + items +
    device-only playlists), shown only when above 0 — goes to `/favorites`.
  - `◐ Who can see them` — value: the mode in the control's words (`LABEL`), or
    "Not set" (the control's own placeholder) — opens the window.
  - `⇅ Backup, restore, OPML` — opens the window.
  The Posting screen's "Favorites list" row opens the window too (it went to
  `/favorites`).
- **The window "Your favorites"**: signed in, "Who can see them"
  (`<FavoritesPrivacyControl>`, unchanged) and "Backup and restore" (`<RelayTools>`:
  BACKUP, CHECK PRIVATE FAVORITES, RESTORE, moved verbatim from `favorites-page.tsx` to
  `components/favorites-settings.tsx`); for everyone, "OPML" (`<OpmlLibraryImport>`,
  unchanged). No export button: the owner's call of 2026-11-01 (docs/ui.md, "Importing
  OPML") keeps the export off-screen, and nothing since reverses it.
  Escape, the backdrop and back cannot dismiss it while a child dialog is open or a
  tool is busy: a nested dialog's Escape bubbles through the React tree to the window.
  The × stays live (a hung signer must not trap the user).
- **`/favorites`**: the list, the sync notices, the quick buttons, and the empty card's
  OPML import (the empty state's own offer). The privacy row, the relay tools and the
  library OPML box go. One small button in the header opens the window
  (`data-fav-settings-open`), so a reader who learned the tools there finds them.
- **Saved pages' footer**: "All favorites →" (it named backup, restore and OPML).

## Not in PR 4

A guest row in the "Sign in" dropdown (guests reach `/favorites` from the Saved footer,
and its button opens the window), removing `<LibraryNav>` from `/favorites`, and any
change to what a control does.
