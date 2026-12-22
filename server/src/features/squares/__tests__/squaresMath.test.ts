import { describe, it, expect } from "vitest";
import {
  buyIns,
  computePrizes,
  digitsForIndex,
  drawDigits,
  indexForDigit,
  isDigitPermutation,
  isValidPayoutSplit,
  periodShares,
  potCents,
  refundShares,
  winningCell,
  type PrizeInput,
} from "../lib/squaresMath.js";

const IDENTITY = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const SHUFFLED = [7, 3, 0, 9, 4, 1, 8, 2, 6, 5];

describe("isDigitPermutation", () => {
  it("accepts any order of 0-9", () => {
    expect(isDigitPermutation(IDENTITY)).toBe(true);
    expect(isDigitPermutation(SHUFFLED)).toBe(true);
  });
  it.each([
    [[0, 1, 2, 3, 4, 5, 6, 7, 8]],
    [[0, 1, 2, 3, 4, 5, 6, 7, 8, 8]],
    [[0, 1, 2, 3, 4, 5, 6, 7, 8, 10]],
    [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9.5]],
    [[]],
  ])("rejects %j", (digits) => {
    expect(isDigitPermutation(digits)).toBe(false);
  });
});

describe("drawDigits", () => {
  it("always returns a shuffle of 0-9 with the real random source", () => {
    for (let i = 0; i < 200; i++) expect(isDigitPermutation(drawDigits())).toBe(true);
  });

  it("is a Fisher–Yates shuffle of the injected random source", () => {
    // randomBelow always returning 0 swaps each position with the front: a known order.
    expect(drawDigits(() => 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 0]);
    // randomBelow(n) = n - 1 swaps each element with itself: no change.
    expect(drawDigits((n) => n - 1)).toEqual(IDENTITY);
  });

  it("refuses a random source that goes out of range", () => {
    expect(() => drawDigits((n) => n)).toThrow(/returned/);
  });

  it("puts every digit in every position about equally often", () => {
    const N = 20000;
    const counts = Array.from({ length: 10 }, () => new Array(10).fill(0));
    for (let i = 0; i < N; i++) drawDigits().forEach((d, pos) => counts[pos][d]++);
    // Expected 2000 per cell, sd ≈ 42; ±300 is > 7 sd, so this never flakes on a fair shuffle.
    for (const row of counts) for (const c of row) expect(Math.abs(c - N / 10)).toBeLessThan(300);
  });
});

describe("header digits on both board sizes", () => {
  it("10×10: one digit per header", () => {
    expect(digitsForIndex(10, SHUFFLED, 0)).toEqual([7]);
    expect(digitsForIndex(10, SHUFFLED, 9)).toEqual([5]);
    expect(indexForDigit(10, SHUFFLED, 5)).toBe(9);
  });

  it("5×5: two digits per header, pairs taken in draw order", () => {
    expect(digitsForIndex(5, SHUFFLED, 0)).toEqual([7, 3]);
    expect(digitsForIndex(5, SHUFFLED, 4)).toEqual([6, 5]);
    expect(indexForDigit(5, SHUFFLED, 3)).toBe(0);
    expect(indexForDigit(5, SHUFFLED, 6)).toBe(4);
    // Every digit lands in exactly one of the 5 headers.
    const covered = [0, 1, 2, 3, 4].flatMap((i) => digitsForIndex(5, SHUFFLED, i)).sort();
    expect(covered).toEqual(IDENTITY);
  });

  it("refuses an index off the board", () => {
    expect(() => digitsForIndex(5, SHUFFLED, 5)).toThrow(/off a 5×5/);
  });
});

