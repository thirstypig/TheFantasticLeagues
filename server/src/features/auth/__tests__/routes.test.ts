import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock("../../../lib/supabase.js", () => ({
  supabaseAdmin: {
    auth: {
      getUser: vi.fn(),
      admin: { listUsers: vi.fn(), updateUserById: vi.fn(), createUser: vi.fn(), deleteUser: vi.fn() },
    },
  },
}));

vi.mock("../../../lib/logger.js", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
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
  evictUserCache: vi.fn(),
  requireAuth: vi.fn((_req: any, _res: any, next: any) => next()),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => fn,
}));
vi.mock("../../../middleware/validate.js", () => ({
  validateBody: () => vi.fn((_req: any, _res: any, next: any) => next()),
}));

import {
  handleAuthHealth,
  handleGetMe,
  handleDevLogin,
  handleLogout,
  handleGetAccountDeletion,
  handleDeleteAccount,
  deleteAccountSchema,
} from "../routes.js";
import {
  AccountDeletionBlockedError,
  anonymizeUserWithAudit,
  findDeletionBlock,
  removeRecreatedUser,
} from "../../../lib/userDeletion.js";
import { prisma } from "../../../db/prisma.js";
import { supabaseAdmin } from "../../../lib/supabase.js";
import { logger } from "../../../lib/logger.js";
import { clearUserCache, evictUserCache } from "../../../middleware/auth.js";

const mockPrisma = prisma as any;
const mockSupabase = supabaseAdmin as any;

function mockReq(user?: any): any {
  return { user: user ?? null };
}

function mockRes(): any {
  const res: any = {
    statusCode: 200,
    body: null,
  };
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((data: any) => {
    res.body = data;
    return res;
  });
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── handleAuthHealth ────────────────────────────────────────────────

describe("handleAuthHealth", () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("returns status 'ok' when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set", () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "secret-key";

    const req = mockReq();
    const res = mockRes();

    handleAuthHealth(req, res);

    expect(res.json).toHaveBeenCalledWith({
      status: "ok",
      provider: "supabase",

    });
  });

  it("returns status 'degraded' when SUPABASE_URL is missing", () => {
    delete process.env.SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "secret-key";

    const req = mockReq();
    const res = mockRes();

    handleAuthHealth(req, res);

    expect(res.json).toHaveBeenCalledWith({
      status: "degraded",
      provider: "supabase",

    });
  });

  it("returns status 'degraded' when SUPABASE_SERVICE_ROLE_KEY is missing", () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const req = mockReq();
    const res = mockRes();

    handleAuthHealth(req, res);

    expect(res.json).toHaveBeenCalledWith({
      status: "degraded",
      provider: "supabase",

    });
  });
});

// ─── handleGetMe ─────────────────────────────────────────────────────

describe("handleGetMe", () => {
  it("returns { user: null } when no session user", async () => {
    const req = mockReq(null);
    const res = mockRes();

    await handleGetMe(req, res);

    expect(res.json).toHaveBeenCalledWith({ user: null });
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("returns { user: null } when session user has no id", async () => {
    const req = mockReq({});
    const res = mockRes();

    await handleGetMe(req, res);

    expect(res.json).toHaveBeenCalledWith({ user: null });
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("returns user with memberships when found in DB", async () => {
    const dbUser = {
      id: 1,
      email: "test@example.com",
      name: "Test User",
      avatarUrl: "https://avatar.example.com/test.jpg",
      isAdmin: false,
      memberships: [
        {
          leagueId: 10,
          role: "OWNER",
          league: { id: 10, name: "Test League", season: 2025 },
        },
      ],
      franchiseMemberships: [
        {
          franchiseId: 1,
          role: "OWNER",
          franchise: { id: 1, name: "Test League" },
        },
      ],
    };
    mockPrisma.user.findUnique.mockResolvedValue(dbUser);

    const req = mockReq({ id: 1 });
    const res = mockRes();

    await handleGetMe(req, res);

    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 1 },
      include: {
        memberships: {
          select: {
            leagueId: true,
            role: true,
            league: { select: { id: true, name: true, season: true } },
          },
        },
        franchiseMemberships: {
          select: {
            franchiseId: true,
            role: true,
            franchise: { select: { id: true, name: true } },
          },
        },
      },
    });

    expect(res.json).toHaveBeenCalledWith({
      user: {
        id: 1,
        email: "test@example.com",
        name: "Test User",
        avatarUrl: "https://avatar.example.com/test.jpg",
        isAdmin: false,
        venmoHandle: undefined,
        zelleHandle: undefined,
        paypalHandle: undefined,
        memberships: [
          {
            leagueId: 10,
            role: "OWNER",
            league: { id: 10, name: "Test League", season: 2025 },
          },
        ],
        franchiseMemberships: [
          {
            franchiseId: 1,
            role: "OWNER",
            franchise: { id: 1, name: "Test League" },
          },
        ],
      },
    });
  });

  it("returns { user: null } when user not found in DB", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const req = mockReq({ id: 999 });
    const res = mockRes();

    await handleGetMe(req, res);

    expect(mockPrisma.user.findUnique).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ user: null });
  });

  it("throws on DB error (caught by asyncHandler)", async () => {
    mockPrisma.user.findUnique.mockRejectedValue(new Error("DB connection failed"));

    const req = mockReq({ id: 1 });
    const res = mockRes();

    await expect(handleGetMe(req, res)).rejects.toThrow("DB connection failed");
  });
});

