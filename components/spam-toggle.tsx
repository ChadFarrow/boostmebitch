'use client';

import { useApp } from '@/lib/store';
import { MenuRowFrame, OnOffBox, type MenuLook } from './menu-row';

/**
 * "Hide likely spam" — the top-right menu's switch for the replies the spam
 * rule marks (`spamReplyIds`, docs/nostr.md "Spam replies").
 *
 * ON by default (Chad, 2026-11-29). During the airdrop wave of late November
 * the home page carried "N replies hidden as likely spam · SHOW" under every
 * other post — 72 folds over 97 posts on 2026-11-29 — and he did not want to
 * see even the box. On: a marked reply and its fold box are not rendered at
 * all. Off: the fold comes back, so a visitor who suspects a wrong hit can
 * open it. Device-wide (`storage.spamFold`), like the theme.
 *
 * In BOTH menus, the signed-out sign-in dropdown and `<AccountMenu>`, for the
 * theme control's reason: the feed works signed out, so a control hosted only
 * where an identity exists is out of reach of every visitor without one.
 *
 * It does NOT close the menu, like the theme row: the change lands on the
 * page behind it, and a visitor wants to see it land.
 *
 * Geometry matches the signed-out menu's rows exactly, including the `w-4`
 * centred glyph column, so its label starts at the same x as the rows above.
 */
export function SpamMenuRow({ look = 'dropdown' }: { look?: MenuLook } = {}) {
  const hideSpam = useApp((s) => s.hideSpam);
  const setHideSpam = useApp((s) => s.setHideSpam);
  if (look === 'account') {
    return (
      <MenuRowFrame
        id="spam"
        role="menuitemcheckbox"
        checked={hideSpam}
        onClick={() => setHideSpam(!hideSpam)}
        data={{ 'data-spam-setting': hideSpam ? 'hide' : 'fold' }}
        glyph="⊘"
        label="Hide likely spam"
        value={hideSpam ? 'Replies marked as spam are not shown' : 'Replies marked as spam fold behind a SHOW button'}
        trailing={<OnOffBox on={hideSpam} />}
      />
    );
  }
  return (
    <button
      role="menuitemcheckbox"
      type="button"
      aria-checked={hideSpam}
      onClick={() => setHideSpam(!hideSpam)}
      data-spam-setting={hideSpam ? 'hide' : 'fold'}
      className="w-full text-left px-3 py-2 rounded hover:bg-bone/5 transition flex items-start gap-2 text-sm"
    >
      <span aria-hidden className="text-bone w-4 shrink-0 text-center leading-5">⊘</span>
      <span className="flex flex-col min-w-0 flex-1">
        <span>Hide likely spam</span>
        <span className="text-[11px] text-muted">
          {hideSpam
            ? 'Replies marked as spam are not shown'
            : 'Replies marked as spam fold behind a SHOW button'}
        </span>
      </span>
      <span
        aria-hidden
        className={`shrink-0 self-center text-[11px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded border ${
          hideSpam ? 'border-bolt text-bolt' : 'border-bone/40 text-muted'
        }`}
      >
        {hideSpam ? 'On' : 'Off'}
      </span>
    </button>
  );
}