describe("winningCell", () => {
  it("uses the last digit of each score: away picks the column, home the row", () => {
    // away 17 → 7 → column 0; home 24 → 4 → row 4 (SHUFFLED as row digits)
    expect(winningCell(10, SHUFFLED, SHUFFLED, { awayScore: 17, homeScore: 24 })).toEqual({ col: 0, row: 4 });
  });

  it("works on a 5×5 board", () => {
    // away 13 → 3 → pair 0; home 26 → 6 → pair 4
    expect(winningCell(5, SHUFFLED, SHUFFLED, { awayScore: 13, homeScore: 26 })).toEqual({ col: 0, row: 4 });
  });

  it("handles 0-0 and an overtime final score the same way", () => {
    expect(winningCell(10, IDENTITY, IDENTITY, { awayScore: 0, homeScore: 0 })).toEqual({ col: 0, row: 0 });
    expect(winningCell(10, IDENTITY, IDENTITY, { awayScore: 33, homeScore: 30 })).toEqual({ col: 3, row: 0 });
  });

  it("refuses negative or fractional scores, and digits that aren't a shuffle", () => {
    expect(() => winningCell(10, IDENTITY, IDENTITY, { awayScore: -1, homeScore: 0 })).toThrow(/whole number/);
    expect(() => winningCell(10, IDENTITY, IDENTITY, { awayScore: 1.5, homeScore: 0 })).toThrow(/whole number/);
    expect(() => winningCell(10, [], IDENTITY, { awayScore: 1, homeScore: 0 })).toThrow(/shuffle of 0-9/);
  });
});

describe("payout split, pot and shares", () => {
  it("accepts four whole percents adding to 100", () => {
    expect(isValidPayoutSplit([25, 25, 25, 25])).toBe(true);
    expect(isValidPayoutSplit([0, 50, 0, 50])).toBe(true);
    expect(isValidPayoutSplit([25, 25, 50])).toBe(false);
    expect(isValidPayoutSplit([25, 25, 25, 26])).toBe(false);
    expect(isValidPayoutSplit([30, 30, 30, 10.5])).toBe(false);
    expect(isValidPayoutSplit([-10, 40, 40, 30])).toBe(false);
  });

  it("pot: picked squares or the full board, times the price", () => {
    expect(potCents(10, 1000, "SHARE_OF_SOLD", 73)).toBe(73_000);
    expect(potCents(10, 1000, "FULL_BOARD", 73)).toBe(100_000);
    expect(potCents(5, 2000, "FULL_BOARD", 3)).toBe(50_000);
  });

  it("shares round down and the leftover cents go to the Final, summing to the pot exactly", () => {
    expect(periodShares(1001, [25, 25, 25, 25])).toEqual([250, 250, 250, 251]);
    expect(periodShares(7300, [20, 20, 20, 40])).toEqual([1460, 1460, 1460, 2920]);
    for (const pot of [0, 1, 99, 101, 7333, 123_457]) {
      for (const split of [[25, 25, 25, 25], [10, 20, 30, 40], [33, 33, 33, 1], [0, 0, 0, 100]]) {
        expect(periodShares(pot, split).reduce((a, b) => a + b, 0)).toBe(pot);
      }
    }
  });

  it("refuses a bad split or fractional cents", () => {
    expect(() => periodShares(100, [50, 50])).toThrow(/split/);
    expect(() => potCents(10, 10.5, "FULL_BOARD", 0)).toThrow(/whole cents/);
  });
});

// A 10×10 board where IDENTITY digits make the winning square easy to read:
// score away A, home H → square (row H%10, col A%10).
function board(over: Partial<PrizeInput> = {}): PrizeInput {
  return {
    gridSize: 10,
    priceCents: 1000,
    payoutSplit: [25, 25, 25, 25],
    prizeMode: "FULL_BOARD",
    colDigits: IDENTITY,
    rowDigits: IDENTITY,
    owners: new Map(),
    scores: {},
    ...over,
  };
}
const fullBoard = (userFor: (row: number, col: number) => number) => {
  const m = new Map<string, number>();
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) m.set(`${r},${c}`, userFor(r, c));
  return m;
};

