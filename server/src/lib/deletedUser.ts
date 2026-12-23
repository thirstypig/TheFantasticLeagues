/**
 * What an erased account looks like. Kept free of imports so anything (Squares
 * money, for one) can check for a deleted user without loading the erase code
 * and its secrets.
 */

export const DELETED_USER_NAME = "Deleted player";

/** The placeholder email: unique per id, and `.invalid` can never receive mail. */
export function deletedUserEmail(userId: number): string {
  return `deleted-${userId}@deleted.invalid`;
}

/** True for an account erased by `anonymizeUserWithAudit` (its email is the placeholder). */
export function isDeletedUserEmail(email: string): boolean {
  return /^deleted-\d+@deleted\.invalid$/.test(email);
}
