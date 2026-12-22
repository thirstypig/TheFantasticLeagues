import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listBoards, squaresErrorOf } from "../api";
import { GateContext, type GateState } from "../lib/gate";
import "../squares.css";

/** A team logo from ESPN, or the team's abbreviation in a circle when there is none. */
export function TeamLogo({ url, abbr, name, size = 28 }: { url: string | null; abbr: string | null; name: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (url && !broken) {
    return <img className="sq-logo" src={url} alt="" width={size} height={size} onError={() => setBroken(true)} />;
  }
  return (
    <span className="sq-logo sq-logo--blank" style={{ width: size, height: size }} aria-hidden="true">
      {(abbr ?? name).slice(0, 3).toUpperCase()}
    </span>
  );
}

export function Matchup(g: {
  awayTeam: string; homeTeam: string; awayAbbr: string | null; homeAbbr: string | null;
  awayLogoUrl: string | null; homeLogoUrl: string | null;
}) {
  return (
    <div className="sq-matchup">
      <TeamLogo url={g.awayLogoUrl} abbr={g.awayAbbr} name={g.awayTeam} />
      {g.awayTeam} <span>at</span>
      <TeamLogo url={g.homeLogoUrl} abbr={g.homeAbbr} name={g.homeTeam} />
      {g.homeTeam}
    </div>
  );
}


/**
 * Squares ships hidden. The server answers 404 to anyone it won't serve (not an
 * admin or tester while SQUARES_OPEN is unset), so the gate asks it rather than
 * guessing on the client. While hidden, every page says it's a test.
 */
export function SquaresGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<GateState>({ status: "loading" });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    listBoards()
      .then((r) => live && setState({ status: "open", hidden: r.hidden, boards: r.boards, reload: () => setTick((t) => t + 1) }))
      .catch((err) => {
        if (!live) return;
        // Only a 404 means "not for you"; anything else still lets the page try and show its own error.
        if (squaresErrorOf(err).status === 404) setState({ status: "closed" });
        else setState({ status: "open", hidden: true, boards: [], reload: () => setTick((t) => t + 1) });
      });
    return () => { live = false; };
  }, [tick]);

  if (state.status === "loading") return null;
  if (state.status === "closed") {
    return (
      <div className="sq-page">
        <h1 className="sq-title">Not available</h1>
        <p className="sq-sub">
          This page isn’t open yet. <Link to="/" style={{ color: "var(--am-accent)" }}>Back to Today</Link>
        </p>
      </div>
    );
  }
  return (
    <GateContext.Provider value={state}>
      {state.hidden ? <HiddenNote /> : null}
      {children}
    </GateContext.Provider>
  );
}

export function HiddenNote() {
  return (
    <div className="sq-page" style={{ paddingBottom: 0 }}>
      <p className="sq-topnote" role="note">
        Test page (Football Squares): only admins and testers can see this until it launches.
      </p>
    </div>
  );
}

/** Board | Money tabs with the board's status pill, shared by both pages. */
export function BoardTabs({ boardId, current, status }: { boardId: number; current: "board" | "money"; status: string }) {
  return (
    <nav className="sq-tabs" aria-label="Board sections">
      <Link to={`/squares/${boardId}`} aria-current={current === "board" ? "page" : undefined}>Board</Link>
      <Link to={`/squares/${boardId}/money`} aria-current={current === "money" ? "page" : undefined}>Money</Link>
      <span className="sq-status">{status}</span>
    </nav>
  );
}
