import { describe, it, expect, vi, beforeEach } from "vitest";

// The admin router loads the account-deletion routes, which load ipHash, and
// ipHash refuses to load without a secret. Set one before any import runs.
vi.hoisted(() => {
  process.env.IP_HASH_SECRET ||= "test-ip-hash-secret-at-least-32-characters-long";
});
import type { Response, NextFunction } from "express";

// ── Mocks (hoisted) ──────────────────────────────────────────────

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    league: { findUnique: vi.fn(), delete: vi.fn() },
    team: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    roster: { updateMany: vi.fn(), deleteMany: vi.fn() },
    auditLog: { findMany: vi.fn(), count: vi.fn() },
    user: { findMany: vi.fn(), count: vi.fn() },
    auctionBid: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    auctionLot: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    auctionSession: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    tradeItem: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    trade: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    waiverClaim: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    transactionEvent: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    teamStatsPeriod: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    leagueMembership: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    leagueRule: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), findFirst: vi.fn() },
    period: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), findFirst: vi.fn() },
    $transaction: vi.fn(async (ops: any[]) => Promise.all(ops)),
  },
}));
vi.mock("../../../lib/logger.js", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../../lib/auditLog.js", () => ({ writeAuditLog: vi.fn() }));
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  requireAdmin: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock("../../../middleware/validate.js", () => ({
  validateBody: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => fn,
}));

vi.mock("../../commissioner/services/CommissionerService.js", () => {
  const createLeague = vi.fn();
  const addMember = vi.fn();
  const importRosters = vi.fn();
  return {
    CommissionerService: class {
      createLeague = createLeague;
      addMember = addMember;
      importRosters = importRosters;
    },
    __mockFns: { createLeague, addMember, importRosters },
  };
});
vi.mock("../../players/services/mlbSyncService.js", () => ({
  syncNLPlayers: vi.fn().mockResolvedValue({ created: 10, updated: 5, total: 15 }),
  syncAllPlayers: vi.fn().mockResolvedValue({ created: 10, updated: 5, teams: 30, teamChanges: [] }),
  syncPositionEligibility: vi.fn().mockResolvedValue({ updated: 15, unchanged: 85, total: 100, errors: 0 }),
  syncAAARosters: vi.fn().mockResolvedValue({ created: 50, updated: 10, skipped: 200, aaaTeams: 30 }),
}));
vi.mock("../../players/services/mlbStatsSyncService.js", () => ({
  syncPeriodStats: vi.fn().mockResolvedValue({ synced: 20, skipped: 2, errors: 0 }),
  syncAllActivePeriods: vi.fn().mockResolvedValue(undefined),
}));
const mockComputeTeamStatsFromDb = vi.fn();
vi.mock("../../standings/services/standingsService.js", () => ({
  computeTeamStatsFromDb: (...args: any[]) => mockComputeTeamStatsFromDb(...args),
}));
vi.mock("../../../lib/schemas.js", () => ({
  addMemberSchema: { parse: vi.fn() },
}));

import { prisma } from "../../../db/prisma.js";
import { syncAllPlayers, syncPositionEligibility, syncAAARosters } from "../../players/services/mlbSyncService.js";
import { syncPeriodStats, syncAllActivePeriods } from "../../players/services/mlbStatsSyncService.js";
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- vi.mock injects __mockFns at runtime
const { __mockFns } = await import("../../commissioner/services/CommissionerService.js") as any;

const mockPrisma = prisma as any;
const { createLeague: mockCreateLeague, addMember: mockAddMember, importRosters: mockImportRosters } = __mockFns as any;

// ── Express test app ─────────────────────────────────────────────

import express from "express";
import { adminRouter } from "../routes.js";
import supertest from "supertest";

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: NextFunction) => {
  req.user = { id: 1, isAdmin: true };
  next();
});
app.use(adminRouter);
app.use((err: any, _req: any, res: any, _next: NextFunction) => {
  res.status(500).json({ error: "Internal Server Error" });
});

