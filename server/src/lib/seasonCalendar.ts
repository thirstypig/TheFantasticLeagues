// server/src/lib/seasonCalendar.ts
//
// Is a season on? Answered from memory, so an off-season timer never wakes the
// database just to learn there is nothing to do.
//
// The dates are loaded at boot, about a minute after anyone changes something
// through the API, and by the daily (in season: hourly) health check. Between
// loads only the clock moves, and that needs no query.
//
// Keyed on period DATES, not on Season.status or an "active" period: League 1's
// leftover 2026 season never ran and never closed, so its statuses alone would
// read as "in season" forever.
//
// If the dates have never loaded, everything counts as in season: a wasted
// query is cheaper than a sync that silently didn't run.

import { prisma } from "../db/prisma.js";
import { logger } from "./logger.js";
import type { JobExpectation } from "./jobHealth.js";
import {
  JOB_DAILY_STATS, JOB_EXPECTATIONS, JOB_PLAYER_SYNC, JOB_STATS_SYNC, OFF_SEASON_EXPECTATIONS,
} from "./jobNames.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** Jobs keep running this long after a period's last day: late MLB corrections, and time to close it. */
const TAIL_MS = 14 * DAY;
/** The last day's games are synced at 13:30 UTC the next day; endDate is noon UTC. */
const DAILY_STATS_TAIL_MS = 36 * HOUR;

export type Phase = "in-season" | "pre-season" | "off-season";

export interface SeasonCalendar {
  /** Periods that end after (load time − TAIL_MS). */
  periods: { startDate: Date; endDate: Date; status: string }[];
  /** Years of seasons not marked COMPLETED. */
  openSeasonYears: number[];
}

let calendar: SeasonCalendar | null = null;
let phaseSeen: { phase: Phase; since: number } | null = null;

export function phaseOf(cal: SeasonCalendar | null, now: Date): Phase {
  if (!cal) return "in-season";
  const t = now.getTime();
  if (cal.periods.some((p) => p.startDate.getTime() <= t && t <= p.endDate.getTime() + TAIL_MS)) return "in-season";
  // Before the first period: the draft needs a fresh player list.
  if (cal.periods.some((p) => p.startDate.getTime() > t)) return "pre-season";
  if (cal.openSeasonYears.some((y) => y >= now.getUTCFullYear())) return "pre-season";
  return "off-season";
}

/** Period totals still move: in season, and some period is not closed yet. */
export function periodStatsNeeded(cal: SeasonCalendar | null, now: Date): boolean {
  if (!cal) return true;
  return phaseOf(cal, now) === "in-season" && cal.periods.some((p) => p.status !== "completed");
}

/** Yesterday was inside a period, so there are games to sync. */
export function dailyStatsNeeded(cal: SeasonCalendar | null, now: Date): boolean {
  if (!cal) return true;
  const t = now.getTime();
  return cal.periods.some((p) => p.startDate.getTime() <= t && t <= p.endDate.getTime() + DAILY_STATS_TAIL_MS);
}

/** Hours since the current unbroken run of periods began; Infinity when there is none to measure. */
function hoursIntoSeason(cal: SeasonCalendar | null, now: Date): number {
  if (!cal) return Infinity;
  const t = now.getTime();
  let start = Infinity;
  for (const p of [...cal.periods].sort((a, b) => b.startDate.getTime() - a.startDate.getTime())) {
    if (p.startDate.getTime() > t) continue;
    if (start === Infinity || p.endDate.getTime() + TAIL_MS >= start) start = Math.min(start, p.startDate.getTime());
  }
  return (t - start) / HOUR;
}

/**
 * What the dead-man's switch may complain about right now.
 *
 * A job that is meant to be asleep must not alarm, and a job that has just been
 * woken gets its full window to succeed once before it can be called late.
 */
export function expectationsAt(cal: SeasonCalendar | null, now: Date, hoursInPhase = Infinity): JobExpectation[] {
  const phase = phaseOf(cal, now);
  if (phase === "off-season") return OFF_SEASON_EXPECTATIONS;

  const awake = JOB_EXPECTATIONS.filter((e) => {
    if (phase === "pre-season") return e.job === JOB_PLAYER_SYNC;
    if (e.job === JOB_STATS_SYNC) return periodStatsNeeded(cal, now);
    if (e.job === JOB_DAILY_STATS) return dailyStatsNeeded(cal, now);
    return true;
  });
  const awakeFor = phase === "in-season" ? Math.min(hoursInPhase, hoursIntoSeason(cal, now)) : hoursInPhase;
  const due = awake.filter((e) => awakeFor > e.maxAgeHours);
  const covered = new Set(due.map((e) => e.job));
  return [...due, ...OFF_SEASON_EXPECTATIONS.filter((e) => !covered.has(e.job))];
}

export async function refreshSeasonCalendar(now: Date = new Date()): Promise<void> {
  try {
    const periods = await prisma.period.findMany({
      where: { endDate: { gte: new Date(now.getTime() - TAIL_MS) } },
      select: { startDate: true, endDate: true, status: true },
    });
    const seasons = await prisma.season.findMany({
      where: { status: { not: "COMPLETED" } },
      select: { year: true },
    });
    calendar = { periods, openSeasonYears: seasons.map((s) => s.year) };
  } catch (err) {
    logger.error({ error: String(err) }, "Season calendar: could not load, keeping the last known dates");
  }
}

export function currentPhase(now: Date = new Date()): Phase {
  const phase = phaseOf(calendar, now);
  if (phaseSeen?.phase !== phase) {
    // The very first look after a start is not a change: a season already under
    // way gets no grace, or every deploy would mute the alarm.
    phaseSeen = { phase, since: phaseSeen || phase !== "in-season" ? now.getTime() : -Infinity };
    logger.info({ phase }, "Season calendar: background jobs now follow this phase");
  }
  return phase;
}

export function currentExpectations(now: Date = new Date()): JobExpectation[] {
  currentPhase(now);
  return expectationsAt(calendar, now, (now.getTime() - phaseSeen!.since) / HOUR);
}

export const isPeriodStatsNeeded = (now: Date = new Date()) => periodStatsNeeded(calendar, now);
export const isDailyStatsNeeded = (now: Date = new Date()) => dailyStatsNeeded(calendar, now);

/** Test seam. */
export function __setSeasonCalendar(cal: SeasonCalendar | null): void {
  calendar = cal;
  phaseSeen = null;
}
