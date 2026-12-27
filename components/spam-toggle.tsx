'use client';

import { useApp } from '@/lib/store';
import { MenuRowFrame, OnOffBox } from './menu-row';

/**
 * "Hide likely spam" — the switch, on Settings › General, for the replies the spam
 * rule marks (`spamReplyIds`, docs/nostr.md "Spam replies").
 *
 * ON by default (Chad, 2026-11-29). During the airdrop wave of late November
 * the home page carried "N replies hidden as likely spam · SHOW" under every
 * other post — 72 folds over 97 posts on 2026-11-29 — and he did not want to
 * see even the box. On: a marked reply and its fold box are not rendered at
 * all. Off: the fold comes back, so a visitor who suspects a wrong hit can
 * open it. Device-wide (`storage.spamFold`), like the theme.
 *
 * On the settings page, which works signed out, for the theme control's reason:
 * the feed works signed out too. It was a row of both top-right menus until the
 * page came (2026-12-27).
 */
export function SpamRow() {
  const hideSpam = useApp((s) => s.hideSpam);
  const setHideSpam = useApp((s) => s.setHideSpam);
  return (
    <MenuRowFrame
      id="spam"
      role="menuitemcheckbox"
      checked={hideSpam}
      onClick={() => setHideSpam(!hideSpam)}
      data={{ 'data-spam-setting': hideSpam ? 'hide' : 'fold' }}
      glyph="⊘"
      glyphClass="text-bone"
      label="Hide likely spam"
      value={hideSpam ? 'Replies marked as spam are not shown' : 'Replies marked as spam fold behind a SHOW button'}
      trailing={<OnOffBox on={hideSpam} tone="plain" />}
    />
  );
}
