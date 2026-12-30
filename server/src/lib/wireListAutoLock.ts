// server/src/lib/wireListAutoLock.ts
//
// Flips PENDING waiver periods past their deadline to LOCKED, so owners can no
// longer change their lists. The commissioner still finalizes by hand.
//
// This was a query every 5 minutes, all year. It now sets one timer for the next
// deadline and asks the database nothing until then. `rearmWireListAutoLock` is
// called at boot, soon after any write through the API (backgroundWork.ts), and
// by the health check, so a deadline written elsewhere is still found.

import { prisma } from "../db/prisma.js";
import { logger } from "./logger.js";
import { ADVISORY_LOCKS } from "./advisoryLocks.js";

const RETRY_MS = 5 * 60_000;
// setTimeout overflows past ~24.8 days and would fire at once.
const MAX_TIMER_MS = 24 * 3600_000;

let timer: NodeJS.Timeout | null = null;
let running: Promise<void> | null = null;

/**
 * Lock what is overdue; return the next deadline still pending, if any.
 *
 * The xact-scoped advisory lock releases on commit/rollback, so it can't be
 * orphaned on another pooled connection (todo #166).
 */
export async function lockOverdueWaiverPeriods(now: Date = new Date()): Promise<Date | null> {
  await prisma.$transaction(
    async (tx) => {
      const lockResult = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCKS.wireListAutoLock}) AS locked`;
      if (!lockResult[0]?.locked) return;
      const overdue = await tx.waiverPeriod.findMany({
        where: { status: "PENDING", deadlineAt: { lte: now } },
        select: { id: true },
      });
      if (overdue.length === 0) return;
      const ids = overdue.map((p) => p.id);
      const result = await tx.waiverPeriod.updateMany({
        where: { id: { in: ids } },
        data: { status: "LOCKED", lockedAt: now },
      });
      logger.info({ count: result.count, periodIds: ids }, "Auto-locked waiver periods past deadline");
    },
    { isolationLevel: "Serializable" },
  );
  const next = await prisma.waiverPeriod.findFirst({
    where: { status: "PENDING" },
    orderBy: { deadlineAt: "asc" },
    select: { deadlineAt: true },
  });
  return next?.deadlineAt ?? null;
}

function wait(ms: number, then: () => void): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(then, ms);
  timer.unref?.();
}

function sleepUntil(deadline: Date): void {
  const ms = deadline.getTime() - Date.now();
  if (ms > MAX_TIMER_MS) return wait(MAX_TIMER_MS, () => sleepUntil(deadline));
  wait(Math.max(ms, 0) + 1_000, () => void rearmWireListAutoLock());
}

/** Lock anything overdue, then sleep until the next deadline. Never throws. */
export function rearmWireListAutoLock(): Promise<void> {
  running ??= (async () => {
    try {
      const next = await lockOverdueWaiverPeriods();
      if (!next) stopWireListAutoLock();
      // Still pending after its deadline: another instance held the lock.
      else if (next.getTime() <= Date.now()) wait(RETRY_MS, () => void rearmWireListAutoLock());
      else sleepUntil(next);
    } catch (err) {
      logger.error({ error: String(err) }, "Wire-list auto-lock failed");
      wait(RETRY_MS, () => void rearmWireListAutoLock());
    } finally {
      running = null;
    }
  })();
  return running;
}

export function stopWireListAutoLock(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}
