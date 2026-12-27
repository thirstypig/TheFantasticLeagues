import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Hoisted mocks ────────────────────────────────────────────────

const { mockReconcileIlFeesForPeriods, mockFindDeferredPeriodIds, mockPrisma } = vi.hoisted(() => ({
  mockReconcileIlFeesForPeriods: vi.fn(),
  mockFindDeferredPeriodIds: vi.fn(),
  mockPrisma: {
    $queryRaw: vi.fn(),
    outboxEvent: {
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("../../db/prisma.js", () => ({ prisma: mockPrisma }));
vi.mock("../../features/transactions/services/ilFeeService.js", () => ({
  reconcileIlFeesForPeriods: (...args: any[]) => mockReconcileIlFeesForPeriods(...args),
}));
vi.mock("../deferredBilling.js", () => ({
  findDeferredPeriodIds: (...args: any[]) => mockFindDeferredPeriodIds(...args),
}));
vi.mock("../logger.js", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import {
  drainOutboxOnce,
  enqueueIlFeeReconcile,
  requeueOutboxEvent,
  startOutboxDrainer,
  stopOutboxDrainer,
} from "../outboxDrainer.js";

beforeEach(() => {
  vi.clearAllMocks();
  stopOutboxDrainer(); // reset module-level timer between tests
  mockPrisma.$queryRaw.mockResolvedValue([]);
  mockPrisma.outboxEvent.create.mockResolvedValue({ id: 1 });
  mockPrisma.outboxEvent.update.mockResolvedValue({});
  mockReconcileIlFeesForPeriods.mockResolvedValue([]);
  mockFindDeferredPeriodIds.mockResolvedValue(new Set());
});

// ── drainOutboxOnce ──────────────────────────────────────────────

describe("drainOutboxOnce", () => {
  it("returns 0 when no pending events", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);
    const processed = await drainOutboxOnce();
    expect(processed).toBe(0);
    expect(mockReconcileIlFeesForPeriods).not.toHaveBeenCalled();
  });

  it("processes an IL_FEE_RECONCILE event and marks completedAt", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [7, 8] }, attempts: 0 },
    ]);

    const processed = await drainOutboxOnce();
    expect(processed).toBe(1);
    expect(mockReconcileIlFeesForPeriods).toHaveBeenCalledWith(1, [7, 8], { actorUserId: null });
    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: expect.objectContaining({
        completedAt: expect.any(Date),
        attempts: 1,
      }),
    });
  });

  it("skips a DEFERRED ('bill later') period but still bills the others in the same event", async () => {
    // Regression this prevents: the hourly sweeper / backdate enqueue billing a
    // period the commissioner explicitly closed with "bill later".
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "IL_FEE_RECONCILE", payload: { leagueId: 20, periodIds: [5, 6] }, attempts: 0 },
    ]);
    mockFindDeferredPeriodIds.mockResolvedValue(new Set([6]));

    await drainOutboxOnce();

    expect(mockFindDeferredPeriodIds).toHaveBeenCalledWith([5, 6]);
    expect(mockReconcileIlFeesForPeriods).toHaveBeenCalledWith(20, [5], { actorUserId: null });
    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: expect.objectContaining({ completedAt: expect.any(Date) }),
    });
  });

  it("completes an event whose periods are ALL deferred without billing anything", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 43, kind: "IL_FEE_RECONCILE", payload: { leagueId: 20, periodIds: [6] }, attempts: 0 },
    ]);
    mockFindDeferredPeriodIds.mockResolvedValue(new Set([6]));

    await drainOutboxOnce();

    expect(mockReconcileIlFeesForPeriods).not.toHaveBeenCalled();
    const updateCall = (mockPrisma.outboxEvent.update as any).mock.calls[0][0];
    expect(updateCall.where).toEqual({ id: 43 });
    expect(updateCall.data.completedAt).toBeInstanceOf(Date);
    expect(updateCall.data.lastError).toBeUndefined();
  });

  it("processes multiple events in a single tick", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 1, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [7] }, attempts: 0 },
      { id: 2, kind: "IL_FEE_RECONCILE", payload: { leagueId: 2, periodIds: [9] }, attempts: 0 },
      { id: 3, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [8] }, attempts: 0 },
    ]);

    const processed = await drainOutboxOnce();
    expect(processed).toBe(3);
    expect(mockReconcileIlFeesForPeriods).toHaveBeenCalledTimes(3);
    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledTimes(3);
  });

  it("uses SELECT FOR UPDATE SKIP LOCKED (raw SQL verified)", async () => {
    await drainOutboxOnce();
    const rawCall = (mockPrisma.$queryRaw as any).mock.calls[0];
    // $queryRaw receives a tagged template literal — first arg is the strings array
    const sql = (rawCall[0] as any).join(" ");
    expect(sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(sql).toContain("completedAt");
  });

  it("records lastError + increments attempts when dispatch throws", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [7] }, attempts: 2 },
    ]);
    mockReconcileIlFeesForPeriods.mockRejectedValue(new Error("DB deadlock"));

    const processed = await drainOutboxOnce();
    expect(processed).toBe(1); // still counted — row was picked up
    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: expect.objectContaining({
        attempts: 3,
        lastError: expect.stringContaining("DB deadlock"),
      }),
    });
    // Critically: NOT marked completedAt on failure
    const updateCall = (mockPrisma.outboxEvent.update as any).mock.calls[0][0];
    expect(updateCall.data.completedAt).toBeUndefined();
  });

  it("truncates very long error messages to 500 chars on the row", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [7] }, attempts: 0 },
    ]);
    const longMsg = "x".repeat(2000);
    mockReconcileIlFeesForPeriods.mockRejectedValue(new Error(longMsg));

    await drainOutboxOnce();
    const updateCall = (mockPrisma.outboxEvent.update as any).mock.calls[0][0];
    expect(updateCall.data.lastError.length).toBeLessThanOrEqual(500);
  });

  it("isolates failures — one failing event does not prevent sibling events from processing", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 1, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [7] }, attempts: 0 },
      { id: 2, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [8] }, attempts: 0 },
    ]);
    mockReconcileIlFeesForPeriods
      .mockRejectedValueOnce(new Error("first fails"))
      .mockResolvedValueOnce([]);

    const processed = await drainOutboxOnce();
    expect(processed).toBe(2);
    // 1st updated with lastError, 2nd with completedAt
    const calls = (mockPrisma.outboxEvent.update as any).mock.calls;
    expect(calls[0][0].data.lastError).toContain("first fails");
    expect(calls[0][0].data.completedAt).toBeUndefined();
    expect(calls[1][0].data.completedAt).toBeInstanceOf(Date);
  });

  it("rejects IL_FEE_RECONCILE with missing leagueId", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "IL_FEE_RECONCILE", payload: { periodIds: [7] }, attempts: 0 },
    ]);

    await drainOutboxOnce();
    expect(mockReconcileIlFeesForPeriods).not.toHaveBeenCalled();
    const updateCall = (mockPrisma.outboxEvent.update as any).mock.calls[0][0];
    expect(updateCall.data.lastError).toContain("missing leagueId");
  });

  it("rejects IL_FEE_RECONCILE with empty periodIds", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [] }, attempts: 0 },
    ]);

    await drainOutboxOnce();
    expect(mockReconcileIlFeesForPeriods).not.toHaveBeenCalled();
  });

  it("rejects unknown kind with lastError (won't silently no-op)", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { id: 42, kind: "UNKNOWN_KIND", payload: {}, attempts: 0 },
    ]);

    await drainOutboxOnce();
    const updateCall = (mockPrisma.outboxEvent.update as any).mock.calls[0][0];
    expect(updateCall.data.lastError).toContain("Unknown outbox kind");
    expect(mockReconcileIlFeesForPeriods).not.toHaveBeenCalled();
  });
});

