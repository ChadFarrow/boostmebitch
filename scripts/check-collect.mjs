// Pins lib/community/collect-rules.ts, the rules of the playlist collector
// (lib/community/collect.ts; docs/feeds.md, "Collected playlists"): which found feed
// shows, which waits for /admin, which drops out; the caps that run before any feed
// read; which podping rows name a musicL feed; the switches; and the table text, which
// must equal its copy in scripts/community-schema.sql.
//
// It also pins what the collector takes from the shared pointer leaf
// (lib/playlist-pointer.ts) and from `playlistFeedFacts` (lib/feed-xml.ts): on main no
// other GATING check reads them (check:playlistconformance is reported only).
//
// It imports the SHIPPING modules under `node --experimental-strip-types`, so each must
// stay import-free (scripts/import-free.mjs). The wiring (the sources, the reads, the
// admin route) is e2e:collect's.

import { readFileSync } from 'node:fs';
import {
  COLLECT_CAPS, COLLECT_DECISIONS_SCHEMA, anyCollectOn, foundTabOn, effectiveDecision, capCandidates, collectOrder, collectState, collectSwitches,
  plainTitle, saneCreatedAt, saneTime,
  COLLECT_SITES_SCHEMA, allowedSiteFor, allowedSiteProblem, allowedSiteText, hiddenElsewhere, parseAllowedSite, sharedHost, siteExample, siteLabel, urlOnSite,
  applyDeletes, pointerEnded, storablePointerAddress, withdrawnByMaker,
  collectableUrl, contestedGuids, isOwnFeedUrl, podpingCandidates, pointerSourceApp,
} from '../lib/community/collect-rules.ts';
import {
  COLLECT_APP_LISTS, COLLECT_LISTS_SCHEMA, FOUND_FEEDS_SCHEMA, askIfChanged, foundWaitMs, LIST_EVERY_MS, LIST_PRESS_MS, alreadyHave, feedReadDue, keepRead, listDrop, listReadAt, mergeListed, parseJsonList, withListedGuids,
} from '../lib/community/collect-list-rules.ts';
import { classifyPlaylist, newestVersions, playlistDeleted, pointerTrust } from '../lib/playlist-pointer.ts';
import { playlistFeedFacts } from '../lib/feed-xml.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
let count = 0;
const ok = (msg) => { count++; console.log(`  ok   ${msg}`); };
const fail = (msg, got) => { count++; failures++; console.log(`  FAIL ${msg}${got === undefined ? '' : `: got ${JSON.stringify(got)}`}`); };
const eq = (msg, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(msg) : fail(`${msg} (want ${JSON.stringify(want)})`, got));

const F = 'https://example.com/playlist.xml';
const good = { status: 200, facts: { keys: ['k'], guid: 'g-1', medium: 'musicL' } };
const st = (over) => collectState({ source: 'list', answer: good, storeUrlForGuid: null, feedUrl: F, decision: null, allowed: false, ...over });

console.log('collectState: an app list or a podping find, by its feed');
// Chad, 2026-12-18: every found playlist waits for his yes unless its site is allowed. Until
// then a list or pointer find showed at once, and these vectors said so.
eq('a musicL feed with a GUID waits for a yes', st({}), 'pending');
eq('a yes shows it', st({ decision: 'yes' }), 'show');
eq('an allowed site shows it with no yes', st({ allowed: true }), 'show');
eq('a no wins over an allowed site', st({ allowed: true, decision: 'no' }), 'declined');
eq('an allowed site does not settle a GUID contest', st({ allowed: true, contested: true }), 'contested');
eq('an allowed site passes no check: a podcast, a 410, no answer, a stored GUID, a failed lookup',
  [{ answer: { status: 200, facts: { keys: [], guid: 'g', medium: 'podcast' } } }, { answer: { status: 410, facts: null } }, { answer: null }, { storeUrlForGuid: 'https://x.example/f.xml' }, { storeLookupFailed: true }]
    .map((o) => st({ allowed: true, ...o })), ['refused', 'gone', 'unreadable', 'refused', 'unreadable']);
eq('no answer is unreadable', st({ answer: null }), 'unreadable');
eq('410 is gone', st({ answer: { status: 410, facts: null } }), 'gone');
eq('404 is unreadable, never gone', st({ answer: { status: 404, facts: null } }), 'unreadable');
eq('500 is unreadable', st({ answer: { status: 500, facts: null } }), 'unreadable');
eq('200 that is not RSS is unreadable', st({ answer: { status: 200, facts: null } }), 'unreadable');
eq('a podcast medium is refused', st({ answer: { status: 200, facts: { keys: [], guid: 'g-1', medium: 'podcast' } } }), 'refused');
eq('a medium of another case is refused (exact compare)', st({ answer: { status: 200, facts: { keys: [], guid: 'g-1', medium: 'musicl' } } }), 'refused');
eq('no GUID is refused', st({ answer: { status: 200, facts: { keys: [], guid: null, medium: 'musicL' } } }), 'refused');
eq('an admin no hides a good feed', st({ decision: 'no' }), 'declined');
eq('an admin no hides a gone feed too', st({ decision: 'no', answer: { status: 410, facts: null } }), 'declined');
eq('a GUID the store holds under another feed is refused', st({ storeUrlForGuid: 'https://www.boostmebuddy.com/feeds/playlists/x.xml' }), 'refused');
eq('a GUID the store holds under this same feed is no claim against it', st({ decision: 'yes', storeUrlForGuid: F }), 'show');
eq('a store that could not be asked is unreadable, never a pass', st({ storeLookupFailed: true }), 'unreadable');
eq('a failed store lookup does not undo a no', st({ storeLookupFailed: true, decision: 'no' }), 'declined');

