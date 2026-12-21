// server/src/routes/teams.ts
import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { TeamService } from "./services/teamService.js";
import { requireAuth, requireTeamOwner, requireTeamOwnerOrCommissioner, requireLeagueMember } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { asyncHandler } from "../../middleware/asyncHandler.js";
import { logger } from "../../lib/logger.js";
import { computeStandingsFromStats, type TeamStatRow } from "../standings/services/standingsService.js";
import { getLeagueCategories } from "../../lib/leagueCategories.js";
import { KEY_TO_DB_FIELD, type CategoryKey } from "../../lib/sportConfig.js";
import { buildIlWindows, ilEventsQuery, wasOnIlAtPeriodStart } from "../../lib/ilWindows.js";
import { periodOverlapFilter } from "../../lib/rosterWindow.js";
import { isEligibleForSlot } from "../../lib/positionInherit.js";
import {
  parseIfMatch,
  readRosterVersion,
  bumpRosterVersionIfCurrent,
  incrementRosterVersion,
  StaleRosterError,
} from "../../lib/rosterVersion.js";

// Swap-only mutation. `effectiveDate` is advisory metadata for the
// commissioner-mode backdate flow — the swap itself doesn't write a
// Roster.acquiredAt mutation today (slot reassignment is not a
// transaction in the audit-log sense), so a backdated date is logged
// but does NOT trigger period-stats recompute. Documented as a
// follow-up in the commissioner-mode PR description.
const rosterUpdateSchema = z.object({
  assignedPosition: z.string().max(5).nullable(),
  effectiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}($|T)/, "effectiveDate must be YYYY-MM-DD or ISO datetime")
    .optional(),
});

const router = Router();
const teamService = new TeamService();

// GET /api/teams - list teams scoped to user's leagues (or filtered by leagueId)
router.get("/", requireAuth, asyncHandler(async (req, res) => {
  const leagueId = req.query.leagueId ? Number(req.query.leagueId) : undefined;

  const where: Prisma.TeamWhereInput = {};
  if (leagueId) {
    // If leagueId provided, verify membership (admins bypass)
    if (!req.user!.isAdmin) {
      const m = await prisma.leagueMembership.findUnique({
        where: { leagueId_userId: { leagueId, userId: req.user!.id } },
      });
      if (!m) return res.status(403).json({ error: "Not a member of this league" });
    }
    where.leagueId = leagueId;
  } else if (!req.user!.isAdmin) {
    // No leagueId: scope to user's leagues only
    const memberships = await prisma.leagueMembership.findMany({
      where: { userId: req.user!.id },
      select: { leagueId: true },
    });
    where.leagueId = { in: memberships.map(m => m.leagueId) };
  }

  const teams = await prisma.team.findMany({
    where,
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      code: true,
      owner: true,
      ownerUserId: true,
      budget: true,
      leagueId: true,
      ownerships: { select: { userId: true } },
    },
  });
  res.json({ teams });
}));

// ─── AI Weekly Insights (MUST be before /:id routes to avoid param matching) ──

const insightsCache = new Map<string, { data: any; expiresAt: number }>();
const INSIGHTS_CACHE_TTL = 60 * 60 * 1000; // 1 hour
const INSIGHTS_CACHE_MAX = 100;
const insightsInFlight = new Map<string, Promise<any>>(); // dedup concurrent requests
import { getWeekKey } from "../../lib/utils.js";

