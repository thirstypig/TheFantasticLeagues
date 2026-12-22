import { Router, Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../../db/prisma.js";
import { supabaseAdmin } from "../../lib/supabase.js";
import { logger } from "../../lib/logger.js";
import { clearUserCache, evictUserCache, requireAuth } from "../../middleware/auth.js";
import {
  AccountDeletionBlockedError,
  anonymizeUserWithAudit,
  findDeletionBlock,
  removeRecreatedUser,
} from "../../lib/userDeletion.js";
import { asyncHandler } from "../../middleware/asyncHandler.js";
import { validateBody } from "../../middleware/validate.js";
import { CommissionerService } from "../commissioner/services/CommissionerService.js";

const router = Router();

// --- Extracted handler functions ---

export function handleAuthHealth(_req: Request, res: Response) {
    const status = (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) ? "ok" : "degraded";

    res.json({
        status,
        provider: "supabase",
    });
}

export async function handleGetMe(req: Request, res: Response) {
  const sessionUser = req.user ?? null;
  const userId = sessionUser?.id ?? null;

  if (!userId) return res.json({ user: null });

  const full = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      memberships: {
        select: {
          leagueId: true,
          role: true,
          league: { select: { id: true, name: true, season: true } },
        },
      },
      franchiseMemberships: {
        select: {
          franchiseId: true,
          role: true,
          franchise: { select: { id: true, name: true } },
        },
      },
    },
  });

  if (!full) return res.json({ user: null });

  // Auto-accept pending league invites for this user
  try {
    const commissionerService = new CommissionerService();
    await commissionerService.acceptPendingInvites(full.id, full.email);
  } catch (err) {
    logger.warn({ error: String(err), userId: full.id }, "Failed to auto-accept invites");
  }

  // Re-fetch to include any newly accepted memberships
  const refreshed = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      memberships: {
        select: {
          leagueId: true,
          role: true,
          league: { select: { id: true, name: true, season: true } },
        },
      },
      franchiseMemberships: {
        select: {
          franchiseId: true,
          role: true,
          franchise: { select: { id: true, name: true } },
        },
      },
    },
  });

  const src = refreshed ?? full;

  const user = {
    id: src.id,
    email: src.email,
    name: src.name,
    avatarUrl: src.avatarUrl,
    isAdmin: src.isAdmin,
    venmoHandle: src.venmoHandle,
    zelleHandle: src.zelleHandle,
    paypalHandle: src.paypalHandle,
    memberships: src.memberships.map((m) => ({
      leagueId: m.leagueId,
      role: m.role,
      league: m.league ? { id: m.league.id, name: m.league.name, season: m.league.season } : undefined,
    })),
    franchiseMemberships: src.franchiseMemberships.map((m) => ({
      franchiseId: m.franchiseId,
      role: m.role,
      franchise: m.franchise ? { id: m.franchise.id, name: m.franchise.name } : undefined,
    })),
  };

  return res.json({ user });
}

export async function handleDevLogin(_req: Request, res: Response) {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({ error: "Dev login is not available in production" });
  }

  const DEV_PASSWORD = process.env.DEV_LOGIN_PASSWORD;
  if (!DEV_PASSWORD) {
    return res.status(500).json({ error: "DEV_LOGIN_PASSWORD env var is required" });
  }

  const dbUser = await prisma.user.findFirst({
    where: { isAdmin: true },
    select: { email: true },
  });

  if (!dbUser) {
    return res.status(404).json({ error: "No admin user found in DB" });
  }

  // Find or create the Supabase user with a known password
  const { data: { users } } = await supabaseAdmin.auth.admin.listUsers();
  const sbUser = users.find((u) => u.email === dbUser.email);

  if (sbUser) {
    await supabaseAdmin.auth.admin.updateUserById(sbUser.id, { password: DEV_PASSWORD });
  } else {
    await supabaseAdmin.auth.admin.createUser({
      email: dbUser.email,
      password: DEV_PASSWORD,
      email_confirm: true,
    });
  }

  logger.info({ email: dbUser.email }, "Dev login ready");
  return res.json({ email: dbUser.email, password: DEV_PASSWORD });
}

export function handleLogout(req: Request, res: Response) {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    const token = authHeader.replace(/^Bearer\s+/i, "");
    if (token) evictUserCache(token);
  }
  return res.json({ success: true });
}