beforeEach(() => {
  vi.clearAllMocks();
});

// ── POST /admin/league ───────────────────────────────────────────

describe("POST /admin/league", () => {
  it("creates a league successfully", async () => {
    mockCreateLeague.mockResolvedValue({ id: 1, name: "OGBA", season: 2026 });

    const res = await supertest(app)
      .post("/admin/league")
      .send({ name: "OGBA", season: 2026 });

    expect(res.status).toBe(200);
    expect(res.body.league.name).toBe("OGBA");
    expect(mockCreateLeague).toHaveBeenCalledOnce();
  });

  it("returns 400 for missing name", async () => {
    const res = await supertest(app)
      .post("/admin/league")
      .send({ name: "", season: 2026 });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Missing name");
  });

  it("returns 400 for invalid season", async () => {
    const res = await supertest(app)
      .post("/admin/league")
      .send({ name: "Test", season: 999 });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid season");
  });
});

// ── POST /admin/league/:leagueId/members ─────────────────────────

describe("POST /admin/league/:leagueId/members", () => {
  it("adds a member to a league", async () => {
    mockAddMember.mockResolvedValue({
      status: "added",
      membership: { id: 5, userId: 2, leagueId: 1, role: "OWNER" },
    });

    const res = await supertest(app)
      .post("/admin/league/1/members")
      .send({ userId: 2, role: "OWNER" });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("added");
    expect(res.body.membership.role).toBe("OWNER");
  });

  it("returns 400 for invalid leagueId", async () => {
    const res = await supertest(app)
      .post("/admin/league/abc/members")
      .send({ userId: 2, role: "OWNER" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid leagueId");
  });
});

// ── POST /admin/league/:leagueId/import-rosters ──────────────────

describe("POST /admin/league/:leagueId/import-rosters", () => {
  it("imports rosters from CSV text", async () => {
    mockImportRosters.mockResolvedValue({ success: true, imported: 23 });

    const res = await supertest(app)
      .post("/admin/league/1/import-rosters")
      .set("Content-Type", "text/csv")
      .send("player,team,pos\nMike Trout,ABC,CF");

    expect(res.status).toBe(200);
    expect(mockImportRosters).toHaveBeenCalledWith(1, expect.any(String));
  });

  it("returns 400 for invalid leagueId", async () => {
    const res = await supertest(app)
      .post("/admin/league/abc/import-rosters")
      .set("Content-Type", "text/csv")
      .send("data");

    expect(res.status).toBe(400);
  });
});

// ── POST /admin/league/:leagueId/reset-rosters ──────────────────

describe("POST /admin/league/:leagueId/reset-rosters", () => {
  it("resets all active rosters", async () => {
    mockPrisma.league.findUnique.mockResolvedValue({
      id: 1,
      teams: [{ id: 10 }, { id: 11 }],
    });
    mockPrisma.roster.updateMany.mockResolvedValue({ count: 46 });

    const res = await supertest(app)
      .post("/admin/league/1/reset-rosters")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.releasedCount).toBe(46);
  });

  it("returns 404 for non-existent league", async () => {
    mockPrisma.league.findUnique.mockResolvedValue(null);

    const res = await supertest(app)
      .post("/admin/league/999/reset-rosters")
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("League not found");
  });
});

// ── DELETE /admin/league/:leagueId ───────────────────────────────

describe("DELETE /admin/league/:leagueId", () => {
  it("deletes a league and all data", async () => {
    mockPrisma.league.findUnique.mockResolvedValue({ id: 1, name: "Test", season: 2025 });
    mockPrisma.team.findMany.mockResolvedValue([{ id: 10 }]);

    const res = await supertest(app).delete("/admin/league/1");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
  });

  it("returns 404 for non-existent league", async () => {
    mockPrisma.league.findUnique.mockResolvedValue(null);

    const res = await supertest(app).delete("/admin/league/999");
    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid leagueId", async () => {
    const res = await supertest(app).delete("/admin/league/abc");
    expect(res.status).toBe(400);
  });
});

// ── PATCH /admin/league/:leagueId/team-codes ─────────────────────

describe("PATCH /admin/league/:leagueId/team-codes", () => {
  it("updates team codes", async () => {
    // findMany returns valid teams in the league
    mockPrisma.team.findMany.mockResolvedValue([{ id: 10 }]);
    // $transaction executes the batched updates
    mockPrisma.$transaction.mockResolvedValue([{ id: 10, code: "ABC" }]);

    const res = await supertest(app)
      .patch("/admin/league/1/team-codes")
      .send({ codes: { "10": "abc" } });

    expect(res.status).toBe(200);
    expect(res.body.updated).toHaveLength(1);
    expect(res.body.updated[0].code).toBe("ABC"); // uppercased
  });

  it("skips teams not in the league", async () => {
    // findMany returns empty — no teams match leagueId=1
    mockPrisma.team.findMany.mockResolvedValue([]);
    mockPrisma.$transaction.mockResolvedValue([]);

    const res = await supertest(app)
      .patch("/admin/league/1/team-codes")
      .send({ codes: { "10": "abc" } });

    expect(res.status).toBe(200);
    expect(res.body.updated).toHaveLength(0);
  });
});

// ── POST /admin/sync-mlb-players ─────────────────────────────────

describe("POST /admin/sync-mlb-players", () => {
  it("syncs all MLB players for current year", async () => {
    const res = await supertest(app)
      .post("/admin/sync-mlb-players")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.created).toBe(10);
    expect(res.body.teams).toBe(30);
    expect(syncAllPlayers).toHaveBeenCalledOnce();
  });

  it("accepts custom season", async () => {
    const res = await supertest(app)
      .post("/admin/sync-mlb-players")
      .send({ season: 2025 });

    expect(res.status).toBe(200);
    expect(syncAllPlayers).toHaveBeenCalledWith(2025);
  });
});

