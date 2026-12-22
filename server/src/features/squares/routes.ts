import { Router, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { asyncHandler } from "../../middleware/asyncHandler.js";
import { rateLimitPerUser } from "../../middleware/rateLimitPerUser.js";
import { canUseSquares, requireSquaresAccess, squaresOpenToAll } from "./lib/access.js";
import {
  SquaresError,
  cancelBoard,
  claimSquare,
  confirmReceived,
  getMoney,
  lockBoard,
  markSent,
  saveScore,
  undoPayment,
  createBoard,
  getBoardView,
  invitePreview,
  joinBoard,
  listMyBoards,
  releaseSquare,
  resetInvite,
  updateBoard,
} from "./service.js";
import { fetchGames } from "./lib/espnGames.js";
import { logger } from "../../lib/logger.js";

// Never log request bodies here: board settings are harmless, but the money
// routes that join this router later carry payment handles.

/** Team logos may only come from ESPN's image host (the game feed's source), never an arbitrary URL. */
const logoUrl = z
  .string()
  .url()
  .max(300)
  .refine((u) => {
    try {
      const url = new URL(u);
      return url.protocol === "https:" && (url.hostname === "a.espncdn.com" || url.hostname.endsWith(".espncdn.com"));
    } catch {
      return false;
    }
  }, "Logos must come from ESPN's image host");

const displayName = z.string().trim().min(1).max(40);

const settingsFields = {
  title: z.string().trim().min(1).max(80),
  sport: z.enum(["NFL", "NCAAF"]),
  espnEventId: z.string().trim().max(40).nullish(),
  awayTeam: z.string().trim().min(1).max(60),
  homeTeam: z.string().trim().min(1).max(60),
  awayAbbr: z.string().trim().max(10).nullish(),
  homeAbbr: z.string().trim().max(10).nullish(),
  awayLogoUrl: logoUrl.nullish(),
  homeLogoUrl: logoUrl.nullish(),
  kickoffAt: z.coerce.date(),
  gridSize: z.union([z.literal(5), z.literal(10)]),
  priceCents: z.number().int().min(0).max(100_000),
  payoutSplit: z.array(z.number().int().min(0).max(100)).length(4),
  maxSquaresPerUser: z.number().int().min(1).max(100).nullish(),
};

const createSchema = z.object({ ...settingsFields, displayName: displayName.optional() }).strict();
const patchSchema = z.object(settingsFields).partial().strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to change");
const joinSchema = z.object({ displayName }).strict();
const lockSchema = z.object({ prizeMode: z.enum(["SHARE_OF_SOLD", "FULL_BOARD"]) }).strict();
const scoreSchema = z.object({ awayScore: z.number().int().min(0).max(250), homeScore: z.number().int().min(0).max(250) }).strict();
const periodParam = z.enum(["Q1", "HALF", "Q3", "FINAL"]);
const gamesQuery = z.object({ sport: z.enum(["NFL", "NCAAF"]), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const claimSchema = z.object({ row: z.number().int().min(0).max(9), col: z.number().int().min(0).max(9) }).strict();

function positiveInt(v: string): number | null {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function cell(v: string): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 9 ? n : null;
}

function sendError(res: Response, err: unknown) {
  if (err instanceof SquaresError) {
    return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
  }
  // Backstop for the unique square index (the board lock should make this unreachable).
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    return res.status(409).json({ error: "Someone already has that square", code: "SQUARE_TAKEN", takenBy: null });
  }
  throw err;
}

/** Wraps a handler so SquaresError becomes its status and code; anything else goes to the global error handler. */
function handle(fn: Parameters<typeof asyncHandler>[0]) {
  return asyncHandler(async (req, res, next) => {
    try {
      return await fn(req, res, next);
    } catch (err) {
      return sendError(res, err);
    }
  });
}

// ─── /api/squares (signed in) ────────────────────────────────────────────────

export const squaresRouter = Router();
// The hidden-launch gate runs first, so a hidden feature 404s for everyone, signed in or not.
squaresRouter.use(requireSquaresAccess, requireAuth);

const boardId = (req: { params: Record<string, string> }, res: Response): number | null => {
  const id = positiveInt(req.params.id ?? "");
  if (id == null) res.status(400).json({ error: "Bad board id" });
  return id;
};

squaresRouter.post(
  "/boards",
  rateLimitPerUser({ capacity: 10, windowMs: 60 * 60 * 1000, bucketName: "squares-create" }),
  validateBody(createSchema),
  handle(async (req, res) => {
    const { displayName: name, ...settings } = req.body as z.infer<typeof createSchema>;
    const who = name ?? req.user!.name?.trim().slice(0, 40) ?? "";
    const created = await createBoard(req.user!.id, who || "Commissioner", settings);
    return res.status(201).json(created);
  }),
);

squaresRouter.get(
  "/boards",
  // `hidden` lets the screens say "test page" until SQUARES_OPEN=true.
  handle(async (req, res) => res.json({ boards: await listMyBoards(req.user!.id), hidden: !squaresOpenToAll() })),
);

squaresRouter.get(
  "/boards/:id",
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    return res.json(await getBoardView(id, req.user!.id));
  }),
);

