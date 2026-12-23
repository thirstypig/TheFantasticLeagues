import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import {
  buyIns,
  cellKey,
  computePrizes,
  drawDigits,
  isValidPayoutSplit,
  refundShares,
  type GridSize,
  type Period,
  type PeriodScore,
  type PrizeMode,
  type PrizeResult,
  type RefundShare,
} from "./lib/squaresMath.js";
import { isDeletedUserEmail } from "../../lib/userDeletion.js";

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
  // Before the transaction, not inside it: production runs on one connection, so a
  // second query outside `tx` would wait forever for the one `tx` is holding.
  await loadAsCommissioner(boardId, userId);
  return prisma.$transaction(async (tx) => {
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
    return tx.squaresBoard.update({ where: { id: boardId }, data: patch, select: { id: true } });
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
  await loadAsCommissioner(boardId, userId);
  await prisma.$transaction(async (tx) => {
    // Read the status under the lock: a lock or a Final score may have just landed.
    await tx.$queryRaw`SELECT id FROM "SquaresBoard" WHERE id = ${boardId} FOR UPDATE`;
    const board = await tx.squaresBoard.findUniqueOrThrow({ where: { id: boardId }, select: { status: true } });
    if (board.status === "FINAL" || board.status === "CANCELLED") {
      throw new SquaresError(409, "NOT_CANCELLABLE", "This board is already finished");
    }
    await tx.squaresBoard.update({ where: { id: boardId }, data: { status: "CANCELLED" } });
    // Unpaid rows stop being owed. Rows already marked sent or confirmed stay as
    // they are: that money moved, and the people involved settle it between them.
    await tx.squaresPayment.updateMany({
      where: { boardId, status: "NOT_PAID" },
      data: { status: "VOID", voidedAt: new Date(), note: "Board cancelled" },
    });
    await tx.auditLog.create({
      data: { userId, action: "SQUARES_CANCEL", resourceType: "SquaresBoard", resourceId: String(boardId), metadata: { from: board.status } },
    });
  });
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

// ─── lock, scores, prizes ────────────────────────────────────────────────────

/** The commissioner locks an unfilled board and picks how the pot is counted. */
export async function lockBoard(boardId: number, userId: number, prizeMode: PrizeMode) {
  await loadAsCommissioner(boardId, userId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SquaresBoard" WHERE id = ${boardId} FOR UPDATE`;
    const board = await tx.squaresBoard.findUniqueOrThrow({
      where: { id: boardId },
      select: { status: true, _count: { select: { claims: true } } },
    });
    if (board.status !== "OPEN") throw new SquaresError(409, "NOT_OPEN", "This board is already locked");
    if (board._count.claims === 0) throw new SquaresError(409, "NO_PICKS", "Nobody has picked a square yet");
    await lockInTx(tx, boardId, { prizeMode, lockedByUserId: userId, actorUserId: userId, auto: false });
  });
}

type BoardForPrizes = {
  gridSize: number;
  priceCents: number;
  payoutSplit: number[];
  prizeMode: PrizeMode | null;
  colDigits: number[];
  rowDigits: number[];
  claims: { row: number; col: number; userId: number }[];
  scores: { period: Period; awayScore: number; homeScore: number }[];
};

/** Prize results for a locked board, or null while it is still open (no digits yet). */
export function prizesFor(board: BoardForPrizes): PrizeResult | null {
  if (!board.prizeMode || board.colDigits.length !== 10 || board.rowDigits.length !== 10) return null;
  const scores: Partial<Record<Period, PeriodScore>> = {};
  for (const s of board.scores) scores[s.period] = { awayScore: s.awayScore, homeScore: s.homeScore };
  return computePrizes({
    gridSize: board.gridSize as GridSize,
    priceCents: board.priceCents,
    payoutSplit: board.payoutSplit,
    prizeMode: board.prizeMode,
    colDigits: board.colDigits,
    rowDigits: board.rowDigits,
    owners: new Map(board.claims.map((c) => [cellKey(c), c.userId])),
    scores,
  });
}

/**
 * Save or correct one period's score, then bring the prize rows in line. A prize
 * row that still matches (same winner, same amount) is kept as is. One that no
 * longer matches is marked VOID with a note, never deleted, even if nobody had
 * paid it yet, so a changed score always leaves a trace. The commissioner's own
 * winning squares need no row: they would pay themselves.
 */
export async function saveScore(boardId: number, userId: number, period: Period, score: PeriodScore) {
  await loadAsCommissioner(boardId, userId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SquaresBoard" WHERE id = ${boardId} FOR UPDATE`;
    const before = await tx.squaresBoard.findUniqueOrThrow({ where: { id: boardId }, select: { status: true } });
    if (before.status !== "LOCKED" && before.status !== "FINAL") {
      throw new SquaresError(409, "NOT_LOCKED", "Scores can be entered once the board is locked");
    }
    const old = await tx.squaresScore.findUnique({ where: { boardId_period: { boardId, period } } });
    await tx.squaresScore.upsert({
      where: { boardId_period: { boardId, period } },
      create: { boardId, period, ...score, enteredByUserId: userId },
      update: { ...score, enteredByUserId: userId },
    });

    const board = await tx.squaresBoard.findUniqueOrThrow({
      where: { id: boardId },
      include: { claims: { select: { row: true, col: true, userId: true } }, scores: { select: { period: true, awayScore: true, homeScore: true } } },
    });
    const result = prizesFor(board)!;
    // Every PRIZE row the scores call for: one per won period, plus, when the
    // Final lands on an unsold square, one refund per buyer (also PRIZE, period
    // FINAL, from the commissioner). Nothing is owed to the commissioner by themself.
    const want: { period: Period; toUserId: number; amountCents: number }[] = [];
    for (const p of result.periods) {
      if (p.state === "WON" && p.winnerUserId !== board.commissionerUserId && p.amountCents > 0) {
        want.push({ period: p.period, toUserId: p.winnerUserId, amountCents: p.amountCents });
      }
    }
    for (const r of refundsFor(board, result)) {
      if (r.userId !== board.commissionerUserId && r.amountCents > 0) {
        want.push({ period: "FINAL", toUserId: r.userId, amountCents: r.amountCents });
      }
    }

    const live = await tx.squaresPayment.findMany({ where: { boardId, kind: "PRIZE", status: { not: "VOID" } } });
    for (const row of live) {
      const i = want.findIndex((w) => w.period === row.period && w.toUserId === row.toUserId && w.amountCents === row.amountCents);
      if (i >= 0) {
        want.splice(i, 1);
        continue;
      }
      await tx.squaresPayment.update({
        where: { id: row.id },
        data: {
          status: "VOID",
          voidedAt: new Date(),
          note: row.status === "NOT_PAID"
            ? "Score changed; this prize moved"
            : `Score changed after this was marked ${row.status === "SENT" ? "sent" : "received"}; settle it between you`,
        },
      });
    }
    for (const w of want) {
      await tx.squaresPayment.create({
        data: { boardId, fromUserId: board.commissionerUserId, toUserId: w.toUserId, amountCents: w.amountCents, kind: "PRIZE", period: w.period },
      });
    }

    const status = board.scores.some((s) => s.period === "FINAL") ? "FINAL" : "LOCKED";
    if (status !== board.status) await tx.squaresBoard.update({ where: { id: boardId }, data: { status } });
    await tx.auditLog.create({
      data: {
        userId,
        action: "SQUARES_SCORE",
        resourceType: "SquaresBoard",
        resourceId: String(boardId),
        metadata: { period, score: { ...score }, previous: old ? { awayScore: old.awayScore, homeScore: old.homeScore } : null },
      },
    });
    return { status, prizes: result };
  });
}

