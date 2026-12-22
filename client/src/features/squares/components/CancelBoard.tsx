import { useState } from "react";
import { cancelBoard, squaresErrorOf } from "../api";

/**
 * Commissioner-only "Cancel this board" for an open or locked board, with an
 * inline confirm (irreversible). Also the way out for an account deletion that
 * is blocked by an unfinished board.
 */
export default function CancelBoard({ boardId, onCancelled }: { boardId: number; onCancelled: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await cancelBoard(boardId);
      onCancelled();
    } catch (err) {
      setError(squaresErrorOf(err).message);
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <p className="sq-muted" style={{ marginTop: 16 }}>
        <button type="button" className="sq-btn sq-btn--link sq-btn--link-danger" onClick={() => setConfirming(true)}>
          Cancel this board
        </button>
      </p>
    );
  }

  return (
    <div className="sq-card sq-cancel" role="group" aria-label="Confirm cancelling this board">
      <p>
        <strong>Cancel this board for everyone?</strong> It can't be undone. Unpaid buy-ins and prizes are
        dropped. Money already marked as sent stays between the people involved.
      </p>
      {error ? <p className="sq-error" role="alert">{error}</p> : null}
      <div className="sq-row">
        <button type="button" className="sq-btn sq-btn--danger" disabled={busy} onClick={cancel}>
          {busy ? "Cancelling…" : "Yes, cancel the board"}
        </button>
        <button type="button" className="sq-btn" disabled={busy} onClick={() => setConfirming(false)}>
          Keep the board
        </button>
      </div>
    </div>
  );
}
