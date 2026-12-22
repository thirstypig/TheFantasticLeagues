import { describe, expect, it } from "vitest";
import { initials, money, parsePrice, prizePreview, shortName, tapMessage } from "../lib/format";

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
});
