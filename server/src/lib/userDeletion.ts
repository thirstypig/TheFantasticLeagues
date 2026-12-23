import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { hashEmail } from "./ipHash.js";
import { logger } from "./logger.js";

/**
 * GDPR right-to-erasure with audit trail (plan R16).
 *
 * Two paths, both writing a `UserDeletionLog` row in the same transaction:
 *
 * - `anonymizeUserWithAudit` (what the app uses): keeps the User row as an
 *   anonymous placeholder. Football Squares rows (claims, payments between
 *   friends, scores, boards) point at the user with ON DELETE RESTRICT, and
 *   deleting them would change other people's winners and money, so the row
 *   stays and everything that identifies the person is cleared.
 * - `deleteUserWithAudit` (scripts only): a real delete. It FAILS for anyone
 *   with Squares history or a reply on a board card (RESTRICT links), and for
 *   a league owner it cascades away their AuditLog rows and un-owns their team.
 *
 * **NEVER call `prisma.user.delete()` directly in application code.** That
 * skips the audit log and defeats R16. The email is hashed with HMAC before
 * storage so we retain correlation ability without storing plaintext PII.
 */

export interface UserDeletionOptions {
  /** Admin user id if this is an admin-initiated delete; null/undefined for self-delete. */
  deletedBy?: number | null;
  /** Free-form reason for audit ("support_request", "tos_violation", "self_delete", etc.). */
  reason?: string;
  /** Arbitrary context captured at deletion time (e.g. IP, session count). */
  metadata?: Record<string, unknown>;
  /**
   * Anonymize only. "self" (default): the person deleting their own account,
   * who may not be in any league. "admin": a site admin deleting someone who
   * may be in finished leagues (see findDeletionBlock).
   */
  mode?: DeletionMode;
}

export interface UserDeletionResult {
  userId: number;
  emailHash: string;
  deletedAt: Date;
  logId: number;
}

/**
 * Delete a user and all cascading data, writing a UserDeletionLog row first.
 * Returns info about the deletion log row so callers can log/report it.
 * Throws if the user does not exist.
 */
export async function deleteUserWithAudit(
  userId: number,
  options: UserDeletionOptions = {},
): Promise<UserDeletionResult> {
  // Fetch the email BEFORE the cascade — after delete it's gone forever.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true },
  });
  if (!user) {
    throw new Error(`deleteUserWithAudit: user ${userId} not found`);
  }

  const emailHash = hashEmail(user.email);

  // Transactional: if the log write fails, the delete must not happen. If
  // the delete fails, the log write must roll back. This is the entire point
  // of R16 — keep the two in lockstep.
  const result = await prisma.$transaction(async (tx) => {
    const log = await tx.userDeletionLog.create({
      data: {
        userId: user.id,
        emailHash,
        deletedBy: options.deletedBy ?? null,
        reason: options.reason ?? null,
        metadata: options.metadata ? (options.metadata as object) : undefined,
      },
    });
    await tx.user.delete({ where: { id: user.id } });
    return log;
  });

  logger.info(
    { userId, logId: result.id, deletedBy: options.deletedBy ?? null, reason: options.reason ?? null },
    "User deleted with audit log",
  );

  return {
    userId: user.id,
    emailHash,
    deletedAt: result.deletedAt,
    logId: result.id,
  };
}

// ─── Anonymize (self-serve account deletion) ─────────────────────────────────

export { DELETED_USER_NAME, deletedUserEmail, isDeletedUserEmail } from "./deletedUser.js";
import { DELETED_USER_NAME, deletedUserEmail } from "./deletedUser.js";

export type DeletionMode = "self" | "admin";

/** A league whose season isn't finished, with the teams the person owns in it. */
export type ActiveLeague = { id: number; name: string; season: number; teams: { id: number; name: string }[] };

export type DeletionBlock =
  | { reason: "admin" }
  | { reason: "league" }
  | { reason: "active_league"; leagues: ActiveLeague[] }
  | { reason: "open_boards"; boards: { id: number; title: string }[] };

export class AccountDeletionBlockedError extends Error {
  constructor(public readonly block: DeletionBlock) {
    super(`account deletion blocked: ${block.reason}`);
    this.name = "AccountDeletionBlockedError";
  }
}

