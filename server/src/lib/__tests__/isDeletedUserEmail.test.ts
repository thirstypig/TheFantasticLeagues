import { describe, it, expect } from "vitest";

if (!process.env.IP_HASH_SECRET || process.env.IP_HASH_SECRET.length < 32) process.env.IP_HASH_SECRET = "a".repeat(64);
const { deletedUserEmail, isDeletedUserEmail } = await import("../userDeletion.js");

describe("isDeletedUserEmail", () => {
  it("is true only for the exact placeholder an erase writes", () => {
    expect(isDeletedUserEmail(deletedUserEmail(42))).toBe(true);
    for (const email of [
      "pat@example.com",
      "deleted-42@deleted.invalid.example.com",
      "xdeleted-42@deleted.invalid",
      "deleted-@deleted.invalid",
      "deleted-4a@deleted.invalid",
      "DELETED-42@DELETED.INVALID",
    ]) expect(isDeletedUserEmail(email), email).toBe(false);
  });
});