// GET /api/teams/ai-insights?leagueId=X&teamId=Y
router.get("/ai-insights", requireAuth, requireLeagueMember("leagueId"), asyncHandler(async (req, res) => {
  const leagueId = Number(req.query.leagueId);
  const teamId = Number(req.query.teamId);

  if (!Number.isFinite(leagueId) || !Number.isFinite(teamId)) {
    return res.status(400).json({ error: "Missing leagueId or teamId" });
  }

  // Allow admin to backfill a specific week (e.g., ?weekOverride=2026-W13 for Opening Day)
  const weekOverride = req.query.weekOverride as string | undefined;
  const weekKey = weekOverride && /^\d{4}-W\d{2}$/.test(weekOverride) && (req.user as any)?.isAdmin
    ? weekOverride
    : getWeekKey();
  const persisted = await prisma.aiInsight.findUnique({
    where: { type_leagueId_teamId_weekKey: { type: "weekly", leagueId, teamId, weekKey } },
  });
  if (persisted) {
    return res.json({ ...(persisted.data as any), generatedAt: persisted.createdAt.toISOString(), weekKey: persisted.weekKey });
  }

  // Check in-memory cache (for sub-hour re-requests)
  const cacheKey = `${leagueId}:${teamId}:${weekKey}`;
  const cached = insightsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.data);
  }

  // Dedup concurrent requests
  const inflightKey = `${leagueId}:${teamId}:${weekKey}`;
  const existing = insightsInFlight.get(inflightKey);
  if (existing) {
    const result = await existing;
    if (!result) return res.status(503).json({ error: "Weekly insights temporarily unavailable" });
    return res.json(result);
  }

  const team = await prisma.team.findUnique({ where: { id: teamId } });
  if (!team || team.leagueId !== leagueId) {
    return res.status(404).json({ error: "Team not found" });
  }

  const roster = await prisma.roster.findMany({
    where: { teamId, releasedAt: null },
    include: { player: { select: { id: true, name: true, posPrimary: true, mlbTeam: true } } },
  });

  // Fetch individual player stats for the active period (so AI has real data)
  const activePeriod = await prisma.period.findFirst({
    where: { leagueId, status: "active" },
    orderBy: { startDate: "desc" },
  });
  let playerStatsMap = new Map<number, any>();
  if (activePeriod) {
    const playerIds = roster.map(r => r.player.id);
    const periodStats = await prisma.playerStatsPeriod.findMany({
      where: { periodId: activePeriod.id, playerId: { in: playerIds } },
    });
    playerStatsMap = new Map(periodStats.map(s => [s.playerId, s]));
  }

  // Load projected auction values (cached singleton)
  const { lookupAuctionValue } = await import("../../lib/auctionValues.js");

  // Get the active period's team stats
  const insightPeriod = await prisma.period.findFirst({
    where: { leagueId, status: "active" },
    orderBy: { id: "desc" },
  });

  // Try the active period's TeamStatsPeriod first; fall back below if it has no stats yet
  let allTeamStats: { teamId: number; team: { id: number; name: string }; R: number; HR: number; RBI: number; SB: number; AVG: number; W: number; S: number; K: number; ERA: number; WHIP: number }[] = [];
  let hasActualStats = false;

  if (insightPeriod) {
    const periodStats = await prisma.teamStatsPeriod.findMany({
      where: { periodId: insightPeriod.id },
      include: { team: { select: { id: true, name: true } } },
    });
    if (periodStats.length > 0 && periodStats.some(ps => ps.R > 0 || ps.W > 0)) {
      allTeamStats = periodStats;
      hasActualStats = true;
    }
  }

  if (!hasActualStats) {
    // Fallback: try last completed period
    const lastCompleted = await prisma.period.findFirst({
      where: { leagueId, status: "completed" },
      orderBy: { endDate: "desc" },
    });
    if (lastCompleted) {
      const completedStats = await prisma.teamStatsPeriod.findMany({
        where: { periodId: lastCompleted.id },
        include: { team: { select: { id: true, name: true } } },
      });
      if (completedStats.length > 0 && completedStats.some(cs => cs.R > 0 || cs.W > 0)) {
        allTeamStats = completedStats;
        hasActualStats = true;
      }
    }
  }

  // Build category rankings if we have actual stats
  let categoryRankings: { category: string; rank: number; value: number }[] | null = null;
  let standings: { teamName: string; rank: number; totalScore: number }[];
  const teamSeasonStats = allTeamStats.find(ts => ts.teamId === teamId) ?? null;

  if (hasActualStats) {

    // Adapt Prisma rows to TeamStatRow for the standings service
    const teamStatRows: TeamStatRow[] = allTeamStats.map(ts => ({
      team: { id: ts.team.id, name: ts.team.name, code: (ts.team as any).code ?? "" },
      stats: {
        R: Number(ts.R), HR: Number(ts.HR), RBI: Number(ts.RBI), SB: Number(ts.SB),
        AVG: Number(ts.AVG), W: Number(ts.W), S: Number(ts.S), K: Number(ts.K),
        ERA: Number(ts.ERA), WHIP: Number(ts.WHIP),
      },
    }));

    // Compute real roto standings with proper tie-handling
    const leagueCategories = await getLeagueCategories(leagueId);
    const standingsRows = computeStandingsFromStats(teamStatRows, leagueCategories);
    standings = standingsRows.map(s => ({
      teamName: s.teamName, totalScore: s.points, rank: s.rank,
    }));

    // Category rankings (derive from standings rows)
    if (allTeamStats.length > 0) {
      // Keep the prompt's historical order (K before ERA/WHIP); unlisted keys go last.
      const promptOrder = ["R", "HR", "RBI", "SB", "AVG", "W", "SV", "K", "ERA", "WHIP"];
      const orderOf = (k: string) => { const i = promptOrder.indexOf(k); return i === -1 ? promptOrder.length : i; };
      const cats = [...leagueCategories].sort((a, b) => orderOf(a.key) - orderOf(b.key)).map(c => ({
        key: c.key,
        field: KEY_TO_DB_FIELD[c.key as CategoryKey] || c.key,
        asc: c.lowerIsBetter,
      }));
      categoryRankings = cats.map(cat => {
        const sorted = [...allTeamStats].sort((a, b) => {
          const aVal = (a as any)[cat.field] ?? 0;
          const bVal = (b as any)[cat.field] ?? 0;
          return cat.asc ? aVal - bVal : bVal - aVal;
        });
        const rank = sorted.findIndex(s => s.teamId === teamId) + 1;
        const value = (teamSeasonStats as any)[cat.field] ?? 0;
        return { category: cat.key, rank, value: Math.round(value * 1000) / 1000 };
      });
    }
  } else {
    const allTeams = await prisma.team.findMany({ where: { leagueId }, select: { name: true } });
    standings = allTeams.map((t, i) => ({ teamName: t.name, rank: i + 1, totalScore: 0 }));
  }

  // Recent transactions
  const recentTx = await prisma.roster.findMany({
    where: {
      teamId,
      acquiredAt: { gte: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) },
    },
    include: { player: { select: { name: true } } },
    orderBy: { acquiredAt: "desc" },
    take: 10,
  });
  const transactions = recentTx.map(tx => ({
    type: tx.source,
    playerName: tx.player.name,
    date: tx.acquiredAt.toISOString().split('T')[0],
  }));

  // League type
  const league = await prisma.league.findUnique({ where: { id: leagueId }, select: { rules: true } });
  const leagueType = (league?.rules as any)?.leagueType ?? "NL";

  const generatePromise = (async () => {
    const { aiAnalysisService } = await import("../../services/aiAnalysisService.js");
    return aiAnalysisService.generateWeeklyInsights({
      team: { id: team.id, name: team.name, budget: team.budget },
      roster: roster.map(r => {
        const ps = playerStatsMap.get(r.player.id);
        const isPitcher = ["P", "SP", "RP", "CL"].includes(r.player.posPrimary.toUpperCase());
        return {
          playerName: r.player.name,
          position: r.player.posPrimary,
          mlbTeam: r.player.mlbTeam || "",
          price: r.price,
          projectedValue: lookupAuctionValue(r.player.name)?.value ?? null,
          projectedStats: lookupAuctionValue(r.player.name)?.stats ?? null,
          // Actual period stats (so AI doesn't hallucinate)
          periodStats: ps ? (isPitcher
            ? { W: ps.W, SV: ps.SV, K: ps.K, IP: ps.IP, ER: ps.ER, BB_H: ps.BB_H }
            : { AB: ps.AB, H: ps.H, R: ps.R, HR: ps.HR, RBI: ps.RBI, SB: ps.SB }
          ) : null,
        };
      }),
      standings,
      categoryRankings,
      recentTransactions: transactions,
      leagueType,
      hasActualStats,
    });
  })();
  insightsInFlight.set(inflightKey, generatePromise.then(r => r.success ? r.result : null));

  try {
    const result = await generatePromise;

    if (!result.success) {
      logger.warn({ error: result.error, leagueId, teamId }, "Weekly insights failed");
      return res.status(503).json({ error: "Weekly insights are temporarily unavailable" });
    }

    // Persist to DB for the week
    await prisma.aiInsight.create({
      data: { type: "weekly", leagueId, teamId, weekKey, data: result.result as any },
    }).catch(err => {
      // Unique constraint violation = already created by concurrent request, safe to ignore
      if (!(err as any)?.code?.includes("P2002")) {
        logger.error({ error: String(err) }, "Failed to persist weekly insight");
      }
    });

    const enriched = { ...result.result, generatedAt: new Date().toISOString(), weekKey };
    // Evict expired + enforce max size
    if (insightsCache.size >= INSIGHTS_CACHE_MAX) {
      const now = Date.now();
      for (const [k, v] of insightsCache) { if (v.expiresAt < now) insightsCache.delete(k); }
      if (insightsCache.size >= INSIGHTS_CACHE_MAX) {
        const firstKey = insightsCache.keys().next().value;
        if (firstKey !== undefined) insightsCache.delete(firstKey);
      }
    }
    insightsCache.set(cacheKey, { data: enriched, expiresAt: Date.now() + INSIGHTS_CACHE_TTL });
    res.json(enriched);
  } finally {
    insightsInFlight.delete(inflightKey);
  }
}));

