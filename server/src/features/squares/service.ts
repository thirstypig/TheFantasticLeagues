import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { buyIns, cellKey, drawDigits, isValidPayoutSplit, type GridSize } from "./lib/squaresMath.js";

/** A refusal the routes turn into an HTTP status with a stable code the client can branch on. */
export class SquaresError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const notFound = () => new SquaresError(404, "NOT_FOUND", "Board not found");

export function newInviteToken(): string {
  return randomBytes(16).toString("base64url");
}

export interface BoardSettings {
  title: string;
  sport: "NFL" | "NCAAF";
  espnEventId?: string | null;
  awayTeam: string;
  homeTeam: string;
  awayAbbr?: string | null;
  homeAbbr?: string | null;
  awayLogoUrl?: string | null;
  homeLogoUrl?: string | null;
  kickoffAt: Date;
  gridSize: GridSize;
  priceCents: number;
  payoutSplit: number[];
  maxSquaresPerUser?: number | null;
}

function assertSettings(s: Pick<BoardSettings, "gridSize" | "payoutSplit" | "maxSquaresPerUser">): void {
  if (!isValidPayoutSplit(s.payoutSplit)) {
    throw new SquaresError(400, "BAD_SPLIT", "The four prize shares must be whole percents that add up to 100");
  }
  if (s.maxSquaresPerUser != null && s.maxSquaresPerUser > s.gridSize * s.gridSize) {
    throw new SquaresError(400, "BAD_MAX", "The per-person limit is larger than the board");
  }
}

// ─── boards ──────────────────────────────────────────────────────────────────

export async function createBoard(userId: number, displayName: string, s: BoardSettings) {
  assertSettings(s);
  return prisma.squaresBoard.create({
    data: {
      ...s,
      commissionerUserId: userId,
      inviteToken: newInviteToken(),
      members: { create: { userId, displayName } },
    },
    select: { id: true, inviteToken: true },
  });
}

/** Boards the user runs or has joined, newest kickoff first. */
export async function listMyBoards(userId: number) {
  const boards = await prisma.squaresBoard.findMany({
    where: { members: { some: { userId } } },
    orderBy: [{ kickoffAt: "desc" }, { id: "desc" }],
    select: {
      id: true, title: true, sport: true, awayTeam: true, homeTeam: true, awayAbbr: true, homeAbbr: true,
      awayLogoUrl: true, homeLogoUrl: true, kickoffAt: true, gridSize: true, priceCents: true, status: true,
      commissionerUserId: true,
      _count: { select: { claims: true } },
      claims: { where: { userId }, select: { id: true } },
    },
  });
  return boards.map(({ _count, claims, commissionerUserId, ...b }) => ({
    ...b,
    isCommissioner: commissionerUserId === userId,
    squaresTaken: _count.claims,
    mySquares: claims.length,
  }));
}

/**
 * The board as a member sees it. Display names only: no emails and no payment
 * handles, for anyone. Non-members get a 404 so a board id reveals nothing.
 */
export async function getBoardView(boardId: number, userId: number) {
  const board = await prisma.squaresBoard.findUnique({
    where: { id: boardId },
    include: {
      members: { select: { userId: true, displayName: true }, orderBy: { joinedAt: "asc" } },
      claims: { select: { row: true, col: true, userId: true } },
      scores: { select: { period: true, awayScore: true, homeScore: true } },
    },
  });
  if (!board || !board.members.some((m) => m.userId === userId)) throw notFound();
  const isCommissioner = board.commissionerUserId === userId;
  const { inviteToken, members, claims, scores, ...rest } = board;
  return {
    board: { ...rest, inviteToken: isCommissioner ? inviteToken : undefined },
    members,
    claims,
    scores,
    me: { userId, isCommissioner, squares: claims.filter((c) => c.userId === userId).length },
  };
}

async function loadAsCommissioner(boardId: number, userId: number) {
  const board = await prisma.squaresBoard.findUnique({
    where: { id: boardId },
    select: { id: true, commissionerUserId: true, status: true, gridSize: true, payoutSplit: true, maxSquaresPerUser: true },
  });
  if (!board) throw notFound();
  if (board.commissionerUserId !== userId) {
    const member = await prisma.squaresMember.findUnique({ where: { boardId_userId: { boardId, userId } } });
    if (!member) throw notFound();
    throw new SquaresError(403, "NOT_COMMISSIONER", "Only the board's commissioner can do that");
  }
  return board;
}

