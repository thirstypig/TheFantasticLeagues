import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextFunction } from "express";

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    league: { findUnique: vi.fn() },
    leagueMembership: { findUnique: vi.fn() },
    matchup: { findMany: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  requireCommissionerOrAdmin: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  requireLeagueMember: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next),
}));
vi.mock("../../../lib/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../services/matchupScoring.js", () => ({
  scoreH2HCategories: vi.fn().mockResolvedValue({ winner: "A" }),
  scoreH2HPoints: vi.fn().mockResolvedValue({ winner: "A" }),
}));

import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { matchupsRouter } from "../routes.js";

const m = prisma as any;
let currentUser = { id: 99, isAdmin: false };

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: NextFunction) => { req.user = currentUser; next(); });
app.use("/api/matchups", matchupsRouter);

const body = { leagueId: 20, week: 1, periodId: 3 };

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = { id: 99, isAdmin: false };
  m.league.findUnique.mockResolvedValue({ scoringFormat: "H2H_CATEGORIES", pointsConfig: null });
  m.matchup.findMany.mockResolvedValue([{ id: 1, teamAId: 1, teamBId: 2, periodId: 3 }]);
});

describe("POST /api/matchups/score — commissioner or admin only", () => {
  it("403s a user who is not in the league, and writes nothing", async () => {
    m.leagueMembership.findUnique.mockResolvedValue(null);
    const res = await supertest(app).post("/api/matchups/score").send(body);
    expect(res.status).toBe(403);
    expect(m.leagueMembership.findUnique).toHaveBeenCalledWith({
      where: { leagueId_userId: { leagueId: 20, userId: 99 } },
      select: { role: true },
    });
    expect(m.matchup.update).not.toHaveBeenCalled();
  });

  it("403s an owner (not commissioner) of the league", async () => {
    m.leagueMembership.findUnique.mockResolvedValue({ role: "OWNER" });
    const res = await supertest(app).post("/api/matchups/score").send(body);
    expect(res.status).toBe(403);
    expect(m.matchup.update).not.toHaveBeenCalled();
  });

  it("lets the league's commissioner score the week", async () => {
    m.leagueMembership.findUnique.mockResolvedValue({ role: "COMMISSIONER" });
    const res = await supertest(app).post("/api/matchups/score").send(body);
    expect(res.status).toBe(200);
    expect(m.matchup.update).toHaveBeenCalledTimes(1);
  });

  it("lets a site admin score without a membership", async () => {
    currentUser = { id: 1, isAdmin: true };
    const res = await supertest(app).post("/api/matchups/score").send(body);
    expect(res.status).toBe(200);
    expect(m.leagueMembership.findUnique).not.toHaveBeenCalled();
  });
});
