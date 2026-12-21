import { describe, it, expect, beforeEach, vi } from "vitest";
import { _clearGamesCache, fetchGames, parseScoreboard } from "../lib/espnGames.js";

// Mirrors the real scoreboard shape (checked 2026-12-21), trimmed to the fields we read.
const team = (displayName: string, abbreviation: string, logo: string) => ({ displayName, abbreviation, logo });
const event = (id: string, date: string, away: object | null, home: object | null) => ({
  id,
  date,
  competitions: [{ competitors: [home && { homeAway: "home", team: home }, away && { homeAway: "away", team: away }].filter(Boolean) }],
});
const FEED = {
  events: [
    event("2", "2026-12-27T21:25Z",
      team("Los Angeles Chargers", "LAC", "https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/lac.png"),
      team("Miami Dolphins", "MIA", "https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/mia.png")),
    event("1", "2026-12-27T18:00Z",
      team("Tampa Bay Buccaneers", "TB", "http://a.espncdn.com/tb.png"),
      team("Atlanta Falcons", "ATL", "https://evil.example/atl.png")),
    event("3", "2026-12-27T18:00Z", null, team("No Opponent", "NO", "")),
    event("4", "not a date", team("A", "A", ""), team("B", "B", "")),
  ],
};

describe("parseScoreboard", () => {
  it("reads away/home, sorts by kickoff, skips broken events and keeps only https ESPN logos", () => {
    const games = parseScoreboard(FEED);
    expect(games.map((g) => g.espnEventId)).toEqual(["1", "2"]);
    expect(games[0]).toEqual({
      espnEventId: "1",
      kickoffAt: "2026-12-27T18:00:00.000Z",
      awayTeam: "Tampa Bay Buccaneers",
      homeTeam: "Atlanta Falcons",
      awayAbbr: "TB",
      homeAbbr: "ATL",
      awayLogoUrl: null, // http, not https
      homeLogoUrl: null, // not ESPN's host
    });
    expect(games[1].awayTeam).toBe("Los Angeles Chargers");
    expect(games[1].homeLogoUrl).toBe("https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/mia.png");
  });

  it("throws on a response with no events array (the caller turns that into 'unavailable')", () => {
    expect(() => parseScoreboard({})).toThrow();
    expect(() => parseScoreboard(null)).toThrow();
  });
});

describe("fetchGames", () => {
  beforeEach(() => _clearGamesCache());

  const ok = (body: unknown) => vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));

  it("asks ESPN for the right league and date, then serves the cache for 5 minutes", async () => {
    const fetcher = ok(FEED);
    let t = 1_000_000;
    const now = () => t;
    const first = await fetchGames("NCAAF", "2026-12-29", { fetcher, now });
    expect(first.unavailable).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((fetcher.mock.calls[0] as unknown[])[0]).toBe(
      "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?dates=20261229",
    );
    t += 4 * 60 * 1000;
    await fetchGames("NCAAF", "2026-12-29", { fetcher, now });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await fetchGames("NFL", "2026-12-29", { fetcher, now }); // another league is another entry
    expect(fetcher).toHaveBeenCalledTimes(2);
    t += 2 * 60 * 1000;
    await fetchGames("NCAAF", "2026-12-29", { fetcher, now });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("reports unavailable on an error answer, a thrown fetch or a bad shape, and doesn't cache it", async () => {
    const onError = vi.fn();
    const bad = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    expect(await fetchGames("NFL", "2026-12-27", { fetcher: bad, onError })).toEqual({ games: [], unavailable: true });
    const boom = vi.fn(async () => { throw new Error("timeout"); });
    expect((await fetchGames("NFL", "2026-12-27", { fetcher: boom, onError })).unavailable).toBe(true);
    expect((await fetchGames("NFL", "2026-12-27", { fetcher: ok({ nope: 1 }), onError })).unavailable).toBe(true);
    expect(onError).toHaveBeenCalledTimes(3);
    const good = ok(FEED);
    expect((await fetchGames("NFL", "2026-12-27", { fetcher: good })).games).toHaveLength(2);
    expect(good).toHaveBeenCalledTimes(1);
  });
});
