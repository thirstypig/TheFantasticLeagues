import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../../api/base", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../../../api/base");
  return { ...actual, API_BASE: "/api", fetchJsonApi: vi.fn() };
});

import { fetchJsonApi } from "../../../api/base";
import { getGames } from "../api";

// A trimmed copy of a real scoreboard response (NFL 2026-12-27).
const scoreboard = {
  events: [
    {
      id: "401772981",
      date: "2026-12-27T21:25Z",
      competitions: [{
        competitors: [
          { homeAway: "home", team: { displayName: "Green Bay Packers", abbreviation: "GB", logo: "https://a.espncdn.com/i/teamlogos/nfl/500/gb.png" } },
          { homeAway: "away", team: { displayName: "Chicago Bears", abbreviation: "CHI", logo: "https://evil.example/chi.png" } },
        ],
      }],
    },
  ],
};

const fetchMock = vi.fn();

beforeEach(() => {
  vi.mocked(fetchJsonApi).mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("getGames", () => {
  it("reads ESPN straight from the browser, without the sign-in token", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => scoreboard });
    const r = await getGames("NFL", "2026-12-27");

    expect(r.unavailable).toBe(false);
    expect(r.games).toEqual([{
      espnEventId: "401772981",
      kickoffAt: "2026-12-27T21:25:00.000Z",
      awayTeam: "Chicago Bears",
      homeTeam: "Green Bay Packers",
      awayAbbr: "CHI",
      homeAbbr: "GB",
      awayLogoUrl: null, // not on ESPN's image host: dropped
      homeLogoUrl: "https://a.espncdn.com/i/teamlogos/nfl/500/gb.png",
    }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=20261227");
    expect(init.headers).toBeUndefined();
    expect(init.credentials).toBe("omit");
    expect(fetchJsonApi).not.toHaveBeenCalled();
  });

  it("uses the college feed for NCAAF", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ events: [] }) });
    await getGames("NCAAF", "2026-12-29");
    expect(fetchMock.mock.calls[0][0]).toBe("https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?dates=20261229");
  });

  it("falls back to our server when ESPN refuses, fails or answers an odd shape", async () => {
    vi.mocked(fetchJsonApi).mockResolvedValue({ games: [], unavailable: true });
    for (const direct of [
      // A refusal with a body that would parse: only the status check sends it to the fallback.
      () => fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => scoreboard }),
      () => fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")),
      () => fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ nope: true }) }),
    ]) {
      direct();
      expect(await getGames("NFL", "2026-12-27")).toEqual({ games: [], unavailable: true });
    }
    expect(fetchJsonApi).toHaveBeenCalledTimes(3);
    expect(fetchJsonApi).toHaveBeenCalledWith("/api/squares/games?sport=NFL&date=2026-12-27");
  });
});
