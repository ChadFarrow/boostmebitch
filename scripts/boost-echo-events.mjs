// Real notes about real boosts, read from public relays on 2026-12-25 and kept as they
// were signed, for `check:echo` and `e2e:onecard`. `msat` is the amount the card knows
// after its last read; the kind:9735 at the end are the receipts the Fountain notes quote.
import { readFileSync } from 'node:fs';

export const REAL = JSON.parse(readFileSync(new URL('./fixtures/boost-echo-events.json', import.meta.url), 'utf8'));

// One row per real boost: the card that stays, and the notes it stands for. Each row
// was read by eye, the message and the payer, on 2026-12-25.
export const GROUPS = {
  // The show bot's notes and the listeners' own.
  '58c43482': ['ee570f32'], a79abcf8: ['b5171a02'], ff39b44c: ['4e34a452'], d489882e: ['2ca7c1c2'],
  '1ee905f3': ['87c643a1'], '55b3dd50': ['4671c959', '87e96724'], '98212d82': ['ac679d25'],
  b90dbf9c: ['26982ab5'], '638e3b2f': ['04ec96ce'], '0e227821': ['80c216db'], f5c72307: ['530173bb'],
  '4ea59135': ['89aed7d9'], ed41c7b9: ['f01f4cc2'],
  // The three it posted 19 and 45 hours late.
  df97869d: ['57db077b'], d0c0cdf7: ['c6ce6a27'], a22c9fc1: ['fd20a84b'],
  // Boostr_Bot with no `sender`: Fountain (one with 2% on top, one cut at 500
  // characters), candr.space, and OnlyBoosts with a `sender` on a show-level boost.
  '8ae62ee9': ['9fd56868'], ef4050c9: ['275b8fce'], fb8a9c6b: ['f70076c5'], '591b093b': ['a9429479'],
  '79346061': ['c1eb36bd'], c9c93f60: ['65c8d2ce'],
};
