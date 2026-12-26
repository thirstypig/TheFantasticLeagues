/**
 * ESPN's public scoreboard feed, shared by the client and the server.
 *
 * The "pick a game" screen fetches it from the browser: ESPN answers 403 to
 * requests from Railway's servers (seen 2026-12-25), while browsers get it fine.
 * The server route (features/squares/lib/espnGames.ts) stays as a fallback.
 *
 * The feed is undocumented and can change, so it is strictly optional: a fetch
 * failure or an unexpected shape means "unavailable", and the screen offers
 * "Enter a game yourself". Nothing from the feed is stored beyond what the
 * commissioner saves on a board, and the server re-checks that on create.
 *
 * Shape checked 2026-12-21 (NFL 2026-12-27, college 2026-12-29):
 *   events[].id, events[].date ("2026-12-27T18:00Z"),
 *   events[].competitions[0].competitors[] { homeAway, team { displayName, abbreviation, logo } }
 * Logos are on a.espncdn.com.
 */

export type GameSport = "NFL" | "NCAAF";

export interface FeedGame {
  espnEventId: string;
  kickoffAt: string;
  awayTeam: string;
  homeTeam: string;
  awayAbbr: string | null;
  homeAbbr: string | null;
  awayLogoUrl: string | null;
  homeLogoUrl: string | null;
}

export interface GamesResult {
  games: FeedGame[];
  unavailable: boolean;
}

const LEAGUE_PATH: Record<GameSport, string> = { NFL: "nfl", NCAAF: "college-football" };

/** ESPN's public scoreboard for one date (YYYY-MM-DD). It allows any origin (CORS *). */
export function scoreboardUrl(sport: GameSport, date: string): string {
  return `https://site.api.espn.com/apis/site/v2/sports/football/${LEAGUE_PATH[sport]}/scoreboard?dates=${date.replace(/-/g, "")}`;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Keep a logo only if it is on ESPN's image host over https; boards accept nothing else. */
function espnLogo(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && (u.hostname === "a.espncdn.com" || u.hostname.endsWith(".espncdn.com")) ? s : null;
  } catch {
    return null;
  }
}

/** Pull the games out of one scoreboard response. Events missing a team or a time are skipped. */
export function parseScoreboard(json: unknown): FeedGame[] {
  const events = (json as { events?: unknown })?.events;
  if (!Array.isArray(events)) throw new Error("scoreboard has no events array");
  const games: FeedGame[] = [];
  for (const e of events) {
    const id = str(e?.id);
    const date = str(e?.date);
    const competitors = e?.competitions?.[0]?.competitors;
    if (!id || !date || Number.isNaN(Date.parse(date)) || !Array.isArray(competitors)) continue;
    const side = (h: string) => competitors.find((c: any) => c?.homeAway === h)?.team;
    const away = side("away");
    const home = side("home");
    const awayName = str(away?.displayName);
    const homeName = str(home?.displayName);
    if (!awayName || !homeName) continue;
    games.push({
      espnEventId: id,
      kickoffAt: new Date(date).toISOString(),
      awayTeam: awayName.slice(0, 60),
      homeTeam: homeName.slice(0, 60),
      awayAbbr: str(away?.abbreviation)?.slice(0, 10) ?? null,
      homeAbbr: str(home?.abbreviation)?.slice(0, 10) ?? null,
      awayLogoUrl: espnLogo(away?.logo),
      homeLogoUrl: espnLogo(home?.logo),
    });
  }
  return games.sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt));
}