// ─── handleDevLogin ──────────────────────────────────────────────────

describe("handleDevLogin", () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("returns 500 when DEV_LOGIN_PASSWORD is not set", async () => {
    delete process.env.DEV_LOGIN_PASSWORD;

    const req = mockReq();
    const res = mockRes();

    await handleDevLogin(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.body).toEqual({ error: "DEV_LOGIN_PASSWORD env var is required" });
  });

  it("returns 404 when no admin user exists in DB", async () => {
    process.env.DEV_LOGIN_PASSWORD = "TestPass!456";
    mockPrisma.user.findFirst.mockResolvedValue(null);

    const req = mockReq();
    const res = mockRes();

    await handleDevLogin(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.body).toEqual({ error: "No admin user found in DB" });
  });

  it("updates password for existing Supabase user", async () => {
    process.env.DEV_LOGIN_PASSWORD = "TestPass!456";
    mockPrisma.user.findFirst.mockResolvedValue({ email: "admin@example.com" });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: {
        users: [{ id: "sb-123", email: "admin@example.com" }],
      },
    });
    mockSupabase.auth.admin.updateUserById.mockResolvedValue({});

    const req = mockReq();
    const res = mockRes();

    await handleDevLogin(req, res);

    expect(mockSupabase.auth.admin.updateUserById).toHaveBeenCalledWith("sb-123", {
      password: "TestPass!456",
    });
    expect(mockSupabase.auth.admin.createUser).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      email: "admin@example.com",
      password: "TestPass!456",
    });
  });

  it("creates Supabase user when not found in Supabase", async () => {
    process.env.DEV_LOGIN_PASSWORD = "TestPass!456";
    mockPrisma.user.findFirst.mockResolvedValue({ email: "admin@example.com" });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
    });
    mockSupabase.auth.admin.createUser.mockResolvedValue({});

    const req = mockReq();
    const res = mockRes();

    await handleDevLogin(req, res);

    expect(mockSupabase.auth.admin.createUser).toHaveBeenCalledWith({
      email: "admin@example.com",
      password: "TestPass!456",
      email_confirm: true,
    });
    expect(mockSupabase.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      email: "admin@example.com",
      password: "TestPass!456",
    });
  });

  it("throws on DB error (caught by asyncHandler)", async () => {
    process.env.DEV_LOGIN_PASSWORD = "TestPass!456";
    mockPrisma.user.findFirst.mockRejectedValue(new Error("DB exploded"));

    const req = mockReq();
    const res = mockRes();

    await expect(handleDevLogin(req, res)).rejects.toThrow("DB exploded");
  });
});

// ─── handleLogout ──────────────────────────────────────────────────