console.log('collectState: two outside feeds claim one GUID');
eq('a contested feed waits for a yes', st({ contested: true }), 'contested');
eq('a yes picks it', st({ contested: true, decision: 'yes' }), 'show');
eq('a no hides it', st({ contested: true, decision: 'no' }), 'declined');
eq('a contested podping find with a yes shows', st({ source: 'podping', contested: true, decision: 'yes' }), 'show');
eq('a contest does not rescue a refused feed', st({ contested: true, answer: { status: 200, facts: { keys: [], guid: 'g', medium: 'podcast' } } }), 'refused');
eq('a contested pointer waits too', st({ source: 'pointer', answer: null, pointerTrust: 'trusted', contested: true }), 'contested');
const cg = (finds) => [...contestedGuids(finds)].sort();
eq('two URLs with one GUID contest it', cg([{ feedUrl: 'https://a.example/1', feedGuid: 'g' }, { feedUrl: 'https://b.example/1', feedGuid: 'g' }, { feedUrl: 'https://c.example/1', feedGuid: 'h' }]), ['g']);
eq('one URL from two sources is one claim', cg([{ feedUrl: 'https://a.example/1', feedGuid: 'g' }, { feedUrl: 'https://a.example/1', feedGuid: 'g' }]), []);
eq('one GUID in two spellings is contested, held in lower case', cg([{ feedUrl: 'https://a.example/1', feedGuid: 'ab-1' }, { feedUrl: 'https://b.example/1', feedGuid: 'AB-1' }]), ['ab-1']);
eq('no GUID contests nothing', cg([{ feedUrl: 'https://a.example/1', feedGuid: null }, { feedUrl: 'https://b.example/1', feedGuid: null }]), []);

console.log('effectiveDecision: a yes is bound to the GUID it was given to');
eq('no word is no word', effectiveDecision(undefined, 'g'), null);
eq('a yes for this GUID counts', effectiveDecision({ decision: 'yes', feedGuid: 'g-1' }, 'g-1'), 'yes');
eq('a yes counts in either case', effectiveDecision({ decision: 'yes', feedGuid: 'g-1' }, 'G-1'), 'yes');
eq('a yes for another GUID is no word (the feed changed its GUID after the yes)', effectiveDecision({ decision: 'yes', feedGuid: 'g-1' }, 'g-2'), null);
eq('a yes saved with no GUID is no word', effectiveDecision({ decision: 'yes', feedGuid: null }, 'g-1'), null);
eq('a yes for a feed that now has no GUID is no word', effectiveDecision({ decision: 'yes', feedGuid: 'g-1' }, null), null);
eq('a no counts whatever the GUID', effectiveDecision({ decision: 'no', feedGuid: 'g-1' }, 'g-2'), 'no');
eq('a no saved with no GUID still hides', effectiveDecision({ decision: 'no', feedGuid: null }, null), 'no');

console.log('hiddenElsewhere: a HIDE holds on an allowed site for another spelling of the feed');
{
  const no = (feedUrl, feedGuid) => ({ feedUrl, decision: 'no', feedGuid });
  const words = [no('https://example.com/f.xml', 'G-1')];
  eq('the same GUID under another URL, in any case', [hiddenElsewhere('https://example.com/f.xml?1', 'g-1', words), hiddenElsewhere('https://b.example/x', 'G-1', words)], [true, true]);
  eq('the same address in another spelling, when the no holds no GUID',
    ['https://example.com/f.xml#a', 'https://EXAMPLE.com/f.xml', 'https://example.com:443/f.xml', 'https://example.com/x/../f.xml'].map((u) => hiddenElsewhere(u, 'g-9', [no('https://example.com/f.xml', null)])), Array(4).fill(true));
  eq('not another feed, not its own URL, not a yes, and no GUID matches no GUID',
    [hiddenElsewhere('https://example.com/g.xml', 'g-2', words), hiddenElsewhere('https://example.com/f.xml', 'g-1', words),
      hiddenElsewhere('https://b.example/x', 'g-1', [{ feedUrl: 'https://example.com/f.xml', decision: 'yes', feedGuid: 'g-1' }]), hiddenElsewhere('https://b.example/x', null, [no('https://example.com/f.xml', null)])],
    [false, false, false, false]);
  eq('it waits on an allowed site, and a yes still shows it', [st({ allowed: true, hiddenElsewhere: true }), st({ allowed: true, hiddenElsewhere: true, decision: 'yes' })], ['pending', 'show']);
}

console.log("a maker's delete: it ends the yes that is tied to the same key's pointer (Chad, 2026-12-19)");
{
  const A = '30333:' + 'a'.repeat(64) + ':p1';
  const B = '30333:' + 'b'.repeat(64) + ':p1';
  const U = 'https://example.com/f.xml';
  const yes = (over = {}) => ({ feedUrl: U, decision: 'yes', feedGuid: 'g-1', pointerAddress: A, pointerAt: 100, pointerDeletedAt: null, ...over });
  const not = () => false;
  const run = (words, seen, official = not) => applyDeletes(words, new Map(seen), official);
  eq('no delete seen: nothing ends (a silent relay adds nothing to the map)', run([yes()], []).ended, []);
  eq('a delete newer than the approved version ends it, and says so once', [run([yes()], [[A, 101]]).ended.map((w) => w.pointerDeletedAt), run([yes({ pointerDeletedAt: 101 })], [[A, 101]]).ended], [[101], []]);
  eq('a second delete, newer than the saved one, is saved too; an older one is not', [105, 99].map((at) => run([yes({ pointerDeletedAt: 101 })], [[A, at]]).ended.map((w) => w.pointerDeletedAt)), [[105], []]);
  eq('at the same second it counts (the spec: "at least that of the newest version")', run([yes()], [[A, 100]]).ended.length, 1);
  eq('an older delete does not count: the playlist was announced again after it', run([yes()], [[A, 99]]).ended, []);
  eq("another key's delete is another address, and does not count", run([yes()], [[B, 200]]).ended, []);
  eq('a yes with no pointer, and a no, never end', run([yes({ pointerAddress: null, pointerAt: null }), yes({ decision: 'no' })], [[A, 200]]).ended, []);
  eq('an official playlist never ends, also with a delete in the database', [run([yes()], [[A, 200]], () => true).ended, pointerEnded(run([yes({ pointerDeletedAt: 200 })], [], () => true).words[0])], [[], false]);
  eq('an ended yes is no word, and a saved delete holds with nothing seen', [effectiveDecision(yes({ pointerDeletedAt: 101 }), 'g-1'), effectiveDecision(run([yes()], [[A, 101]]).words[0], 'g-1'), effectiveDecision(yes(), 'g-1')], [null, null, 'yes']);
  eq('a delete from before the new yes is not one', pointerEnded(yes({ pointerAt: 102, pointerDeletedAt: 101 })), false);
  const ended = [yes({ pointerDeletedAt: 101 })];
  eq('it is known by its address in any spelling, and by its GUID in any case', [withdrawnByMaker(U, null, ended), withdrawnByMaker(`${U}#x`, null, ended), withdrawnByMaker('https://b.example/x', 'G-1', ended)], [true, true, true]);
  eq('another feed is not, nor one whose yes holds', [withdrawnByMaker('https://b.example/x', 'g-2', ended), withdrawnByMaker('https://b.example/x', null, ended), withdrawnByMaker(U, 'g-1', [yes()])], [false, false, false]);
  eq('a newer pointer is a new announcement; an old one, or one of the same second, is not', [300, 200, 199, null].map((at) => withdrawnByMaker(U, 'g-1', [{ ...yes(), pointerDeletedAt: 200 }], at)), [false, true, true, true]);
  eq('deleted and not announced again it waits on an allowed site too, and a new yes shows it', [st({ allowed: true, withdrawn: true }), st({ allowed: true, withdrawn: true, decision: 'yes' })], ['pending', 'show']);
  eq('an address that can be stored and asked for', [A, `${A}é`, `${A}:with:colons`].map(storablePointerAddress), [true, true, true]);
  eq('a NUL, a line break, half a character, or a very long one is not', [`${A}\u0000`, `${A}\n`, `${A}\ud800`, A + 'x'.repeat(600)].map(storablePointerAddress), [false, false, false, false]);
}