/**
 * Why this person may not delete their own account, or null if they may.
 * - Admins never self-delete (the admin list lives in env, and an admin
 *   account deleting itself would lock the site's owner out).
 * - Anyone in a fantasy league asks an admin: their team needs a new owner
 *   first (decided 2026-12-22).
 * - A commissioner must finish (or cancel) their open and locked Squares
 *   boards: a board with nobody running it can never be locked or scored.
 *
 * Takes a client so the same check runs inside the deletion transaction.
 */
export async function findDeletionBlock(
  db: Prisma.TransactionClient,
  user: { id: number; isAdmin: boolean },
  mode: DeletionMode = "self",
): Promise<DeletionBlock | null> {
  if (user.isAdmin) return { reason: "admin" };

  if (mode === "self") {
    const leagues = await db.leagueMembership.count({ where: { userId: user.id } });
    const ownerships = await db.teamOwnership.count({ where: { userId: user.id } });
    const ownedTeams = await db.team.count({ where: { ownerUserId: user.id } });
    const franchises = await db.franchiseMembership.count({ where: { userId: user.id } });
    if (leagues + ownerships + ownedTeams + franchises > 0) return { reason: "league" };
  } else {
    const active = await findActiveLeagues(db, user.id);
    if (active.length > 0) return { reason: "active_league", leagues: active };
  }

  const boards = await db.squaresBoard.findMany({
    where: { commissionerUserId: user.id, status: { in: ["OPEN", "LOCKED"] } },
    select: { id: true, title: true },
    orderBy: { id: "asc" },
  });
  if (boards.length > 0) return { reason: "open_boards", boards };

  return null;
}

/**
 * The leagues an admin delete must wait on: every league the person is a member
 * of or owns a team in (either ownership record) whose season isn't finished.
 * Finished = the league has a season and every one of its seasons is
 * COMPLETED; a league with no season counts as not finished, to be safe. The
 * commissioner clears these with the existing tools (remove member, hand the
 * team to someone else) before the account can go (decided 2026-12-23).
 */
export async function findActiveLeagues(db: Prisma.TransactionClient, userId: number): Promise<ActiveLeague[]> {
  const teamSelect = { id: true, name: true, leagueId: true } as const;
  // One at a time: inside a transaction these share production's one connection.
  const memberships = await db.leagueMembership.findMany({ where: { userId }, select: { leagueId: true } });
  const ownerships = await db.teamOwnership.findMany({ where: { userId }, select: { team: { select: teamSelect } } });
  const owned = await db.team.findMany({ where: { ownerUserId: userId }, select: teamSelect });
  const teams = new Map<number, { id: number; name: string; leagueId: number }>();
  for (const t of [...ownerships.map((o) => o.team), ...owned]) teams.set(t.id, t);
  const leagueIds = [...new Set([...memberships.map((m) => m.leagueId), ...[...teams.values()].map((t) => t.leagueId)])];
  if (leagueIds.length === 0) return [];

  const leagues = await db.league.findMany({
    where: { id: { in: leagueIds } },
    select: { id: true, name: true, season: true, seasons: { select: { status: true } } },
    orderBy: { id: "asc" },
  });
  return leagues
    .filter((l) => l.seasons.length === 0 || l.seasons.some((s) => s.status !== "COMPLETED"))
    .map((l) => ({
      id: l.id,
      name: l.name,
      season: l.season,
      teams: [...teams.values()]
        .filter((t) => t.leagueId === l.id)
        .sort((a, b) => a.id - b.id)
        .map(({ id, name }) => ({ id, name })),
    }));
}

/**
 * Erase a person while keeping their User row as an anonymous placeholder:
 * email becomes `deleted-<id>@deleted.invalid`, name "Deleted player", and
 * photo, payment handles, sign-in links, password and reset token are cleared.
 * Their profile, sessions, push subscriptions, notification settings and usage
 * metrics are deleted, as are pending league invites and marketing-list rows
 * for their address, and their name on Squares boards is overwritten. Squares
 * claims, scores and payments stay, so other people's boards don't change.
 *
 * The block check runs inside the transaction, so a block found there rolls
 * everything back (throws AccountDeletionBlockedError). Every query inside the
 * transaction uses `tx`: production has one database connection, and a
 * `prisma.` call here would wait forever for the connection `tx` holds.
 *
 * mode "admin" (a site admin deleting someone): they may be in finished
 * leagues. In either mode their league and franchise memberships are removed (they grant
 * access; franchise ones also archive-check rights), and the owner name stored
 * on their teams becomes "Deleted player". Team ownership records stay, so old
 * teams, standings, trades and activity keep their history under that name.
 *
 * Does NOT delete the Supabase sign-in user; the caller does that afterwards.
 */
