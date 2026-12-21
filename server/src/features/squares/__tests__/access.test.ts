import { describe, it, expect } from "vitest";
import { canUseSquares, isSquaresTester, squaresOpenToAll } from "../lib/access.js";

const user = (email: string, isAdmin = false) => ({ id: 1, email, name: null, avatarUrl: null, isAdmin });

describe("squares hidden-launch gate", () => {
  it("is closed unless SQUARES_OPEN is exactly 'true'", () => {
    expect(squaresOpenToAll({})).toBe(false);
    expect(squaresOpenToAll({ SQUARES_OPEN: "1" })).toBe(false);
    expect(squaresOpenToAll({ SQUARES_OPEN: "TRUE" })).toBe(false);
    expect(squaresOpenToAll({ SQUARES_OPEN: "true" })).toBe(true);
  });

  it("lets admins and listed testers in while hidden, and nobody else", () => {
    const env = { SQUARES_TESTERS: " Tester@Example.com ,other@example.com" };
    expect(canUseSquares(user("tester@example.com"), env)).toBe(true);
    expect(canUseSquares(user("OTHER@example.com"), env)).toBe(true);
    expect(canUseSquares(user("boss@example.com", true), env)).toBe(true);
    expect(canUseSquares(user("someone@example.com"), env)).toBe(false);
    expect(canUseSquares(null, env)).toBe(false);
    expect(canUseSquares(undefined, env)).toBe(false);
  });

  it("does not match a tester by substring or an empty entry", () => {
    const env = { SQUARES_TESTERS: "a@example.com,," };
    expect(isSquaresTester("xa@example.com", env)).toBe(false);
    expect(isSquaresTester("", env)).toBe(false);
    expect(isSquaresTester(null, env)).toBe(false);
  });

  it("opens to everyone, signed out included, once SQUARES_OPEN=true", () => {
    expect(canUseSquares(null, { SQUARES_OPEN: "true" })).toBe(true);
    expect(canUseSquares(user("someone@example.com"), { SQUARES_OPEN: "true" })).toBe(true);
  });
});
