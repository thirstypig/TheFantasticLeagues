import crypto from "crypto";
import dotenv from "dotenv";
import path from "path";

// Load .env.local first (local overrides), then .env (defaults)
// .env.local takes priority — dotenv does not overwrite already-set vars
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

import { prisma } from "./db/prisma.js";
import express from "express";
import helmet from "helmet";
import https from "https";
import cors from "cors";
import cookieParser from "cookie-parser";
import fs from "fs";

import { authRouter } from "./features/auth/index.js";
import { publicRouter } from "./routes/public.js";
import { subscribersRouter } from "./features/subscribers/routes.js";
import { subscriberPagesRouter } from "./features/subscribers/pagesRouter.js";
import { squaresRouter, squaresPublicRouter } from "./features/squares/index.js";
import { leaguesRouter } from "./features/leagues/index.js";
import { rulesRouter } from "./features/leagues/index.js";
import { adminRouter, validateTodoFileAtBoot } from "./features/admin/index.js";
import { auctionRouter, rehydrateLiveAuctions } from "./features/auction/index.js";
import { draftRouter } from "./features/draft/index.js";
import { matchupsRouter } from "./features/matchups/index.js";
import { commissionerRouter } from "./features/commissioner/index.js";
import { tradesRouter } from "./features/trades/index.js";
import { wireListRouter } from "./features/wire-list/index.js";
import { meetingRouter } from "./features/meeting/index.js";
import { transactionsRouter } from "./features/transactions/index.js";
import { testSportsApiRouter } from "./features/test/testSportsApiRoutes.js";
import { standingsRouter } from "./features/standings/index.js";
import { archiveRouter } from "./features/archive/index.js";
import { rosterRouter, rosterImportRouter } from "./features/roster/index.js";
import { teamsRouter } from "./features/teams/index.js";
import { keeperPrepRouter } from "./features/keeper-prep/index.js";
import { periodsRouter } from "./features/periods/index.js";
import { seasonsRouter } from "./features/seasons/index.js";
import { playersRouter, playerDataRouter } from "./features/players/index.js";
import { franchiseRouter } from "./features/franchises/index.js";
import { mlbFeedRouter } from "./features/mlb-feed/index.js";
import { awardsRouter } from "./features/awards/index.js";
import { scoringRouter } from "./features/scoring/index.js";
import { watchlistRouter } from "./features/watchlist/index.js";
import { tradingBlockRouter } from "./features/trading-block/index.js";
import { boardRouter } from "./features/board/index.js";
import { notificationsRouter } from "./features/notifications/index.js";
import { profilesRouter } from "./features/profiles/index.js";
import { sessionsRouter } from "./features/sessions/index.js";
import { reportsRouter } from "./features/reports/index.js";
import { aiRouter } from "./features/ai/index.js";

import rateLimit from "express-rate-limit";
import { attachUser } from "./middleware/auth.js";
import { supabaseAdmin } from "./lib/supabase.js";
import { logger } from './lib/logger.js';
import cron from 'node-cron';
import { syncAllPlayers, syncAAARosters } from './features/players/services/mlbSyncService.js';
import { attachAuctionWs } from './features/auction/services/auctionWsService.js';
import { attachDraftWs } from './features/draft/services/draftWsService.js';
import { syncAllActivePeriods, syncDailyStats, reconcileRecentlyClosedPeriods } from './features/players/services/mlbStatsSyncService.js';
import { runTrackedJob } from './lib/runTrackedJob.js';
import { JOB_STATS_SYNC, JOB_PLAYER_SYNC, JOB_CATEGORY_SNAPSHOT, JOB_RECONCILE, JOB_DAILY_STATS, JOB_AAA_PROSPECTS, JOB_CLOSED_PERIOD_AUDIT, JOB_RUN_LOOKBACK_MS } from './lib/jobNames.js';
import { findStaleJobs } from './lib/jobHealth.js';
import { snapshotAllActiveLeaguesCategoryDaily } from './features/standings/services/categoryDailySnapshotService.js';
import * as errorBuffer from './lib/errorBuffer.js';
import { isRosterRuleError, type RosterRuleErrorCode } from "./lib/rosterRuleError.js";
import { ADVISORY_LOCKS } from "./lib/advisoryLocks.js";
import { currentExpectations, currentPhase, isDailyStatsNeeded, isPeriodStatsNeeded, refreshSeasonCalendar } from "./lib/seasonCalendar.js";
import { rearmWireListAutoLock, stopWireListAutoLock } from "./lib/wireListAutoLock.js";
import { isSessionSweepNeeded, sessionSweepDone, watchForWork } from "./lib/backgroundWork.js";