// GET /api/teams/ai-insights/history?leagueId=X&teamId=Y&limit=8
router.get("/ai-insights/history", requireAuth, requireLeagueMember("leagueId"), asyncHandler(async (req, res) => {
  const leagueId = Number(req.query.leagueId);
  const teamId = Number(req.query.teamId);
  const limit = Math.min(Number(req.query.limit) || 8, 20);

  if (!Number.isFinite(leagueId) || !Number.isFinite(teamId)) {
    return res.status(400).json({ error: "Missing leagueId or teamId" });
  }

  const insights = await prisma.aiInsight.findMany({
    where: { type: "weekly", leagueId, teamId },
    orderBy: { weekKey: "desc" },
    take: limit,
  });

  const insightDataSchema = z.object({
    insights: z.array(z.object({ category: z.string(), title: z.string(), detail: z.string(), priority: z.string().optional() })),
    overallGrade: z.string(),
    mode: z.string().optional(),
  }).passthrough();

  const weeks = insights.map(row => {
    const parsed = insightDataSchema.safeParse(row.data);
    const data = parsed.success ? parsed.data : { insights: [], overallGrade: "?" };
    return { weekKey: row.weekKey, generatedAt: row.createdAt.toISOString(), ...data };
  });

  res.json({ weeks });
}));

