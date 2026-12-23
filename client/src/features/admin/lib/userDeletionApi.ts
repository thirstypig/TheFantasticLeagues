import { API_BASE, fetchJsonApi } from "../../../api/base";

/** The admin delete-account routes (server: features/admin/routes/users.ts). */

export type ActiveLeague = { id: number; name: string; season: number; teams: { id: number; name: string }[] };
export type AdminDeletionBlock =
  | { reason: "admin" }
  | { reason: "league" }
  | { reason: "active_league"; leagues: ActiveLeague[] }
  | { reason: "open_boards"; boards: { id: number; title: string }[] };

export type UserDeletionCheck = { alreadyDeleted: boolean; allowed: boolean; block: AdminDeletionBlock | null };

export const getUserDeletion = (userId: number) => fetchJsonApi<UserDeletionCheck>(`${API_BASE}/admin/users/${userId}/deletion`);
export const adminDeleteUser = (userId: number, confirmEmail: string) =>
  fetchJsonApi<{ deleted: true; signInDeleted: boolean }>(`${API_BASE}/admin/users/${userId}/delete`, {
    method: "POST",
    body: JSON.stringify({ confirmEmail }),
  });