// Validate required env vars at startup
const REQUIRED_ENV = ["DATABASE_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "IP_HASH_SECRET"];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`FATAL: Missing required env var: ${key}`);
    process.exit(1);
  }
}

// Validate planning.json schema at boot (same fail-fast posture as env vars)
validateTodoFileAtBoot();

const PORT = Number(process.env.PORT || 4010);

async function main() {
  const app = express();

  app.set("trust proxy", 1);

  const corsOrigins: string[] = [
    process.env.CLIENT_URL || "",
    // Marketing site (separate origin) posts to the public /subscribe endpoint.
    process.env.MARKETING_URL || "https://thefantasticleagues.com",
    "https://www.thefantasticleagues.com",
  ];
  if (process.env.NODE_ENV !== "production") {
    corsOrigins.push("http://localhost:3010", "http://localhost:3011", "http://localhost:4173");
  }
  app.use(
    cors({
      origin: corsOrigins.filter(Boolean),
      credentials: true,
    })
  );

  app.use(
    helmet({
      hsts: { maxAge: 31536000, includeSubDomains: true },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "https://accounts.google.com", "https://apis.google.com", "https://us-assets.i.posthog.com", "https://www.googletagmanager.com", "https://pagead2.googlesyndication.com"],
          connectSrc: [
            "'self'",
            "wss://app.thefantasticleagues.com",
            "wss://*.supabase.co",
            "https://*.supabase.co",
            "https://accounts.google.com",
            "https://fonts.googleapis.com",
            "https://www.googleapis.com",
            "https://us.i.posthog.com",
            "https://us.posthog.com",
            "https://us-assets.i.posthog.com",
            "https://statsapi.mlb.com",
            // Football Squares game list: the browser reads ESPN's public scoreboard
            // (ESPN refuses our servers). Team logos are on a.espncdn.com (img-src).
            "https://site.api.espn.com",
            "https://www.googletagmanager.com",
            "https://www.google-analytics.com",
            "https://*.google-analytics.com",
            "https://*.analytics.google.com",
            "https://googleads.g.doubleclick.net",
          ],
          imgSrc: ["'self'", "data:", "https://*.googleusercontent.com", "https://i.ytimg.com", "https://*.ytimg.com", "https://img.mlbstatic.com", "https://www.mlbstatic.com", "https://*.mlb.com", "https://www.google-analytics.com", "https://*.google-analytics.com", "https://www.googletagmanager.com", "https://a.espncdn.com"],
          styleSrc: ["'self'", "'unsafe-inline'", "https:"],
          fontSrc: ["'self'", "https:", "data:"],
          frameSrc: ["'self'", "https://accounts.google.com", "https://www.youtube.com", "https://youtube.com", "https://www.youtube-nocookie.com", "https://www.google.com", "https://tpc.googlesyndication.com"],
          mediaSrc: ["'self'", "https://www.youtube.com"],
        },
      },
    })
  );
  app.use(cookieParser());

  // Request ID tracking must run BEFORE any body parser — otherwise malformed
  // JSON escapes untagged as `ERR-unknown`, which an attacker can exploit to
  // flood the 100-entry error ring buffer with collisions (Session 63 P1).
  // Accepts a client-supplied id (validated) or generates an 8-char hex;
  // always echoed back via X-Request-Id so clients can correlate with logs.
  app.use((req, res, next) => {
    const clientId = String(req.headers["x-request-id"] || "").slice(0, 64);
    req.requestId = /^[a-zA-Z0-9_-]+$/.test(clientId) && clientId.length > 0
      ? clientId
      : crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    res.setHeader("X-Request-Id", req.requestId);
    // Expose the header to cross-origin fetchers so browser JS can read it
    res.setHeader("Access-Control-Expose-Headers", "X-Request-Id");
    next();
  });

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));

  // Prevent Cloudflare/CDN from caching API responses
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    next();
  });

  // Auth must run before rate limiter so globalLimiter can key by user ID
  app.use(attachUser);

  // Rate limiting (300/min per user to support auction polling at 2-3s intervals)
  const globalLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    keyGenerator: (req) => req.user?.id?.toString() || req.ip || "unknown",
    validate: { keyGeneratorIpFallback: false },
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later" },
  });
  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many auth attempts, please try again later" },
  });

  app.use("/api", globalLimiter);
  app.use("/api/auth", authLimiter);
  app.use("/api", watchForWork);

  // Deployed commit SHA, stamped at build time by scripts/stamp-version.cjs
  // into server/version.txt (cwd is server/ at runtime). Exposed on /api/health
  // so the verify-deploy workflow can confirm prod is actually serving the
  // merged commit — a frozen deploy keeps returning 200 with the OLD sha,
  // which a plain health check can't detect (precedent: 2026-06-29 P3009 freeze).
  let appVersion = "unknown";
  try {
    appVersion = fs.readFileSync("version.txt", "utf8").trim() || "unknown";
  } catch {
    /* version.txt only exists in built deploys; "unknown" in local dev */
  }

  // Health check
  app.get("/api/health", async (req, res) => {
    const checks: Record<string, string> = {};
    let healthy = true;

    // DB check
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.db = "ok";
    } catch {
      checks.db = "error";
      healthy = false;
    }

    // Supabase check
    try {
      const { error } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1 });
      checks.supabase = error ? "error" : "ok";
      if (error) healthy = false;
    } catch {
      checks.supabase = "error";
      healthy = false;
    }

    const status = healthy ? 200 : 503;
    res.status(status).json({ status: healthy ? "ok" : "degraded", version: appVersion, checks, timestamp: Date.now() });
  });

  // Routes
  app.use("/api/auth", authRouter);
  app.use("/api", publicRouter);
  app.use("/api/public", subscribersRouter); // public marketing signup (no auth)
  app.use("/api/public/squares", squaresPublicRouter); // invite preview (no auth; hidden-launch gate inside)
  app.use("/", subscriberPagesRouter);       // /confirm + /unsubscribe pages (before SPA catch-all)
  app.use("/api", leaguesRouter);
  app.use("/api", adminRouter);
  app.use("/api", commissionerRouter);
  app.use("/api/trades", tradesRouter);
  app.use("/api/wire-list", wireListRouter);
  app.use("/api/meeting", meetingRouter);
  app.use("/api", transactionsRouter);
  app.use("/api", standingsRouter);
  app.use("/api", archiveRouter);
  app.use("/api/leagues", rulesRouter);
  app.use("/api/auction", auctionRouter);
  app.use("/api/draft", draftRouter);
  app.use("/api", testSportsApiRouter);
  app.use("/api/matchups", matchupsRouter);
  app.use("/api/teams", teamsRouter);
  app.use(rosterRouter);
  app.use('/api/roster', rosterImportRouter);
  app.use('/api', keeperPrepRouter);
  app.use('/api/periods', periodsRouter);
  app.use('/api/seasons', seasonsRouter);
  app.use('/api/players', playersRouter);
  app.use('/api', playerDataRouter);
  app.use("/api", franchiseRouter);
  app.use("/api/mlb", mlbFeedRouter);
  // todo #115: GET /api/leagues/:leagueId/awards?weekKey=...
  app.use("/api/leagues", awardsRouter);
  app.use("/api/leagues", scoringRouter);
  app.use("/api", reportsRouter);
  app.use("/api/ai", aiRouter);
  app.use("/api/watchlist", watchlistRouter);
  app.use("/api/trading-block", tradingBlockRouter);
  app.use("/api/board", boardRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api", profilesRouter);
  app.use("/api/sessions", sessionsRouter);
  app.use("/api/squares", squaresRouter);

  // ─── Background jobs ─────────────────────────────────────────────────────
  // The database is billed by the hour it is awake and sleeps after a few idle
  // minutes, so no job may query it just to find there is nothing to do. Each
  // one first asks something held in memory: the season dates (seasonCalendar),
  // the next waiver deadline (wireListAutoLock), or recent use (backgroundWork).
  const isMonday = () => new Date().getUTCDay() === 1;

  // Daily MLB player sync at 5:00 AM PT (12:00 UTC during PDT, 13:00 UTC during PST)
  // Using 12:00 UTC as a reasonable default for PT mornings
  // With no season on or coming up: Mondays only.
  cron.schedule('0 12 * * *', async () => {
    if (currentPhase() === "off-season" && !isMonday()) return;
    const season = new Date().getFullYear();
    await runTrackedJob(JOB_PLAYER_SYNC, async () => {
      const result = await syncAllPlayers(season);
      logger.info({ created: result.created, updated: result.updated, teams: result.teams, teamChanges: result.teamChanges.length }, "Scheduled MLB player sync complete");

      // Update position eligibility based on fielding stats.
      // OGBA rule: 3+ games at a position qualifies. When multi-league support lands,
      // read per-league threshold from LeagueRule(position_eligibility_gp) and run per league.
      const { syncPositionEligibility } = await import("./features/players/services/mlbSyncService.js");
      const posResult = await syncPositionEligibility(season, 3);
      logger.info({ updated: posResult.updated, unchanged: posResult.unchanged }, "Scheduled position eligibility sync complete");

      return { rowsWritten: result.created + result.updated };
    }, { expectsRows: true });
  });
  logger.info({}, "Scheduled daily MLB player sync at 12:00 UTC (~5 AM PT)");

  // Daily category snapshot at 4:00 AM PT (11:00 UTC) — between roster sync
  // (12:00 UTC) and stats sync (13:00 UTC). Persists each team's per-category
  // value + rank + rank-points so CategoryStandingsView can render true
  // day-over-day deltas. See docs/plans/2026-04-28-server-enhancements-post-aurora.md
  // (Gap 2). Idempotent — re-runs upsert into the same row.
  cron.schedule('0 11 * * *', async () => {
    if (currentPhase() !== "in-season") return;
    logger.info({}, "Starting scheduled category daily snapshot");
    await runTrackedJob(JOB_CATEGORY_SNAPSHOT, async () => {
      const result = await snapshotAllActiveLeaguesCategoryDaily();
      logger.info(result, "Category daily snapshot complete");
      return { rowsWritten: Number((result as { snapshotted?: number })?.snapshotted ?? 0) };
    }, { expectsRows: true });
  });
  logger.info({}, "Scheduled category daily snapshot at 11:00 UTC (~4 AM PT)");

  // Player stats sync — runs 4× daily to keep standings within ~4 hours of live scoring:
  //   13:00 UTC (9 AM EDT)  — morning baseline, 1 hr after player roster sync
  //   18:00 UTC (2 PM EDT)  — after day games have started
  //   22:00 UTC (6 PM EDT)  — day games done, before evening games
  //   02:00 UTC (10 PM EDT) — East Coast night games wrapping up
  async function runStatsSyncJob() {
    if (!isPeriodStatsNeeded()) return;
    // expectsRows: an active-period sync that writes nothing means the MLB
    // fetch failed or the circuit breaker is open — a failure, not a success
    // (todo #299). runTrackedJob records the attempt either way and never
    // rethrows into node-cron.
    await runTrackedJob(JOB_STATS_SYNC, () => syncAllActivePeriods(), { expectsRows: true });
  }
  // Dead-man's switch (todo #299) — hourly in season, otherwise once a day at
  // 04:07 UTC, next to the 04:15 purge so both use one database wake-up. The
  // jobs it expects follow the season too, so a sleeping job is not an alarm. Asks the JobRun table whether every
  // expected ingestion job has had a SUCCESSFUL run inside its window, and emails
  // on drift. Keyed on success, never on execution: a job failing every five
  // minutes has run very recently and is still completely broken.
  //
  // Email rather than errorBuffer because errorBuffer is a 100-entry in-memory
  // ring wiped on restart — it loses exactly the alert a crash-looping process
  // would raise. Silent by design when everything is healthy.
  cron.schedule("7 * * * *", async () => {
    if (currentPhase() !== "in-season" && new Date().getUTCHours() !== 4) return;
    try {
      // Safety net for work written by a script or another process, which
      // raises no signal here.
      const { wakeOutboxDrainer } = await import("./lib/outboxDrainer.js");
      await refreshSeasonCalendar();
      await rearmWireListAutoLock();
      wakeOutboxDrainer();

      const since = new Date(Date.now() - JOB_RUN_LOOKBACK_MS);
      const runs = await prisma.jobRun.findMany({
        where: { finishedAt: { gte: since } },
        select: { job: true, finishedAt: true, ok: true },
      });
      const stale = findStaleJobs(runs, currentExpectations(), new Date());

      // Same tick, two more end-state checks on the outbox (2026-08-31).
      // Both exist because trusting that an event was enqueued, or that a
      // failed event would retry, silently lost real money.
      const { sweepMissingFeeReconciles, findStuckOutboxEvents } = await import("./lib/outboxDrainer.js");
      try {
        // A period closed outside PATCH /periods/:id never enqueues a fee
        // reconcile. Sweep the end state so it still gets billed.
        await sweepMissingFeeReconciles();
      } catch (err) {
        logger.error({ error: String(err) }, "Missing-fee-reconcile sweep failed");
      }

      // Events past MAX_ATTEMPTS are invisible to the drainer forever. They
      // must alarm, not sit quietly like rows 1 and 2 did for two months.
      let stuck: Awaited<ReturnType<typeof findStuckOutboxEvents>> = [];
      try {
        stuck = await findStuckOutboxEvents();
        if (stuck.length > 0) {
          logger.error({ stuck: stuck.map((e) => ({ id: e.id, kind: e.kind, attempts: e.attempts })) },
            "Outbox events have exhausted their retries and will never run again");
        }
      } catch (err) {
        logger.error({ error: String(err) }, "Stuck-outbox check failed");
      }

      // IL log drift (todo #310). A stash missing from RosterSlotEvent is an
      // unbillable stint — real money never charged. Four such stints were
      // sitting in prod when this check was written, two of which manual
      // inspection had missed entirely.
      let drift: Awaited<ReturnType<typeof import("./lib/outboxDrainer.js").findIlLogDriftAll>> = [];
      try {
        const { findIlLogDriftAll } = await import("./lib/outboxDrainer.js");
        drift = await findIlLogDriftAll();
        const unbillable = drift.filter((d) => d.missingFrom === "RosterSlotEvent");
        if (drift.length > 0) {
          logger.error({ total: drift.length, unbillable: unbillable.length, sample: drift.slice(0, 10) },
            "IL logs disagree — stints missing from the billing log are never charged");
        }
      } catch (err) {
        logger.error({ error: String(err) }, "IL log drift check failed");
      }

      if (stale.length === 0 && stuck.length === 0 && drift.length === 0) return;

      logger.error({ stale }, "Dead-man's switch: ingestion jobs are not completing");
      const to = process.env.ALERT_EMAIL_TO;
      if (!to) {
        logger.warn({}, "ALERT_EMAIL_TO unset — stale-job alert logged only, not emailed");
        return;
      }
      const { sendStaleJobAlertEmail } = await import("./lib/emailService.js");
      await sendStaleJobAlertEmail({
        to,
        stale: [
          ...stale.map((x) => ({ job: x.job, hoursSince: x.hoursSince, reason: x.reason })),
          ...stuck.map((e) => ({
            job: `outbox #${e.id} (${e.kind})`,
            hoursSince: null,
            reason: `exhausted ${e.attempts} attempts — will never retry`,
          })),
          ...(drift.length > 0
            ? [{
                job: "IL log drift",
                hoursSince: null,
                reason: `${drift.length} event(s) disagree between TransactionEvent and RosterSlotEvent; ` +
                  `${drift.filter((d) => d.missingFrom === "RosterSlotEvent").length} unbillable stint(s)`,
              }]
            : []),
        ],
      });
    } catch (err) {
      logger.error({ error: String(err) }, "Dead-man's switch check failed");
    }
  });
  logger.info({}, "Scheduled ingestion dead-man's switch hourly at :07 (off-season: daily at 04:07 UTC)");

  // Nightly audit of EVERY closed period against the MLB record (todo #301).
  // The 14:00 reconciler only looks back 5 days, so a late MLB scoring revision
  // to an older period freezes into stored PSP permanently — Period 4 carried
  // Manaea at ER 17 while three sources said 14, and nothing was watching.
  //
  // ALERT-ONLY: never re-syncs. A just-closed period can be healed silently; an
  // old period's standings have been seen and acted on by owners, so drift there
  // is reported and a human decides. 03:20 UTC — after the 02:00 stats sync.
  // Off-season the stored stats can't change, so Mondays only.
  cron.schedule("20 3 * * *", async () => {
    if (currentPhase() !== "in-season" && !isMonday()) return;
    await runTrackedJob(JOB_CLOSED_PERIOD_AUDIT, async () => {
      const { auditAllClosedPeriods } = await import("./features/players/services/mlbStatsSyncService.js");
      const { summarizeClosedPeriodAudit } = await import("./features/players/services/closedPeriodAudit.js");
      const entries = await auditAllClosedPeriods();
      const sum = summarizeClosedPeriodAudit(entries);

      if (!sum.needsAttention) {
        logger.info({ checked: sum.checked }, "Closed-period audit: all periods match the MLB record");
        return { rowsWritten: sum.checked };
      }

      logger.error(
        { checked: sum.checked, drifted: sum.drifted, unchecked: sum.unchecked, totalMismatches: sum.totalMismatches },
        "Closed-period audit: stored stats disagree with the MLB record",
      );

      const to = process.env.ALERT_EMAIL_TO;
      if (to) {
        const { sendStaleJobAlertEmail } = await import("./lib/emailService.js");
        await sendStaleJobAlertEmail({
          to,
          stale: [
            ...sum.drifted.map((d) => ({
              job: `${d.periodName} (id ${d.periodId})`,
              hoursSince: null,
              reason: `${d.mismatches} player(s) disagree with the MLB record`,
            })),
            ...sum.unchecked.map((d) => ({
              job: `${d.periodName} (id ${d.periodId})`,
              hoursSince: null,
              reason: "could not be checked — MLB unreachable (not a pass)",
            })),
          ],
        });
      }
      // expectsRows counts periods CHECKED, so a sweep that reached nothing fails.
      return { rowsWritten: sum.checked };
    }, { expectsRows: true });
  });
  logger.info({}, "Scheduled closed-period MLB audit nightly at 03:20 UTC");

  cron.schedule('0 13 * * *', runStatsSyncJob);
  cron.schedule('0 18 * * *', runStatsSyncJob);
  cron.schedule('0 22 * * *', runStatsSyncJob);
  cron.schedule('0 2 * * *',  runStatsSyncJob);
  logger.info({}, "Scheduled player stats sync at 13:00, 18:00, 22:00, 02:00 UTC (4× daily)");

  // Stats integrity reconciliation (ADR-014, todo #287) — re-fetches recently
  // closed periods from the MLB API, diffs against stored PSP, auto-heals via
  // re-sync, and alerts on persistent drift. Catches boundary edits, late MLB
  // stat corrections, and missed syncs that would otherwise stay silent forever
  // (precedent: P1 carried April 19's games for seven weeks).
  cron.schedule('0 14 * * *', async () => {
    if (currentPhase() !== "in-season") return;
    // expectsRows: false — a reconciler finding no drift legitimately heals
    // nothing. Zero here is the healthy case, not a silent failure.
    await runTrackedJob(JOB_RECONCILE, async () => {
      const entries = await reconcileRecentlyClosedPeriods();
      logger.info({ entries }, "Stats integrity reconciliation complete");
      return { rowsWritten: Array.isArray(entries) ? entries.length : Number(entries ?? 0) };
    }, { expectsRows: false });
  });
  logger.info({}, "Scheduled stats integrity reconciliation at 14:00 UTC (daily)");

  // Daily per-day stats sync at 6:30 AM PT (13:30 UTC) — for date-aware stats attribution
  cron.schedule('30 13 * * *', async () => {
    if (!isDailyStatsNeeded()) return;
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = yesterday.toISOString().split("T")[0];
    await runTrackedJob(JOB_DAILY_STATS, async () => {
      const r = await syncDailyStats(dateStr);
      logger.info({ dateStr, ...r }, "Daily stats sync (per-day) complete");
      return { rowsWritten: r.synced };
    }, { expectsRows: true });
  });
  logger.info({}, "Scheduled daily per-day stats sync at 13:30 UTC (~6:30 AM PT)");

  // Weekly AAA prospects sync: Monday 14:00 UTC (~7 AM PT)
  // 2hrs after daily MLB sync to avoid Player table write conflicts
  cron.schedule('0 14 * * 1', async () => {
    const season = new Date().getFullYear();
    await runTrackedJob(JOB_AAA_PROSPECTS, async () => {
      const result = await syncAAARosters(season);
      logger.info(result, "AAA prospects sync complete");
      const r = result as { created?: number; updated?: number };
      return { rowsWritten: Number(r?.created ?? 0) + Number(r?.updated ?? 0) };
    }, { expectsRows: true });
  });
  logger.info({}, "Scheduled weekly AAA prospects sync (Monday 14:00 UTC)");

  // Every 15 min: close sessions idle > 30 min (plan R12).
  // pg_try_advisory_lock keeps this safe under multi-instance deploys.
  cron.schedule("*/15 * * * *", async () => {
    if (!isSessionSweepNeeded()) return;
    const startedAt = Date.now();
    try {
      const lockKey = ADVISORY_LOCKS.sessionPurge;
      const locked = await prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${lockKey}) as locked`;
      if (!locked[0]?.locked) return;
      try {
        const result = await prisma.$executeRaw`
          UPDATE "UserSession"
          SET "endedAt" = "lastSeenAt",
              "durationSec" = EXTRACT(EPOCH FROM ("lastSeenAt" - "startedAt"))::int,
              "endReason" = 'sweeper'
          WHERE "endedAt" IS NULL
            AND "lastSeenAt" < now() - interval '30 minutes'
        `;
        if (result > 0) {
          logger.info({ closed: result }, "Idle session sweeper closed sessions");
        }
        sessionSweepDone(startedAt);
      } finally {
        await prisma.$queryRaw`SELECT pg_advisory_unlock(${lockKey})`;
      }
    } catch (err) {
      logger.error({ error: String(err) }, "Session sweeper failed");
    }
  });
  logger.info({}, "Scheduled idle session sweeper every 15 minutes while people are using the app");

  // Daily 04:15 UTC: data retention on UserSession (plan R8).
  //   • `ipRaw` (full IP) is only kept for a 7-day fraud window, then nulled.
  //   • Whole rows are deleted after 90 days — `ipTruncated` and `ipHash`
  //     are enough for long-term analytics without storing individual rows.
  // Advisory lock keeps this safe under multi-instance Railway deploys.
  cron.schedule("15 4 * * *", async () => {
    try {
      const lockKey = ADVISORY_LOCKS.userMetricsPurge;
      const locked = await prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${lockKey}) as locked`;
      if (!locked[0]?.locked) return;
      try {
        const ipPurged = await prisma.$executeRaw`
          UPDATE "UserSession"
          SET "ipRaw" = NULL
          WHERE "ipRaw" IS NOT NULL
            AND "startedAt" < now() - interval '7 days'
        `;
        const rowsDeleted = await prisma.$executeRaw`
          DELETE FROM "UserSession"
          WHERE "startedAt" < now() - interval '90 days'
        `;
        if (ipPurged > 0 || rowsDeleted > 0) {
          logger.info(
            { ipPurged, rowsDeleted },
            "Daily UserSession retention purge complete",
          );
        }
      } finally {
        await prisma.$queryRaw`SELECT pg_advisory_unlock(${lockKey})`;
      }
    } catch (err) {
      logger.error({ error: String(err) }, "UserSession retention purge failed");
    }
  });
  logger.info({}, "Scheduled daily UserSession retention purge at 04:15 UTC (7d ipRaw, 90d rows)");

  // --- 1. Static Assets (Frontend) ---
  // Resolve path to client/dist relative to this file (server/src/index.ts -> server/src -> server -> root -> client/dist)
  // Or more robustly: server/src/index.ts is compiled to server/src/index.js (usually?) or run via tsx.
  // We'll assume process.cwd() is server root or repo root. Let's send a safer path.
  // If running from 'server' dir: ../client/dist
  // If running from root: ./client/dist
  const clientDistPath = path.resolve(process.cwd(), '../client/dist');
  
  // Service worker must NEVER be long-cached — browsers need to detect updates
  const serveSWNocache = (basePath: string) => {
    const swPath = path.join(basePath, 'sw.js');
    if (fs.existsSync(swPath)) {
      app.get('/sw.js', (_req, res) => {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('CDN-Cache-Control', 'no-store'); // Cloudflare-specific: never cache at edge
        res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store'); // Cloudflare alt header
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.sendFile(swPath);
      });
    }
  };

  if (fs.existsSync(clientDistPath)) {
    logger.info({ path: clientDistPath }, "Serving static frontend assets");
    serveSWNocache(clientDistPath);
    app.use('/style-bible', express.static(path.join(clientDistPath, 'style-bible'), { maxAge: 0, index: 'index.html' }));
    app.use(express.static(clientDistPath, { maxAge: '1y', immutable: true, index: false }));
  } else {
    // try alternative (repo root)
    const altPath = path.resolve(process.cwd(), 'client/dist');
    if (fs.existsSync(altPath)) {
        logger.info({ path: altPath }, "Serving static frontend assets (alt path)");
        serveSWNocache(altPath);
        app.use('/style-bible', express.static(path.join(altPath, 'style-bible'), { maxAge: 0, index: 'index.html' }));
        app.use(express.static(altPath, { maxAge: '1y', immutable: true, index: false }));
    } else {
       logger.warn({ checked: [clientDistPath, altPath] }, "⚠️ Frontend build not found. API mode only.");
    }
  }

  // --- 2. 404 Handler for API routes (Keep this Strict) ---
  app.use("/api/*", (req, res) => {
    res.status(404).json({ error: "API endpoint not found", requestId: req.requestId });
  });

  // --- 3. Typed RosterRuleError → HTTP status mapper ---
  // Must run BEFORE the 500 handler below. Maps domain errors from roster-rule
  // guards and the new roster-moves auth middleware to appropriate HTTP status
  // codes. Without this, thrown RosterRuleErrors would fall through to the 500
  // handler — the plan's "server returns 403 FORBIDDEN" contract depends on
  // this mapping existing and being reached before the 500 fallback.
  //
  // Route handlers can still rescue `isRosterRuleError` inline and return a
  // specific response shape if they need it — but as of this file's ship
  // date, that's no longer necessary. Throwing the typed error is enough.
  const ROSTER_RULE_STATUS: Record<RosterRuleErrorCode, number> = {
    GHOST_IL: 400,
    IL_SLOT_FULL: 400,
    NOT_MLB_IL: 400,
    POSITION_INELIGIBLE: 400,
    ROSTER_CAP: 400,
    DROP_REQUIRED: 400,
    MLB_IDENTITY_MISSING: 400,
    MLB_FEED_UNAVAILABLE: 503,
    SEASON_NOT_IN_PROGRESS: 400,
    IL_UNKNOWN_PLAYER: 400,
    INVALID_EFFECTIVE_DATE: 400,
    IDOR: 404,
    NOT_ON_IL: 400,
    OWNERSHIP_CONFLICT: 409,
    NOT_AUTHORIZED: 403,
    NOT_TEAM_OWNER: 403,
    NO_LEGAL_ASSIGNMENT: 400,
    ELIGIBILITY_LOST_MID_OPERATION: 409,
    INVALID_SLOT_CHANGE: 400,
  };

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!isRosterRuleError(err)) return next(err);
    const status = ROSTER_RULE_STATUS[err.code] ?? 400;
    const requestId = req.requestId ?? "unknown";
    // Log at info level — these are expected denials, not server bugs. Admins
    // can still pull them from stdout via request-id correlation.
    logger.info(
      { code: err.code, status, metadata: err.metadata, path: req.path, method: req.method, requestId, userId: req.user?.id },
      "RosterRuleError",
    );
    return res.status(status).json({
      error: err.message,
      code: err.code,
      requestId,
      ref: `ERR-${requestId}`,
    });
  });

  // --- 4. Global 500 Error Handler (catches everything else) ---
  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    const requestId = req.requestId ?? "unknown";
    const ref = `ERR-${requestId}`;

    // 1. Log (unchanged — logs remain the compliance source of truth)
    logger.error(
      { error: message, stack, ref, path: req.path, method: req.method, requestId, userId: req.user?.id },
      "Unhandled error",
    );

    // 2. Push to in-memory ring buffer for the admin dashboard
    errorBuffer.push({
      ref,
      requestId,
      message,
      stack: stack ? stack.slice(0, 4096) : null,
      path: req.path,
      method: req.method,
      userId: req.user?.id ?? null,
      userEmail: req.user?.email ?? null,
      statusCode: 500,
      timestamp: new Date().toISOString(),
    });

    // 3. Response envelope: everyone gets ref + requestId; admins get `detail`.
    const body: { error: string; requestId: string; ref: string; detail?: string } = {
      error: "Internal Server Error",
      requestId,
      ref,
    };
    if (req.user?.isAdmin === true) {
      body.detail = message;
    }
    res.status(500).json(body);
  });

  // --- 3. SPA Catch-All (For React Routing) ---
  // If it's not an API route and not a static file, serve index.html
  app.get("*", (req, res) => {
     // Try primary path
     let index = path.join(clientDistPath, 'index.html');
     if (!fs.existsSync(index)) {
         index = path.join(process.cwd(), 'client/dist/index.html');
     }

     if (fs.existsSync(index)) {
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(index);
     } else {
        res.status(404).send("FBST UI not built or found.");
     }
  });

  // Determine if we should use HTTPS locally
  let server: import("http").Server | import("https").Server;
  const keyPath = path.resolve(process.cwd(), "certs", "key.pem");
  const certPath = path.resolve(process.cwd(), "certs", "cert.pem");

  const onListen = async () => {
    const protocol = fs.existsSync(keyPath) ? "HTTPS" : "HTTP";
    logger.info({ port: PORT, protocol }, `🔥 FBST server listening on 0.0.0.0 (${protocol})`);

    // Attach Auction WebSocket server to the HTTP server
    wss = attachAuctionWs(server);

    // Restart the clocks of any auction that was live when the server went
    // down (timers live only in memory).
    rehydrateLiveAuctions()
      .then((ids) => { if (ids.length) logger.info({ leagueIds: ids }, "Reloaded live auctions"); })
      .catch((err) => logger.error({ error: String(err) }, "Reloading live auctions failed"));

    // Attach Snake Draft WebSocket server to the HTTP server
    attachDraftWs(server);

    // Start the OutboxEvent drainer for IL fee reconciliation + any future
    // post-commit durable side effects (Phase 3 of roster-rules plan).
    const { startOutboxDrainer } = await import("./lib/outboxDrainer.js");
    startOutboxDrainer();

    await refreshSeasonCalendar();
    currentPhase(); // logs which jobs are awake
    await rearmWireListAutoLock();
  };

  let wss: import("ws").WebSocketServer | null = null;

  const isDev = process.env.NODE_ENV === "development";
  const hasCerts = fs.existsSync(keyPath) && fs.existsSync(certPath);

  // Hardened: Always use HTTP for local development and Production (Render/Heroku handles SSL termination).
  // Only use HTTPS if specifically configured via env var or similar, but for now, default to HTTP.
  if (isDev || process.env.NODE_ENV === "production") {
    server = app.listen(PORT, "0.0.0.0", onListen);
    logger.info({ port: PORT }, `🚀 Server started on port ${PORT} (HTTP)`);
  } else if (hasCerts) {
    const options = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    };
    server = https.createServer(options, app).listen(PORT, "0.0.0.0", onListen);
  } else {
    server = app.listen(PORT, "0.0.0.0", onListen);
  }

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      logger.error({ port: PORT }, 'Port already in use');
      process.exit(1);
    }
    logger.error({ error: String(err) }, 'Server listen error');
    process.exit(1);
  });

  // Graceful shutdown
  function shutdown(signal: string) {
    logger.info({ signal }, "Shutdown signal received");
    if (wss) wss.close();
    stopWireListAutoLock();
    server.close(() => {
      prisma.$disconnect().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 55_000); // 5s margin before Render's 60s SIGKILL
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((e) => {
  console.error("Fatal server startup error:", e);
  process.exit(1);
});
