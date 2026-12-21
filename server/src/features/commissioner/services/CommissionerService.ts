import { prisma } from "../../../db/prisma.js";
import { logger } from "../../../lib/logger.js";
import { norm, slugify } from "../../../lib/utils.js";
import { assertPlayerAvailable } from "../../../lib/rosterGuard.js";
import { rosterSlotFor } from "../../../lib/positionInherit.js";
import { resolveEffectiveDate, assertNoOwnershipConflict } from "../../../lib/rosterWindow.js";
import { AuctionImportService } from "../../auction/services/auctionImport.js";
import { DEFAULT_RULES } from "../../../lib/sportConfig.js";
import { sendInviteEmail } from "../../../lib/emailService.js";
import { invalidateLeagueRules } from "../../../lib/leagueRuleCache.js";
import { SCORABLE_CATEGORIES, normalizeCategoryKey } from "../../../lib/leagueCategories.js";
import { incrementRosterVersion, incrementRosterVersions } from "../../../lib/rosterVersion.js";

const auctionImportService = new AuctionImportService();

/** Categories editable at any time, regardless of the season rules lock. */
const MUTABLE_ANY_TIME_CATEGORIES = new Set<string>(["transactions", "meeting"]);

const TRADE_WINDOW_VALUES = new Set(["anytime", "meeting_day"]);

const MEETING_RULE_VALUES: Record<string, { label: string; values: string[] }> = {
  live: { label: "Owners enter own moves at the meeting", values: ["true", "false"] },
  turn_seconds: { label: "Clock per turn", values: ["60", "120", "180"] },
  can_add_time: { label: "You can add time", values: ["true", "false"] },
  overtime_fee: { label: "Penalty for going over", values: ["0", "1", "5"] },
};

/** Thrown by assertValidRuleValue; routes map it to HTTP 400. */
export class InvalidRuleValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRuleValueError";
  }
}

/** Throws if the value is not allowed for transactions.trade_window, a meeting rule, or scoring category lists; no-op for other rules. */
export function assertValidRuleValue(category: string, key: string, value: string): void {
  if (category === "transactions" && key === "trade_window" && !TRADE_WINDOW_VALUES.has(value)) {
    throw new InvalidRuleValueError("When trades are allowed must be anytime or meeting_day");
  }
  if (category === "scoring" && (key === "hitting_stats" || key === "pitching_stats")) {
    const label = key === "hitting_stats" ? "Hitting" : "Pitching";
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
    if (!Array.isArray(parsed) || !parsed.every((k) => typeof k === "string")) {
      throw new InvalidRuleValueError(`${label} must be a list of categories`);
    }
    const allowed = SCORABLE_CATEGORIES.filter((c) => c.group === (key === "hitting_stats" ? "H" : "P")).map((c) => c.key);
    if (parsed.some((k) => !allowed.includes(normalizeCategoryKey(k)))) {
      throw new InvalidRuleValueError(`${label} categories can only include ${allowed.join(", ")}`);
    }
  }
  if (category === "meeting") {
    const rule = MEETING_RULE_VALUES[key];
    if (rule && !rule.values.includes(value)) {
      throw new InvalidRuleValueError(`${rule.label} must be one of ${rule.values.join(", ")}`);
    }
  }
}

/** Thrown by assertRulesEditable; routes map it to HTTP 403. */
export class RulesLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RulesLockedError";
  }
}

/**
 * Rule keys introduced after leagues were first seeded. getRules backfills
 * ONLY these. Never backfill other defaults: categories like payouts/bonuses
 * are read whole, so a silently inserted row could change money math.
 */
export const BACKFILL_RULE_KEYS: ReadonlyArray<{ category: string; key: string }> = [
  { category: "transactions", key: "trade_window" },
  { category: "meeting", key: "live" },
  { category: "meeting", key: "turn_seconds" },
  { category: "meeting", key: "can_add_time" },
  { category: "meeting", key: "overtime_fee" },
];

