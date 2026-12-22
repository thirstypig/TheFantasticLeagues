import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import supertest from "supertest";
import { prisma } from "../../../db/prisma.js";
import { isLocalThrowawayDbUrl } from "../../../test-support/dbSafety.js";
import { _resetRateLimitPerUserBuckets } from "../../../middleware/rateLimitPerUser.js";
import { isDigitPermutation } from "../lib/squaresMath.js";
import { squaresRouter, squaresPublicRouter } from "../index.js";

/**
 * Squares routes against a REAL Postgres, so every WHERE clause, the board row
 * lock and the unique square index are exercised (a mocked Prisma would hand the
 * code whatever rows it asked for). Claim races are fired in parallel: exactly one
 * of several taps on a square may win, the per-person cap can't be overshot, and
 * the last square locks and draws once.
 *
 * Same fail-closed gate as the other DB suites; scoped to its own rows.
 */
const DB_OK =
  isLocalThrowawayDbUrl(process.env.DATABASE_URL) &&
  process.env.ALLOW_DESTRUCTIVE_DB_TESTS === "1";

describe.skipIf(!DB_OK)("squares routes — real Postgres", () => {
  const tag = `sq-it-${process.pid}-${Date.now()}`;
  const users: Record<string, { id: number; email: string; isAdmin: boolean }> = {};
  const savedEnv = { open: process.env.SQUARES_OPEN, testers: process.env.SQUARES_TESTERS };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const who = req.header("x-test-user");
    const u = who ? users[who] : undefined;
    req.user = u ? { id: u.id, email: u.email, name: who, avatarUrl: null, isAdmin: u.isAdmin } : null;
    next();
  });
  app.use("/api/public/squares", squaresPublicRouter);
  app.use("/api/squares", squaresRouter);

  const as = (who: string) => ({
    get: (p: string) => supertest(app).get(p).set("x-test-user", who),
    post: (p: string, body?: object) => supertest(app).post(p).set("x-test-user", who).send(body ?? {}),
    patch: (p: string, body: object) => supertest(app).patch(p).set("x-test-user", who).send(body),
    del: (p: string) => supertest(app).delete(p).set("x-test-user", who),
  });

  const settings = (over: Record<string, unknown> = {}) => ({
    title: "Big Game",
    sport: "NFL",
    awayTeam: "Away Team",
    homeTeam: "Home Team",
    awayLogoUrl: "https://a.espncdn.com/i/teamlogos/nfl/500/kc.png",
    kickoffAt: "2027-02-14T23:30:00Z",
    gridSize: 10,
    priceCents: 500,
    payoutSplit: [20, 20, 20, 40],
    ...over,
  });

  async function newBoard(over: Record<string, unknown> = {}) {
    const res = await as("comm").post("/api/squares/boards", settings(over));
    expect(res.status).toBe(201);
    return res.body as { id: number; inviteToken: string };
  }

  async function join(who: string, token: string) {
    const res = await as(who).post(`/api/squares/join/${token}`, { displayName: `${who} display` });
    expect(res.status).toBe(200);
  }

  beforeAll(async () => {
    for (const who of ["comm", "p1", "p2", "p3", "outsider", "admin"]) {
      const u = await prisma.user.create({
        data: { email: `${tag}-${who}@example.com`, name: who, venmoHandle: `${who}-venmo`, isAdmin: who === "admin" },
      });
      users[who] = { id: u.id, email: u.email, isAdmin: u.isAdmin };
    }
    users.stranger = { id: 0, email: `${tag}-stranger@example.com`, isAdmin: false }; // not a tester
    delete process.env.SQUARES_OPEN;
    process.env.SQUARES_TESTERS = ["comm", "p1", "p2", "p3", "outsider"].map((w) => users[w].email).join(",");
  });

  beforeEach(() => _resetRateLimitPerUserBuckets());

  afterAll(async () => {
    const ids = Object.values(users).map((u) => u.id).filter((id) => id > 0);
    await prisma.squaresBoard.deleteMany({ where: { commissionerUserId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (savedEnv.open === undefined) delete process.env.SQUARES_OPEN; else process.env.SQUARES_OPEN = savedEnv.open;
    if (savedEnv.testers === undefined) delete process.env.SQUARES_TESTERS; else process.env.SQUARES_TESTERS = savedEnv.testers;
  });

  describe("hidden-launch gate", () => {
    it("404s signed-out people and non-testers everywhere, including the public preview", async () => {
      const { inviteToken } = await newBoard();
      expect((await supertest(app).get("/api/squares/boards")).status).toBe(404);
      expect((await as("stranger").get("/api/squares/boards")).status).toBe(404);
      expect((await supertest(app).get(`/api/public/squares/invite/${inviteToken}`)).status).toBe(404);
      expect((await as("admin").get(`/api/public/squares/invite/${inviteToken}`)).status).toBe(200);
    });

    it("once open, signed-out people get 401 on member routes and can read the preview", async () => {
      const { inviteToken } = await newBoard();
      process.env.SQUARES_OPEN = "true";
      try {
        expect((await supertest(app).get("/api/squares/boards")).status).toBe(401);
        expect((await supertest(app).get(`/api/public/squares/invite/${inviteToken}`)).status).toBe(200);
      } finally {
        delete process.env.SQUARES_OPEN;
      }
    });
  });

  describe("creating and reading boards", () => {
    it("rejects a split that doesn't add to 100, a logo from another host and an unknown field", async () => {
      expect((await as("comm").post("/api/squares/boards", settings({ payoutSplit: [25, 25, 25, 24] }))).body.code).toBe("BAD_SPLIT");
      expect((await as("comm").post("/api/squares/boards", settings({ homeLogoUrl: "https://evil.example/pixel.png" }))).status).toBe(400);
      expect((await as("comm").post("/api/squares/boards", settings({ commissionerUserId: 1 }))).status).toBe(400);
      expect((await as("comm").post("/api/squares/boards", settings({ gridSize: 5, maxSquaresPerUser: 30 }))).body.code).toBe("BAD_MAX");
    });

    it("makes the creator a member and commissioner; only they see the invite token", async () => {
      const { id, inviteToken } = await newBoard();
      const mine = await as("comm").get(`/api/squares/boards/${id}`);
      expect(mine.status).toBe(200);
      expect(mine.body.me.isCommissioner).toBe(true);
      expect(mine.body.board.inviteToken).toBe(inviteToken);

      await join("p1", inviteToken);
      const theirs = await as("p1").get(`/api/squares/boards/${id}`);
      expect(theirs.body.me.isCommissioner).toBe(false);
      expect(theirs.body.board.inviteToken).toBeUndefined();
      expect(theirs.body.members.map((m: any) => m.displayName)).toEqual(["comm", "p1 display"]);

      const list = await as("p1").get("/api/squares/boards");
      expect(list.body.boards.map((b: any) => b.id)).toContain(id);
      expect(list.body.hidden).toBe(true);
      process.env.SQUARES_OPEN = "true";
      try {
        expect((await as("p1").get("/api/squares/boards")).body.hidden).toBe(false);
      } finally {
        delete process.env.SQUARES_OPEN;
      }
    });

    it("hides a board from non-members with a 404, and the payload never carries emails or handles", async () => {
      const { id, inviteToken } = await newBoard();
      await join("p1", inviteToken);
      await as("p1").post(`/api/squares/boards/${id}/claims`, { row: 0, col: 0 });
      expect((await as("outsider").get(`/api/squares/boards/${id}`)).status).toBe(404);
      expect((await as("admin").get(`/api/squares/boards/${id}`)).status).toBe(404);

      const body = JSON.stringify((await as("p1").get(`/api/squares/boards/${id}`)).body);
      expect(body).not.toContain("@example.com");
      expect(body).not.toContain("-venmo");
      const preview = JSON.stringify((await as("outsider").get(`/api/public/squares/invite/${inviteToken}`)).body);
      expect(preview).not.toContain("@example.com");
      expect(preview).not.toContain("display");
      expect(JSON.parse(preview).squaresLeft).toBe(99);
    });

    it("lets only the commissioner change settings, and only before anyone picks", async () => {
      const { id, inviteToken } = await newBoard();
      await join("p1", inviteToken);
      expect((await as("p1").patch(`/api/squares/boards/${id}`, { title: "Mine now" })).status).toBe(403);
      expect((await as("outsider").patch(`/api/squares/boards/${id}`, { title: "x" })).status).toBe(404);
      expect((await as("comm").patch(`/api/squares/boards/${id}`, { priceCents: 1000 })).status).toBe(200);
      expect((await as("comm").patch(`/api/squares/boards/${id}`, { payoutSplit: [10, 10, 10, 10] })).body.code).toBe("BAD_SPLIT");
      await as("p1").post(`/api/squares/boards/${id}/claims`, { row: 1, col: 1 });
      expect((await as("comm").patch(`/api/squares/boards/${id}`, { priceCents: 2000 })).body.code).toBe("HAS_PICKS");
      const b = await prisma.squaresBoard.findUniqueOrThrow({ where: { id } });
      expect(b.priceCents).toBe(1000);
    });

    it("a reset invite link kills the old one; a cancelled board's link stops working", async () => {
      const { id, inviteToken } = await newBoard();
      expect((await as("p1").post(`/api/squares/boards/${id}/invite/reset`)).status).toBe(404);
      const reset = await as("comm").post(`/api/squares/boards/${id}/invite/reset`);
      expect(reset.body.inviteToken).not.toBe(inviteToken);
      expect((await as("p1").post(`/api/squares/join/${inviteToken}`, { displayName: "x" })).status).toBe(404);
      await join("p1", reset.body.inviteToken);
      expect((await as("p1").post(`/api/squares/boards/${id}/cancel`)).status).toBe(403);
      expect((await as("comm").post(`/api/squares/boards/${id}/cancel`)).status).toBe(200);
      expect((await as("p2").post(`/api/squares/join/${reset.body.inviteToken}`, { displayName: "x" })).status).toBe(404);
      const audit = await prisma.auditLog.findFirst({ where: { action: "SQUARES_CANCEL", resourceId: String(id) } });
      expect(audit?.userId).toBe(users.comm.id);
    });
  });

  describe("picking squares", () => {
    it("of several people tapping one square at once, exactly one gets it", async () => {
      const { id, inviteToken } = await newBoard();
      for (const w of ["p1", "p2", "p3"]) await join(w, inviteToken);
      const taps = await Promise.all(
        ["p1", "p2", "p3", "comm", "p1", "p2"].map((w) => as(w).post(`/api/squares/boards/${id}/claims`, { row: 4, col: 7 })),
      );
      expect(taps.filter((r) => r.status === 201)).toHaveLength(1);
      const lost = taps.filter((r) => r.status === 409);
      expect(lost).toHaveLength(5);
      const winner = await prisma.squaresClaim.findUniqueOrThrow({ where: { boardId_row_col: { boardId: id, row: 4, col: 7 } } });
      const winnerName = Object.entries(users).find(([, u]) => u.id === winner.userId)![0];
      const expected = winnerName === "comm" ? "comm" : `${winnerName} display`;
      for (const r of lost) {
        expect(r.body.code).toBe("SQUARE_TAKEN");
        expect(r.body.takenBy).toBe(expected);
      }
    });

    it("the per-person cap can't be overshot by parallel taps", async () => {
      const { id, inviteToken } = await newBoard({ maxSquaresPerUser: 2 });
      await join("p1", inviteToken);
      const taps = await Promise.all(
        [0, 1, 2, 3, 4, 5].map((c) => as("p1").post(`/api/squares/boards/${id}/claims`, { row: 2, col: c })),
      );
      expect(taps.filter((r) => r.status === 201)).toHaveLength(2);
      expect(taps.filter((r) => r.body.code === "AT_MAX")).toHaveLength(4);
      expect(await prisma.squaresClaim.count({ where: { boardId: id, userId: users.p1.id } })).toBe(2);
    });

    it("refuses non-members, squares off a 5×5 board, and giving back someone else's square", async () => {
      const { id, inviteToken } = await newBoard({ gridSize: 5 });
      await join("p1", inviteToken);
      await join("p2", inviteToken);
      expect((await as("outsider").post(`/api/squares/boards/${id}/claims`, { row: 0, col: 0 })).status).toBe(404);
      expect((await as("p1").post(`/api/squares/boards/${id}/claims`, { row: 5, col: 0 })).body.code).toBe("OFF_BOARD");
      expect((await as("p1").post(`/api/squares/boards/${id}/claims`, { row: 3, col: 3 })).status).toBe(201);
      expect((await as("p2").del(`/api/squares/boards/${id}/claims/3/3`)).body.code).toBe("NOT_YOURS");
      expect((await as("p1").del(`/api/squares/boards/${id}/claims/3/3`)).status).toBe(200);
      expect(await prisma.squaresClaim.count({ where: { boardId: id } })).toBe(0);
    });

    it("the last square locks the board once, draws both shuffles, bills buy-ins and records the draw", async () => {
      const { id, inviteToken } = await newBoard({ gridSize: 5, priceCents: 1000 });
      for (const w of ["p1", "p2", "p3"]) await join(w, inviteToken);
      // 24 of 25 squares: comm 4, p1 10, p2 10. The last one is raced below.
      const cells = Array.from({ length: 24 }, (_, i) => ({ row: Math.floor(i / 5), col: i % 5 }));
      await prisma.squaresClaim.createMany({
        data: cells.map((c, i) => ({ boardId: id, ...c, userId: i < 4 ? users.comm.id : i < 14 ? users.p1.id : users.p2.id })),
      });

      const taps = await Promise.all(["p3", "p1", "p2"].map((w) => as(w).post(`/api/squares/boards/${id}/claims`, { row: 4, col: 4 })));
      const won = taps.filter((r) => r.status === 201);
      expect(won).toHaveLength(1);
      expect(won[0].body.locked).toBe(true);
      // The losers were refused either as taken or as locked, never let through.
      for (const r of taps.filter((t) => t.status !== 201)) expect(["SQUARE_TAKEN", "NOT_OPEN"]).toContain(r.body.code);

      const board = await prisma.squaresBoard.findUniqueOrThrow({ where: { id } });
      expect(board.status).toBe("LOCKED");
      expect(board.prizeMode).toBe("FULL_BOARD");
      expect(isDigitPermutation(board.colDigits)).toBe(true);
      expect(isDigitPermutation(board.rowDigits)).toBe(true);
      expect(board.lockedAt).not.toBeNull();

      const last = await prisma.squaresClaim.findUniqueOrThrow({ where: { boardId_row_col: { boardId: id, row: 4, col: 4 } } });
      const pays = await prisma.squaresPayment.findMany({ where: { boardId: id }, orderBy: { fromUserId: "asc" } });
      const owed = new Map<number, number>([[users.p1.id, 10], [users.p2.id, 10]]);
      if (last.userId !== users.comm.id) owed.set(last.userId, (owed.get(last.userId) ?? 0) + 1);
      expect(pays.map((p) => [p.fromUserId, p.amountCents])).toEqual(
        [...owed.entries()].sort(([a], [b]) => a - b).map(([u, n]) => [u, n * 1000]),
      );
      for (const p of pays) {
        expect(p.toUserId).toBe(users.comm.id);
        expect(p.kind).toBe("BUY_IN");
        expect(p.status).toBe("NOT_PAID");
      }

      const audits = await prisma.auditLog.findMany({ where: { action: "SQUARES_LOCK", resourceId: String(id) } });
      expect(audits).toHaveLength(1);
      expect(audits[0].metadata).toMatchObject({ auto: true, colDigits: board.colDigits, rowDigits: board.rowDigits, squaresSold: 25 });

      // Locked: no more joins, picks or give-backs.
      expect((await as("outsider").post(`/api/squares/join/${inviteToken}`, { displayName: "late" })).body.code).toBe("NOT_OPEN");
      expect((await as("p1").del(`/api/squares/boards/${id}/claims/0/4`)).body.code).toBe("NOT_OPEN");
    });
  });

  describe("lock, scores, prizes and money", () => {
    const IDENTITY = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

    /** A locked 10×10 board, $10 a square, share-of-sold: p1 at (3,0), p2 at (7,4), comm at (1,1). Digits pinned to 0-9 so winners are known. */
    async function lockedBoard() {
      const { id, inviteToken } = await newBoard({ priceCents: 1000 });
      for (const w of ["p1", "p2"]) await join(w, inviteToken);
      await as("p1").post(`/api/squares/boards/${id}/claims`, { row: 3, col: 0 });
      await as("p2").post(`/api/squares/boards/${id}/claims`, { row: 7, col: 4 });
      await as("comm").post(`/api/squares/boards/${id}/claims`, { row: 1, col: 1 });
      expect((await as("comm").post(`/api/squares/boards/${id}/lock`, { prizeMode: "SHARE_OF_SOLD" })).status).toBe(200);
      await prisma.squaresBoard.update({ where: { id }, data: { colDigits: IDENTITY, rowDigits: IDENTITY } });
      return id;
    }

    const score = (id: number, period: string, awayScore: number, homeScore: number, who = "comm") =>
      supertest(app).put(`/api/squares/boards/${id}/scores/${period}`).set("x-test-user", who).send({ awayScore, homeScore });

    const prizeRows = (boardId: number) =>
      prisma.squaresPayment.findMany({ where: { boardId, kind: "PRIZE" }, orderBy: { id: "asc" } });

    it("only the commissioner locks, never an empty board, and only once", async () => {
      const { id, inviteToken } = await newBoard();
      await join("p1", inviteToken);
      expect((await as("comm").post(`/api/squares/boards/${id}/lock`, { prizeMode: "FULL_BOARD" })).body.code).toBe("NO_PICKS");
      await as("p1").post(`/api/squares/boards/${id}/claims`, { row: 0, col: 0 });
      expect((await as("p1").post(`/api/squares/boards/${id}/lock`, { prizeMode: "FULL_BOARD" })).status).toBe(403);
      expect((await as("comm").post(`/api/squares/boards/${id}/lock`, { prizeMode: "nope" })).status).toBe(400);
      expect((await as("comm").post(`/api/squares/boards/${id}/lock`, { prizeMode: "FULL_BOARD" })).status).toBe(200);
      expect((await as("comm").post(`/api/squares/boards/${id}/lock`, { prizeMode: "FULL_BOARD" })).body.code).toBe("NOT_OPEN");
      const b = await prisma.squaresBoard.findUniqueOrThrow({ where: { id } });
      expect(b.lockedByUserId).toBe(users.comm.id);
      expect(b.prizeMode).toBe("FULL_BOARD");
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "SQUARES_LOCK", resourceId: String(id) } });
      expect(audit.metadata).toMatchObject({ auto: false, squaresSold: 1 });
    });

    it("scores need a locked board and the commissioner", async () => {
      const { id, inviteToken } = await newBoard();
      await join("p1", inviteToken);
      expect((await score(id, "Q1", 7, 3)).body.code).toBe("NOT_LOCKED");
      const locked = await lockedBoard();
      expect((await score(locked, "Q1", 7, 3, "p1")).status).toBe(403);
      expect((await score(locked, "Q5", 7, 3)).status).toBe(400);
    });

    it("pays each period's winner, skips the commissioner's own win, refunds an unsold Final and marks the board final", async () => {
      const id = await lockedBoard();
      // Pot = 3 sold × $10 = $30 → shares 600 / 600 / 600 / 1200.
      await score(id, "Q1", 10, 3);   // (3,0) p1
      await score(id, "HALF", 14, 17); // (7,4) p2
      await score(id, "Q3", 21, 21);  // (1,1) comm: no row
      const fin = await score(id, "FINAL", 22, 22); // (2,2) unsold → refund
      expect(fin.body.status).toBe("FINAL");
      expect(fin.body.prizes.refundCents).toBe(1200);
      const rows = await prizeRows(id);
      // The unsold Final's $12 goes back by squares bought: $4 each; the commissioner keeps theirs (no row).
      expect(rows.map((r) => [r.period, r.toUserId, r.amountCents, r.status])).toEqual([
        ["Q1", users.p1.id, 600, "NOT_PAID"],
        ["HALF", users.p2.id, 600, "NOT_PAID"],
        ["FINAL", users.p1.id, 400, "NOT_PAID"],
        ["FINAL", users.p2.id, 400, "NOT_PAID"],
      ]);
      for (const r of rows) expect(r.fromUserId).toBe(users.comm.id);
      expect((await prisma.squaresBoard.findUniqueOrThrow({ where: { id } })).status).toBe("FINAL");
      expect(await prisma.auditLog.count({ where: { action: "SQUARES_SCORE", resourceId: String(id) } })).toBe(4);
    });

    it("a Final corrected from an unsold square to a sold one voids the refunds and pays the winner", async () => {
      const id = await lockedBoard();
      await score(id, "Q1", 10, 3); // p1
      await score(id, "HALF", 14, 17); // p2
      await score(id, "Q3", 20, 20); // (0,0) unsold → rolls $6 into the Final
      await score(id, "FINAL", 22, 22); // (2,2) unsold → $18 back, $6 each
      expect((await prizeRows(id)).filter((r) => r.period === "FINAL").map((r) => [r.toUserId, r.amountCents])).toEqual([
        [users.p1.id, 600],
        [users.p2.id, 600],
      ]);
      const money = await as("p1").get(`/api/squares/boards/${id}/money`);
      expect(money.body.prizes.refunds).toEqual(
        [users.p1.id, users.p2.id, users.comm.id]
          .sort((a, b) => a - b)
          .map((userId) => ({ userId, squares: 1, amountCents: 600, displayName: expect.any(String) })),
      );

      await score(id, "FINAL", 24, 17); // (7,4) p2 wins the whole $18
      const finals = (await prizeRows(id)).filter((r) => r.period === "FINAL");
      expect(finals.map((r) => [r.toUserId, r.amountCents, r.status])).toEqual([
        [users.p1.id, 600, "VOID"],
        [users.p2.id, 600, "VOID"],
        [users.p2.id, 1800, "NOT_PAID"],
      ]);
      expect((await as("p1").get(`/api/squares/boards/${id}/money`)).body.prizes.refunds).toEqual([]);
    });

    it("a corrected score voids the old prize row with a note and adds the new one; a row that still matches is kept", async () => {
      const id = await lockedBoard();
      await score(id, "Q1", 10, 3);   // p1 600
      await score(id, "HALF", 14, 17); // p2 600
      const [q1, half] = await prizeRows(id);
      expect((await as("comm").post(`/api/squares/payments/${q1.id}/sent`)).status).toBe(200);

      await score(id, "Q1", 4, 17);   // Q1 now (7,4): p2
      const rows = await prizeRows(id);
      const oldQ1 = rows.find((r) => r.id === q1.id)!;
      expect(oldQ1.status).toBe("VOID");
      expect(oldQ1.note).toMatch(/after this was marked sent/);
      expect(rows.find((r) => r.id === half.id)!.status).toBe("NOT_PAID"); // untouched
      const live = rows.filter((r) => r.status !== "VOID");
      expect(live.map((r) => [r.period, r.toUserId, r.amountCents])).toEqual([
        ["HALF", users.p2.id, 600],
        ["Q1", users.p2.id, 600],
      ]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "SQUARES_SCORE", resourceId: String(id) },
        orderBy: { id: "desc" },
      });
      expect(audit.metadata).toMatchObject({ period: "Q1", previous: { awayScore: 10, homeScore: 3 } });
    });

    it("money shows each person only their own rows and only the other person's handles", async () => {
      const id = await lockedBoard();
      await score(id, "Q1", 10, 3); // p1 wins 600

      const p1 = (await as("p1").get(`/api/squares/boards/${id}/money`)).body;
      expect(p1.payments.map((r: any) => [r.kind, r.direction, r.amountCents])).toEqual([
        ["BUY_IN", "OUT", 1000],
        ["PRIZE", "IN", 600],
      ]);
      for (const r of p1.payments) expect(r.other).toMatchObject({ userId: users.comm.id, displayName: "comm", venmo: "comm-venmo" });
      expect(JSON.stringify(p1)).not.toContain("p2-venmo");
      expect(JSON.stringify(p1)).not.toContain("p1-venmo"); // not even their own: they're never "the other person"
      expect(JSON.stringify(p1)).not.toContain("@example.com");
      expect(p1.prizes.periods[0]).toMatchObject({ period: "Q1", state: "WON", winnerName: "p1 display", amountCents: 600 });

      const comm = (await as("comm").get(`/api/squares/boards/${id}/money`)).body;
      expect(comm.isCommissioner).toBe(true);
      const venmos = comm.payments.map((r: any) => r.other.venmo).sort();
      expect(venmos).toEqual(["p1-venmo", "p1-venmo", "p2-venmo"]);
      expect(JSON.stringify(comm)).not.toContain("comm-venmo");

      expect((await as("outsider").get(`/api/squares/boards/${id}/money`)).status).toBe(404);
    });

    it("only the payer marks sent, only the receiver confirms, undo reverses only your own step, and a double tap applies once", async () => {
      const id = await lockedBoard();
      const buyIn = await prisma.squaresPayment.findFirstOrThrow({ where: { boardId: id, kind: "BUY_IN", fromUserId: users.p1.id } });
      const pay = (who: string, action: string) => as(who).post(`/api/squares/payments/${buyIn.id}/${action}`);

      expect((await pay("p2", "sent")).status).toBe(404);   // not on the row
      expect((await pay("comm", "sent")).body.code).toBe("WRONG_SIDE");
      expect((await pay("p1", "confirm")).body.code).toBe("WRONG_SIDE");

      const taps = await Promise.all([1, 2, 3, 4, 5].map(() => pay("p1", "sent")));
      expect(taps.filter((r) => r.status === 200)).toHaveLength(1);
      expect(taps.filter((r) => r.body.code === "BAD_STATUS")).toHaveLength(4);

      expect((await pay("comm", "undo")).body.code).toBe("NOTHING_TO_UNDO"); // p1 set the last step
      expect((await pay("comm", "confirm")).status).toBe(200);
      expect((await pay("p1", "undo")).body.code).toBe("NOTHING_TO_UNDO"); // comm set the last step
      expect((await pay("comm", "undo")).status).toBe(200);
      let row = await prisma.squaresPayment.findUniqueOrThrow({ where: { id: buyIn.id } });
      expect(row.status).toBe("SENT");
      expect(row.confirmedAt).toBeNull();
      expect((await pay("p1", "undo")).status).toBe(200);
      row = await prisma.squaresPayment.findUniqueOrThrow({ where: { id: buyIn.id } });
      expect(row.status).toBe("NOT_PAID");
      expect(row.sentAt).toBeNull();
    });

    it("cancelling a locked board voids what's unpaid and leaves what was already sent", async () => {
      const id = await lockedBoard();
      const p1Row = await prisma.squaresPayment.findFirstOrThrow({ where: { boardId: id, fromUserId: users.p1.id } });
      await as("p1").post(`/api/squares/payments/${p1Row.id}/sent`);
      expect((await as("comm").post(`/api/squares/boards/${id}/cancel`)).status).toBe(200);
      const rows = await prisma.squaresPayment.findMany({ where: { boardId: id }, orderBy: { fromUserId: "asc" } });
      const byFrom = new Map(rows.map((r) => [r.fromUserId, r]));
      expect(byFrom.get(users.p1.id)!.status).toBe("SENT");
      expect(byFrom.get(users.p2.id)!.status).toBe("VOID");
      expect(byFrom.get(users.p2.id)!.note).toBe("Board cancelled");
    });

    it("undoing a payment on a cancelled board voids it instead of making it owed again", async () => {
      const id = await lockedBoard();
      const rows = await prisma.squaresPayment.findMany({ where: { boardId: id } });
      const p1Row = rows.find((r) => r.fromUserId === users.p1.id)!;
      const p2Row = rows.find((r) => r.fromUserId === users.p2.id)!;
      await as("p1").post(`/api/squares/payments/${p1Row.id}/sent`);
      await as("comm").post(`/api/squares/payments/${p2Row.id}/confirm`); // confirmed without a "sent"
      await as("comm").post(`/api/squares/boards/${id}/cancel`);
      expect((await as("p1").post(`/api/squares/payments/${p1Row.id}/undo`)).status).toBe(200);
      expect((await as("comm").post(`/api/squares/payments/${p2Row.id}/undo`)).status).toBe(200);
      const after = await prisma.squaresPayment.findMany({ where: { boardId: id } });
      expect(after.map((r) => r.status)).toEqual(["VOID", "VOID"]);
      expect(await prisma.auditLog.count({
        where: { action: "SQUARES_PAYMENT_UNDO", resourceId: { in: [String(p1Row.id), String(p2Row.id)] } },
      })).toBe(2);
    });

    // Needs a second connection to hold the lock, so it can't run on a pool of one.
    it.skipIf(/connection_limit=1(&|$)/.test(process.env.DATABASE_URL ?? ""))(
      "a cancel that waits behind a Final score sees the finished board and is refused",
      async () => {
        const id = await lockedBoard();
        let cancel: Promise<any> = Promise.resolve();
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "SquaresBoard" WHERE id = ${id} FOR UPDATE`;
          cancel = as("comm").post(`/api/squares/boards/${id}/cancel`).then((r) => r);
          await new Promise((r) => setTimeout(r, 300)); // let the cancel reach the lock
          await tx.squaresBoard.update({ where: { id }, data: { status: "FINAL" } });
        });
        expect((await cancel).body.code).toBe("NOT_CANCELLABLE");
        expect((await prisma.squaresBoard.findUniqueOrThrow({ where: { id } })).status).toBe("FINAL");
      },
    );
  });
});
