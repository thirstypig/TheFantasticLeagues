import type { Request, Response, NextFunction } from "express";

/**
 * Football Squares ships hidden. Until the Railway variable SQUARES_OPEN=true is
 * set, only site admins and the emails listed in SQUARES_TESTERS (comma-separated)
 * can reach any squares route; everyone else gets a plain 404, as if the feature
 * did not exist. The client's test-page gate only hides screens, so this server
 * check is the one that matters.
 */
export function squaresOpenToAll(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SQUARES_OPEN === "true";
}

export function isSquaresTester(email: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!email) return false;
  const testers = (env.SQUARES_TESTERS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return testers.includes(email.trim().toLowerCase());
}

export function canUseSquares(user: Request["user"], env: NodeJS.ProcessEnv = process.env): boolean {
  if (squaresOpenToAll(env)) return true;
  if (!user) return false;
  return user.isAdmin || isSquaresTester(user.email, env);
}

export function requireSquaresAccess(req: Request, res: Response, next: NextFunction) {
  if (!canUseSquares(req.user)) return res.status(404).json({ error: "Not found" });
  return next();
}