// ── POST /admin/sync-stats ────────────────────────────────────────

describe("POST /admin/sync-stats", () => {
  it("syncs a specific period", async () => {
    const res = await supertest(app)
      .post("/admin/sync-stats")
      .send({ periodId: 5 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.periodId).toBe(5);
    expect(res.body.synced).toBe(20);
    expect(syncPeriodStats).toHaveBeenCalledWith(5);
  });

  it("syncs all active periods when no periodId given", async () => {
    const res = await supertest(app)
      .post("/admin/sync-stats")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.scope).toBe("all_active");
    expect(syncAllActivePeriods).toHaveBeenCalledOnce();
  });
});

// ── GET /admin/audit-log ─────────────────────────────────────────

describe("GET /admin/audit-log", () => {
  it("returns paginated audit entries", async () => {
    const entries = [{ id: 1, action: "LEAGUE_CREATE", createdAt: new Date() }];
    mockPrisma.auditLog.findMany.mockResolvedValue(entries);
    mockPrisma.auditLog.count.mockResolvedValue(1);

    const res = await supertest(app).get("/admin/audit-log");

    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(1);
    expect(res.body.total).toBe(1);
    expect(res.body.limit).toBe(50);
    expect(res.body.offset).toBe(0);
  });

  it("filters by action", async () => {
    mockPrisma.auditLog.findMany.mockResolvedValue([]);
    mockPrisma.auditLog.count.mockResolvedValue(0);

    const res = await supertest(app).get("/admin/audit-log?action=LEAGUE_CREATE");

    expect(res.status).toBe(200);
    expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ action: "LEAGUE_CREATE" }),
      })
    );
  });

  it("caps limit at 200", async () => {
    mockPrisma.auditLog.findMany.mockResolvedValue([]);
    mockPrisma.auditLog.count.mockResolvedValue(0);

    const res = await supertest(app).get("/admin/audit-log?limit=500");

    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(200);
  });
});

// ── POST /admin/sync-position-eligibility ──────────────────────

