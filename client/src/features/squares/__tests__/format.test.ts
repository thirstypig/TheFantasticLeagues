import { describe, expect, it } from "vitest";
import { initials, lockOptions, money, parsePrice, payLinks, paymentLabel, prizePreview, rollNotes, shortName, tapMessage, winningMarks } from "../lib/format";

describe("squares format helpers", () => {
  it("money shows whole dollars bare and cents with two places", () => {
    expect(money(1000)).toBe("$10");
    expect(money(1050)).toBe("$10.50");
    expect(money(100_000)).toBe("$1,000");
  });

  it("initials takes first and last word, or two letters of one word", () => {
    expect(initials("Alex Chen")).toBe("AC");
    expect(initials("Mary Ann Lee")).toBe("ML");
    expect(initials("rosa")).toBe("RO");
    expect(initials("   ")).toBe("?");
  });

  it("parsePrice accepts dollars and cents up to $1,000, nothing else", () => {
    expect(parsePrice("10")).toBe(1000);
    expect(parsePrice(" 2.5 ")).toBe(250);
    expect(parsePrice("0")).toBe(0);
    expect(parsePrice("1000")).toBe(100_000);
    expect(parsePrice("1000.01")).toBeNull();
    expect(parsePrice("1.234")).toBeNull();
    expect(parsePrice("-5")).toBeNull();
    expect(parsePrice("")).toBeNull();
    expect(parsePrice("ten")).toBeNull();
  });

  it("prizePreview rounds down and gives the leftover to the Final, like the server", () => {
    // 25 squares × $0.33 = $8.25 = 825¢; 25% each = 206.25 → 206 ×3, Final 207.
    expect(prizePreview(25, 33, [25, 25, 25, 25])).toEqual([206, 206, 206, 207]);
    expect(prizePreview(100, 1000, [10, 20, 30, 40])).toEqual([10_000, 20_000, 30_000, 40_000]);
  });

  it("prizePreview leaves the Final alone while the split doesn't add to 100", () => {
    // Mid-typing: 25/25/25/2 must not show the missing 73% piled onto the Final.
    expect(prizePreview(100, 1000, [25, 25, 25, 2])).toEqual([25_000, 25_000, 25_000, 2_000]);
    expect(prizePreview(100, 1000, [25, NaN, 25, 25])).toEqual([25_000, 0, 25_000, 25_000]);
  });

  it("shortName prefers the abbreviation, else the last word", () => {
    expect(shortName("Detroit Lions", "DET")).toBe("DET");
    expect(shortName("Ohio State Buckeyes", null)).toBe("Buckeyes");
  });

  it("tapMessage names who got the square first", () => {
    expect(tapMessage("SQUARE_TAKEN", "Alex", "x")).toBe("Alex got that square first. Pick another one.");
    expect(tapMessage("SQUARE_TAKEN", null, "x")).toBe("Someone got that square first. Pick another one.");
    expect(tapMessage("NOT_OPEN", null, "x")).toMatch(/locked/);
    expect(tapMessage("AT_MAX", null, "server says")).toBe("server says");
  });

  it("lockOptions: share of sold vs full board, and what the commissioner covers", () => {
    const o = lockOptions(10, 1000, 37, [25, 25, 25, 25]);
    expect(o.shareOfSold).toEqual([9250, 9250, 9250, 9250]);
    expect(o.fullBoard).toEqual([25_000, 25_000, 25_000, 25_000]);
    expect(o.soldCents).toBe(37_000);
    expect(o.gapCents).toBe(63_000);
  });

  it("rollNotes explains each unsold period and the Final refund", () => {
    const periods = [
      { period: "Q1" as const, state: "WON" as const, amountCents: 23_000 },
      { period: "HALF" as const, state: "UNSOLD" as const, amountCents: 23_000 },
      { period: "Q3" as const, state: "WON" as const, amountCents: 46_000 },
      { period: "FINAL" as const, state: "UNSOLD" as const, amountCents: 23_000 },
    ];
    expect(rollNotes(periods, 23_000)).toEqual([
      "Halftime had no owner, so its $230 went to Q3.",
      "The Final had no owner, so its $230 goes back to everyone who paid, split by squares bought.",
    ]);
    expect(rollNotes(periods.slice(0, 1), 0)).toEqual([]);
  });

  it("paymentLabel names buy-ins by squares and tells a Final refund from a Final prize", () => {
    expect(paymentLabel({ kind: "BUY_IN", period: null, amountCents: 6000 }, 1000, false)).toBe("6 squares");
    expect(paymentLabel({ kind: "BUY_IN", period: null, amountCents: 1000 }, 1000, false)).toBe("1 square");
    expect(paymentLabel({ kind: "PRIZE", period: "HALF", amountCents: 1 }, 1000, false)).toBe("Halftime prize");
    expect(paymentLabel({ kind: "PRIZE", period: "FINAL", amountCents: 1 }, 1000, false)).toBe("Final prize");
    expect(paymentLabel({ kind: "PRIZE", period: "FINAL", amountCents: 1 }, 1000, true)).toBe("Final refund");
  });

  it("payLinks: Venmo profile, PayPal with the amount, nothing for Zelle", () => {
    expect(payLinks({ venmo: "pat-guest", paypal: "patg" }, 6000)).toEqual([
      { label: "Venmo", href: "https://venmo.com/u/pat-guest" },
      { label: "PayPal", href: "https://paypal.me/patg/60.00" },
    ]);
    expect(payLinks({ venmo: null, paypal: null }, 6000)).toEqual([]);
    expect(payLinks({ venmo: "a/b?c", paypal: null }, 100)[0].href).toBe("https://venmo.com/u/a%2Fb%3Fc");
  });

  it("winningMarks tags each decided square and joins repeats", () => {
    const marks = winningMarks([
      { period: "Q1", state: "WON", cell: { row: 1, col: 2 } },
      { period: "HALF", state: "UNSOLD", cell: { row: 3, col: 3 } },
      { period: "Q3", state: "PENDING" },
      { period: "FINAL", state: "WON", cell: { row: 1, col: 2 } },
    ]);
    expect([...marks]).toEqual([["1,2", "Q1 · F"], ["3,3", "H"]]);
  });
});
