/**
 * Football Squares: pure board math. No I/O, no Prisma.
 *
 * Board shape: both sides always store a full shuffle of the digits 0-9.
 * - 10×10: column c covers the single digit colDigits[c].
 * - 5×5:   column c covers the two digits colDigits[2c] and colDigits[2c+1].
 * Rows work the same way with rowDigits. Columns are the away team, rows the home team.
 *
 * Money is integer cents throughout. The commissioner holds the pot; these
 * functions only say who is owed what. They never move money.
 */
import { randomInt } from "node:crypto";

export const PERIODS = ["Q1", "HALF", "Q3", "FINAL"] as const;
export type Period = (typeof PERIODS)[number];
export type GridSize = 5 | 10;
export type PrizeMode = "SHARE_OF_SOLD" | "FULL_BOARD";

export interface Cell { row: number; col: number }
export interface PeriodScore { awayScore: number; homeScore: number }

export function isGridSize(n: unknown): n is GridSize {
  return n === 5 || n === 10;
}

/** True when `digits` holds each of 0-9 exactly once. */
export function isDigitPermutation(digits: readonly number[]): boolean {
  if (digits.length !== 10) return false;
  const seen = new Set<number>();
  for (const d of digits) {
    if (!Number.isInteger(d) || d < 0 || d > 9 || seen.has(d)) return false;
    seen.add(d);
  }
  return true;
}

/**
 * A uniformly random order of 0-9 (Fisher–Yates). `randomBelow(n)` must return an
 * integer in [0, n); it defaults to crypto.randomInt so the draw can't be predicted.
 */
export function drawDigits(randomBelow: (n: number) => number = (n) => randomInt(n)): number[] {
  const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (let i = digits.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1);
    if (!Number.isInteger(j) || j < 0 || j > i) throw new Error(`randomBelow(${i + 1}) returned ${j}`);
    [digits[i], digits[j]] = [digits[j], digits[i]];
  }
  return digits;
}

/** The digits a header cell covers: one on a 10×10 board, two on a 5×5 board. */
export function digitsForIndex(gridSize: GridSize, digits: readonly number[], index: number): number[] {
  assertBoardShape(gridSize, digits);
  if (!Number.isInteger(index) || index < 0 || index >= gridSize) throw new Error(`index ${index} is off a ${gridSize}×${gridSize} board`);
  return gridSize === 10 ? [digits[index]] : [digits[2 * index], digits[2 * index + 1]];
}

/** The header index (row or column) holding `digit`. */
export function indexForDigit(gridSize: GridSize, digits: readonly number[], digit: number): number {
  assertBoardShape(gridSize, digits);
  const at = digits.indexOf(digit);
  if (at < 0) throw new Error(`digit ${digit} is not on the board`);
  return gridSize === 10 ? at : Math.floor(at / 2);
}

/** The winning square for a score: the column holds the away team's last digit, the row the home team's. */
export function winningCell(
  gridSize: GridSize,
  colDigits: readonly number[],
  rowDigits: readonly number[],
  score: PeriodScore,
): Cell {
  assertScore(score);
  return {
    col: indexForDigit(gridSize, colDigits, score.awayScore % 10),
    row: indexForDigit(gridSize, rowDigits, score.homeScore % 10),
  };
}

/** A payout split is one whole percent per period, in period order, adding to 100. */
export function isValidPayoutSplit(split: readonly number[]): boolean {
  return (
    split.length === PERIODS.length &&
    split.every((p) => Number.isInteger(p) && p >= 0) &&
    split.reduce((a, b) => a + b, 0) === 100
  );
}

export interface PrizeInput {
  gridSize: GridSize;
  priceCents: number;
  payoutSplit: readonly number[];
  prizeMode: PrizeMode;
  colDigits: readonly number[];
  rowDigits: readonly number[];
  /** Picked squares: key `${row},${col}` → userId. */
  owners: ReadonlyMap<string, number>;
  scores: Partial<Record<Period, PeriodScore>>;
}

export type PeriodResult =
  | {
      period: Period;
      state: "WON";
      cell: Cell;
      winnerUserId: number;
      /** This period's own share. */
      baseCents: number;
      /** Rolled in from earlier unsold winners. */
      carriedInCents: number;
      amountCents: number;
    }
  | {
      period: Period;
      state: "UNSOLD";
      cell: Cell;
      baseCents: number;
      carriedInCents: number;
      /** Rolls to the next period, or becomes `refundCents` after the Final. */
      amountCents: number;
    }
  | {
      period: Period;
      state: "PENDING";
      baseCents: number;
      /** Known only for the first pending period; later ones wait. */
      carriedInCents: number | null;
    };

export interface PrizeResult {
  potCents: number;
  soldSquares: number;
  periods: PeriodResult[];
  /** An unsold Final winner: the commissioner hands this back. */
  refundCents: number;
}

export const cellKey = (c: Cell): string => `${c.row},${c.col}`;

/** The pot: every picked square, or the full board, times the price. */
export function potCents(gridSize: GridSize, priceCents: number, prizeMode: PrizeMode, soldSquares: number): number {
  assertCents(priceCents, "priceCents");
  const squares = prizeMode === "FULL_BOARD" ? gridSize * gridSize : soldSquares;
  return squares * priceCents;
}

/**
 * Each period's base share of the pot, in cents. Shares round down; the leftover
 * cents go to the Final, so the four shares always add up to the pot exactly.
 */