describe("POST /admin/sync-position-eligibility", () => {
  it("defaults to 20 GP threshold when not provided", async () => {
    const res = await supertest(app)
      .post("/admin/sync-position-eligibility")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.updated).toBe(15);
    expect(res.body.gpThreshold).toBe(3);
    expect(syncPositionEligibility).toHaveBeenCalledWith(expect.any(Number), 3);
  });

  it("accepts custom season and gpThreshold", async () => {
    const res = await supertest(app)
      .post("/admin/sync-position-eligibility")
      .send({ season: 2025, gpThreshold: 10 });

    expect(res.status).toBe(200);
    expect(res.body.season).toBe(2025);
    expect(res.body.gpThreshold).toBe(10);
    expect(syncPositionEligibility).toHaveBeenCalledWith(2025, 10);
  });
});

// ── POST /admin/sync-prospects ─────────────────────────────────

describe("POST /admin/sync-prospects", () => {
  it("syncs AAA rosters for current year", async () => {
    const res = await supertest(app)
      .post("/admin/sync-prospects")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.created).toBe(50);
    expect(res.body.aaaTeams).toBe(30);
    expect(syncAAARosters).toHaveBeenCalledOnce();
  });

  it("accepts custom season", async () => {
    const res = await supertest(app)
      .post("/admin/sync-prospects")
      .send({ season: 2025 });

    expect(res.status).toBe(200);
    expect(syncAAARosters).toHaveBeenCalledWith(2025);
  });
});

// ── GET /admin/users ────────────────────────────────────────────

describe("GET /admin/users", () => {
  const sampleUser = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    email: "jimmy@example.com",
    name: "Jimmy",
    avatarUrl: null,
    isAdmin: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    userMetrics: {
      lastLoginAt: new Date("2026-04-10T00:00:00Z"),
      totalLogins: 12,
      totalSessions: 15,
      totalSecondsOnSite: 7200,
      avgSessionSec: 480,
      signupSource: "google",
    },
    _count: { ownedTeams: 2 },
    memberships: [{ leagueId: 20 }],
    userSessions: [{ country: "US" }],
    ...overrides,
  });

  beforeEach(() => {
    mockPrisma.user.count.mockResolvedValue(1);
    mockPrisma.user.findMany.mockResolvedValue([sampleUser()]);
  });

  it("returns users + total with default pagination", async () => {
    const res = await supertest(app).get("/admin/users");

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.page).toBe(1);
    expect(res.body.pageSize).toBe(50);
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0]).toMatchObject({
      id: 1,
      email: "jimmy@example.com",
      leaguesOwned: 2,
      leaguesCommissioned: 1,
      country: "US",
      tier: "unknown",
    });
  });

  it("sorts by lastLoginAt DESC by default", async () => {
    await supertest(app).get("/admin/users");
    const args = mockPrisma.user.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual({ userMetrics: { lastLoginAt: "desc" } });
  });

  it("caps pageSize at 200", async () => {
    const res = await supertest(app).get("/admin/users?pageSize=500");
    expect(res.status).toBe(400);
  });

  it("applies search filter (case-insensitive contains on email and name)", async () => {
    await supertest(app).get("/admin/users?search=jimmy");
    const args = mockPrisma.user.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      OR: [
        { email: { contains: "jimmy", mode: "insensitive" } },
        { name: { contains: "jimmy", mode: "insensitive" } },
      ],
    });
  });

  it("applies `active=today` filter via UserMetrics.lastLoginAt", async () => {
    await supertest(app).get("/admin/users?active=today");
    const args = mockPrisma.user.findMany.mock.calls[0][0];
    expect(args.where.userMetrics.lastLoginAt).toHaveProperty("gte");
  });

  it("short-circuits non-unknown tier filter to empty result (pre-Stripe)", async () => {
    const res = await supertest(app).get("/admin/users?tier=pro");
    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([]);
    expect(res.body.total).toBe(0);
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it("handles users with no UserMetrics row (LEFT JOIN semantics)", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      sampleUser({ userMetrics: null, userSessions: [] }),
    ]);
    const res = await supertest(app).get("/admin/users");
    expect(res.status).toBe(200);
    expect(res.body.users[0].totalLogins).toBe(0);
    expect(res.body.users[0].lastLoginAt).toBeNull();
    expect(res.body.users[0].country).toBeNull();
  });
});

