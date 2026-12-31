// The settings page: /settings is the list of groups, /settings/<group> is one group.
//
//   npm run e2e -- only settings
//   ONLY=nostr,layout ... runs only these sections.   SHOTS=<dir> ... also saves pictures.
//
// ASKED FOR (Chad, 2026-12-27, layout A): the menu holds what is used often, and a page holds
// every setting, in groups. docs/ui.md, "The settings page".
//
// WHAT IT PINS:
//   steps      phone: list, group, Back to the row that was pressed, Back to the page before.
//              Desktop: the list beside the group, and ONE Back leaves, after any number of groups.
//   nostr      the choice for all posts writes the keys that the boost window reads (all of it is
//              `e2e:nostrposts`); the parked streaming record is gone and a stored opt-in is KEPT, unread (Chad, 2026-12-12); the copies on
//              Nostr are behind one row; the page says Mute, never Block.
//   favorites  the mode, the backup tools and the import; Escape at the question changes nothing.
//   general    the mutes: the count, the list, an unmute.
//   wallet     the amounts, streaming and the wallet, signed in and signed out, with a wallet and
//              without; a wallet window opens over the page.
//   colours    every ON box is the pink of the theme, in dark and in light; the one of streaming, which
//              spends sats, is yellow (Chad, 2026-12-27).
//   stays      desktop: the list does not move while the group beside it scrolls, to the end of the
//              page; in a low window with the player open it scrolls by itself, and a focused row is
//              always in sight above the player (Chad, 2026-12-27).
//   account    the key, "Open private lists without asking", and a sign-out that stays on the page.
//   out        signed out: what works without an account, and a way in for the rest.
//   keeps      a person who had other choices before the page finds each of them there, and to open
//              every group writes none of their keys again.
//   layout     every group at 320, 390 and 1280, at 200% text, and between the safe areas: no
//              sideways overflow, no text under 11 px, every control 44 px high (24 on a desktop).
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { checker, exit, wait } from './cdp.mjs';
import { FAV_MODE_SAYS, POSTS_SAY, favModeButton, goSettings, openFineTune, postAll, postCell } from './settings-nav.mjs';
import { openSignedInPage } from './signed-in-page.mjs';

const P = await openSignedInPage('settings');
const { js, until, send, press, row, key, ls, npub } = P;
const t = checker();
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const GROUPS = ['general', 'wallet', 'nostr', 'favorites', 'account', 'help'];
const WALLET = { 'bmb:webln_picked': 'balance', 'bmb:rail_pref': 'webln' };
const path = () => js('location.pathname');
const back = () => js('history.back()');
const open = (group) => until(`location.pathname === '/settings/${group}' && !!document.querySelector('[data-settings-group="${group}"] [data-menu-row], [data-settings-group="${group}"] [data-settings-sign-in]')`, 10000);
const listed = () => js(`[...document.querySelectorAll('nav[aria-label="Settings"] [data-menu-row]')].map((b) => b.dataset.menuRow.replace('group-', ''))`);
const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;

