import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextFunction } from "express";

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    team: { findUnique: vi.fn() },
    leagueMembership: { findUnique: vi.fn() },
  },
}));
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  requireCommissionerOrAdmin: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  requireLeagueMember: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock("../../../middleware/seasonGuard.js", () => ({
  requireSeasonStatus: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next),
}));
vi.mock("../../../lib/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../../lib/auditLog.js", () => ({ writeAuditLog: vi.fn() }));
vi.mock("../services/draftWsService.js", () => ({ broadcastDraftState: vi.fn(), broadcastPick: vi.fn() }));
vi.mock("../services/draftPersistence.js", () => ({
  saveState: vi.fn(),
  clearState: vi.fn(),
  deserializeState: vi.fn(),
  // A paused draft, so enabling auto-pick never schedules a pick timer.
  loadState: vi.fn(async () => ({ status: "paused", autoPickTeams: new Set<number>(), pickOrder: [], currentPickIndex: 0, picks: [] })),
}));

import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { saveState } from "../services/draftPersistence.js";
import { draftRouter } from "../routes.js";

const m = prisma as any;
let currentUser = { id: 99, isAdmin: false };

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: NextFunction) => { req.user = currentUser; next(); });
app.use("/api/draft", draftRouter);

// Each test uses its own leagueId: the router caches draft state per league.
let nextLeague = 100;
const send = (leagueId: number) =>
  supertest(app).post("/api/draft/auto-pick").send({ leagueId, teamId: 7, enabled: true });

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = { id: 99, isAdmin: false };
});

describe("POST /api/draft/auto-pick — team owner, commissioner or admin only", () => {
  it("403s a user who neither owns the team nor runs the league, and saves nothing", async () => {
    const leagueId = nextLeague++;
    m.team.findUnique.mockResolvedValue({ leagueId, ownerUserId: 5, ownerships: [{ userId: 6 }] });
    m.leagueMembership.findUnique.mockResolvedValue(null);
    const res = await send(leagueId);
    expect(res.status).toBe(403);
    expect(saveState).not.toHaveBeenCalled();
  });

  it("404s when the team is not in the named league", async () => {
    const leagueId = nextLeague++;
    m.team.findUnique.mockResolvedValue({ leagueId: leagueId + 1000, ownerUserId: 99, ownerships: [] });
    const res = await send(leagueId);
    expect(res.status).toBe(404);
    expect(saveState).not.toHaveBeenCalled();
  });

  it("lets the team's owner (or co-owner) toggle it", async () => {
    const leagueId = nextLeague++;
    m.team.findUnique.mockResolvedValue({ leagueId, ownerUserId: 5, ownerships: [{ userId: 99 }] });
    const res = await send(leagueId);
    expect(res.status).toBe(200);
    expect(saveState).toHaveBeenCalled();
  });

  it("lets the league's commissioner and a site admin toggle any team", async () => {
    const leagueId = nextLeague++;
    m.team.findUnique.mockResolvedValue({ leagueId, ownerUserId: 5, ownerships: [] });
    m.leagueMembership.findUnique.mockResolvedValue({ role: "COMMISSIONER" });
    expect((await send(leagueId)).status).toBe(200);
    currentUser = { id: 1, isAdmin: true };
    expect((await send(leagueId)).status).toBe(200);
  });
});
