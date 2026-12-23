import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../../db/prisma.js";
import { isLocalThrowawayDbUrl } from "../../test-support/dbSafety.js";

// ipHash is imported transitively — seed the env so the module load doesn't throw.
if (!process.env.IP_HASH_SECRET || process.env.IP_HASH_SECRET.length < 32) {
  process.env.IP_HASH_SECRET = "a".repeat(64);
}
const {
  anonymizeUserWithAudit,
  findDeletionBlock,
  findActiveLeagues,
  removeRecreatedUser,
  AccountDeletionBlockedError,
  DELETED_USER_NAME,
  deletedUserEmail,
} = await import("../userDeletion.js");
const { getMoney } = await import("../../features/squares/service.js");

/**
 * Account erasure against a REAL Postgres. The Squares tables point at User with
 * ON DELETE RESTRICT, so only a real database proves the erase leaves those rows
 * valid, clears every identifying column, and rolls back when blocked. Scoped to
 * its own rows; same fail-closed gate as the other DB suites.
 */
const DB_OK =
  isLocalThrowawayDbUrl(process.env.DATABASE_URL) &&
  process.env.ALLOW_DESTRUCTIVE_DB_TESTS === "1";

describe.skipIf(!DB_OK)("account erasure — real Postgres", () => {
  const tag = `del-it-${process.pid}-${Date.now()}`;
  const userIds: number[] = [];
  let franchiseId = 0;

  async function newUser(who: string, extra: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        email: `${tag}-${who}@example.com`,
        name: `${who} name`,
        avatarUrl: "https://example.com/a.png",
        googleSub: `${tag}-${who}-google`,
        venmoHandle: `${who}-venmo`,
        zelleHandle: `${who}@zelle.example`,
        paypalHandle: `${who}-paypal`,
        passwordHash: "hash",
        resetToken: `${tag}-${who}-reset`,
        resetTokenExpires: new Date(),
        ...extra,
      },
    });
    userIds.push(u.id);
    return u;
  }

  async function newBoard(commissionerUserId: number, status: "OPEN" | "LOCKED" | "FINAL" | "CANCELLED") {
    return prisma.squaresBoard.create({
      data: {
        commissionerUserId,
        title: `${tag} ${status}`,
        sport: "NFL",
        awayTeam: "Away",
        homeTeam: "Home",
        kickoffAt: new Date("2027-02-14T23:30:00Z"),
        priceCents: 500,
        payoutSplit: [25, 25, 25, 25],
        status,
        inviteToken: `${tag}-${commissionerUserId}-${status}-${Math.random()}`,
      },
    });
  }

  beforeAll(async () => {
    const f = await prisma.franchise.create({ data: { name: `${tag} franchise` } });
    franchiseId = f.id;
  });

  afterAll(async () => {
    await prisma.squaresBoard.deleteMany({ where: { commissionerUserId: { in: userIds } } });
    await prisma.subscriber.deleteMany({ where: { email: { startsWith: tag, mode: "insensitive" } } });
    await prisma.teamOwnership.deleteMany({ where: { team: { league: { franchiseId } } } });
    await prisma.team.deleteMany({ where: { league: { franchiseId } } });
    await prisma.leagueMembership.deleteMany({ where: { league: { franchiseId } } });
    await prisma.league.deleteMany({ where: { franchiseId } });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.userDeletionLog.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("erases a squares guest: identity cleared, their squares and payments kept", async () => {
    const comm = await newUser("comm");
    const guest = await newUser("guest");
    await prisma.userProfile.create({ data: { userId: guest.id, bio: "hi", paymentHandles: { venmo: "x" } } });
    await prisma.userSession.create({ data: { userId: guest.id } });
    await prisma.pushSubscription.create({
      data: { userId: guest.id, endpoint: `https://push.example/${tag}`, p256dh: "k", auth: "a" },
    });
    await prisma.notificationPreference.create({ data: { userId: guest.id } });
    // Rows keyed by the address, stored in whatever case was typed.
    const league = await prisma.league.create({
      data: { name: `${tag} invite league`, season: 2027, draftMode: "AUCTION", franchiseId },
    });
    await prisma.leagueInvite.create({
      data: { leagueId: league.id, email: guest.email, invitedBy: comm.id, expiresAt: new Date(Date.now() + 864e5) },
    });
    await prisma.leagueInvite.create({
      data: { leagueId: league.id, email: comm.email, invitedBy: comm.id, expiresAt: new Date(Date.now() + 864e5) },
    });
    await prisma.subscriber.create({ data: { email: guest.email } });
    await prisma.subscriber.create({ data: { email: comm.email } });

    // A finished board the guest played on and was paid from.
    const board = await newBoard(comm.id, "FINAL");
    await prisma.squaresMember.createMany({
      data: [
        { boardId: board.id, userId: comm.id, displayName: "Comm" },
        { boardId: board.id, userId: guest.id, displayName: "Pat Guest" },
      ],
    });
    await prisma.squaresClaim.create({ data: { boardId: board.id, row: 0, col: 0, userId: guest.id } });
    await prisma.squaresPayment.create({
      data: { boardId: board.id, fromUserId: guest.id, toUserId: comm.id, amountCents: 500, kind: "BUY_IN" },
    });
    await prisma.squaresPayment.create({
      data: { boardId: board.id, fromUserId: comm.id, toUserId: guest.id, amountCents: 2000, kind: "PRIZE", period: "FINAL" },
    });

    const result = await anonymizeUserWithAudit(guest.id, { reason: "self_delete" });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: guest.id } });
    expect(after).toMatchObject({
      email: deletedUserEmail(guest.id),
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
    });
    expect(await prisma.userProfile.count({ where: { userId: guest.id } })).toBe(0);
    expect(await prisma.userSession.count({ where: { userId: guest.id } })).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { userId: guest.id } })).toBe(0);
    expect(await prisma.notificationPreference.count({ where: { userId: guest.id } })).toBe(0);

    // Their name on the board is gone; the commissioner's is untouched.
    const members = await prisma.squaresMember.findMany({ where: { boardId: board.id }, orderBy: { userId: "asc" } });
    expect(members.find((m) => m.userId === guest.id)?.displayName).toBe(DELETED_USER_NAME);
    expect(members.find((m) => m.userId === comm.id)?.displayName).toBe("Comm");
    // The board still adds up for everyone else.
    expect(await prisma.squaresClaim.count({ where: { boardId: board.id, userId: guest.id } })).toBe(1);
    expect(await prisma.squaresPayment.count({ where: { boardId: board.id } })).toBe(2);
    // Nobody else was renamed.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: comm.id } })).email).toBe(comm.email);
    // The commissioner's Money tab marks them deleted, with no handles and no email.
    const money = await getMoney(board.id, comm.id);
    expect(money.payments.map((r) => r.other)).toEqual([
      expect.objectContaining({ userId: guest.id, displayName: DELETED_USER_NAME, venmo: null, deleted: true }),
      expect.objectContaining({ userId: guest.id, displayName: DELETED_USER_NAME, venmo: null, deleted: true }),
    ]);
    expect(JSON.stringify(money)).not.toContain("deleted.invalid");
    expect((await getMoney(board.id, guest.id)).payments.every((r) => r.other.deleted === false)).toBe(true);

    const log = await prisma.userDeletionLog.findUniqueOrThrow({ where: { id: result.logId } });
    expect(log).toMatchObject({ userId: guest.id, reason: "self_delete", emailHash: result.emailHash });
    expect(log.emailHash).not.toContain("@");
    expect(log.metadata).toMatchObject({ method: "anonymize", mode: "self" });

    expect(await prisma.leagueInvite.count({ where: { email: guest.email } })).toBe(0);
    expect(await prisma.leagueInvite.count({ where: { email: comm.email } })).toBe(1);
    expect(await prisma.subscriber.count({ where: { email: guest.email } })).toBe(0);
    expect(await prisma.subscriber.count({ where: { email: comm.email } })).toBe(1);

    // The original email is free again: a request in flight re-creates an account...
    const fresh = await newUser("guest");
    expect(fresh.id).not.toBe(guest.id);
    // ...which is removed once the sign-in is gone; the erased row stays.
    expect(await removeRecreatedUser(guest.email)).toBe(fresh.id);
    expect(await prisma.user.count({ where: { id: fresh.id } })).toBe(0);
    expect(await prisma.user.count({ where: { id: guest.id } })).toBe(1);
    expect(await removeRecreatedUser(guest.email)).toBeNull();
  });

  it("erases rows for the address exactly: case-folded, and `_` is not a wildcard", async () => {
    // Sign-in may hand us mixed case; invites and the marketing list store lowercase.
    const odd = await newUser("Odd_Case", { email: `${tag}-Odd_Case@Example.com` });
    const lower = odd.email.toLowerCase();
    const lookAlike = lower.replace("odd_case", "oddxcase"); // `_` would match `x` under ILIKE
    const league = await prisma.league.create({
      data: { name: `${tag} wildcard league`, season: 2027, draftMode: "AUCTION", franchiseId },
    });
    for (const email of [lower, lookAlike]) {
      await prisma.leagueInvite.create({
        data: { leagueId: league.id, email, invitedBy: odd.id, expiresAt: new Date(Date.now() + 864e5) },
      });
      await prisma.subscriber.create({ data: { email } });
    }

    await anonymizeUserWithAudit(odd.id);

    expect(await prisma.leagueInvite.count({ where: { email: lower } })).toBe(0);
    expect(await prisma.subscriber.count({ where: { email: lower } })).toBe(0);
    expect(await prisma.leagueInvite.count({ where: { email: lookAlike } })).toBe(1);
    expect(await prisma.subscriber.count({ where: { email: lookAlike } })).toBe(1);
  });

  it("allows a commissioner whose boards are all final or cancelled", async () => {
    const comm = await newUser("done-comm");
    await newBoard(comm.id, "FINAL");
    await newBoard(comm.id, "CANCELLED");
    expect(await findDeletionBlock(prisma, comm)).toBeNull();
    await anonymizeUserWithAudit(comm.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: comm.id } })).name).toBe(DELETED_USER_NAME);
  });

  it("blocks a commissioner with an open or locked board, names them, and changes nothing", async () => {
    const comm = await newUser("busy-comm");
    const open = await newBoard(comm.id, "OPEN");
    const locked = await newBoard(comm.id, "LOCKED");
    await newBoard(comm.id, "FINAL");

    const err = await anonymizeUserWithAudit(comm.id).catch((e) => e);
    expect(err).toBeInstanceOf(AccountDeletionBlockedError);
    expect(err.block).toEqual({
      reason: "open_boards",
      boards: [
        { id: open.id, title: open.title },
        { id: locked.id, title: locked.title },
      ],
    });
    // Rolled back: no log row, identity intact.
    expect(await prisma.userDeletionLog.count({ where: { userId: comm.id } })).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: comm.id } })).email).toBe(comm.email);
  });

  it("blocks a league member and an admin", async () => {
    const owner = await newUser("owner");
    const league = await prisma.league.create({
      data: { name: `${tag} league`, season: 2027, draftMode: "AUCTION", franchiseId },
    });
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.id, role: "OWNER" } });
    expect(await findDeletionBlock(prisma, owner)).toEqual({ reason: "league" });

    const franchiseOnly = await newUser("franchise-only");
    await prisma.franchiseMembership.create({ data: { franchiseId, userId: franchiseOnly.id, role: "OWNER" } });
    expect(await findDeletionBlock(prisma, franchiseOnly)).toEqual({ reason: "league" });

    const admin = await newUser("admin", { isAdmin: true });
    expect(await findDeletionBlock(prisma, admin)).toEqual({ reason: "admin" });

    const stranger = await newUser("stranger");
    expect(await findDeletionBlock(prisma, stranger)).toBeNull();
  });

  async function leagueWithSeasons(label: string, statuses: ("SETUP" | "DRAFT" | "IN_SEASON" | "COMPLETED")[]) {
    const league = await prisma.league.create({
      data: { name: `${tag} ${label}`, season: 2026, draftMode: "AUCTION", franchiseId },
    });
    for (const [i, status] of statuses.entries()) {
      await prisma.season.create({ data: { leagueId: league.id, year: 2025 + i, status } });
    }
    return league;
  }

  it("admin mode: blocks while a league isn't finished, names it and the teams, and changes nothing", async () => {
    const owner = await newUser("active-owner");
    const live = await leagueWithSeasons("live", ["COMPLETED", "IN_SEASON"]);
    const noSeason = await leagueWithSeasons("no season", []);
    const done = await leagueWithSeasons("done", ["COMPLETED"]);
    const teamA = await prisma.team.create({ data: { leagueId: live.id, name: `${tag} A`, owner: "Owner Name", ownerUserId: owner.id } });
    const teamB = await prisma.team.create({ data: { leagueId: live.id, name: `${tag} B` } });
    await prisma.teamOwnership.create({ data: { teamId: teamB.id, userId: owner.id } });
    await prisma.leagueMembership.createMany({
      data: [
        { leagueId: live.id, userId: owner.id, role: "OWNER" },
        { leagueId: noSeason.id, userId: owner.id, role: "OWNER" },
        { leagueId: done.id, userId: owner.id, role: "OWNER" },
      ],
    });

    const expected = [
      { id: live.id, name: live.name, season: 2026, teams: [{ id: teamA.id, name: teamA.name }, { id: teamB.id, name: teamB.name }] },
      { id: noSeason.id, name: noSeason.name, season: 2026, teams: [] },
    ];
    expect(await findActiveLeagues(prisma, owner.id)).toEqual(expected);
    expect(await findDeletionBlock(prisma, owner, "admin")).toEqual({ reason: "active_league", leagues: expected });
    // Self-serve stays closed to anyone in a league.
    expect(await findDeletionBlock(prisma, owner)).toEqual({ reason: "league" });

    const err = await anonymizeUserWithAudit(owner.id, { mode: "admin" }).catch((e) => e);
    expect(err).toBeInstanceOf(AccountDeletionBlockedError);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).email).toBe(owner.email);
    expect(await prisma.leagueMembership.count({ where: { userId: owner.id } })).toBe(3);
    expect((await prisma.team.findUniqueOrThrow({ where: { id: teamA.id } })).owner).toBe("Owner Name");

    // Owning a team, with no membership, still counts.
    const ownerOnly = await newUser("owner-only");
    await prisma.teamOwnership.create({ data: { teamId: teamB.id, userId: ownerOnly.id } });
    expect(await findActiveLeagues(prisma, ownerOnly.id)).toEqual([
      { id: live.id, name: live.name, season: 2026, teams: [{ id: teamB.id, name: teamB.name }] },
    ]);
  });

  it("admin mode: erases a member of finished leagues, keeping their teams' history", async () => {
    const owner = await newUser("past-owner");
    const other = await newUser("past-other");
    const admin = await newUser("deleting-admin", { isAdmin: true });
    const done = await leagueWithSeasons("past", ["COMPLETED", "COMPLETED"]);
    const team = await prisma.team.create({ data: { leagueId: done.id, name: `${tag} Past`, owner: "past-owner name", ownerUserId: owner.id } });
    const otherTeam = await prisma.team.create({ data: { leagueId: done.id, name: `${tag} Other`, owner: "past-other name", ownerUserId: other.id } });
    await prisma.teamOwnership.create({ data: { teamId: team.id, userId: owner.id } });
    // Co-owned, other listed first, with the owner text hand-written.
    const shared = await prisma.team.create({ data: { leagueId: done.id, name: `${tag} Shared`, owner: "past-other name & PAST-OWNER NAME", ownerUserId: other.id } });
    await prisma.teamOwnership.createMany({ data: [{ teamId: shared.id, userId: other.id }, { teamId: shared.id, userId: owner.id }] });
    await prisma.leagueMembership.createMany({
      data: [
        { leagueId: done.id, userId: owner.id, role: "OWNER" },
        { leagueId: done.id, userId: other.id, role: "COMMISSIONER" },
      ],
    });
    await prisma.franchiseMembership.create({ data: { franchiseId, userId: owner.id, role: "OWNER" } });
    await prisma.franchiseMembership.create({ data: { franchiseId, userId: other.id, role: "OWNER" } });

    expect(await findDeletionBlock(prisma, owner, "admin")).toBeNull();
    // Without mode "admin" (the self-serve route), a league member is refused even here.
    const selfErr = await anonymizeUserWithAudit(owner.id, { reason: "self_delete" }).catch((e) => e);
    expect(selfErr).toBeInstanceOf(AccountDeletionBlockedError);
    expect(selfErr.block).toEqual({ reason: "league" });
    expect(await prisma.leagueMembership.count({ where: { userId: owner.id } })).toBe(1);

    const result = await anonymizeUserWithAudit(owner.id, { mode: "admin", deletedBy: admin.id, reason: "admin_delete" });

    expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({
      email: deletedUserEmail(owner.id), name: DELETED_USER_NAME, venmoHandle: null, googleSub: null,
    });
    // Access is gone...
    expect(await prisma.leagueMembership.count({ where: { userId: owner.id } })).toBe(0);
    expect(await prisma.franchiseMembership.count({ where: { userId: owner.id } })).toBe(0);
    // ...the team keeps its history under the placeholder name...
    expect(await prisma.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ owner: DELETED_USER_NAME, ownerUserId: owner.id });
    expect(await prisma.teamOwnership.count({ where: { teamId: team.id, userId: owner.id } })).toBe(1);
    // ...a co-owned team loses just their name...
    expect(await prisma.team.findUniqueOrThrow({ where: { id: shared.id } })).toMatchObject({
      owner: `past-other name & ${DELETED_USER_NAME}`, ownerUserId: other.id,
    });
    // ...and nobody else changed.
    expect(await prisma.team.findUniqueOrThrow({ where: { id: otherTeam.id } })).toMatchObject({ owner: "past-other name", ownerUserId: other.id });
    expect(await prisma.leagueMembership.count({ where: { userId: other.id } })).toBe(1);
    expect(await prisma.franchiseMembership.count({ where: { userId: other.id } })).toBe(1);

    const log = await prisma.userDeletionLog.findUniqueOrThrow({ where: { id: result.logId } });
    expect(log).toMatchObject({ userId: owner.id, deletedBy: admin.id, reason: "admin_delete" });
    expect(log.metadata).toMatchObject({ method: "anonymize", mode: "admin" });
  });

  it("admin mode still refuses an admin and a commissioner with an open board", async () => {
    const admin = await newUser("admin-target", { isAdmin: true });
    expect(await findDeletionBlock(prisma, admin, "admin")).toEqual({ reason: "admin" });
    const comm = await newUser("admin-mode-comm");
    const board = await newBoard(comm.id, "OPEN");
    expect(await findDeletionBlock(prisma, comm, "admin")).toEqual({
      reason: "open_boards", boards: [{ id: board.id, title: board.title }],
    });
  });
});
