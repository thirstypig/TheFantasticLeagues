// "Squares-only" people: signed in, not a site admin, in no fantasy league, and
// Football Squares is open to them (the server 404s Squares for everyone else
// while it's hidden). They get a shell with just Squares; the league pages are
// not for them. A stranger with no league for whom Squares is still hidden keeps
// the usual no-league screens ("Find a league"), so nothing changes before launch.
import { useEffect, useState } from "react";
import { API_BASE, fetchJsonApi } from "../api/base";
import { useAuth } from "../auth/AuthProvider";

export type SquaresOnly = "pending" | boolean;

// One probe per signed-in user, shared by the shell, the tab bar and the page frame.
const probes = new Map<string, Promise<boolean>>();

function probe(userId: string): Promise<boolean> {
  let p = probes.get(userId);
  if (!p) {
    p = fetchJsonApi(`${API_BASE}/squares/boards`).then(() => true, () => false);
    probes.set(userId, p);
  }
  return p;
}

/** Test hook: forget earlier probes. */
export function resetSquaresOnlyProbes(): void {
  probes.clear();
}

/**
 * Whether Football Squares is open to the signed-in person (the server answers;
 * it 404s while Squares is hidden from them). False until the answer arrives,
 * so a link that depends on it never flashes for someone who can't use it.
 */
export function useSquaresAccess(): boolean {
  const { user } = useAuth();
  const userId = user ? String(user.id) : "";
  const [answer, setAnswer] = useState<{ userId: string; open: boolean } | null>(null);

  useEffect(() => {
    if (!userId) return;
    let live = true;
    void probe(userId).then((open) => { if (live) setAnswer({ userId, open }); });
    return () => { live = false; };
  }, [userId]);

  return Boolean(userId && answer && answer.userId === userId && answer.open);
}

export function useSquaresOnly(): SquaresOnly {
  // Not keyed on `loading`: it flips on every token refresh, and `user` (from
  // /me) always arrives with its memberships, so it is safe to read as it is.
  const { user } = useAuth();
  const candidate = Boolean(user && !user.isAdmin && (user.memberships ?? []).length === 0);
  const userId = user ? String(user.id) : "";
  const [answer, setAnswer] = useState<{ userId: string; open: boolean } | null>(null);

  useEffect(() => {
    if (!candidate) return;
    let live = true;
    void probe(userId).then((open) => { if (live) setAnswer({ userId, open }); });
    return () => { live = false; };
  }, [candidate, userId]);

  if (!candidate) return false;
  return answer && answer.userId === userId ? answer.open : "pending";
}