console.log('collectState: a podping find waits for a yes');
eq('a good podping find is pending', st({ source: 'podping' }), 'pending');
eq('a yes shows it', st({ source: 'podping', decision: 'yes' }), 'show');
eq('a yes does not show a 410', st({ source: 'podping', decision: 'yes', answer: { status: 410, facts: null } }), 'gone');
eq('a yes does not show a podcast', st({ source: 'podping', decision: 'yes', answer: { status: 200, facts: { keys: [], guid: 'g', medium: 'podcast' } } }), 'refused');
eq('a yes does not pass a GUID claim', st({ source: 'podping', decision: 'yes', storeUrlForGuid: 'https://x.example/f.xml' }), 'refused');
eq('an unreadable podping find is not pending', st({ source: 'podping', answer: null }), 'unreadable');

console.log('collectState: a pointer, by the trust rule');
const pt = (pointerTrust, over = {}) => st({ source: 'pointer', answer: null, pointerTrust, ...over });
eq('trusted waits for a yes too', pt('trusted'), 'pending');
eq('trusted on an allowed site shows', pt('trusted', { allowed: true }), 'show');
eq('an allowed site does not trust a refused pointer', pt('refused', { allowed: true }), 'refused');
eq('refused is refused', pt('refused'), 'refused');
eq('unreadable is unreadable', pt('unreadable'), 'unreadable');
eq('deleted is gone', pt('deleted'), 'gone');
eq('no verdict is unreadable', pt(undefined), 'unreadable');
eq('an admin no hides a trusted pointer', pt('trusted', { decision: 'no' }), 'declined');
eq("a no does not make a row of a stranger's pointer: the trust comes first", ['refused', 'unreadable', 'deleted', undefined].map((v) => pt(v, { decision: 'no' })), ['refused', 'unreadable', 'gone', 'unreadable']);

console.log('allowed sites: what Chad types');
const site = (raw) => { const r = parseAllowedSite(raw); return 'site' in r ? allowedSiteText(r.site) : null; };
eq('a host, with or without https and the last slash', ['Example.com', 'https://example.com', 'example.com/', ' https://EXAMPLE.com/// '].map(site), Array(4).fill('example.com/'));
eq('a path keeps its case and loses its last slash', [site('raw.githubusercontent.com/ChadFarrow/'), site('https://raw.githubusercontent.com/ChadFarrow')], Array(2).fill('raw.githubusercontent.com/ChadFarrow/'));
eq('dots in a path are resolved before it is saved', site('example.com/a/../b/'), 'example.com/b/');
eq('what its own text says is the same entry', site(site('example.com/a/b')), 'example.com/a/b/');
eq('not an entry: empty, not text, http, ftp, a wildcard, a port, a user, a query, a hash, an IP address, one label, a space, a non-ASCII letter, javascript:',
  ['', null, 'http://example.com', 'ftp://example.com', '*.example.com', 'example.com:8443', 'a@example.com', 'example.com/?a=1', 'example.com/#a', '127.0.0.1', '[::1]', 'localhost', 'exa mple.com', 'ex\u0430mple.com', 'javascript:alert(1)'].map(site), Array(15).fill(null));
eq('not an entry: a path that a server may read another way', ['example.com/a%2fb', 'example.com/a%5Cb', 'example.com/a//b', 'example.com/a%252fb', 'example.com/..%2Fb', 'example.com/a..b'].map(site), Array(6).fill(null));

console.log('allowed sites: which address is on one');
const S = (raw) => parseAllowedSite(raw).site;
const on = (url, raw) => urlOnSite(url, S(raw));
eq('the host exactly: no subdomain, no parent, no look-alike, no trailing dot',
  ['https://example.com/f.xml', 'https://EXAMPLE.com/f.xml', 'https://www.example.com/f.xml', 'https://example.com.evil.org/f.xml', 'https://evilexample.com/f.xml', 'https://example.com./f.xml', 'https://evil.org/example.com/f.xml'].map((u) => on(u, 'example.com')),
  [true, true, false, false, false, false, false]);
eq('a parent host does not let a subdomain in, nor the reverse', [on('https://a.example.com/f', 'example.com'), on('https://example.com/f', 'a.example.com')], [false, false]);
eq('https on its own port, with no user name', ['http://example.com/f', 'https://example.com:8443/f', 'https://example.com:443/f', 'https://u@example.com/f', 'https://example.com@evil.org/f'].map((u) => on(u, 'example.com')), [false, false, true, false, false]);
const EX = 'files.example.com/ChadFarrow/';
const gh = (path) => on(`https://files.example.com${path}`, EX);
eq('a path by whole segments', ['/ChadFarrow/x/f.xml', '/ChadFarrow', '/ChadFarrow/', '/ChadFarrow2/f.xml', '/ChadFarrow-evil/f.xml', '/Chad/f.xml', '/evil/ChadFarrow/f.xml', '/chadfarrow/f.xml'].map(gh), [true, true, true, false, false, false, false, false]);
eq('a path cannot climb out', ['/ChadFarrow/../evil/f.xml', '/ChadFarrow/%2e%2e/evil/f.xml', '/ChadFarrow/..%2Fevil/f.xml', '/ChadFarrow%2F..%2Fevil/f.xml', '/ChadFarrow/..%5Cevil/f.xml', '/ChadFarrow/..%252Fevil/f.xml', '/ChadFarrow/..;/evil/f.xml'].map(gh), Array(7).fill(false));
eq('a query cannot name a path', gh('/evil/f.xml?/ChadFarrow/'), false);
eq('no address is on no site', [urlOnSite(null, S('example.com')), urlOnSite('junk', S('example.com'))], [false, false]);