const paymentHandlePattern = /^[@a-zA-Z0-9._+\- ]*$/;

const updateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  venmoHandle: z.string().max(50).regex(paymentHandlePattern, "Invalid characters in handle").optional().nullable(),
  zelleHandle: z.string().max(100).regex(paymentHandlePattern, "Invalid characters in handle").optional().nullable(),
  paypalHandle: z.string().max(100).regex(paymentHandlePattern, "Invalid characters in handle").optional().nullable(),
});

export async function handleUpdateProfile(req: Request, res: Response) {
  const userId = req.user!.id;
  const { name, venmoHandle, zelleHandle, paypalHandle } = req.body;

  const data: Record<string, any> = {};
  if (name !== undefined) data.name = name;
  if (venmoHandle !== undefined) data.venmoHandle = venmoHandle;
  if (zelleHandle !== undefined) data.zelleHandle = zelleHandle;
  if (paypalHandle !== undefined) data.paypalHandle = paypalHandle;

  const updated = await prisma.user.update({
    where: { id: userId },
    select: { id: true, name: true, venmoHandle: true, zelleHandle: true, paypalHandle: true },
    data,
  });

  return res.json({ user: updated });
}

// --- Account deletion (self-serve) ---

/** Whether the signed-in person may delete their account, and if not, why. */
export async function handleGetAccountDeletion(req: Request, res: Response) {
  const block = await findDeletionBlock(prisma, { id: req.user!.id, isAdmin: req.user!.isAdmin });
  return res.json({ allowed: block === null, block });
}

export const deleteAccountSchema = z.object({ confirm: z.literal(true) });

/**
 * Erase the signed-in person (see anonymizeUserWithAudit), then delete their
 * Supabase sign-in user so the same email starts fresh next time. The app data
 * goes first: if the Supabase call then fails, the person is already erased
 * and a later sign-in only creates a new, empty account; the reverse order
 * could leave their data behind with no way for them to sign in and retry.
 */
export async function handleDeleteAccount(req: Request, res: Response) {
  const userId = req.user!.id;
  const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");

  // The Supabase id is needed for the second step; read it before erasing.
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  const sbUserId = data?.user?.id;
  if (error || !sbUserId) {
    return res.status(401).json({ error: "Please sign in again, then try once more." });
  }

  try {
    await anonymizeUserWithAudit(userId, { reason: "self_delete" });
  } catch (err) {
    if (err instanceof AccountDeletionBlockedError) {
      return res.status(409).json({ error: "This account can't be deleted yet.", block: err.block });
    }
    throw err;
  }

  // Cached sign-ins on other devices still point at this user id: drop them all.
  clearUserCache();

  const { error: sbError } = await supabaseAdmin.auth.admin.deleteUser(sbUserId);
  if (sbError) {
    logger.error(
      { userId, error: sbError.message },
      "Account erased but the Supabase sign-in user was not deleted; delete it in the Supabase dashboard",
    );
  } else {
    // Requests in flight between the two steps may have re-created the account
    // under the original email and cached it: drop both.
    clearUserCache();
    try {
      await removeRecreatedUser(req.user!.email);
    } catch (err) {
      logger.error({ userId, error: String(err) }, "Account erased but a re-created account with the same email was not removed");
    }
  }

  return res.json({ deleted: true });
}

// --- Route wiring ---

router.get("/health", handleAuthHealth);
router.get("/me", asyncHandler(handleGetMe));

router.post("/logout", handleLogout);
router.patch("/profile", requireAuth, validateBody(updateProfileSchema), asyncHandler(handleUpdateProfile));
router.get("/account-deletion", requireAuth, asyncHandler(handleGetAccountDeletion));
router.post("/delete-account", requireAuth, validateBody(deleteAccountSchema), asyncHandler(handleDeleteAccount));

if (process.env.ENABLE_DEV_LOGIN === "true" && process.env.NODE_ENV !== "production") {
  if (!process.env.DEV_LOGIN_PASSWORD) {
    logger.warn({}, "ENABLE_DEV_LOGIN is true but DEV_LOGIN_PASSWORD is not set — dev-login will fail");
  }
  router.post("/dev-login", asyncHandler(handleDevLogin));
}

export const authRouter = router;
