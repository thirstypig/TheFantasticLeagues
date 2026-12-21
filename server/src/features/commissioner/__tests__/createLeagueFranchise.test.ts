import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    franchise: { findUnique: vi.fn(), create: vi.fn() },
    franchiseMembership: { findFirst: vi.fn(), upsert: vi.fn() },
    league: { findUnique: vi.fn(), create: vi.fn() },
    leagueMembership: { upsert: vi.fn() },
    season: { create: vi.fn() },
    leagueRule: { createMany: vi.fn() },
  },
}));

vi.mock("../../../db/prisma.js", () => ({ prisma: mockPrisma }));
vi.mock("../../../lib/logger.js", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("../../../lib/auditLog.js", () => ({ writeAuditLog: vi.fn() }));
vi.mock("../../../lib/leagueRuleCache.js", () => ({ invalidateLeagueRules: vi.fn() }));

import { CommissionerService } from "../services/CommissionerService.js";

const service = new CommissionerService();
const input = { name: "OGBA", season: 2027, draftMode: "AUCTION" as const, isPublic: false, creatorUserId: 42 };

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.franchise.findUnique.mockResolvedValue({ id: 1, name: "OGBA" });
  mockPrisma.franchise.create.mockImplementation(async ({ data }: any) => ({ id: 900, ...data }));
  mockPrisma.league.create.mockImplementation(async ({ data }: any) => ({ id: 500, ...data }));
});

describe("createLeague — reusing a franchise with the same name", () => {
  it("only reuses it when the creator is that franchise's commissioner", async () => {
    mockPrisma.franchiseMembership.findFirst.mockResolvedValue({ role: "COMMISSIONER" });
    const league = await service.createLeague(input);
    expect(mockPrisma.franchiseMembership.findFirst).toHaveBeenCalledWith({
      where: { franchiseId: 1, userId: 42, role: "COMMISSIONER" },
    });
    expect(league.franchiseId).toBe(1);
    expect(mockPrisma.franchise.create).not.toHaveBeenCalled();
  });

  it("gives a non-commissioner member (e.g. an owner) a new franchise instead", async () => {
    // The role filter means an OWNER's membership row is not found.
    mockPrisma.franchiseMembership.findFirst.mockResolvedValue(null);
    const league = await service.createLeague(input);
    expect(league.franchiseId).toBe(900);
    expect(mockPrisma.franchise.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: expect.stringMatching(/^OGBA \(/) }),
    });
    expect(mockPrisma.franchiseMembership.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { franchiseId_userId: { franchiseId: 900, userId: 42 } } }),
    );
  });
});