// A git host serves the commits of a FORK through the parent repository, with no merge. Each
// `ref` below answered 200 with a stranger's file on 2026-12-18 (a pull request of a public
// repository). `x-1-g<commit>` is git's `describe` form, so no list of bad refs is complete:
// the ENTRY must name a branch that exists, which GitHub matches first.
console.log('allowed sites: a git host, where a path does not say who wrote the file');
const RAW = 'raw.githubusercontent.com';
const GH = `${RAW}/ChadFarrow/lists/refs/heads/main/`;
const SHA = '5600438bab9667d7472c684534df81bedbbe123f';
const FORK_REFS = [SHA, '5600438', '5600', 'pull/806/head', 'refs/pull/806/head', 'main-1-g5600438', 'refs/heads/main-1-g5600438', 'refs/tags/v1-1-g5600438', 'HEAD-1-g5600438', 'heads/main-1-g5600438', 'zzz/x-1-g5600438', 'refs/heads/zzz/x-1-g5600438', 'master/x-1-g5600438'];
const rawUrl = (ref) => `https://${RAW}/ChadFarrow/lists/${ref}/docs/f.xml`;
eq("no address of a fork's commit is on an entry that names the branch", FORK_REFS.filter((r) => on(rawUrl(r), GH)), []);
eq('the branch itself is, and no other branch or repository', [rawUrl('refs/heads/main'), rawUrl('refs/heads/main2'), rawUrl('main'), `https://${RAW}/ChadFarrow/other/refs/heads/main/f.xml`].map((u) => on(u, GH)), [true, false, false, false]);
eq('an entry that stops before the branch lets in nothing, also one saved before this rule',
  ['/ChadFarrow', '/ChadFarrow/lists', '/ChadFarrow/lists/refs/heads', '/ChadFarrow/lists/main', '/ChadFarrow/lists/refs/pull/806/head'].map((path) => [urlOnSite(rawUrl('refs/heads/main'), { host: RAW, path }), urlOnSite(`https://${RAW}${path}/f.xml`, { host: RAW, path }), allowedSiteProblem({ host: RAW, path }) !== null]),
  Array(5).fill([false, false, true]));
