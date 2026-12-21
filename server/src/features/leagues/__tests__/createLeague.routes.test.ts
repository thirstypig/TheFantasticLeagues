import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    leagueMembership: { count: vi.fn(), findUnique: vi.fn() },
    franchise: { findFirst: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: (_q: unknown, _s: unknown, next: () => void) => next(),
  requireCommissionerOrAdmin: () => (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next),
}));
vi.mock("../../../lib/auditLog.js", () => ({ writeAuditLog: vi.fn() }));
vi.mock("../../../lib/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../keeper-prep/services/keeperPrepService.js", () => ({ KeeperPrepService: class {} }));
vi.mock("../../keeper-prep/services/playerValueService.js", () => ({ PlayerValueService: class {} }));
const createLeague = vi.fn();
vi.mock("../../commissioner/services/CommissionerService.js", () => ({
  CommissionerService: class { createLeague = createLeague; },
}));

import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { leaguesRouter } from "../routes.js";

const m = prisma as any;

// Mounted exactly as server/src/index.ts mounts it.
const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: any) => { req.user = { id: 99, isAdmin: false }; next(); });
app.use("/api", leaguesRouter);

const body = { name: "Backyard League", season: 2027 };

beforeEach(() => {
  vi.clearAllMocks();
  m.leagueMembership.count.mockResolvedValue(0);
  m.franchise.findFirst.mockResolvedValue({ id: 3, inviteCode: "ABC" });
  createLeague.mockResolvedValue({ id: 77, name: "Backyard League", season: 2027, franchiseId: 3 });
});

describe("POST /api/leagues — create a league (the address the Create league page calls)", () => {
  it("creates the league and returns it with the invite code", async () => {
    const res = await supertest(app).post("/api/leagues").send(body);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      league: { id: 77, name: "Backyard League", season: 2027, franchiseId: 3 },
      inviteCode: "ABC",
    });
    expect(createLeague).toHaveBeenCalledWith(expect.objectContaining({ name: "Backyard League", creatorUserId: 99 }));
  });

  it("keeps the 5-league cap", async () => {
    m.leagueMembership.count.mockResolvedValue(5);
    const res = await supertest(app).post("/api/leagues").send(body);
    expect(res.status).toBe(429);
    expect(createLeague).not.toHaveBeenCalled();
  });

  it("keeps the copy rule: only the source league's commissioner may copy it", async () => {
    m.leagueMembership.findUnique.mockResolvedValue({ role: "OWNER" });
    const res = await supertest(app).post("/api/leagues").send({ ...body, copyFromLeagueId: 20 });
    expect(res.status).toBe(403);
    expect(createLeague).not.toHaveBeenCalled();
  });

  it("no longer answers at the bare /api address", async () => {
    const res = await supertest(app).post("/api").send(body);
    expect(res.status).toBe(404);
    expect(createLeague).not.toHaveBeenCalled();
  });
});
