// Removes a season that was set up but never played, with its periods and the
// stat rows the nightly sync computed for them.
//
// Written for OGBA league 1's 2026 season (id 13): a first setup made two days
// before the real 2026 league (20). Its periods never ran (Period 1 has said
// "active" since March, so the sync keeps rewriting its player stats), and it
// keeps league 1 "unfinished". Closing those periods the normal way would run
// the period-close jobs (IL fees), which is wrong for a season nobody played.
//
// Dry run by default: prints what it would remove and every reason it would
// refuse. Nothing is written without --apply.
//
//   cd server
//   ./scripts/with-prod-db.sh npx tsx src/scripts/remove-leftover-season.ts --league=1 --season=13
//   ./scripts/with-prod-db.sh npx tsx src/scripts/remove-leftover-season.ts --league=1 --season=13 --apply --by=<your user id>
//
// Refuses when: the season isn't that league's, it or any period is finished, any
// money, meeting, matchup or board row points at a period, a team-stat row
// belongs to another league's team, or it is the league's only season.
import { prisma } from "../db/prisma.js";

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}
function intArg(name: string): number | undefined {
  const v = arg(name);
  if (v == null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} must be a positive whole number`);
  return n;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const leagueId = intArg("league");
  const seasonId = intArg("season");
  const by = intArg("by");
  if (!leagueId || !seasonId) throw new Error("usage: --league=<id> --season=<id> [--apply --by=<admin user id>]");

  const season = await prisma.season.findUnique({
    where: { id: seasonId },
    include: { periods: { orderBy: { startDate: "asc" } }, league: { select: { id: true, name: true, season: true } } },
  });
  if (!season) throw new Error(`season ${seasonId} not found`);

  const periodIds = season.periods.map((p) => p.id);
  const [teamStats, foreignTeamStats, playerStats, money, meetings, matchups, boardCards, otherSeasons] = [
    await prisma.teamStatsPeriod.count({ where: { periodId: { in: periodIds } } }),
    await prisma.teamStatsPeriod.count({ where: { periodId: { in: periodIds }, team: { leagueId: { not: season.leagueId } } } }),
    await prisma.playerStatsPeriod.count({ where: { periodId: { in: periodIds } } }),
    await prisma.financeLedger.count({ where: { periodId: { in: periodIds } } }),
    await prisma.meetingSession.count({ where: { periodId: { in: periodIds } } }),
    await prisma.matchup.count({ where: { periodId: { in: periodIds } } }),
    await prisma.boardCard.count({ where: { periodId: { in: periodIds } } }),
    await prisma.season.count({ where: { leagueId: season.leagueId, id: { not: seasonId } } }),
  ];

  console.log(`League ${season.league.id} "${season.league.name}" (${season.league.season}), season ${season.id}: ${season.year} ${season.status}`);
  for (const p of season.periods) {
    console.log(`  period ${p.id} ${p.name}: ${p.status} ${p.startDate.toISOString().slice(0, 10)}..${p.endDate.toISOString().slice(0, 10)}`);
  }
  console.log(`  team-stat rows ${teamStats}, player-stat rows ${playerStats}`);

  const refusals: string[] = [];
  if (season.leagueId !== leagueId) refusals.push(`season ${seasonId} belongs to league ${season.leagueId}, not ${leagueId}`);
  if (season.status === "COMPLETED") refusals.push("the season is marked finished: it was played");
  const done = season.periods.filter((p) => p.status === "completed");
  if (done.length) refusals.push(`${done.length} period(s) are completed: this season was played`);
  if (foreignTeamStats) refusals.push(`${foreignTeamStats} team-stat row(s) belong to another league's teams`);
  if (money) refusals.push(`${money} money row(s) point at these periods`);
  if (meetings) refusals.push(`${meetings} meeting row(s) point at these periods`);
  if (matchups) refusals.push(`${matchups} matchup row(s) point at these periods`);
  if (boardCards) refusals.push(`${boardCards} board card(s) point at these periods`);
  if (otherSeasons === 0) refusals.push("it is the league's only season");
  if (refusals.length) {
    console.log("\nREFUSING:");
    for (const r of refusals) console.log(`  - ${r}`);
    process.exitCode = 1;
    return;
  }

  if (!apply) {
    const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true, name: true }, orderBy: { id: "asc" } });
    console.log(`\nDRY RUN: would remove ${playerStats} player-stat rows, ${teamStats} team-stat rows, ${periodIds.length} periods and season ${seasonId}.`);
    console.log(`Re-run with --apply --by=<your user id>. Admins: ${admins.map((a) => `${a.id} ${a.name ?? ""}`.trim()).join(", ")}`);
    return;
  }

  if (!by) throw new Error("--apply needs --by=<your user id> for the audit log");
  const actor = await prisma.user.findUnique({ where: { id: by }, select: { isAdmin: true } });
  if (!actor?.isAdmin) throw new Error(`--by=${by} is not an admin`);

  // One connection in prod: every query in the transaction uses tx, one at a time.
  const removed = await prisma.$transaction(async (tx) => {
    const ps = await tx.playerStatsPeriod.deleteMany({ where: { periodId: { in: periodIds } } });
    const ts = await tx.teamStatsPeriod.deleteMany({ where: { periodId: { in: periodIds } } });
    const pe = await tx.period.deleteMany({ where: { id: { in: periodIds }, seasonId } });
    await tx.season.delete({ where: { id: seasonId } });
    await tx.auditLog.create({
      data: {
        userId: by,
        action: "REMOVE_LEFTOVER_SEASON",
        resourceType: "Season",
        resourceId: String(seasonId),
        metadata: { leagueId, year: season.year, periodIds, playerStats: ps.count, teamStats: ts.count, periods: pe.count },
      },
    });
    return { ps: ps.count, ts: ts.count, pe: pe.count };
  });

  console.log(`\nAPPLIED: removed ${removed.ps} player-stat rows, ${removed.ts} team-stat rows, ${removed.pe} periods and season ${seasonId}.`);
  console.log("League pages may show the old season for up to a couple of minutes (cache), or bounce Railway.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