describe("handleLogout", () => {
  it("evicts cache when Bearer token is present", () => {
    const req = mockReq();
    req.headers = { authorization: "Bearer test-token-123" };
    const res = mockRes();

    handleLogout(req, res);

    expect(evictUserCache).toHaveBeenCalledWith("test-token-123");
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it("returns success even without auth header", () => {
    const req = mockReq();
    req.headers = {};
    const res = mockRes();

    handleLogout(req, res);

    expect(evictUserCache).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it("handles empty Bearer token gracefully", () => {
    const req = mockReq();
    req.headers = { authorization: "Bearer " };
    const res = mockRes();

    handleLogout(req, res);

    expect(evictUserCache).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });
});

// ─── Account deletion ────────────────────────────────────────────────

describe("handleGetAccountDeletion", () => {
  it("says allowed when nothing blocks, checking the signed-in person", async () => {
    (findDeletionBlock as any).mockResolvedValue(null);
    const res = mockRes();
    await handleGetAccountDeletion(mockReq({ id: 402, isAdmin: false }), res);
    expect(findDeletionBlock).toHaveBeenCalledWith(prisma, { id: 402, isAdmin: false });
    expect(res.body).toEqual({ allowed: true, block: null });
  });

  it("returns the block when there is one", async () => {
    const block = { reason: "open_boards", boards: [{ id: 7, title: "Big Game" }] };
    (findDeletionBlock as any).mockResolvedValue(block);
    const res = mockRes();
    await handleGetAccountDeletion(mockReq({ id: 402, isAdmin: false }), res);
    expect(res.body).toEqual({ allowed: false, block });
  });
});

describe("deleteAccountSchema", () => {
  it("requires confirm: true exactly", () => {
    expect(deleteAccountSchema.safeParse({ confirm: true }).success).toBe(true);
    expect(deleteAccountSchema.safeParse({ confirm: "true" }).success).toBe(false);
    expect(deleteAccountSchema.safeParse({}).success).toBe(false);
  });
});

describe("handleDeleteAccount", () => {
  function deleteReq() {
    return { user: { id: 402, email: "guest@example.com", isAdmin: false }, headers: { authorization: "Bearer tok-1" } } as any;
  }

  it("erases the app account, then the Supabase sign-in, and drops cached sign-ins", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: "sb-uuid" } }, error: null });
    (anonymizeUserWithAudit as any).mockResolvedValue({ logId: 1 });
    mockSupabase.auth.admin.deleteUser.mockResolvedValue({ error: null });

    const res = mockRes();
    await handleDeleteAccount(deleteReq(), res);

    expect(mockSupabase.auth.getUser).toHaveBeenCalledWith("tok-1");
    expect(anonymizeUserWithAudit).toHaveBeenCalledWith(402, { reason: "self_delete" });
    expect(mockSupabase.auth.admin.deleteUser).toHaveBeenCalledWith("sb-uuid");
    // App data first: a Supabase failure must never leave the data behind.
    expect((anonymizeUserWithAudit as any).mock.invocationCallOrder[0]).toBeLessThan(
      mockSupabase.auth.admin.deleteUser.mock.invocationCallOrder[0],
    );
    expect(clearUserCache).toHaveBeenCalledTimes(2);
    // A re-created account is removed only after the sign-in is gone.
    expect(removeRecreatedUser).toHaveBeenCalledWith("guest@example.com");
    expect(mockSupabase.auth.admin.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(
      (removeRecreatedUser as any).mock.invocationCallOrder[0],
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ deleted: true });
  });

  it("still succeeds, and logs, when removing a re-created account fails", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: "sb-uuid" } }, error: null });
    (anonymizeUserWithAudit as any).mockResolvedValue({ logId: 1 });
    mockSupabase.auth.admin.deleteUser.mockResolvedValue({ error: null });
    (removeRecreatedUser as any).mockRejectedValue(new Error("restrict"));

    const res = mockRes();
    await handleDeleteAccount(deleteReq(), res);

    expect(res.body).toEqual({ deleted: true });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 402 }),
      expect.stringContaining("re-created account"),
    );
  });

  it("answers 409 with the reason when blocked, and leaves the sign-in alone", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: "sb-uuid" } }, error: null });
    const block = { reason: "league" };
    (anonymizeUserWithAudit as any).mockRejectedValue(new (AccountDeletionBlockedError as any)(block));

    const res = mockRes();
    await handleDeleteAccount(deleteReq(), res);

    expect(res.statusCode).toBe(409);
    expect(res.body.block).toEqual(block);
    expect(mockSupabase.auth.admin.deleteUser).not.toHaveBeenCalled();
    expect(clearUserCache).not.toHaveBeenCalled();
  });

  it("answers 401 and erases nothing when the sign-in can't be read", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: "expired" } });
    const res = mockRes();
    await handleDeleteAccount(deleteReq(), res);
    expect(res.statusCode).toBe(401);
    expect(anonymizeUserWithAudit).not.toHaveBeenCalled();
  });

  it("still reports success but logs an error when the Supabase delete fails", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: "sb-uuid" } }, error: null });
    (anonymizeUserWithAudit as any).mockResolvedValue({ logId: 1 });
    mockSupabase.auth.admin.deleteUser.mockResolvedValue({ error: { message: "boom" } });

    const res = mockRes();
    await handleDeleteAccount(deleteReq(), res);

    expect(res.body).toEqual({ deleted: true });
    // The sign-in still exists, so a later sign-in is legitimate: leave it.
    expect(removeRecreatedUser).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 402, error: "boom" }),
      expect.stringContaining("Supabase sign-in user was not deleted"),
    );
  });

  it("rethrows unexpected errors", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: "sb-uuid" } }, error: null });
    (anonymizeUserWithAudit as any).mockRejectedValue(new Error("db down"));
    await expect(handleDeleteAccount(deleteReq(), mockRes())).rejects.toThrow("db down");
    expect(mockSupabase.auth.admin.deleteUser).not.toHaveBeenCalled();
  });
});