export class CommissionerService {
  /**
   * League Management
   */
// ... existing methods ...
  /**
   * Rules Management
   */
  async createLeague(data: {
    name: string;
    season: number;
    draftMode: "AUCTION" | "DRAFT";
    draftOrder?: "SNAKE" | "LINEAR";
    scoringFormat?: string;
    isPublic: boolean;
    publicSlug?: string;
    copyFromLeagueId?: number;
    creatorUserId: number;
  }) {
    const {
      name,
      season,
      draftMode,
      draftOrder,
      scoringFormat,
      isPublic,
      publicSlug: publicSlugInput,
      copyFromLeagueId,
      creatorUserId,
    } = data;

    const baseSlug = slugify(publicSlugInput || `${name}-${season}`);
    const publicSlug = isPublic ? baseSlug : null;

    // 1. Resolve or create Franchise
    let franchiseId: number;
    if (copyFromLeagueId && copyFromLeagueId > 0) {
      // Reuse the source league's franchise
      const source = await prisma.league.findUnique({
        where: { id: copyFromLeagueId },
        select: { franchiseId: true },
      });
      if (source) {
        franchiseId = source.franchiseId;
      } else {
        // Source not found — create new franchise
        const franchise = await prisma.franchise.create({
          data: { name, isPublic },
        });
        franchiseId = franchise.id;
      }
    } else {
      // Always create a new franchise for self-service creation to prevent
      // privilege escalation via name collision (User B's league under User A's org)
      let franchiseName = name;
      const existing = await prisma.franchise.findUnique({ where: { name } });
      if (existing) {
        // Reuse it only when the creator is that franchise's commissioner (same
        // org, new season). Any other member gets a new franchise: reusing it
        // would put their league in the org and hand back the org's invite code.
        const creatorMembership = creatorUserId
          ? await prisma.franchiseMembership.findFirst({
              where: { franchiseId: existing.id, userId: creatorUserId, role: "COMMISSIONER" },
            })
          : null;
        if (creatorMembership) {
          franchiseId = existing.id;
        } else {
          // Different user — create new franchise with disambiguated name
          franchiseName = `${name} (${new Date().getFullYear()}-${Date.now().toString(36).slice(-4)})`;
          const franchise = await prisma.franchise.create({
            data: { name: franchiseName, isPublic },
          });
          franchiseId = franchise.id;
        }
      } else {
        const franchise = await prisma.franchise.create({
          data: { name, isPublic },
        });
        franchiseId = franchise.id;
      }
    }

    // 2. Create League with franchise link
    const league = await prisma.league.create({
      data: {
        name,
        season,
        draftMode,
        draftOrder: draftOrder || undefined,
        scoringFormat: scoringFormat || "ROTO",
        isPublic,
        publicSlug: publicSlug || undefined,
        franchiseId,
      },
    });

    // 3. Add Creator as Commissioner (league-level for backwards compat)
    await prisma.leagueMembership.upsert({
      where: {
        leagueId_userId: { leagueId: league.id, userId: creatorUserId },
      },
      create: {
        leagueId: league.id,
        userId: creatorUserId,
        role: "COMMISSIONER",
      },
      update: {
        role: "COMMISSIONER",
      },
    });

    // 4. Ensure FranchiseMembership for creator
    await prisma.franchiseMembership.upsert({
      where: {
        franchiseId_userId: { franchiseId, userId: creatorUserId },
      },
      create: {
        franchiseId,
        userId: creatorUserId,
        role: "COMMISSIONER",
      },
      update: {},
    });

    // 5. Create Season record in SETUP status
    try {
      await prisma.season.create({
        data: { leagueId: league.id, year: season, status: "SETUP" },
      });
    } catch (e) {
      logger.warn({ error: String(e), leagueId: league.id, season }, "Season record already exists or failed to create");
    }

    // 6. Copy Data (if requested)
    if (copyFromLeagueId && copyFromLeagueId > 0) {
      await this.copyLeagueData(league.id, copyFromLeagueId, creatorUserId);
    }

    // 7. Ensure every DEFAULT_RULES row exists. When copyFromLeagueId is set,
    // copyLeagueData has already inserted the source league's rules — those
    // values win. skipDuplicates lets this fill in anything the source lacked
    // (e.g. rules added after the source league was created). When there's
    // no copy, this is the sole seeding step for a brand-new league —
    // prevents the "new league is permanently missing a rule" footgun where
    // getRules() lazy-seed only runs on first Rules-page view.
    await prisma.leagueRule.createMany({
      data: DEFAULT_RULES.map((r) => ({ ...r, leagueId: league.id })),
      skipDuplicates: true,
    });
    invalidateLeagueRules(league.id);

    return league;
  }