eq('an entry that names the branch, or a folder in it, has no problem', [GH, `${GH}docs/`].map((e) => allowedSiteProblem(S(e))), [null, null]);
eq('a path on another git host lets in nothing', ['github.com', 'gist.githubusercontent.com', 'gitlab.com', 'codeberg.org', 'bitbucket.org', 'cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'raw.githack.com', 'cdn.statically.io'].filter((h) => on(`https://${h}/a/b/f.xml`, `${h}/a/b/`) || !allowedSiteProblem(S(`${h}/a/b/`))), []);
eq('a whole host and a path on any other host have no problem', [allowedSiteProblem(S(RAW)), allowedSiteProblem(S('example.com/a/')), on(rawUrl(SHA), RAW)], [null, null, true]);
eq('every git host is a shared host', ['bitbucket.org', RAW, 'cdn.jsdelivr.net'].every(sharedHost), true);
eq('the example that /admin prints is an entry that works, or none', [allowedSiteProblem(S(siteExample(RAW))), siteExample('gitlab.com'), allowedSiteProblem(S(siteExample('feeds.rssblue.com')))], [null, null, null]);

console.log('allowed sites: the first address AND the last one');
const sites = [S('example.com'), S(GH)];
const by = (a, b) => { const r = allowedSiteFor(a, b, sites); return r && allowedSiteText(r); };
eq('no redirect', by('https://example.com/f', 'https://example.com/f'), 'example.com/');
eq('a redirect away from the site', by('https://example.com/f', 'https://evil.org/f'), null);
eq('a redirect into the site', by('https://evil.org/f', 'https://example.com/f'), null);
eq('a redirect from one allowed site to another', by('https://example.com/f', rawUrl('refs/heads/main')), 'example.com/');
eq('a redirect on a shared host to another person', by(rawUrl('refs/heads/main'), 'https://raw.githubusercontent.com/evil/lists/refs/heads/main/docs/f.xml'), null);
eq("a redirect to a fork's commit in the same repository", by(rawUrl('refs/heads/main'), rawUrl(SHA)), null);
eq('a feed that was not read', by('https://example.com/f', null), null);
eq('an empty list allows nothing', allowedSiteFor('https://example.com/f', 'https://example.com/f', []), null);

console.log('siteLabel: the address a listener sees');
eq('a host, and on a shared host its first folder', ['https://lists.example.com/a/b.xml', 'https://raw.githubusercontent.com/ChadFarrow/r/f.xml', 'https://raw.githubusercontent.com/f.xml', 'junk'].map(siteLabel), ['lists.example.com', 'raw.githubusercontent.com/ChadFarrow', 'raw.githubusercontent.com', '']);
eq('the shared hosts Chad named, and not a site of one person', ['raw.githubusercontent.com', 'github.io', 'example.com'].map(sharedHost), [true, true, false]);

console.log('capCandidates: before any read');
const c = (feedUrl, extra = {}) => ({ feedUrl, source: 'list', sourceApp: 'a', foundAt: '2026-12-16T00:00:00.000Z', title: null, ...extra });
const caps = { approved: 2, total: 5, perHost: 2, perKey: 2, perSource: { list: 5, pointer: 5, podping: 5 } };
const capKept = (...a) => capCandidates(...a).kept;
const none = () => false;
eq('http, junk and long URLs are dropped', capKept([c('http://a.example/f'), c('not a url'), c(`https://a.example/${'x'.repeat(2100)}`), c('https://a.example/ok')], caps, none).map((x) => x.feedUrl), ['https://a.example/ok']);
eq('a repeated URL is read once', capKept([c('https://a.example/1'), c('https://a.example/1')], caps, none).length, 1);
eq('an excluded URL is dropped', capKept([c('https://a.example/1'), c('https://b.example/2')], caps, (u) => u.includes('a.example')).map((x) => x.feedUrl), ['https://b.example/2']);
eq('at most perHost per host, case-blind', capKept([c('https://A.example/1'), c('https://a.example/2'), c('https://a.example/3'), c('https://b.example/1')], caps, none).map((x) => x.feedUrl), ['https://A.example/1', 'https://a.example/2', 'https://b.example/1']);
eq('an allowed site has no host cap; the signer cap and the total still hold (one key names addresses that do not exist)',
  [capKept([1, 2, 3, 4].map((n) => c(`https://a.example/${n}`)), caps, none, (u) => u.startsWith('https://a.example/')).length,
    capKept([1, 2, 3, 4].map((n) => c(`https://a.example/${n}`, { source: 'pointer', pubkey: 'x' })), caps, none, () => true).length,
    capKept([1, 2, 3, 4, 5, 6, 7].map((n) => c(`https://a.example/${n}`)), caps, none, () => true).length], [4, 2, 5]);
eq('at most total in all', capKept(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((h) => c(`https://${h}.example/f`)), caps, none).length, 5);
const k = (feedUrl, pubkey) => c(feedUrl, { source: 'pointer', pubkey });
eq('at most perKey per signer', capKept([k('https://a.example/1', 'x'), k('https://b.example/1', 'x'), k('https://c.example/1', 'x'), k('https://d.example/1', 'y')], caps, none).map((x) => x.feedUrl), ['https://a.example/1', 'https://b.example/1', 'https://d.example/1']);
eq("a stranger's pointer to a feed does not take the maker's place", capKept([k('https://a.example/1', 'stranger'), k('https://a.example/1', 'maker')], caps, none).map((x) => x.pubkey), ['stranger', 'maker']);
eq('one signer pointing twice at one feed is read once', capKept([k('https://a.example/1', 'x'), k('https://a.example/1', 'x')], caps, none).length, 1);
eq('at most perSource per source', capKept([c('https://a.example/1'), c('https://b.example/1'), c('https://c.example/1', { source: 'podping' })], { ...caps, perSource: { list: 1, pointer: 5, podping: 5 } }, none).map((x) => x.feedUrl), ['https://a.example/1', 'https://c.example/1']);
eq('capped counts what a cap dropped, not a repeat, a bad URL or an excluded one',
  capCandidates([c('https://a.example/1'), c('https://a.example/1'), c('http://x.example/1'), c('https://ex.example/1'), c('https://a.example/2'), c('https://a.example/3')], caps, (u) => u.includes('ex.example')).capped, 1);
eq('a full run counts the rest as capped', capCandidates(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((h) => c(`https://${h}.example/f`)), caps, none).capped, 2);

console.log('collectOrder and COLLECT_CAPS: a flood cannot evict what an admin said yes to');
{
  const flood = Array.from({ length: 300 }, (_, i) => c(`https://h${i}.example/p.xml`, { source: 'pointer', pubkey: `key${i}` }));
  const approved = [c('https://yes.example/a.xml', { source: 'podping', approved: true })];
  const lists = [c('https://app.example/l.xml')];
  const newPodpings = Array.from({ length: 5 }, (_, i) => c(`https://pp${i}.example/f.xml`, { source: 'podping' }));
  const order = collectOrder({ approved, lists, pointers: flood, podpings: newPodpings });
  eq('a find on an allowed site comes after the yeses and before the rest',
    collectOrder({ approved, lists, pointers: flood, podpings: newPodpings }, (u) => u === 'https://pp3.example/f.xml').slice(0, 3).map((x) => x.feedUrl), ['https://yes.example/a.xml', 'https://pp3.example/f.xml', 'https://app.example/l.xml']);
  eq('the order is approved, lists, pointers, podpings', [order[0].feedUrl, order[1].feedUrl, order[2].source, order.at(-1).source], ['https://yes.example/a.xml', 'https://app.example/l.xml', 'pointer', 'podping']);
  const { kept, capped } = capCandidates(order, COLLECT_CAPS, none);
  eq('300 pointers from 300 keys keep the approved find, the list and every new podping find',
    [kept.some((x) => x.feedUrl === 'https://yes.example/a.xml'), kept.some((x) => x.feedUrl === 'https://app.example/l.xml'), kept.filter((x) => x.source === 'podping').length],
    [true, true, 6]);
  eq('and the pointers stop at their source cap, counted as capped', [kept.filter((x) => x.source === 'pointer').length, capped], [COLLECT_CAPS.perSource.pointer, 300 - COLLECT_CAPS.perSource.pointer]);
  // 25 yeses on one host, of every source: no host, source or total cap takes one, and they take no place of the rest.
  const yeses = Array.from({ length: 25 }, (_, i) => c(`https://maker.example/${i}.xml`, { source: ['list', 'pointer', 'podping'][i % 3], approved: true }));
  const many = capCandidates(collectOrder({ approved: yeses, lists, pointers: flood, podpings: newPodpings }), COLLECT_CAPS, none);
  eq('25 yeses on one host all stay, beside as many others as with none', [many.kept.filter((x) => x.approved).length, many.kept.length - 25],
    [25, capCandidates(collectOrder({ approved: [], lists, pointers: flood, podpings: newPodpings }), COLLECT_CAPS, none).kept.length]);
  const key = Array.from({ length: 60 }, (_, i) => c(`https://site.example/no-such-${i}.xml`, { source: 'pointer', pubkey: 'one-key' }));
  eq('one key with 60 addresses on an allowed site takes 10 places, not all', capCandidates(collectOrder({ approved: [], lists, pointers: key, podpings: [] }, () => true), COLLECT_CAPS, none, () => true).kept.filter((x) => x.source === 'pointer').length, COLLECT_CAPS.perKey);
  eq('the yeses have a cap of their own', capCandidates([1, 2, 3].map((n) => c(`https://a.example/${n}`, { approved: true })), caps, none).capped, 1);
  eq('the source caps fit in the total', COLLECT_CAPS.perSource.list + COLLECT_CAPS.perSource.pointer + COLLECT_CAPS.perSource.podping <= COLLECT_CAPS.total, true);
}

console.log('saneTime, saneCreatedAt, plainTitle: what a signer or a source may write');
{
  const NOW = Date.UTC(2026, 11, 16);
  eq('now and the past are sane', [saneTime(NOW, NOW), saneTime(0, NOW), saneCreatedAt(Math.floor(NOW / 1000) - 60, NOW)], [true, true, true]);
  eq('a day ahead is the limit', [saneTime(NOW + 86_400_000, NOW), saneTime(NOW + 86_400_001, NOW)], [true, false]);
  eq('created_at 1e13 (year 318857) and 1e16 (toISOString throws) are refused', [saneCreatedAt(1e13, NOW), saneCreatedAt(1e16, NOW)], [false, false]);
  eq('a negative, a fraction, NaN or a string is refused', [saneCreatedAt(-1, NOW), saneCreatedAt(1.5, NOW), saneTime(NaN, NOW), saneCreatedAt('1700000000', NOW)], [false, false, false, false]);
  eq('plainTitle strips bidi, format and control characters', plainTitle('My\u202eLIST\u200b \u0007mix\u2066'), 'MyLIST mix');
  eq('plainTitle: empty after stripping, or not a string, is null', [plainTitle('\u202e \u200f'), plainTitle(42), plainTitle(undefined)], [null, null, null]);
  eq('plainTitle cuts at 200', plainTitle('x'.repeat(300))?.length, 200);
  eq('a podping row stamped in year 10000 is skipped', podpingCandidates([{ ts: '+010000-01-01T00:00:00Z', medium: 'musicL', iris: ['https://a.example/f.xml'] }], 5, NOW).length, 0);
}

console.log('podpingCandidates: the musicL feeds of podping rows');
const row = (ts, medium, iris, feed = null) => ({ ts, medium, iris, feed });
const got = podpingCandidates([
  row('2026-12-16T10:00:00Z', 'music', ['https://m.example/album.xml']),
  row('2026-12-16T11:00:00Z', 'musicL', ['https://p.example/new.xml', 'http://p.example/plain.xml', 'https://p.example/two.xml']),
  row('2026-12-16T09:00:00Z', 'podcast', ['https://pi.example/known.xml'], { iri: 'https://pi.example/known.xml', medium: 'musicL', title: ' Known list ' }),
  row('2026-12-16T12:00:00Z', 'musicL', ['https://p.example/new.xml']),
  row('not a time', 'musicL', ['https://p.example/bad-ts.xml']),
  row('2026-12-16T08:00:00Z', 'musicL', 'https://p.example/not-an-array.xml'),
], 10);
eq('declared musicL (no PI record), and PI musicL, newest first, each once, https only',
  got.map((x) => [x.feedUrl, x.foundAt, x.title]),
  [
    ['https://p.example/new.xml', '2026-12-16T12:00:00.000Z', null],
    ['https://p.example/two.xml', '2026-12-16T11:00:00.000Z', null],
    ['https://pi.example/known.xml', '2026-12-16T09:00:00.000Z', 'Known list'],
  ]);
eq('every find says it came from a podping', [...new Set(got.map((x) => `${x.source}/${x.sourceApp}`))], ['podping/podping']);
eq('max caps the finds', podpingCandidates([row('2026-12-16T11:00:00Z', 'musicL', ['https://a.example/1', 'https://a.example/2', 'https://a.example/3'])], 2).length, 2);

console.log('isOwnFeedUrl, pointerSourceApp, collectableUrl');
const ORIGIN = 'https://www.boostmebuddy.com';
eq('a Buddy playlist feed is ours', isOwnFeedUrl('https://www.boostmebuddy.com/feeds/playlists/x.xml', ORIGIN), true);
eq('a BMB-host playlist feed is ours too', isOwnFeedUrl('https://boostmebitch.com/feeds/playlists/x.xml', ORIGIN), true);
eq('a publisher feed is ours', isOwnFeedUrl('https://www.boostmebitch.com/feeds/publishers/npub1x.xml', ORIGIN), true);
eq('a page on our host is not a feed', isOwnFeedUrl('https://www.boostmebuddy.com/playlists', ORIGIN), false);
eq('a test feed origin counts', isOwnFeedUrl('https://feeds.test.example/feeds/playlists/x.xml', 'https://feeds.test.example'), true);
eq('another host is not ours', isOwnFeedUrl('https://v4vmusic.com/feeds/x.xml', ORIGIN), false);
eq('a client tag names the app', pointerSourceApp([['d', 'x'], ['client', 'Podtunes']]), 'Podtunes');
eq('a control character is stripped, and the name is cut at 64', pointerSourceApp([['client', `A\u0000B${'c'.repeat(80)}`]]).length, 64);
eq('no client tag is nostr', pointerSourceApp([['d', 'x']]), 'nostr');
eq('an empty client tag is nostr', pointerSourceApp([['client', '\u0007']]), 'nostr');
eq('collectableUrl takes https only', [collectableUrl('https://a.example/'), collectableUrl('http://a.example/'), collectableUrl(42)], [true, false, false]);
eq('collectableUrl refuses a bidi character, a space or any non-ASCII', [collectableUrl('https://a.example/\u202elmx.xml'), collectableUrl('https://a.example/a b.xml'), collectableUrl('https://ex\u00e4mple.com/f.xml'), collectableUrl('https://a.example/%E2%80%AE.xml')], [false, false, false, true]);

console.log('the switches and the app lists');
eq('each switch is on for the exact value on', collectSwitches({ COMMUNITY_COLLECT_LISTS: 'on', COMMUNITY_COLLECT_POINTERS: 'ON', COMMUNITY_COLLECT_PODPING: '1' }), { lists: true, pointers: false, podping: false });
eq('unset is off', collectSwitches({}), { lists: false, pointers: false, podping: false });
eq('anyCollectOn', [anyCollectOn({ lists: false, pointers: false, podping: false }), anyCollectOn({ lists: false, pointers: false, podping: true })], [false, true]);
{
  const off = { lists: false, pointers: false, podping: false };
  eq('foundTabOn: no source on main, beta with no source, a source on main', [foundTabOn(off, false), foundTabOn(off, true), foundTabOn({ ...off, podping: true }, false)], [false, true, true]);
}
console.log('the lists of other sites: how often, and what drops out');
{
  const NOW = Date.UTC(2026, 11, 19, 12);
  const tries = (agoMs, fails) => ({ triedAt: new Date(NOW - agoMs).toISOString(), fails });
  const MIN = 60_000; const DAY = 24 * 60 * MIN;
  eq('a site never read may be read now', [listReadAt(undefined, true), listReadAt({ triedAt: null, fails: 0 }, false)], [0, 0]);
  eq('once a day by itself, once in 10 minutes on a press', [LIST_EVERY_MS, LIST_PRESS_MS], [DAY, 10 * MIN]);
  eq('each failure doubles the wait, up to a day for a press and a week for the daily look',
    [0, 1, 3, 40].map((f) => [(listReadAt(tries(0, f), true) - NOW) / MIN, (listReadAt(tries(0, f), false) - NOW) / DAY]), [[10, 1], [20, 2], [80, 7], [1440, 7]]);
  const page = 'https://v4v.example/api/playlists?public=true';
  eq('an answer of another shape is no list, never an empty one', [null, [], {}, { playlists: 'x' }].map((b) => parseJsonList('v4vmusic', b, page)), [null, null, null, null]);
  eq('v4vmusic: the fields, and the next page', parseJsonList('v4vmusic', { playlists: [{ feedUrl: 'https://a.example/f', feedGuid: 'G', title: ' T ', playlistSongs: [1, 2] }, { title: 'no feed' }, null], total: 69, page: 1, hasMore: true }, page),
    { entries: [{ url: 'https://a.example/f', guid: 'G', title: 'T', songs: 2 }, { url: null, guid: null, title: 'no feed', songs: null }], total: 69, next: `${page}&page=2` });
  const ob = parseJsonList('onlyboosts', { playlists: [{ feed: 'https://a.example/f', guid: 'g', title: 'T', songs: 0 }], total: 42, next_offset: 25 }, 'https://ob.example/l');
  eq('onlyboosts: the fields, and the next page; null ends it', [ob, parseJsonList('onlyboosts', { playlists: [], next_offset: null }, 'https://ob.example/l').next], [{ entries: [{ url: 'https://a.example/f', guid: 'g', title: 'T', songs: 0 }], total: 42, next: 'https://ob.example/l?offset=25' }, null]);
  const read = (over = {}) => ({ at: new Date(NOW).toISOString(), status: 200, finalUrl: 'https://a.example/f', guid: 'g-1', medium: 'musicL', songs: 1, title: null, etag: null, lastModified: null, misses: 0, ...over });
  const f = (over = {}) => ({ url: 'https://a.example/f', guid: null, title: null, songs: null, foundAt: 'x', read: read(), have: false, ...over });
  eq('listDrop: each reason', [f(), f({ have: true }), f({ songs: 0 }), f({ read: null }), f({ read: read({ status: null }) }), f({ read: read({ status: 410 }) }), f({ read: read({ misses: 3 }) }), f({ read: read({ medium: 'music' }) }), f({ read: read({ guid: null }) }), f({ read: read({ songs: 0 }) })].map(listDrop),
    [null, 'have', 'empty', 'unread', 'no-answer', 'no-answer', 'no-answer', 'not-playlist', 'not-playlist', 'empty']);
  const known = { urls: new Set(['https://ours.example/f']), guids: new Set(['g-ours']) };
  eq('alreadyHave: by address in any spelling, after a redirect, by either GUID in any case',
    [f(), f({ url: 'https://OURS.example:443/f#x' }), f({ read: read({ finalUrl: 'https://ours.example/f' }) }), f({ guid: 'G-OURS' }), f({ read: read({ guid: 'G-Ours' }) })].map((x) => alreadyHave(x, known)), [false, true, true, true, true]);
  eq("a list that gives our playlist's GUID makes a copy of it known", alreadyHave(f({ guid: 'g-copied' }), withListedGuids(known, [f({ url: 'https://ours.example/f', guid: 'G-Copied' })])), true);
  eq('feedReadDue: new now; a yes or no answer daily; the rest weekly; one we have never',
    [feedReadDue(f({ read: null }), false, NOW), feedReadDue(f(), true, NOW + DAY), feedReadDue(f(), false, NOW + DAY), feedReadDue(f(), false, NOW + 8 * DAY), feedReadDue(f({ read: read({ status: 403 }) }), false, NOW + DAY), feedReadDue(f({ have: true, read: null }), true, NOW + 8 * DAY)], [true, true, false, true, true, false]);
  eq('keepRead: a 304 and a miss keep the good facts, a 410 does not', [304, null, 500, 410].map((status) => { const k = keepRead(read({ misses: 1 }), read({ status, guid: null })); return [k.status, k.guid, k.misses]; }), [[200, 'g-1', 0], [200, 'g-1', 2], [200, 'g-1', 2], [410, null, 0]]);
  const l = (url, title = 'n') => ({ url, guid: null, title, songs: 1 });
  const merge = (whole, keep = none) => mergeListed([f({ url: 'https://a.example/1', title: 'old' }), f({ url: 'https://a.example/2' })], [l('https://a.example/3'), l('https://A.example/1', 'new title'), l(null), l('http://a.example/plain')], 'now', whole, collectableUrl, keep).map((x) => [x.url, x.title, x.foundAt, !!x.read]);
  eq('mergeListed: the newest page adds, and removes nothing', merge(false), [['https://a.example/3', 'n', 'now', false], ['https://a.example/1', 'new title', 'x', true], ['https://a.example/2', null, 'x', true]]);
  eq('mergeListed: a whole list removes what it names no more, but not one with a yes', [merge(true).length, merge(true, (u) => u === 'https://a.example/2').length], [2, 3]);
  const sql = readFileSync(new URL('./community-schema.sql', import.meta.url), 'utf8');
  eq('the SQL file carries the same table', sql.includes(COLLECT_LISTS_SCHEMA.trim()), true);
  eq('the SQL file carries the table of the feed copies too', sql.includes(FOUND_FEEDS_SCHEMA.trim()), true);
  eq('a found feed waits an hour, and double after each failure, to 12 hours',
    [0, 1, 2, 3, 4, 40, -1].map((f) => foundWaitMs(f) / (60 * MIN)), [1, 2, 4, 8, 12, 12, 1]);
  // The daily check must always find a copy that may be read again, or it counts one failure twice.
  eq('the longest wait is shorter than the daily read of a feed with a yes', foundWaitMs(99) < 20 * 60 * MIN, true);
  // v4vmusic.com (Apache) answered the whole feed for the first form alone, measured 2026-12-19.
  eq('askIfChanged: an ETag that ends in -gzip is sent without it too', askIfChanged({ etag: '"c81-65-gzip"', lastModified: 'Wed, 03 Jun 2026 04:24:19 GMT' }),
    { 'If-None-Match': '"c81-65-gzip", "c81-65"', 'If-Modified-Since': 'Wed, 03 Jun 2026 04:24:19 GMT' });
  eq('askIfChanged: any other ETag is sent as it is, and nothing sends nothing', [askIfChanged({ etag: '"v-gzip-1"' }), askIfChanged({ etag: null, lastModified: null }), askIfChanged({})],
    [{ 'If-None-Match': '"v-gzip-1"' }, {}, {}]);
}
eq('every app list is an https URL', COLLECT_APP_LISTS.every((l) => collectableUrl(l.url) && typeof l.app === 'string' && l.app.length > 0), true);

console.log('the pointer leaf, as the collector reads it');
{
  const PK = 'a'.repeat(64);
  const ev = (tags, over = {}) => ({ kind: 30333, pubkey: PK, created_at: 100, id: '1'.repeat(64), tags, ...over });
  const ptr = [['d', 'x'], ['title', 'T'], ['r', 'https://a.example/f.xml'], ['i', 'podcast:guid:g-1']];
  const c = classifyPlaylist(ev(ptr));
  eq('a pointer: its form, feed URL and GUID', [c.form, c.feedUrl, c.feedGuid, c.songs.length], ['pointer', 'https://a.example/f.xml', 'g-1', 0]);
  eq('an http r is not a pointer', classifyPlaylist(ev([['d', 'x'], ['title', 'T'], ['r', 'http://a.example/f.xml'], ['i', 'podcast:guid:g-1']])).form, 'refused');
  eq('a songs event is not a pointer', classifyPlaylist(ev([['d', 'x'], ['title', 'S'], ['i', 'podcast:guid:g-1', 'podcast:item:guid:i-1']])).form, 'songs');
  eq('a tombstone is deleted', playlistDeleted(ev([['d', 'x'], ['title', ''], ['deleted', '1']]), []), true);
  const del = (pubkey, at) => ({ kind: 5, pubkey, created_at: at, tags: [['a', `30333:${PK}:x`], ['k', '30333']] });
  eq("the author's kind 5, as new or newer, deletes", [playlistDeleted(ev(ptr), [del(PK, 100)]), playlistDeleted(ev(ptr), [del(PK, 99)])], [true, false]);
  eq("another key's kind 5 deletes nothing", playlistDeleted(ev(ptr), [del('b'.repeat(64), 200)]), false);
  eq('the newest version of an address wins', newestVersions([ev(ptr, { created_at: 1, id: '2'.repeat(64) }), ev(ptr, { created_at: 5, id: '3'.repeat(64) })]).map((e) => e.created_at), [5]);
  const facts = (keys, guid = 'g-1', medium = 'musicL') => ({ status: 200, facts: { keys, guid, medium } });
  eq('trust: the feed names the key, the GUID and musicL', pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, facts([PK])), 'trusted');
  eq('trust: a key the feed does not name is refused', pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, facts(['b'.repeat(64)])), 'refused');
  eq('trust: the GUID in any case, the medium exactly', [pointerTrust({ pubkey: PK, feedGuid: 'G-1' }, facts([PK])), pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, facts([PK], 'G-1')), pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, facts([PK], 'g-1', 'MUSICL'))], ['trusted', 'trusted', 'refused']);
  eq('trust: another GUID is refused', pointerTrust({ pubkey: PK, feedGuid: 'g-2' }, facts([PK])), 'refused');
  eq('trust: 410 is deleted, 404 and no answer are unreadable', [pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, { status: 410, facts: null }), pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, { status: 404, facts: null }), pointerTrust({ pubkey: PK, feedGuid: 'g-1' }, null)], ['deleted', 'unreadable', 'unreadable']);
  // The NIP-19 example key, and its hex.
  const npub = 'npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg';
  const hex = '7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e';
  const xml = (chan, item = '') => `<?xml version="1.0"?><rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>${chan}${item}</channel></rss>`;
  const f = playlistFeedFacts(xml(`<podcast:guid>g-1</podcast:guid><podcast:medium>musicL</podcast:medium><podcast:txt purpose="npub">${npub}</podcast:txt>`));
  eq('playlistFeedFacts reads the channel GUID, medium and npub key (hex)', [f?.guid, f?.medium, f?.keys], ['g-1', 'musicL', [hex]]);
  eq('playlistFeedFacts ignores a key named only inside an item', playlistFeedFacts(xml('<podcast:guid>g-1</podcast:guid>', `<item><podcast:txt purpose="npub">${npub}</podcast:txt></item>`))?.keys, []);
  eq('a body that is not RSS has no facts', playlistFeedFacts('<html>no</html>'), null);
}