squaresRouter.patch(
  "/boards/:id",
  validateBody(patchSchema),
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    await updateBoard(id, req.user!.id, req.body);
    return res.json({ ok: true });
  }),
);

squaresRouter.post(
  "/boards/:id/invite/reset",
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    return res.json(await resetInvite(id, req.user!.id));
  }),
);

squaresRouter.post(
  "/boards/:id/cancel",
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    await cancelBoard(id, req.user!.id);
    return res.json({ ok: true });
  }),
);

squaresRouter.post(
  "/join/:token",
  rateLimitPerUser({ capacity: 20, windowMs: 60 * 60 * 1000, bucketName: "squares-join" }),
  validateBody(joinSchema),
  handle(async (req, res) => {
    const token = String(req.params.token).slice(0, 64);
    return res.json(await joinBoard(token, req.user!.id, req.body.displayName));
  }),
);

squaresRouter.post(
  "/boards/:id/claims",
  rateLimitPerUser({ capacity: 60, windowMs: 60 * 1000, bucketName: "squares-claim" }),
  validateBody(claimSchema),
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    const result = await claimSquare(id, req.user!.id, req.body.row, req.body.col);
    return res.status(201).json(result);
  }),
);

squaresRouter.delete(
  "/boards/:id/claims/:row/:col",
  rateLimitPerUser({ capacity: 60, windowMs: 60 * 1000, bucketName: "squares-claim" }),
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    const row = cell(req.params.row);
    const col = cell(req.params.col);
    if (row == null || col == null) return res.status(400).json({ error: "Bad square" });
    await releaseSquare(id, req.user!.id, row, col);
    return res.json({ ok: true });
  }),
);

squaresRouter.post(
  "/boards/:id/lock",
  validateBody(lockSchema),
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    await lockBoard(id, req.user!.id, req.body.prizeMode);
    return res.json({ ok: true });
  }),
);

squaresRouter.put(
  "/boards/:id/scores/:period",
  validateBody(scoreSchema),
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    const period = periodParam.safeParse(req.params.period);
    if (!period.success) return res.status(400).json({ error: "Bad period" });
    return res.json(await saveScore(id, req.user!.id, period.data, req.body));
  }),
);

squaresRouter.get(
  "/boards/:id/money",
  handle(async (req, res) => {
    const id = boardId(req, res);
    if (id == null) return;
    return res.json(await getMoney(id, req.user!.id));
  }),
);

const paymentAction = (fn: (paymentId: number, userId: number) => Promise<void>) =>
  handle(async (req, res) => {
    const id = positiveInt(req.params.id ?? "");
    if (id == null) return res.status(400).json({ error: "Bad payment id" });
    await fn(id, req.user!.id);
    return res.json({ ok: true });
  });

const paymentLimiter = rateLimitPerUser({ capacity: 60, windowMs: 60 * 1000, bucketName: "squares-pay" });
squaresRouter.post("/payments/:id/sent", paymentLimiter, paymentAction(markSent));
squaresRouter.post("/payments/:id/confirm", paymentLimiter, paymentAction(confirmReceived));
squaresRouter.post("/payments/:id/undo", paymentLimiter, paymentAction(undoPayment));

squaresRouter.get(
  "/games",
  rateLimitPerUser({ capacity: 30, windowMs: 60 * 1000, bucketName: "squares-games" }),
  handle(async (req, res) => {
    const q = gamesQuery.safeParse(req.query);
    if (!q.success) return res.status(400).json({ error: "sport (NFL or NCAAF) and date (YYYY-MM-DD) are required" });
    const result = await fetchGames(q.data.sport, q.data.date, {
      onError: (err) => logger.warn({ error: String(err), sport: q.data.sport, date: q.data.date }, "squares: ESPN game list unavailable"),
    });
    return res.json(result);
  }),
);

// ─── /api/public/squares (no sign-in) ────────────────────────────────────────

export const squaresPublicRouter = Router();

const previewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Try again in a few minutes." },
});

squaresPublicRouter.get(
  "/invite/:token",
  previewLimiter,
  handle(async (req, res) => {
    // Gate by hand: this route has no sign-in, but a signed-in tester still passes.
    if (!canUseSquares(req.user)) return res.status(404).json({ error: "Not found" });
    return res.json(await invitePreview(String(req.params.token).slice(0, 64)));
  }),
);
