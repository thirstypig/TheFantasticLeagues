import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextFunction } from "express";

vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    userProfile: { findUnique: vi.fn(), upsert: vi.fn() },
    leagueMembership: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));
// requireAuth behaves like the real one for this test: no user → 401.
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: vi.fn((req: any, res: any, next: () => void) =>
    req.user ? next() : res.status(401).json({ error: "Not authenticated" })),
}));
vi.mock("../../../middleware/asyncHandler.js", () => ({
  asyncHandler: (fn: Function) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next),
}));

import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { profilesRouter } from "../routes.js";

const m = prisma as any;
let currentUser: { id: number; isAdmin: boolean } | undefined;

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: NextFunction) => { req.user = currentUser; next(); });
app.use("/api", profilesRouter);

const HISTORY = [{ role: "COMMISSIONER", league: { id: 20, name: "L", season: 2026, sport: "baseball" } }];

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = { id: 99, isAdmin: false };
  m.user.findUnique.mockResolvedValue({ id: 5, name: "Owner", avatarUrl: null });
  m.userProfile.findUnique.mockResolvedValue(null);
  m.leagueMembership.findMany.mockResolvedValue(HISTORY);
});

describe("GET /api/profiles/:userId", () => {
  it("401s a signed-out caller", async () => {
    currentUser = undefined;
    const res = await supertest(app).get("/api/profiles/5");
    expect(res.status).toBe(401);
    expect(m.user.findUnique).not.toHaveBeenCalled();
  });

  it("hides league history from a signed-in user who shares no league", async () => {
    m.leagueMembership.findFirst.mockResolvedValue(null);
    const res = await supertest(app).get("/api/profiles/5");
    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe("Owner");
    expect(res.body.leagueHistory).toEqual([]);
    expect(m.leagueMembership.findMany).not.toHaveBeenCalled();
  });

  it("shows league history to someone who shares a league", async () => {
    m.leagueMembership.findFirst.mockResolvedValue({ id: 1 });
    const res = await supertest(app).get("/api/profiles/5");
    expect(res.body.leagueHistory).toHaveLength(1);
    expect(res.body.leagueHistory[0].role).toBe("COMMISSIONER");
  });

  it("shows league history to the person themselves and to an admin", async () => {
    m.leagueMembership.findFirst.mockResolvedValue(null);
    currentUser = { id: 5, isAdmin: false };
    expect((await supertest(app).get("/api/profiles/5")).body.leagueHistory).toHaveLength(1);
    currentUser = { id: 1, isAdmin: true };
    expect((await supertest(app).get("/api/profiles/5")).body.leagueHistory).toHaveLength(1);
  });
});
