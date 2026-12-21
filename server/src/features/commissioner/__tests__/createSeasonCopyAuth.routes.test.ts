import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextFunction } from "express";

// ── Mocks ────────────────────────────────────────────────────────

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    team: { findMany: vi.fn() },
    // Stubs for the broader router file's other route handlers.
    league: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    leagueRule: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null), upsert: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() },
    leagueMembership: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), findFirst: vi.fn(), deleteMany: vi.fn(), update: vi.fn() },
    leagueInvite: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    season: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    period: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    roster: { findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    transactionEvent: { create: vi.fn() },
    waiverClaim: { count: vi.fn() },
    trade: { count: vi.fn() },
    franchise: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

const mockAuditLeagueIlPlayers = vi.fn();
const mockPerformBulkIlStash = vi.fn();
const mockCleanupDroppedRosterRows = vi.fn();
vi.mock("../services/bulkOperationsService.js", () => ({
  auditLeagueIlPlayers: (...args: any[]) => mockAuditLeagueIlPlayers(...args),
  performBulkIlStash: (...args: any[]) => mockPerformBulkIlStash(...args),
  cleanupDroppedRosterRows: (...args: any[]) => mockCleanupDroppedRosterRows(...args),
}));

// Pass-through middleware (mirrors ghostIl.test.ts wiring)
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  requireAdmin: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  requireCommissionerOrAdmin: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  requireTeamOwner: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  requireLeagueMember: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  evictMembershipCache: vi.fn(),
}));
vi.mock("../../../middleware/seasonGuard.js", () => ({
  requireSeasonStatus: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock("../../../middleware/validate.js", () => ({
  // Pass through but actually parse via the schema — ensures the routes
  // still reject malformed bodies even with mocked services.
  validateBody: (schema: any) => (req: any, res: any, next: () => void) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    }
    req.body = parsed.data;
    next();
  },
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next),
}));
vi.mock("../../../lib/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../lib/auditLog.js", () => ({ writeAuditLog: vi.fn() }));
vi.mock("../../../lib/utils.js", () => ({
  norm: (s: any) => String(s ?? "").trim(),
  normCode: (s: any) => String(s ?? "").trim().toUpperCase(),
  mustOneOf: (v: any) => v,
}));
vi.mock("../../../lib/ruleLock.js", () => ({
  isRuleLocked: vi.fn(() => false),
  getLockedFields: vi.fn(() => []),
  lockMessage: vi.fn(() => ""),
}));
vi.mock("../../../lib/featureFlags.js", () => ({ enforceRosterRules: vi.fn(() => true) }));
vi.mock("../../../lib/positionInherit.js", () => ({
  isEligibleForSlot: vi.fn(() => true),
}));
vi.mock("../../transactions/services/ilFeeService.js", () => ({
  reconcileIlFeesForPeriod: vi.fn(),
}));
vi.mock("../../../lib/ilSlotGuard.js", () => ({
  listGhostIlPlayersForTeam: vi.fn(),
}));
vi.mock("../../../lib/leagueRuleCache.js", () => ({
  invalidateLeagueRules: vi.fn(),
}));
vi.mock("../../../lib/schemas.js", () => ({ addMemberSchema: { parse: (x: any) => x } }));
vi.mock("multer", () => {
  const multer: any = () => ({ single: () => (_req: unknown, _res: unknown, next: () => void) => next() });
  multer.memoryStorage = () => ({});
  return { default: multer };
});

import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { commissionerRouter } from "../routes.js";
import { CommissionerService } from "../services/CommissionerService.js";

// create-season with copyFromLeagueId must be limited to the source
// league's commissioner (or a site admin), like POST /api.

const m = prisma as any;
let currentUser: { id: number; isAdmin: boolean } = { id: 99, isAdmin: false };

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: NextFunction) => {
  req.user = currentUser;
  next();
});
app.use("/api", commissionerRouter);
app.use((err: any, _req: any, res: any, _next: NextFunction) => {
  res.status(500).json({ error: "Internal Server Error", message: err?.message });
});

const createLeague = vi.spyOn(CommissionerService.prototype, "createLeague");
const copyBody = { name: "Copy", season: 2027, copyFromLeagueId: 20 };

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = { id: 99, isAdmin: false };
  // The caller is commissioner of some league of their own (passes the old check).
  m.leagueMembership.findFirst.mockResolvedValue({ leagueId: 500, userId: 99, role: "COMMISSIONER" });
  createLeague.mockResolvedValue({ id: 777, name: "Copy", season: 2027 } as any);
});

describe("POST /api/commissioner/create-season with copyFromLeagueId", () => {
  it("refuses a commissioner of another league who is not in the source league", async () => {
    m.leagueMembership.findUnique.mockResolvedValue(null);
    const res = await supertest(app).post("/api/commissioner/create-season").send(copyBody);
    expect(res.status).toBe(403);
    expect(m.leagueMembership.findUnique).toHaveBeenCalledWith({
      where: { leagueId_userId: { leagueId: 20, userId: 99 } },
      select: { role: true },
    });
    expect(createLeague).not.toHaveBeenCalled();
  });

  it("refuses an owner (not commissioner) of the source league", async () => {
    m.leagueMembership.findUnique.mockResolvedValue({ role: "OWNER" });
    const res = await supertest(app).post("/api/commissioner/create-season").send(copyBody);
    expect(res.status).toBe(403);
    expect(createLeague).not.toHaveBeenCalled();
  });

  it("allows the source league's commissioner", async () => {
    m.leagueMembership.findUnique.mockResolvedValue({ role: "COMMISSIONER" });
    const res = await supertest(app).post("/api/commissioner/create-season").send(copyBody);
    expect(res.status).toBe(200);
    expect(createLeague).toHaveBeenCalledWith(expect.objectContaining({ copyFromLeagueId: 20, creatorUserId: 99 }));
  });

  it("allows a site admin without a source-league membership", async () => {
    currentUser = { id: 1, isAdmin: true };
    const res = await supertest(app).post("/api/commissioner/create-season").send(copyBody);
    expect(res.status).toBe(200);
    expect(m.leagueMembership.findUnique).not.toHaveBeenCalled();
    expect(createLeague).toHaveBeenCalled();
  });

  it("still lets a commissioner create a season without copying", async () => {
    const res = await supertest(app).post("/api/commissioner/create-season").send({ name: "Fresh", season: 2027 });
    expect(res.status).toBe(200);
    expect(m.leagueMembership.findUnique).not.toHaveBeenCalled();
    expect(createLeague).toHaveBeenCalled();
  });
});