  private async copyLeagueData(
    targetLeagueId: number,
    sourceLeagueId: number,
    creatorUserId: number,
  ) {
    logger.info({ sourceLeagueId, targetLeagueId }, "Copying league data");

    // 1. Copy Teams — build source→target mapping for roster copy
    const sourceTeams = await prisma.team.findMany({
      where: { leagueId: sourceLeagueId },
      include: {
        rosters: {
          where: { releasedAt: null },
          select: { playerId: true, price: true, source: true },
        },
        ownerships: { select: { userId: true } },
      },
    });

    const teamIdMap = new Map<number, number>(); // sourceTeamId → targetTeamId
    for (const t of sourceTeams) {
      try {
        const newTeam = await prisma.team.create({
          data: {
            leagueId: targetLeagueId,
            name: t.name,
            code: t.code,
            owner: t.owner,
            ownerUserId: t.ownerUserId,
            budget: t.budget,
            priorTeamId: t.id,
          },
        });
        teamIdMap.set(t.id, newTeam.id);

        // Copy TeamOwnership entries
        for (const o of t.ownerships) {
          try {
            await prisma.teamOwnership.create({
              data: { teamId: newTeam.id, userId: o.userId },
            });
          } catch {
            // Ignore duplicates or FK issues
          }
        }
      } catch (e) {
        logger.warn({ error: String(e), teamName: t.name }, "Failed to copy team");
      }
    }

    // 2. Copy Memberships
    const sourceMembers = await prisma.leagueMembership.findMany({
      where: { leagueId: sourceLeagueId },
    });
    for (const m of sourceMembers) {
      if (m.userId === creatorUserId) continue; // Already added
      try {
        await prisma.leagueMembership.create({
          data: {
            leagueId: targetLeagueId,
            userId: m.userId,
            role: m.role,
          },
        });
      } catch (e) {
        logger.warn({ error: String(e), userId: m.userId }, "Failed to copy member");
      }
    }

    // 3. Copy Rules
    const sourceRules = await prisma.leagueRule.findMany({
      where: { leagueId: sourceLeagueId },
    });
    if (sourceRules.length > 0) {
      await prisma.leagueRule.createMany({
        data: sourceRules.map((r) => ({
          leagueId: targetLeagueId,
          category: r.category,
          key: r.key,
          value: r.value,
          label: r.label,
          isLocked: false,
        })),
      });
      invalidateLeagueRules(targetLeagueId);
    }

    // 4. Copy Rosters directly from source teams using the team ID map
    // This is more reliable than populateRostersFromPriorSeason() which
    // re-discovers the source league via franchiseId + season - 1.
    // Uses createMany for batch insert (replaces N×K individual creates).
    const rosterErrors: string[] = [];
    const rosterData: { teamId: number; playerId: number; source: string; price: number; isKeeper: boolean }[] = [];

    for (const sourceTeam of sourceTeams) {
      const targetTeamId = teamIdMap.get(sourceTeam.id);
      if (!targetTeamId) continue;

      for (const roster of sourceTeam.rosters) {
        rosterData.push({
          teamId: targetTeamId,
          playerId: roster.playerId,
          source: "prior_season",
          price: roster.price,
          isKeeper: false,
        });
      }
    }

    let playersAdded = 0;
    try {
      // No assertPlayerAvailable guard here: source data is already validated,
      // and two-way players (e.g. Ohtani as DH + P) legitimately appear on 2 teams.
      const result = await prisma.roster.createMany({ data: rosterData, skipDuplicates: true });
      playersAdded = result.count;
    } catch (e) {
      const msg = `Batch roster copy failed: ${e instanceof Error ? e.message : String(e)}`;
      rosterErrors.push(msg);
      logger.warn({ error: String(e) }, "Batch roster copy failed during season copy — falling back to individual creates");

      // Fallback: try individual creates to identify which specific entries fail
      for (const entry of rosterData) {
        try {
          await prisma.roster.create({ data: entry });
          playersAdded++;
        } catch (innerErr) {
          rosterErrors.push(`teamId ${entry.teamId}, playerId ${entry.playerId}: ${innerErr instanceof Error ? innerErr.message : String(innerErr)}`);
        }
      }
    }

    logger.info(
      { targetLeagueId, sourceLeagueId, teamsCopied: teamIdMap.size, playersAdded, rosterErrors: rosterErrors.length },
      "Season copy complete",
    );
    if (rosterErrors.length > 0) {
      logger.warn({ rosterErrors }, "Roster copy errors during season copy");
    }
  }