async function verifyTeamLeagueAccess(teamId: number, user: { id: number; isAdmin?: boolean }) {
  if (user.isAdmin) return null;

  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { leagueId: true },
  });
  if (!team) return { status: 404, body: { error: "Team not found" } };

  const membership = await prisma.leagueMembership.findUnique({
    where: { leagueId_userId: { leagueId: team.leagueId, userId: user.id } },
  });
  if (!membership) return { status: 403, body: { error: "Not a member of this league" } };

  return null;
}

// GET /api/teams/:id/roster-hub
// Server-shaped roster-hub response: hub rows split into hitter/pitcher/IL
// sections so the Team page can migrate away from client-side joins.
router.get("/:id/roster-hub", requireAuth, asyncHandler(async (req, res) => {
  const teamId = Number(req.params.id);
  if (Number.isNaN(teamId)) {
    return res.status(400).json({ error: "Invalid team id" });
  }

  const accessError = await verifyTeamLeagueAccess(teamId, req.user!);
  if (accessError) return res.status(accessError.status).json(accessError.body);

  try {
    const hub = await teamService.getTeamRosterHub(teamId);
    res.json({ ...hub, computedAt: new Date().toISOString() });
  } catch (e) {
    if ((e as Error).message === "Team not found") {
      return res.status(404).json({ error: "Team not found" });
    }
    throw e;
  }
}));

// GET /api/teams/:id/summary
router.get("/:id/summary", requireAuth, asyncHandler(async (req, res) => {
  const teamId = Number(req.params.id);
  if (Number.isNaN(teamId)) {
    return res.status(400).json({ error: "Invalid team id" });
  }

  const accessError = await verifyTeamLeagueAccess(teamId, req.user!);
  if (accessError) return res.status(accessError.status).json(accessError.body);

  try {
    const summary = await teamService.getTeamSummary(teamId);
    res.json({ ...summary, computedAt: new Date().toISOString() });
  } catch (e) {
    if ((e as Error).message === "Team not found") {
      return res.status(404).json({ error: "Team not found" });
    }
    throw e;
  }
}));

