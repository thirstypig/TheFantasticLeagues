import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../../auth/AuthProvider";
import { ApiError } from "../../../api/base";
import { useToast } from "../../../contexts/ToastContext";
import { deleteAccount, getAccountDeletion, type AccountDeletionBlock } from "../api";
import "./deleteAccount.css";

/**
 * "Delete my account" on Profile. Self-serve only for people in no fantasy
 * league; admins see nothing. The server re-checks every rule, this only
 * explains them. Confirming is an inline step, not a modal.
 */
export default function DeleteAccount() {
  const { logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [state, setState] = useState<{ allowed: boolean; block: AccountDeletionBlock | null } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    getAccountDeletion().then(
      (s) => live && setState(s),
      () => live && setState(null),
    );
    return () => {
      live = false;
    };
  }, []);

  if (!state || state.block?.reason === "admin") return null;

  async function onDelete() {
    setBusy(true);
    try {
      await deleteAccount();
      await logout();
      toast("Your account was deleted.", "success");
      navigate("/", { replace: true });
    } catch (err) {
      const block = err instanceof ApiError && err.status === 409
        ? ((err.body as { block?: AccountDeletionBlock } | undefined)?.block ?? null)
        : null;
      if (block) {
        setState({ allowed: false, block });
        setConfirming(false);
      } else {
        toast(err instanceof Error ? err.message : "Couldn't delete your account", "error");
      }
      setBusy(false);
    }
  }

  return (
    <section className="da-card" aria-labelledby="da-title">
      <h2 id="da-title">Delete my account</h2>

      {state.block?.reason === "league" && (
        <p>
          You're in a fantasy league, so your team needs a new owner before your account can go.
          Ask the site admin to delete it for you.
        </p>
      )}

      {state.block?.reason === "open_boards" && (
        <>
          <p>You run Football Squares boards that aren't finished. Finish or cancel them first:</p>
          <ul>
            {state.block.boards.map((b) => (
              <li key={b.id}>
                <Link to={`/squares/${b.id}`}>{b.title}</Link>
              </li>
            ))}
          </ul>
        </>
      )}

      {state.allowed && !confirming && (
        <>
          <p>Erase your name, email, payment info and sign-in from The Fantastic Leagues.</p>
          <button type="button" className="da-btn da-btn--outline-danger" onClick={() => setConfirming(true)}>
            Delete my account
          </button>
        </>
      )}

      {state.allowed && confirming && (
        <div className="da-confirm" role="group" aria-label="Confirm deleting your account">
          <p>
            <strong>This can't be undone.</strong> Your name, email, photo, payment info and sign-in are
            erased. Squares you played stay on their boards as "Deleted player", so other people's
            results and payments don't change.
          </p>
          <div className="da-actions">
            <button type="button" className="da-btn da-btn--danger" disabled={busy} onClick={onDelete}>
              {busy ? "Deleting…" : "Yes, delete my account"}
            </button>
            <button type="button" className="da-btn" disabled={busy} onClick={() => setConfirming(false)}>
              Keep my account
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