  async addMember(
    leagueId: number,
    data: {
      userId?: number;
      email?: string;
      role: "COMMISSIONER" | "OWNER";
      invitedBy: number;
    },
  ): Promise<{ status: "added" | "invited"; membership?: any; invite?: any }> {
    const { userId: userIdRaw, email: emailRaw, role, invitedBy } = data;

    let userId: number | null = null;

    if (userIdRaw != null) {
      userId = userIdRaw;
    } else if (emailRaw) {
      const email = emailRaw.toLowerCase().trim();
      const u = await prisma.user.findUnique({ where: { email } });
      if (!u) {
        // User hasn't signed up yet — create a pending invite
        const invite = await this.createInvite(leagueId, email, role, invitedBy);
        return { status: "invited", invite };
      }
      userId = u.id;
    } else {
      throw new Error("Provide userId or email");
    }

    const league = await prisma.league.findUnique({ where: { id: leagueId } });
    if (!league) throw new Error("League not found");

    // Ensure FranchiseMembership exists (don't downgrade existing role)
    await prisma.franchiseMembership.upsert({
      where: {
        franchiseId_userId: { franchiseId: league.franchiseId, userId },
      },
      create: {
        franchiseId: league.franchiseId,
        userId,
        role,
      },
      update: {},
    });

    const membership = await prisma.leagueMembership.upsert({
      where: { leagueId_userId: { leagueId, userId } },
      create: { leagueId, userId, role },
      update: { role },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            avatarUrl: true,
            isAdmin: true,
          },
        },
      },
    });

    return { status: "added", membership };
  }

  /**
   * Create a pending invite for an email that hasn't signed up yet.
   */
  private async createInvite(
    leagueId: number,
    email: string,
    role: "COMMISSIONER" | "OWNER",
    invitedBy: number,
  ) {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30); // 30-day expiry

    const invite = await prisma.leagueInvite.upsert({
      where: { leagueId_email: { leagueId, email } },
      create: {
        leagueId,
        email,
        role,
        invitedBy,
        status: "PENDING",
        expiresAt,
      },
      update: {
        role,
        invitedBy,
        status: "PENDING",
        expiresAt,
      },
    });

    // Fire-and-forget: send invite email
    const [league, inviter] = await Promise.all([
      prisma.league.findUnique({ where: { id: leagueId }, select: { name: true } }),
      prisma.user.findUnique({ where: { id: invitedBy }, select: { name: true, email: true } }),
    ]);
    sendInviteEmail({
      to: email,
      leagueName: league?.name ?? "a fantasy league",
      role,
      inviterName: inviter?.name ?? inviter?.email ?? "A commissioner",
    }).catch(() => {}); // swallow — already logged inside sendInviteEmail

    return invite;
  }

  /**
   * Accept all pending invites for a user (called on first login).
   */
  async acceptPendingInvites(userId: number, email: string): Promise<number> {
    const pendingInvites = await prisma.leagueInvite.findMany({
      where: {
        email: email.toLowerCase().trim(),
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      include: {
        league: { select: { franchiseId: true } },
      },
    });

    if (pendingInvites.length === 0) return 0;

    let accepted = 0;
    for (const invite of pendingInvites) {
      // Create LeagueMembership
      await prisma.leagueMembership.upsert({
        where: { leagueId_userId: { leagueId: invite.leagueId, userId } },
        create: { leagueId: invite.leagueId, userId, role: invite.role },
        update: { role: invite.role },
      });

      // Create FranchiseMembership
      await prisma.franchiseMembership.upsert({
        where: {
          franchiseId_userId: {
            franchiseId: invite.league.franchiseId,
            userId,
          },
        },
        create: {
          franchiseId: invite.league.franchiseId,
          userId,
          role: invite.role,
        },
        update: {},
      });

      // Mark invite as accepted
      await prisma.leagueInvite.update({
        where: { id: invite.id },
        data: { status: "ACCEPTED" },
      });

      accepted++;
    }

    logger.info({ userId, email, accepted }, "Auto-accepted pending invites");
    return accepted;
  }

  /**
   * Get pending invites for a league.
   */
  async getInvites(leagueId: number) {
    return prisma.leagueInvite.findMany({
      where: { leagueId },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * Cancel a pending invite.
   */
  async changeMemberRole(leagueId: number, membershipId: number, role: "COMMISSIONER" | "OWNER") {
    const membership = await prisma.leagueMembership.findUnique({
      where: { id: membershipId },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    if (!membership || membership.leagueId !== leagueId) {
      throw new Error("Membership not found");
    }
    return prisma.leagueMembership.update({
      where: { id: membershipId },
      data: { role },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
  }

  async removeMember(leagueId: number, membershipId: number) {
    const membership = await prisma.leagueMembership.findUnique({
      where: { id: membershipId },
    });
    if (!membership || membership.leagueId !== leagueId) {
      throw new Error("Membership not found");
    }
    // Also remove any team ownerships for this user in this league
    await prisma.teamOwnership.deleteMany({
      where: {
        userId: membership.userId,
        team: { leagueId },
      },
    });
    return prisma.leagueMembership.delete({
      where: { id: membershipId },
    });
  }

  async cancelInvite(leagueId: number, inviteId: number) {
    const invite = await prisma.leagueInvite.findUnique({
      where: { id: inviteId },
    });
    if (!invite || invite.leagueId !== leagueId) {
      throw new Error("Invite not found");
    }
    if (invite.status !== "PENDING") {
      throw new Error("Can only cancel pending invites");
    }
    return prisma.leagueInvite.update({
      where: { id: inviteId },
      data: { status: "CANCELLED" },
    });
  }

  /**
   * Team Management
   */
  async createTeam(
    leagueId: number,
    data: {
      name: string;
      code?: string;
      owner?: string;
      budget?: number;
      priorTeamId?: number;
    },
  ) {
    const { name, code, owner, budget, priorTeamId } = data;

    return await prisma.team.create({
      data: {
        leagueId,
        name: norm(name),
        code: code ? norm(code).toUpperCase() : undefined,
        owner: owner ? norm(owner) : undefined,
        budget: budget,
        priorTeamId: priorTeamId,
      },
      include: {
        ownerUser: {
          select: {
            id: true,
            email: true,
            name: true,
            avatarUrl: true,
            isAdmin: true,
          },
        },
        ownerships: {
          include: { user: { select: { id: true, email: true, name: true } } },
        },
      },
    });
  }

  async addTeamOwner(
    leagueId: number,
    teamId: number,
    data: { userId?: number; email?: string; ownerName?: string },
  ) {
    const { userId: userIdRaw, email: emailRaw, ownerName } = data;

    const team = await prisma.team.findUnique({
      where: { id: teamId },
      include: { ownerships: true },
    });
    if (!team || team.leagueId !== leagueId) throw new Error("Team not found");

    // A legacy-only owner (Team.ownerUserId with no TeamOwnership row) still has
    // team access, so it counts toward the cap.
    const legacyOnlyOwnerId =
      team.ownerships.length === 0 ? team.ownerUserId ?? null : null;
    const ownerCount = team.ownerships.length + (legacyOnlyOwnerId != null ? 1 : 0);
    if (ownerCount >= 2)
      throw new Error("Team already has 2 owners. Remove one first.");

    let userId: number;

    if (userIdRaw) {
      userId = userIdRaw;
    } else if (emailRaw) {
      const u = await prisma.user.findUnique({
        where: { email: emailRaw.toLowerCase().trim() },
      });
      if (!u) throw new Error("User not found by email");
      userId = u.id;
    } else {
      throw new Error("Provide userId or email");
    }

    // Check existing
    if (
      team.ownerships.some((o) => o.userId === userId) ||
      legacyOnlyOwnerId === userId
    ) {
      throw new Error("User is already an owner of this team");
    }

    const league = await prisma.league.findUnique({
      where: { id: leagueId },
      select: { franchiseId: true },
    });

    // One transaction so a failure can't leave a half state (e.g. the legacy
    // owner backfilled but the new owner missing).
    await prisma.$transaction(async (tx) => {
      await tx.leagueMembership.upsert({
        where: { leagueId_userId: { leagueId, userId } },
        create: { leagueId, userId, role: "OWNER" },
        update: {},
      });

      if (league) {
        await tx.franchiseMembership.upsert({
          where: {
            franchiseId_userId: { franchiseId: league.franchiseId, userId },
          },
          create: { franchiseId: league.franchiseId, userId, role: "OWNER" },
          update: {},
        });
      }

      if (legacyOnlyOwnerId != null) {
        // Keep the existing owner's access: give them a real row and leave
        // Team.ownerUserId untouched.
        await tx.teamOwnership.create({
          data: { teamId, userId: legacyOnlyOwnerId },
        });
      }

      await tx.teamOwnership.create({ data: { teamId, userId } });

      // First owner on a team with no owner at all: set the legacy fields.
      if (team.ownerships.length === 0 && legacyOnlyOwnerId == null) {
        await tx.team.update({
          where: { id: teamId },
          data: {
            ownerUserId: userId,
            owner: ownerName || undefined,
          },
        });
      }
    });

    return this.getTeam(teamId);
  }

  async removeTeamOwner(leagueId: number, teamId: number, userId: number) {
    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.leagueId !== leagueId) throw new Error("Team not found");

    await prisma.teamOwnership.deleteMany({ where: { teamId, userId } });

    // Clean up legacy if needed
    if (team.ownerUserId === userId) {
      const nextOwner = await prisma.teamOwnership.findFirst({
        where: { teamId },
        include: { user: true },
      });
      await prisma.team.update({
        where: { id: teamId },
        data: {
          ownerUserId: nextOwner?.userId || null,
          owner: nextOwner?.user?.name || null,
        },
      });
    }

    return this.getTeam(teamId);
  }

  async deleteTeam(leagueId: number, teamId: number) {
    const team = await prisma.team.findUnique({
      where: { id: teamId },
      include: { ownerships: true },
    });

    if (!team || team.leagueId !== leagueId) {
      throw new Error("Team not found in this league");
    }

    // Check if team has any rosters that aren't just keeper placeholders?
    // Actually, usually deletion is fine if auction hasn't happened or if commissioner is cleaning up.
    // If it's during a season, we might want to prevent deletion, but let's allow it for now as requested.

    await prisma.$transaction(async (tx) => {
      // Delete associated data
      await tx.teamOwnership.deleteMany({ where: { teamId } });
      await tx.roster.deleteMany({ where: { teamId } });
      await tx.teamStatsPeriod.deleteMany({ where: { teamId } });
      await tx.financeLedger.deleteMany({ where: { teamId } });
      await tx.auctionBid.deleteMany({ where: { teamId } });
      await tx.waiverClaim.deleteMany({ where: { teamId } });
      
      // Release player relations in TransactionEvent if any
      await tx.transactionEvent.updateMany({
        where: { teamId },
        data: { teamId: null }
      });

      // Finally delete the team
      await tx.team.delete({ where: { id: teamId } });
    }, { timeout: 30_000 });

    return { success: true };
  }

  private async getTeam(teamId: number) {
    return prisma.team.findUnique({
      where: { id: teamId },
      include: {
        ownerUser: {
          select: {
            id: true,
            email: true,
            name: true,
            avatarUrl: true,
            isAdmin: true,
          },
        },
        ownerships: {
          include: { user: { select: { id: true, email: true, name: true } } },
        },
      },
    });
  }

  /**
   * Roster / Player Operations
   */
  async assignPlayer(
    leagueId: number,
    data: {
      teamId: number;
      mlbId?: number;
      name: string;
      posPrimary: string;
      posList?: string;
      price?: number;
      source?: string;
      effectiveDate?: string | null;
    },
  ) {
    const {
      teamId,
      mlbId,
      name,
      posPrimary,
      posList,
      price = 1,
      source = "manual",
      effectiveDate,
    } = data;

    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.leagueId !== leagueId)
      throw new Error("Team not found in this league");

    const effective = resolveEffectiveDate(effectiveDate);

    // 1. Resolve Player
    let player = mlbId
      ? await prisma.player.findFirst({ where: { mlbId } })
      : null;
    if (!player) {
      player = await prisma.player.findFirst({
        where: { name: norm(name), posPrimary: norm(posPrimary) },
      });
    }

    if (!player) {
      player = await prisma.player.create({
        data: {
          mlbId,
          name: norm(name),
          posPrimary: norm(posPrimary),
          posList: norm(posList) || norm(posPrimary),
        },
      });
    } else {
      // Refresh player data non-destructively
      player = await prisma.player.update({
        where: { id: player.id },
        data: {
          mlbId: mlbId ?? player.mlbId ?? undefined,
          posList: posList ? norm(posList) : undefined,
        },
      });
    }

    // 2. Atomic: release prior active roster in this league + window-check +
    //    create new roster entry. Backdate-aware via `effective`.
    return await prisma.$transaction(async (tx) => {
      const priorActive = await tx.roster.findMany({
        where: { playerId: player.id, releasedAt: null, team: { leagueId } },
        select: { id: true, teamId: true },
      });
      // todo #181: every team that loses or gains the player changes. Bump
      // BEFORE the first roster write, ascending team-id order.
      await incrementRosterVersions([teamId, ...priorActive.map((r) => r.teamId)], tx);
      const excludeIds: number[] = [];
      for (const row of priorActive) {
        await tx.roster.update({
          where: { id: row.id },
          data: { releasedAt: effective, source: "COMMISSIONER_REASSIGN" },
        });
        excludeIds.push(row.id);
      }

      await assertNoOwnershipConflict(tx, {
        leagueId,
        playerId: player.id,
        acquiredAt: effective,
        releasedAt: null,
        excludeRosterIds: excludeIds,
      });

      return await tx.roster.create({
        data: {
          teamId,
          playerId: player.id,
          source,
          price: Number(price),
          acquiredAt: effective,
          // Must be a real slot code. Omitting this left the column NULL, and
          // the client narrows an unknown slot to "BN" — silently benching
          // every assigned hitter. Same defect as the two trade paths.
          assignedPosition: rosterSlotFor({
            assignedPosition: null,
            posPrimary: player.posPrimary,
          }),
        },
        include: {
          player: true,
        },
      });
    });
  }

  async releasePlayer(
    leagueId: number,
    data: { rosterId?: number; teamId?: number; playerId?: number; effectiveDate?: string | null },
  ) {
    const { rosterId, teamId, playerId, effectiveDate } = data;
    const effective = resolveEffectiveDate(effectiveDate);

    if (rosterId) {
      const r = await prisma.roster.findUnique({
        where: { id: rosterId },
        include: { team: true },
      });
      if (!r || r.team.leagueId !== leagueId)
        throw new Error("Roster item not found in league");
      if (effective <= r.acquiredAt) {
        throw new Error(
          `effectiveDate (${effective.toISOString().slice(0, 10)}) must be after the player was acquired (${r.acquiredAt.toISOString().slice(0, 10)})`,
        );
      }

      return await prisma.$transaction(async (tx) => {
        await incrementRosterVersion(r.teamId, tx); // todo #181 (Team lock before Roster write)
        return tx.roster.update({
          where: { id: rosterId },
          data: { releasedAt: effective },
        });
      });
    }

    if (teamId && playerId) {
      // verify team in league
      const team = await prisma.team.findUnique({ where: { id: teamId } });
      if (!team || team.leagueId !== leagueId)
        throw new Error("Team not found");

      await prisma.$transaction(async (tx) => {
        await incrementRosterVersion(teamId, tx); // todo #181 (Team lock before Roster write)
        await tx.roster.updateMany({
          where: { teamId, playerId, releasedAt: null },
          data: { releasedAt: effective },
        });
      });
      return { success: true };
    }

    throw new Error("Invalid release params");
  }

  async importRosters(leagueId: number, csvContent: string) {
    return auctionImportService.importRostersFromCsv(leagueId, csvContent);
  }

  /**
   * League Update
   */
  async updateLeague(leagueId: number, data: {
    name?: string;
    scoringFormat?: string;
    pointsConfig?: Record<string, number> | null;
    playoffWeeks?: number;
    playoffTeams?: number;
    regularSeasonWeeks?: number;
    // Waiver configuration
    waiverType?: string;
    faabBudget?: number;
    faabMinBid?: number;
    waiverPeriodDays?: number;
    processingFreq?: string;
    faabTiebreaker?: string;
    acquisitionLimit?: number | null;
    conditionalClaims?: boolean;
    tradeDeadline?: string | null;
    rosterLockTime?: string | null;
    // League discovery
    visibility?: string;
    maxTeams?: number;
    description?: string | null;
    entryFee?: number | null;
    entryFeeNote?: string | null;
    // Trade settings
    tradeReviewPolicy?: string;
    vetoThreshold?: number;
  }) {
    const updateData: Record<string, any> = {};

    // Simple pass-through fields
    const directFields = [
      "name", "scoringFormat", "pointsConfig", "playoffWeeks", "playoffTeams",
      "regularSeasonWeeks", "waiverType", "faabBudget", "faabMinBid",
      "waiverPeriodDays", "processingFreq", "faabTiebreaker", "acquisitionLimit",
      "conditionalClaims", "rosterLockTime", "visibility", "maxTeams",
      "description", "entryFee", "entryFeeNote", "tradeReviewPolicy", "vetoThreshold",
    ] as const;

    for (const field of directFields) {
      if ((data as any)[field] !== undefined) {
        updateData[field] = (data as any)[field];
      }
    }

    // Handle tradeDeadline (string → DateTime)
    if (data.tradeDeadline !== undefined) {
      updateData.tradeDeadline = data.tradeDeadline ? new Date(data.tradeDeadline) : null;
    }

    return prisma.league.update({
      where: { id: leagueId },
      data: updateData,
    });
  }

  /**
   * Rules Management
   */
  async getRules(leagueId: number) {
      let rules = await prisma.leagueRule.findMany({
          where: { leagueId },
          orderBy: [{ category: "asc" }, { key: "asc" }],
      });

      // If no rules exist, create defaults
      if (rules.length === 0) {
        await prisma.leagueRule.createMany({
          data: DEFAULT_RULES.map((r) => ({ ...r, leagueId })),
        });
        invalidateLeagueRules(leagueId);
        rules = await prisma.leagueRule.findMany({
          where: { leagueId },
          orderBy: [{ category: "asc" }, { key: "asc" }],
        });
        return rules;
      }

      // Backfill ONLY explicitly listed keys added after this league was
      // seeded. Insert-only: existing rows are untouched.
      const have = new Set(rules.map((r) => `${r.category}.${r.key}`));
      const backfill = new Set(BACKFILL_RULE_KEYS.map((b) => `${b.category}.${b.key}`));
      const missing = DEFAULT_RULES.filter((r) => {
        const k = `${r.category}.${r.key}`;
        return backfill.has(k) && !have.has(k);
      });
      if (missing.length > 0) {
        await prisma.leagueRule.createMany({
          data: missing.map((r) => ({ ...r, leagueId })),
          skipDuplicates: true,
        });
        invalidateLeagueRules(leagueId);
        rules = await prisma.leagueRule.findMany({
          where: { leagueId },
          orderBy: [{ category: "asc" }, { key: "asc" }],
        });
      }
      return rules;
  }

  /**
   * Season rules lock. Throws RulesLockedError when any of `categories` is
   * outside MUTABLE_ANY_TIME_CATEGORIES and (a) a league rule isLocked or
   * (b) a season is past SETUP. Returns without querying when every
   * category is mutable any time.
   *
   * `transactions` is a policy toggle (e.g. owner_self_serve) that
   * commissioners may need to adjust mid-season, so lock semantics must
   * not pin it to pre-draft.
   */
  async assertRulesEditable(leagueId: number, categories: string[]): Promise<void> {
    if (!categories.some(c => !MUTABLE_ANY_TIME_CATEGORIES.has(c))) return;

    const lockedRule = await prisma.leagueRule.findFirst({
      where: { leagueId, isLocked: true },
    });
    if (lockedRule) {
      throw new RulesLockedError("Rules are locked for this season");
    }

    const activeSeason = await prisma.season.findFirst({
      where: { leagueId, status: { not: "SETUP" } },
    });
    if (activeSeason) {
      throw new RulesLockedError("Rules cannot be changed after season setup.");
    }
  }

  async updateRules(leagueId: number, updates: { id: number; value: string }[]) {
      return (await this.updateRulesWithChanges(leagueId, updates)).count;
  }

  /** Same as updateRules, but also returns what changed (category/key/value) for the audit log. */
  async updateRulesWithChanges(leagueId: number, updates: { id: number; value: string }[]) {
      // Verify all rule IDs belong to this league (prevent IDOR). Also pull
      // the category so we can decide which updates bypass the lock checks.
      const ruleIds = updates.map(u => u.id);
      const ownedRules = await prisma.leagueRule.findMany({
        where: { id: { in: ruleIds }, leagueId },
        select: { id: true, category: true, key: true },
      });
      const ownedIds = new Set(ownedRules.map(r => r.id));
      const unauthorized = ruleIds.filter(id => !ownedIds.has(id));
      if (unauthorized.length > 0) {
        throw new Error("One or more rule IDs do not belong to this league");
      }

      const byId = new Map(ownedRules.map(r => [r.id, r]));
      for (const u of updates) {
        const r = byId.get(u.id)!;
        assertValidRuleValue(r.category, r.key, u.value);
      }

      await this.assertRulesEditable(leagueId, ownedRules.map(r => r.category));

      const results = await Promise.all(
        updates.map((u) =>
          prisma.leagueRule.update({
            where: { id: u.id },
            data: { value: u.value },
          })
        )
      );
      invalidateLeagueRules(leagueId);
      return {
        count: results.length,
        changes: updates.map((u) => {
          const r = byId.get(u.id)!;
          return { category: r.category, key: r.key, value: u.value };
        }),
      };
  }

  async lockRules(leagueId: number) {
      await prisma.leagueRule.updateMany({
        where: { leagueId },
        data: { isLocked: true },
      });
      invalidateLeagueRules(leagueId);
      return true;
  }

  async unlockRules(leagueId: number) {
      await prisma.leagueRule.updateMany({
        where: { leagueId },
        data: { isLocked: false },
      });
      invalidateLeagueRules(leagueId);
      return true;
  }

  /**
   * End Auction — snapshot rosters into RosterEntry archive + flag auction complete
   */
  async endAuction(leagueId: number) {
    const activeRosters = await prisma.roster.findMany({
      where: { team: { leagueId }, releasedAt: null },
      include: { team: true, player: true },
    });

    const currentLeague = await prisma.league.findUnique({
      where: { id: leagueId },
      select: { season: true },
    });
    const leagueSeason = currentLeague?.season ?? new Date().getFullYear();

    const count = await prisma.$transaction(async (tx) => {
      let created = 0;
      for (const r of activeRosters) {
        await tx.rosterEntry.create({
          data: {
            year: leagueSeason,
            teamCode: r.team.code || r.team.name.substring(0, 3).toUpperCase(),
            playerName: r.player.name,
            position: r.player.posPrimary,
            mlbTeam: null,
            acquisitionCost: r.price,
          },
        });
        created++;
      }

      await tx.leagueRule.upsert({
        where: { leagueId_category_key: { leagueId, category: "status", key: "auction_complete" } },
        create: { leagueId, category: "status", key: "auction_complete", value: "true", label: "Auction Complete" },
        update: { value: "true" },
      });

      return created;
    }, { timeout: 30_000 });
    invalidateLeagueRules(leagueId);

    return { snapshotted: count };
  }

  /**
   * Execute Trade — commissioner direct trade (no proposal/accept flow)
   *
   * Mirrors the owner flow in `features/trades/routes.ts`: the receiving Roster
   * row inherits the sender's slot (falling back to the player's primary
   * position) and both sides of the move are dated from a resolved effective
   * date. Writing `assignedPosition: null` here used to bench every traded
   * hitter, because the client narrows an unknown slot code to "BN"; stamping
   * `new Date()` misdated offline trades recorded after the fact.
   */
  async executeTrade(
    leagueId: number,
    items: Array<{
      senderId: number;
      recipientId: number;
      assetType: string;
      playerId?: number | null;
      amount?: number | null;
      pickRound?: number | null;
      season?: number | null;
    }>,
    effectiveDate?: string,
  ) {
    const effective = resolveEffectiveDate(effectiveDate);
    // Verify all teams belong to this league
    const involvedTeamIds = [...new Set<number>(items.flatMap((i) => [i.senderId, i.recipientId]))];
    const teams = await prisma.team.findMany({
      where: { id: { in: involvedTeamIds } },
      select: { id: true, leagueId: true },
    });
    if (teams.length !== involvedTeamIds.length || teams.some((t) => t.leagueId !== leagueId)) {
      throw new Error("All teams must belong to this league");
    }

    const proposerId = items[0].senderId;

    const trade = await prisma.$transaction(async (tx) => {
      // todo #181: bump every team that may change BEFORE the first roster
      // write, ascending team-id order (lock order matches the roster PATCH).
      await incrementRosterVersions(
        items.filter((i) => i.assetType === "PLAYER" && i.playerId).flatMap((i) => [i.senderId, i.recipientId]),
        tx,
      );
      const trade = await tx.trade.create({
        data: {
          leagueId,
          proposerId,
          status: "PROCESSED",
          processedAt: new Date(),
          items: {
            create: items.map((item) => ({
              senderId: item.senderId,
              recipientId: item.recipientId,
              assetType: item.assetType,
              playerId: item.playerId ?? undefined,
              amount: item.amount ?? undefined,
              pickRound: item.pickRound ?? undefined,
              season: item.season ?? undefined,
            })),
          },
        } as any, // Prisma nested-create typing limitation: items.create not recognized in strict mode
        include: { items: true },
      });

      for (const item of (trade as any).items) { // Prisma nested-create typing limitation: items not typed on return
        if (item.assetType === "PLAYER" && item.playerId) {
          const rosterEntry = await tx.roster.findFirst({
            where: { teamId: item.senderId, playerId: item.playerId, releasedAt: null },
            include: { player: { select: { posPrimary: true } } },
          });

          if (rosterEntry) {
            await tx.roster.update({
              where: { id: rosterEntry.id },
              data: { releasedAt: effective, source: "TRADE_OUT" },
            });

            await assertPlayerAvailable(tx, item.playerId, leagueId);

            const tradePos = rosterSlotFor({
              assignedPosition: rosterEntry.assignedPosition,
              posPrimary: rosterEntry.player?.posPrimary,
            });

            await tx.roster.create({
              data: {
                teamId: item.recipientId,
                playerId: item.playerId,
                source: "TRADE_IN",
                acquiredAt: effective,
                price: rosterEntry.price,
                assignedPosition: tradePos,
              },
            });
          }
        } else if (item.assetType === "BUDGET") {
          const transferAmount = item.amount || 0;
          if (transferAmount > 0) {
            const sender = await tx.team.findUnique({
              where: { id: item.senderId },
              select: { budget: true },
            });
            if (!sender || sender.budget < transferAmount) {
              throw new Error(
                `Insufficient budget: team ${item.senderId} has $${sender?.budget ?? 0} but trade requires $${transferAmount}`,
              );
            }
          }
          await tx.team.update({
            where: { id: item.senderId },
            data: { budget: { decrement: transferAmount } },
          });
          await tx.team.update({
            where: { id: item.recipientId },
            data: { budget: { increment: transferAmount } },
          });
        } else if (item.assetType === "FUTURE_BUDGET") {
          // Deferred — applied when target season transitions to DRAFT
        } else if (item.assetType === "WAIVER_PRIORITY") {
          // Swap waiver priority overrides
          const senderTeam = await tx.team.findUnique({ where: { id: item.senderId }, select: { waiverPriorityOverride: true } });
          const recipientTeam = await tx.team.findUnique({ where: { id: item.recipientId }, select: { waiverPriorityOverride: true } });
          await tx.team.update({ where: { id: item.senderId }, data: { waiverPriorityOverride: recipientTeam?.waiverPriorityOverride ?? null } });
          await tx.team.update({ where: { id: item.recipientId }, data: { waiverPriorityOverride: senderTeam?.waiverPriorityOverride ?? null } });
        } else if (item.assetType === "PICK") {
          // Draft pick — recorded in DB only for auction leagues
        }
      }

      return trade;
    }, { timeout: 30_000 });

    return trade;
  }
}
