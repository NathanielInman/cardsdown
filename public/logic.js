// Shared by the browser (/logic.js) and the Worker (src/room.ts): the deck and
// the summary shown after a reveal. Keep it dependency-free.

/** Cards in the hand, in table order. "cup" is the coffee-break card. */
export const DECK = ['0', '½', '1', '2', '3', '5', '8', '13', '21', '?', 'cup'];

/** Numeric value of each card that counts toward the stats. */
export const NUM = { '0': 0, '½': 0.5, '1': 1, '2': 2, '3': 3, '5': 5, '8': 8, '13': 13, '21': 21 };

// Deck order, not Object.keys(NUM): integer-like keys would sort ahead of '½'.
const ORDER = DECK.filter((v) => Object.hasOwn(NUM, v));

/** A vote spread of this many deck steps or more (e.g. 3 to 13) counts as split. */
export const SPLIT_STEPS = 3;

/**
 * Summarize revealed votes.
 * @param {{v: string, name?: string, cid?: string}[]} entries
 * @returns {{count: number, avg?: number, med?: number, mode?: string, agree?: number,
 *   lo?: object, hi?: object, split?: boolean, consensus?: boolean}}
 */
export function summarize(entries) {
  const nums = entries
    .filter((e) => Object.hasOwn(NUM, e.v))
    .map((e) => ({ ...e, n: NUM[e.v] }))
    .sort((a, b) => a.n - b.n);
  const m = nums.length;
  if (!m) return { count: 0 };
  const avg = nums.reduce((s, x) => s + x.n, 0) / m;
  const med = m % 2 ? nums[(m - 1) / 2].n : (nums[m / 2 - 1].n + nums[m / 2].n) / 2;
  const counts = {};
  for (const x of nums) counts[x.v] = (counts[x.v] || 0) + 1;
  // Most common card; a tie goes to the larger estimate.
  let mode = null;
  let mc = 0;
  for (const k of Object.keys(counts)) {
    if (counts[k] > mc || (counts[k] === mc && NUM[k] > NUM[mode])) {
      mode = k;
      mc = counts[k];
    }
  }
  const lo = nums[0];
  const hi = nums[m - 1];
  const steps = ORDER.indexOf(hi.v) - ORDER.indexOf(lo.v);
  return {
    count: m,
    avg,
    med,
    mode,
    agree: mc / m,
    lo,
    hi,
    split: m >= 2 && steps >= SPLIT_STEPS,
    consensus: m >= 2 && mc === m,
  };
}

/** Round to one decimal and drop a trailing ".0". */
export function fmt(n) {
  return (Math.round(n * 10) / 10).toString().replace(/\.0$/, '');
}