/** Change settings. Allowed only while the board is open and nobody has picked a square. */
export async function updateBoard(boardId: number, userId: number, patch: Partial<BoardSettings>) {
  return prisma.$transaction(async (tx) => {
    const board = await loadAsCommissioner(boardId, userId);
    await tx.$queryRaw`SELECT id FROM "SquaresBoard" WHERE id = ${boardId} FOR UPDATE`;
    const current = await tx.squaresBoard.findUniqueOrThrow({
      where: { id: boardId },
      select: { status: true, gridSize: true, payoutSplit: true, maxSquaresPerUser: true, _count: { select: { claims: true } } },
    });
    if (current.status !== "OPEN") throw new SquaresError(409, "NOT_OPEN", "This board is no longer open");
    if (current._count.claims > 0) {
      throw new SquaresError(409, "HAS_PICKS", "Settings can't change once someone has picked a square");
    }
    assertSettings({
      gridSize: (patch.gridSize ?? current.gridSize) as GridSize,
      payoutSplit: patch.payoutSplit ?? current.payoutSplit,
      maxSquaresPerUser: patch.maxSquaresPerUser !== undefined ? patch.maxSquaresPerUser : current.maxSquaresPerUser,
    });
    return tx.squaresBoard.update({ where: { id: board.id }, data: patch, select: { id: true } });
  });
}

/** A new invite link; the old one stops working at once. */
export async function resetInvite(boardId: number, userId: number) {
  await loadAsCommissioner(boardId, userId);
  return prisma.squaresBoard.update({
    where: { id: boardId },
    data: { inviteToken: newInviteToken() },
    select: { inviteToken: true },
  });
}

export async function cancelBoard(boardId: number, userId: number) {
  const board = await loadAsCommissioner(boardId, userId);
  if (board.status === "FINAL" || board.status === "CANCELLED") {
    throw new SquaresError(409, "NOT_CANCELLABLE", "This board is already finished");
  }
  await prisma.$transaction([
    prisma.squaresBoard.update({ where: { id: boardId }, data: { status: "CANCELLED" } }),
    prisma.auditLog.create({
      data: { userId, action: "SQUARES_CANCEL", resourceType: "SquaresBoard", resourceId: String(boardId), metadata: { from: board.status } },
    }),
  ]);
}

// ─── invites ─────────────────────────────────────────────────────────────────

/** What anyone holding the link may see before signing in. Nothing about the people on the board. */
export async function invitePreview(token: string) {
  const board = await prisma.squaresBoard.findUnique({
    where: { inviteToken: token },
    select: {
      title: true, sport: true, awayTeam: true, homeTeam: true, awayAbbr: true, homeAbbr: true,
      awayLogoUrl: true, homeLogoUrl: true, kickoffAt: true, gridSize: true, priceCents: true,
      payoutSplit: true, maxSquaresPerUser: true, status: true,
      _count: { select: { claims: true } },
    },
  });
  if (!board || board.status === "CANCELLED") throw new SquaresError(404, "NOT_FOUND", "This invite link isn't valid");
  const { _count, ...rest } = board;
  return { ...rest, squaresLeft: board.gridSize * board.gridSize - _count.claims };
}

export async function joinBoard(token: string, userId: number, displayName: string) {
  const board = await prisma.squaresBoard.findUnique({ where: { inviteToken: token }, select: { id: true, status: true } });
  if (!board || board.status === "CANCELLED") throw new SquaresError(404, "NOT_FOUND", "This invite link isn't valid");
  const existing = await prisma.squaresMember.findUnique({ where: { boardId_userId: { boardId: board.id, userId } } });
  if (existing) return { boardId: board.id, joined: false };
  if (board.status !== "OPEN") throw new SquaresError(409, "NOT_OPEN", "This board is locked; new players can't join");
  try {
    await prisma.squaresMember.create({ data: { boardId: board.id, userId, displayName } });
  } catch (err) {
    // Two joins at once from the same person: the second hits the unique index.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    return { boardId: board.id, joined: false };
  }
  return { boardId: board.id, joined: true };
}

// ─── squares ─────────────────────────────────────────────────────────────────

/**
 * Pick a square. The board row is locked FOR UPDATE first, so claims on one board
 * run one at a time: the taken check, the per-person cap and the lock on the last
 * square can't be beaten by two taps at once. The unique (boardId,row,col) index
 * is the second line of defense.
 */
