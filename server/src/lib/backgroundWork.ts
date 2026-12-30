// server/src/lib/backgroundWork.ts
//
// Tells the background jobs that something may have changed, so they don't have
// to keep asking the database. Every signal is raised by a request that has just
// used the database itself, so reacting to it never wakes a sleeping one.
//
// Process-local. Production runs one instance; a write from a script or a second
// instance is picked up by the health check (hourly in season, daily otherwise).

import type { RequestHandler } from "express";
import { refreshSeasonCalendar } from "./seasonCalendar.js";
import { rearmWireListAutoLock } from "./wireListAutoLock.js";

const RECHECK_DELAY_MS = 60_000;
/** The sweeper closes sessions idle for more than 30 minutes. */
const SESSION_IDLE_MS = 31 * 60_000;

let recheck: NodeJS.Timeout | null = null;

/** Re-read season dates and the next waiver deadline, at most once a minute. */
export function noteWrite(): void {
  if (recheck) return;
  recheck = setTimeout(() => {
    recheck = null;
    void refreshSeasonCalendar().then(rearmWireListAutoLock);
  }, RECHECK_DELAY_MS);
  recheck.unref?.();
}

// Boot counts as activity: sessions left open by the previous process need closing.
let lastSessionActivity = Date.now();
let lastSessionSweep = -Infinity;

export function noteSessionActivity(now: number = Date.now()): void {
  lastSessionActivity = now;
}

/**
 * Sweep while people are around, then once more when the last of them has been
 * idle long enough to close. After that there is no open session to find.
 */
export function isSessionSweepNeeded(now: number = Date.now()): boolean {
  if (lastSessionActivity > lastSessionSweep) return true;
  const lastIdleAt = lastSessionActivity + SESSION_IDLE_MS;
  return now >= lastIdleAt && lastSessionSweep < lastIdleAt;
}

/** Call only when the sweep succeeded, with the time it started. */
export function sessionSweepDone(startedAt: number): void {
  lastSessionSweep = startedAt;
}

/** Mounted on /api: raises the signals above once a request has succeeded. */
export const watchForWork: RequestHandler = (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    const isSession = req.originalUrl.startsWith("/api/sessions");
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      if (isSession) noteSessionActivity();
      else noteWrite();
    });
  }
  next();
};

/** Test seam. */
export function __resetBackgroundWork(now: number): void {
  if (recheck) clearTimeout(recheck);
  recheck = null;
  lastSessionActivity = now;
  lastSessionSweep = -Infinity;
}
