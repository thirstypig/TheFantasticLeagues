import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { getBoard, squaresErrorOf, type BoardView } from "../api";
import { Matchup, SquaresGate } from "../components/parts";
import { kickoff, money } from "../lib/format";
import { copyText, inviteUrl } from "../lib/share";

function Share({ id }: { id: number }) {
  const [view, setView] = useState<BoardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    getBoard(id).then(setView).catch((err) => setError(squaresErrorOf(err).message));
  }, [id]);

  if (error) return <div className="sq-page"><p className="sq-error" role="alert">{error}</p></div>;
  if (!view) return null;
  const { board } = view;
  if (!board.inviteToken) {
    return <div className="sq-page"><p className="sq-muted">Only the board’s commissioner can share its invite link.</p></div>;
  }
  const url = inviteUrl(board.inviteToken);
  const canShare = typeof navigator.share === "function";

  return (
    <div className="sq-page">
      <p className="sq-kicker">Squares</p>
      <h1 className="sq-title">Board created</h1>
      <div className="sq-card">
        <Matchup {...board} />
        <p className="sq-sub" style={{ marginTop: 6 }}>
          {kickoff(board.kickoffAt)} · {money(board.priceCents)} a square
          {board.maxSquaresPerUser ? ` · max ${board.maxSquaresPerUser} each` : ""}
        </p>
      </div>

      <div className="sq-card">
        <h2>Invite your friends</h2>
        <p className="sq-muted">Anyone with this link can join and pick squares. Send it in your group chat.</p>
        <output className="sq-link-box" aria-label="Invite link">{url}</output>
        <div className="sq-row">
          <button
            type="button"
            className="sq-btn sq-btn--primary"
            onClick={async () => { if (await copyText(url)) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
          {canShare ? (
            <button type="button" className="sq-btn" onClick={() => navigator.share({ title: board.title, text: `Pick squares for ${board.title}`, url }).catch(() => {})}>
              Share…
            </button>
          ) : null}
        </div>
        <span className="sr-only" role="status" aria-live="polite">{copied ? "Link copied" : ""}</span>
      </div>

      <div className="sq-card">
        <h2>What happens next</h2>
        <ol className="sq-steps">
          <li>Friends open the link and pick squares.</li>
          <li>You lock the board whenever you’re ready. Numbers 0–9 are drawn for each team.</li>
          <li>You enter the score after each quarter. The app shows who won and who owes whom.</li>
        </ol>
      </div>

      <Link to={`/squares/${id}`} className="sq-btn sq-btn--block" style={{ marginTop: 16 }}>Go to the board</Link>
    </div>
  );
}

export default function ShareBoard() {
  const id = Number(useParams().id);
  return <SquaresGate>{Number.isSafeInteger(id) && id > 0 ? <Share id={id} /> : <div className="sq-page">Board not found.</div>}</SquaresGate>;
}
