// Real notes about real boosts, read from public relays on 2026-12-25 (the three of Hopp on
// 2026-12-27) and kept as they were signed, for `check:echo` and `e2e:onecard`. `msat` is the amount the card knows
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
  '4ea59135': ['89aed7d9'],
  // The three it posted 19 and 45 hours late.
  df97869d: ['57db077b'], d0c0cdf7: ['c6ce6a27'], a22c9fc1: ['fd20a84b'],
  // Boostr_Bot with no `sender`: Fountain (one with 2% on top, one cut at 500
  // characters), and OnlyBoosts with a `sender` on a show-level boost.
  '8ae62ee9': ['9fd56868'], ef4050c9: ['275b8fce'], fb8a9c6b: ['f70076c5'], '591b093b': ['a9429479'],
  c9c93f60: ['65c8d2ce'],

  // The other shows (each row read by eye too). The bot of "Local Bitcoiners": one listener
  // sent 420 sats three times in 15 minutes, for an event, a listing and an article.
  '6ad45ec1': ['139ad549'], '011e9221': ['4d06c2b9'], f10bd159: ['0cfecadd'], '60025bac': ['374fe2d7'],
  '949ff1c6': ['e77bd477'],
  // No message: the key and the amount. And one 48 minutes late, with every fact the same.
  a8d899f3: ['a79da78c', 'd236f4f3'], '6d70b5a3': ['d453f3c8'],
  // Bots beside a listener's own note: by the key, and by Fountain's receipt.
  '5aa93e51': ['243dad59'], fefcd203: ['28fbf127'], fec1ae10: ['649e6cfa', 'a954ff6e'],
  // A message of 430 characters that candr_boost_bot cut with a "…".
  d6736896: ['4a47e34f', '31301e11'],
  // Songs in a live show, 100 sats each, all by one listener: only the note about the same song.
  fc14a97f: ['b266bbf0'],
  // Hopp, 2026-12-27: the listener's own note has its sats in the text only, and candr_boost_bot
  // names no key. The bot of the listener's own node says that both are one payment.
  cad387e4: ['9864e95a', '72eb1581'],
  // A visitor with no account: the website's note stays (OnlyBoosts, our own two), and no bot's.
  '16fda62a': ['8d2543e6', 'e7a4325e'], '04e3f78a': ['50b77b4e', '38a1ee15'], ccbc8b6f: ['31425a4b'],
  // Bots only: one of them stays.
  '54a11461': ['0b000cef', '30fba9d0'], '5accc8b9': ['120cab4e'], '25965009': ['aeba9e63'],
  '6d4acb31': ['d1a6dbb7'], '1c94a374': ['d1ae7036'], d530e306: ['7ed95d15'],
};