/** Who gets the unsold Final back, and how much: empty unless the Final landed on an unsold square. */
function refundsFor(
  board: { gridSize: number; prizeMode: PrizeMode | null; commissionerUserId: number; claims: { row: number; col: number; userId: number }[] },
  prizes: PrizeResult,
): RefundShare[] {
  if (!board.prizeMode) return [];
  const owners = new Map(board.claims.map((c) => [cellKey(c), c.userId]));
  return refundShares(prizes.refundCents, owners, board.gridSize as GridSize, board.prizeMode, board.commissionerUserId);
}

// ─── money ───────────────────────────────────────────────────────────────────

/**
 * The caller's money on one board: only payment rows they are on, each with the
 * OTHER person's display name and payment handles. The commissioner is on every
 * row, so they see everyone they owe or are owed by; a player never sees another
 * player's handles. Also the prize results, by display name.
 */
export async function getMoney(boardId: number, userId: number) {
  const board = await prisma.squaresBoard.findUnique({
    where: { id: boardId },
    include: {
      members: { select: { userId: true, displayName: true } },
      claims: { select: { row: true, col: true, userId: true } },
      scores: { select: { period: true, awayScore: true, homeScore: true } },
    },
  });
  if (!board || !board.members.some((m) => m.userId === userId)) throw notFound();
  const names = new Map(board.members.map((m) => [m.userId, m.displayName]));

  const handles = { select: { email: true, venmoHandle: true, zelleHandle: true, paypalHandle: true } } as const;
  const rows = await prisma.squaresPayment.findMany({
    where: { boardId, OR: [{ fromUserId: userId }, { toUserId: userId }] },
    include: { from: handles, to: handles },
    orderBy: [{ kind: "asc" }, { id: "asc" }],
  });

  const prizes = prizesFor(board);
  return {
    status: board.status,
    isCommissioner: board.commissionerUserId === userId,
    prizes: prizes && {
      potCents: prizes.potCents,
      soldSquares: prizes.soldSquares,
      refundCents: prizes.refundCents,
      refunds: refundsFor(board, prizes).map((r) => ({ ...r, displayName: names.get(r.userId) ?? null })),
      periods: prizes.periods.map((p) => ({
        ...p,
        winnerName: p.state === "WON" ? names.get(p.winnerUserId) ?? null : null,
      })),
    },
    payments: rows.map((r) => {
      const outgoing = r.fromUserId === userId;
      const otherId = outgoing ? r.toUserId : r.fromUserId;
      const other = outgoing ? r.to : r.from;
      return {
        id: r.id,
        kind: r.kind,
        period: r.period,
        direction: outgoing ? "OUT" : "IN",
        amountCents: r.amountCents,
        status: r.status,
        sentAt: r.sentAt,
        confirmedAt: r.confirmedAt,
        voidedAt: r.voidedAt,
        note: r.note,
        other: {
          userId: otherId,
          displayName: names.get(otherId) ?? null,
          venmo: other.venmoHandle,
          zelle: other.zelleHandle,
          paypal: other.paypalHandle,
          // Only the flag leaves the server, never the email itself.
          deleted: isDeletedUserEmail(other.email),
        },
      };
    }),
  };
}