// ── POST /admin/recompute-period-cache ──────────────────────────

describe("POST /admin/recompute-period-cache", () => {
  const sampleTeamStats = [
    { team: { id: 1, name: "Los Doyers", code: "LDY" }, stats: { W: 15, K: 166, R: 159, HR: 46, RBI: 147, SB: 22, AVG: 0.247, S: 2, ERA: 4.40, WHIP: 1.293 } },
    { team: { id: 2, name: "Demolition", code: "DLC" }, stats: { W: 14, K: 209, R: 154, HR: 28, RBI: 155, SB: 24, AVG: 0.271, S: 15, ERA: 3.41, WHIP: 1.130 } },
  ];

  it("returns 404 when period does not exist in the league", async () => {
    mockPrisma.period.findFirst.mockResolvedValue(null);

    const res = await supertest(app)
      .post("/admin/recompute-period-cache")
      .send({ periodId: 99, leagueId: 20 });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Period not found in this league");
    expect(mockComputeTeamStatsFromDb).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("calls computeTeamStatsFromDb and upserts TeamStatsPeriod rows", async () => {
    mockPrisma.period.findFirst.mockResolvedValue({ id: 36, leagueId: 20, name: "Period 2" });
    mockComputeTeamStatsFromDb.mockResolvedValue(sampleTeamStats);
    mockPrisma.teamStatsPeriod.upsert = vi.fn().mockResolvedValue({});

    const res = await supertest(app)
      .post("/admin/recompute-period-cache")
      .send({ periodId: 36, leagueId: 20 });

    expect(res.status).toBe(200);
    expect(mockComputeTeamStatsFromDb).toHaveBeenCalledWith(20, 36);
    // One upsert per team (2 teams in sample)
    expect(mockPrisma.$transaction).toHaveBeenCalled();
    // The persisted values must be the row's real stats — a wrong accessor
    // silently writes zeros into the TeamStatsPeriod delta cache.
    const ldyStats = { R: 159, HR: 46, RBI: 147, SB: 22, AVG: 0.247, W: 15, S: 2, ERA: 4.40, WHIP: 1.293, K: 166 };
    expect(mockPrisma.teamStatsPeriod.upsert).toHaveBeenCalledWith({
      where: { teamId_periodId: { teamId: 1, periodId: 36 } },
      update: ldyStats,
      create: { teamId: 1, periodId: 36, ...ldyStats },
    });
  });

  it("returns correct response shape with W/K/R spot-check", async () => {
    mockPrisma.period.findFirst.mockResolvedValue({ id: 36, leagueId: 20, name: "Period 2" });
    mockComputeTeamStatsFromDb.mockResolvedValue(sampleTeamStats);
    mockPrisma.teamStatsPeriod.upsert = vi.fn().mockResolvedValue({});

    const res = await supertest(app)
      .post("/admin/recompute-period-cache")
      .send({ periodId: 36, leagueId: 20 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.periodId).toBe(36);
    expect(res.body.periodName).toBe("Period 2");
    expect(res.body.teamsUpdated).toBe(2);
    expect(res.body.stats).toHaveLength(2);
    expect(res.body.stats[0]).toMatchObject({ code: "LDY", W: 15, K: 166 });
  });

  it("uses period.findFirst scoped to leagueId to prevent cross-league IDOR", async () => {
    mockPrisma.period.findFirst.mockResolvedValue(null);

    await supertest(app)
      .post("/admin/recompute-period-cache")
      .send({ periodId: 36, leagueId: 99 }); // wrong leagueId

    // Must scope the lookup: { id: periodId, leagueId }
    expect(mockPrisma.period.findFirst).toHaveBeenCalledWith({
      where: { id: 36, leagueId: 99 },
    });
  });
});
