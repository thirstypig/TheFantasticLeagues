import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../db/prisma.js", () => ({
  prisma: { user: { findUnique: vi.fn() } },
}));
vi.mock("../../../lib/supabase.js", () => ({
  supabaseAdmin: { auth: { admin: { listUsers: vi.fn(), deleteUser: vi.fn() } } },
}));
vi.mock("../../../lib/logger.js", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../../lib/auditLog.js", () => ({ writeAuditLog: vi.fn() }));
vi.mock("../../../lib/userDeletion.js", () => {
  class AccountDeletionBlockedError extends Error {
    constructor(public block: unknown) {
      super("blocked");
    }
  }
  return {
    AccountDeletionBlockedError,
    anonymizeUserWithAudit: vi.fn(),
    findDeletionBlock: vi.fn(),
    removeRecreatedUser: vi.fn(),
  };
});
vi.mock("../../../middleware/auth.js", () => ({
  clearUserCache: vi.fn(),
  requireAuth: vi.fn((_req: any, _res: any, next: any) => next()),
  requireAdmin: vi.fn((_req: any, _res: any, next: any) => next()),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({ asyncHandler: (fn: Function) => fn }));
vi.mock("../../../middleware/validate.js", () => ({
  validateBody: () => vi.fn((_req: any, _res: any, next: any) => next()),
}));

import {
  adminDeleteUserSchema,
  findSupabaseUserIdByEmail,
  handleAdminDeleteUser,
  handleGetUserDeletion,
} from "../routes/users.js";
import {
  AccountDeletionBlockedError,
  anonymizeUserWithAudit,
  findDeletionBlock,
  removeRecreatedUser,
} from "../../../lib/userDeletion.js";
import { prisma } from "../../../db/prisma.js";
import { supabaseAdmin } from "../../../lib/supabase.js";
import { logger } from "../../../lib/logger.js";
import { writeAuditLog } from "../../../lib/auditLog.js";
import { clearUserCache } from "../../../middleware/auth.js";

const findUser = vi.mocked(prisma.user.findUnique) as any;
const listUsers = vi.mocked(supabaseAdmin.auth.admin.listUsers) as any;
const deleteUser = vi.mocked(supabaseAdmin.auth.admin.deleteUser) as any;

const ADMIN = { id: 1, email: "admin@example.com", isAdmin: true };
const TARGET = { id: 42, email: "pat@example.com", name: "Pat", isAdmin: false };

function req(over: Record<string, unknown> = {}): any {
  return { user: ADMIN, params: { userId: "42" }, body: { confirmEmail: "pat@example.com" }, ...over };
}
function mockRes(): any {
  const res: any = { statusCode: 200, body: null };
  res.status = vi.fn((c: number) => { res.statusCode = c; return res; });
  res.json = vi.fn((b: any) => { res.body = b; return res; });
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  findUser.mockResolvedValue(TARGET);
  listUsers.mockResolvedValue({ data: { users: [{ id: "sb-other", email: "x@example.com" }, { id: "sb-pat", email: "pat@example.com" }] }, error: null });
  deleteUser.mockResolvedValue({ error: null });
  vi.mocked(anonymizeUserWithAudit).mockResolvedValue({} as any);
  vi.mocked(removeRecreatedUser).mockResolvedValue(null);
});

describe("findSupabaseUserIdByEmail", () => {
  it("matches the exact email, like sign-in's own link, and pages until a short page", async () => {
    listUsers
      .mockResolvedValueOnce({ data: { users: Array.from({ length: 1000 }, (_, i) => ({ id: `u${i}`, email: `u${i}@x.com` })) }, error: null })
      .mockResolvedValueOnce({ data: { users: [{ id: "sb-other-case", email: "PAT@example.com" }, { id: "sb-pat", email: "pat@example.com" }] }, error: null });
    expect(await findSupabaseUserIdByEmail("pat@example.com")).toBe("sb-pat");
    expect(listUsers).toHaveBeenNthCalledWith(2, { page: 2, perPage: 1000 });
  });

  it("returns null when nobody matches, and throws on a Supabase error", async () => {
    listUsers.mockResolvedValueOnce({ data: { users: [] }, error: null });
    expect(await findSupabaseUserIdByEmail("nobody@x.com")).toBeNull();
    listUsers.mockResolvedValueOnce({ data: null, error: { message: "down" } });
    await expect(findSupabaseUserIdByEmail("pat@example.com")).rejects.toThrow("down");
  });
});

describe("GET /admin/users/:userId/deletion", () => {
  it("answers with the admin-mode block", async () => {
    const block = { reason: "active_league", leagues: [{ id: 20, name: "OGBA", season: 2026, teams: [] }] };
    vi.mocked(findDeletionBlock).mockResolvedValue(block as any);
    const res = mockRes();
    await handleGetUserDeletion(req(), res);
    expect(findDeletionBlock).toHaveBeenCalledWith(prisma, TARGET, "admin");
    expect(res.body).toEqual({ alreadyDeleted: false, allowed: false, block });
  });

  it("allows when nothing blocks; says so for an already-erased account; 404 and 400 otherwise", async () => {
    vi.mocked(findDeletionBlock).mockResolvedValue(null);
    let res = mockRes();
    await handleGetUserDeletion(req(), res);
    expect(res.body).toEqual({ alreadyDeleted: false, allowed: true, block: null });

    findUser.mockResolvedValueOnce({ ...TARGET, email: "deleted-42@deleted.invalid" });
    res = mockRes();
    await handleGetUserDeletion(req(), res);
    expect(res.body).toMatchObject({ alreadyDeleted: true, allowed: false });

    findUser.mockResolvedValueOnce(null);
    res = mockRes();
    await handleGetUserDeletion(req(), res);
    expect(res.statusCode).toBe(404);

    res = mockRes();
    await handleGetUserDeletion(req({ params: { userId: "abc" } }), res);
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /admin/users/:userId/delete", () => {
  it("schema needs the typed email", () => {
    expect(adminDeleteUserSchema.safeParse({}).success).toBe(false);
    expect(adminDeleteUserSchema.safeParse({ confirmEmail: "pat@example.com" }).success).toBe(true);
  });

  it("looks up the sign-in user, erases in admin mode, then deletes the sign-in user and any re-created account", async () => {
    const res = mockRes();
    await handleAdminDeleteUser(req(), res);
    expect(res.body).toEqual({ deleted: true, signInDeleted: true });
    expect(anonymizeUserWithAudit).toHaveBeenCalledWith(42, { mode: "admin", deletedBy: 1, reason: "admin_delete" });
    expect(deleteUser).toHaveBeenCalledWith("sb-pat");
    expect(removeRecreatedUser).toHaveBeenCalledWith("pat@example.com");
    // Lookup before the erase (the row loses its email), sign-in delete after it.
    const order = (fn: any) => fn.mock.invocationCallOrder[0];
    expect(order(listUsers)).toBeLessThan(order(anonymizeUserWithAudit));
    expect(order(anonymizeUserWithAudit)).toBeLessThan(order(deleteUser));
    expect(order(deleteUser)).toBeLessThan(order(removeRecreatedUser));
    expect(clearUserCache).toHaveBeenCalledTimes(2);
    expect(writeAuditLog).toHaveBeenCalledWith({
      userId: 1, action: "ADMIN_DELETE_USER", resourceType: "User", resourceId: 42, metadata: { signInDeleted: true },
    });
  });

  it("refuses a mistyped email, the admin's own account, an unknown or already-erased account, touching nothing", async () => {
    for (const [r, status] of [
      [req({ body: { confirmEmail: "someone@else.com" } }), 400],
      [req({ params: { userId: "1" } }), 400],
      [req({ params: { userId: "0" } }), 400],
    ] as const) {
      const res = mockRes();
      await handleAdminDeleteUser(r, res);
      expect(res.statusCode).toBe(status);
    }
    findUser.mockResolvedValueOnce(null);
    let res = mockRes();
    await handleAdminDeleteUser(req(), res);
    expect(res.statusCode).toBe(404);
    findUser.mockResolvedValueOnce({ ...TARGET, email: "deleted-42@deleted.invalid" });
    res = mockRes();
    await handleAdminDeleteUser(req({ body: { confirmEmail: "deleted-42@deleted.invalid" } }), res);
    expect(res.statusCode).toBe(409);
    expect(anonymizeUserWithAudit).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("a block answers 409 with the reasons and leaves the sign-in alone", async () => {
    const block = { reason: "active_league", leagues: [] };
    vi.mocked(anonymizeUserWithAudit).mockRejectedValueOnce(new (AccountDeletionBlockedError as any)(block));
    const res = mockRes();
    await handleAdminDeleteUser(req(), res);
    expect(res.statusCode).toBe(409);
    expect(res.body.block).toEqual(block);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("leaves alone a sign-in whose email differs only in case: it links to a different app account", async () => {
    findUser.mockResolvedValueOnce({ ...TARGET, email: "Pat@Example.com" });
    const res = mockRes();
    await handleAdminDeleteUser(req(), res);
    expect(res.body).toEqual({ deleted: true, signInDeleted: false });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("still erases when the sign-in user can't be found or deleted, and says so", async () => {
    listUsers.mockResolvedValueOnce({ data: { users: [] }, error: null });
    let res = mockRes();
    await handleAdminDeleteUser(req(), res);
    expect(res.body).toEqual({ deleted: true, signInDeleted: false });
    expect(deleteUser).not.toHaveBeenCalled();

    deleteUser.mockResolvedValueOnce({ error: { message: "nope" } });
    res = mockRes();
    await handleAdminDeleteUser(req(), res);
    expect(res.body).toEqual({ deleted: true, signInDeleted: false });
    expect(removeRecreatedUser).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  it("an unexpected erase error propagates", async () => {
    vi.mocked(anonymizeUserWithAudit).mockRejectedValueOnce(new Error("db down"));
    await expect(handleAdminDeleteUser(req(), mockRes())).rejects.toThrow("db down");
    expect(deleteUser).not.toHaveBeenCalled();
  });
});