/**
 * Payment status changes. Each is a compare-and-swap on the row's current status,
 * so two taps at once can't both apply. Only the payer marks "sent", only the
 * receiver confirms, and an undo reverses only what the caller themself set.
 * Someone who isn't on the row gets 404.
 */
export async function markSent(paymentId: number, userId: number) {
  const n = await prisma.squaresPayment.updateMany({
    where: { id: paymentId, fromUserId: userId, status: "NOT_PAID" },
    data: { status: "SENT", sentAt: new Date() },
  });
  if (n.count === 0) await explainNoChange(paymentId, userId, "from");
}

export async function confirmReceived(paymentId: number, userId: number) {
  const n = await prisma.squaresPayment.updateMany({
    where: { id: paymentId, toUserId: userId, status: { in: ["NOT_PAID", "SENT"] } },
    data: { status: "CONFIRMED", confirmedAt: new Date() },
  });
  if (n.count === 0) await explainNoChange(paymentId, userId, "to");
}

export async function undoPayment(paymentId: number, userId: number) {
  const found = await prisma.squaresPayment.findUnique({ where: { id: paymentId } });
  if (!found || (found.fromUserId !== userId && found.toUserId !== userId)) throw new SquaresError(404, "NOT_FOUND", "Payment not found");
  await prisma.$transaction(async (tx) => {
    // The board lock keeps a cancel from landing between the status check and the write.
    await tx.$queryRaw`SELECT id FROM "SquaresBoard" WHERE id = ${found.boardId} FOR UPDATE`;
    const board = await tx.squaresBoard.findUniqueOrThrow({ where: { id: found.boardId }, select: { status: true } });
    const row = await tx.squaresPayment.findUniqueOrThrow({ where: { id: paymentId } });

    let to: "SENT" | "NOT_PAID" | null = null;
    if (row.status === "CONFIRMED" && row.toUserId === userId) to = row.sentAt ? "SENT" : "NOT_PAID";
    else if (row.status === "SENT" && row.fromUserId === userId) to = "NOT_PAID";
    if (!to) throw new SquaresError(409, "NOTHING_TO_UNDO", "There's nothing of yours to undo on this payment");

    // Nothing is owed on a cancelled board, so an unpaid row there is void, not due.
    const voided = to === "NOT_PAID" && board.status === "CANCELLED";
    const n = await tx.squaresPayment.updateMany({
      where: { id: paymentId, status: row.status },
      data: {
        status: voided ? "VOID" : to,
        confirmedAt: null,
        ...(to === "NOT_PAID" ? { sentAt: null } : {}),
        ...(voided ? { voidedAt: new Date(), note: "Board cancelled" } : {}),
      },
    });
    if (n.count === 0) throw new SquaresError(409, "NOTHING_TO_UNDO", "This payment just changed; reload and try again");
    await tx.auditLog.create({
      data: {
        userId,
        action: "SQUARES_PAYMENT_UNDO",
        resourceType: "SquaresPayment",
        resourceId: String(paymentId),
        metadata: { boardId: row.boardId, from: row.status, to: voided ? "VOID" : to },
      },
    });
  });
}

async function explainNoChange(paymentId: number, userId: number, side: "from" | "to"): Promise<never> {
  const row = await prisma.squaresPayment.findUnique({ where: { id: paymentId } });
  if (!row || (row.fromUserId !== userId && row.toUserId !== userId)) throw new SquaresError(404, "NOT_FOUND", "Payment not found");
  if ((side === "from" ? row.fromUserId : row.toUserId) !== userId) {
    throw new SquaresError(403, "WRONG_SIDE", side === "from" ? "Only the person paying can mark this sent" : "Only the person being paid can confirm this");
  }
  throw new SquaresError(409, "BAD_STATUS", `This payment is already ${row.status.toLowerCase().replace("_", " ")}`);
}
