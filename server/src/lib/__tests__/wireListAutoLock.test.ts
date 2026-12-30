import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => {
  const mockPrisma: any = {
    $queryRaw: vi.fn(),
    waiverPeriod: { findMany: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
  };
  mockPrisma.$transaction = vi.fn((fn: any) => fn(mockPrisma));
  return { mockPrisma };
});
vi.mock("../../db/prisma.js", () => ({ prisma: mockPrisma }));
vi.mock("../logger.js", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { rearmWireListAutoLock, stopWireListAutoLock } from "../wireListAutoLock.js";

const T0 = new Date("2027-05-01T00:00:00Z");
const HOUR = 3600_000;

/** A one-table stand-in: enough to see when a period is really locked. */
let periods: { id: number; status: string; deadlineAt: Date }[] = [];
const queries = () => mockPrisma.$transaction.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  periods = [];
  mockPrisma.$queryRaw.mockResolvedValue([{ locked: true }]);
  mockPrisma.waiverPeriod.findMany.mockImplementation(async ({ where }: any) =>
    periods.filter((p) => p.status === where.status && p.deadlineAt <= where.deadlineAt.lte));
  mockPrisma.waiverPeriod.updateMany.mockImplementation(async ({ where, data }: any) => {
    const hit = periods.filter((p) => where.id.in.includes(p.id));
    hit.forEach((p) => Object.assign(p, data));
    return { count: hit.length };
  });
  mockPrisma.waiverPeriod.findFirst.mockImplementation(async () =>
    periods.filter((p) => p.status === "PENDING").sort((a, b) => +a.deadlineAt - +b.deadlineAt)[0] ?? null);
});
afterEach(() => {
  stopWireListAutoLock();
  vi.useRealTimers();
});

describe("wire-list auto-lock", () => {
  it("no pending period: one look, then nothing for a month", async () => {
    await rearmWireListAutoLock();
    await vi.advanceTimersByTimeAsync(30 * 24 * HOUR);
    expect(queries()).toBe(1);
  });

  it("locks at the deadline, and asks nothing before it", async () => {
    periods = [{ id: 1, status: "PENDING", deadlineAt: new Date(T0.getTime() + 60 * HOUR) }];
    await rearmWireListAutoLock();
    await vi.advanceTimersByTimeAsync(60 * HOUR - 1000);
    expect(queries()).toBe(1);
    expect(periods[0].status).toBe("PENDING");
    await vi.advanceTimersByTimeAsync(3000);
    expect(periods[0].status).toBe("LOCKED");
    expect(queries()).toBe(2);
  });

  it("locks one that passed while the server was down", async () => {
    periods = [{ id: 1, status: "PENDING", deadlineAt: new Date(T0.getTime() - HOUR) }];
    await rearmWireListAutoLock();
    expect(periods[0]).toMatchObject({ status: "LOCKED", lockedAt: T0 });
  });

  it("goes on to the next league's deadline, including one far away", async () => {
    periods = [
      { id: 1, status: "PENDING", deadlineAt: new Date(T0.getTime() + HOUR) },
      { id: 2, status: "PENDING", deadlineAt: new Date(T0.getTime() + 40 * 24 * HOUR) },
    ];
    await rearmWireListAutoLock();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(periods.map((p) => p.status)).toEqual(["LOCKED", "PENDING"]);
    await vi.advanceTimersByTimeAsync(39 * 24 * HOUR);
    expect(periods[1].status).toBe("PENDING");
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(periods[1].status).toBe("LOCKED");
  });

  it("tries again after a database error, and when another instance holds the lock", async () => {
    periods = [{ id: 1, status: "PENDING", deadlineAt: new Date(T0.getTime() - HOUR) }];
    mockPrisma.$transaction.mockRejectedValueOnce(new Error("down"));
    mockPrisma.$queryRaw.mockResolvedValueOnce([{ locked: false }]);
    await rearmWireListAutoLock(); // error
    await vi.advanceTimersByTimeAsync(5 * 60_000); // lock held elsewhere
    expect(periods[0].status).toBe("PENDING");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(periods[0].status).toBe("LOCKED");
  });
});
