/**
 * Server-side game list for the "pick a game" screen: ESPN's scoreboard, cached
 * 5 minutes. The page now fetches ESPN from the browser first (ESPN blocks
 * Railway's servers with 403); this route is the fallback. Parsing lives in
 * shared/api/espnScoreboard.ts.
 */
import { parseScoreboard, scoreboardUrl, type FeedGame, type GameSport, type GamesResult } from "../../../../../shared/api/espnScoreboard.js";

export { parseScoreboard, type FeedGame, type GameSport, type GamesResult };

const TTL_MS = 5 * 60 * 1000;
const MAX_CACHE = 200;

type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const cache = new Map<string, { at: number; games: FeedGame[] }>();

export function _clearGamesCache(): void {
  cache.clear();
}

/** Games on one date (YYYY-MM-DD, the feed's own day). Cached 5 minutes; failures are not cached. */
export async function fetchGames(
  sport: GameSport,
  date: string,
  opts: { fetcher?: Fetcher; now?: () => number; onError?: (err: unknown) => void } = {},
): Promise<GamesResult> {
  const now = opts.now ?? Date.now;
  const key = `${sport}|${date}`;
  const hit = cache.get(key);
  if (hit && now() - hit.at < TTL_MS) return { games: hit.games, unavailable: false };

  const fetcher = opts.fetcher ?? (fetch as unknown as Fetcher);
  const url = scoreboardUrl(sport, date);
  try {
    const res = await fetcher(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`ESPN scoreboard answered ${res.status}`);
    const games = parseScoreboard(await res.json());
    if (cache.size >= MAX_CACHE) cache.clear();
    cache.set(key, { at: now(), games });
    return { games, unavailable: false };
  } catch (err) {
    opts.onError?.(err);
    return { games: [], unavailable: true };
  }
}
