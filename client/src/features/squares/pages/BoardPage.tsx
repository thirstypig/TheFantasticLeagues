import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { claimSquare, getBoard, getMoney, releaseSquare, squaresErrorOf, type BoardView, type Prizes } from "../api";
import { BoardTabs, SquaresGate } from "../components/parts";
import { SquaresGrid } from "../components/SquaresGrid";
import { LockSheet, Results, ScoreEntry } from "../components/locked";
import { copyText, inviteUrl } from "../lib/share";
import { kickoff, money, periodLabel, shortName, tapMessage, winningMarks } from "../lib/format";
import CancelBoard from "../components/CancelBoard";

const STATUS_LABEL = { OPEN: "Open", LOCKED: "Locked", FINAL: "Final", CANCELLED: "Cancelled" } as const;
const REFRESH_MS = 10_000;

function Board({ id }: { id: number }) {
  const [view, setView] = useState<BoardView | null>(null);
  const [prizes, setPrizes] = useState<Prizes | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [locking, setLocking] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await getBoard(id);
      // Results come with the money view; there are none before the draw.
      const p = v.board.status === "LOCKED" || v.board.status === "FINAL" ? (await getMoney(id)).prizes : null;
      setView(v);
      setPrizes(p);
      setLoadError(null);
    } catch (err) {
      setLoadError(squaresErrorOf(err).status === 404 ? "Board not found, or you’re not on it." : squaresErrorOf(err).message);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  // Others pick (and the commissioner enters scores): refresh while it's live and the tab is visible.
  const live = view?.board.status === "OPEN" || view?.board.status === "LOCKED";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [live, load]);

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

  const { board, claims, members, me, scores } = view;
  const names = new Map(members.map((m) => [m.userId, m.displayName]));
  const total = board.gridSize * board.gridSize;
  const picked = claims.length;
  const left = total - picked;
  const mine = me.squares;
  const open = board.status === "OPEN";
  const drawn = board.status === "LOCKED" || board.status === "FINAL";
  const atMax = board.maxSquaresPerUser != null && mine >= board.maxSquaresPerUser;
  const full = left === 0;
  const owed = me.isCommissioner ? 0 : mine * board.priceCents;
  const away = shortName(board.awayTeam, board.awayAbbr);
  const home = shortName(board.homeTeam, board.homeAbbr);
  const myWins = (prizes?.periods ?? []).flatMap((p) => (p.state === "WON" && p.winnerUserId === me.userId ? [p] : []));

  let guide: string;
  if (board.status === "CANCELLED") guide = "This board was cancelled.";
  else if (board.status === "FINAL") guide = "The game is over. The Money tab shows who pays whom.";
  else if (drawn) guide = me.isCommissioner ? "Numbers are drawn. Enter the score after each quarter." : "Numbers are drawn. Winners show here as the commissioner enters each quarter’s score.";
  else if (full) guide = me.isCommissioner ? "Board is full. Lock it to draw the numbers." : "All squares are picked. The commissioner locks the board next.";
  else if (atMax) guide = `You’ve picked your ${board.maxSquaresPerUser}. To swap one, tap one of yours to give it back first.`;
  else if (me.isCommissioner && picked === 0) guide = "Board’s ready. Share the link so friends can join.";
  else guide = "Tap an open square to pick it. Tap yours to give it back.";

  return (
    <div className={`sq-page${drawn ? " sq-page--wide" : ""}`}>
      <p className="sq-kicker">{me.isCommissioner ? "Commissioner" : "Squares"}</p>
      <h1 className="sq-title">{board.title}</h1>
      <p className="sq-sub">
        {kickoff(board.kickoffAt)} · {money(board.priceCents)} a square{board.gridSize === 5 ? " · 5 × 5" : ""}
      </p>

      <BoardTabs boardId={id} current="board" status={open && full ? "Full" : STATUS_LABEL[board.status]} />

      {myWins.length > 0 ? (
        <p className="sq-banner sq-banner--win" role="status">
          <span>
            You won {myWins.map((p) => `${periodLabel(p.period)} (${money(p.amountCents)})`).join(" and ")}!{" "}
            <Link to={`/squares/${id}/money`}>See the Money tab</Link>
          </span>
        </p>
      ) : null}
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

      {me.isCommissioner && open ? (
        <div className="sq-row">
          {board.inviteToken ? (
            <button
              type="button"
              className="sq-btn"
              onClick={async () => { if (await copyText(inviteUrl(board.inviteToken!))) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
            >
              {copied ? "Copied" : "Copy invite link"}
            </button>
          ) : null}
          <button type="button" className="sq-btn sq-btn--primary" disabled={picked === 0} onClick={() => setLocking(true)}>
            Lock and draw numbers
          </button>
        </div>
      ) : null}

      <div className="sq-board-layout">
        <div>
          <div className="sq-legend" aria-hidden="true">
            <span><i className="sq-sw--mine" />Yours</span>
            <span><i className="sq-sw--taken" />Taken</span>
            <span><i className="sq-sw--open" />{atMax && open ? "Open (not for you)" : open ? "Open" : "Unsold"}</span>
            {drawn ? <span><i className="sq-sw--win" />Winner</span> : null}
          </div>
          <SquaresGrid
            gridSize={board.gridSize}
            claims={claims}
            names={names}
            meId={me.userId}
            awayLabel={away}
            homeLabel={home}
            colDigits={board.colDigits}
            rowDigits={board.rowDigits}
            canPick={open}
            atMax={atMax}
            busyKey={busyKey}
            onTap={tap}
            marks={winningMarks(prizes?.periods ?? [])}
          />
          <div className="sq-stats">
            <span>You have <strong>{mine}</strong> {mine === 1 ? "square" : "squares"}{owed > 0 ? ` · ${money(owed)} owed` : ""}</span>
            {open ? <span><strong>{left}</strong> left</span> : null}
            {board.maxSquaresPerUser != null && open ? <span>{mine} of {board.maxSquaresPerUser} max</span> : null}
            <span>{picked} of {total} picked</span>
          </div>
          {drawn && board.lockedAt ? (
            <p className="sq-muted" style={{ marginTop: 6 }}>
              Numbers drawn {kickoff(board.lockedAt)}. {away} across the top, {home} down the side.
              {board.prizeMode === "FULL_BOARD" ? " Full-board prizes." : board.prizeMode === "SHARE_OF_SOLD" ? " Prizes are a share of what was picked." : ""}
            </p>
          ) : null}
        </div>

        {drawn && prizes ? (
          <div>
            <Results prizes={prizes} scores={scores} meId={me.userId} />
            {me.isCommissioner ? (
              <ScoreEntry key={scores.length} boardId={id} awayLabel={away} homeLabel={home} scores={scores} onSaved={() => void load()} />
            ) : null}
          </div>
        ) : null}
      </div>

      <span className="sr-only" role="status" aria-live="polite">{copied ? "Link copied" : ""}</span>
      <p className="sq-muted" style={{ marginTop: 16 }}><Link to="/squares">Your boards</Link></p>
      {me.isCommissioner && (open || board.status === "LOCKED") ? (
        <CancelBoard boardId={id} onCancelled={() => void load()} />
      ) : null}

      {locking ? (
        <LockSheet
          boardId={id}
          gridSize={board.gridSize}
          priceCents={board.priceCents}
          sold={picked}
          split={board.payoutSplit}
          onCancel={() => setLocking(false)}
          onLocked={() => { setLocking(false); void load(); }}
        />
      ) : null}
    </div>
  );
}

export default function BoardPage() {
  const id = Number(useParams().id);
  return <SquaresGate>{Number.isSafeInteger(id) && id > 0 ? <Board id={id} /> : <div className="sq-page">Board not found.</div>}</SquaresGate>;
}
