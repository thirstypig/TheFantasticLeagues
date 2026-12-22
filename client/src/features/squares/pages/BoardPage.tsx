import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { claimSquare, getBoard, releaseSquare, squaresErrorOf, type BoardView } from "../api";
import { SquaresGate } from "../components/parts";
import { SquaresGrid } from "../components/SquaresGrid";
import { copyText, inviteUrl } from "../lib/share";
import { kickoff, money, shortName, tapMessage } from "../lib/format";

const STATUS_LABEL = { OPEN: "Open", LOCKED: "Locked", FINAL: "Final", CANCELLED: "Cancelled" } as const;
const REFRESH_MS = 10_000;

function Board({ id }: { id: number }) {
  const [view, setView] = useState<BoardView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await getBoard(id));
      setLoadError(null);
    } catch (err) {
      setLoadError(squaresErrorOf(err).status === 404 ? "Board not found, or you’re not on it." : squaresErrorOf(err).message);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  // Other people pick too: refresh while the board is open and the tab is visible.
  const open = view?.board.status === "OPEN";
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [open, load]);

  async function tap(row: number, col: number, mine: boolean) {
    const key = `${row},${col}`;
    setBusyKey(key);
    setNotice(null);
    try {
      if (mine) await releaseSquare(id, row, col);
      else await claimSquare(id, row, col);
    } catch (err) {
      const e = squaresErrorOf(err);
      setNotice(tapMessage(e.code, e.takenBy, e.message));
    } finally {
      setBusyKey(null);
      await load();
    }
  }

  if (loadError) return <div className="sq-page"><p className="sq-error" role="alert">{loadError}</p><p><Link to="/squares">Your boards</Link></p></div>;
  if (!view) return null;

  const { board, claims, members, me } = view;
  const names = new Map(members.map((m) => [m.userId, m.displayName]));
  const total = board.gridSize * board.gridSize;
  const picked = claims.length;
  const left = total - picked;
  const mine = me.squares;
  const atMax = board.maxSquaresPerUser != null && mine >= board.maxSquaresPerUser;
  const full = left === 0;
  const owed = me.isCommissioner ? 0 : mine * board.priceCents;

  let guide: string;
  if (board.status === "CANCELLED") guide = "This board was cancelled.";
  else if (!open) guide = "The board is locked and the numbers are drawn.";
  else if (full) guide = me.isCommissioner ? "Board is full. Lock it to draw the numbers." : "All squares are picked. The commissioner locks the board next.";
  else if (atMax) guide = `You’ve picked your ${board.maxSquaresPerUser}. To swap one, tap one of yours to give it back first.`;
  else if (me.isCommissioner && picked === 0) guide = "Board’s ready. Share the link so friends can join.";
  else guide = "Tap an open square to pick it. Tap yours to give it back.";

  return (
    <div className="sq-page">
      <p className="sq-kicker">{me.isCommissioner ? "Commissioner" : "Squares"}</p>
      <h1 className="sq-title">{board.title}</h1>
      <p className="sq-sub">
        {kickoff(board.kickoffAt)} · {money(board.priceCents)} a square{board.gridSize === 5 ? " · 5 × 5" : ""}
      </p>

      <nav className="sq-tabs" aria-label="Board sections">
        <span aria-current="page">Board</span>
        <span className="sq-status">{open && full ? "Full" : STATUS_LABEL[board.status]}</span>
      </nav>

      <p className="sq-banner" role="status"><span>{guide}</span></p>
      {board.gridSize === 5 && open ? (
        <p className="sq-muted" style={{ marginTop: 8 }}>
          Each row and column gets <strong>two</strong> numbers when the board locks, so every square covers 4 score combos.
        </p>
      ) : null}
      {notice ? (
        <div className="sq-banner sq-banner--error" role="alert">
          <p>{notice}</p>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>×</button>
        </div>
      ) : null}

      {me.isCommissioner && open && board.inviteToken ? (
        <div className="sq-row">
          <button
            type="button"
            className="sq-btn"
            onClick={async () => { if (await copyText(inviteUrl(board.inviteToken!))) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
          >
            {copied ? "Copied" : "Copy invite link"}
          </button>
        </div>
      ) : null}

      <div className="sq-legend" aria-hidden="true">
        <span><i className="sq-sw--mine" />Yours</span>
        <span><i className="sq-sw--taken" />Taken</span>
        <span><i className="sq-sw--open" />{atMax && open ? "Open (not for you)" : "Open"}</span>
      </div>

      <SquaresGrid
        gridSize={board.gridSize}
        claims={claims}
        names={names}
        meId={me.userId}
        awayLabel={shortName(board.awayTeam, board.awayAbbr)}
        homeLabel={shortName(board.homeTeam, board.homeAbbr)}
        colDigits={board.colDigits}
        rowDigits={board.rowDigits}
        canPick={open}
        atMax={atMax}
        busyKey={busyKey}
        onTap={tap}
      />

      <div className="sq-stats">
        <span>You have <strong>{mine}</strong> {mine === 1 ? "square" : "squares"}{owed > 0 ? ` · ${money(owed)} owed` : ""}</span>
        <span><strong>{left}</strong> left</span>
        {board.maxSquaresPerUser != null ? <span>{mine} of {board.maxSquaresPerUser} max</span> : null}
        <span>{picked} of {total} picked</span>
      </div>
      <span className="sr-only" role="status" aria-live="polite">{copied ? "Link copied" : ""}</span>
      <p className="sq-muted" style={{ marginTop: 16 }}><Link to="/squares">Your boards</Link></p>
    </div>
  );
}

export default function BoardPage() {
  const id = Number(useParams().id);
  return <SquaresGate>{Number.isSafeInteger(id) && id > 0 ? <Board id={id} /> : <div className="sq-page">Board not found.</div>}</SquaresGate>;
}
