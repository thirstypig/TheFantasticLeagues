import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../../api/base";
import { adminDeleteUser, getUserDeletion, type AdminDeletionBlock, type UserDeletionCheck } from "../lib/userDeletionApi";

/**
 * Inline panel on the admin Users page: why an account can't be deleted yet,
 * or a typed-email confirm that erases it (anonymize in place, admin mode).
 * Shown under the person's row, never as a modal.
 */

function BlockReason({ block }: { block: AdminDeletionBlock }) {
  if (block.reason === "admin") {
    return <p>This is an admin account. Take away admin first.</p>;
  }
  if (block.reason === "open_boards") {
    return (
      <>
        <p>They run Football Squares boards that aren’t finished. Those boards need to be finished or cancelled first:</p>
        <ul className="list-disc pl-5">
          {block.boards.map((b) => (
            <li key={b.id}><Link className="text-[var(--lg-accent)] hover:underline" to={`/squares/${b.id}`}>{b.title}</Link></li>
          ))}
        </ul>
      </>
    );
  }
  if (block.reason === "active_league") {
    return (
      <>
        <p>
          They’re still in a league whose season isn’t finished. The commissioner removes them, or hands their team to
          someone else, first:
        </p>
        <ul className="list-disc pl-5">
          {block.leagues.map((l) => (
            <li key={l.id}>
              <Link className="text-[var(--lg-accent)] hover:underline" to={`/commissioner/${l.id}`}>
                {l.name} {l.season}
              </Link>
              {l.teams.length ? <span className="text-[var(--lg-text-muted)]"> · owns {l.teams.map((t) => t.name).join(", ")}</span> : null}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return <p>They’re in a fantasy league.</p>;
}

export default function AdminDeleteUser({
  user,
  onDeleted,
  onClose,
}: {
  user: { id: number; email: string; name: string | null };
  onDeleted: (signInDeleted: boolean) => void;
  onClose: () => void;
}) {
  const [check, setCheck] = useState<UserDeletionCheck | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getUserDeletion(user.id).then(
      (c) => { if (live) setCheck(c); },
      (e) => { if (live) setError(e instanceof ApiError ? e.serverMessage || e.message : "Couldn’t check this account."); },
    );
    return () => { live = false; };
  }, [user.id]);

  const who = user.name || user.email;
  const matches = typed.trim().toLowerCase() === user.email.trim().toLowerCase();

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await adminDeleteUser(user.id, typed.trim());
      onDeleted(r.signInDeleted);
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { error?: string; block?: AdminDeletionBlock } | undefined) : undefined;
      if (body?.block) setCheck({ alreadyDeleted: false, allowed: false, block: body.block });
      setError(body?.error ?? (e instanceof Error ? e.message : "Couldn’t delete this account."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 py-2 text-sm text-[var(--lg-text-primary)]" aria-label={`Delete ${who}`} role="region">
      <strong>Delete {who}’s account</strong>
      {!check && !error ? <p className="text-[var(--lg-text-muted)]">Checking…</p> : null}
      {check?.alreadyDeleted ? <p>This account was already deleted.</p> : null}
      {check && !check.alreadyDeleted && check.block ? <BlockReason block={check.block} /> : null}
      {check?.allowed ? (
        <>
          <p>
            This erases their email, sign-in, photo and payment info, and can’t be undone. Teams from finished seasons
            keep their results, shown as “Deleted player”. Type <strong>{user.email}</strong> to confirm.
          </p>
          <input
            className="max-w-sm rounded border border-[var(--lg-border-subtle)] bg-transparent px-2 py-1"
            aria-label="Type their email to confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
          />
        </>
      ) : null}
      {error ? <p role="alert" className="text-[var(--am-negative)]">{error}</p> : null}
      <div className="flex gap-2">
        {check?.allowed ? (
          <button
            type="button"
            className="rounded bg-[var(--am-negative)] px-3 py-1 font-semibold text-white disabled:opacity-50"
            disabled={!matches || busy}
            onClick={() => void confirm()}
          >
            {busy ? "Deleting…" : "Delete account"}
          </button>
        ) : null}
        <button type="button" className="rounded border border-[var(--lg-border-subtle)] px-3 py-1" onClick={onClose} disabled={busy}>
          {check?.allowed ? "Cancel" : "Close"}
        </button>
      </div>
    </div>
  );
}