describe("computePrizes", () => {
  it("pays each period's winner its share on a full board", () => {
    const res = computePrizes(board({
      owners: fullBoard((r, c) => r * 10 + c + 1),
      scores: {
        Q1: { awayScore: 7, homeScore: 3 },
        HALF: { awayScore: 14, homeScore: 10 },
        Q3: { awayScore: 21, homeScore: 17 },
        FINAL: { awayScore: 27, homeScore: 24 },
      },
    }));
    expect(res.potCents).toBe(100_000);
    expect(res.refundCents).toBe(0);
    expect(res.periods.map((p) => p.state === "WON" && [p.winnerUserId, p.amountCents])).toEqual([
      [3 * 10 + 7 + 1, 25_000],
      [0 * 10 + 4 + 1, 25_000],
      [7 * 10 + 1 + 1, 25_000],
      [4 * 10 + 7 + 1, 25_000],
    ]);
  });

  it("rolls an unsold winner into the next period, including two unsold in a row", () => {
    const owners = new Map([["3,3", 11], ["4,4", 12]]);
    const res = computePrizes(board({
      owners,
      scores: {
        Q1: { awayScore: 0, homeScore: 0 }, // (0,0) unsold
        HALF: { awayScore: 1, homeScore: 1 }, // (1,1) unsold
        Q3: { awayScore: 3, homeScore: 3 }, // (3,3) → user 11 gets Q1+HALF+Q3
        FINAL: { awayScore: 4, homeScore: 4 }, // (4,4) → user 12
      },
    }));
    const [q1, half, q3, fin] = res.periods;
    expect(q1).toMatchObject({ state: "UNSOLD", carriedInCents: 0, amountCents: 25_000 });
    expect(half).toMatchObject({ state: "UNSOLD", carriedInCents: 25_000, amountCents: 50_000 });
    expect(q3).toMatchObject({ state: "WON", winnerUserId: 11, carriedInCents: 50_000, amountCents: 75_000 });
    expect(fin).toMatchObject({ state: "WON", winnerUserId: 12, carriedInCents: 0, amountCents: 25_000 });
    expect(res.refundCents).toBe(0);
  });

  it("an unsold Final, with everything rolled into it, becomes the refund", () => {
    const res = computePrizes(board({
      owners: new Map([["9,9", 5]]),
      scores: {
        Q1: { awayScore: 9, homeScore: 9 }, // user 5 wins Q1
        HALF: { awayScore: 0, homeScore: 0 },
        Q3: { awayScore: 0, homeScore: 0 },
        FINAL: { awayScore: 0, homeScore: 0 },
      },
    }));
    expect(res.periods[0]).toMatchObject({ state: "WON", winnerUserId: 5, amountCents: 25_000 });
    expect(res.periods[3]).toMatchObject({ state: "UNSOLD", amountCents: 75_000 });
    expect(res.refundCents).toBe(75_000);
  });

  it("every cent of the pot is either won or refunded once all periods are scored", () => {
    const owners = new Map([["1,2", 1], ["5,5", 2], ["7,0", 3]]);
    for (const split of [[25, 25, 25, 25], [10, 20, 30, 40], [33, 33, 33, 1]]) {
      for (const prizeMode of ["SHARE_OF_SOLD", "FULL_BOARD"] as const) {
        const res = computePrizes(board({
          priceCents: 333, payoutSplit: split, prizeMode, owners,
          scores: {
            Q1: { awayScore: 2, homeScore: 1 },
            HALF: { awayScore: 3, homeScore: 3 },
            Q3: { awayScore: 5, homeScore: 5 },
            FINAL: { awayScore: 10, homeScore: 7 },
          },
        }));
        const won = res.periods.reduce((s, p) => s + (p.state === "WON" ? p.amountCents : 0), 0);
        expect(won + res.refundCents).toBe(res.potCents);
      }
    }
  });

  it("share-of-sold pays out what was picked; full-board pays as if every square was sold", () => {
    const owners = new Map([["0,0", 1], ["0,1", 2]]);
    const scores = { Q1: { awayScore: 0, homeScore: 0 } };
    const shareOfSold = computePrizes(board({ owners, scores, prizeMode: "SHARE_OF_SOLD" }));
    const full = computePrizes(board({ owners, scores, prizeMode: "FULL_BOARD" }));
    expect(shareOfSold.potCents).toBe(2_000);
    expect(shareOfSold.periods[0]).toMatchObject({ state: "WON", winnerUserId: 1, amountCents: 500 });
    expect(full.potCents).toBe(100_000);
    expect(full.periods[0]).toMatchObject({ state: "WON", winnerUserId: 1, amountCents: 25_000 });
  });

  it("works on a 5×5 board: a square covers four score combinations", () => {
    const res = computePrizes(board({
      gridSize: 5,
      colDigits: SHUFFLED,
      rowDigits: SHUFFLED,
      priceCents: 2000,
      owners: new Map([["4,0", 9]]),
      // away 3 → pair 0 [7,3]; home 5 → pair 4 [6,5]
      scores: { Q1: { awayScore: 3, homeScore: 15 } },
    }));
    expect(res.potCents).toBe(50_000);
    expect(res.periods[0]).toMatchObject({ state: "WON", winnerUserId: 9, cell: { row: 4, col: 0 }, amountCents: 12_500 });
  });

  it("holds money back until every earlier period has a score", () => {
    const res = computePrizes(board({
      owners: new Map([["0,0", 1]]),
      scores: {
        Q1: { awayScore: 1, homeScore: 1 }, // unsold, rolls 25,000 forward
        Q3: { awayScore: 0, homeScore: 0 }, // entered out of order: HALF is missing
      },
    }));
    expect(res.periods[1]).toEqual({ period: "HALF", state: "PENDING", baseCents: 25_000, carriedInCents: 25_000 });
    expect(res.periods[2]).toEqual({ period: "Q3", state: "PENDING", baseCents: 25_000, carriedInCents: null });
    expect(res.periods[3]).toMatchObject({ state: "PENDING" });
    expect(res.refundCents).toBe(0);
  });

  it("refuses squares that are off the board", () => {
    expect(() => computePrizes(board({ gridSize: 5, owners: new Map([["5,0", 1]]) }))).toThrow(/off a 5×5/);
  });
});

