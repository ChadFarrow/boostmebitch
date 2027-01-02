/**
 * Whether this build offers the streaming receipts and running totals
 * (kind:3369 / kind:33369, docs/value-playback.md). PARKED: no deploy sets it. `lib/storage.ts`
 * says why and what it turns on, and hands it to the app; it stands here because a route cannot
 * read a value of that `'use client'` file. Import-free.
 */
export const STREAM_RECEIPTS_OFFERED: boolean = process.env.NEXT_PUBLIC_STREAM_RECEIPTS === '1';