// GET /api/teams/:id/period-roster?periodId=X
// Returns all roster entries that overlapped with the given period (including traded/dropped players)
router.get("/:id/period-roster", requireAuth, asyncHandler(async (req, res) => {
  const teamId = Number(req.params.id);
  const periodId = Number(req.query.periodId);
  if (Number.isNaN(teamId) || Number.isNaN(periodId)) {
    return res.status(400).json({ error: "Invalid team or period id" });
  }

  // Always fetch team — needed for IDOR check against period.leagueId below.
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { leagueId: true } });
  if (!team) return res.status(404).json({ error: "Team not found" });

  // Verify league membership (admins bypass)
  if (!req.user!.isAdmin) {
    const membership = await prisma.leagueMembership.findUnique({
      where: { leagueId_userId: { leagueId: team.leagueId, userId: req.user!.id } },
    });
    if (!membership) return res.status(403).json({ error: "Not a member of this league" });
  }

  const period = await prisma.period.findUnique({ where: { id: periodId } });
  if (!period) return res.status(404).json({ error: "Period not found" });
  // Prevent cross-league reads: a user in League A cannot supply a periodId from League B.
  if (period.leagueId !== team.leagueId) return res.status(403).json({ error: "Period does not belong to this league" });

  // Half-open ownership window — see periodOverlapFilter() in lib/rosterWindow.ts.
  // Mid-period drops (releasedAt strictly inside the period) still appear:
  // they contributed stats before departing.
  const overlapping = await prisma.roster.findMany({
    where: { teamId, ...periodOverlapFilter(period) },
    include: { player: true },
    orderBy: { acquiredAt: "asc" },
  });

  // Deduplicate multiple stints of the same player within the period —
  // prefer the active row (releasedAt === null) so drop-and-reacquire shows
  // the current stint. Stats are per-player (one PSP row), so collapsing
  // stints loses nothing. When all stints are closed, the last-acquired
  // stint wins (rows are ordered acquiredAt: asc).
  const byPlayer = new Map<number, (typeof overlapping)[number]>();
  for (const r of overlapping) {
    const existing = byPlayer.get(r.playerId);
    if (!existing || r.releasedAt === null) byPlayer.set(r.playerId, r);
  }
  const rosters = Array.from(byPlayer.values());

  const playerIds = rosters.map(r => r.playerId);

  // Fetch period stats and IL events in parallel
  const [periodStats, ilEvents] = await Promise.all([
    prisma.playerStatsPeriod.findMany({
      where: { periodId, playerId: { in: playerIds } },
    }),
    prisma.transactionEvent.findMany(ilEventsQuery(period.leagueId, playerIds)),
  ]);
  const statsMap = new Map(periodStats.map(s => [s.playerId, s]));
  const ilWindowsByPlayer = buildIlWindows(ilEvents);

  const result = rosters.map(r => {
    // Use historical IL state at period start, not the current DB snapshot.
    // A player whose assignedPosition is currently "IL" but who was stashed
    // AFTER this period's start was active during the period — show their
    // primary position instead of "IL".
    let assignedPosition = r.assignedPosition;
    if (assignedPosition === "IL" && !wasOnIlAtPeriodStart(r.playerId, period.startDate, ilWindowsByPlayer)) {
      assignedPosition = r.player.posPrimary || "BN";
    }
    return {
      id: r.id,
      playerId: r.playerId,
      mlbId: r.player.mlbId,
      name: r.player.name,
      posPrimary: r.player.posPrimary,
      posList: r.player.posList,
      mlbTeam: r.player.mlbTeam,
      acquiredAt: r.acquiredAt,
      releasedAt: r.releasedAt,
      source: r.source,
      price: r.price,
      assignedPosition,
      isActive: r.releasedAt === null,
      periodStats: statsMap.get(r.playerId) ?? null,
    };
  });

  res.json({ period: { id: period.id, name: period.name, startDate: period.startDate, endDate: period.endDate }, roster: result });
}));