console.log('the table text');
{
  const norm = (s) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  const sql = readFileSync(new URL('./community-schema.sql', import.meta.url), 'utf8');
  if (norm(sql).includes(norm(COLLECT_DECISIONS_SCHEMA))) ok('COLLECT_DECISIONS_SCHEMA and scripts/community-schema.sql are the same text');
  else fail('scripts/community-schema.sql does not carry COLLECT_DECISIONS_SCHEMA word for word');
  if (norm(sql).includes(norm(COLLECT_SITES_SCHEMA))) ok('COLLECT_SITES_SCHEMA and scripts/community-schema.sql are the same text');
  else fail('scripts/community-schema.sql does not carry COLLECT_SITES_SCHEMA word for word');
  ok(`the new table is additive: ${/alter|drop|delete|update|truncate/i.test(COLLECT_SITES_SCHEMA) ? fail('COLLECT_SITES_SCHEMA changes something that exists') ?? 'no' : 'yes'}`);
}

for (const path of ['lib/community/collect-rules.ts', 'lib/community/collect-list-rules.ts', 'lib/playlist-pointer.ts']) {
  const problems = importFreeProblems(path);
  if (problems.length) {
    explainImportFree(path, problems);
    failures++;
  } else ok(`${path} is import-free`);
}

console.log(`\n${failures ? `${failures} of ${count} FAILED` : `all ${count} passed`}`);
process.exit(failures ? 1 : 0);
