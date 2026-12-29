// The clips switch (docs/superpowers/specs/2026-12-12-clips-design.md, "Alpha only").
//
// Chad, 2026-12-12: clips are on ALPHA only, by a switch ("switch"). The variable is set on
// Vercel for the branch `alpha` only (Preview, gitBranch `alpha`), so the code merges into
// `ui-batch` like any UI change and stays dormant on beta and www: with it off, every
// `/api/clips` route and `/clip/<id>` answer 404 and no clip control renders.
//
// Import-free: `scripts/check-clips.mjs` loads it under `--experimental-strip-types`.
export const CLIPS_ON: boolean = process.env.NEXT_PUBLIC_CLIPS === 'on';

// CLIPS ON NOSTR (kinds 35333 and 1, `lib/nostr/clip-event.ts`): SEND TO NOSTR for the maker's
// own clips, and the card of a clip note in the comments. Its OWN
// switch: the form is a draft, so it is on for ALPHA ONLY, also after the clips themselves
// reach www (Chad, 2026-12-20). OFF means this deploy sends neither, and a clip note is an ordinary comment.
// It does nothing without the clips.
export const CLIP_EVENTS_ON: boolean = CLIPS_ON && process.env.NEXT_PUBLIC_CLIP_EVENTS === 'on';