const sections = {
  async steps() {
    await P.size(390, 844); await P.start();
    await P.openMenu(); await press(row('settings'));
    t.ok('Settings in the menu opens the list', await until(`location.pathname === '/settings' && !!${row('group-help')}`, 8000));
    t.equal('the groups, in this order', await listed(), ['account', 'general', 'wallet', 'nostr', 'favorites', 'help']);
    for (const g of GROUPS) {
      await press(row(`group-${g}`));
      const opened = await open(g);
      const title = await js(`document.activeElement?.tagName === 'H2' && document.activeElement.textContent.trim()`);
      await back();
      const again = await until(`location.pathname === '/settings' && document.activeElement?.dataset?.menuRow === 'group-${g}'`, 8000);
      t.ok(`${g}: opens with the focus on its name, and Back returns to its row`, opened && !!title && again, JSON.stringify({ opened, title, again }));
    }
    await back();
    t.ok('one more Back leaves the settings', await until(`location.pathname === '/listen'`, 8000), await path());
    await P.go('/settings/wallet'); await open('wallet');
    await press(`[...document.querySelectorAll('main a')].find((a) => /back to/.test(a.textContent))`);
    t.ok('a group opened by its address: the back button on the page goes to the list', await until(`location.pathname === '/settings'`, 8000), await path());
    t.ok('an address that is no group is "not found"', await js(`fetch('/settings/nothing').then((r) => r.status === 404)`));

    await P.size(1280, 900, false); await P.start();
    await P.openMenu(); await press(row('settings'));
    t.ok('desktop: the list, and General beside it', await until(`location.pathname === '/settings' && !!document.querySelector('[data-settings-group="general"] [data-menu-row="spam"]') && ${row('group-help')}?.getClientRects().length > 0`, 8000));
    for (const g of ['nostr', 'wallet', 'favorites']) { await press(row(`group-${g}`)); await open(g); }
    t.equal('...the open group is marked', await js(`[...document.querySelectorAll('nav[aria-label="Settings"] [aria-current="page"]')].map((x) => x.dataset.menuRow)`), ['group-favorites']);
    await back();
    t.ok('...one Back leaves, after three groups', await until(`location.pathname === '/listen'`, 8000), await path());
  },

  async nostr() {
    await P.size(390, 844); await P.start({ extra: { 'bmb:stream_receipts': '1', 'bmb:stream_summaries': '1' } });
    await goSettings(js, 'nostr');
    t.equal('one choice for all posts, My feed first, and none is pressed yet', await js(`[...document.querySelectorAll('[data-posts] [role="group"] button')].map((b) => b.textContent.trim() + ':' + b.getAttribute('aria-pressed'))`), ['My feed:false', 'Anonymous:false', 'None:false']);
    await press(postAll('Anonymous'));
    t.ok('Anonymous writes the keys the boost window reads', await until(`localStorage.getItem('bmb:share_nostr') === '1' && localStorage.getItem('bmb:share_nostr_as') === 'site'`, 3000));
    await press(postAll('None'));
    t.ok('None too', await until(`localStorage.getItem('bmb:share_nostr') === '0'`, 3000));
    await back(); await until(`location.pathname === '/settings'`, 8000);
    t.ok('the list says it', /^Posts: none$/.test(await P.value('group-nostr') ?? ''), await P.value('group-nostr'));
    await press(row('group-nostr')); await open('nostr');
    await press(postAll('My feed'));
    t.ok('My feed again', await until(`localStorage.getItem('bmb:share_nostr') === '1' && localStorage.getItem('bmb:share_nostr_as') === 'self'`, 3000));
    t.ok('no record of streaming payments is offered', !(await js(`!!document.querySelector('[data-receipts-switch]') || /Public record of my streaming/.test(document.body.textContent)`)));
    t.equal('...and an opt-in from before is kept', [await ls('bmb:stream_receipts'), await ls('bmb:stream_summaries')], ['1', '1']);
    await press(row('spark-backup'));
    t.ok('the Spark backup is a switch: off at once with no wallet open', await until(`${row('spark-backup')}?.getAttribute('aria-checked') === 'false'`, 3000));
    await press(row('spark-backup'));
    t.ok('...and on again', await until(`${row('spark-backup')}?.getAttribute('aria-checked') === 'true'`, 3000));
    t.equal('"Sync my bookmarks" is in the group of what is the same on all devices, and off', await js(`(() => { const r = ${row('sync-bookmarks')};
      return [r?.closest('section')?.querySelector('h3').textContent, r?.getAttribute('aria-checked')]; })()`), ['The same on all my devices', 'false']);
    t.ok('no REMOVE button before its row is open', !(await js(`/remove from nostr/i.test([...document.querySelectorAll('button')].map((b) => b.textContent).join(' '))`)));
    t.ok('the reset says what a press turns on, and where boosts go', await js(`/Boosts go to My feed, and nothing else is posted\\. My mutes.*go\\s+on\\./.test(document.querySelector('[data-nostr-reset]').parentElement.textContent)`));
    await press(row('sync-settings')); await press(row('copies'));
    t.ok('"Copies on Nostr": what is on says to turn it off first, what is off has its button', await until(`!!document.querySelector('[data-settings-remove] button')`, 3000) && await js(`${row('copies')}.getAttribute('aria-expanded') === 'true'`));
    await press(`document.querySelector('[data-nostr-more] summary')`);
    t.ok('"More about what is sent" opens', await js(`document.querySelector('[data-nostr-more]').open`));
    t.ok('it says Mute, never Block', await js(`/mute/i.test(document.querySelector('main').textContent) && !/\\bblock/i.test(document.querySelector('main').textContent)`));
    await press(row('favorites'));
    t.ok('"My favorites" goes to the group that owns it', await open('favorites'));
    await back();
    t.ok('...and Back returns', await open('nostr'), await path());

    // A Spark wallet opened next sends its encrypted seed by itself: the "no" must be there before,
    // whatever wallet is connected (security review of #1110). The string is made here and reaches nothing.
    const hex = () => randomBytes(32).toString('hex');
    await P.start({ extra: { 'bmb:nwc_uri': ['nostr+walletconnect', `//${hex()}?relay=${encodeURIComponent('ws://127.0.0.1:9')}&secret=${hex()}`].join(':'), 'bmb:rail_pref': 'nwc' } });
    await until(`!!localStorage.getItem('bmb:nwc_id')`, 10000);
    await goSettings(js, 'nostr');
    t.ok('with an NWC wallet: its backup row, and the Spark switch too', await until(`!!document.querySelector('[data-settings-group="nostr"] [data-menu-row="nwc-backup"]') && ${row('spark-backup')}?.getAttribute('aria-checked') === 'true'`, 5000));
    await press(row('spark-backup'));
    t.ok('...which goes off before any Spark wallet is here', await until(`${row('spark-backup')}?.getAttribute('aria-checked') === 'false' && localStorage.getItem('bmb:nostr_sync:spark:${npub}') === '0'`, 3000));

    await P.size(1280, 900, false); await P.start(); await goSettings(js, 'nostr');
    const says = (w) => until(`${row('group-nostr')}?.querySelector('[data-row-value]')?.textContent === 'Posts: ${w}'`, 3000);
    const seen = [await says('not picked yet')];
    for (const [label, w] of [['My feed', 'my feed'], ['Anonymous', 'anonymous'], ['None', 'none']]) { await press(postAll(label)); seen.push(await says(w)); }
    await openFineTune(js);
    await press(postCell('boosts', 'My feed')); seen.push(await says('your own mix'));
    await press(`document.querySelector('[data-nostr-reset]')`); seen.push(await says('not picked yet'));
    t.equal('desktop: the list beside it says each choice at once, and the reset', seen, [true, true, true, true, true, true]);
  },

  async favorites() {
    await P.size(390, 844); await P.start({ path: '/favorites' });
    await until(`!!document.querySelector('[data-fav-settings-open]')`, 15000);
    await press(`document.querySelector('[data-fav-settings-open]')`);
    t.ok('the button on /favorites opens its settings', await open('favorites'));
    t.ok('the mode, the backup and the import are there', await until(`['privacy', 'backup', 'opml'].every((k) => !!document.querySelector('[data-fav-settings-section="' + k + '"]'))`, 5000));
    t.equal('the mode is the one of this account', await js(FAV_MODE_SAYS), 'Not on Nostr');
    await press(favModeButton('Public'));
    t.ok('another mode asks first', await until(`/Switch to Public/.test(${DIALOG}?.textContent ?? '')`, 5000));
    await key('Escape', 'Escape', 27);
    t.ok('Escape closes the question, and the page stays', await until(`!document.querySelector('[role="dialog"]') && location.pathname === '/settings/favorites'`, 5000));
    t.equal('...with nothing changed', [await js(FAV_MODE_SAYS), await ls(`bmb:fav_privacy:${npub}`)], ['Not on Nostr', 'off']);
    await wait(500); await back();
    t.ok('Back returns to /favorites', await until(`location.pathname === '/favorites'`, 8000), await path());
  },

  async general() {
    P.seedMutes(['a'.repeat(64), 'b'.repeat(64)]);
    await P.size(390, 844); await P.start(); await goSettings(js, 'general');
    t.ok('the mutes of the relay are counted', await until(`${row('muted')}?.querySelector('[data-row-value]')?.textContent === '2 accounts'`, 15000), await P.value('muted'));
    await press(row('muted'));
    t.ok('a press lists them', await until(`document.querySelectorAll('[data-muted-list] li').length === 2`, 3000));
    await press(`document.querySelector('[data-muted-list] li button')`);
    t.ok('an unmute takes one off', await until(`document.querySelectorAll('[data-muted-list] li').length === 1 && ${row('muted')}.querySelector('[data-row-value]').textContent === '1 account'`, 8000));
    await until(`document.querySelectorAll('[data-muted-list] li').length === 1`, 3000);
    await press(`document.querySelector('[data-muted-list] li button')`);
    t.ok('the last one: none', await until(`${row('muted')}?.querySelector('[data-row-value]')?.textContent === 'None'`, 8000), await P.value('muted'));
    await press(row('spam')); const off = await ls('bmb:spam_fold');
    await press(row('spam'));
    t.ok('the spam switch is stored each time', off !== await ls('bmb:spam_fold'), String(off));
    P.seedMutes([]);
  },

  async colours() {
    await P.size(390, 844);
    for (const theme of ['dark', 'light']) {
      await P.start({ extra: { ...WALLET, 'bmb:stream_on': '1', ...(theme === 'light' ? { 'bmb:theme': 'light' } : {}) } });
      await until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 10000);
      const pink = theme === 'light' ? 'rgb(197, 20, 117)' : 'rgb(255, 45, 146)';
      const seen = {};
      for (const g of GROUPS) {
        await goSettings(js, g); await until(`!!document.querySelector('[data-settings-group="${g}"]')`, 8000); await wait(400);
        for (const [id, colour, edge] of await js(`[...document.querySelectorAll('[data-settings-group] [data-row-onoff]')].filter((x) => x.textContent === 'On').map((x) => [x.closest('[data-menu-row]')?.dataset.menuRow ?? 'stream-' + x.closest('[data-stream-amount]').dataset.streamAmount, getComputedStyle(x).color, getComputedStyle(x).borderTopColor])`)) {
          seen[`${g}/${id}`] = colour === pink && edge === pink ? 'pink' : colour;
        }
      }
      const general = Object.keys(seen).filter((k) => k.startsWith('general/')).sort();
      t.equal(`${theme}: the ON boxes of General`, general, ['general/new-badge', 'general/spam', ...(theme === 'light' ? ['general/theme'] : [])]);
      t.ok('...Nostr has some too', Object.keys(seen).some((k) => k.startsWith('nostr/')), JSON.stringify(seen));
      t.equal('...and only an ON that spends sats is not pink', Object.keys(seen).filter((k) => seen[k] !== 'pink'), ['wallet/streaming', 'wallet/stream-rate']);
    }
  },

  async stays() {
    const playing = { episode: { id: 7001, guid: 'stays-1', title: 'An episode', feedId: 71, feedTitle: 'A show', enclosureUrl: 'http://127.0.0.1:9/a.mp3', enclosureType: 'audio/mpeg', duration: 600 }, podcast: { id: 71, title: 'A show', url: 'http://127.0.0.1:9/feed.xml', podcastGuid: '00000000-0000-4000-8000-000000000071', medium: 'podcast' } };
    const MINI = '[data-mini-player]';
    const box = () => js(`(() => { const r = document.querySelector('nav[aria-label="Settings"]').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; })()`);
    for (const [w, h, player] of [[1280, 900, false], [1280, 900, true], [1440, 760, true], [1024, 560, true]]) {
      const at = `${w} x ${h}${player ? ', the player open' : ''}`;
      await P.size(w, h, false); await P.start({ extra: { ...WALLET, 'bmb:stream_on': '1', ...(player ? { 'bmb:now_playing': JSON.stringify(playing) } : {}) } });
      await goSettings(js, 'nostr');
      const up = await until(`!!${row('group-help')} && !!document.querySelector('${MINI}') === ${player}`, 15000); await wait(500);
      const places = [];
      for (const y of [0, 60, 300, 99999]) { await js(`(window.scrollTo(0, ${y}), 1)`); await wait(200); places.push(await box()); }
      const end = await js('Math.round(scrollY)');
      t.ok(`${at}: the list does not move, from the top of Nostr to its end`, up && end > 200 && places.every((x) => String(x) === String(places[0])), JSON.stringify({ up, end, places }));
      const hidden = await js(`(() => { const nav = document.querySelector('nav[aria-label="Settings"]'); const out = [];
        const floor = Math.min(...[...document.querySelectorAll('${MINI}, nav[aria-label="Main"]')].map((x) => x.getBoundingClientRect()).filter((r) => r.height).map((r) => r.top));
        for (const a of nav.querySelectorAll('[data-menu-row]')) { a.focus(); const r = a.getBoundingClientRect(), n = nav.getBoundingClientRect(); if (r.top < n.top - 1 || r.bottom > n.bottom + 1 || r.bottom > floor) out.push([a.dataset.menuRow, r.top, r.bottom, n.top, n.bottom, floor].join(' ')); }
        return out; })()`);
      t.equal('...and each row, when it has the focus, is whole and above the bottom bars', hidden, []);
    }
    await goSettings(js, 'help'); await wait(500);
    t.ok('in the lowest window the open group is in sight', await js(`(() => { const n = document.querySelector('nav[aria-label="Settings"]').getBoundingClientRect(), r = ${row('group-help')}.getBoundingClientRect(); return r.top >= n.top && r.bottom <= n.bottom + 1; })()`));
  },

  async wallet() {
    for (const signedIn of [true, false]) {
      const who = signedIn ? 'signed in' : 'signed out';
      await P.size(390, 844); await P.start({ signedIn }); await goSettings(js, 'wallet');
      t.ok(`${who}, no wallet: "Connect a wallet"`, await js(`/Connect a wallet/.test(${row('wallet')}?.textContent ?? '')`));
      t.ok('...the amounts to start with are there all the same', await js(`document.querySelectorAll('[data-default-amounts] input').length === 2`));
      await P.start({ signedIn, extra: { ...WALLET, 'bmb:stream_receipts': '1' } });
      await until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 10000);
      await goSettings(js, 'wallet');
      t.ok(`${who}, WebLN: its name, and the streaming switch`, await until(`/WebLN wallet/.test(${row('wallet')}?.textContent ?? '') && !!document.querySelector('[data-settings-group="wallet"] [role="switch"]')`, 8000));
      t.ok('...no record of streaming payments', !(await js(`!!document.querySelector('[data-receipts-switch]')`)) && (await ls('bmb:stream_receipts')) === '1');
      await press(`document.querySelector('[data-settings-group="wallet"] [role="switch"]')`);
      t.ok('...a press turns streaming on', await until(`localStorage.getItem('bmb:stream_on') === '1'`, 3000));
      t.ok(`...the name row says where the choice for boosts is: ${signedIn ? 'the Nostr group' : 'the boost window, as the list has no Nostr group'}`, await js(`/own choice, in ${signedIn ? 'Nostr' : 'the boost window'}\\./.test(document.querySelector('[data-stream-name]').textContent)`));
      await press(row('wallet'));
      t.ok('...the wallet window opens over the page', await until(`!!${DIALOG}?.querySelector('[data-wallet-row="payments"]')`, 8000));
      await wait(400); await press(`${DIALOG}.querySelector('[data-wallet-row="payments"]')`);
      t.ok('...and its "Payment settings" closes it, on this same page', await until(`!document.querySelector('[role="dialog"]') && location.pathname === '/settings/wallet'`, 5000), await path());
    }
    // The window steps back off its own entry a moment after it is gone, and that step cancels a load that starts first.
    await until(`!history.state?.bmbModals`, 3000); await wait(300);
    await P.go('/listen'); await until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 15000);
    await press(`document.querySelector('button[aria-label="Manage Lightning wallet"]')`);
    await until(`!!${DIALOG}?.querySelector('[data-wallet-row="payments"]')`, 8000); await wait(400);
    await press(`${DIALOG}.querySelector('[data-wallet-row="payments"]')`);
    t.ok('from another page, "Payment settings" goes to the group and the window is gone', await open('wallet') && await until(`!document.querySelector('[role="dialog"]')`, 5000));
    await back();
    t.ok('...and one Back returns, with no window', await until(`location.pathname === '/listen' && !document.querySelector('[role="dialog"]')`, 8000), await path());
  },

  async profile() {
    await P.size(390, 844); await P.start(); await goSettings(js, 'nostr');
    await press(row('edit-profile'));
    t.ok('Edit profile opens the editor over the page', await until(`!!document.querySelector('[role="dialog"]')`, 5000));
    // The one way to the editor since the menu lost its button (2026-12-29): it must save here.
    const box = `document.querySelector('[role="dialog"] input')`;
    const says = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => /^publish/i.test(b.textContent.trim()))`;
    t.ok('...it reads the profile', await until(`!!${box} && !!${says}`, 20000));
    t.equal('...and fits a phone', await js(`(() => { const r = document.querySelector('[role="dialog"]').getBoundingClientRect(); return [r.left >= 0 && r.right <= innerWidth, document.documentElement.scrollWidth <= innerWidth]; })()`), [true, true]);
    await js(`(${box}.focus(), ${box}.select(), 1)`); await send('Input.insertText', { text: 'Menu Tester' });
    await press(says);
    t.ok('...Publish sends the new name', await until(`!document.querySelector('[role="dialog"]')`, 20000)
      && [...P.relay.events.values()].some((e) => e.kind === 0 && e.pubkey === P.pk && JSON.parse(e.content).display_name === 'Menu Tester'));
    t.ok('...the header has it at once, on the same page', await until(`location.pathname === '/settings/nostr' && /Menu Tester/.test(document.querySelector('header button[aria-haspopup="menu"]')?.getAttribute('aria-label') ?? '')`, 5000));
    await press(row('edit-profile')); await until(`!!document.querySelector('[role="dialog"]')`, 5000);
    await key('Escape', 'Escape', 27); await until(`!document.querySelector('[role="dialog"]')`, 5000); await wait(400);
    await goSettings(js, 'wallet');
    await press(row('my-boosts'));
    t.ok('My boosts, on Wallet and payments, opens your boost page', await until(`location.pathname === '/npub/${npub}'`, 15000), await path());
    await back();
    t.ok('...and Back returns', await open('wallet'), await path());
  },

  async account() {
    await P.size(390, 844); await P.start(); await goSettings(js, 'account');
    t.ok('the key is where it is: in the extension', await js(`/browser extension/.test(${row('key')}?.textContent ?? '')`));
    const lock = `document.querySelector('[data-list-unlock]')`;
    t.equal('"Open private lists without asking" is on for an extension', await js(`${lock}?.getAttribute('aria-checked')`), 'true');
    await press(lock);
    t.ok('...a press stores the no', await until(`localStorage.getItem('bmb:list_unlock:${npub}') === '0' && ${lock}.getAttribute('aria-checked') === 'false'`, 3000));
    t.ok('Edit profile and My boosts are not here', !(await js(`!!${row('edit-profile')} || !!${row('my-boosts')}`)));
    await press(`document.querySelector('main [data-menu-row="signout"]')`);
    t.ok('Sign out signs out', await until(`!localStorage.getItem('bmb:npub')`, 8000));
    t.ok('...and the page stays, with a way in', await until(`location.pathname === '/settings/account' && !!document.querySelector('[data-settings-group="account"] [data-settings-sign-in]')`, 5000), await path());
  },

  async out() {
    await P.size(390, 844); await P.start({ signedIn: false });
    await P.openMenu(); await press(row('settings')); await until(`!!${row('group-help')}`, 8000);
    // Nostr is there on alpha only: signed out it holds one choice, "When I stream sats".
    t.equal('the groups that work without an account', await listed(), ['general', 'wallet', 'nostr', 'favorites', 'help']);
    t.ok('...and Sign in', await js(`!!document.querySelector('nav[aria-label="Settings"] [data-settings-sign-in]')`));
    for (const g of ['nostr', 'account']) {
      await P.go(`/settings/${g}`); await open(g);
      await press(`document.querySelector('[data-settings-group="${g}"] [data-settings-sign-in]')`);
      t.ok(`${g} by its address: a sign-in button that opens the sign-in`, await until(`!!document.querySelector('[role="dialog"]')`, 5000));
    }
    await P.go('/settings/favorites');
    t.ok('favorites: the import, with no mode and no backup', await until(`!!document.querySelector('[data-fav-settings-section="opml"]')`, 8000) && await js(`!document.querySelector('[data-choice="fav-mode"]') && !document.querySelector('[data-fav-settings-section="backup"]')`));
  },

  async keeps() {
    const before = {
      ...WALLET, 'bmb:theme': 'light', 'bmb:spam_fold': '1', 'bmb:new_badge_off': '1',
      'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'site', 'bmb:stream_receipts': '1', 'bmb:stream_summaries': '1',
      'bmb:stream_on': '1', 'bmb:stream_mode': 'track', 'bmb:stream_amount': '250', 'bmb:stream_rate': '25', 'bmb:stream_name': 'anonymous',
      'bmb:boost_default': '21000', 'bmb:boost_all_default': '1000', 'bmb:zap_default': '2100',
      [`bmb:fav_privacy:${npub}`]: 'off', [`bmb:list_unlock:${npub}`]: '0',
      [`bmb:nostr_sync:mutes:${npub}`]: '0', [`bmb:nostr_sync:settings:${npub}`]: '0', [`bmb:nostr_sync:spark:${npub}`]: '0',
      [`bmb:nostr_send:playlists:${npub}`]: '1',
    };
    const now = () => js(`JSON.stringify(Object.fromEntries(${JSON.stringify(Object.keys(before))}.map((k) => [k, localStorage.getItem(k)])))`);
    const on = (id) => js(`${row(id)}?.getAttribute('aria-checked') ?? null`);
    await P.size(390, 844); await P.start({ extra: before });
    await goSettings(js, 'general'); await wait(500);
    t.equal('General: light, no count on the tabs, spam folded', [await on('theme'), await on('new-badge'), await on('spam')], ['true', 'false', 'false']);
    await goSettings(js, 'wallet'); await wait(500);
    t.equal('Wallet: streaming on, 250 a track, 25 a minute off, and the two amounts', [await on('streaming'),
      await js(`[...document.querySelectorAll('[data-stream-amount]')].map((r) => [r.dataset.streamAmount, r.querySelector('input').value, r.querySelector('[role="switch"]').getAttribute('aria-checked')].join(' ')).join()`),
      await js(`[...document.querySelectorAll('[data-default-amounts] input')].map((i) => i.value).join()`)], ['true', 'rate 25 false,track 250 true', '21000,2100']);
    t.ok('...streamed payments without a name', await js(`[...document.querySelectorAll('[data-stream-settings] button[aria-pressed="true"]')].some((b) => b.textContent.trim() === 'Anonymous')`));
    await goSettings(js, 'nostr'); await wait(500);
    await openFineTune(js);
    t.equal('Nostr: boosts anonymous and playlists on, so no button on top; streamed sats on None', await js(POSTS_SAY), { top: '', boosts: 'Anonymous', streamed: 'None', playlists: 'My feed' });
    t.equal('...mutes, settings and Spark backup off', [await on('sync-mutes'), await on('sync-settings'), await on('spark-backup')], ['false', 'false', 'false']);
    await goSettings(js, 'favorites'); await wait(500);
    t.equal('Favorites: not on Nostr', await js(FAV_MODE_SAYS), 'Not on Nostr');
    await goSettings(js, 'account'); await wait(500);
    t.equal('Account: the private lists stay shut', await js(`document.querySelector('[data-list-unlock]')?.getAttribute('aria-checked')`), 'false');
    await goSettings(js, 'help'); await wait(500);
    t.equal('every saved value is the one from before', JSON.parse(await now()), before);
  },

  async layout() {
    const problems = (min) => js(`(() => { const de = document.documentElement; const out = []; const main = document.querySelector('main.settings-page');
      if (de.scrollWidth > de.clientWidth) out.push('sideways ' + (de.scrollWidth - de.clientWidth));
      const seen = (el) => el.getClientRects().length > 0 && !el.closest('.sr-only');
      for (const el of main.querySelectorAll('button, a, input, select, summary, [role="switch"]')) { if (!seen(el) || getComputedStyle(el).display === 'inline') continue;
        const r = (el.type === 'checkbox' || el.type === 'radio' ? el.closest('label') ?? el : el).getBoundingClientRect();
        const what = (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24);
        if (r.height < ${min} - 0.5 || r.width < 24) out.push(what + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
        if (r.left < -0.5 || r.right > innerWidth + 0.5) out.push(what + ' off the screen'); }
      const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) { const el = walk.currentNode.parentElement; if (!walk.currentNode.data.trim() || !seen(el)) continue;
        const s = parseFloat(getComputedStyle(el).fontSize); if (s < 11) out.push(s + 'px ' + walk.currentNode.data.trim().slice(0, 20)); }
      return [...new Set(out)]; })()`);
    const mobile = [[320, 568], [390, 844]];
    for (const [w, h, isPhone, big] of [...mobile.map((x) => [...x, true, false]), [390, 844, true, true], [1280, 900, false, false]]) {
      await P.size(w, h, isPhone); await P.start({ extra: WALLET });
      await until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 10000);
      const bad = {};
      for (const g of [null, ...GROUPS]) {
        if (g) await goSettings(js, g); else { await P.openMenu(); await press(row('settings')); await until(`!!${row('group-help')}`, 8000); }
        if (big) await js(`(() => { document.documentElement.style.fontSize = '200%'; return 1; })()`);
        if (g === 'nostr') { await openFineTune(js); await press(row('copies')); await press(`document.querySelector('[data-nostr-more] summary')`); }
        await wait(250);
        const p = await problems(isPhone ? 44 : 24); if (p.length) bad[g ?? 'list'] = p;
        if (isPhone && g) { await back(); await until(`location.pathname === '/settings'`, 8000); }
      }
      t.equal(`${w} x ${h}${big ? ', text at 200%' : ''}: every group fits, with controls for a ${isPhone ? 'thumb' : 'mouse'}`, bad, {});
    }
    // An iPhone in the installed app: the page draws under the clock and beside the notch.
    const inset = await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 47, right: 47 } });
    if (!inset.error) {
      await P.size(844, 390, true); await P.start(); await goSettings(js, 'nostr'); await wait(300);
      t.ok('between the safe areas: nothing under the notch', await js(`(() => { const r = [...document.querySelectorAll('main.settings-page h2, main.settings-page [data-menu-row]')].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect()); return Math.min(...r.map((x) => x.left)) >= 47 && Math.max(...r.map((x) => x.right)) <= innerWidth - 47; })()`));
      await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } });
    } else console.log('  skip the safe areas: this Chrome cannot set them');
  },
};
for (const [name, run] of Object.entries(sections)) { if (ONLY.length && !ONLY.includes(name)) continue; console.log(`\n${name}`); await run(); }

if (process.env.SHOTS) {
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const theme of ['dark', 'light']) for (const signedIn of [true, false]) for (const [w, h, name] of [[390, 844, 'phone'], [1280, 900, 'desktop']]) {
    await P.size(w, h, w < 1000);
    await P.start({ signedIn, extra: { ...WALLET, ...(theme === 'light' ? { 'bmb:theme': 'light' } : {}) } });
    for (const g of [null, ...GROUPS]) {
      await P.go(g ? `/settings/${g}` : '/settings'); await wait(1200);
      const full = await js(`document.documentElement.scrollHeight`);
      if (name === 'phone' && full > h) await P.size(w, Math.min(full + 20, 4000), true);
      writeFileSync(`${process.env.SHOTS}/settings-${signedIn ? 'in' : 'out'}-${g ?? 'list'}-${name}-${theme}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
      if (name === 'phone' && full > h) await P.size(w, h, true);
    }
  }
}
t.equal('no uncaught page errors', P.errors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
P.relay.close?.();
await exit(t.fails ? 1 : 0);