// GET /api/teams/:teamId/player-season-stats
// Returns per-player season cumulative stats (sum of PlayerStatsPeriod across all league periods).
// Used by mobile team cumulative view.
router.get("/:teamId/player-season-stats", requireAuth, asyncHandler(async (req, res) => {
  const teamId = Number(req.params.teamId);
  if (!Number.isFinite(teamId)) return res.status(400).json({ error: "Invalid teamId" });

  const accessError = await verifyTeamLeagueAccess(teamId, req.user!);
  if (accessError) return res.status(accessError.status).json(accessError.body);

  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { leagueId: true } });
  if (!team) return res.status(404).json({ error: "Team not found" });

  const [periods, roster] = await Promise.all([
    prisma.period.findMany({ where: { leagueId: team.leagueId }, select: { id: true } }),
    prisma.roster.findMany({ where: { teamId, releasedAt: null }, select: { playerId: true } }),
  ]);

  const periodIds = periods.map((p) => p.id);
  const playerIds = roster.map((r) => r.playerId);

  const stats = await prisma.playerStatsPeriod.findMany({
    where: { playerId: { in: playerIds }, periodId: { in: periodIds } },
    select: { playerId: true, AB: true, H: true, HR: true, R: true, RBI: true, SB: true, W: true, SV: true, K: true, IP: true, ER: true, BB_H: true },
  });

  const agg = new Map<number, { AB: number; H: number; HR: number; R: number; RBI: number; SB: number; W: number; SV: number; K: number; IP: number; ER: number; BB_H: number }>();
  for (const s of stats) {
    const prev = agg.get(s.playerId) ?? { AB: 0, H: 0, HR: 0, R: 0, RBI: 0, SB: 0, W: 0, SV: 0, K: 0, IP: 0, ER: 0, BB_H: 0 };
    agg.set(s.playerId, {
      AB: prev.AB + s.AB,
      H: prev.H + s.H,
      HR: prev.HR + s.HR,
      R: prev.R + s.R,
      RBI: prev.RBI + s.RBI,
      SB: prev.SB + s.SB,
      W: prev.W + s.W,
      SV: prev.SV + s.SV,
      K: prev.K + s.K,
      IP: prev.IP + Number(s.IP),
      ER: prev.ER + s.ER,
      BB_H: prev.BB_H + s.BB_H,
    });
  }

  const result = playerIds.map((pid) => {
    const s = agg.get(pid) ?? { AB: 0, H: 0, HR: 0, R: 0, RBI: 0, SB: 0, W: 0, SV: 0, K: 0, IP: 0, ER: 0, BB_H: 0 };
    return {
      playerId: pid,
      ...s,
      AVG: s.AB > 0 ? s.H / s.AB : 0,
      ERA: s.IP > 0 ? (s.ER / s.IP) * 9 : 0,
      WHIP: s.IP > 0 ? s.BB_H / s.IP : 0,
    };
  });

  res.json({ stats: result });
}));

// PATCH /api/teams/:teamId/roster/:rosterId
// Update roster details (e.g. assigned position).
//
// Authorization: admin / commissioner / owner-with-self-serve. The path
// param is teamId only, so we resolve leagueId from the team row before
// delegating to `requireTeamOwnerOrCommissioner`. The hop is documented
// in the commissioner-mode rollout (PR-of-record) — without it, a
// league commissioner couldn't drag-swap on another team's hub even
// though the surrounding mutation endpoints (claim / il-stash /
// il-activate) already permit it.
const resolveLeagueIdFromTeam: import("express").RequestHandler = async (req, res, next) => {
  const teamId = Number(req.params.teamId);
  if (!Number.isFinite(teamId)) {
    return res.status(400).json({ error: "Invalid teamId" });
  }
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { leagueId: true },
  });
  if (!team) return res.status(404).json({ error: "Team not found" });
  // Stash leagueId on req.body so requireTeamOwnerOrCommissioner can
  // resolve it via its body-first lookup. Body is already an object thanks
  // to express.json() at the app level.
  if (req.body && typeof req.body === "object") {
    (req.body as Record<string, unknown>).leagueId = team.leagueId;
  }
  return next();
};