export async function anonymizeUserWithAudit(
  userId: number,
  options: UserDeletionOptions = {},
): Promise<UserDeletionResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, isAdmin: true },
  });
  if (!user) {
    throw new Error(`anonymizeUserWithAudit: user ${userId} not found`);
  }

  const emailHash = hashEmail(user.email);

  const log = await prisma.$transaction(async (tx) => {
    const mode = options.mode ?? "self";
    const block = await findDeletionBlock(tx, user, mode);
    if (block) throw new AccountDeletionBlockedError(block);

    const created = await tx.userDeletionLog.create({
      data: {
        userId: user.id,
        emailHash,
        deletedBy: options.deletedBy ?? null,
        reason: options.reason ?? null,
        metadata: { ...(options.metadata ?? {}), method: "anonymize", mode },
      },
    });

    // Only finished leagues can be left here (the block check refused any
    // other; self mode refuses any league at all), so this just tidies up:
    // memberships go, and owned teams keep their history under the
    // tombstone name.
    await tx.leagueMembership.deleteMany({ where: { userId: user.id } });
    await tx.franchiseMembership.deleteMany({ where: { userId: user.id } });
    await tx.team.updateMany({ where: { ownerUserId: user.id }, data: { owner: DELETED_USER_NAME } });
    // A team they co-own keeps its first owner's name, but the owner text can
    // be hand-written ("Alice & Pat"): swap out just their name.
    const name = user.name?.trim() ?? "";
    if (name.length >= 2) {
      const coOwned = await tx.team.findMany({
        where: {
          ownerships: { some: { userId: user.id } },
          owner: { contains: name, mode: "insensitive" },
        },
        select: { id: true, owner: true },
      });
      const pattern = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      for (const t of coOwned) {
        await tx.team.update({ where: { id: t.id }, data: { owner: (t.owner ?? "").replace(pattern, DELETED_USER_NAME) } });
      }
    }

    await tx.squaresMember.updateMany({ where: { userId: user.id }, data: { displayName: DELETED_USER_NAME } });
    await tx.userSession.deleteMany({ where: { userId: user.id } });
    await tx.userProfile.deleteMany({ where: { userId: user.id } });
    await tx.pushSubscription.deleteMany({ where: { userId: user.id } });
    await tx.notificationPreference.deleteMany({ where: { userId: user.id } });
    await tx.userMetrics.deleteMany({ where: { userId: user.id } });
    // Rows keyed by the address itself, not the user id: pending league invites
    // and the marketing list. Both store it trimmed and lowercased, so match
    // exactly on that form and on the address as the user row holds it. NOT
    // Prisma's `mode: "insensitive"`: on Postgres that is ILIKE, where `_` and
    // `%` are wildcards, so erasing a_b@x.com would also erase axb@x.com.
    const addresses = [...new Set([user.email, user.email.trim().toLowerCase()])];
    await tx.leagueInvite.deleteMany({ where: { email: { in: addresses } } });
    await tx.subscriber.deleteMany({ where: { email: { in: addresses } } });

    await tx.user.update({
      where: { id: user.id },
      data: {
        email: deletedUserEmail(user.id),
        name: DELETED_USER_NAME,
        avatarUrl: null,
        googleSub: null,
        yahooSub: null,
        passwordHash: null,
        resetToken: null,
        resetTokenExpires: null,
        venmoHandle: null,
        zelleHandle: null,
        paypalHandle: null,
        isAdmin: false,
      },
    });

    return created;
  });

  logger.info(
    { userId, logId: log.id, deletedBy: options.deletedBy ?? null, reason: options.reason ?? null },
    "User anonymized with audit log",
  );

  return { userId: user.id, emailHash, deletedAt: log.deletedAt, logId: log.id };
}

/**
 * After the erase and before the Supabase sign-in user is gone, any request
 * the person makes (the 30-second session heartbeat is enough) signs in, finds
 * no user with their email and auto-creates a fresh one. Once the Supabase user
 * is deleted, remove that row: by then any User with the original email can
 * only be such a re-creation, because the erased row's email was replaced.
 * Returns the removed id, or null if there was none.
 */
export async function removeRecreatedUser(originalEmail: string): Promise<number | null> {
  const stray = await prisma.user.findUnique({ where: { email: originalEmail }, select: { id: true } });
  if (!stray) return null;
  await deleteUserWithAudit(stray.id, { reason: "self_delete_recreated" });
  return stray.id;
}