export async function claimSquare(boardId: number, userId: number, row: number, col: number) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "SquaresBoard" WHERE id = ${boardId} FOR UPDATE`;
    if (locked.length === 0) throw notFound();
    const board = await tx.squaresBoard.findUniqueOrThrow({
      where: { id: boardId },
      select: { status: true, gridSize: true, maxSquaresPerUser: true, priceCents: true, commissionerUserId: true },
    });
    const member = await tx.squaresMember.findUnique({ where: { boardId_userId: { boardId, userId } } });
    if (!member) throw notFound();
    if (board.status !== "OPEN") throw new SquaresError(409, "NOT_OPEN", "This board is locked");
    if (row >= board.gridSize || col >= board.gridSize) {
      throw new SquaresError(400, "OFF_BOARD", "That square isn't on this board");
    }

    const taken = await tx.squaresClaim.findUnique({
      where: { boardId_row_col: { boardId, row, col } },
      select: { userId: true },
    });
    if (taken) {
      const by = await tx.squaresMember.findUnique({
        where: { boardId_userId: { boardId, userId: taken.userId } },
        select: { displayName: true },
      });
      throw new SquaresError(409, "SQUARE_TAKEN", "Someone already has that square", { takenBy: by?.displayName ?? null });
    }

    if (board.maxSquaresPerUser != null) {
      const mine = await tx.squaresClaim.count({ where: { boardId, userId } });
      if (mine >= board.maxSquaresPerUser) {
        throw new SquaresError(409, "AT_MAX", `You already have the most squares allowed (${board.maxSquaresPerUser})`);
      }
    }

    await tx.squaresClaim.create({ data: { boardId, userId, row, col } });

    const total = await tx.squaresClaim.count({ where: { boardId } });
    if (total < board.gridSize * board.gridSize) return { locked: false };

    // The last square: lock and draw in this same transaction.
    await lockInTx(tx, boardId, { prizeMode: "FULL_BOARD", lockedByUserId: null, actorUserId: userId, auto: true });
    return { locked: true };
  });
}

/** Give a square back. Only its owner, only while the board is open. */
export async function releaseSquare(boardId: number, userId: number, row: number, col: number) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "SquaresBoard" WHERE id = ${boardId} FOR UPDATE`;
    if (locked.length === 0) throw notFound();
    const member = await tx.squaresMember.findUnique({ where: { boardId_userId: { boardId, userId } } });
    if (!member) throw notFound();
    const board = await tx.squaresBoard.findUniqueOrThrow({ where: { id: boardId }, select: { status: true } });
    if (board.status !== "OPEN") throw new SquaresError(409, "NOT_OPEN", "This board is locked");
    const claim = await tx.squaresClaim.findUnique({ where: { boardId_row_col: { boardId, row, col } } });
    if (!claim || claim.userId !== userId) throw new SquaresError(404, "NOT_YOURS", "You don't have that square");
    await tx.squaresClaim.delete({ where: { id: claim.id } });
  });
}

/**
 * Lock a board inside the caller's transaction (which must already hold the board
 * row FOR UPDATE): draw both shuffles with crypto.randomInt, write each player's
 * buy-in, and record who locked it and the digits drawn.
 */
export async function lockInTx(
  tx: Prisma.TransactionClient,
  boardId: number,
  opts: { prizeMode: "SHARE_OF_SOLD" | "FULL_BOARD"; lockedByUserId: number | null; actorUserId: number; auto: boolean },
) {
  const board = await tx.squaresBoard.findUniqueOrThrow({
    where: { id: boardId },
    select: { priceCents: true, commissionerUserId: true, claims: { select: { row: true, col: true, userId: true } } },
  });
  const colDigits = drawDigits();
  const rowDigits = drawDigits();
  await tx.squaresBoard.update({
    where: { id: boardId },
    data: { status: "LOCKED", colDigits, rowDigits, prizeMode: opts.prizeMode, lockedAt: new Date(), lockedByUserId: opts.lockedByUserId },
  });
  const owners = new Map(board.claims.map((c) => [cellKey(c), c.userId]));
  const owed = buyIns(owners, board.priceCents, board.commissionerUserId).filter((b) => b.amountCents > 0);
  if (owed.length > 0) {
    await tx.squaresPayment.createMany({
      data: owed.map((b) => ({
        boardId, fromUserId: b.userId, toUserId: board.commissionerUserId, amountCents: b.amountCents, kind: "BUY_IN" as const,
      })),
    });
  }
  await tx.auditLog.create({
    data: {
      userId: opts.actorUserId,
      action: "SQUARES_LOCK",
      resourceType: "SquaresBoard",
      resourceId: String(boardId),
      metadata: { auto: opts.auto, prizeMode: opts.prizeMode, colDigits, rowDigits, squaresSold: board.claims.length },
    },
  });
}
