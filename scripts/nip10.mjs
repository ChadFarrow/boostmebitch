// A small NIP-10 reader, written from the spec text and NOT from this app's code
// (https://github.com/nostr-protocol/nips/blob/master/10.md, read 2026-12-24).
//
// `check:replytags` and `e2e:replyroot` read what the app writes with it, so an
// error that lib/nostr/thread-tags.ts makes in both directions (writes a wrong tag,
// and reads it back as right) still fails. Keep it free of any import from lib/.

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * `{ scheme, root, replyTo, problems }` for a kind:1.
 *
 *   scheme    'none' (no `e` tag), 'marked' or 'positional' (deprecated)
 *   root      the id of the note that started the thread, or null when not stated
 *   replyTo   the id of the note this one answers
 *   problems  what the spec says a writer should not do, as sentences
 */
export function readNip10(event) {
  const e = event.tags.filter((t) => t[0] === 'e');
  const problems = [];
  for (const t of e) if (!HEX64.test(t[1] ?? '')) problems.push(`not an event id: ${t[1]}`);
  if (!e.length) return { scheme: 'none', root: null, replyTo: null, problems };

  const roots = e.filter((t) => t[3] === 'root');
  const replies = e.filter((t) => t[3] === 'reply');
  if (roots.length || replies.length) {
    if (roots.length > 1) problems.push('more than one "root"');
    if (replies.length > 1) problems.push('more than one "reply"');
    const root = roots[0]?.[1] ?? null;
    const reply = replies[0]?.[1] ?? null;
    // "A direct reply to the root of a thread should have a single marked "e" tag of type "root"."
    if (root && reply === root) problems.push('a direct reply to the root also has a "reply" tag');
    // "They SHOULD be sorted by the reply stack from root to the direct parent."
    if (root && reply && e.indexOf(roots[0]) > e.indexOf(replies[0])) problems.push('"reply" stands before "root"');
    return { scheme: 'marked', root, replyTo: reply ?? root, problems };
  }
  // Deprecated positional tags: one is the note answered; two or more start with the root
  // and end with the note answered.
  return {
    scheme: 'positional',
    root: e.length > 1 ? e[0][1] : null,
    replyTo: e[e.length - 1][1],
    problems,
  };
}