router.patch(
  "/:teamId/roster/:rosterId",
  requireAuth,
  validateBody(rosterUpdateSchema),
  resolveLeagueIdFromTeam,
  requireTeamOwnerOrCommissioner({ teamIdSource: "teamId" }),
  asyncHandler(async (req, res) => {
    const teamId = Number(req.params.teamId);
    const rosterId = Number(req.params.rosterId);

    if (Number.isNaN(teamId) || Number.isNaN(rosterId)) {
      return res.status(400).json({ error: "Invalid IDs" });
    }

    // Verify Roster belongs to Team
    const rosterItem = await prisma.roster.findUnique({
      where: { id: rosterId },
      include: {
        team: true,
        player: { select: { name: true, posList: true } },
      },
    });

    if (!rosterItem || rosterItem.teamId !== teamId) {
      return res.status(404).json({ error: "Roster item not found for this team" });
    }

    const { assignedPosition, effectiveDate } = req.body as {
      assignedPosition: string | null;
      effectiveDate?: string;
    };

    if (
      assignedPosition &&
      assignedPosition !== "IL" &&
      !isEligibleForSlot(rosterItem.player.posList ?? "", assignedPosition)
    ) {
      // Strip player name from the user-facing error (todo #170): the caller
      // already has the player context; the message just needs to convey the
      // eligibility mismatch + the slot they tried.
      return res.status(400).json({
        error: `Player (${rosterItem.player.posList ?? "no positions"}) is not eligible for the ${assignedPosition} slot.`,
      });
    }

    // Optimistic-concurrency guard (todo #181). If-Match is required: a write
    // with no version token would silently overwrite another tab's changes.
    // The compare happens INSIDE the transaction (see below), so two writers
    // holding the same token cannot both win.
    const expectation = parseIfMatch(req.headers["if-match"] as string | undefined);
    if (expectation.kind === "missing") {
      return res.status(428).json({
        error: "This change needs the roster version you last loaded. Reload the page and try again.",
      });
    }
    const staleResponse = async () =>
      res.status(409).json({
        error: "Roster changed since you last loaded it",
        rosterVersion: await readRosterVersion(teamId),
      });
    if (expectation.kind === "malformed") return staleResponse();

    // effectiveDate is advisory metadata for the commissioner-mode
    // backdate flow. Today the swap doesn't update Roster.acquiredAt
    // (slot reassignment is not an audit-log transaction) — so a
    // backdated value is logged but does NOT trigger period-stats
    // recompute. Future: write a TransactionEvent of type "POSITION"
    // and let the recompute decide if the period boundary is crossed.
    if (effectiveDate) {
      logger.info(
        {
          event: "roster_position_swap_backdate",
          teamId,
          rosterId,
          assignedPosition,
          effectiveDate,
          authorizedVia: ((req as unknown) as Record<string, unknown>).authorizedVia ?? null,
          userId: req.user?.id ?? null,
          requestId: req.requestId,
        },
        "swap accepted with effectiveDate (advisory; no period recompute)",
      );
    }

    let newRosterVersion = 0;
    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        // Bump first: for a numeric token this is the compare-and-set that
        // throws StaleRosterError (rolling back everything) if we lost a race.
        newRosterVersion =
          expectation.kind === "exact"
            ? await bumpRosterVersionIfCurrent(teamId, expectation.version, tx)
            : await incrementRosterVersion(teamId, tx);
        return tx.roster.update({
          where: { id: rosterId },
          data: { assignedPosition },
        });
      });
    } catch (err) {
      if (err instanceof StaleRosterError) return staleResponse();
      throw err;
    }

    res.json({ roster: updated, rosterVersion: newRosterVersion });
  }),
);

// ─── Trade Block ────────────────────────────────────────────────────────────

const tradeBlockSchema = z.object({
  playerIds: z.array(z.number().int().positive()).max(30),
});

// NOTE: league-level route registered first to avoid `:teamId` param capturing "trade-block"
// GET /api/teams/trade-block/league?leagueId=X — returns all trade block data for a league
router.get("/trade-block/league", requireAuth, asyncHandler(async (req, res) => {
  const leagueId = Number(req.query.leagueId);
  if (!Number.isFinite(leagueId)) {
    return res.status(400).json({ error: "Invalid leagueId" });
  }

  // Verify caller is a league member (admins bypass)
  if (!req.user!.isAdmin) {
    const m = await prisma.leagueMembership.findUnique({
      where: { leagueId_userId: { leagueId, userId: req.user!.id } },
    });
    if (!m) return res.status(403).json({ error: "Not a member of this league" });
  }

  // Single source of truth: the TradingBlock table (the old
  // Team.tradeBlockPlayerIds column was copied in and dropped — todo #304).
  const entries = await prisma.tradingBlock.findMany({
    where: { team: { leagueId } },
    select: { teamId: true, playerId: true },
    orderBy: { createdAt: "asc" },
  });

  const tradeBlocks: Record<number, number[]> = {};
  for (const e of entries) {
    (tradeBlocks[e.teamId] ??= []).push(e.playerId);
  }

  res.json({ tradeBlocks });
}));

// GET /api/teams/:teamId/trade-block — returns playerIds on the trade block
router.get("/:teamId/trade-block", requireAuth, asyncHandler(async (req, res) => {
  const teamId = Number(req.params.teamId);
  if (!Number.isFinite(teamId)) {
    return res.status(400).json({ error: "Invalid teamId" });
  }

  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { leagueId: true },
  });
  if (!team) return res.status(404).json({ error: "Team not found" });

  // Verify caller is a league member (admins bypass)
  if (!req.user!.isAdmin) {
    const m = await prisma.leagueMembership.findUnique({
      where: { leagueId_userId: { leagueId: team.leagueId, userId: req.user!.id } },
    });
    if (!m) return res.status(403).json({ error: "Not a member of this league" });
  }

  const entries = await prisma.tradingBlock.findMany({
    where: { teamId },
    select: { playerId: true },
    orderBy: { createdAt: "asc" },
  });

  res.json({ playerIds: entries.map((e) => e.playerId) });
}));