// ── enqueueIlFeeReconcile ────────────────────────────────────────

describe("enqueueIlFeeReconcile", () => {
  it("creates an OutboxEvent with the correct payload shape", async () => {
    await enqueueIlFeeReconcile(null, 1, [7, 8]);
    expect(mockPrisma.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        kind: "IL_FEE_RECONCILE",
        payload: { leagueId: 1, periodIds: [7, 8] },
      },
    });
  });

  it("is a no-op for empty periodIds (no row written)", async () => {
    await enqueueIlFeeReconcile(null, 1, []);
    expect(mockPrisma.outboxEvent.create).not.toHaveBeenCalled();
  });

  it("uses a provided tx client instead of global prisma when given", async () => {
    const mockTxCreate = vi.fn().mockResolvedValue({ id: 99 });
    const tx = { outboxEvent: { create: mockTxCreate } };
    await enqueueIlFeeReconcile(tx, 1, [7]);
    expect(mockTxCreate).toHaveBeenCalled();
    expect(mockPrisma.outboxEvent.create).not.toHaveBeenCalled();
  });
});

// ── startOutboxDrainer / stopOutboxDrainer ───────────────────────

describe("startOutboxDrainer", () => {
  const EVENT = { id: 42, kind: "IL_FEE_RECONCILE", payload: { leagueId: 1, periodIds: [7] }, attempts: 0 };
  const passes = () => mockPrisma.$queryRaw.mock.calls.length;

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    stopOutboxDrainer();
    vi.useRealTimers();
  });

  it("looks once after a start, then leaves an empty table alone for a month", async () => {
    startOutboxDrainer();
    startOutboxDrainer(); // no second timer
    await vi.advanceTimersByTimeAsync(30 * 24 * 3600_000);
    expect(passes()).toBe(1);
  });

  it("🔴 enqueuing wakes it: the event is billed within seconds", async () => {
    startOutboxDrainer();
    await vi.advanceTimersByTimeAsync(3600_000);
    mockPrisma.$queryRaw.mockResolvedValueOnce([EVENT]);
    await enqueueIlFeeReconcile(null, 1, [7]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mockReconcileIlFeesForPeriods).toHaveBeenCalledWith(1, [7], { actorUserId: null });
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(passes()).toBe(3); // start, the event, and one more to see it is empty
  });

  it("wakes for a re-queued event", async () => {
    startOutboxDrainer();
    await vi.advanceTimersByTimeAsync(3600_000);
    await requeueOutboxEvent(42);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(passes()).toBe(2);
  });

  it("keeps retrying a failing event until the query stops returning it", async () => {
    mockReconcileIlFeesForPeriods.mockRejectedValue(new Error("boom"));
    for (let attempts = 0; attempts < 5; attempts++) mockPrisma.$queryRaw.mockResolvedValueOnce([{ ...EVENT, attempts }]);
    startOutboxDrainer();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(mockReconcileIlFeesForPeriods).toHaveBeenCalledTimes(5);
    expect(passes()).toBe(6);
  });

  it("🔴 an event enqueued while a pass is running is not missed", async () => {
    let finish!: (rows: unknown[]) => void;
    mockPrisma.$queryRaw.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    startOutboxDrainer();
    await vi.advanceTimersByTimeAsync(5_000);
    await enqueueIlFeeReconcile(null, 1, [7]);
    finish([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(passes()).toBe(2);
  });

  it("tries again a minute after a database error", async () => {
    mockPrisma.$queryRaw.mockRejectedValueOnce(new Error("down"));
    startOutboxDrainer();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(passes()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(passes()).toBe(2);
  });

  it("a script that enqueues without starting the drainer gets no timer", async () => {
    await enqueueIlFeeReconcile(null, 1, [7]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stopOutboxDrainer clears the timer", async () => {
    startOutboxDrainer();
    stopOutboxDrainer();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(passes()).toBe(0);
  });
});
