import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../../../db/prisma.js";
import { supabaseAdmin } from "../../../lib/supabase.js";
import { logger } from "../../../lib/logger.js";
import { writeAuditLog } from "../../../lib/auditLog.js";
import { isDeletedUserEmail } from "../../../lib/deletedUser.js";
import {
  AccountDeletionBlockedError,
  anonymizeUserWithAudit,
  findDeletionBlock,
  removeRecreatedUser,
} from "../../../lib/userDeletion.js";
import { clearUserCache, requireAuth, requireAdmin } from "../../../middleware/auth.js";
import { asyncHandler } from "../../../middleware/asyncHandler.js";
import { validateBody } from "../../../middleware/validate.js";

/**
 * A site admin erases someone's account (decided 2026-12-23): the same
 * anonymize-in-place as self-serve deletion, in "admin" mode, so it also
 * covers people in finished fantasy leagues. Anyone still in a league whose
 * season isn't finished is refused until the commissioner removes them or
 * hands their team to someone else.
 */
const router = Router();

function parseUserId(req: Request): number | null {
  const id = Number(req.params.userId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * The Supabase sign-in user for an email, or null. Supabase has no lookup by
 * email, so page through the list (the site has a few dozen users).
 *
 * The match is exact, like sign-in's own link (middleware/auth.ts finds the
 * app user by the exact email). A looser match could pick a sign-in that
 * belongs to a different app account whose email differs only in case.
 */
export async function findSupabaseUserIdByEmail(email: string): Promise<string | null> {
  const want = email;
  const perPage = 1000;
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(error.message);
    const users = data?.users ?? [];
    const hit = users.find((u) => u.email === want);
    if (hit) return hit.id;
    if (users.length < perPage) return null;
  }
  return null;
}

export async function handleGetUserDeletion(req: Request, res: Response) {
  const userId = parseUserId(req);
  if (!userId) return res.status(400).json({ error: "Invalid user id" });
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, isAdmin: true },
  });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (isDeletedUserEmail(user.email)) return res.json({ alreadyDeleted: true, allowed: false, block: null });

  const block = await findDeletionBlock(prisma, user, "admin");
  return res.json({ alreadyDeleted: false, allowed: block === null, block });
}

/** The admin types the person's email to confirm: it names who goes. */
export const adminDeleteUserSchema = z.object({ confirmEmail: z.string().min(3).max(320) });

export async function handleAdminDeleteUser(req: Request, res: Response) {
  const userId = parseUserId(req);
  if (!userId) return res.status(400).json({ error: "Invalid user id" });
  const adminId = req.user!.id;
  if (userId === adminId) return res.status(400).json({ error: "You can't delete your own account here." });

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (isDeletedUserEmail(user.email)) return res.status(409).json({ error: "This account was already deleted." });

  const typed = String(req.body.confirmEmail).trim().toLowerCase();
  if (typed !== user.email.trim().toLowerCase()) {
    return res.status(400).json({ error: "The email you typed doesn't match this account." });
  }

  // Read the sign-in id first: once erased, the row no longer holds the email.
  let sbUserId: string | null = null;
  try {
    sbUserId = await findSupabaseUserIdByEmail(user.email);
  } catch (err) {
    logger.error({ userId, error: String(err) }, "Admin delete: Supabase user lookup failed; continuing with the erase");
  }

  try {
    await anonymizeUserWithAudit(userId, { mode: "admin", deletedBy: adminId, reason: "admin_delete" });
  } catch (err) {
    if (err instanceof AccountDeletionBlockedError) {
      return res.status(409).json({ error: "This account can't be deleted yet.", block: err.block });
    }
    throw err;
  }
  clearUserCache();

  let signInDeleted = false;
  if (sbUserId) {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(sbUserId);
    if (error) {
      logger.error(
        { userId, error: error.message },
        "Admin delete: account erased but the Supabase sign-in user was not deleted; delete it in the Supabase dashboard",
      );
    } else {
      signInDeleted = true;
      clearUserCache();
      try {
        await removeRecreatedUser(user.email);
      } catch (err) {
        logger.error({ userId, error: String(err) }, "Admin delete: a re-created account with the same email was not removed");
      }
    }
  } else {
    logger.warn({ userId }, "Admin delete: no Supabase sign-in user found for this account");
  }

  // Recorded under the admin (AuditLog rows cascade with their user); no email.
  writeAuditLog({ userId: adminId, action: "ADMIN_DELETE_USER", resourceType: "User", resourceId: userId, metadata: { signInDeleted } });
  return res.json({ deleted: true, signInDeleted });
}

router.get("/admin/users/:userId/deletion", requireAuth, requireAdmin, asyncHandler(handleGetUserDeletion));
router.post(
  "/admin/users/:userId/delete",
  requireAuth,
  requireAdmin,
  validateBody(adminDeleteUserSchema),
  asyncHandler(handleAdminDeleteUser),
);

export default router;
