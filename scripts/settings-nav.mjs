// The way into the settings page for the browser tests: the top-right menu, "Settings", a group.
// Presses the app's own controls, so the step is a step inside the app: the store, a held
// signature and a waiting sync stay alive, which a `Page.navigate` would end.

/** In the page: the group is open and drawn (its values come after the mount). */
export const settingsOpen = (group) =>
  `(location.pathname === '/settings/${group}' && !!document.querySelector('[data-settings-group="${group}"] section, [data-settings-group="${group}"] [data-settings-sign-in]'))`;

/**
 * For a loop that presses what each finder returns: makes the next press on the way itself, and
 * returns null, until the group is open. One control is pressed again only after 1.5 s, because
 * a page that is not ready yet loses the press. After "Settings" in the menu it waits for the page
 * in the same way: the menu is closed then, and a server that is slow (`next dev`) never came to the
 * page while each new press began the way again (770 requests in one run, 2027-01-01).
 */
export const settingsStep = (group) => `() => {
  if (${settingsOpen(group)}) return document.createElement('i');
  const seen = (el) => el.getClientRects().length > 0;
  const find = (sel) => [...document.querySelectorAll(sel)].find(seen);
  const last = window.__settingsPress; const soon = last && Date.now() - last.at < 1500;
  if (soon && last.leaves && !location.pathname.startsWith('/settings')) return null;
  const el = (location.pathname.startsWith('/settings') && find('[data-menu-row="group-${group}"]'))
    || find('[role="menu"] [data-menu-row="settings"]')
    || [...document.querySelectorAll('header button[aria-haspopup="menu"]')]
      .find((b) => seen(b) && (/^Account:/.test(b.getAttribute('aria-label') ?? '') || /^\\W*Sign in/i.test(b.textContent.trim())));
  if (el && !(soon && last.el === el)) { window.__settingsPress = { el, at: Date.now(), leaves: el.dataset.menuRow === 'settings' }; el.click(); }
  return null;
}`;

/** Opens Settings › `group` from any page that has the header. True when it is open. */
export const goSettings = (js, group, ms = 15000) => js(`(async () => {
  const step = ${settingsStep(group)}; const end = Date.now() + ${ms};
  while (Date.now() < end) { if (step()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
})()`);

/** Back to the page that was there before the settings, with the browser's own Back. */
export const leaveSettings = (js, ms = 8000) => js(`(async () => {
  const end = Date.now() + ${ms};
  while (location.pathname.startsWith('/settings') && Date.now() < end) {
    const at = location.pathname; history.back();
    while (location.pathname === at && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 150));
  }
  return !location.pathname.startsWith('/settings');
})()`);

/** In the page: a button of "Who can see them" on Settings › Favorites (Private, Public, Not on Nostr). */
export const favModeButton = (label) =>
  `[...document.querySelectorAll('[data-choice="fav-mode"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
/** In the page: the mode that is chosen there, "Not set" with none, null while the control is not drawn. */
export const FAV_MODE_SAYS = `(() => { const c = document.querySelector('[data-choice="fav-mode"]'); if (!c) return null;
  return c.querySelector('button[aria-pressed="true"]')?.textContent.trim() ?? 'Not set'; })()`;

// "What I post to Nostr" on Settings › Nostr (`<PostChoice>`): three buttons on top, and a table
// under "Fine tune", where each row is a radio group. A label is the button's: My feed, Anonymous, None.
/** In the page: the whole control, or null (a site with boosts alone has the row `[data-choice="boosts"]`). */
export const POSTS = `document.querySelector('[data-posts]')`;
/** In the page: a button on top. */
export const postAll = (label) =>
  `[...(${POSTS}?.querySelectorAll('[role="group"] button') ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
/** In the page: one cell of the table. `kind`: boosts, streamed, playlists. */
export const postCell = (kind, label) => `${POSTS}?.querySelector('[data-choice="${kind}"] input[aria-label$=": ${label}"]')?.closest('label')`;
/** In the page: `{ top, boosts, streamed, playlists }`, each what is chosen or ''. The rows only while the table is open. */
export const POSTS_SAY = `(() => { const c = ${POSTS}; if (!c) return null;
  const out = { top: c.querySelector('[role="group"] [aria-pressed="true"]')?.textContent.trim() ?? '' };
  for (const r of c.querySelectorAll('[data-choice]')) out[r.dataset.choice] = r.querySelector('input:checked')?.getAttribute('aria-label').split(': ')[1] ?? '';
  return out; })()`;
/** Opens "Fine tune" when it is closed. True when the table is there, or when this page has rows and no table. */
export const openFineTune = (js, ms = 3000) => js(`(async () => {
  const end = Date.now() + ${ms};
  while (Date.now() < end) {
    const c = ${POSTS}; if (c ? c.querySelector('[data-posts-table]') : document.querySelector('[data-choice="boosts"], [data-choice="streamed"]')) return true;
    const b = c?.querySelector('[data-fine-tune]'); if (b?.getAttribute('aria-expanded') === 'false') b.click();
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
})()`);
