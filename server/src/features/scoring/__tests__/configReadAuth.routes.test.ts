import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextFunction } from "express";

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    league: { findUnique: vi.fn() },
    leagueMembership: { findUnique: vi.fn() },
    scoringSettings: { findUnique: vi.fn() },
    rosterConfig: { findUnique: vi.fn() },
  },
}));
// Stub only sign-in; the league-member check runs for real.
vi.mock("../../../middleware/auth.js", async (importActual) => {
  const actual = await importActual<typeof import("../../../middleware/auth.js")>();
  return {
    ...actual,
    requireAuth: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  };
});
vi.mock("../../../lib/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { clearMembershipCache } from "../../../middleware/auth.js";
import { scoringRouter } from "../index.js";

const m = prisma as any;
let currentUser = { id: 99, isAdmin: false };

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: NextFunction) => { req.user = currentUser; next(); });
app.use("/api/leagues", scoringRouter);

beforeEach(() => {
  vi.clearAllMocks();
  clearMembershipCache();
  currentUser = { id: 99, isAdmin: false };
  m.league.findUnique.mockResolvedValue({ id: 20, sport: "MLB" });
  m.scoringSettings.findUnique.mockResolvedValue(null);
  m.rosterConfig.findUnique.mockResolvedValue(null);
});

describe.each(["scoring-settings", "roster-config"])("GET /api/leagues/:id/%s — league members only", (path) => {
  it("403s a signed-in user who is not in the league, before reading the league", async () => {
    m.leagueMembership.findUnique.mockResolvedValue(null);
    const res = await supertest(app).get(`/api/leagues/20/${path}`);
    expect(res.status).toBe(403);
    expect(m.leagueMembership.findUnique).toHaveBeenCalledWith({
      where: { leagueId_userId: { leagueId: 20, userId: 99 } },
      select: { role: true },
    });
    expect(m.league.findUnique).not.toHaveBeenCalled();
  });

  it("lets an owner in the league read it", async () => {
    m.leagueMembership.findUnique.mockResolvedValue({ role: "OWNER" });
    const res = await supertest(app).get(`/api/leagues/20/${path}`);
    expect(res.status).toBe(200);
    expect(res.body.leagueId).toBe(20);
  });

  it("lets a site admin read it without a membership", async () => {
    currentUser = { id: 1, isAdmin: true };
    const res = await supertest(app).get(`/api/leagues/20/${path}`);
    expect(res.status).toBe(200);
    expect(m.leagueMembership.findUnique).not.toHaveBeenCalled();
  });
});