describe("buyIns", () => {
  it("bills each player for their squares; the commissioner's own squares are free", () => {
    const owners = new Map([["0,0", 2], ["0,1", 2], ["0,2", 3], ["1,1", 1], ["2,2", 1]]);
    expect(buyIns(owners, 1000, 1)).toEqual([
      { userId: 2, squares: 2, amountCents: 2000 },
      { userId: 3, squares: 1, amountCents: 1000 },
    ]);
  });
  it("is empty when nobody but the commissioner picked", () => {
    expect(buyIns(new Map([["0,0", 1]]), 1000, 1)).toEqual([]);
  });
});

describe("refundShares (unsold Final, split by squares bought)", () => {
  const owners = (pairs: [string, number][]) => new Map(pairs);
  const sum = (rows: { amountCents: number }[]) => rows.reduce((a, r) => a + r.amountCents, 0);

  it("share of sold: everyone who bought gets back in proportion, the commissioner included", () => {
    const o = owners([["3,0", 11], ["7,4", 12], ["1,1", 99]]);
    expect(refundShares(1200, o, 10, "SHARE_OF_SOLD", 99)).toEqual([
      { userId: 11, squares: 1, amountCents: 400 },
      { userId: 12, squares: 1, amountCents: 400 },
      { userId: 99, squares: 1, amountCents: 400 },
    ]);
  });

  it("full board: unsold squares count as the commissioner's", () => {
    const o = owners([["0,0", 11], ["0,1", 11], ["0,2", 11], ["5,5", 12]]);
    expect(refundShares(25_000, o, 10, "FULL_BOARD", 99)).toEqual([
      { userId: 11, squares: 3, amountCents: 750 },
      { userId: 12, squares: 1, amountCents: 250 },
      { userId: 99, squares: 96, amountCents: 24_000 },
    ]);
  });

  it("leftover cents go to the largest remainders, ties to the lower userId", () => {
    const three = owners([["0,0", 3], ["0,1", 1], ["0,2", 2]]);
    expect(refundShares(100, three, 10, "SHARE_OF_SOLD", 99).map((r) => r.amountCents)).toEqual([34, 33, 33]);
    // 10 × 2/3 = 6 r2 and 10 × 1/3 = 3 r1: the one leftover cent goes to the bigger remainder.
    const two = owners([["0,0", 5], ["0,1", 5], ["0,2", 4]]);
    expect(refundShares(10, two, 10, "SHARE_OF_SOLD", 99)).toEqual([
      { userId: 4, squares: 1, amountCents: 3 },
      { userId: 5, squares: 2, amountCents: 7 },
    ]);
  });

  it("always adds up to the refund exactly", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const o = new Map<string, number>();
      for (let i = 0; i < 1 + (seed % 25); i++) o.set(`${Math.floor(i / 5)},${i % 5}`, 1 + ((seed * (i + 7)) % 6));
      const refund = (seed * 7919) % 100_000;
      for (const mode of ["SHARE_OF_SOLD", "FULL_BOARD"] as const) {
        const rows = refundShares(refund, o, 5, mode, 42);
        expect(sum(rows)).toBe(refund === 0 ? 0 : refund);
      }
    }
  });

  it("nothing to refund means no shares", () => {
    expect(refundShares(0, owners([["0,0", 1]]), 10, "SHARE_OF_SOLD", 99)).toEqual([]);
  });
});