export function periodShares(pot: number, payoutSplit: readonly number[]): number[] {
  if (!isValidPayoutSplit(payoutSplit)) throw new Error(`invalid payout split ${JSON.stringify(payoutSplit)}`);
  assertCents(pot, "pot");
  const shares = payoutSplit.map((pct) => Math.floor((pot * pct) / 100));
  shares[shares.length - 1] += pot - shares.reduce((a, b) => a + b, 0);
  return shares;
}

/**
 * Who wins what. Periods resolve in order; the first period without a score and
 * every period after it stay PENDING, so a score entered out of order never moves
 * money ahead of the periods before it.
 */
export function computePrizes(input: PrizeInput): PrizeResult {
  const { gridSize, colDigits, rowDigits, owners } = input;
  assertBoardShape(gridSize, colDigits);
  assertBoardShape(gridSize, rowDigits);
  for (const [key] of owners) assertCellKey(gridSize, key);

  const sold = owners.size;
  const pot = potCents(gridSize, input.priceCents, input.prizeMode, sold);
  const shares = periodShares(pot, input.payoutSplit);

  const periods: PeriodResult[] = [];
  let carry = 0;
  let blocked = false;
  let refundCents = 0;

  PERIODS.forEach((period, i) => {
    const baseCents = shares[i];
    const score = input.scores[period];
    if (blocked || !score) {
      periods.push({ period, state: "PENDING", baseCents, carriedInCents: blocked ? null : carry });
      blocked = true;
      return;
    }
    const cell = winningCell(gridSize, colDigits, rowDigits, score);
    const amountCents = baseCents + carry;
    const winnerUserId = owners.get(cellKey(cell));
    if (winnerUserId === undefined) {
      periods.push({ period, state: "UNSOLD", cell, baseCents, carriedInCents: carry, amountCents });
      if (period === "FINAL") refundCents = amountCents;
      carry = amountCents;
    } else {
      periods.push({ period, state: "WON", cell, winnerUserId, baseCents, carriedInCents: carry, amountCents });
      carry = 0;
    }
  });

  return { potCents: pot, soldSquares: sold, periods, refundCents };
}

export interface BuyIn { userId: number; squares: number; amountCents: number }

/** What each player owes the commissioner at lock. The commissioner's own squares owe nothing. */
export function buyIns(owners: ReadonlyMap<string, number>, priceCents: number, commissionerUserId: number): BuyIn[] {
  assertCents(priceCents, "priceCents");
  const counts = new Map<number, number>();
  for (const userId of owners.values()) {
    if (userId === commissionerUserId) continue;
    counts.set(userId, (counts.get(userId) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([userId, squares]) => ({ userId, squares, amountCents: squares * priceCents }));
}

export interface RefundShare { userId: number; squares: number; amountCents: number }

/**
 * An unsold Final's prize goes back to the people who paid for the board, split by
 * squares bought (James, 2026-12-21). On a full-board prize the unsold squares
 * count as the commissioner's: they put up that part of the pot. Shares round
 * down and the leftover cents go to the largest remainders (ties: lower userId),
 * so the shares always add up to the refund exactly. The commissioner's own share
 * is listed too; it just never becomes a payment row.
 */
export function refundShares(
  refundCents: number,
  owners: ReadonlyMap<string, number>,
  gridSize: GridSize,
  prizeMode: PrizeMode,
  commissionerUserId: number,
): RefundShare[] {
  assertCents(refundCents, "refundCents");
  const counts = new Map<number, number>();
  for (const userId of owners.values()) counts.set(userId, (counts.get(userId) ?? 0) + 1);
  if (prizeMode === "FULL_BOARD") {
    const unsold = gridSize * gridSize - owners.size;
    if (unsold > 0) counts.set(commissionerUserId, (counts.get(commissionerUserId) ?? 0) + unsold);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (refundCents === 0 || total === 0) return [];

  const rows = [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([userId, squares]) => {
      const exact = refundCents * squares;
      return { userId, squares, amountCents: Math.floor(exact / total), remainder: exact % total };
    });
  let left = refundCents - rows.reduce((a, r) => a + r.amountCents, 0);
  for (const r of [...rows].sort((x, y) => y.remainder - x.remainder || x.userId - y.userId)) {
    if (left === 0) break;
    r.amountCents += 1;
    left -= 1;
  }
  return rows.map(({ userId, squares, amountCents }) => ({ userId, squares, amountCents }));
}

// ─── guards ──────────────────────────────────────────────────────────────────

function assertBoardShape(gridSize: GridSize, digits: readonly number[]): void {
  if (!isGridSize(gridSize)) throw new Error(`grid size must be 5 or 10, got ${gridSize}`);
  if (!isDigitPermutation(digits)) throw new Error(`board digits must be a shuffle of 0-9, got ${JSON.stringify(digits)}`);
}

function assertScore(s: PeriodScore): void {
  for (const v of [s.awayScore, s.homeScore]) {
    if (!Number.isInteger(v) || v < 0) throw new Error(`score must be a whole number ≥ 0, got ${v}`);
  }
}

function assertCents(v: number, name: string): void {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${name} must be whole cents ≥ 0, got ${v}`);
}

function assertCellKey(gridSize: GridSize, key: string): void {
  const m = /^(\d+),(\d+)$/.exec(key);
  if (!m || Number(m[1]) >= gridSize || Number(m[2]) >= gridSize) throw new Error(`square ${key} is off a ${gridSize}×${gridSize} board`);
}