// POST /api/teams/:teamId/trade-block — save trade block selections (team owner only)
router.post("/:teamId/trade-block", requireAuth, validateBody(tradeBlockSchema), requireTeamOwner("teamId"), asyncHandler(async (req, res) => {
  const teamId = Number(req.params.teamId);
  if (!Number.isFinite(teamId)) {
    return res.status(400).json({ error: "Invalid teamId" });
  }

  const { playerIds } = req.body as { playerIds: number[] };

  // Validate that all playerIds are actually on this team's active roster
  const activeRoster = await prisma.roster.findMany({
    where: { teamId, releasedAt: null },
    select: { playerId: true },
  });
  const rosterPlayerIds = new Set(activeRoster.map(r => r.playerId));
  const validPlayerIds = playerIds.filter(id => rosterPlayerIds.has(id));

  // Replace the team's TradingBlock rows with the submitted set. Rows already
  // present keep their askingFor note (todo #304).
  await prisma.$transaction([
    prisma.tradingBlock.deleteMany({
      where: { teamId, playerId: { notIn: validPlayerIds } },
    }),
    ...validPlayerIds.map((playerId) =>
      prisma.tradingBlock.upsert({
        where: { teamId_playerId: { teamId, playerId } },
        update: {},
        create: { teamId, playerId },
      }),
    ),
  ]);

  logger.info({ teamId, count: validPlayerIds.length }, "Trade block updated");
  res.json({ playerIds: validPlayerIds });
}));

// POST /api/teams/ai-insights/generate-all?leagueId=X
// Admin endpoint: batch-generate weekly insights for ALL teams in a league
router.post("/ai-insights/generate-all", requireAuth, asyncHandler(async (req, res) => {
  if (!(req.user as any)?.isAdmin) {
    return res.status(403).json({ error: "Admin only" });
  }

  const leagueId = Number(req.query.leagueId || req.body?.leagueId);
  if (!Number.isFinite(leagueId)) {
    return res.status(400).json({ error: "Missing leagueId" });
  }

  // Optional weekOverride (admin-only, validated format: YYYY-WNN)
  const weekOverrideRaw = req.query.weekOverride as string | undefined;
  const weekOverride = weekOverrideRaw && /^\d{4}-W\d{2}$/.test(weekOverrideRaw) ? weekOverrideRaw : undefined;
  if (weekOverrideRaw && !weekOverride) {
    return res.status(400).json({ error: "Invalid weekOverride format (expected YYYY-WNN)" });
  }

  const teams = await prisma.team.findMany({
    where: { leagueId },
    select: { id: true, name: true },
  });

  const weekKey = weekOverride || getWeekKey();
  const results: { teamId: number; teamName: string; status: string }[] = [];

  for (const team of teams) {
    // Check if already generated this week
    const existing = await prisma.aiInsight.findUnique({
      where: { type_leagueId_teamId_weekKey: { type: "weekly", leagueId, teamId: team.id, weekKey } },
    });

    if (existing) {
      results.push({ teamId: team.id, teamName: team.name, status: "already_exists" });
      continue;
    }

    // Trigger generation by calling the same endpoint internally
    try {
      // Use a direct fetch to the insights endpoint to reuse the existing generation logic
      const url = `http://localhost:${process.env.PORT || 4010}/api/teams/ai-insights?leagueId=${leagueId}&teamId=${team.id}${weekOverride ? `&weekOverride=${weekOverride}` : ""}`;
      const token = req.headers.authorization;
      const resp = await fetch(url, { headers: { Authorization: token || "" } });
      if (resp.ok) {
        results.push({ teamId: team.id, teamName: team.name, status: "generated" });
      } else {
        results.push({ teamId: team.id, teamName: team.name, status: `error_${resp.status}` });
      }
    } catch (err: unknown) {
      results.push({ teamId: team.id, teamName: team.name, status: "error" });
    }

    // Rate limit: 2 seconds between AI calls to avoid overwhelming the LLM
    await new Promise(r => setTimeout(r, 2000));
  }

  res.json({ weekKey, results });
}));

export const teamsRouter = router;
export default teamsRouter;
