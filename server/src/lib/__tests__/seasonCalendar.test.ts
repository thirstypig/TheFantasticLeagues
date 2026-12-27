import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: { period: { findMany: vi.fn() }, season: { findMany: vi.fn() } },
}));
vi.mock("../../db/prisma.js", () => ({ prisma: mockPrisma }));
vi.mock("../logger.js", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import {
  __setSeasonCalendar, currentExpectations, currentPhase, dailyStatsNeeded, expectationsAt,
  periodStatsNeeded, phaseOf, refreshSeasonCalendar, type SeasonCalendar,
} from "../seasonCalendar.js";
import { JOB_EXPECTATIONS, OFF_SEASON_EXPECTATIONS } from "../jobNames.js";
import { findStaleJobs } from "../jobHealth.js";

const d = (s: string) => new Date(s.length === 10 ? `${s}T12:00:00Z` : s);
const period = (start: string, end: string, status = "active") => ({ startDate: d(start), endDate: d(end), status });
const cal = (periods: SeasonCalendar["periods"], openSeasonYears: number[] = []): SeasonCalendar => ({ periods, openSeasonYears });
const jobs = (c: SeasonCalendar | null, now: string, hours?: number) => expectationsAt(c, d(now), hours).map((e) => e.job).sort();

const P1 = period("2027-03-25", "2027-04-25");
const P2 = period("2027-04-26", "2027-05-25", "pending");

beforeEach(() => {
  vi.clearAllMocks();
  __setSeasonCalendar(null);
});

describe("which jobs are awake", () => {
  it("a season that never closed its periods still ends by date (League 1's leftover 2026)", () => {
    const leftover = cal([period("2026-09-01", "2026-09-27")], [2026]);
    expect(phaseOf(leftover, d("2026-10-05"))).toBe("in-season");
    expect(phaseOf(leftover, d("2026-12-27"))).toBe("pre-season"); // an open 2026 season, during 2026
    expect(phaseOf(leftover, d("2027-01-02"))).toBe("off-season");
    expect(periodStatsNeeded(leftover, d("2026-12-27"))).toBe(false);
  });

  it("wakes by itself on the first day, with no reload", () => {
    const c = cal([P1, P2], [2027]);
    expect(phaseOf(c, d("2027-03-20"))).toBe("pre-season");
    expect(phaseOf(c, d("2027-03-25T12:00:00Z"))).toBe("in-season");
    expect(periodStatsNeeded(c, d("2027-03-25T13:00:00Z"))).toBe(true);
    expect(dailyStatsNeeded(c, d("2027-03-26T13:30:00Z"))).toBe(true);
  });

  it("syncs the last day's games, then stops asking for daily games", () => {
    const c = cal([P1]);
    expect(dailyStatsNeeded(c, d("2027-04-26T13:30:00Z"))).toBe(true);
    expect(dailyStatsNeeded(c, d("2027-04-27T13:30:00Z"))).toBe(false);
    expect(periodStatsNeeded(c, d("2027-04-27T13:30:00Z"))).toBe(true); // not closed yet
  });

  it("stops period stats once every period is closed, not between two periods", () => {
    const closed = period("2027-03-25", "2027-04-25", "completed");
    expect(periodStatsNeeded(cal([closed]), d("2027-04-27"))).toBe(false);
    expect(periodStatsNeeded(cal([closed, P2]), d("2027-04-27"))).toBe(true);
  });

  it("🔴 dates that never loaded count as in season: nothing is skipped by mistake", () => {
    expect(phaseOf(null, d("2026-12-27"))).toBe("in-season");
    expect(periodStatsNeeded(null, d("2026-12-27"))).toBe(true);
    expect(dailyStatsNeeded(null, d("2026-12-27"))).toBe(true);
    expect(expectationsAt(null, d("2026-12-27"))).toEqual(expect.arrayContaining(JOB_EXPECTATIONS));
  });
});

describe("what the dead-man's switch expects", () => {
  it("off-season: only the weekly jobs", () => {
    expect(jobs(cal([]), "2026-12-27")).toEqual(OFF_SEASON_EXPECTATIONS.map((e) => e.job).sort());
  });

  it("🔴 mid-season: every job, with its in-season window", () => {
    expect(expectationsAt(cal([P1]), d("2027-04-20"))).toEqual(JOB_EXPECTATIONS);
  });

  it("no false alarm in the first hours of a season, but a dead job is caught after its window", () => {
    const c = cal([P1]);
    const monday = [...OFF_SEASON_EXPECTATIONS].map((e) => ({ job: e.job, ok: true, finishedAt: d("2027-03-22") }));
    expect(findStaleJobs(monday, expectationsAt(c, d("2027-03-25T13:07:00Z")), d("2027-03-25T13:07:00Z"))).toEqual([]);
    const later = d("2027-03-27T12:07:00Z");
    expect(findStaleJobs(monday, expectationsAt(c, later), later).map((s) => s.job)).toContain("stats-sync");
  });

  it("a new period mid-season gives no fresh grace", () => {
    // P1 has just dropped out of the loaded window (ended more than 14 days ago).
    expect(expectationsAt(cal([period("2027-04-26", "2027-05-25")]), d("2027-05-10T13:00:00Z"))).toEqual(JOB_EXPECTATIONS);
  });

  it("a restart mid-season doesn't mute the alarm; a season discovered later gets its window", async () => {
    __setSeasonCalendar(cal([P1]));
    expect(currentExpectations(d("2027-04-20"))).toEqual(JOB_EXPECTATIONS);

    __setSeasonCalendar(cal([], []));
    expect(currentPhase(d("2027-04-20"))).toBe("off-season");
    mockPrisma.period.findMany.mockResolvedValue([P1]); // entered late, already under way
    mockPrisma.season.findMany.mockResolvedValue([{ year: 2027 }]);
    await refreshSeasonCalendar(d("2027-04-20"));
    expect(currentExpectations(d("2027-04-20T13:00:00Z")).map((e) => e.job)).not.toContain("stats-sync");
    expect(currentExpectations(d("2027-04-22T13:00:00Z")).map((e) => e.job)).toContain("stats-sync");
  });
});

describe("loading", () => {
  it("keeps the last known dates when the database can't be reached", async () => {
    __setSeasonCalendar(cal([]));
    mockPrisma.period.findMany.mockRejectedValue(new Error("down"));
    await refreshSeasonCalendar();
    expect(currentPhase(d("2026-12-27"))).toBe("off-season");
  });

  it("asking for the phase never queries", () => {
    __setSeasonCalendar(cal([P1]));
    currentPhase();
    currentExpectations();
    expect(mockPrisma.period.findMany).not.toHaveBeenCalled();
  });
});

describe("server/src/index.ts", () => {
  const src = readFileSync(resolve(__dirname, "../../index.ts"), "utf8");
  const crons = [...src.matchAll(/cron\.schedule\(\s*["']([^"']+)["'],\s*(async \(\) => \{\s*(.*)|runStatsSyncJob)/g)];

  it("🔴 every cron asks memory before the database, except one weekly and one daily job", () => {
    expect(crons.length).toBe(src.match(/cron\.schedule\(/g)!.length);
    const unguarded = crons.filter((m) => m[3] !== undefined && !/^if \(.*return;/.test(m[3])).map((m) => m[1]);
    expect(unguarded).toEqual(["0 14 * * 1", "15 4 * * *"]); // AAA prospects, session retention purge
    expect(src).toMatch(/runStatsSyncJob\(\) \{\s*if \(!isPeriodStatsNeeded\(\)\) return;/);
  });
});
