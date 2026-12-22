import { Link } from "react-router-dom";
import { SquaresGate, TeamLogo } from "../components/parts";
import { useSquaresGate } from "../lib/gate";
import { kickoff, money } from "../lib/format";

const STATUS_LABEL = { OPEN: "Open", LOCKED: "Locked", FINAL: "Final", CANCELLED: "Cancelled" } as const;

function Boards() {
  const gate = useSquaresGate();
  if (gate.status !== "open") return null;
  const { boards } = gate;
  return (
    <div className="sq-page">
      <p className="sq-kicker">Football Squares</p>
      <h1 className="sq-title">Your boards</h1>
      <Link to="/squares/new" className="sq-btn sq-btn--primary sq-btn--block" style={{ marginTop: 10 }}>
        New squares board
      </Link>
      {boards.length === 0 ? (
        <p className="sq-muted" style={{ marginTop: 16 }}>
          No boards yet. Start one for a game, or open an invite link a friend sent you.
        </p>
      ) : (
        <ul className="sq-list">
          {boards.map((b) => (
            <li key={b.id}>
              <Link to={`/squares/${b.id}`}>
                <TeamLogo url={b.awayLogoUrl} abbr={b.awayAbbr} name={b.awayTeam} />
                <TeamLogo url={b.homeLogoUrl} abbr={b.homeAbbr} name={b.homeTeam} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <strong style={{ display: "block" }}>{b.title}</strong>
                  <span className="sq-muted">
                    {kickoff(b.kickoffAt)} · {money(b.priceCents)} a square · {b.squaresTaken} of {b.gridSize * b.gridSize} picked
                    {b.mySquares > 0 ? ` · you have ${b.mySquares}` : ""}
                    {b.isCommissioner ? " · you run it" : ""}
                  </span>
                </span>
                <span className="sq-status">{STATUS_LABEL[b.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function SquaresHome() {
  return (
    <SquaresGate>
      <Boards />
    </SquaresGate>
  );
}
