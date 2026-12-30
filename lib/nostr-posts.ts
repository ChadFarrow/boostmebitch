// "What I post to Nostr": ONE choice over a table of rows (Chad, 2026-12-30: "maybe a global setting
// with the 3 options so it's easier for people and then they can fine tune it if they want").
//
// THE CHOICE ON TOP HOLDS NO VALUE. It is read from the rows (`topOf`), and a press on it writes the
// rows (`rowUnder`), so the two can never disagree and there is no second store. The rows are the old
// choices with their own keys (lib/use-nostr-posts.ts); the code that posts reads those, never this.
//
// - A kind that cannot do what the top says is on None there: a playlist cannot be anonymous.
// - A KIND THAT IS ADDED LATER STARTS ON NONE, also for somebody whose top choice was My feed: a yes
//   is only for what the words said, and the words did not name it. The rows then differ, no button is
//   pressed, and `postsSay` names the new kind before the next press.
//
// No imports: `check:nostrposts` runs this file as it is. docs/nostr.md, "One choice for all posts".

/** Under whose key a kind goes out: the person's, the site's, or nobody's. */
export type PostAs = 'self' | 'site' | 'none';

export const POST_AS: readonly PostAs[] = ['self', 'site', 'none'];

export interface PostRow {
  /** `boosts` is the one kind that posts before anybody chose: a boost note has always been on. */
  kind: string;
  /** How the words name it: "streamed sats". Always a plural. */
  noun: string;
  /** What is chosen. Never a value that `can` does not hold. */
  as: PostAs;
  /** What goes out with that choice, when another setting can make it less (the name on streamed payments). */
  goes: PostAs;
  /** False: the person never answered for this kind. */
  picked: boolean;
  /** What this kind can do here. `none` is always one of them. */
  can: readonly PostAs[];
}

/** What a press on the top choice means for a row. */
export const rowUnder = (row: Pick<PostRow, 'can'>, top: PostAs): PostAs => (row.can.includes(top) ? top : 'none');

/** The top choice that these rows make together, or null: they differ. */
export const topOf = (rows: readonly PostRow[]): PostAs | null =>
  (rows.length ? POST_AS.find((top) => rows.every((r) => r.as === rowUnder(r, top))) ?? null : null);

/** The rows differ because the person has not answered for each kind yet, and only boosts go out. */
export const notPicked = (rows: readonly PostRow[]): boolean =>
  topOf(rows) === null && rows.some((r) => !r.picked) && rows.every((r) => r.kind === 'boosts' || r.as === 'none');

const listOf = (names: readonly string[]) =>
  (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const sentence = (rows: readonly PostRow[], says: string) => {
  const names = listOf(rows.map((r) => r.noun));
  return names ? ` ${names[0].toUpperCase()}${names.slice(1)} ${says}` : '';
};

/**
 * The text under the top choice. **It names every kind in every state**, because it is what a person
 * reads before the press, and the press is a yes for each kind. `site`: whose account posts for an
 * anonymous person. What it says goes out is `goes`, so it stays true while another setting says less.
 * **It speaks of the post, never of the payment**: a streamed payment has its own name setting
 * (`named`, components/nostr-auth/stream-record-choice.tsx).
 */
export function postsSay(rows: readonly PostRow[], site: string): { lead: string; rest: string } {
  const top = topOf(rows);
  const others = rows.filter((r) => r.kind !== 'boosts');
  const going = (as: PostAs, from = rows) => from.filter((r) => r.goes === as);
  if (top === 'none') return { lead: 'Nothing is posted.', rest: sentence(rows, 'stay off Nostr. The sats still go out.').trim() };
  if (top === 'self') {
    return {
      lead: 'Posted by you, with your name.',
      rest: `Boosts show in your feed, and in the chat of a live stream.${sentence(going('self', others), 'are public too, but stay quiet.')}${sentence(going('site', others), 'go out as Anonymous.')}${sentence(going('none', others), 'aren’t posted.')}`,
    };
  }
  if (top === 'site') {
    return {
      lead: `Posted by ${site}.`,
      rest: `${sentence(going('site'), 'are posted with no name and no key of yours.').trim()}${sentence(going('none'), 'aren’t posted.')}`,
    };
  }
  if (notPicked(rows)) {
    const boosts = rows.find((r) => r.kind === 'boosts');
    return {
      lead: 'Not picked yet.',
      rest: `Boosts go ${boosts?.as === 'site' ? 'out as Anonymous' : 'to your feed'}, nothing else is posted. A choice here also sets ${listOf(others.map((r) => r.noun))}.`,
    };
  }
  return { lead: 'Your own mix.', rest: `Pick one above to set ${listOf(rows.map((r) => r.noun))} again.` };
}

/** The same in a word or two, for the list of settings and the row "Fine tune". */
export const postsWord = (rows: readonly PostRow[]): string => {
  const top = topOf(rows);
  return top ? { self: 'my feed', site: 'anonymous', none: 'none' }[top] : notPicked(rows) ? 'not picked yet' : 'your own mix';
};
