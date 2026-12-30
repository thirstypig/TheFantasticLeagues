import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const { refresh, rearm } = vi.hoisted(() => ({ refresh: vi.fn(async () => {}), rearm: vi.fn(async () => {}) }));
vi.mock("../seasonCalendar.js", () => ({ refreshSeasonCalendar: refresh }));
vi.mock("../wireListAutoLock.js", () => ({ rearmWireListAutoLock: rearm }));

import { __resetBackgroundWork, isSessionSweepNeeded, noteSessionActivity, noteWrite, sessionSweepDone, watchForWork } from "../backgroundWork.js";

const MIN = 60_000;

describe("idle session sweeper", () => {
  /** 15-minute ticks, as in index.ts. Returns the minutes at which it ran. */
  function ticks(from: number, to: number): number[] {
    const ran: number[] = [];
    for (let m = from; m <= to; m += 15) {
      if (!isSessionSweepNeeded(m * MIN)) continue;
      ran.push(m);
      sessionSweepDone(m * MIN);
    }
    return ran;
  }

  it("nobody around: two sweeps after a start, then quiet", () => {
    __resetBackgroundWork(0);
    expect(ticks(15, 24 * 60)).toEqual([15, 45]);
  });

  it("🔴 the last visitor's session is closed, whenever they leave", () => {
    __resetBackgroundWork(0);
    ticks(15, 60);
    noteSessionActivity(70 * MIN);
    const ran = ticks(75, 600);
    expect(ran).toEqual([75, 105]);
    expect(ran.at(-1)! - 70).toBeGreaterThan(30); // idle long enough to be closed
  });

  it("a sweep that failed is tried again on the next tick", () => {
    __resetBackgroundWork(0);
    expect(isSessionSweepNeeded(15 * MIN)).toBe(true);
    expect(isSessionSweepNeeded(30 * MIN)).toBe(true);
  });
});

describe("re-reading dates after a write", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetBackgroundWork(Date.now());
  });
  afterEach(() => {
    __resetBackgroundWork(Date.now());
    vi.useRealTimers();
  });

  it("many writes cost one re-read a minute", async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 50; i++) noteWrite();
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(rearm).toHaveBeenCalledTimes(1);
  });

  it("only a successful write counts: not a read, a refusal or a heartbeat", async () => {
    vi.useFakeTimers();
    const send = (method: string, originalUrl: string, statusCode = 200) => {
      const res = Object.assign(new EventEmitter(), { statusCode });
      watchForWork({ method, originalUrl } as any, res as any, () => {});
      res.emit("finish");
    };
    send("GET", "/api/periods");
    send("POST", "/api/periods", 403);
    send("POST", "/api/sessions/heartbeat");
    expect(vi.getTimerCount()).toBe(0);
    send("POST", "/api/wire-list/leagues/1/periods", 201);
    expect(vi.getTimerCount()).toBe(1);
  });
});
